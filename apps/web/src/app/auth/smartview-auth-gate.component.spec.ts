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
    let submitSpy: jest.Mock;
    let refreshSpy: jest.Mock;
    let qrSpy: jest.Mock;
    let copySpy: jest.Mock;

    beforeEach(async () => {
        submitSpy = jest.fn().mockResolvedValue(true);
        refreshSpy = jest.fn().mockResolvedValue(undefined);
        qrSpy = jest.fn().mockResolvedValue(undefined);
        copySpy = jest.fn().mockResolvedValue(true);

        const settings: SmartViewPublicSettings = {
            purchase_price: '499',
            currency: 'INR',
            upi_id: 'ravipatidar.patel-1@oksbi',
            upi_payee_name: 'SmartView',
            qr_code_url: '',
            payment_instructions: 'Optional proof.',
            allow_payment_proof: true,
            support_contact: 'Made by Ravi Patidar',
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
                        customPrice: signal(''),
                        effectivePrice: signal('499'),
                        currency: signal('INR'),
                        errorMessage: signal(''),
                        successMessage: signal(''),
                        submitting: signal(false),
                        checking: signal(false),
                        mobileQrDataUrl: signal(''),
                        mobileQrLoading: signal(false),
                        updateAvailable: signal(false),
                        versionBlocked: signal(false),
                        submitActivationRequest: submitSpy,
                        refreshStatus: refreshSpy,
                        generateMobileUploadQr: qrSpy,
                        copyText: copySpy,
                        compressScreenshotFile: jest.fn(),
                    },
                },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(SmartViewAuthGateComponent);
        fixture.detectChanges();
    });

    it('renders SmartView branding, developer credit, device code, and UPI ID', () => {
        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('SmartView');
        expect(text).toContain('Made by Ravi Patidar');
        expect(text).toContain('SV-ABCD-2345');
        expect(text).toContain('ravipatidar.patel-1@oksbi');
        expect(text).toContain('INR 499');
    });

    it('allows submitting activation request with all optional fields empty', async () => {
        await fixture.componentInstance.onSubmit();
        expect(submitSpy).toHaveBeenCalledWith({
            customerName: '',
            customerMobile: '',
            customerEmail: '',
            paymentReference: '',
            customerMessage: '',
            screenshotDataUrl: '',
            screenshotMime: '',
        });
    });

    it('triggers copy, refresh, and mobile QR actions', async () => {
        await fixture.componentInstance.onCopyCode();
        expect(copySpy).toHaveBeenCalledWith('SV-ABCD-2345');

        await fixture.componentInstance.onCopyUpi();
        expect(copySpy).toHaveBeenCalledWith('ravipatidar.patel-1@oksbi');

        await fixture.componentInstance.onRefresh();
        expect(refreshSpy).toHaveBeenCalled();

        await fixture.componentInstance.onGenerateMobileQr();
        expect(qrSpy).toHaveBeenCalled();
    });
});
