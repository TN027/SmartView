import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

function createCatalogD1() {
    const tables = {
        admin_sessions: [{ username: 'Owner', csrf_token: 'csrf_tok', expires_at: Math.floor(Date.now() / 1000) + 3600 }],
        devices: [
            { device_id: 'sv-bulk-device-00001', activation_code: 'SV-BLK1-0001', status: 'ACTIVE' },
            { device_id: 'sv-bulk-device-00002', activation_code: 'SV-BLK2-0002', status: 'ACTIVE' },
        ],
        device_iptv_configs: [
            { device_id: 'sv-bulk-device-00001', source_key: 'src_cat_01', source_type: 'xtream', display_name: 'Main', enabled: 1 },
            { device_id: 'sv-bulk-device-00002', source_key: 'src_cat_01', source_type: 'xtream', display_name: 'Main', enabled: 1 },
        ],
        device_catalog_items: [],
        device_catalog_sync_state: [],
        device_content_permissions: [],
        device_permission_sync_state: [],
        audit_logs: [],
    };
    // Seed 150 channels across 2 categories (100 Sports, 50 News) to exceed 1 pagination page!
    for (let i = 1; i <= 100; i++) {
        tables.device_catalog_items.push({
            device_id: 'sv-bulk-device-00001',
            source_key: 'src_cat_01',
            content_type: 'live',
            content_id: `sp_${i}`,
            category_id: 'cat_sports',
            category_name: 'Sports',
            title: `Sports ${i}`,
            has_catchup: 0,
        });
    }
    for (let i = 1; i <= 50; i++) {
        tables.device_catalog_items.push({
            device_id: 'sv-bulk-device-00001',
            source_key: 'src_cat_01',
            content_type: 'live',
            content_id: `nw_${i}`,
            category_id: 'cat_news',
            category_name: 'News',
            title: `News ${i}`,
            has_catchup: 0,
        });
    }

    function filterRows(sql, binds) {
        const s = sql.replace(/\s+/g, ' ').trim();
        let rows = tables.device_catalog_items.filter(
            (r) => r.device_id === binds[0] && r.source_key === binds[1] && r.content_type === binds[2]
        );
        if (s.includes('category_id = ?')) {
            rows = rows.filter((r) => r.category_id === binds[3] || r.category_name.toLowerCase() === String(binds[4]).toLowerCase());
        }
        return rows;
    }

    function prepare(sql) {
        const s = sql.replace(/\s+/g, ' ').trim();
        let binds = [];
        const stmt = {
            bind(...args) { binds = args; return stmt; },
            async first() {
                if (s.includes('FROM admin_sessions')) {
                    return tables.admin_sessions[0];
                }
                if (s.includes('FROM device_content_permissions WHERE device_id = ? AND source_key = ? AND content_type = ?')) {
                    return tables.device_content_permissions.find(
                        (p) => p.device_id === binds[0] && p.source_key === binds[1] && p.content_type === binds[2]
                    ) || null;
                }
                if (s.startsWith('SELECT COUNT(*) AS cnt FROM device_catalog_items')) {
                    return { cnt: filterRows(s, binds).length };
                }
                if (s.includes('FROM device_permission_sync_state')) {
                    return tables.device_permission_sync_state.find((r) => r.device_id === binds[0]) || null;
                }
                if (s.includes('FROM device_catalog_sync_state')) {
                    return tables.device_catalog_sync_state.find((r) => r.device_id === binds[0] && r.source_key === binds[1]) || null;
                }
                return null;
            },
            async all() {
                if (s.includes('GROUP BY category_id, category_name')) {
                    const base = tables.device_catalog_items.filter(
                        (r) => r.device_id === binds[0] && r.source_key === binds[1] && r.content_type === binds[2]
                    );
                    const map = new Map();
                    for (const r of base) {
                        const cur = map.get(r.category_id) || { category_id: r.category_id, category_name: r.category_name, item_count: 0 };
                        cur.item_count += 1;
                        map.set(r.category_id, cur);
                    }
                    return { results: Array.from(map.values()) };
                }
                if (s.startsWith('SELECT content_id, category_id FROM device_catalog_items')) {
                    return { results: filterRows(s, binds) };
                }
                if (s.startsWith('SELECT content_id, category_id, category_name FROM device_catalog_items')) {
                    return { results: filterRows(s, binds) };
                }
                if (s.startsWith('SELECT content_id, category_id, category_name, title, has_catchup FROM device_catalog_items')) {
                    const rows = filterRows(s, binds);
                    if (s.includes('LIMIT ? OFFSET ?')) {
                        const pageSize = binds[binds.length - 2];
                        const offset = binds[binds.length - 1];
                        return { results: rows.slice(offset, offset + pageSize) };
                    }
                    return { results: rows };
                }
                return { results: [] };
            },
            async run() {
                if (s.startsWith('INSERT INTO device_content_permissions')) {
                    const [device_id, source_key, content_type, mode, selected_ids_json, selected_categories_json] = binds;
                    const idx = tables.device_content_permissions.findIndex(
                        (p) => p.device_id === device_id && p.source_key === source_key && p.content_type === content_type
                    );
                    const rec = { device_id, source_key, content_type, mode, selected_ids_json, selected_categories_json, policy_revision: 1 };
                    if (idx >= 0) {
                        rec.policy_revision = tables.device_content_permissions[idx].policy_revision + 1;
                        tables.device_content_permissions[idx] = rec;
                    } else {
                        tables.device_content_permissions.push(rec);
                    }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO device_permission_sync_state')) {
                    const device_id = binds[0];
                    const existing = tables.device_permission_sync_state.find((r) => r.device_id === device_id);
                    if (existing) existing.permission_revision += 1;
                    else tables.device_permission_sync_state.push({ device_id, permission_revision: 1, offline_grace_ms: 86400000 });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith('INSERT INTO audit_logs')) {
                    tables.audit_logs.push(binds);
                    return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
            },
        };
        return stmt;
    }

    return { tables, db: { prepare, async batch() { return []; } } };
}

function adminReq(url, method = 'GET', body = null) {
    const headers = {
        Cookie: 'smartview_admin_sid=' + 'b'.repeat(64),
        Origin: 'https://sv.test',
    };
    if (method !== 'GET') {
        headers['Content-Type'] = 'application/json';
        headers['X-CSRF-Token'] = 'csrf_tok';
    }
    return new Request(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
}

test('Full-catalog bulk check/uncheck spans all 150 items, category tri-state counts are exact, and ALLOW_SELECTED keeps new channels blocked', async () => {
    const { tables, db } = createCatalogD1();
    const env = { MY_DB: db };

    // 1. Check entire Sports category (100 items) starting from ALLOW_ALL -> switches to ALLOW_SELECTED with Sports checked & News unchecked.
    const bulk1 = await worker.fetch(
        adminReq('https://sv.test/api/admin/device/permissions/bulk-set', 'POST', {
            device_id: 'sv-bulk-device-00001',
            source_key: 'src_cat_01',
            content_type: 'live',
            action: 'check_category',
            category: 'cat_sports',
            mode: 'ALLOW_SELECTED',
        }),
        env
    );
    assert.equal(bulk1.status, 200);
    const b1 = await bulk1.json();
    assert.equal(b1.mode, 'ALLOW_SELECTED');
    assert.equal(b1.total_affected, 100);
    assert.equal(b1.selected_ids.length, 100);

    // 2. Verify catalog endpoint reports exact enabled/disabled counts across ALL 150 items (beyond page 1!).
    const catRes = await worker.fetch(
        adminReq('https://sv.test/api/admin/device/catalog?device_id=sv-bulk-device-00001&source_key=src_cat_01&type=live&page=1&page_size=50'),
        env
    );
    const cat = await catRes.json();
    assert.equal(cat.total_catalog, 150);
    assert.equal(cat.total_enabled, 100);
    assert.equal(cat.total_disabled, 50);
    const sportsCat = cat.categories.find((c) => c.category_id === 'cat_sports');
    const newsCat = cat.categories.find((c) => c.category_id === 'cat_news');
    assert.equal(sportsCat.enabled_count, 100);
    assert.equal(newsCat.enabled_count, 0);

    // 3. Add a NEW channel after refresh while mode is ALLOW_SELECTED -> must remain DISABLED automatically!
    tables.device_catalog_items.push({
        device_id: 'sv-bulk-device-00001',
        source_key: 'src_cat_01',
        content_type: 'live',
        content_id: 'nw_new_51',
        category_id: 'cat_news',
        category_name: 'News',
        title: 'Brand New Channel 51',
        has_catchup: 0,
    });
    const catAfter = await (await worker.fetch(
        adminReq('https://sv.test/api/admin/device/catalog?device_id=sv-bulk-device-00001&source_key=src_cat_01&type=live&filter=disabled'),
        env
    )).json();
    assert.equal(catAfter.total, 51);
    assert.ok(catAfter.items.some((i) => i.content_id === 'nw_new_51'));

    // 4. Uncheck All (full catalog) -> DISABLE_ALL across all 151 items.
    const bulkOff = await (await worker.fetch(
        adminReq('https://sv.test/api/admin/device/permissions/bulk-set', 'POST', {
            device_id: 'sv-bulk-device-00001',
            source_key: 'src_cat_01',
            content_type: 'live',
            action: 'uncheck_all',
        }),
        env
    )).json();
    assert.equal(bulkOff.mode, 'DISABLE_ALL');
    assert.equal(bulkOff.total_affected, 151);

    // 5. Device 2 permissions remain completely independent (zero rules modified).
    assert.equal(
        tables.device_content_permissions.filter((p) => p.device_id === 'sv-bulk-device-00002').length,
        0
    );
});
