const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('../db.js');
const {
    setSessionCookie,
    clearSessionCookie,
    SESSION_COOKIE_MAX_AGE
} = require('../middleware/session.js');
const { authRateLimit } = require('../middleware/rateLimit.js');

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
