import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SmartViewAuthGateComponent } from './smartview-auth-gate.component';
import {
    SmartViewAuthService,
    SmartViewAuthStatus,
    SmartViewPublicSettings,
} from './smartview-auth.service';

describe('SmartViewAuthGateComponent', () => {
    let fixture: ComponentFixture<SmartViewAuthGateComponent>;
    let refreshSpy: jest.Mock;
    let copySpy: jest.Mock;
    let ensureQrSpy: jest.Mock;

    beforeEach(async () => {
        refreshSpy = jest.fn().mockResolvedValue(undefined);
        copySpy = jest.fn().mockResolvedValue(true);
        ensureQrSpy = jest.fn().mockResolvedValue(undefined);

        const settings: SmartViewPublicSettings = {
            contact_name: 'SHLOK07',
            whatsapp_number: '+91 6353017537',
            whatsapp_url: 'https://wa.me/916353017537',
            approval_message:
                'Your request will be reviewed within 24 hours. Please contact us on WhatsApp and share your activation code.',
            payment_instructions:
                'Your request will be reviewed within 24 hours. Please contact us on WhatsApp and share your activation code.',
            allow_payment_proof: false,
            support_contact: 'Developed by RaviPatidar',
            maintenance_mode: false,
            maintenance_message: '',
        };

        await TestBed.configureTestingModule({
            imports: [SmartViewAuthGateComponent],
            providers: [
                {
                    provide: SmartViewAuthService,
                    useValue: {
                        status: signal<SmartViewAuthStatus>('PENDING_PAYMENT'),
                        statusReason: signal(''),
                        activationCode: signal('SV-ABCD-2345'),
                        settings: signal(settings),
                        errorMessage: signal(''),
                        successMessage: signal(''),
                        checking: signal(false),
                        whatsappQrDataUrl: signal('data:image/png;base64,qr'),
                        updateAvailable: signal(false),
                        versionBlocked: signal(false),
                        refreshStatus: refreshSpy,
                        copyText: copySpy,
                        ensureWhatsAppQr: ensureQrSpy,
                        getWhatsAppContactUrl: () =>
                            'https://wa.me/916353017537?text=Hello%20SmartView%2C%20please%20approve%20my%20activation%20code%3A%20SV-ABCD-2345',
                    },
                },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(SmartViewAuthGateComponent);
        fixture.detectChanges();
    });

    it('renders SmartView branding, Developed by RaviPatidar, WhatsApp approval info, and QR with zero UPI', () => {
        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('SmartView');
        expect(text).toContain('Developed by RaviPatidar');
        expect(text).toContain('SHLOK07');
        expect(text).toContain('Owner Approval Required');
        expect(text).toContain('24 hours');
        expect(text).toContain('SV-ABCD-2345');
        expect(text).toContain('+91 6353017537');
        expect(text.toLowerCase()).not.toContain('upi');
        expect(text.toLowerCase()).not.toContain('oksbi');

        const waLink = fixture.nativeElement.querySelector(
            '[data-test-id="contact-whatsapp-btn"]'
        ) as HTMLAnchorElement | null;
        expect(waLink?.href).toContain('https://wa.me/916353017537');
        expect(waLink?.href).toContain('SV-ABCD-2345');

        const qr = fixture.nativeElement.querySelector(
            '[data-test-id="whatsapp-qr-img"]'
        ) as HTMLImageElement | null;
        expect(qr?.src).toContain('data:image/png;base64,qr');
    });

    it('triggers copy code, copy WhatsApp number, and refresh approval status', async () => {
        await fixture.componentInstance.onCopyCode();
        expect(copySpy).toHaveBeenCalledWith('SV-ABCD-2345');

        await fixture.componentInstance.onCopyWhatsapp();
        expect(copySpy).toHaveBeenCalledWith('+91 6353017537');

        await fixture.componentInstance.onRefresh();
        expect(refreshSpy).toHaveBeenCalled();
    });
});
