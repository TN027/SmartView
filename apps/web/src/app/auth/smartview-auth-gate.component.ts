import {
    ChangeDetectionStrategy,
    Component,
    computed,
    inject,
    OnInit,
    signal,
} from '@angular/core';
import {
    SMARTVIEW_APPROVAL_SLA_MESSAGE,
    SMARTVIEW_CONTACT_NAME,
    SMARTVIEW_DEVELOPER_CREDIT,
    SMARTVIEW_WHATSAPP_NUMBER,
} from './smartview-auth.config';
import { SmartViewAuthService } from './smartview-auth.service';

@Component({
    selector: 'app-smartview-auth-gate',
    standalone: true,
    imports: [],
    templateUrl: './smartview-auth-gate.component.html',
    styleUrl: './smartview-auth-gate.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SmartViewAuthGateComponent implements OnInit {
    readonly auth = inject(SmartViewAuthService);
    readonly developerCredit = SMARTVIEW_DEVELOPER_CREDIT;
    readonly defaultContactName = SMARTVIEW_CONTACT_NAME;
    readonly defaultWhatsappNumber = SMARTVIEW_WHATSAPP_NUMBER;
    readonly defaultApprovalMessage = SMARTVIEW_APPROVAL_SLA_MESSAGE;

    readonly copiedCode = signal(false);
    readonly copiedWhatsapp = signal(false);

    readonly contactName = computed(
        () => this.auth.settings().contact_name || this.defaultContactName
    );

    readonly whatsappNumber = computed(
        () => this.auth.settings().whatsapp_number || this.defaultWhatsappNumber
    );

    readonly whatsappHref = computed(() => this.auth.getWhatsAppContactUrl());

    readonly approvalMessage = computed(
        () =>
            this.auth.settings().approval_message || this.defaultApprovalMessage
    );

    readonly statusLabel = computed(() => {
        switch (this.auth.status()) {
            case 'INITIALIZING':
                return 'Checking Authorization...';
            case 'PENDING_PAYMENT':
            case 'PAYMENT_SUBMITTED':
                return 'Owner Approval Required';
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

    ngOnInit(): void {
        void this.auth.ensureWhatsAppQr();
    }

    async onCopyCode(): Promise<void> {
        const ok = await this.auth.copyText(this.auth.activationCode());
        if (ok) {
            this.copiedCode.set(true);
            setTimeout(() => this.copiedCode.set(false), 1800);
        }
    }

    async onCopyWhatsapp(): Promise<void> {
        const ok = await this.auth.copyText(this.whatsappNumber());
        if (ok) {
            this.copiedWhatsapp.set(true);
            setTimeout(() => this.copiedWhatsapp.set(false), 1800);
        }
    }

    async onRefresh(): Promise<void> {
        await this.auth.refreshStatus();
    }
}
