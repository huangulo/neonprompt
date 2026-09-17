/**
 * Fix-4 regression test: the login rate limiter in the PROXIED shape.
 *
 * Production runs behind a reverse-proxy chain (Pangolin: Traefik edge ->
 * tunnel -> Newt -> app) with TRUST_PROXY=1 and the client IP arriving via
 * X-Forwarded-For. The naive test in an earlier revision only hammered
 * localhost with no XFF, so it never exercised the deployment shape. This
 * test simulates the proxy: the server boots with TRUST_PROXY=1 and every
 * login request carries an X-Forwarded-For chain, then asserts the limiter
 * keys off the resolved client IP (not the socket), trips on the 9th
 * attempt, and emits standard rate-limit headers + Retry-After on the 429.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { startServer, stopServer, createClient } = require('./helpers.js');

// TEST-NET-3 addresses simulate distinct client IPs as appended by the edge.
const CLIENT_A = '203.0.113.10';
const CLIENT_B = '203.0.113.20';
const CLIENT_C = '203.0.113.30';

const RATE_LIMIT_CODE = 'RATE_LIMITED';

test('login rate limiter trips in the proxied shape (TRUST_PROXY=1, X-Forwarded-For)', async (t) => {
    await startServer({ trustProxy: 1 });
    t.after(stopServer);

    const human = createClient();
    await human.request('POST', '/api/v1/auth/setup', { username: 'hugo', password: 'pw' });

    const badLogin = async (xff, username) =>
        createClient().request('POST', '/api/v1/auth/login',
            { username, password: 'wrong' },
            { 'X-Forwarded-For': xff });

    await t.test('rate-limit headers are emitted alongside normal (401) responses', async () => {
        const r = await badLogin(CLIENT_A, 'victim');
        assert.strictEqual(r.status, 401);
        // RFC 9707 names ("RateLimit" is a single token, no inner hyphen),
        // plus the legacy X-RateLimit-* aliases. fetch lowercases header
        // names, so query the lowercase forms.
        assert.ok(r.res.headers.get('ratelimit-limit'), 'RateLimit-Limit present on 401');
        assert.ok(r.res.headers.get('ratelimit-remaining') !== null, 'RateLimit-Remaining present on 401');
        assert.ok(r.res.headers.get('ratelimit-reset'), 'RateLimit-Reset present on 401');
        assert.ok(r.res.headers.get('x-ratelimit-limit'), 'X-RateLimit-Limit present on 401');
    });

    await t.test('9th bad login from the same resolved client IP returns 429 with Retry-After', async () => {
        for (let i = 0; i < 7; i++) {
            const r = await badLogin(CLIENT_A, 'victim');
            assert.strictEqual(r.status, 401, `attempt ${i + 2} should be a 401`);
        }
        // 9th request total for this client + account.
        const blocked = await badLogin(CLIENT_A, 'victim');
        assert.strictEqual(blocked.status, 429, '9th attempt is rate limited');
        assert.strictEqual(blocked.data.success, false);
        assert.strictEqual(blocked.data.error.code, RATE_LIMIT_CODE);
        assert.ok(blocked.res.headers.get('retry-after'), 'Retry-After present on 429');
        assert.strictEqual(blocked.res.headers.get('ratelimit-remaining'), '0');
        assert.strictEqual(blocked.res.headers.get('x-ratelimit-remaining'), '0');
        assert.ok(blocked.res.headers.get('ratelimit-reset'), 'RateLimit-Reset present on 429');
    });

    await t.test('limiter keys off the resolved XFF client IP, not the socket/localhost IP', async () => {
        // CLIENT_B comes from the same socket (127.0.0.1) as CLIENT_A. If the
        // limiter keyed off the socket address it would be blocked after A
        // tripped; a keyed-off-XFF limiter must let it through.
        const r = await badLogin(CLIENT_B, 'another-account');
        assert.strictEqual(r.status, 401, 'fresh proxied client is not rate limited');
    });

    await t.test('per-account backoff still works alongside per-IP', async () => {
        // CLIENT_C is a fresh IP, but the "victim" account is already
        // exhausted, so the account bucket must block it independently.
        const r = await badLogin(CLIENT_C, 'victim');
        assert.strictEqual(r.status, 429, 'exhausted account blocked from a fresh IP');
        assert.strictEqual(r.data.error.code, RATE_LIMIT_CODE);
    });
});
