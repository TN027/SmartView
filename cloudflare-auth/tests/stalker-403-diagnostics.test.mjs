import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

test('Admin direct provider catalog loading is retired (HTTP 410) with zero outbound provider requests', async () => {
    const origFetch = globalThis.fetch;
    let outboundCalls = 0;
    globalThis.fetch = async () => {
        outboundCalls += 1;
        throw new Error('Unexpected outbound provider request');
    };
    try {
        const sessTok = 'a'.repeat(64);
        const env = {
            MY_DB: {
                prepare(sql) {
                    const stmt = {
                        bind() { return stmt; },
                        async first() {
                            if (sql.includes('FROM admin_sessions')) {
                                return { username: 'Owner', csrf_token: 'csrf123', expires_at: Math.floor(Date.now() / 1000) + 3600 };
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
                body: JSON.stringify({ device_id: 'sv-test000000000000000000000001', source_key: 'src_test' }),
            }),
            env
        );
        assert.equal(res.status, 410);
        const json = await res.json();
        assert.equal(json.ok, false);
        assert.equal(json.code, 'retired');
        assert.equal(outboundCalls, 0, 'Worker must NOT make outbound IPTV provider catalog requests');
    } finally {
        globalThis.fetch = origFetch;
    }
});
