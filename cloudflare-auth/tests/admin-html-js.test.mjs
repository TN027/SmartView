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

    // Verify required event listeners & simplified owner actions are wired.
    const combinedJs = scripts.map((s) => s.code).join('\n');
    for (const expected of [
        '$("authForm").addEventListener("submit"',
        '$("btnLogout").addEventListener("click"',
        'openIptvConfigModal',
        'openCustomerEditModal',
        'openDisplayModeModal',
        'openDeviceAuditModal',
        'openApproveModal',
        'Approve Device',
        'Managed-Only Mode: MANDATORY (ON)',
        'openExtendModal',
        'openPriceModal',
        'checkSession();',
    ]) {
        assert.ok(combinedJs.includes(expected), `Missing required JS handler: ${expected}`);
    }
    // Verify retired individual content permission UI is completely removed from /admin.
    for (const removed of [
        'openContentPermissionsModal',
        'Manage Channels & Content',
        'Load Channels',
        'Refresh via Device',
        'Allow Selected Only',
        'Block Selected Content',
        'Disable All Content',
        'Check All (Full Catalog)',
        'Uncheck All (Full Catalog)',
        'Copy To Device...',
    ]) {
        assert.ok(!combinedJs.includes(removed) && !html.includes(removed), `Retired permission UI must be removed: ${removed}`);
    }
    assert.ok(html.includes('Developed by RaviPatidar'));
    assert.ok(html.includes('SHLOK07'));
    assert.ok(!html.includes('Made by Ravi Patidar · TN027'));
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

test('Public /api/app/settings exposes WhatsApp approval and NEVER exposes legacy UPI', async () => {
    const res = await worker.fetch(
        new Request('https://sv.test/api/app/settings'),
        {
            MY_DB: {
                prepare() {
                    const stmt = {
                        bind() { return stmt; },
                        async first() {
                            return {
                                purchase_price: '499',
                                currency: 'INR',
                                upi_id: 'legacy-secret@oksbi',
                                upi_payee_name: 'Legacy',
                                qr_code_url: 'https://example.com/upi-qr.png',
                                payment_instructions: 'Pay via UPI screenshot',
                                allow_payment_proof: 1,
                                support_contact: 'Made by Ravi Patidar',
                            };
                        },
                        async all() { return { results: [] }; },
                        async run() { return { meta: { changes: 0 } }; },
                    };
                    return stmt;
                },
                async batch() { return []; },
            },
        }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.settings.whatsapp_number, '+91 6353017537');
    assert.equal(body.settings.whatsapp_url, 'https://wa.me/916353017537');
    assert.equal(body.settings.contact_name, 'SHLOK07');
    assert.equal(body.settings.support_contact, 'Developed by RaviPatidar');
    assert.equal(body.settings.allow_payment_proof, false);
    assert.equal('upi_id' in body.settings, false);
    assert.equal('upi_payee_name' in body.settings, false);
    assert.equal('qr_code_url' in body.settings, false);
    assert.equal(JSON.stringify(body).toLowerCase().includes('oksbi'), false);
});

test('Direct catalog loader blocks private/loopback SSRF URLs', async () => {
    const kp = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const rawKey = new Uint8Array(await crypto.subtle.exportKey('raw', kp));
    const keyB64 = btoa(String.fromCharCode(...rawKey));
    const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const deviceId = 'sv-ssrf-test-device-001';
    const sourceKey = 'src_ssrf_01';
    const iv = new Uint8Array(12).fill(3);
    const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`${deviceId}:${sourceKey}`) },
        kp,
        new TextEncoder().encode(JSON.stringify({ displayName: 'Local', url: 'http://127.0.0.1:8080/playlist.m3u' }))
    );

    const sessTok = 'a'.repeat(64);
    const env = {
        IPTV_CONFIG_ENCRYPTION_KEY: keyB64,
        MY_DB: {
            prepare(sql) {
                const stmt = {
                    bind() { return stmt; },
                    async first() {
                        if (sql.includes('FROM admin_sessions')) {
                            return { username: 'Owner', csrf_token: 'csrf123', expires_at: Math.floor(Date.now() / 1000) + 3600 };
                        }
                        if (sql.includes('FROM device_iptv_configs')) {
                            return {
                                source_type: 'm3u',
                                display_name: 'Local',
                                config_encrypted: b64u(new Uint8Array(ct)),
                                config_iv: b64u(iv),
                                key_version: 'v1',
                            };
                        }
                        return null;
                    },
                    async all() { return { results: [] }; },
                    async run() { return { meta: { changes: 1 } }; },
                };
                return stmt;
            },
            async batch() { return []; },
        },
    };
    const res = await worker.fetch(
        new Request('https://sv.test/api/admin/device/catalog/load-direct', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Origin: 'https://sv.test',
                Cookie: `smartview_admin_sid=${sessTok}`,
                'X-CSRF-Token': 'csrf123',
            },
            body: JSON.stringify({ device_id: deviceId, source_key: sourceKey }),
        }),
        env
    );
    assert.equal(res.status, 410);
    const data = await res.json();
    assert.equal(data.code, 'retired');
});
