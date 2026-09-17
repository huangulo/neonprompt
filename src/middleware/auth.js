const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const db = require('../db.js');
const {
    SESSION_COOKIE,
    setSessionCookie
} = require('./session.js');

const TOKEN_LIFETIME = '30d';
// Re-issue (sliding expiry) when the current token is older than this.
const SLIDING_REISSUE_MS = 24 * 60 * 60 * 1000; // 1 day

/**
 * Extract and verify a human session JWT, paying the actor onto the request.
 * Reads the token from the np_session cookie first (browser sessions), then
 * falls back to the Authorization: Bearer header (API/CLI human usage).
 * Optionally re-issues the session cookie when the token is more than one
 * day old, giving an actively used session a sliding 30-day lifetime.
 */
function resolveHuman(req, res) {
    const cookieToken = req.cookies && req.cookies[SESSION_COOKIE];
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.substring(7)
        : null;
    const token = cookieToken || bearerToken;

    if (!token) {
        return null;
    }

    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
        return null;
    }

    if (cookieToken) {
        const now = Date.now();
        const iatMs = decoded.iat ? decoded.iat * 1000 : now;
        if (now - iatMs > SLIDING_REISSUE_MS) {
            const renewed = jwt.sign(
                { id: decoded.id, username: decoded.username, role: decoded.role },
                process.env.JWT_SECRET,
                { expiresIn: TOKEN_LIFETIME }
            );
            setSessionCookie(res, renewed);
        }
    }

    req.user = {
        id: decoded.id,
        username: decoded.username,
        role: decoded.role
    };
    req.actor = {
        name: decoded.username,
        type: 'human'
    };
    return req.user;
}

/**
 * Authenticate human users via JWT session cookie (or Bearer fallback)
 */
const authenticateHuman = (req, res, next) => {
    if (resolveHuman(req, res)) {
        return next();
    }
    return res.status(401).json({
        success: false,
        error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or missing token'
        }
    });
};

/**
 * Authenticate agents via API key
 */
const authenticateAgent = (req, res, next) => {
    const apiKey = req.headers['x-api-key'];

    if (!apiKey) {
        return res.status(401).json({
            success: false,
            error: {
                code: 'UNAUTHORIZED',
                message: 'API key required'
            }
        });
    }

    const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');

    const keyRow = db.prepare('SELECT id, label FROM api_keys WHERE key_hash = ?').get(keyHash);

    if (!keyRow) {
        return res.status(401).json({
            success: false,
            error: {
                code: 'UNAUTHORIZED',
                message: 'Invalid API key'
            }
        });
    }

    // Update last_used_at
    db.prepare('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?').run(keyRow.id);

    req.agent = {
        id: keyRow.id,
        label: keyRow.label
    };
    req.actor = {
        name: keyRow.label,
        type: 'agent'
    };
    next();
};

/**
 * Authenticate via JWT or API key (tries both)
 */
const authenticateAny = (req, res, next) => {
    if (resolveHuman(req, res)) {
        return next();
    }

    const apiKey = req.headers['x-api-key'];
    if (apiKey) {
        const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
        const keyRow = db.prepare('SELECT id, label FROM api_keys WHERE key_hash = ?').get(keyHash);

        if (keyRow) {
            db.prepare('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?').run(keyRow.id);
            req.agent = {
                id: keyRow.id,
                label: keyRow.label
            };
            req.actor = {
                name: keyRow.label,
                type: 'agent'
            };
            return next();
        }
    }

    // Both failed
    return res.status(401).json({
        success: false,
        error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or missing token'
        }
    });
};

/**
 * Route guard: reject agents (API-key callers) for human-only operations.
 * The route must run authenticateHuman or authenticateAny first so that
 * req.actor / req.user / req.agent are populated.
 */
const requireHumanForMutations = (req, res, next) => {
    if (req.user) {
        return next();
    }
    return res.status(403).json({
        success: false,
        error: {
            code: 'FORBIDDEN',
            message: 'Agents are not allowed to perform this operation'
        }
    });
};

module.exports = {
    authenticateHuman,
    authenticateAgent,
    authenticateAny,
    requireHumanForMutations
};
