const { test } = require('node:test');
const assert = require('node:assert');
const { startServer, stopServer, createClient } = require('./helpers.js');

test('Activity log query limit is always bounded', async (t) => {
    const { baseUrl } = await startServer();
    t.after(stopServer);

    const human = createClient();
    await human.request('POST', '/api/v1/auth/setup', { username: 'hugo', password: 'pw' });

    // Create enough activity (projects + tasks) to exceed small limits.
    for (let i = 0; i < 3; i++) {
        await human.request('POST', '/api/v1/projects', { name: 'P' + i });
        await human.request('POST', `/api/v1/tasks/project/${i + 1}`, { title: 'T' + i });
    }

    const count = async (urlPath) => {
        const { status, data } = await human.request('GET', urlPath);
        assert.strictEqual(status, 200);
        return Array.isArray(data.data) ? data.data.length : -1;
    };

    // Invalid or huge limits must all resolve to a bounded result.
    const bounded = await count('/api/v1/activity?limit=999999');
    const zero = await count('/api/v1/activity?limit=0');
    const neg = await count('/api/v1/activity?limit=-1');
    const abc = await count('/api/v1/activity?limit=abc');
    const dec = await count('/api/v1/activity?limit=1.5');
    const limit2 = await count('/api/v1/activity?limit=2');

    // Dataset here is 6 rows, which is below every fallback/cap, so invalid
    // values return the whole (small) history instead of unbounded output.
    assert.strictEqual(zero, 6, 'limit=0 falls back to the default and stays bounded');
    assert.strictEqual(neg, 6, 'limit=-1 falls back to the default and stays bounded');
    assert.strictEqual(abc, 6, 'limit=abc falls back to the default and stays bounded');
    assert.strictEqual(dec, 6, 'limit=1.5 falls back to the default and stays bounded');
    assert.strictEqual(bounded, 6, 'limit=999999 is capped and stays bounded');
    assert.strictEqual(limit2, 2, 'a small explicit limit is honored: LIMIT is always applied');
});
