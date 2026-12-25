import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import worker from '../worker.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;

function b64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

async function genDevice() {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const spki = await crypto.subtle.exportKey('spki', kp.publicKey);
    return { privateKey: kp.privateKey, publicKeySpki: b64(new Uint8Array(spki)) };
}

async function sign(priv, msg) {
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, new TextEncoder().encode(msg));
    return b64(new Uint8Array(sig));
}

function createPrepD1() {
    const tables = {
        devices: [],
        licenses: [],
        device_challenges: [],
        admin_sessions: [{ username: 'Owner', csrf_token: 'csrf1', expires_at: Math.floor(Date.now() / 1000) + 3600 }],
        rate_limits: [],
        audit_logs: [],
        app_settings: [{ id: 1, currency: 'INR', allow_payment_proof: 0, support_contact: 'Developed by RaviPatidar' }],
        device_iptv_policies: [],
        device_iptv_configs: [],
        device_content_permissions: [],
        device_permission_sync_state: [],
        device_catalog_sync_state: [],
        device_catalog_items: [],
    };
    let nextId = 1;
    function prepare(sql) {
        const s = sql.replace(/\s+/g, ' ').trim();
        let binds = [];
        const stmt = {
            bind(...a) { binds = a; return stmt; },
            async first() {
                if (s.includes('FROM rate_limits')) return tables.rate_limits.find((r) => r.bucket_key === binds[0]) || null;
                if (s.includes('FROM admin_sessions')) return tables.admin_sessions[0];
                if (s.includes('FROM devices WHERE device_id = ?')) return tables.devices.find((d) => d.device_id === binds[0]) || null;
                if (s.includes('FROM devices WHERE activation_code = ?')) return tables.devices.find((d) => d.activation_code === binds[0]) || null;
                if (s.includes('FROM device_challenges')) return tables.device_challenges.find((c) => c.nonce === binds[0]) || null;
                if (s.includes('FROM licenses WHERE active_device_id = ?')) return tables.licenses.find((l) => l.active_device_id === binds[0]) || null;
                if (s.includes('FROM device_iptv_policies')) return tables.device_iptv_policies.find((p) => p.device_id === binds[0]) || null;
                if (s.includes('SELECT id, revision FROM device_iptv_configs')) return tables.device_iptv_configs.find((c) => c.device_id === binds[0] && c.source_key === binds[1]) || null;
                if (s.includes('SELECT 1 FROM device_iptv_configs')) return tables.device_iptv_configs.find((c) => c.device_id === binds[0] && c.source_key === binds[1]) ? { 1: 1 } : null;
                if (s.includes('FROM device_permission_sync_state')) return tables.device_permission_sync_state.find((p) => p.device_id === binds[0]) || null;
                if (s.includes('FROM app_settings')) return tables.app_settings[0];
                return null;
            },
            async all() {
                if (s.includes('INNER JOIN device_iptv_configs')) {
                    const out = [];
                    for (const cs of tables.device_catalog_sync_state) {
                        if (cs.device_id !== binds[0] || !cs.refresh_requested_at) continue;
                        const cfg = tables.device_iptv_configs.find((c) => c.device_id === cs.device_id && c.source_key === cs.source_key && c.enabled === 1);
                        if (cfg) out.push(cfg);
                    }
                    return { results: out };
                }
                if (s.includes('GROUP BY content_type')) {
                    const m = new Map();
                    for (const it of tables.device_catalog_items) {
                        if (it.device_id === binds[0] && it.source_key === binds[1]) {
                            m.set(it.content_type, (m.get(it.content_type) || 0) + 1);
                        }
                    }
                    return { results: Array.from(m.entries()).map(([content_type, cnt]) => ({ content_type, cnt })) };
                }
                if (s.includes('FROM device_iptv_configs WHERE device_id = ?')) return { results: tables.device_iptv_configs.filter((c) => c.device_id === binds[0]) };
                if (s.includes('FROM device_catalog_sync_state WHERE device_id = ?')) return { results: tables.device_catalog_sync_state.filter((c) => c.device_id === binds[0]) };
                if (s.includes('FROM device_content_permissions WHERE device_id = ?')) return { results: tables.device_content_permissions.filter((c) => c.device_id === binds[0]) };
                if (s.includes('FROM device_catalog_items WHERE device_id = ?')) return { results: tables.device_catalog_items.filter((i) => i.device_id === binds[0] && i.source_key === binds[1] && i.content_type === binds[2]) };
                return { results: [] };
            },
            async run() {
                if (s.startsWith('INSERT INTO devices')) {
                    tables.devices.push({ device_id: binds[0], activation_code: binds[1], public_key_spki: binds[2], public_key_hash: binds[3], status: 'PENDING_PAYMENT', status_reason: '' });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_iptv_policies')) {
                    const existing = tables.device_iptv_policies.find((p) => p.device_id === binds[0]);
                    if (!existing) tables.device_iptv_policies.push({ device_id: binds[0], managed_only: 1, config_revision: 1 });
                    else { existing.managed_only = 1; existing.config_revision += 1; }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_iptv_policies SET managed_only = ?')) {
                    const p = tables.device_iptv_policies.find((x) => x.device_id === binds[1]);
                    if (p) p.managed_only = binds[0];
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_iptv_configs')) {
                    tables.device_iptv_configs.push({
                        id: nextId++,
                        device_id: binds[0], source_key: binds[1], source_type: binds[2], display_name: binds[3],
                        enabled: binds[4], revision: binds[5], config_encrypted: binds[6], config_iv: binds[7], key_version: binds[8],
                    });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_content_permissions')) {
                    const existing = tables.device_content_permissions.find((p) => p.device_id === binds[0] && p.source_key === binds[1] && p.content_type === binds[2]);
                    if (!existing) tables.device_content_permissions.push({ device_id: binds[0], source_key: binds[1], content_type: binds[2], mode: s.includes("'DISABLE_ALL'") ? 'DISABLE_ALL' : binds[3], selected_ids_json: '[]', selected_categories_json: '[]' });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_permission_sync_state')) {
                    const ex = tables.device_permission_sync_state.find((p) => p.device_id === binds[0]);
                    if (!ex) tables.device_permission_sync_state.push({ device_id: binds[0], permission_revision: 1 });
                    else ex.permission_revision += 1;
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_challenges')) {
                    tables.device_challenges.push({ nonce: binds[0], device_id: binds[1], expires_at: binds[2], used: 0 });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_challenges SET used = 1')) {
                    const c = tables.device_challenges.find((x) => x.nonce === binds[0] && x.used === 0);
                    if (!c) return { meta: { changes: 0 } };
                    c.used = 1;
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_catalog_sync_state')) {
                    const ex = tables.device_catalog_sync_state.find((x) => x.device_id === binds[0] && x.source_key === binds[1]);
                    if (s.includes("VALUES (?, ?, 1, ?, 'PENDING'")) {
                        if (!ex) tables.device_catalog_sync_state.push({ device_id: binds[0], source_key: binds[1], refresh_requested_at: binds[2], sync_status: 'PENDING', live_count: 0, movie_count: 0, series_count: 0, catchup_count: 0 });
                        else { ex.refresh_requested_at = binds[2]; ex.sync_status = 'PENDING'; }
                    } else {
                        const row = ex || { device_id: binds[0], source_key: binds[1] };
                        row.live_count = binds[2]; row.movie_count = binds[3]; row.series_count = binds[4]; row.catchup_count = binds[5];
                        row.refresh_requested_at = null; row.sync_status = 'SYNCED';
                        if (!ex) tables.device_catalog_sync_state.push(row);
                    }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_catalog_items')) {
                    tables.device_catalog_items.push({
                        device_id: binds[0], source_key: binds[1], content_type: binds[2],
                        content_id: binds[3], category_id: binds[4], category_name: binds[5], title: binds[6], has_catchup: binds[7],
                    });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO licenses')) {
                    tables.licenses.push({ id: nextId++, license_key: binds[0], active_device_id: binds[1], status: 'ACTIVE', is_lifetime: 1 });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("UPDATE devices SET status = 'ACTIVE'")) {
                    const d = tables.devices.find((x) => x.device_id === binds[2]);
                    if (d) d.status = 'ACTIVE';
                    return { meta: { changes: 1 } };
                }
                return { meta: { changes: 1 } };
            },
        };
        return stmt;
    }
    return { tables, db: { prepare, async batch(stmts) { for (const st of stmts) await st.run(); return []; } } };
}

test('Pre-approval workflow: pending device defaults to managed_only + DISABLE_ALL, runs catalog-prep & upload while STILL blocked from normal playback config', async () => {
    const key = b64(crypto.getRandomValues(new Uint8Array(32)));
    const { tables, db } = createPrepD1();
    const env = { MY_DB: db, IPTV_CONFIG_ENCRYPTION_KEY: key };
    const dev = await genDevice();
    const deviceId = 'sv-prep-pending-device-01';

    // 1. Register pending device -> mandatory managed_only = 1
    const reg = await (await worker.fetch(new Request('https://sv.test/api/device/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, public_key_spki: dev.publicKeySpki, platform: 'android-tv' }),
    }), env)).json();
    assert.equal(reg.ok, true);
    assert.equal(reg.license_status, 'PENDING_PAYMENT');
    assert.equal(tables.device_iptv_policies[0].managed_only, 1);

    // 2. Owner tries to disable managed_only -> stays enforced (1)!
    const adminHdr = { 'Content-Type': 'application/json', Origin: 'https://sv.test', Cookie: 'smartview_admin_sid=' + 'x'.repeat(64), 'X-CSRF-Token': 'csrf1' };
    const polRes = await (await worker.fetch(new Request('https://sv.test/api/admin/device/iptv-config/policy', {
        method: 'POST', headers: adminHdr, body: JSON.stringify({ device_id: deviceId, managed_only: false }),
    }), env)).json();
    assert.equal(polRes.managed_only, true);
    assert.equal(tables.device_iptv_policies[0].managed_only, 1);

    // 3. Owner assigns Stalker source while device is PENDING -> creates 4 default-deny DISABLE_ALL rules!
    const saveCfg = await (await worker.fetch(new Request('https://sv.test/api/admin/device/iptv-config/save', {
        method: 'POST', headers: adminHdr,
        body: JSON.stringify({ device_id: deviceId, source_type: 'stalker', enabled: true, config: { displayName: 'Portal A', portalUrl: 'https://portal.example.com/c/', macAddress: '00:1A:79:11:22:33' } }),
    }), env)).json();
    assert.equal(saveCfg.ok, true);
    const sourceKey = saveCfg.source_key;
    assert.equal(tables.device_content_permissions.length, 4);
    assert.ok(tables.device_content_permissions.every((r) => r.mode === 'DISABLE_ALL'));

    // 4. Pending device is STILL BLOCKED from normal /api/device/iptv-config (403)!
    const chal1 = await (await worker.fetch(new Request('https://sv.test/api/device/challenge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: deviceId }),
    }), env)).json();
    const cfgBlocked = await worker.fetch(new Request('https://sv.test/api/device/iptv-config', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, nonce: chal1.nonce, challenge_signature: await sign(dev.privateKey, `${deviceId}:${chal1.nonce}`) }),
    }), env);
    assert.equal(cfgBlocked.status, 403);

    // 5. Owner requests catalog refresh -> pending device CAN pull catalog-prep job (with playback_authorized: false)!
    await worker.fetch(new Request('https://sv.test/api/admin/device/catalog/refresh', {
        method: 'POST', headers: adminHdr, body: JSON.stringify({ device_id: deviceId, source_key: sourceKey }),
    }), env);
    const chal2 = await (await worker.fetch(new Request('https://sv.test/api/device/challenge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: deviceId }),
    }), env)).json();
    const prepRes = await (await worker.fetch(new Request('https://sv.test/api/device/catalog-prep', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, nonce: chal2.nonce, challenge_signature: await sign(dev.privateKey, `${deviceId}:${chal2.nonce}`) }),
    }), env)).json();
    assert.equal(prepRes.ok, true);
    assert.equal(prepRes.playback_authorized, false);
    assert.equal(prepRes.jobs.length, 1);
    assert.equal(prepRes.jobs[0].source_key, sourceKey);

    // 6. Pending device uploads live + movie metadata while STILL pending!
    for (const [ct, id, title] of [['live', '101', 'Sports HD'], ['movie', '201', 'Action Film'], ['series', '301', 'Drama Show']]) {
        const ch = await (await worker.fetch(new Request('https://sv.test/api/device/challenge', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: deviceId }),
        }), env)).json();
        const up = await (await worker.fetch(new Request('https://sv.test/api/device/catalog-upload', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                device_id: deviceId, nonce: ch.nonce, challenge_signature: await sign(dev.privateKey, `${deviceId}:${ch.nonce}`),
                source_key: sourceKey, content_type: ct, items: [{ content_id: id, category_id: 'c1', category_name: 'Main', title }],
                replace: true, final_chunk: ct === 'series',
            }),
        }), env)).json();
        assert.equal(up.ok, true);
    }

    // 7. Approval summary reports exact default-deny blocked counts!
    const sum = await (await worker.fetch(new Request(`https://sv.test/api/admin/device/approval-summary?device_id=${deviceId}`, { headers: adminHdr }), env)).json();
    assert.equal(sum.ok, true);
    assert.equal(sum.catalog_status, 'SYNCED');
    assert.equal(sum.totals.live.total, 1);
    assert.equal(sum.totals.live.blocked, 1);
    assert.equal(sum.totals.movie.blocked, 1);
    assert.equal(sum.totals.series.blocked, 1);
});
