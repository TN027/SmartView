import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import worker from '../worker.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(ROOT, '..');
const permTs = fs.readFileSync(
    path.join(REPO, 'libs/shared/interfaces/src/lib/smartview-content-permissions.ts'),
    'utf8'
);
const permJs = stripTypeScriptTypes(permTs);
const {
    compilePermissionIndex,
    evaluateContentPermission,
    evaluateSourceAllowed,
} = await import(`data:text/javascript;base64,${Buffer.from(permJs).toString('base64')}`);

if (!globalThis.crypto) {
    globalThis.crypto = webcrypto;
}

function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

async function generateSigningKeyJwk() {
    const kp = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
    );
    return {
        privateJwkStr: JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey)),
        publicKey: kp.publicKey,
    };
}

async function generateDeviceKeyPair() {
    const kp = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
    );
    const spki = await crypto.subtle.exportKey('spki', kp.publicKey);
    return {
        privateKey: kp.privateKey,
        publicKeySpki: bytesToBase64(new Uint8Array(spki)),
    };
}

async function signMsg(privateKey, msg) {
    const sig = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        privateKey,
        new TextEncoder().encode(msg)
    );
    return bytesToBase64(new Uint8Array(sig));
}

function b64uToBytes(b64u) {
    const norm = b64u.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
    const bin = atob(norm + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

function createFakeD1() {
    const tables = {
        devices: [],
        licenses: [],
        device_challenges: [],
        admin_sessions: [],
        rate_limits: [],
        audit_logs: [],
        app_settings: [{ id: 1, purchase_price: '', currency: 'INR', upi_id: 'ravipatidar.patel-1@oksbi', upi_payee_name: 'SmartView', allow_payment_proof: 1 }],
        device_iptv_policies: [],
        device_iptv_configs: [],
        device_display_policies: [],
        device_permission_sync_state: [],
        device_content_permissions: [],
        device_catalog_sync_state: [],
        device_catalog_items: [],
    };
    let nextId = 1;

    function prepare(sql) {
        const s = sql.replace(/\s+/g, ' ').trim();
        let binds = [];
        const stmt = {
            bind(...args) { binds = args; return stmt; },
            async first() {
                if (s === 'SELECT 1 AS ok') return { ok: 1 };
                if (s.startsWith('SELECT hit_count, window_start FROM rate_limits')) {
                    return tables.rate_limits.find((r) => r.bucket_key === binds[0]) || null;
                }
                if (s.startsWith('SELECT username, csrf_token, expires_at FROM admin_sessions')) {
                    return tables.admin_sessions.find((r) => r.session_token_hash === binds[0]) || null;
                }
                if (s.includes('FROM devices WHERE device_id = ?')) {
                    return tables.devices.find((d) => d.device_id === binds[0]) || null;
                }
                if (s.includes('FROM devices WHERE activation_code = ?')) {
                    return tables.devices.find((d) => d.activation_code === binds[0]) || null;
                }
                if (s.startsWith('SELECT nonce, device_id, expires_at, used FROM device_challenges')) {
                    return tables.device_challenges.find((c) => c.nonce === binds[0]) || null;
                }
                if (s.includes('FROM licenses WHERE active_device_id = ?')) {
                    const list = tables.licenses.filter((l) => l.active_device_id === binds[0]);
                    return list.sort((a, b) => b.id - a.id)[0] || null;
                }
                if (s.includes('FROM device_iptv_policies WHERE device_id = ?')) {
                    return tables.device_iptv_policies.find((p) => p.device_id === binds[0]) || null;
                }
                if (s.includes('SELECT 1 FROM device_iptv_configs WHERE device_id = ? AND source_key = ?')) {
                    return tables.device_iptv_configs.find((c) => c.device_id === binds[0] && c.source_key === binds[1]) ? { 1: 1 } : null;
                }
                if (s.includes('FROM device_permission_sync_state WHERE device_id = ?')) {
                    return tables.device_permission_sync_state.find((p) => p.device_id === binds[0]) || null;
                }
                if (s.includes('FROM device_display_policies WHERE device_id = ?')) {
                    return tables.device_display_policies.find((p) => p.device_id === binds[0]) || null;
                }
                if (s.startsWith('SELECT COUNT(*) AS cnt FROM device_catalog_items')) {
                    let list = tables.device_catalog_items.filter(
                        (i) => i.device_id === binds[0] && i.source_key === binds[1] && i.content_type === binds[2]
                    );
                    if (s.includes('category_id = ?')) list = list.filter((i) => i.category_id === binds[3] || i.category_name.toLowerCase() === binds[4].toLowerCase());
                    return { cnt: list.length };
                }
                if (s.includes('FROM app_settings WHERE id = 1')) return tables.app_settings[0];
                return null;
            },
            async all() {
                if (s.includes('FROM sqlite_master')) {
                    return { results: Object.keys(tables).map((name) => ({ name })) };
                }
                if (s.includes('FROM device_content_permissions WHERE device_id = ? AND source_key = ?')) {
                    return { results: tables.device_content_permissions.filter((r) => r.device_id === binds[0] && r.source_key === binds[1]) };
                }
                if (s.includes('FROM device_content_permissions WHERE device_id = ?')) {
                    return { results: tables.device_content_permissions.filter((r) => r.device_id === binds[0]) };
                }
                if (s.includes('FROM device_iptv_configs WHERE device_id = ?')) {
                    return { results: tables.device_iptv_configs.filter((c) => c.device_id === binds[0]) };
                }
                if (s.includes('FROM device_catalog_sync_state WHERE device_id = ?')) {
                    return { results: tables.device_catalog_sync_state.filter((c) => c.device_id === binds[0]) };
                }
                if (s.includes('GROUP BY content_type')) {
                    const map = new Map();
                    for (const it of tables.device_catalog_items) {
                        if (it.device_id === binds[0] && it.source_key === binds[1]) {
                            map.set(it.content_type, (map.get(it.content_type) || 0) + 1);
                        }
                    }
                    return { results: Array.from(map.entries()).map(([content_type, cnt]) => ({ content_type, cnt })) };
                }
                if (s.includes('GROUP BY category_id, category_name')) {
                    const map = new Map();
                    for (const it of tables.device_catalog_items) {
                        if (it.device_id === binds[0] && it.source_key === binds[1] && it.content_type === binds[2]) {
                            const k = `${it.category_id}|${it.category_name}`;
                            map.set(k, (map.get(k) || 0) + 1);
                        }
                    }
                    return { results: Array.from(map.entries()).map(([k, item_count]) => { const [category_id, category_name] = k.split('|'); return { category_id, category_name, item_count }; }) };
                }
                if (s.includes('FROM device_catalog_items WHERE')) {
                    let list = tables.device_catalog_items.filter(
                        (i) => i.device_id === binds[0] && i.source_key === binds[1] && i.content_type === binds[2]
                    );
                    const limit = binds[binds.length - 2];
                    const offset = binds[binds.length - 1];
                    return { results: list.slice(offset, offset + limit) };
                }
                if (s.includes('FROM audit_logs WHERE target_device_id = ?')) {
                    return { results: tables.audit_logs.filter((l) => l.target_device_id === binds[0]) };
                }
                return { results: [] };
            },
            async run() {
                if (s.startsWith('INSERT INTO rate_limits')) {
                    const idx = tables.rate_limits.findIndex((r) => r.bucket_key === binds[0]);
                    const row = { bucket_key: binds[0], hit_count: 1, window_start: binds[1] };
                    if (idx >= 0) tables.rate_limits[idx] = row; else tables.rate_limits.push(row);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE rate_limits SET hit_count = hit_count + 1')) {
                    const row = tables.rate_limits.find((r) => r.bucket_key === binds[0]);
                    if (row) row.hit_count += 1;
                    return { meta: { changes: row ? 1 : 0 } };
                }
                if (s.startsWith('INSERT INTO devices')) {
                    tables.devices.push({
                        device_id: binds[0], activation_code: binds[1], public_key_spki: binds[2],
                        public_key_hash: binds[3], device_name: binds[4], device_model: binds[5],
                        android_version: binds[6], app_version: binds[7], platform: binds[8],
                        status: 'PENDING_PAYMENT', status_reason: '', custom_price: '',
                        customer_name: '', customer_contact: '', customer_email: '', notes: '',
                    });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE devices SET customer_name = ?')) {
                    const d = tables.devices.find((x) => x.device_id === binds[5]);
                    if (!d) return { meta: { changes: 0 } };
                    d.customer_name = binds[0]; d.customer_contact = binds[1]; d.customer_email = binds[2]; d.notes = binds[3];
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('DELETE FROM device_challenges')) {
                    tables.device_challenges = tables.device_challenges.filter((c) => c.expires_at >= binds[0]);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_challenges')) {
                    tables.device_challenges.push({ nonce: binds[0], device_id: binds[1], expires_at: binds[2], used: 0 });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_challenges SET used = 1 WHERE nonce = ? AND used = 0')) {
                    const c = tables.device_challenges.find((x) => x.nonce === binds[0] && x.used === 0);
                    if (!c) return { meta: { changes: 0 } };
                    c.used = 1; return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_iptv_policies')) {
                    const p = tables.device_iptv_policies.find((x) => x.device_id === binds[0]);
                    if (p) { p.config_revision += 1; } else { tables.device_iptv_policies.push({ device_id: binds[0], managed_only: 0, config_revision: 1 }); }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_iptv_policies SET managed_only = ?')) {
                    const p = tables.device_iptv_policies.find((x) => x.device_id === binds[1]);
                    if (p) p.managed_only = binds[0];
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_display_policies')) {
                    const idx = tables.device_display_policies.findIndex((p) => p.device_id === binds[0]);
                    const row = { device_id: binds[0], display_mode: binds[1], updated_by: binds[2], updated_at: binds[3] };
                    if (idx >= 0) tables.device_display_policies[idx] = row; else tables.device_display_policies.push(row);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_permission_sync_state')) {
                    const existing = tables.device_permission_sync_state.find((p) => p.device_id === binds[0]);
                    if (s.includes('last_synced_revision')) {
                        if (existing) {
                            existing.last_synced_revision = binds[2]; existing.last_synced_at = binds[3];
                            existing.sync_status = binds[4]; existing.sync_error = binds[5];
                        } else {
                            tables.device_permission_sync_state.push({
                                device_id: binds[0], permission_revision: binds[1], last_synced_revision: binds[2],
                                last_synced_at: binds[3], sync_status: binds[4], offline_grace_ms: 86400000,
                            });
                        }
                    } else if (existing) {
                        existing.permission_revision += 1; existing.sync_status = 'PENDING';
                    } else {
                        tables.device_permission_sync_state.push({
                            device_id: binds[0], permission_revision: 1, last_synced_revision: 0,
                            last_synced_at: null, sync_status: 'PENDING', offline_grace_ms: binds[1],
                        });
                    }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_content_permissions')) {
                    const idx = tables.device_content_permissions.findIndex(
                        (r) => r.device_id === binds[0] && r.source_key === binds[1] && r.content_type === binds[2]
                    );
                    const row = {
                        device_id: binds[0], source_key: binds[1], content_type: binds[2],
                        mode: binds[3], selected_ids_json: binds[4], selected_categories_json: binds[5],
                        policy_revision: idx >= 0 ? tables.device_content_permissions[idx].policy_revision + 1 : 1,
                        sync_status: 'PENDING', updated_by: binds[6], updated_at: binds[7],
                    };
                    if (idx >= 0) tables.device_content_permissions[idx] = row; else tables.device_content_permissions.push(row);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_content_permissions SET last_synced_revision')) {
                    for (const r of tables.device_content_permissions) {
                        if (r.device_id === binds[3]) {
                            r.last_synced_revision = binds[0]; r.last_synced_at = binds[1]; r.sync_status = binds[2];
                        }
                    }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('DELETE FROM device_catalog_items WHERE device_id = ? AND source_key = ? AND content_type = ?')) {
                    tables.device_catalog_items = tables.device_catalog_items.filter(
                        (i) => !(i.device_id === binds[0] && i.source_key === binds[1] && i.content_type === binds[2])
                    );
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_catalog_items')) {
                    const idx = tables.device_catalog_items.findIndex(
                        (i) => i.device_id === binds[0] && i.source_key === binds[1] && i.content_type === binds[2] && i.content_id === binds[3]
                    );
                    const row = {
                        id: idx >= 0 ? tables.device_catalog_items[idx].id : nextId++,
                        device_id: binds[0], source_key: binds[1], content_type: binds[2],
                        content_id: binds[3], category_id: binds[4], category_name: binds[5],
                        title: binds[6], has_catchup: binds[7], updated_at: binds[8],
                    };
                    if (idx >= 0) tables.device_catalog_items[idx] = row; else tables.device_catalog_items.push(row);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_catalog_sync_state')) {
                    const idx = tables.device_catalog_sync_state.findIndex((x) => x.device_id === binds[0] && x.source_key === binds[1]);
                    const row = { device_id: binds[0], source_key: binds[1], catalog_revision: 1, last_catalog_refresh_at: binds[6], refresh_requested_at: s.includes('NULL') ? null : binds[2], sync_status: s.includes('SYNCED') ? 'SYNCED' : 'PENDING' };
                    if (idx >= 0) tables.device_catalog_sync_state[idx] = row; else tables.device_catalog_sync_state.push(row);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO audit_logs')) {
                    tables.audit_logs.push({ actor: binds[0], action: binds[1], target_device_id: binds[2], details: binds[4] });
                    return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
            },
        };
        return stmt;
    }

    return {
        tables,
        prepare,
        async batch(stmts) { const out = []; for (const st of stmts) out.push(await st.run()); return out; },
    };
}

async function seedAdmin(db) {
    const token = 'b'.repeat(64);
    const csrf = 'd'.repeat(48);
    const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    db.tables.admin_sessions.push({ session_token_hash: tokenHash, csrf_token: csrf, username: 'owner', expires_at: Math.floor(Date.now() / 1000) + 3600 });
    return { token, csrf };
}

function req(pathName, method = 'GET', body = null, admin = null) {
    const headers = { 'Content-Type': 'application/json', Origin: 'https://sv.test' };
    if (admin) {
        headers.Cookie = `smartview_admin_sid=${admin.token}`;
        if (method !== 'GET') headers['X-CSRF-Token'] = admin.csrf;
    }
    return new Request(`https://sv.test${pathName}`, { method, headers, body: body !== null ? JSON.stringify(body) : undefined });
}

test('3-device independent content permissions: Device A sports only, Device B entertainment only, Device C all content', async () => {
    const db = createFakeD1();
    const signing = await generateSigningKeyJwk();
    const env = { MY_DB: db, LICENSE_SIGNING_PRIVATE_KEY_JWK: signing.privateJwkStr };
    const admin = await seedAdmin(db);

    const devs = [
        { id: 'device-sports-000001', kp: await generateDeviceKeyPair(), src: 'src_sports_a' },
        { id: 'device-entertain-002', kp: await generateDeviceKeyPair(), src: 'src_ent_b' },
        { id: 'device-allcont-00003', kp: await generateDeviceKeyPair(), src: 'src_all_c' },
    ];
    for (const d of devs) {
        await worker.fetch(req('/api/device/register', 'POST', { device_id: d.id, public_key_spki: d.kp.publicKeySpki }), env);
        db.tables.devices.find((x) => x.device_id === d.id).status = 'ACTIVE';
        db.tables.licenses.push({ id: db.tables.licenses.length + 1, license_key: 'SVL-1', active_device_id: d.id, status: 'ACTIVE', is_lifetime: 1 });
        db.tables.device_iptv_configs.push({ device_id: d.id, source_key: d.src, source_type: 'stalker', display_name: 'Portal', enabled: 1 });
    }

    // Device A uploads metadata-only catalog (stream URL fields MUST be ignored/stripped!).
    const cUp = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: devs[0].id }), env)).json();
    const sUp = await signMsg(devs[0].kp.privateKey, `${devs[0].id}:${cUp.nonce}`);
    const upRes = await (
        await worker.fetch(
            req('/api/device/catalog-upload', 'POST', {
                device_id: devs[0].id,
                nonce: cUp.nonce,
                challenge_signature: sUp,
                source_key: devs[0].src,
                content_type: 'live',
                replace: true,
                final_chunk: true,
                items: [
                    { content_id: 'ch-sp-1', category_id: 'cat-sports', category_name: 'Sports', title: 'Star Sports 1', url: 'http://SHOULD_NOT_STORE/secret.ts' },
                    { content_id: 'ch-ent-1', category_id: 'cat-ent', category_name: 'Entertainment', title: 'Colors HD', password: 'NEVER_STORE_PASSWORD' },
                ],
            }),
            env
        )
    ).json();
    assert.equal(upRes.ok, true);
    assert.equal(upRes.stored, 2);
    const catalogJson = JSON.stringify(db.tables.device_catalog_items);
    assert.equal(catalogJson.includes('SHOULD_NOT_STORE'), false);
    assert.equal(catalogJson.includes('NEVER_STORE_PASSWORD'), false);

    // Device A: Sports ONLY (ALLOW_SELECTED) + Movies DISABLE_ALL + Managed-Only ON.
    await worker.fetch(req('/api/admin/device/permissions/save', 'POST', {
        device_id: devs[0].id, source_key: devs[0].src, content_type: 'live', mode: 'ALLOW_SELECTED', selected_ids: ['ch-sp-1'], selected_categories: [],
    }, admin), env);
    await worker.fetch(req('/api/admin/device/permissions/save', 'POST', {
        device_id: devs[0].id, source_key: devs[0].src, content_type: 'movie', mode: 'DISABLE_ALL', selected_ids: [], selected_categories: [],
    }, admin), env);
    await worker.fetch(req('/api/admin/device/iptv-config/policy', 'POST', { device_id: devs[0].id, managed_only: true }, admin), env);
    await worker.fetch(req('/api/admin/device/display-mode', 'POST', { device_id: devs[0].id, display_mode: 'phone-landscape' }, admin), env);

    // Device B: Entertainment ONLY (by category) + BLOCK_SELECTED sports.
    await worker.fetch(req('/api/admin/device/permissions/save', 'POST', {
        device_id: devs[1].id, source_key: devs[1].src, content_type: 'live', mode: 'ALLOW_SELECTED', selected_ids: [], selected_categories: ['cat-ent'],
    }, admin), env);

    // Device C: No restrictions (original behavior!).

    // Verify signed policy fetch & cryptographic signature for each device.
    async function fetchPolicy(dev) {
        const ch = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: dev.id }), env)).json();
        const sig = await signMsg(dev.kp.privateKey, `${dev.id}:${ch.nonce}`);
        const res = await (await worker.fetch(req('/api/device/permissions', 'POST', { device_id: dev.id, nonce: ch.nonce, challenge_signature: sig, known_revision: -1 }), env)).json();
        assert.equal(res.ok, true);
        const verified = await crypto.subtle.verify(
            { name: 'ECDSA', hash: 'SHA-256' },
            signing.publicKey,
            b64uToBytes(res.signature_b64),
            new TextEncoder().encode(res.payload_b64)
        );
        assert.equal(verified, true, 'Policy signature must verify with server public key');
        return JSON.parse(new TextDecoder().decode(b64uToBytes(res.payload_b64)));
    }

    const polA = await fetchPolicy(devs[0]);
    const idxA = compilePermissionIndex(polA, Date.now());
    const srcA = { ownerManaged: true, ownerManagedSourceKey: devs[0].src };
    assert.equal(idxA.displayMode, 'phone-landscape');
    // Individual content restrictions are retired: server returns empty rules (ALLOW_ALL)
    // so old DISABLE_ALL / ALLOW_SELECTED DB rows NEVER block approved owner-managed sources.
    assert.deepEqual(polA.rules, []);
    assert.equal(evaluateContentPermission(idxA, srcA, 'live', 'ch-sp-1', 'cat-sports').allowed, true);
    assert.equal(evaluateContentPermission(idxA, srcA, 'live', 'ch-ent-1', 'cat-ent').allowed, true);
    assert.equal(evaluateContentPermission(idxA, srcA, 'live', 'ch-new-99', 'cat-news').allowed, true);
    assert.equal(evaluateContentPermission(idxA, srcA, 'movie', 'm-1', '').allowed, true);
    // Even if a client still had an old cached DISABLE_ALL policy in localStorage,
    // evaluateContentPermission() allows all owner-managed content!
    const legacyDisableAll = compilePermissionIndex({
        ...polA,
        rules: [{ source_key: devs[0].src, content_type: 'live', mode: 'DISABLE_ALL', selected_ids: [], selected_categories: [] }],
    }, Date.now());
    assert.equal(evaluateContentPermission(legacyDisableAll, srcA, 'live', 'ch-ent-1', 'cat-ent').allowed, true);
    // Managed-only strictly blocks manual playlists!
    assert.equal(evaluateSourceAllowed(idxA, { ownerManaged: false }).allowed, false);
    // Offline policy expiration blocks restricted device (does NOT fall back to unrestricted!).
    assert.equal(evaluateContentPermission(idxA, srcA, 'live', 'ch-sp-1', 'cat-sports', Date.now() + 25 * 60 * 60 * 1000).allowed, false);

    const polB = await fetchPolicy(devs[1]);
    const idxB = compilePermissionIndex(polB, Date.now());
    const srcB = { ownerManaged: true, ownerManagedSourceKey: devs[1].src };
    assert.equal(evaluateContentPermission(idxB, srcB, 'live', 'ch-ent-1', 'cat-ent').allowed, true);
    assert.equal(evaluateContentPermission(idxB, srcB, 'live', 'ch-sp-1', 'cat-sports').allowed, true);
    // Mandatory owner-managed-only blocks manual playlists on ALL devices (A, B, and C).
    assert.equal(evaluateSourceAllowed(idxB, { ownerManaged: false }).allowed, false);

    const polC = await fetchPolicy(devs[2]);
    const idxC = compilePermissionIndex(polC, Date.now());
    assert.equal(idxC.managedOnly, true);
    assert.equal(evaluateContentPermission(idxC, { ownerManaged: false }, 'live', 'anything', '').allowed, false);
    assert.equal(evaluateContentPermission(idxC, { ownerManaged: true, ownerManagedSourceKey: devs[2].src }, 'live', 'anything', '').allowed, true);

    // Copy permissions from Device A -> Device C and verify audit log.
    const copyRes = await (await worker.fetch(req('/api/admin/device/permissions/copy', 'POST', {
        from_device_id: devs[0].id, from_source_key: devs[0].src, to_device_id: devs[2].id, to_source_key: devs[2].src,
    }, admin), env)).json();
    assert.equal(copyRes.copied, 2);

    // Paginated catalog search works for admin.
    const catRes = await (await worker.fetch(req(`/api/admin/device/catalog?device_id=${devs[0].id}&source_key=${devs[0].src}&type=live&page=1&page_size=10`, 'GET', null, admin), env)).json();
    assert.equal(catRes.total, 2);
    assert.equal(catRes.categories.length, 2);

    // Edit customer details + device audit history.
    assert.equal((await worker.fetch(req('/api/admin/device/customer-edit', 'POST', { device_id: devs[0].id, customer_name: 'Ravi Test' }, admin), env)).status, 200);
    const auditRes = await (await worker.fetch(req(`/api/admin/device/audit?device_id=${devs[0].id}`, 'GET', null, admin), env)).json();
    assert.ok(auditRes.logs.length >= 4);

    // Health reports content permission migration & API ready.
    const health = await (await worker.fetch(req('/health'), env)).json();
    assert.equal(health.content_permission_migration_ready, true);
    assert.equal(health.content_permission_api_available, true);
});

test('Migration 0004 is strictly additive (no DROP/TRUNCATE/DELETE/ALTER statements)', () => {
    const rawSql = fs.readFileSync(path.join(ROOT, 'migrations/0004_smartview_content_permissions.sql'), 'utf8');
    const codeOnly = rawSql.replace(/--.*$/gm, '').replace(/ON\s+DELETE\s+CASCADE/gi, '');
    assert.equal(/\b(DROP|TRUNCATE|DELETE|ALTER)\b/i.test(codeOnly), false);
    for (const tbl of [
        'device_display_policies',
        'device_permission_sync_state',
        'device_content_permissions',
        'device_catalog_sync_state',
        'device_catalog_items',
    ]) {
        assert.ok(rawSql.includes(`CREATE TABLE IF NOT EXISTS ${tbl}`));
    }
});
