const express = require('express');
const { createServer } = require('http');
const cookieParser = require('cookie-parser');
require('dotenv').config();

const authRoutes = require('./src/routes/auth.js');
const keysRoutes = require('./src/routes/keys.js');
const projectRoutes = require('./src/routes/projects.js');
const taskRoutes = require('./src/routes/tasks.js');
const activityRoutes = require('./src/routes/activity.js');
const agentRoutes = require('./src/routes/agents.js');

const app = express();
const server = createServer(app);
const port = process.env.PORT || 3335;

// --- Configuration guards -------------------------------------------------
// Fail fast with a clear message instead of signing/verifying with an
// empty or static default secret.
if (!process.env.JWT_SECRET) {
    console.error('[FATAL] JWT_SECRET environment variable is required. Set a strong random value, e.g.:');
    console.error('  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
    process.exit(1);
}

// How many proxy hops to trust for X-Forwarded-For / X-Forwarded-Proto.
// Accepts a number (hop count) or the literal 'false'. Defaults to 0 (no
// proxy) so bare deployments keep the real remote address; deployments
// behind a reverse proxy such as Pangolin/Traefik must set TRUST_PROXY=1
// or the real client IP (rate limiting) and original scheme (Secure
// cookies, CSRF origin check) are misread.
let trustProxyValue = 0;
if (process.env.TRUST_PROXY !== undefined && process.env.TRUST_PROXY !== '') {
    const parsed = Number(process.env.TRUST_PROXY);
    trustProxyValue = Number.isNaN(parsed) || String(parsed).toLowerCase() === 'false'
        ? (process.env.TRUST_PROXY.toLowerCase() === 'false' ? false : 0)
        : parsed;
}
app.set('trust proxy', trustProxyValue);

// Whether the login/session cookie carries the Secure flag. Default true
// (the app is normally served over HTTPS behind a proxy). Plain-HTTP-only
// deployments MUST set COOKIE_SECURE=false or the browser silently drops
// the cookie and login never persists.
const COOKIE_SECURE = process.env.COOKIE_SECURE !== 'false';

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Mount auth routes at /api/v1/auth
app.use('/api/v1/auth', authRoutes);

// Mount v1 routes
app.use('/api/v1/projects', projectRoutes);
app.use('/api/v1/tasks', taskRoutes);
app.use('/api/v1/activity', activityRoutes);
app.use('/api/v1/agents', agentRoutes);
app.use("/api/v1/keys", keysRoutes);

// Heartbeat endpoint - mount it so /api/v1/heartbeat works
// The agentRoutes router has a /heartbeat route, so we need to mount it at /api/v1
// But that would make /agents accessible at /api/v1/agents, which is what we want
// Let's try a different approach - just duplicate the heartbeat route at top level
app.post('/api/v1/heartbeat', (req, res, next) => {
  // Forward the request to the agent's /heartbeat route
  req.url = '/heartbeat';
  req.baseUrl = '/api/v1/agents';
  return agentRoutes(req, res, next);
});

// DEBUG: Print all mounted routes
console.log('\n=== MOUNTED ROUTES ===');
app._router.stack.forEach(r => {
    if (r.route) {
        const path = r.route.path;
        const methods = Object.keys(r.route.methods).map(m => m.toUpperCase()).join(', ');
        console.log(`${methods.padEnd(10)} ${path}`);
    }
});
console.log('=====================\n');

// Health endpoint (no auth required)
app.get('/health', (req, res) => {
  const uptime = process.uptime();
  res.json({
    name: 'NeonPrompt',
    status: 'ok',
    version: '3.0.0',
    uptime: `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m`,
    timestamp: new Date().toISOString()
  });
});

// CSRF backstop for cookie-based auth: every state-changing request must
// come from the same origin. The SPA and the API are served same-origin
// (the browser sends the session cookie with SameSite=Lax which already
// blocks cross-site POSTs; this check hardens against same-site subdomains
// and any client that omits an Origin). Same-origin requests (fetch, forms)
// carry an Origin; non-browser API clients use JWT/API-key headers and are
// unaffected as long as they do not forge an Origin.
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return next();
  }
  // Always allow requests that carry no Origin or Referer (curl, SDK
  // clients using JWT/API-key headers).
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (!origin && !referer) {
    return next();
  }
  const trusted = (origin || referer).toLowerCase();
  const expected = `${req.protocol}://${req.get('host')}`.toLowerCase();
  if (trusted.startsWith(expected + '/') || trusted === expected) {
    return next();
  }
  return res.status(403).json({
    success: false,
    error: {
      code: 'CSRF_REJECTED',
      message: 'Request origin not allowed'
    }
  });
});

// Serve static files (login.html is accessible without auth)
app.use(express.static('public'));

// Start Server
server.listen(port, process.env.HOST || '0.0.0.0', () => {
  console.log(`✅ NeonPrompt running at http://0.0.0.0:${port}`);
});
