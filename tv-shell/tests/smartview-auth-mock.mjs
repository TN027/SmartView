import { webcrypto, createHash, randomUUID } from 'node:crypto';

export async function mockSmartViewAuth(page) {
    const subtle = webcrypto.subtle;

    const keys = await subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
    );

    const publicJwk = await subtle.exportKey(
        'jwk', keys.publicKey
    );

    const devices = new Map();
    const challenges = new Map();

    await page.route(
        'https://iptv-ultra-api.shlokpatel303345.workers.dev/**',
        async (route) => {
            const request = route.request();
            const path = new URL(request.url()).pathname;
            const body = request.postDataJSON?.() || {};

            const reply = (data, status = 200) =>
                route.fulfill({
                    status,
                    headers: {
                        'Access-Control-Allow-Origin': '*',
                        'Access-Control-Allow-Headers': 'content-type',
                        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
                    },
                    contentType: 'application/json',
                    body: JSON.stringify(data)
                });

            if (request.method() === 'OPTIONS') {
                return reply({});
            }

            switch (path) {
                case '/api/app/settings':
                    return reply({
                        ok: true,
                        settings: {
                            maintenance_mode: false,
                            currency: 'INR'
                        }
                    });

                case '/api/auth/public-key':
                    return reply({
                        ok: true,
                        public_jwk: publicJwk
                    });

                case '/api/device/register':
                    devices.set(body.device_id, body.public_key_spki);
                    return reply({
                        ok: true,
                        activation_code: 'TEST-ONLY',
                        license_status: 'ACTIVE'
                    });

                case '/api/device/challenge': {
                    const nonce = randomUUID();
                    challenges.set(body.device_id, nonce);
                    return reply({ ok: true, nonce });
                }

                case '/api/device/verify': {
                    const spki = devices.get(body.device_id);
                    const nonce = challenges.get(body.device_id);

                    if (!spki || !nonce || nonce !== body.nonce) {
                        return reply({ ok: false }, 403);
                    }

                    const deviceKey = await subtle.importKey(
                        'spki',
                        Buffer.from(spki, 'base64'),
                        { name: 'ECDSA', namedCurve: 'P-256' },
                        false,
                        ['verify']
                    );

                    const valid = await subtle.verify(
                        { name: 'ECDSA', hash: 'SHA-256' },
                        deviceKey,
                        Buffer.from(body.challenge_signature, 'base64'),
                        Buffer.from(`${body.device_id}:${nonce}`)
                    );

                    if (!valid) {
                        return reply({ ok: false }, 403);
                    }

                    challenges.delete(body.device_id);

                    const now = Date.now();

                    const payload = {
                        v: 1,
                        app: 'SmartView',
                        device_id: body.device_id,
                        public_key_hash: createHash('sha256')
                            .update(spki).digest('hex'),
                        activation_code: 'TEST-ONLY',
                        license_key: 'CI-TEST-ONLY',
                        license_status: 'ACTIVE',
                        is_lifetime: false,
                        license_expires_at: new Date(
                            now + 3600000
                        ).toISOString(),
                        status_reason: 'Automated test',
                        issued_at_ms: now,
                        refresh_after_ms: now + 600000,
                        expires_at_ms: now + 3600000,
                        nonce
                    };

                    const encoded = Buffer.from(
                        JSON.stringify(payload)
                    ).toString('base64url');

                    const signature = await subtle.sign(
                        { name: 'ECDSA', hash: 'SHA-256' },
                        keys.privateKey,
                        Buffer.from(encoded)
                    );

                    return reply({
                        ok: true,
                        payload_b64: encoded,
                        signature_b64: Buffer.from(
                            signature
                        ).toString('base64url')
                    });
                }

                default:
                    return reply({ ok: false }, 404);
            }
        }
    );
}
