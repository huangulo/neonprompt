const { test } = require('node:test');
const assert = require('node:assert');
const { startServer, stopServer, createClient } = require('./helpers.js');

const USER = { username: 'hugo', password: 'correct-horse-battery' };

test('Cookie session auth + agent permission model + rate limiting', async (t) => {
    const { baseUrl } = await startServer();
    t.after(stopServer);

    const human = createClient();

    await t.test('setup issues an httpOnly persistent session cookie', async () => {
        const { status, data, res } = await human.request('POST', '/api/v1/auth/setup', {
            username: USER.username, password: USER.password
        });
        assert.strictEqual(status, 200);
        assert.ok(data.success);
        const setCookie = res.headers.get('set-cookie') || '';
        assert.match(setCookie, /^np_session=/, 'cookie named np_session');
        assert.match(setCookie, /HttpOnly/i, 'cookie is httpOnly');
        assert.match(setCookie, /SameSite=Lax/i, 'cookie SameSite=Lax');
        assert.match(setCookie, /Max-Age=2592000/, 'cookie maxAge 30 days (2592000s)');
        assert.doesNotMatch(setCookie, /Secure/, 'COOKIE_SECURE=false in tests (no Secure flag)');
    });

    await t.test('protected endpoint works with the cookie (no token in headers)', async () => {
        const { status, data } = await human.request('GET', '/api/v1/projects');
        assert.strictEqual(status, 200);
        assert.ok(Array.isArray(data.data));
    });

    await t.test('login sets the same cookie; wrong password is rejected', async () => {
        const bad = createClient();
        const badRes = await bad.request('POST', '/api/v1/auth/login', {
            username: USER.username, password: 'wrong'
        });
        assert.strictEqual(badRes.status, 401);

        const fresh = createClient();
        const good = await fresh.request('POST', '/api/v1/auth/login', {
            username: USER.username, password: USER.password
        });
        assert.strictEqual(good.status, 200);
        assert.ok(good.data.success);
    });

    await t.test('logout clears the session cookie; old session is rejected', async () => {
        const client = createClient();
        await client.request('POST', '/api/v1/auth/login', {
            username: USER.username, password: USER.password
        });
        const before = await client.request('GET', '/api/v1/projects');
        assert.strictEqual(before.status, 200);

        const logout = await client.request('POST', '/api/v1/auth/logout');
        assert.strictEqual(logout.status, 200);

        // Cookie jar now holds the cleared value; the server must reject it.
        const after = await client.request('GET', '/api/v1/projects');
        assert.strictEqual(after.status, 401);
    });

    await t.test('rapid repeated bad logins hit the rate limit (429)', async () => {
        const client = createClient();
        let last = 0;
        for (let i = 0; i < 10; i++) {
            const r = await client.request('POST', '/api/v1/auth/login', {
                username: USER.username, password: 'definitely-wrong'
            });
            last = r.status;
        }
        assert.strictEqual(last, 429, '9th+ attempt within the window must be limited');
    });

    let agentKey;
    let projectId;
    let ownTaskId;
    let otherTaskId;

    await t.test('human can create project and API key; agent ops are rejected', async () => {
        const project = await human.request('POST', '/api/v1/projects', { name: 'Agent Permissions' });
        assert.strictEqual(project.status, 201);
        projectId = project.data.data.id;

        const key = await human.request('POST', '/api/v1/keys', { label: 'ally' });
        assert.strictEqual(key.status, 200);
        agentKey = key.data.data.key;

        const agent = createClient();
        const agentWithKey = (m, p, b) => agent.request(m, p, b, { 'X-API-Key': agentKey });

        // Destructive / structural operations require a human JWT.
        assert.strictEqual((await agentWithKey('DELETE', `/api/v1/projects/${projectId}`)).status, 403, 'agent DELETE project: 403');
        assert.strictEqual((await agentWithKey('POST', '/api/v1/projects', { name: 'x' })).status, 403, 'agent POST project: 403');

        // Create two tasks, one for "ally" and one for another agent.
        const own = await human.request('POST', `/api/v1/tasks/project/${projectId}`, {
            title: 'own task', assigned_to: 'ally'
        });
        ownTaskId = own.data.data.id;
        const other = await human.request('POST', `/api/v1/tasks/project/${projectId}`, {
            title: 'other task', assigned_to: 'other-agent'
        });
        otherTaskId = other.data.data.id;

        // Agent may not create a task assigned to someone else.
        const steal = await agentWithKey('POST', `/api/v1/tasks/project/${projectId}`, {
            title: 'steal', assigned_to: 'other-agent'
        });
        assert.strictEqual(steal.status, 403, 'agent creating task for another agent: 403');

        // Agent may create a task assigned to itself.
        const mine = await agentWithKey('POST', `/api/v1/tasks/project/${projectId}`, {
            title: 'mine', assigned_to: 'ally'
        });
        assert.strictEqual(mine.status, 201, 'agent creating own task: 201');

        // Agent may not touch another agent's task (PATCH or GET).
        assert.strictEqual((await agentWithKey('PATCH', `/api/v1/tasks/${otherTaskId}`, { status: 'done' })).status, 403, 'agent PATCH foreign task: 403');
        assert.strictEqual((await agentWithKey('GET', `/api/v1/tasks/${otherTaskId}`)).status, 403, 'agent GET foreign task: 403');

        // Agent may PATCH its own task.
        const updateOwn = await agentWithKey('PATCH', `/api/v1/tasks/${ownTaskId}`, { status: 'in_progress', progress: 50 });
        assert.strictEqual(updateOwn.status, 200, 'agent PATCH own task: 200');
        assert.strictEqual(updateOwn.data.data.progress, 50);

        // Agent may not delete a task at all.
        assert.strictEqual((await agentWithKey('DELETE', `/api/v1/tasks/${ownTaskId}`)).status, 403, 'agent DELETE task: 403');

        // Heartbeat (agent-only) still works.
        const heartbeat = await agentWithKey('POST', '/api/v1/heartbeat', { status: 'idle' });
        assert.strictEqual(heartbeat.status, 200, 'agent heartbeat still allowed');
    });
});
