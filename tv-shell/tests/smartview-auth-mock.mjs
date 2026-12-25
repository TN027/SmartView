import { webcrypto, createHash, randomUUID } from 'node:crypto';

/**
 * Test-only SmartView authorization mock for Playwright remote-control suites.
 * Never contacts the production Cloudflare Worker and never registers fake devices.
 * Accepts either a Playwright BrowserContext (preferred — covers all pages in
 * the context) or a single Page.
 */
export async function mockSmartViewAuth(target, options = {}) {
    const subtle = webcrypto.subtle;

    const keys = await subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
    );

    const publicJwk = await subtle.exportKey('jwk', keys.publicKey);
    const devices = new Map();
    const challenges = new Map();
    const managedSources = options?.managedSources || [];

    async function signPayload(payloadObj) {
        const encoded = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
        const signature = await subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            keys.privateKey,
            Buffer.from(encoded)
        );
        return {
            payload_b64: encoded,
            signature_b64: Buffer.from(signature).toString('base64url'),
        };
    }

    await target.route(
        'https://iptv-ultra-api.shlokpatel303345.workers.dev/**',
        async (route) => {
            const request = route.request();
            const path = new URL(request.url()).pathname.replace(/\/+$/, '') || '/';
            let body = {};
            try {
                body = request.postDataJSON?.() || {};
            } catch {
                body = {};
            }

            const reply = (data, status = 200) =>
                route.fulfill({
                    status,
                    headers: {
                        'Access-Control-Allow-Origin': '*',
                        'Access-Control-Allow-Headers': 'content-type',
                        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                    },
                    contentType: 'application/json',
                    body: JSON.stringify(data),
                });

            if (request.method() === 'OPTIONS') {
                return reply({});
            }

            switch (path) {
                case '/api/app/settings':
                    return reply({
                        ok: true,
                        settings: {
                            purchase_price: '',
                            currency: 'INR',
                            whatsapp_number: '+91 6353017537',
                            whatsapp_url: 'https://wa.me/916353017537',
                            contact_name: 'SHLOK07',
                            approval_message: 'Automated test mode.',
                            payment_instructions: 'Automated test mode.',
                            allow_payment_proof: false,
                            support_contact: 'Developed by RaviPatidar',
                            min_supported_version: '1.0.0',
                            latest_app_version: '1.0.0',
                            update_message: '',
                            maintenance_mode: false,
                            maintenance_message: '',
                        },
                    });

                case '/api/auth/public-key':
                    return reply({
                        ok: true,
                        alg: 'ES256',
                        public_jwk: {
                            kty: publicJwk.kty,
                            crv: publicJwk.crv,
                            x: publicJwk.x,
                            y: publicJwk.y,
                        },
                    });

                case '/api/device/register':
                    if (!body.device_id || !body.public_key_spki) {
                        return reply({ ok: false, error: 'Invalid device payload' }, 400);
                    }
                    devices.set(body.device_id, body.public_key_spki);
                    return reply({
                        ok: true,
                        device_id: body.device_id,
                        activation_code: 'SV-TEST-0001',
                        license_status: 'ACTIVE',
                        status_reason: 'Automated test',
                        custom_price: '',
                        effective_price: '',
                        currency: 'INR',
                        expires_at: null,
                        is_lifetime: true,
                    });

                case '/api/device/challenge': {
                    if (!devices.has(body.device_id)) {
                        return reply({ ok: false, error: 'Device not registered' }, 404);
                    }
                    const nonce = randomUUID();
                    const now = Date.now();
                    // Key by nonce (matching D1 device_challenges) so concurrent
                    // verify / permissions / iptv-config challenges never overwrite each other.
                    challenges.set(nonce, body.device_id);
                    return reply({
                        ok: true,
                        nonce,
                        expires_at: now + 120_000,
                        server_time_ms: now,
                    });
                }

                case '/api/device/verify': {
                    const spki = devices.get(body.device_id);
                    const challengeDevice = challenges.get(body.nonce);

                    if (!spki || !body.nonce || challengeDevice !== body.device_id) {
                        return reply({ ok: false, error: 'Invalid challenge' }, 403);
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
                        Buffer.from(`${body.device_id}:${body.nonce}`)
                    );

                    if (!valid) {
                        return reply({ ok: false, error: 'Bad signature' }, 403);
                    }

                    challenges.delete(body.nonce);
                    const nonce = body.nonce;

                    const now = Date.now();
                    const payload = {
                        v: 2,
                        app: 'SmartView',
                        device_id: body.device_id,
                        public_key_hash: createHash('sha256')
                            .update(spki)
                            .digest('hex'),
                        activation_code: 'SV-TEST-0001',
                        license_key: 'SVL-TEST-ONLY-0001',
                        license_status: 'ACTIVE',
                        license_type: 'COMPLIMENTARY',
                        is_lifetime: true,
                        license_expires_at: null,
                        status_reason: 'Automated test',
                        issued_at_ms: now,
                        refresh_after_ms: now + 600_000,
                        expires_at_ms: now + 3_600_000,
                        nonce,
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
                        signature_b64: Buffer.from(signature).toString('base64url'),
                        server_time_ms: now,
                        license_status: 'ACTIVE',
                        license_type: 'COMPLIMENTARY',
                        is_lifetime: true,
                        license_expires_at: null,
                        status_reason: 'Automated test',
                        custom_price: '',
                        effective_price: '',
                        currency: 'INR',
                    });
                }

                case '/api/device/permissions': {
                    const spki = devices.get(body.device_id) || '';
                    const nonce = body.nonce || '';
                    challenges.delete(nonce);
                    const now = Date.now();
                    const permRev = managedSources.length ? 1 : 0;
                    const knownRev = Number(body.known_revision ?? -1);
                    if (knownRev >= 0 && knownRev === permRev) {
                        return reply({
                            ok: true,
                            unchanged: true,
                            permission_revision: permRev,
                            managed_only: true,
                            display_mode: '',
                            config_revision: managedSources.length ? 1 : 0,
                            catalog_refresh_requests: [],
                        });
                    }
                    const signed = await signPayload({
                        v: 1,
                        app: 'SmartView',
                        device_id: body.device_id,
                        public_key_hash: createHash('sha256').update(spki).digest('hex'),
                        permission_revision: permRev,
                        managed_only: true,
                        display_mode: '',
                        issued_at_ms: now,
                        offline_grace_ms: 86_400_000,
                        nonce,
                        rules: [],
                    });
                    return reply({
                        ok: true,
                        unchanged: false,
                        ...signed,
                        permission_revision: permRev,
                        managed_only: true,
                        display_mode: '',
                        config_revision: managedSources.length ? 1 : 0,
                        catalog_refresh_requests: [],
                    });
                }

                case '/api/device/iptv-config': {
                    challenges.delete(body.nonce);
                    const cfgRev = managedSources.length ? 1 : 0;
                    const knownRev = Number(body.known_revision ?? -1);
                    if (knownRev >= 0 && knownRev === cfgRev) {
                        return reply({
                            ok: true,
                            unchanged: true,
                            config_revision: cfgRev,
                            managed_only: true,
                            sources: [],
                        });
                    }
                    return reply({
                        ok: true,
                        unchanged: false,
                        config_revision: cfgRev,
                        managed_only: true,
                        sources: managedSources,
                    });
                }

                case '/api/device/iptv-config/ack':
                case '/api/device/permissions/ack':
                    challenges.delete(body.nonce);
                    return reply({ ok: true, applied_revision: Number(body.applied_revision || 0), sync_status: 'SYNCED' });

                case '/api/device/catalog-prep':
                    challenges.delete(body.nonce);
                    return reply({ ok: true, jobs: [], playback_authorized: false });

                case '/api/device/catalog-error':
                    challenges.delete(body.nonce);
                    return reply({ ok: true, recorded: true });

                default:
                    return reply({ ok: false, error: 'Not mocked' }, 404);
            }
        }
    );
}

/** Wait until Angular has booted and SmartView authorization has unlocked via the test mock. */
export async function waitForSmartViewUnlocked(page, timeout = 15_000) {
    await page.waitForFunction(
        () => {
            const gate = document.querySelector('app-smartview-auth-gate');
            const viewport = document.querySelector('.app-viewport');
            return !gate && Boolean(viewport);
        },
        null,
        { timeout }
    );
}
