import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import worker from '../worker.js';

if (!globalThis.crypto) {
    globalThis.crypto = webcrypto;
}

const ROOT = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(ROOT, '..');

function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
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

function randomKeyB64() {
    const k = new Uint8Array(32);
    crypto.getRandomValues(k);
    return bytesToBase64(k);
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
        payments: [],
        payment_screenshots: [],
        mobile_upload_tokens: [],
        device_iptv_policies: [],
        device_iptv_configs: [],
    };
    let nextId = 1;

    function prepare(sql) {
        const s = sql.replace(/\s+/g, ' ').trim();
        let binds = [];
        const stmt = {
            bind(...args) {
                binds = args;
                return stmt;
            },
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
                if (s.includes('FROM device_iptv_configs WHERE device_id = ? AND source_key = ?')) {
                    return (
                        tables.device_iptv_configs.find(
                            (c) => c.device_id === binds[0] && c.source_key === binds[1]
                        ) || null
                    );
                }
                if (s.includes('FROM app_settings WHERE id = 1')) {
                    return tables.app_settings[0] || null;
                }
                return null;
            },
            async all() {
                if (s.includes('FROM device_iptv_configs WHERE device_id = ? AND enabled = 1')) {
                    return {
                        results: tables.device_iptv_configs.filter(
                            (c) => c.device_id === binds[0] && c.enabled === 1
                        ),
                    };
                }
                if (s.includes('FROM device_iptv_configs WHERE device_id = ?')) {
                    return {
                        results: tables.device_iptv_configs.filter((c) => c.device_id === binds[0]),
                    };
                }
                if (s.includes('FROM sqlite_master')) {
                    return {
                        results: Object.keys(tables).map((name) => ({ name })),
                    };
                }
                return { results: [] };
            },
            async run() {
                if (s.startsWith('INSERT INTO rate_limits')) {
                    const idx = tables.rate_limits.findIndex((r) => r.bucket_key === binds[0]);
                    const row = { bucket_key: binds[0], hit_count: 1, window_start: binds[1] };
                    if (idx >= 0) tables.rate_limits[idx] = row;
                    else tables.rate_limits.push(row);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE rate_limits SET hit_count = hit_count + 1')) {
                    const row = tables.rate_limits.find((r) => r.bucket_key === binds[0]);
                    if (row) row.hit_count += 1;
                    return { meta: { changes: row ? 1 : 0 } };
                }
                if (s.startsWith('INSERT INTO devices')) {
                    tables.devices.push({
                        device_id: binds[0],
                        activation_code: binds[1],
                        public_key_spki: binds[2],
                        public_key_hash: binds[3],
                        device_name: binds[4],
                        device_model: binds[5],
                        android_version: binds[6],
                        app_version: binds[7],
                        platform: binds[8],
                        status: 'PENDING_PAYMENT',
                        status_reason: '',
                        custom_price: '',
                        created_at: binds[9],
                        updated_at: binds[10],
                    });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('DELETE FROM device_challenges WHERE expires_at')) {
                    tables.device_challenges = tables.device_challenges.filter((c) => c.expires_at >= binds[0]);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_challenges')) {
                    tables.device_challenges.push({
                        nonce: binds[0],
                        device_id: binds[1],
                        expires_at: binds[2],
                        used: 0,
                    });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_challenges SET used = 1 WHERE nonce = ? AND used = 0')) {
                    const c = tables.device_challenges.find((x) => x.nonce === binds[0] && x.used === 0);
                    if (!c) return { meta: { changes: 0 } };
                    c.used = 1;
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_iptv_policies')) {
                    const existing = tables.device_iptv_policies.find((p) => p.device_id === binds[0]);
                    if (existing) {
                        existing.config_revision += 1;
                        existing.updated_by = binds[1];
                        existing.updated_at = binds[2];
                    } else {
                        tables.device_iptv_policies.push({
                            device_id: binds[0],
                            managed_only: 0,
                            config_revision: 1,
                            refresh_requested_at: null,
                            updated_by: binds[1],
                            updated_at: binds[2],
                        });
                    }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_iptv_policies SET managed_only = ?')) {
                    const p = tables.device_iptv_policies.find((x) => x.device_id === binds[1]);
                    if (p) p.managed_only = binds[0];
                    return { meta: { changes: p ? 1 : 0 } };
                }
                if (s.startsWith('UPDATE device_iptv_policies SET refresh_requested_at = ?')) {
                    const p = tables.device_iptv_policies.find((x) => x.device_id === binds[2]);
                    if (p) {
                        p.refresh_requested_at = binds[0];
                        p.updated_at = binds[1];
                    }
                    return { meta: { changes: p ? 1 : 0 } };
                }
                if (s.startsWith('INSERT INTO device_iptv_configs')) {
                    const id = nextId++;
                    tables.device_iptv_configs.push({
                        id,
                        device_id: binds[0],
                        source_key: binds[1],
                        source_type: binds[2],
                        display_name: binds[3],
                        enabled: binds[4],
                        revision: binds[5],
                        config_encrypted: binds[6],
                        config_iv: binds[7],
                        key_version: binds[8],
                        sync_status: binds[9],
                        sync_error: '',
                        last_synced_revision: 0,
                        last_synced_at: null,
                        updated_by: binds[10],
                        created_at: binds[11],
                        updated_at: binds[12],
                    });
                    return { meta: { changes: 1, last_row_id: id } };
                }
                if (s.startsWith('UPDATE device_iptv_configs SET source_type = ?')) {
                    const row = tables.device_iptv_configs.find(
                        (c) => c.id === binds[10] && c.device_id === binds[11]
                    );
                    if (!row) return { meta: { changes: 0 } };
                    row.source_type = binds[0];
                    row.display_name = binds[1];
                    row.enabled = binds[2];
                    row.revision = binds[3];
                    row.config_encrypted = binds[4];
                    row.config_iv = binds[5];
                    row.key_version = binds[6];
                    row.sync_status = binds[7];
                    row.sync_error = '';
                    row.updated_by = binds[8];
                    row.updated_at = binds[9];
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_iptv_configs SET enabled = ?')) {
                    const row = tables.device_iptv_configs.find(
                        (c) => c.device_id === binds[4] && c.source_key === binds[5]
                    );
                    if (!row) return { meta: { changes: 0 } };
                    row.enabled = binds[0];
                    row.revision += 1;
                    row.sync_status = binds[1];
                    row.updated_by = binds[2];
                    row.updated_at = binds[3];
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('UPDATE device_iptv_configs SET last_synced_revision = CASE')) {
                    let changes = 0;
                    for (const row of tables.device_iptv_configs) {
                        if (row.device_id === binds[4]) {
                            if (row.enabled === 1) {
                                row.last_synced_revision = binds[0];
                                row.last_synced_at = binds[1];
                                row.sync_status = binds[2];
                                row.sync_error = binds[3];
                            } else {
                                row.sync_status = 'DISABLED';
                                row.sync_error = '';
                            }
                            changes += 1;
                        }
                    }
                    return { meta: { changes } };
                }
                if (s.startsWith("UPDATE device_iptv_configs SET sync_status = 'PENDING'")) {
                    for (const row of tables.device_iptv_configs) {
                        if (row.device_id === binds[0] && row.enabled === 1) row.sync_status = 'PENDING';
                    }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('DELETE FROM device_iptv_configs WHERE device_id = ? AND source_key = ?')) {
                    const before = tables.device_iptv_configs.length;
                    tables.device_iptv_configs = tables.device_iptv_configs.filter(
                        (c) => !(c.device_id === binds[0] && c.source_key === binds[1])
                    );
                    return { meta: { changes: before - tables.device_iptv_configs.length } };
                }
                if (s.startsWith('DELETE FROM device_iptv_configs WHERE device_id = ?')) {
                    tables.device_iptv_configs = tables.device_iptv_configs.filter((c) => c.device_id !== binds[0]);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('DELETE FROM device_iptv_policies WHERE device_id = ?')) {
                    tables.device_iptv_policies = tables.device_iptv_policies.filter((p) => p.device_id !== binds[0]);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('DELETE FROM devices WHERE device_id = ?')) {
                    tables.devices = tables.devices.filter((d) => d.device_id !== binds[0]);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('DELETE FROM ')) {
                    return { meta: { changes: 0 } };
                }
                if (s.startsWith('INSERT INTO audit_logs')) {
                    tables.audit_logs.push({
                        actor: binds[0],
                        action: binds[1],
                        target_device_id: binds[2],
                        target_license_key: binds[3],
                        details: binds[4],
                        ip_address: binds[5],
                    });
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
        async batch(stmts) {
            const out = [];
            for (const st of stmts) out.push(await st.run());
            return out;
        },
    };
}

async function seedAdminSession(db) {
    const token = 'a'.repeat(64);
    const csrf = 'c'.repeat(48);
    const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    db.tables.admin_sessions.push({
        session_token_hash: tokenHash,
        csrf_token: csrf,
        username: 'owner',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
    });
    return { token, csrf };
}

function req(pathName, method = 'GET', body = null, admin = null) {
    const headers = { 'Content-Type': 'application/json', Origin: 'https://sv.test' };
    if (admin) {
        headers.Cookie = `smartview_admin_sid=${admin.token}`;
        if (method !== 'GET') headers['X-CSRF-Token'] = admin.csrf;
    }
    return new Request(`https://sv.test${pathName}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
    });
}

async function approveDevice(db, deviceId, { expiresAt = null, status = 'ACTIVE' } = {}) {
    const dev = db.tables.devices.find((d) => d.device_id === deviceId);
    dev.status = status;
    db.tables.licenses.push({
        id: db.tables.licenses.length + 1,
        license_key: 'SVL-TEST-1234-5678',
        active_device_id: deviceId,
        status,
        license_type: 'COMPLIMENTARY',
        expires_at: expiresAt,
        is_lifetime: expiresAt ? 0 : 1,
        status_reason: '',
    });
}

test('Worker encrypts Stalker/Xtream/M3U configs at rest, enforces device auth & replay protection, supports rotation, and never logs credentials', async () => {
    const db = createFakeD1();
    const keyV1 = randomKeyB64();
    const env = { MY_DB: db, IPTV_CONFIG_ENCRYPTION_KEY: keyV1, IPTV_CONFIG_ENCRYPTION_KEY_VERSION: 'v1' };
    const admin = await seedAdminSession(db);

    const devA = await generateDeviceKeyPair();
    const devB = await generateDeviceKeyPair();
    const idA = 'device-aaaaaaaa-0001';
    const idB = 'device-bbbbbbbb-0002';

    await worker.fetch(req('/api/device/register', 'POST', { device_id: idA, public_key_spki: devA.publicKeySpki, platform: 'android-tv' }), env);
    await worker.fetch(req('/api/device/register', 'POST', { device_id: idB, public_key_spki: devB.publicKeySpki, platform: 'samsung-tizen' }), env);

    // Health check reports encryption ready and table ready.
    const health = await (await worker.fetch(req('/health'), env)).json();
    assert.equal(health.iptv_config_migration_ready, true);
    assert.equal(health.iptv_encryption_configured, true);

    // Unauthenticated & missing-CSRF admin requests rejected.
    assert.equal((await worker.fetch(req(`/api/admin/device/iptv-config?device_id=${idA}`), env)).status, 401);
    const badCsrf = await worker.fetch(
        new Request('https://sv.test/api/admin/device/iptv-config/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://sv.test', Cookie: `smartview_admin_sid=${admin.token}` },
            body: JSON.stringify({ device_id: idA }),
        }),
        env
    );
    assert.equal(badCsrf.status, 403);

    // Owner assigns Stalker, Xtream, and M3U to Device A.
    const stalkerSave = await (
        await worker.fetch(
            req('/api/admin/device/iptv-config/save', 'POST', {
                device_id: idA,
                source_type: 'stalker',
                config: {
                    displayName: 'Home Stalker',
                    portalUrl: 'http://secret-stalker.example.test/stalker_portal/c/',
                    macAddress: '00:1A:79:AA:BB:CC',
                    stalkerSerialNumber: 'SN-SECRET-99',
                    stalkerDeviceId1: 'DEV1-SECRET',
                    stalkerSignature1: 'SIG1-SECRET',
                },
            }, admin),
            env
        )
    ).json();
    assert.equal(stalkerSave.ok, true);

    const xtreamSave = await (
        await worker.fetch(
            req('/api/admin/device/iptv-config/save', 'POST', {
                device_id: idA,
                source_type: 'xtream',
                config: {
                    displayName: 'Home Xtream',
                    serverUrl: 'http://secret-xtream.example.test:8080',
                    username: 'alice_secret',
                    password: 'pw_ultra_secret_password',
                },
            }, admin),
            env
        )
    ).json();
    assert.equal(xtreamSave.ok, true);

    const m3uSave = await (
        await worker.fetch(
            req('/api/admin/device/iptv-config/save', 'POST', {
                device_id: idA,
                source_type: 'm3u',
                config: {
                    displayName: 'Home M3U',
                    url: 'https://secret-m3u.example.test/list.m3u8?token=tok999',
                    epgUrl: 'https://secret-m3u.example.test/epg.xml',
                    userAgent: 'SmartViewBox/1.0',
                },
            }, admin),
            env
        )
    ).json();
    assert.equal(m3uSave.ok, true);

    // Verify encrypted at rest — NO plaintext credentials in DB columns or audit logs!
    const dbDump = JSON.stringify(db.tables.device_iptv_configs);
    const auditDump = JSON.stringify(db.tables.audit_logs);
    for (const secret of ['secret-stalker', '00:1A:79:AA:BB:CC', 'SN-SECRET-99', 'alice_secret', 'pw_ultra_secret_password', 'tok999']) {
        assert.equal(dbDump.includes(secret), false, `DB must not expose ${secret}`);
        assert.equal(auditDump.includes(secret), false, `Audit log must not expose ${secret}`);
    }

    // Pending (unapproved) Device A MUST be denied config retrieval.
    const cPending = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: idA }), env)).json();
    const sPending = await signMsg(devA.privateKey, `${idA}:${cPending.nonce}`);
    const denyPending = await worker.fetch(
        req('/api/device/iptv-config', 'POST', { device_id: idA, nonce: cPending.nonce, challenge_signature: sPending }),
        env
    );
    assert.equal(denyPending.status, 403);

    // Replay of the exact same nonce MUST fail with 401.
    const replayRes = await worker.fetch(
        req('/api/device/iptv-config', 'POST', { device_id: idA, nonce: cPending.nonce, challenge_signature: sPending }),
        env
    );
    assert.equal(replayRes.status, 401);

    // Approve Device A and Device B.
    await approveDevice(db, idA);
    await approveDevice(db, idB);

    // Device A retrieves all 3 assigned sources!
    const cA = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: idA }), env)).json();
    const sA = await signMsg(devA.privateKey, `${idA}:${cA.nonce}`);
    const fetchA = await (
        await worker.fetch(
            req('/api/device/iptv-config', 'POST', { device_id: idA, nonce: cA.nonce, challenge_signature: sA, known_revision: -1 }),
            env
        )
    ).json();
    assert.equal(fetchA.ok, true);
    assert.equal(fetchA.unchanged, false);
    assert.equal(fetchA.sources.length, 3);
    assert.equal(fetchA.sources[0].config.macAddress, '00:1A:79:AA:BB:CC');
    assert.equal(fetchA.sources[1].config.password, 'pw_ultra_secret_password');
    assert.equal(fetchA.sources[2].config.url, 'https://secret-m3u.example.test/list.m3u8?token=tok999');

    // Device A sends signed ack -> sync_status becomes SYNCED.
    const cAck = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: idA }), env)).json();
    const sAck = await signMsg(devA.privateKey, `${idA}:${cAck.nonce}`);
    await worker.fetch(
        req('/api/device/iptv-config/ack', 'POST', {
            device_id: idA,
            nonce: cAck.nonce,
            challenge_signature: sAck,
            applied_revision: fetchA.config_revision,
            status: 'SYNCED',
        }),
        env
    );
    assert.ok(db.tables.device_iptv_configs.every((r) => r.sync_status === 'SYNCED'));

    // Known revision matches -> unchanged: true (no unnecessary download).
    const cUnch = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: idA }), env)).json();
    const sUnch = await signMsg(devA.privateKey, `${idA}:${cUnch.nonce}`);
    const unch = await (
        await worker.fetch(
            req('/api/device/iptv-config', 'POST', {
                device_id: idA,
                nonce: cUnch.nonce,
                challenge_signature: sUnch,
                known_revision: fetchA.config_revision,
            }),
            env
        )
    ).json();
    assert.equal(unch.unchanged, true);
    assert.equal(unch.sources, undefined);

    // Cross-device isolation: Device B sees 0 sources, NEVER Device A's configs.
    const cB = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: idB }), env)).json();
    const sB = await signMsg(devB.privateKey, `${idB}:${cB.nonce}`);
    const fetchB = await (
        await worker.fetch(
            req('/api/device/iptv-config', 'POST', { device_id: idB, nonce: cB.nonce, challenge_signature: sB, known_revision: -1 }),
            env
        )
    ).json();
    assert.equal(fetchB.ok, true);
    assert.equal(fetchB.sources.length, 0);

    // Key rotation: switch active key to v2 while keeping v1 in IPTV_CONFIG_ENCRYPTION_KEYS_PREV.
    const keyV2 = randomKeyB64();
    const rotatedEnv = {
        MY_DB: db,
        IPTV_CONFIG_ENCRYPTION_KEY: keyV2,
        IPTV_CONFIG_ENCRYPTION_KEY_VERSION: 'v2',
        IPTV_CONFIG_ENCRYPTION_KEYS_PREV: JSON.stringify({ v1: keyV1 }),
    };
    const adminReadRotated = await (
        await worker.fetch(req(`/api/admin/device/iptv-config?device_id=${idA}`, 'GET', null, admin), rotatedEnv)
    ).json();
    assert.equal(adminReadRotated.sources.length, 3);
    assert.equal(adminReadRotated.sources[0].config.macAddress, '00:1A:79:AA:BB:CC');

    // Swapping ciphertext from Device A to Device B MUST fail AES-GCM AAD verification.
    db.tables.device_iptv_configs.push({
        ...db.tables.device_iptv_configs[0],
        id: 999,
        device_id: idB,
    });
    const cSwap = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: idB }), rotatedEnv)).json();
    const sSwap = await signMsg(devB.privateKey, `${idB}:${cSwap.nonce}`);
    const swapRes = await worker.fetch(
        req('/api/device/iptv-config', 'POST', { device_id: idB, nonce: cSwap.nonce, challenge_signature: sSwap, known_revision: -1 }),
        rotatedEnv
    );
    assert.equal(swapRes.status, 500);
    db.tables.device_iptv_configs = db.tables.device_iptv_configs.filter((r) => r.id !== 999);

    // Blocked (SUSPENDED) device cannot retrieve protected configuration.
    db.tables.devices.find((d) => d.device_id === idA).status = 'SUSPENDED';
    db.tables.licenses.find((l) => l.active_device_id === idA).status = 'SUSPENDED';
    const cBlk = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: idA }), rotatedEnv)).json();
    const sBlk = await signMsg(devA.privateKey, `${idA}:${cBlk.nonce}`);
    assert.equal(
        (await worker.fetch(req('/api/device/iptv-config', 'POST', { device_id: idA, nonce: cBlk.nonce, challenge_signature: sBlk }), rotatedEnv)).status,
        403
    );

    // Expired license cannot retrieve protected configuration.
    db.tables.devices.find((d) => d.device_id === idA).status = 'ACTIVE';
    const licA = db.tables.licenses.find((l) => l.active_device_id === idA);
    licA.status = 'ACTIVE';
    licA.is_lifetime = 0;
    licA.expires_at = new Date(Date.now() - 86400_000).toISOString();
    const cExp = await (await worker.fetch(req('/api/device/challenge', 'POST', { device_id: idA }), rotatedEnv)).json();
    const sExp = await signMsg(devA.privateKey, `${idA}:${cExp.nonce}`);
    assert.equal(
        (await worker.fetch(req('/api/device/iptv-config', 'POST', { device_id: idA, nonce: cExp.nonce, challenge_signature: sExp }), rotatedEnv)).status,
        403
    );

    // Deleting a source requires confirm=true.
    const noConfirm = await worker.fetch(
        req('/api/admin/device/iptv-config/delete', 'POST', { device_id: idA, source_key: m3uSave.source_key }, admin),
        rotatedEnv
    );
    assert.equal(noConfirm.status, 400);
    const yesConfirm = await worker.fetch(
        req('/api/admin/device/iptv-config/delete', 'POST', { device_id: idA, source_key: m3uSave.source_key, confirm: true }, admin),
        rotatedEnv
    );
    assert.equal(yesConfirm.status, 200);
});

test('Migration 0003 is strictly additive (no DROP/DELETE/TRUNCATE/ALTER statements)', () => {
    const rawSql = fs.readFileSync(path.join(ROOT, 'migrations/0003_smartview_iptv_configs.sql'), 'utf8');
    const codeOnly = rawSql
        .replace(/--.*$/gm, '')
        .replace(/ON\s+DELETE\s+CASCADE/gi, '');
    assert.equal(/\b(DROP|TRUNCATE|DELETE|ALTER)\b/i.test(codeOnly), false);
    assert.ok(rawSql.includes('CREATE TABLE IF NOT EXISTS device_iptv_policies'));
    assert.ok(rawSql.includes('CREATE TABLE IF NOT EXISTS device_iptv_configs'));
});

test('Client IPTV config mapper creates/updates/removes managed sources without touching manual playlists', async () => {
    const { buildPlaylistFromManagedSource, reconcileManagedPlaylists } = await import(
        '../../apps/web/src/app/auth/smartview-iptv-config-mapper.ts'
    );
    const manual = {
        _id: 'manual-1',
        title: 'My Manual M3U',
        url: 'https://manual.test/list.m3u',
        importDate: '2026-01-01',
        lastUsage: '2026-01-01',
        count: 10,
        autoRefresh: false,
        favorites: ['http://manual/ch1'],
    };
    const existingStalker = {
        _id: 'sv-managed-src_stalker1',
        title: 'Old Name',
        portalUrl: 'http://old.test/c/',
        macAddress: '00:1A:79:00:00:01',
        stalkerToken: 'old-tok',
        stalkerSessionIdentity: 'old-id',
        importDate: '2026-01-01',
        lastUsage: '2026-01-02',
        count: 50,
        autoRefresh: false,
        favorites: [{ id: 'fav-1' }],
        recentlyViewed: [{ id: 'rv-1' }],
        ownerManaged: true,
        ownerManagedSourceKey: 'src_stalker1',
        ownerManagedRevision: 1,
    };
    const staleManaged = {
        _id: 'sv-managed-src_removed',
        title: 'Removed Source',
        importDate: '2026-01-01',
        lastUsage: '2026-01-01',
        count: 5,
        autoRefresh: false,
        ownerManaged: true,
        ownerManagedSourceKey: 'src_removed',
        ownerManagedRevision: 1,
    };

    const plan = reconcileManagedPlaylists(
        [manual, existingStalker, staleManaged],
        [
            {
                source_key: 'src_stalker1',
                source_type: 'stalker',
                display_name: 'Updated Stalker',
                revision: 2,
                config: {
                    displayName: 'Updated Stalker',
                    portalUrl: 'http://new.test/c/',
                    macAddress: '00:1A:79:00:00:02',
                },
            },
            {
                source_key: 'src_xtream1',
                source_type: 'xtream',
                display_name: 'New Xtream',
                revision: 1,
                config: {
                    displayName: 'New Xtream',
                    serverUrl: 'http://xtream.test:8080',
                    username: 'u',
                    password: 'p',
                },
            },
        ]
    );

    assert.equal(plan.toCreate.length, 1);
    assert.equal(plan.toCreate[0]._id, 'sv-managed-src_xtream1');
    assert.equal(plan.toCreate[0].ownerManaged, true);

    assert.equal(plan.toUpdate.length, 1);
    assert.equal(plan.toUpdate[0]._id, 'sv-managed-src_stalker1');
    assert.equal(plan.toUpdate[0].title, 'Updated Stalker');
    assert.deepEqual(plan.toUpdate[0].favorites, [{ id: 'fav-1' }]);
    assert.deepEqual(plan.toUpdate[0].recentlyViewed, [{ id: 'rv-1' }]);
    // Identity changed -> stale session token MUST be cleared.
    assert.equal(plan.toUpdate[0].stalkerToken, undefined);
    assert.equal(plan.toUpdate[0].stalkerSessionIdentity, undefined);

    // Only removed owner-managed source is deleted — manual playlist stays untouched!
    assert.deepEqual(plan.toDeleteIds, ['sv-managed-src_removed']);

    // Unchanged revision -> no redundant update.
    const samePlan = reconcileManagedPlaylists(
        [manual, existingStalker],
        [
            {
                source_key: 'src_stalker1',
                source_type: 'stalker',
                display_name: 'Old Name',
                revision: 1,
                config: {
                    displayName: 'Old Name',
                    portalUrl: 'http://old.test/c/',
                    macAddress: '00:1A:79:00:00:01',
                },
            },
        ]
    );
    assert.equal(samePlan.toCreate.length, 0);
    assert.equal(samePlan.toUpdate.length, 0);
    assert.equal(samePlan.toDeleteIds.length, 0);

    // Title-only edit keeps existing stalkerToken intact.
    const renamed = buildPlaylistFromManagedSource(
        {
            source_key: 'src_stalker1',
            source_type: 'stalker',
            display_name: 'Renamed Only',
            revision: 2,
            config: {
                displayName: 'Renamed Only',
                portalUrl: 'http://old.test/c/',
                macAddress: '00:1A:79:00:00:01',
            },
        },
        existingStalker
    );
    assert.equal(renamed.stalkerToken, 'old-tok');
    assert.equal(renamed.stalkerSessionIdentity, 'old-id');
});

test('display-mode-resolver handles original, explicit landscape modes, and auto-landscape geometry', () => {
    const src = fs.readFileSync(path.join(REPO, 'apps/web/src/app/display-mode-resolver.ts'), 'utf8');
    assert.ok(src.includes("if (mode === 'original')"));
    assert.ok(src.includes("if (mode !== 'auto-landscape')"));
    assert.ok(src.includes("return 'phone-landscape';"));
    assert.ok(src.includes("return 'tablet-landscape';"));
    assert.ok(src.includes("return 'tv';"));
    assert.equal(/userAgent/i.test(src), false, 'Auto-landscape must not rely on User-Agent alone');
});

test('Landscape displayMode CSS is strictly scoped and leaves Original mode untouched', () => {
    const scss = fs.readFileSync(path.join(REPO, 'apps/web/src/_display-mode.scss'), 'utf8');
    assert.ok(scss.includes(":root[data-resolved-display-mode='phone-landscape']"));
    assert.ok(scss.includes(":root[data-resolved-display-mode='tablet-landscape']"));
    assert.ok(scss.includes(":root[data-resolved-display-mode='tv']"));
    assert.equal(scss.includes(":root[data-resolved-display-mode='original']"), false);
    assert.equal(/bottom-nav|portrait/i.test(scss.replace(/\/\/.*/g, '')), false);
});

test('Default displayMode is original and Android TvShellBridge handles setDisplayMode without interrupting playback', () => {
    const defaults = fs.readFileSync(path.join(REPO, 'libs/services/src/lib/settings-store.defaults.ts'), 'utf8');
    assert.ok(defaults.includes("displayMode: 'original'"));
    const bridge = fs.readFileSync(
        path.join(REPO, 'tv-shell/android/app/src/main/java/org/tvshell/iptvnator/ui/TvShellBridge.java'),
        'utf8'
    );
    assert.ok(bridge.includes('case "setDisplayMode":'));
    const main = fs.readFileSync(
        path.join(REPO, 'tv-shell/android/app/src/main/java/org/tvshell/iptvnator/ui/MainActivity.java'),
        'utf8'
    );
    assert.ok(main.includes('void setDisplayMode(String mode)'));
    assert.ok(main.includes('if (tvDevice || mode == null) return;'));
});
