/**
 * Fixed-window rate limiter for the public auth endpoints.
 *
 * Keys on the real client IP (req.ip, which honors the TRUST_PROXY setting
 * so it resolves through reverse-proxy X-Forwarded-For chains) and, for
 * login, on the attempted username (per-account backoff). Emits standard
 * RateLimit-* / X-RateLimit-* headers on every response and Retry-After on
 * the 429 so enforcement is observable in the proxied deployment.
 *
 * Set DEBUG_LOGIN_IP=1 to log req.ip / req.ips / X-Forwarded-For per login
 * attempt — used to verify TRUST_PROXY resolves the true client IP behind
 * the proxy chain.
 *
 * NOTE: buckets are in-memory per process. Run a single PM2 fork (no
 * cluster mode / -i N) or per-process limits split across workers.
 */

const ipBuckets = new Map();
const accountBuckets = new Map();

const IP_LIMIT = 8;
const IP_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LIMIT = 8;
const ACCOUNT_WINDOW_MS = 15 * 60 * 1000;

function pruneBuckets(buckets, now) {
    for (const [key, bucket] of buckets) {
        if (bucket.resetAt < now) {
            buckets.delete(key);
        }
    }
}

function trackAttempt(buckets, key, now, windowMs, max) {
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt < now) {
        bucket = { count: 0, resetAt: now + windowMs };
        buckets.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return { allowed: bucket.count <= max, remaining, retryAfter, resetAt: bucket.resetAt };
}

function setRateLimitHeaders(res, limit, remaining, resetAt) {
    const reset = Math.ceil(resetAt / 1000);
    res.set({
        'RateLimit-Limit': String(limit),
        'RateLimit-Remaining': String(Math.max(0, remaining)),
        'RateLimit-Reset': String(reset),
        'X-RateLimit-Limit': String(limit),
        'X-RateLimit-Remaining': String(Math.max(0, remaining)),
        'X-RateLimit-Reset': String(reset)
    });
}

function authRateLimit(req, res, next) {
    const now = Date.now();
    pruneBuckets(ipBuckets, now);
    pruneBuckets(accountBuckets, now);

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const username = (req.body && req.body.username) || '';

    if (process.env.DEBUG_LOGIN_IP === '1') {
        console.log(`[AUTH-DEBUG] login attempt ip=${ip} ips=${JSON.stringify(req.ips)} xff=${JSON.stringify(req.headers['x-forwarded-for'] || null)}`);
    }

    const ipResult = trackAttempt(ipBuckets, `ip:${ip}`, now, IP_WINDOW_MS, IP_LIMIT);
    setRateLimitHeaders(res, IP_LIMIT, ipResult.remaining, ipResult.resetAt);

    if (!ipResult.allowed) {
        res.set('Retry-After', String(ipResult.retryAfter));
        return res.status(429).json({
            success: false,
            error: {
                code: 'RATE_LIMITED',
                message: 'Too many login attempts. Try again later'
            }
        });
    }

    if (username) {
        const accountResult = trackAttempt(accountBuckets, `user:${username}`, now, ACCOUNT_WINDOW_MS, ACCOUNT_LIMIT);
        setRateLimitHeaders(res, ACCOUNT_LIMIT, accountResult.remaining, accountResult.resetAt);
        if (!accountResult.allowed) {
            res.set('Retry-After', String(accountResult.retryAfter));
            return res.status(429).json({
                success: false,
                error: {
                    code: 'RATE_LIMITED',
                    message: 'Too many login attempts for this account. Try again later'
                }
            });
        }
    }

    next();
}

module.exports = { authRateLimit };
