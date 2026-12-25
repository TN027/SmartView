import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import worker from '../worker.js';

function createMinimalEnv() {
    return {
        MY_DB: {
            prepare() {
                const stmt = {
                    bind() { return stmt; },
                    async first() { return { ok: 1 }; },
                    async all() { return { results: [] }; },
                    async run() { return { meta: { changes: 0 } }; },
                };
                return stmt;
            },
            async batch() { return []; },
        },
    };
}

function extractInlineScripts(html) {
    return [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(
        (m, idx) => ({ idx, code: m[1] })
    );
}

test('Rendered /admin HTML contains zero JS syntax errors and declares required login/dashboard elements & listeners', async () => {
    const res = await worker.fetch(
        new Request('https://iptv-ultra-api.shlokpatel303345.workers.dev/admin'),
        createMinimalEnv()
    );
    assert.equal(res.status, 200);
    const html = await res.text();

    // Parse every executable <script> block using V8 vm.Script (exact browser parse check!).
    const scripts = extractInlineScripts(html);
    assert.ok(scripts.length >= 1, 'Expected at least one inline <script> in /admin HTML');
    for (const s of scripts) {
        assert.doesNotThrow(
            () => new vm.Script(s.code, { filename: `admin-script-${s.idx}.js` }),
            `Generated /admin script #${s.idx} has a JavaScript syntax error`
        );
    }

    // Verify no unescaped broken confirm("..."" pattern exists.
    assert.equal(scripts.some((s) => s.code.includes('"" +')), false);

    // Verify favicon link is embedded so no 404 console error occurs.
    assert.ok(html.includes('rel="icon"'));

    // Verify required login & admin DOM elements exist.
    for (const id of [
        'authSection',
        'authForm',
        'inUser',
        'inPass',
        'btnAuthSubmit',
        'authErr',
        'appSection',
        'btnLogout',
        'kpiGrid',
        'devicesBody',
        'paymentsBody',
        'auditBody',
        'modalBg',
        'modalBox',
    ]) {
        assert.ok(html.includes(`id="${id}"`), `Missing required element #${id}`);
    }

    // Verify required event listeners & owner actions are wired.
    const combinedJs = scripts.map((s) => s.code).join('\n');
    for (const expected of [
        '$("authForm").addEventListener("submit"',
        '$("btnLogout").addEventListener("click"',
        'openIptvConfigModal',
        'openContentPermissionsModal',
        'openCustomerEditModal',
        'openDisplayModeModal',
        'openDeviceAuditModal',
        'openApproveModal',
        'openExtendModal',
        'openPriceModal',
        'checkSession();',
    ]) {
        assert.ok(combinedJs.includes(expected), `Missing required JS handler: ${expected}`);
    }
});

test('Rendered /pay/:token mobile HTML contains zero JS syntax errors', async () => {
    const res = await worker.fetch(
        new Request('https://iptv-ultra-api.shlokpatel303345.workers.dev/pay/0123456789abcdef0123456789abcdef'),
        createMinimalEnv()
    );
    assert.equal(res.status, 200);
    const html = await res.text();
    const scripts = extractInlineScripts(html);
    assert.ok(scripts.length >= 1);
    for (const s of scripts) {
        assert.doesNotThrow(
            () => new vm.Script(s.code, { filename: `mobile-script-${s.idx}.js` }),
            `Generated /pay script #${s.idx} has a JavaScript syntax error`
        );
    }
});

test('GET /favicon.ico returns 200 SVG icon (prevents 404 console error)', async () => {
    const res = await worker.fetch(
        new Request('https://iptv-ultra-api.shlokpatel303345.workers.dev/favicon.ico'),
        createMinimalEnv()
    );
    assert.equal(res.status, 200);
    assert.ok((res.headers.get('content-type') || '').includes('image/svg+xml'));
});

test('Owner login supports username with internal space and rejects wrong password', async () => {
    const encoder = new TextEncoder();
    const salt = new Uint8Array(16).fill(7);
    const km = await crypto.subtle.importKey('raw', encoder.encode('test-secret-pass'), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, km, 256);
    const b64 = (arr) => btoa(String.fromCharCode(...arr));
    const storedHash = `pbkdf2_sha256$100000$${b64(salt)}$${b64(new Uint8Array(bits))}`;

    const sessions = [];
    const env = {
        ADMIN_USERNAME: 'Owner With Space',
        ADMIN_PASSWORD_HASH: storedHash,
        MY_DB: {
            prepare(sql) {
                const stmt = {
                    bind(...args) { stmt._args = args; return stmt; },
                    async first() { return null; },
                    async all() { return { results: [] }; },
                    async run() {
                        if (sql.includes('INSERT INTO admin_sessions')) sessions.push(stmt._args);
                        return { meta: { changes: 1 } };
                    },
                };
                return stmt;
            },
            async batch() { return []; },
        },
    };

    const badRes = await worker.fetch(
        new Request('https://sv.test/api/admin/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://sv.test' },
            body: JSON.stringify({ username: 'Owner With Space', password: 'wrong' }),
        }),
        env
    );
    assert.equal(badRes.status, 401);

    const okRes = await worker.fetch(
        new Request('https://sv.test/api/admin/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://sv.test' },
            body: JSON.stringify({ username: 'Owner With Space', password: 'test-secret-pass' }),
        }),
        env
    );
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.authenticated, true);
    assert.equal(body.username, 'Owner With Space');
    assert.ok((okRes.headers.get('set-cookie') || '').includes('HttpOnly'));
    assert.ok((okRes.headers.get('set-cookie') || '').includes('SameSite=Strict'));
    assert.equal(sessions.length, 1);
});
