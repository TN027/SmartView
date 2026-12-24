import { TestBed } from '@angular/core/testing';
import { SmartViewAuthService } from './smartview-auth.service';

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
});
