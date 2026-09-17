const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('../db.js');
const {
    setSessionCookie,
    clearSessionCookie,
    SESSION_COOKIE_MAX_AGE
} = require('../middleware/session.js');

const router = express.Router();

const TOKEN_LIFETIME = '30d';
const MAX_AGE_SECONDS = Math.floor(SESSION_COOKIE_MAX_AGE / 1000);

/**
 * Generate a signed JWT for a user and set it as the httpOnly session cookie.
 */
function issueSession(res, user) {
    const token = jwt.sign(
        { id: user.id, username: user.username, role: user.role },
        process.env.JWT_SECRET,
        { expiresIn: TOKEN_LIFETIME }
    );
    setSessionCookie(res, token);
    return token;
}

// ---------------------------------------------------------------------------
// Lightweight fixed-window rate limiter for the public auth endpoints.
// Keys on the real client IP (requires TRUST_PROXY to match the proxy
// topology) and, for login, on the attempted username (per-account backoff).
// No per-IP store ever grows beyond one bucket per key, so an IP trying
// thousands of distinct usernames is still bounded: distinct usernames
// consume one bucket each and are capped by the per-IP limit.
// ---------------------------------------------------------------------------
const ipBuckets = new Map();
const accountBuckets = new Map();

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
    const remaining = bucket.count >= max ? 0 : max - bucket.count;
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return { allowed: bucket.count <= max, remaining, retryAfter };
}

// 8 attempts per 15 minutes per IP and per username, tracking one window.
const IP_LIMIT = 8;
const IP_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LIMIT = 8;
const ACCOUNT_WINDOW_MS = 15 * 60 * 1000;

function authRateLimit(req, res, next) {
    const now = Date.now();
    pruneBuckets(ipBuckets, now);
    pruneBuckets(accountBuckets, now);

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const username = (req.body && req.body.username) || '';

    const ipResult = trackAttempt(ipBuckets, `ip:${ip}`, now, IP_WINDOW_MS, IP_LIMIT);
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

    req._rate = { ip: ipResult, account: username ? undefined : undefined };
    next();
}

/**
 * POST /auth/setup
 * First-run bootstrap - create initial admin user
 * Only works if users table is empty
 */
router.post('/setup', authRateLimit, async (req, res) => {
    try {
        const { username, password } = req.body;

        // Check if setup already completed
        const existingUser = db.prepare('SELECT COUNT(*) as count FROM users').get();
        if (existingUser.count > 0) {
            return res.status(403).json({
                success: false,
                error: {
                    code: 'SETUP_COMPLETE',
                    message: 'Setup already completed'
                }
            });
        }

        // Validate input
        if (!username || !password) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_INPUT',
                    message: 'Username and password are required'
                }
            });
        }

        // Hash password
        const passwordHash = await bcrypt.hash(password, 10);

        // Insert admin user (re-check emptiness inside the write so two
        // concurrent setup requests can't both create an admin)
        const inserted = db.transaction(() => {
            const stillEmpty = db.prepare('SELECT COUNT(*) as count FROM users').get();
            if (stillEmpty.count > 0) {
                return null;
            }
            return db.prepare(
                'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)'
            ).run(username, passwordHash, 'admin');
        })();

        if (!inserted) {
            return res.status(403).json({
                success: false,
                error: {
                    code: 'SETUP_COMPLETE',
                    message: 'Setup already completed'
                }
            });
        }

        const user = { id: inserted.lastInsertRowid, username, role: 'admin' };
        issueSession(res, user);

        res.json({
            success: true,
            data: {
                expiresIn: TOKEN_LIFETIME
            }
        });
    } catch (err) {
        console.error('[AUTH] Setup error:', err);
        res.status(500).json({
            success: false,
            error: {
                code: 'INTERNAL_ERROR',
                message: 'Failed to complete setup'
            }
        });
    }
});

/**
 * POST /auth/login
 * Authenticate existing user and set the session cookie
 */
router.post('/login', authRateLimit, async (req, res) => {
    try {
        const { username, password } = req.body;

        // Validate input
        if (!username || !password) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_INPUT',
                    message: 'Username and password are required'
                }
            });
        }

        // Look up user
        const user = db.prepare('SELECT id, username, password_hash, role FROM users WHERE username = ?').get(username);

        if (!user) {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_CREDENTIALS',
                    message: 'Invalid username or password'
                }
            });
        }

        // Compare password
        const validPassword = await bcrypt.compare(password, user.password_hash);

        if (!validPassword) {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_CREDENTIALS',
                    message: 'Invalid username or password'
                }
            });
        }

        issueSession(res, user);

        res.json({
            success: true,
            data: {
                expiresIn: TOKEN_LIFETIME
            }
        });
    } catch (err) {
        console.error('[AUTH] Login error:', err);
        res.status(500).json({
            success: false,
            error: {
                code: 'INTERNAL_ERROR',
                message: 'Login failed'
            }
        });
    }
});

/**
 * POST /auth/logout
 * Clear the session cookie server-side
 */
router.post('/logout', (req, res) => {
    clearSessionCookie(res);
    res.json({
        success: true,
        data: { loggedOut: true }
    });
});

module.exports = router;
