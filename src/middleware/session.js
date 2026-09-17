/**
 * Shared helpers for the human session cookie (httpOnly JWT).
 * The browser sends this cookie automatically; JavaScript never reads it,
 * which keeps the token out of localStorage/XSS reach.
 */
const SESSION_COOKIE = 'np_session';
const SESSION_COOKIE_MAX_AGE = 30 * 24 * 60 * 60 * 1000; // 30 days in ms

// Cookie Secure flag: default true (app normally served over HTTPS behind a
// proxy). Plain-HTTP-only deployments MUST set COOKIE_SECURE=false or the
// browser silently drops the cookie and login never persists.
const COOKIE_SECURE = process.env.COOKIE_SECURE !== 'false';

const COOKIE_OPTIONS = {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE,
    maxAge: SESSION_COOKIE_MAX_AGE,
    path: '/'
};

function setSessionCookie(res, token) {
    res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
}

function clearSessionCookie(res) {
    res.clearCookie(SESSION_COOKIE, COOKIE_OPTIONS);
}

module.exports = {
    SESSION_COOKIE,
    SESSION_COOKIE_MAX_AGE,
    setSessionCookie,
    clearSessionCookie
};
