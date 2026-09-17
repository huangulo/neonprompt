# Project Dashboard

> A lightweight project dashboard designed as a shared state layer between humans and AI agents. Humans get a clean web UI. Agents get a REST API.

## Why This Exists

Tracking project state across humans and AI agents is painful. Different tools, different interfaces, different mental models. This dashboard bridges the gap with one source of truth and two interfaces:

- **Humans** get a cyberpunk-themed web UI for visual project management
- **AI agents** get a clean REST API for programmatic task management
- **Both** work on the same data — no sync, no conflicts, just state

## Features

- 🎨 **Cyberpunk Web UI** — Neon aesthetics, keyboard shortcuts, smooth interactions
- 🔐 **Cookie-Based Sessions for Humans** — httpOnly JWT session cookie (30 days, sliding renewal), CSRF-protected
- 🔑 **API Key Auth for Agents** — Scoped keys: agents can only touch tasks assigned to their own label; destructive operations are human-only
- 📊 **Task Management** — Priorities (urgent/high/medium/low), statuses, assignments, due dates
- 📜 **Activity Logging** — Complete audit trail of all actions
- 💾 **SQLite Database** — Zero dependencies, portable, fast
- 🐳 **Docker Ready** — Containerized deployment included
- 🤖 **Agent Heartbeat** — Real-time agent status monitoring (idle/working/error)
- 📈 **Progress Tracking** — Visual progress bars on tasks (0-100%)
- 🧠 **Model & Token Telemetry** — Track which AI model performed work and token usage
- ⛔ **Blocked Task Tracking** — Tasks can be marked blocked with a reason

## Quick Start

### Prerequisites

- Node.js 18+
- npm or yarn

### Installation

```bash
# Clone the repository
git clone https://github.com/yourusername/projectdashboard.git
cd projectdashboard

# Install dependencies
npm install

# Configure environment
cp .env.example .env
# Edit .env and set a strong JWT_SECRET

# Run the server
node server.js
```

### First Run

1. Open `http://localhost:3335` in your browser
2. You'll see a login screen — click "Setup Admin Account"
3. Create your admin username and password
4. You're in! Create your first project and start adding tasks

## Agent Integration

AI agents can use API keys for authentication instead of JWT tokens.

### Create an API Key

```bash
curl -X POST http://localhost:3335/api/v1/keys \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"label": "Ally McBeagle"}'

# Response:
{
  "success": true,
  "data": {
    "id": 1,
    "key": "pd_550e8400-e29b-41d4-a716-446655440000",
    "label": "Ally McBeagle"
  }
}
```

### Use API Key in Requests

```bash
# Set your API key
export DASHBOARD_API_KEY="pd_550e8400-e29b-41d4-a716-446655440000"

# Create a task assigned to this agent (agents may only create tasks
# assigned to their own label, and may only update their own tasks)
curl -X POST http://localhost:3335/api/v1/tasks/project/1 \
  -H "X-API-Key: $DASHBOARD_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"title": "Design new homepage", "priority": "high", "assigned_to": "ally"}'

# Update task status
curl -X PATCH http://localhost:3335/api/v1/tasks/1 \
  -H "X-API-Key: $DASHBOARD_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"status": "done"}'

# Check activity log
curl http://localhost:3335/api/v1/activity?limit=10 \
  -H "X-API-Key: $DASHBOARD_API_KEY"
```

## Agent Telemetry

Agents can send heartbeats to report their status and track token usage across tasks.

### Send Heartbeat

Report agent status and current task:

```bash
# Send heartbeat
curl -H "X-API-Key: YOUR_KEY" -X POST -H "Content-Type: application/json" \
 -d '{"status":"working","model_used":"glm-4.7"}' \
 http://localhost:3335/api/v1/heartbeat
```

**Status values:** `idle`, `working`, `error`

### Track Model and Token Usage

Create tasks with model and token information:

```bash
# Create task with model info
curl -H "X-API-Key: YOUR_KEY" -X POST -H "Content-Type: application/json" \
 -d '{"title":"Build auth module","priority":"high","model_used":"glm-4.7","tokens_in":1500,"tokens_out":500}' \
 http://localhost:3335/api/v1/tasks/project/1
```

Update task progress and cumulative token usage:

```bash
# Update progress
curl -H "X-API-Key: YOUR_KEY" -X PATCH -H "Content-Type: application/json" \
 -d '{"progress":75,"tokens_in":4500,"tokens_out":2100}' \
 http://localhost:3335/api/v1/tasks/1
```

**Auto-complete:** When progress reaches 100%, status is automatically set to `done` and `completed_at` is set.

**Blocked tasks:** Set status to `blocked` and provide a reason:

```bash
curl -H "X-API-Key: YOUR_KEY" -X PATCH -H "Content-Type: application/json" \
 -d '{"status":"blocked","blocked_reason":"Waiting for API key"}' \
 http://localhost:3335/api/v1/tasks/1
```

## Agent Permissions

Agent API keys are scoped by the task's `assigned_to` label (the same label the
key was created with):

- ✅ Agents may read their own queue (`GET /api/v1/tasks/queue/<label>`), create
  tasks assigned to their own label, update status/output/progress on their own
  tasks, and post heartbeats.
- ❌ Agents **cannot** create or delete projects, delete tasks, or create tasks
  assigned to a different label.
- ❌ Agents **cannot** read or modify a task whose `assigned_to` is not their
  own label — attempts return `403 FORBIDDEN`.

All destructive/structural operations (create/delete project, delete task,
create/delete API keys) require a human session.

## API Reference

For complete API documentation, see [docs/API.md](docs/API.md).

### Common Endpoints

#### List Projects
```bash
curl http://localhost:3335/api/v1/projects -H "X-API-Key: YOUR_KEY"
```

#### Create Task
```bash
curl -X POST http://localhost:3335/api/v1/tasks/project/1 \
  -H "X-API-Key: YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"title": "Task name", "priority": "high"}'
```

#### Update Task
```bash
curl -X PATCH http://localhost:3335/api/v1/tasks/1 \
  -H "X-API-Key: YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"status": "done"}'
```

#### List Activity
```bash
curl http://localhost:3335/api/v1/activity?limit=20 -H "X-API-Key: YOUR_KEY"
```

## Configuration

Environment variables in `.env`:

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `JWT_SECRET` | Secret key for JWT token signing; server refuses to start without it | - | ✅ Yes |
| `PORT` | HTTP server port | `3335` | No |
| `TRUST_PROXY` | Hop count for `X-Forwarded-For` / `X-Forwarded-Proto` when behind a reverse proxy (e.g. Pangolin/Traefik). Leave unset with no proxy | `0` (none) | No |
| `DEBUG_LOGIN_IP` | Set to `1` to log `req.ip` / `req.ips` / `X-Forwarded-For` on every login attempt (no credentials logged). Use it to verify `TRUST_PROXY` resolves the true client IP | unset | No |
| `COOKIE_SECURE` | `Secure` flag on the session cookie. Keep `true` behind HTTPS; **plain-HTTP-only deployments must set `false`** or the login cookie is silently dropped and you can never log in | `true` | No |

**Generate a strong `JWT_SECRET`:**
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

> **TRUST_PROXY warning:** a too-permissive value lets clients spoof
> `X-Forwarded-For` and bypass the login rate limit; a missing value behind a
> proxy makes every request look like it comes from the proxy's IP, so all
> users share one rate-limit bucket and Secure/CSRF origin checks misbehave.
> Set `TRUST_PROXY=1` when a reverse proxy is in front, and leave it unset
> otherwise. **Verify it:** set `DEBUG_LOGIN_IP=1`, log in once through the
> proxy, and check the `login attempt ip=... ips=... xff=...` log line —
> `req.ip` must be the real client IP. If it shows an internal hop
> (tunnel/edge IP), increase `TRUST_PROXY` by one per untrusted hop that
> appends to `X-Forwarded-For`.

## Login rate limiting

`POST /auth/login` and `POST /auth/setup` are rate limited: 8 attempts per 15
minutes per client IP **and** per attempted username. The limiter keys on the
client IP as resolved via `TRUST_PROXY` (so it works behind a reverse proxy)
and emits standard headers on every response so enforcement is observable:

- `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (RFC 9707)
- `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (legacy aliases)
- `Retry-After` (seconds) on the `429` response

Check it from outside (through your real proxy chain):

```bash
for i in $(seq 1 9); do
  curl -s -o /dev/null -w "attempt $i: %{http_code}\n" \
    -X POST https://your-host/api/v1/auth/login \
    -H 'Content-Type: application/json' \
    -d '{"username":"admin","password":"wrong"}'
done
# attempts 1-8: 401, attempt 9: 429 with Retry-After
```

> **If you never get a 429 through the public URL:** a plain-text `401
> Unauthorized` (no JSON body, no `X-Powered-By` header, and also returned for
> public routes like `/health`) means an access-control layer in front of the
> app (e.g. Pangolin site auth) is answering before NeonPrompt sees the
> request. The app-side limiter cannot engage on requests that never reach the
> app — allow `/api/v1/auth/login` (or the app generally) through the proxy's
> auth, then re-run the loop above.

Buckets are in-memory per process. Run a single PM2 fork (no cluster mode /
`-i N`) — with multiple workers, each worker keeps its own buckets and the
effective limit multiplies by the worker count.

## Docker

### Build

```bash
docker build -t project-dashboard .
```

### Run

```bash
docker run -d \
  --name project-dashboard \
  -p 3335:3335 \
  -e JWT_SECRET=your-random-secret-key-here \
  -e TRUST_PROXY=1 \
  -v $(pwd)/data:/app/data \
  project-dashboard
```

If the container is served over plain HTTP (no TLS in front), add
`-e COOKIE_SECURE=false`, or the browser will drop the login cookie.

The database will persist in the `data/` volume.

## Database Schema

The dashboard uses SQLite with the following tables:

- `users` — Admin accounts (JWT auth)
- `api_keys` — API keys for agent access
- `projects` — Project records
- `tasks` — Task records with status, priority, assignments
- `activity_log` — Audit trail of all actions
- `agent_heartbeats` — Real-time agent status monitoring

Database migrations are automatically applied on startup.

## Development

```bash
# Run in development mode with auto-restart
npm run dev

# Run tests
npm test

# Run database migrations manually
node src/db.js migrate
```

## Troubleshooting

### Setup Already Completed

If you see "Setup already completed" when trying to create an admin account:

1. The users table already has records
2. Log in with existing credentials
3. Or reset the database: `rm data/tasks.db` and restart

### API Key Not Working

- Ensure you're using the `X-API-Key` header (not `Authorization`)
- Check the key starts with `pd_`
- Verify the key hasn't been deleted

### Port Already in Use

Change the port in `.env`:
```
PORT=3336
```

## License

MIT License — see [LICENSE](LICENSE) for details.

## Contributing

Contributions welcome! Please read the contributing guidelines and submit pull requests to the main branch.

## Support

- 📖 [Documentation](docs/API.md)
- 🐛 [Issue Tracker](https://github.com/yourusername/projectdashboard/issues)
- 💬 [Discord](https://discord.gg/your-invite)

---

Made with 🔮 by Hugo Angulo
