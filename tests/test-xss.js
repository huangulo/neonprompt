/**
 * Stored-XSS regression test for public/index.html.
 * Loads the real page and drives the real renderers (loadAgents, loadProjects,
 * loadTasks) with attacker-controlled payloads, then asserts the payloads
 * render as literal text and never execute or inject elements.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const PAGE = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

const PAYLOADS = [
    '<img src=x onerror="window.__xss=1">',
    '<script>window.__xss=2<\/script>',
    '<svg onload="window.__xss=3">',
    '<a href="javascript:window.__xss=4">click</a>'
];

function buildDom() {
    const dom = new JSDOM(PAGE, {
        runScripts: 'dangerously',
        pretendToBeVisual: true,
        beforeParse(window) {
            // Install stubs before any page script runs: index.html eagerly
            // calls loadProjects() and starts a 30s agent-refresh interval at
            // module scope, which would otherwise reject on missing fetch/alert.
            window.fetch = async (url) => {
                const pathname = String(url).replace(/^.*?\/\/[^/]+/, '');
                let data;
                if (pathname.startsWith('/api/v1/agents')) {
                    data = [{ agent_label: PAYLOADS[0], status: 'working', current_task_title: PAYLOADS[1] }];
                } else if (pathname.startsWith('/api/v1/projects')) {
                    data = [{ id: 1, name: PAYLOADS[1] }];
                } else if (pathname.startsWith('/api/v1/tasks/')) {
                    data = [{
                        id: 1, title: PAYLOADS[1], status: 'blocked', priority: 'high',
                        assigned_to: PAYLOADS[0], blocked_reason: PAYLOADS[2], progress: 50,
                        model_used: PAYLOADS[0], tokens_in: 1, tokens_out: 2,
                        prompt: PAYLOADS[2], output: PAYLOADS[1]
                    }];
                } else {
                    data = [];
                }
                return { status: 200, ok: true, json: async () => ({ success: true, data }) };
            };
            window.alert = () => {};
        }
    });
    const { window } = dom;
    // Cancel the 30s agent-refresh interval created during page load so
    // nothing fires after the test window closes.
    for (const id of window._fakeTimers ? Object.keys(window._fakeTimers._timers) : []) {
        window.clearInterval(id);
    }
    window.setInterval = () => {};
    return dom;
}

test('stored payloads render as text and never execute (stored XSS)', async (t) => {
    const dom = buildDom();
    const win = dom.window;
    const doc = win.document;
    // jsdom keeps the event loop alive until the window is closed; guarantee
    // cleanup even when an assertion throws.
    t.after(() => dom.window.close());

    await win.loadAgents();
    await win.loadProjects();
    await win.selectProject(1, 'sel');
    await win.loadTasks();

    // 1) No script executed anywhere.
    assert.strictEqual(win.__xss, undefined, 'payload handlers must not run');

    // 2) Payloads exist only as literal text, never as elements.
    assert.ok(doc.body.textContent.includes('<img src=x onerror'),
        'img payload visible as text');
    assert.ok(doc.body.textContent.includes('<script>'),
        'script payload visible as text');
    assert.ok(doc.body.textContent.includes('<svg onload'),
        'svg payload visible as text');
    assert.strictEqual(doc.querySelector('.task-item img'), null,
        'no injected <img> element');
    // The page has its own legitimate inline <script>; what must NOT exist is
    // a script element carrying an injected payload.
    const injectedScript = [...doc.querySelectorAll('script')]
        .filter((s) => s.textContent.includes(PAYLOADS[1]));
    assert.deepStrictEqual(injectedScript, [],
        'no injected <script> element carrying the payload');
    assert.strictEqual(doc.querySelector('.task-item svg'), null,
        'no injected <svg> element');

    // 3) The output textarea carries the payload as a value, not markup.
    const textarea = doc.getElementById('output-textarea-1');
    assert.ok(textarea, 'output textarea rendered');
    assert.strictEqual(textarea.value, PAYLOADS[1], 'textarea value is the raw payload');

    // 4) The blockquote/blocked-reason shows the payload as text.
    assert.ok(doc.querySelector('.blocked-reason').textContent.includes('<svg onload'),
        'blocked reason rendered as text');
});

test('no per-item rendering route uses data-derived HTML (grep guard)', () => {
    // Sanity check: renderers must not build markup from API data.
    const script = PAGE.slice(PAGE.indexOf('<script>'));
    // The only data-to-HTML interpolation with a string sink would be
    // template literals; static ids/numeric args passed through onclick
    // are safe. Load that view and confirm.
    assert.ok(!PAGE.match(/innerHTML\s*=/), 'no innerHTML writes remain in index.html');
});
