import {
    ChangeDetectionStrategy,
    Component,
    computed,
    inject,
    signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SmartViewAuthService } from './smartview-auth.service';

@Component({
    selector: 'app-smartview-auth-gate',
    standalone: true,
    imports: [FormsModule],
    templateUrl: './smartview-auth-gate.component.html',
    styleUrl: './smartview-auth-gate.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SmartViewAuthGateComponent {
    readonly auth = inject(SmartViewAuthService);

    readonly customerName = signal('');
    readonly customerMobile = signal('');
    readonly customerEmail = signal('');
    readonly paymentReference = signal('');
    readonly customerMessage = signal('');
    readonly screenshotDataUrl = signal('');
    readonly screenshotMime = signal('');
    readonly screenshotError = signal('');
    readonly copiedCode = signal(false);
    readonly copiedUpi = signal(false);

    readonly statusLabel = computed(() => {
        switch (this.auth.status()) {
            case 'INITIALIZING':
                return 'Checking Authorization...';
            case 'PENDING_PAYMENT':
                return 'Awaiting Activation';
            case 'PAYMENT_SUBMITTED':
                return 'Pending Owner Approval';
            case 'ACTIVE':
                return 'Approved';
            case 'REJECTED':
                return 'Request Rejected';
            case 'SUSPENDED':
                return 'Device Blocked';
            case 'REVOKED':
                return 'Access Revoked';
            case 'EXPIRED':
                return 'License Expired';
            case 'TRANSFER_REQUIRED':
                return 'Transfer Required';
            default:
                return 'Verification Unavailable';
        }
    });

    readonly priceDisplay = computed(() => {
        const price =
            this.auth.customPrice() ||
            this.auth.effectivePrice() ||
            this.auth.settings().purchase_price;
        if (!price) return '';
        return `${this.auth.currency() || this.auth.settings().currency || 'INR'} ${price}`;
    });

    async onCopyCode(): Promise<void> {
        const ok = await this.auth.copyText(this.auth.activationCode());
        if (ok) {
            this.copiedCode.set(true);
            setTimeout(() => this.copiedCode.set(false), 1800);
        }
    }

    async onCopyUpi(): Promise<void> {
        const ok = await this.auth.copyText(this.auth.settings().upi_id);
        if (ok) {
            this.copiedUpi.set(true);
            setTimeout(() => this.copiedUpi.set(false), 1800);
        }
    }

    async onFileSelected(event: Event): Promise<void> {
        const input = event.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        await this.attachScreenshot(file);
        input.value = '';
    }

    async onPaste(event: ClipboardEvent): Promise<void> {
        const items = event.clipboardData?.items;
        if (!items) return;
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item.type.startsWith('image/')) {
                const file = item.getAsFile();
                if (file) {
                    event.preventDefault();
                    await this.attachScreenshot(file);
                    return;
                }
            }
        }
    }

    removeScreenshot(): void {
        this.screenshotDataUrl.set('');
        this.screenshotMime.set('');
        this.screenshotError.set('');
    }

    async onSubmit(): Promise<void> {
        const ok = await this.auth.submitActivationRequest({
            customerName: this.customerName(),
            customerMobile: this.customerMobile(),
            customerEmail: this.customerEmail(),
            paymentReference: this.paymentReference(),
            customerMessage: this.customerMessage(),
            screenshotDataUrl: this.screenshotDataUrl(),
            screenshotMime: this.screenshotMime(),
        });
        if (ok) {
            this.paymentReference.set('');
            this.customerMessage.set('');
            this.removeScreenshot();
        }
    }

    async onRefresh(): Promise<void> {
        await this.auth.refreshStatus();
    }

    async onGenerateMobileQr(): Promise<void> {
        await this.auth.generateMobileUploadQr();
    }

    private async attachScreenshot(file: File): Promise<void> {
        this.screenshotError.set('');
        try {
            const compressed = await this.auth.compressScreenshotFile(file);
            this.screenshotDataUrl.set(compressed.dataUrl);
            this.screenshotMime.set(compressed.mime);
        } catch (err) {
            this.screenshotError.set(
                err instanceof Error
                    ? err.message
                    : 'Could not attach screenshot.'
            );
        }
    }
}
