import { TestBed } from '@angular/core/testing';
import {
    compareSmartViewVersions,
    SmartViewAuthService,
} from './smartview-auth.service';
import { SMARTVIEW_AUTH_OFFLINE_GRACE_MS } from './smartview-auth.config';

describe('SmartViewAuthService', () => {
    it('starts locked with default SmartView UPI ID', () => {
        TestBed.configureTestingModule({ providers: [SmartViewAuthService] });
        const service = TestBed.inject(SmartViewAuthService);

        expect(service.unlocked()).toBe(false);
        expect(service.status()).toBe('INITIALIZING');
        expect(service.settings().upi_id).toBe('ravipatidar.patel-1@oksbi');
        expect(service.settings().upi_payee_name).toBe('SmartView');
        expect(service.settings().allow_payment_proof).toBe(true);
    });

    it('rejects unsupported screenshot MIME types', async () => {
        TestBed.configureTestingModule({ providers: [SmartViewAuthService] });
        const service = TestBed.inject(SmartViewAuthService);

        const badFile = new File(['hello'], 'test.gif', { type: 'image/gif' });
        await expect(service.compressScreenshotFile(badFile)).rejects.toThrow(
            'Only JPG, PNG, and WEBP images are supported.'
        );
    });

    it('fails closed when WebCrypto or IndexedDB is unavailable', async () => {
        TestBed.configureTestingModule({ providers: [SmartViewAuthService] });
        const service = TestBed.inject(SmartViewAuthService);

        await service.initialize();

        expect(service.initializing()).toBe(false);
        expect(service.unlocked()).toBe(false);
        expect(service.status()).toBe('ERROR');
    });

    it('compares semantic app versions accurately', () => {
        expect(compareSmartViewVersions('1.0.0', '1.0.0')).toBe(0);
        expect(compareSmartViewVersions('1.0.0', '1.2.0')).toBe(-1);
        expect(compareSmartViewVersions('2.0.0', '1.9.9')).toBe(1);
        expect(compareSmartViewVersions('0.26.0', '1.0.0')).toBe(-1);
    });

    it('enforces offline grace window ceiling in checkCachedGrantValid', async () => {
        TestBed.configureTestingModule({ providers: [SmartViewAuthService] });
        const service = TestBed.inject(SmartViewAuthService);
        const now = Date.now();
        const staleIssuedAt = now - SMARTVIEW_AUTH_OFFLINE_GRACE_MS - 60_000;
        const internal = service as unknown as {
            verifyServerGrantSignature: () => Promise<unknown>;
            checkCachedGrantValid: (identity: unknown) => Promise<boolean>;
        };
        jest.spyOn(internal, 'verifyServerGrantSignature').mockResolvedValue({
            v: 2,
            app: 'SmartView',
            device_id: 'sv-test',
            public_key_hash: 'hash',
            activation_code: 'SV-TEST-0001',
            license_key: 'SVL-TEST',
            license_status: 'ACTIVE',
            is_lifetime: true,
            status_reason: '',
            issued_at_ms: staleIssuedAt,
            refresh_after_ms: now + 60_000,
            expires_at_ms: now + 86_400_000,
            nonce: 'n1',
        });

        const valid = await internal.checkCachedGrantValid({
            deviceId: 'sv-test',
            publicKeyHash: 'hash',
            serverPublicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
            cachedGrant: { payloadB64: 'p', signatureB64: 's', payload: {} },
        });
        expect(valid).toBe(false);
    });

    it('rejects expired non-lifetime licenses even when offline grant has not expired', async () => {
        TestBed.configureTestingModule({ providers: [SmartViewAuthService] });
        const service = TestBed.inject(SmartViewAuthService);
        const now = Date.now();
        const internal = service as unknown as {
            verifyServerGrantSignature: () => Promise<unknown>;
            checkCachedGrantValid: (identity: unknown) => Promise<boolean>;
        };
        jest.spyOn(internal, 'verifyServerGrantSignature').mockResolvedValue({
            v: 2,
            app: 'SmartView',
            device_id: 'sv-test',
            public_key_hash: 'hash',
            activation_code: 'SV-TEST-0001',
            license_key: 'SVL-TEST',
            license_status: 'ACTIVE',
            is_lifetime: false,
            license_expires_at: new Date(now - 10_000).toISOString(),
            status_reason: '',
            issued_at_ms: now - 1_000,
            refresh_after_ms: now + 60_000,
            expires_at_ms: now + 86_400_000,
            nonce: 'n1',
        });

        const valid = await internal.checkCachedGrantValid({
            deviceId: 'sv-test',
            publicKeyHash: 'hash',
            serverPublicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
            cachedGrant: { payloadB64: 'p', signatureB64: 's', payload: {} },
        });
        expect(valid).toBe(false);
    });
});
