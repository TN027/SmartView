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

async function generateDeviceKeyPair() {
    const pair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
    );
    const spki = b64(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)));
    return { pair, spki };
}

async function signChallenge(privateKey, deviceId, nonce) {
    const sig = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        privateKey,
        new TextEncoder().encode(`${deviceId}:${nonce}`)
    );
    return b64(new Uint8Array(sig));
}

function createDiagD1() {
    const tables = {
        devices: [],
        device_challenges: [],
        admin_sessions: [{ session_id: 'sess-1', username: 'Owner', csrf_token: 'csrf-1', expires_at: Math.floor(Date.now() / 1000) + 3600 }],
        rate_limits: [],
        audit_logs: [],
        device_iptv_configs: [],
        device_iptv_policies: [],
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
                if (s.includes('FROM rate_limits')) return null;
                if (s.includes('FROM admin_sessions')) return tables.admin_sessions[0];
                if (s.includes('FROM devices WHERE device_id = ?')) return tables.devices.find((d) => d.device_id === binds[0]) || null;
                if (s.includes('FROM device_challenges')) return tables.device_challenges.find((c) => c.nonce === binds[0]) || null;
                if (s.includes('SELECT id, revision FROM device_iptv_configs')) return tables.device_iptv_configs.find((c) => c.device_id === binds[0] && c.source_key === binds[1]) || null;
                if (s.includes('SELECT 1 FROM device_iptv_configs')) return tables.device_iptv_configs.find((c) => c.device_id === binds[0] && c.source_key === binds[1]) ? { 1: 1 } : null;
                if (s.includes('SELECT source_type, display_name, config_encrypted')) return tables.device_iptv_configs.find((c) => c.device_id === binds[0] && c.source_key === binds[1]) || null;
                if (s.includes('FROM device_content_permissions WHERE device_id = ? AND source_key = ? AND content_type = ?')) {
                    return tables.device_content_permissions.find((p) => p.device_id === binds[0] && p.source_key === binds[1] && p.content_type === binds[2]) || null;
                }
                if (s.includes('SELECT COUNT(*) AS cnt FROM device_catalog_items')) {
                    const cnt = tables.device_catalog_items.filter((i) => i.device_id === binds[0] && i.source_key === binds[1] && i.content_type === binds[2]).length;
                    return { cnt };
                }
                if (s.includes('FROM device_catalog_sync_state WHERE device_id = ? AND source_key = ?')) {
                    return tables.device_catalog_sync_state.find((c) => c.device_id === binds[0] && c.source_key === binds[1]) || null;
                }
                if (s.includes("FROM audit_logs WHERE target_device_id = ? AND action = 'CATALOG_LOAD_ERROR'")) {
                    const srcPrefix = String(binds[1] || '').replace(/%$/, '');
                    const hits = tables.audit_logs.filter((a) => a.target_device_id === binds[0] && a.action === 'CATALOG_LOAD_ERROR' && a.details.startsWith(srcPrefix));
                    return hits.length ? hits[hits.length - 1] : null;
                }
                if (s.includes('FROM device_permission_sync_state')) return tables.device_permission_sync_state.find((p) => p.device_id === binds[0]) || null;
                return null;
            },
            async all() {
                if (s.includes('GROUP BY category_id, category_name')) {
                    const m = new Map();
                    for (const it of tables.device_catalog_items) {
                        if (it.device_id === binds[0] && it.source_key === binds[1] && it.content_type === binds[2]) {
                            const k = `${it.category_id}|${it.category_name}`;
                            const prev = m.get(k) || { category_id: it.category_id, category_name: it.category_name, item_count: 0 };
                            prev.item_count += 1;
                            m.set(k, prev);
                        }
                    }
                    return { results: Array.from(m.values()) };
                }
                if (s.includes('FROM device_catalog_items WHERE device_id = ?')) {
                    return { results: tables.device_catalog_items.filter((i) => i.device_id === binds[0] && i.source_key === binds[1] && i.content_type === binds[2]) };
                }
                return { results: [] };
            },
            async run() {
                if (s.startsWith('INSERT INTO devices')) {
                    tables.devices.push({ device_id: binds[0], activation_code: binds[1], public_key_spki: binds[2], status: binds[3] });
                } else if (s.startsWith('INSERT INTO device_challenges')) {
                    tables.device_challenges.push({ nonce: binds[0], device_id: binds[1], expires_at: binds[2], used: 0 });
                } else if (s.startsWith('UPDATE device_challenges SET used = 1')) {
                    const c = tables.device_challenges.find((x) => x.nonce === binds[0] && x.used === 0);
                    if (c) { c.used = 1; return { meta: { changes: 1 } }; }
                    return { meta: { changes: 0 } };
                } else if (s.startsWith('INSERT INTO device_iptv_configs')) {
                    tables.device_iptv_configs.push({
                        id: nextId++,
                        device_id: binds[0],
                        source_key: binds[1],
                        source_type: binds[2],
                        display_name: binds[3],
                        enabled: binds[4],
                        revision: binds[5],
                        config_encrypted: binds[6],
                        config_iv: binds[7],
                        key_version: binds[8],
                    });
                } else if (s.startsWith('INSERT INTO device_iptv_policies')) {
                    tables.device_iptv_policies.push({ device_id: binds[0], managed_only: 1, config_revision: 1 });
                } else if (s.startsWith('INSERT INTO device_content_permissions')) {
                    const idx = tables.device_content_permissions.findIndex((p) => p.device_id === binds[0] && p.source_key === binds[1] && p.content_type === binds[2]);
                    if (idx < 0) tables.device_content_permissions.push({ device_id: binds[0], source_key: binds[1], content_type: binds[2], mode: 'DISABLE_ALL', selected_ids_json: '[]', selected_categories_json: '[]' });
                } else if (s.startsWith('INSERT INTO device_permission_sync_state')) {
                    const row = tables.device_permission_sync_state.find((p) => p.device_id === binds[0]);
                    if (row) row.permission_revision += 1;
                    else tables.device_permission_sync_state.push({ device_id: binds[0], permission_revision: 1 });
                } else if (s.startsWith('DELETE FROM device_catalog_items')) {
                    tables.device_catalog_items = tables.device_catalog_items.filter((i) => !(i.device_id === binds[0] && i.source_key === binds[1] && i.content_type === binds[2]));
                } else if (s.startsWith('INSERT INTO device_catalog_items')) {
                    const row = {
                        device_id: binds[0],
                        source_key: binds[1],
                        content_type: binds[2],
                        content_id: binds[3],
                        category_id: binds[4],
                        category_name: binds[5],
                        title: binds[6],
                        has_catchup: binds[7],
                        updated_at: binds[8],
                    };
                    const idx = tables.device_catalog_items.findIndex((i) => i.device_id === row.device_id && i.source_key === row.source_key && i.content_type === row.content_type && i.content_id === row.content_id);
                    if (idx >= 0) tables.device_catalog_items[idx] = row;
                    else tables.device_catalog_items.push(row);
                } else if (s.startsWith('INSERT INTO device_catalog_sync_state')) {
                    let row = tables.device_catalog_sync_state.find((c) => c.device_id === binds[0] && c.source_key === binds[1]);
                    if (s.includes("live_count, movie_count")) {
                        const next = {
                            device_id: binds[0], source_key: binds[1], catalog_revision: (row?.catalog_revision || 0) + 1,
                            live_count: binds[2], movie_count: binds[3], series_count: binds[4], catchup_count: binds[5],
                            refresh_requested_at: null, last_catalog_refresh_at: binds[6], sync_status: 'SYNCED', updated_at: binds[7],
                        };
                        if (row) Object.assign(row, next);
                        else tables.device_catalog_sync_state.push(next);
                    } else if (s.includes("'PENDING'")) {
                        if (row) { row.catalog_revision += 1; row.refresh_requested_at = binds[2]; row.sync_status = 'PENDING'; row.updated_at = binds[3]; }
                        else tables.device_catalog_sync_state.push({ device_id: binds[0], source_key: binds[1], catalog_revision: 1, refresh_requested_at: binds[2], last_catalog_refresh_at: null, sync_status: 'PENDING', updated_at: binds[3] });
                    } else if (s.includes("refresh_requested_at, sync_status, updated_at")) {
                        if (row) { row.refresh_requested_at = null; row.sync_status = 'ERROR'; row.updated_at = binds[2]; }
                        else tables.device_catalog_sync_state.push({ device_id: binds[0], source_key: binds[1], catalog_revision: 1, refresh_requested_at: null, last_catalog_refresh_at: null, sync_status: 'ERROR', updated_at: binds[2] });
                    } else {
                        if (row) { row.sync_status = 'ERROR'; row.updated_at = binds[2]; }
                        else tables.device_catalog_sync_state.push({ device_id: binds[0], source_key: binds[1], catalog_revision: 1, refresh_requested_at: null, last_catalog_refresh_at: null, sync_status: 'ERROR', updated_at: binds[2] });
                    }
                } else if (s.startsWith('INSERT INTO audit_logs')) {
                    tables.audit_logs.push({ id: nextId++, actor: binds[0], action: binds[1], target_device_id: binds[2], details: binds[4] });
                }
                return { meta: { changes: 1 } };
            },
        };
        return stmt;
    }
    return {
        prepare,
        async batch(stmts) { for (const st of stmts) await st.run(); return []; },
        tables,
    };
}

test('Stalker direct load matches MAG250 identity, raw MAC cookie, prehash, /c/ strip, and reports sanitized 403 stage', async () => {
    const db = createDiagD1();
    const env = {
        MY_DB: db,
        IPTV_CONFIG_ENCRYPTION_KEY: b64(new Uint8Array(32).fill(7)),
    };
    const origFetch = globalThis.fetch;
    const seenRequests = [];

    try {
        const dev = await generateDeviceKeyPair();
        const devId = 'sv-stalkertest00000000000000000001';
        await db.prepare('INSERT INTO devices (device_id, activation_code, public_key_spki, status) VALUES (?, ?, ?, ?)')
            .bind(devId, 'SV-STALK-1', dev.spki, 'PENDING_PAYMENT').run();

        const adminHeaders = {
            'Content-Type': 'application/json',
            Origin: 'https://sv.test',
            Cookie: 'smartview_admin_sid=' + 'x'.repeat(64),
            'X-CSRF-Token': 'csrf-1',
        };

        const saveRes = await worker.fetch(
            new Request('https://sv.test/api/admin/device/iptv-config/save', {
                method: 'POST',
                headers: adminHeaders,
                body: JSON.stringify({
                    device_id: devId,
                    source_type: 'stalker',
                    display_name: 'Test Stalker',
                    enabled: true,
                    config: {
                        displayName: 'Test Stalker',
                        portalUrl: 'http://portal.example.test/c/',
                        macAddress: '00:1A:79:AA:BB:CC',
                        stalkerSerialNumber: 'BEDACD4569BAF',
                    },
                }),
            }),
            env
        );
        assert.equal(saveRes.status, 200);
        const { source_key: sourceKey } = await saveRes.json();

        // 1) Simulate Cloudflare WAF 403 at handshake
        globalThis.fetch = async (url, opts) => {
            seenRequests.push({ url: String(url), headers: opts?.headers || {} });
            return new Response('<html>Just a moment...</html>', {
                status: 403,
                headers: {
                    server: 'cloudflare',
                    'cf-ray': 'abc123',
                    'content-type': 'text/html',
                },
            });
        };

        const wafRes = await worker.fetch(
            new Request('https://sv.test/api/admin/device/catalog/load-direct', {
                method: 'POST',
                headers: adminHeaders,
                body: JSON.stringify({ device_id: devId, source_key: sourceKey }),
            }),
            env
        );
        assert.equal(wafRes.status, 502);
        const wafJson = await wafRes.json();
        assert.equal(wafJson.code, 'cloudflare_waf_403');
        assert.equal(wafJson.stage, 'handshake');
        assert.equal(wafJson.http_status, 403);
        assert.equal(wafJson.device_assisted_recommended, true);
        assert.ok(!JSON.stringify(wafJson).includes('00:1A:79:AA:BB:CC'), 'must never leak MAC');
        assert.ok(!JSON.stringify(wafJson).includes('Just a moment'), 'must never leak raw HTML');

        const firstReq = seenRequests[0];
        assert.ok(firstReq.url.startsWith('http://portal.example.test/portal.php?'));
        assert.ok(firstReq.url.includes('prehash='), 'must include SHA-1 prehash');
        assert.ok(firstReq.headers.Cookie.includes('mac=00:1A:79:AA:BB:CC'), 'MAC cookie must NOT be percent-encoded');
        assert.ok(!firstReq.headers.Cookie.includes('%3A'));
        assert.ok(!firstReq.headers.SN, 'legacy default serial must be stripped');
        assert.equal(
            firstReq.headers['User-Agent'],
            'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG250'
        );
        assert.equal(firstReq.headers['X-User-Agent'], firstReq.headers['User-Agent']);

        // 2) Successful MAG250 handshake + get_profile + get_ordered_list fallback
        let sawProfile = false;
        globalThis.fetch = async (url) => {
            const u = new URL(String(url));
            const action = u.searchParams.get('action');
            const type = u.searchParams.get('type');
            if (type === 'stb' && action === 'handshake') {
                return new Response(JSON.stringify({ js: { token: 'TOK123', random: 'RND1', not_valid: 0 } }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            if (type === 'stb' && action === 'get_profile') {
                sawProfile = true;
                assert.equal(u.searchParams.get('auth_second_step'), '0');
                assert.equal(u.searchParams.get('stb_type'), 'MAG250');
                assert.ok(u.searchParams.get('metrics')?.includes('00:1A:79:AA:BB:CC'));
                return new Response(JSON.stringify({ js: { id: 1 } }), { status: 200 });
            }
            if (type === 'itv' && action === 'get_genres') {
                return new Response(JSON.stringify({ js: [{ id: '10', title: 'News' }] }), { status: 200 });
            }
            if (type === 'itv' && action === 'get_all_channels') {
                return new Response(JSON.stringify({ js: { data: [] } }), { status: 200 });
            }
            if (type === 'itv' && action === 'get_ordered_list') {
                return new Response(
                    JSON.stringify({
                        js: {
                            total_items: 1,
                            max_page_items: 14,
                            data: [{ id: '101', name: 'Live One', tv_genre_id: '10', enable_tv_archive: 1 }],
                        },
                    }),
                    { status: 200 }
                );
            }
            return new Response(JSON.stringify({ js: { data: [], total_items: 0 } }), { status: 200 });
        };

        const okRes = await worker.fetch(
            new Request('https://sv.test/api/admin/device/catalog/load-direct', {
                method: 'POST',
                headers: adminHeaders,
                body: JSON.stringify({ device_id: devId, source_key: sourceKey }),
            }),
            env
        );
        assert.equal(okRes.status, 200);
        assert.equal(sawProfile, true);
        const okJson = await okRes.json();
        assert.equal(okJson.counts.live, 1);
        assert.equal(okJson.counts.catchup, 1);

        // 3) Pending device reports catalog-error via /api/device/catalog-error —
        //    must clear refresh_requested_at AND preserve previously synced items!
        await worker.fetch(
            new Request('https://sv.test/api/admin/device/catalog/refresh', {
                method: 'POST',
                headers: adminHeaders,
                body: JSON.stringify({ device_id: devId, source_key: sourceKey }),
            }),
            env
        );
        const chalRes = await worker.fetch(
            new Request('https://sv.test/api/device/challenge', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ device_id: devId }),
            }),
            env
        );
        const { nonce } = await chalRes.json();
        const sig = await signChallenge(dev.pair.privateKey, devId, nonce);
        const errRes = await worker.fetch(
            new Request('https://sv.test/api/device/catalog-error', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    device_id: devId,
                    nonce,
                    challenge_signature: sig,
                    source_key: sourceKey,
                    stage: 'handshake',
                    http_status: 403,
                    code: 'provider_auth_403',
                    message: 'Stalker handshake returned HTTP 403 on device.',
                }),
            }),
            env
        );
        assert.equal(errRes.status, 200);

        const catRes = await worker.fetch(
            new Request(`https://sv.test/api/admin/device/catalog?device_id=${devId}&source_key=${sourceKey}&type=live`, {
                headers: { Cookie: 'smartview_admin_sid=' + 'x'.repeat(64) },
            }),
            env
        );
        const catJson = await catRes.json();
        assert.equal(catJson.total_catalog, 1, 'previously valid catalog items must be preserved after error');
        assert.equal(catJson.sync_state.sync_status, 'ERROR');
        assert.equal(catJson.sync_state.refresh_requested_at, null, 'refresh_requested_at must be cleared to prevent loops');
        assert.ok(catJson.sync_state.sync_error.includes('handshake'));
        assert.ok(catJson.sync_state.last_catalog_refresh_at, 'last_catalog_refresh_at must be preserved');
    } finally {
        globalThis.fetch = origFetch;
    }
});
