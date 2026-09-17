/**
 * Test helper: boots a NeonPrompt server on an ephemeral port with an
 * isolated temp database, and yields an HTTP client plus cookie helpers.
 * Must be run from the repository root so require('jsdom') resolves.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');

const NODE_BIN = process.env.TEST_NODE_BIN || 'node';
const ROOT = path.resolve(__dirname, '..');

let server = null;
let baseUrl = '';
let dataDir = '';

/**
 * Start one server for the whole test file (node:test runs files serially in
 * one process). Accepts options: { trustProxy } (default '0') so a test can
 * boot the server in the proxied shape production uses.
 */
async function startServer(options = {}) {
    if (server) return { baseUrl };

    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neonprompt-test-'));
    const port = 3900 + Math.floor(Math.random() * 400);

    const child = spawn(NODE_BIN, [path.join(ROOT, 'server.js')], {
        cwd: ROOT,
        env: {
            ...process.env,
            JWT_SECRET: 'test-secret-not-for-production',
            PORT: String(port),
            DATA_DIR: dataDir,
            // Tests run over plain HTTP on localhost.
            COOKIE_SECURE: 'false',
            TRUST_PROXY: options.trustProxy !== undefined ? String(options.trustProxy) : '0'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });

    child.stdout.on('data', () => {});
    child.stderr.on('data', (d) => process.stderr.write(`[test-server] ${d}`));
    child.on('exit', (code, signal) => {
        if (server) {
            process.stderr.write(`[test-server] exited (${code}, ${signal})\n`);
        }
    });

    // Wait for the server to accept connections.
    baseUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 15000;
    for (;;) {
        if (child.exitCode !== null) {
            throw new Error('test server exited during startup');
        }
        try {
            const res = await fetch(`${baseUrl}/health`);
            if (res.ok) break;
        } catch {
            /* not up yet */
        }
        if (Date.now() > deadline) {
            child.kill('SIGKILL');
            throw new Error('timed out waiting for test server');
        }
        await new Promise((r) => setTimeout(r, 200));
    }
    server = child;
    process.once('exit', () => child.kill('SIGKILL'));
    return { baseUrl };
}

async function stopServer() {
    if (!server) return;
    const child = server;
    server = null;
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 2000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
    try {
        fs.rmSync(dataDir, { recursive: true, force: true });
    } catch { /* best effort */ }
}

/**
 * Thin cookie jar: remembers Set-Cookie so tests behave like a browser.
 */
function createClient() {
    let cookies = [];
    return {
        async request(method, urlPath, body, headers = {}) {
            const res = await fetch(baseUrl + urlPath, {
                method,
                headers: {
                    ...headers,
                    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                    ...(cookies.length ? { Cookie: cookies.map((c) => c.name + '=' + c.value).join('; ') } : {})
                },
                body: body !== undefined ? JSON.stringify(body) : undefined
            });
            const setCookie = res.headers.get('set-cookie');
            if (setCookie) {
                // Keep at most the current jar in sync (single-cookie app).
                cookies = setCookie.split(',').map((part) => {
                    const [pair] = part.split(';');
                    const eq = pair.indexOf('=');
                    return { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim() };
                });
            }
            let data = null;
            try { data = await res.json(); } catch { /* no body */ }
            return { status: res.status, data, res };
        },
        cookieHeader() {
            return cookies.map((c) => c.name + '=' + c.value).join('; ');
        },
        resetCookies() { cookies = []; }
    };
}

module.exports = { startServer, stopServer, createClient, ROOT };
