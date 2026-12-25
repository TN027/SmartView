import { Injectable, OnDestroy, signal } from '@angular/core';
import {
    SMARTVIEW_APP_VERSION,
    SMARTVIEW_APPROVAL_SLA_MESSAGE,
    SMARTVIEW_AUTH_API_URL,
    SMARTVIEW_AUTH_DB_NAME,
    SMARTVIEW_AUTH_DB_VERSION,
    SMARTVIEW_AUTH_OFFLINE_GRACE_MS,
    SMARTVIEW_AUTH_POLL_MS,
    SMARTVIEW_AUTH_RECORD_KEY,
    SMARTVIEW_AUTH_REVERIFY_MS,
    SMARTVIEW_AUTH_STORE_NAME,
    SMARTVIEW_CONTACT_NAME,
    SMARTVIEW_DEFAULT_INSTRUCTIONS,
    SMARTVIEW_DEVELOPER_CREDIT,
    SMARTVIEW_MAX_SCREENSHOT_DATA_URL_LEN,
    SMARTVIEW_WHATSAPP_NUMBER,
    SMARTVIEW_WHATSAPP_URL,
} from './smartview-auth.config';

export type SmartViewAuthStatus =
    | 'INITIALIZING'
    | 'PENDING_PAYMENT'
    | 'PAYMENT_SUBMITTED'
    | 'ACTIVE'
    | 'REJECTED'
    | 'SUSPENDED'
    | 'REVOKED'
    | 'EXPIRED'
    | 'TRANSFER_REQUIRED'
    | 'ERROR';

export interface SmartViewPublicSettings {
    purchase_price?: string;
    currency?: string;
    contact_name?: string;
    whatsapp_number: string;
    whatsapp_url: string;
    approval_message: string;
    payment_instructions: string;
    allow_payment_proof: boolean;
    support_contact: string;
    min_supported_version?: string;
    latest_app_version?: string;
    update_message?: string;
    maintenance_mode: boolean;
    maintenance_message: string;
}

export interface SmartViewActivationForm {
    customerName: string;
    customerMobile: string;
    customerEmail: string;
    paymentReference: string;
    customerMessage: string;
    screenshotDataUrl: string;
    screenshotMime: string;
}

interface SignedGrantPayload {
    v: number;
    app?: string;
    device_id: string;
    public_key_hash: string;
    activation_code: string;
    license_key: string;
    license_status: SmartViewAuthStatus;
    license_type?: string;
    is_lifetime?: boolean;
    license_expires_at?: string | null;
    status_reason: string;
    issued_at_ms: number;
    refresh_after_ms: number;
    expires_at_ms: number;
    nonce: string;
}

interface StoredIdentityRecord {
    deviceId: string;
    privateKey: CryptoKey;
    publicKey: CryptoKey;
    publicKeySpki: string;
    publicKeyHash: string;
    activationCode: string;
    serverPublicJwk: JsonWebKey | null;
    cachedGrant: {
        payloadB64: string;
        signatureB64: string;
        payload: SignedGrantPayload;
    } | null;
}

const DEFAULT_SETTINGS: SmartViewPublicSettings = {
    purchase_price: '',
    currency: 'INR',
    contact_name: SMARTVIEW_CONTACT_NAME,
    whatsapp_number: SMARTVIEW_WHATSAPP_NUMBER,
    whatsapp_url: SMARTVIEW_WHATSAPP_URL,
    approval_message: SMARTVIEW_APPROVAL_SLA_MESSAGE,
    payment_instructions: SMARTVIEW_DEFAULT_INSTRUCTIONS,
    allow_payment_proof: false,
    support_contact: SMARTVIEW_DEVELOPER_CREDIT,
    maintenance_mode: false,
    maintenance_message: '',
};

interface ExplicitDenialError extends Error {
    explicitDenial: true;
    httpStatus: number;
}

function makeExplicitDenial(message: string, httpStatus: number): ExplicitDenialError {
    const err = new Error(message) as ExplicitDenialError;
    err.explicitDenial = true;
    err.httpStatus = httpStatus;
    return err;
}

@Injectable({ providedIn: 'root' })
export class SmartViewAuthService implements OnDestroy {
    readonly initializing = signal(true);
    readonly unlocked = signal(false);
    readonly status = signal<SmartViewAuthStatus>('INITIALIZING');
    readonly statusReason = signal('');
    readonly deviceId = signal('');
    readonly activationCode = signal('');
    readonly settings = signal<SmartViewPublicSettings>(DEFAULT_SETTINGS);
    readonly customPrice = signal('');
    readonly effectivePrice = signal('');
    readonly currency = signal('INR');
    readonly isLifetime = signal(false);
    readonly licenseExpiresAt = signal<string | null>(null);
    readonly checking = signal(false);
    readonly submitting = signal(false);
    readonly errorMessage = signal('');
    readonly successMessage = signal('');
    readonly mobileUploadUrl = signal('');
    readonly mobileQrDataUrl = signal('');
    readonly mobileQrLoading = signal(false);
    readonly whatsappQrDataUrl = signal('');
    readonly offlineGraceActive = signal(false);
    readonly updateAvailable = signal(false);
    readonly versionBlocked = signal(false);
    readonly platform = signal(detectSmartViewPlatform());
    readonly isAndroidTv = signal(detectSmartViewPlatform() === 'android-tv');

    private identity: StoredIdentityRecord | null = null;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private reverifyTimer: ReturnType<typeof setInterval> | null = null;
    private started = false;
    private verifyInFlight: Promise<void> | null = null;

    async initialize(): Promise<void> {
        if (this.started) return;
        this.started = true;

        if (!this.hasWebCrypto() || !this.hasIndexedDb()) {
            this.status.set('ERROR');
            this.errorMessage.set(
                'This runtime does not support secure device storage.'
            );
            this.initializing.set(false);
            return;
        }

        try {
            this.identity = await this.loadOrCreateIdentity();
            this.deviceId.set(this.identity.deviceId);
            if (this.identity.activationCode) {
                this.activationCode.set(this.identity.activationCode);
            }

            // Fast path: verify cached server-signed grant for instant startup & offline grace
            const cachedValid = await this.checkCachedGrantValid(this.identity);
            if (cachedValid && this.identity.cachedGrant) {
                this.applyGrantToSignals(this.identity.cachedGrant.payload);
                this.unlocked.set(true);
                this.offlineGraceActive.set(false);
                this.initializing.set(false);
                this.startReverifyTimer();
                // Re-verify in the background immediately so revocations/blocks apply promptly
                void this.verifyOnline(true);
                void this.fetchPublicSettings();
                return;
            }
        } catch (err) {
            this.errorMessage.set(
                err instanceof Error
                    ? err.message
                    : 'Could not initialize device identity.'
            );
        }

        this.initializing.set(false);
        this.startPollTimer();
        void this.ensureWhatsAppQr();
        await Promise.allSettled([
            this.fetchPublicSettings(),
            this.registerAndVerify(),
        ]);
    }

    async ensureWhatsAppQr(): Promise<void> {
        if (this.whatsappQrDataUrl()) return;
        try {
            const qrcode = await import('qrcode');
            const target = this.settings().whatsapp_url || SMARTVIEW_WHATSAPP_URL;
            const qrDataUrl = await qrcode.toDataURL(target, {
                width: 240,
                margin: 2,
                color: { dark: '#0b1020', light: '#ffffff' },
            });
            this.whatsappQrDataUrl.set(qrDataUrl);
        } catch {
            // Non-fatal: direct WhatsApp link & phone number remain visible.
        }
    }

    getWhatsAppContactUrl(): string {
        const base = this.settings().whatsapp_url || SMARTVIEW_WHATSAPP_URL;
        const code = (this.activationCode() || '').trim();
        const msg = code
            ? `Hello SmartView, please approve my activation code: ${code}`
            : 'Hello SmartView, please help me activate my device.';
        return `${base}?text=${encodeURIComponent(msg)}`;
    }

    async refreshStatus(): Promise<void> {
        this.errorMessage.set('');
        this.successMessage.set('');
        this.checking.set(true);
        try {
            await this.fetchPublicSettings();
            await this.registerAndVerify();
        } finally {
            this.checking.set(false);
        }
    }

    async fetchPublicSettings(): Promise<void> {
        try {
            const res = await fetch(
                `${SMARTVIEW_AUTH_API_URL}/api/app/settings`,
                { cache: 'no-store' }
            );
            const data = (await res.json()) as {
                ok?: boolean;
                settings?: Partial<SmartViewPublicSettings>;
            };
            if (res.ok && data.ok && data.settings) {
                const merged: SmartViewPublicSettings = {
                    ...DEFAULT_SETTINGS,
                    ...data.settings,
                };
                this.settings.set(merged);
                this.applyVersionPolicy(merged);
                if (!this.customPrice()) {
                    this.effectivePrice.set(merged.purchase_price || '');
                }
                this.currency.set(merged.currency || 'INR');
            }
        } catch {
            // Keep defaults / last known settings when offline
        }
    }

    async submitActivationRequest(
        form: SmartViewActivationForm
    ): Promise<boolean> {
        if (!this.identity) {
            this.errorMessage.set('Device is still initializing. Please wait.');
            return false;
        }
        this.errorMessage.set('');
        this.successMessage.set('');
        this.submitting.set(true);
        try {
            if (!this.identity.activationCode) {
                await this.registerDevice();
            }
            const timestampMs = Date.now();
            const ref = form.paymentReference.trim();
            const message = `${this.identity.deviceId}:sv1:${ref}:${timestampMs}`;
            const sig = await this.signWithDeviceKey(message);

            const res = await fetch(
                `${SMARTVIEW_AUTH_API_URL}/api/payment/submit`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        device_id: this.identity.deviceId,
                        device_signature: sig,
                        timestamp_ms: timestampMs,
                        customer_name: form.customerName.trim(),
                        customer_contact: form.customerMobile.trim(),
                        customer_email: form.customerEmail.trim(),
                        payment_reference: ref,
                        notes: form.customerMessage.trim(),
                        screenshot_base64: form.screenshotDataUrl || '',
                        screenshot_mime: form.screenshotMime || '',
                    }),
                }
            );
            const data = (await res.json().catch(() => ({}))) as {
                ok?: boolean;
                error?: string;
                message?: string;
                license_status?: SmartViewAuthStatus;
            };
            if (!res.ok || !data.ok) {
                this.errorMessage.set(
                    data.error || 'Could not submit activation request.'
                );
                return false;
            }
            if (data.license_status) {
                this.status.set(data.license_status);
            }
            this.statusReason.set(
                data.message ||
                    'Activation request received. Waiting for owner approval.'
            );
            this.successMessage.set(
                data.message ||
                    'Activation request submitted! SmartView will unlock automatically after owner approval.'
            );
            this.startPollTimer();
            return true;
        } catch {
            this.errorMessage.set(
                'Network error while submitting request. Please check your internet connection.'
            );
            return false;
        } finally {
            this.submitting.set(false);
        }
    }

    async generateMobileUploadQr(): Promise<void> {
        if (!this.identity || this.mobileQrLoading()) return;
        this.mobileQrLoading.set(true);
        this.errorMessage.set('');
        try {
            if (!this.identity.activationCode) {
                await this.registerDevice();
            }
            const timestampMs = Date.now();
            const sig = await this.signWithDeviceKey(
                `${this.identity.deviceId}:sv1:mobile:${timestampMs}`
            );
            const res = await fetch(
                `${SMARTVIEW_AUTH_API_URL}/api/device/mobile-upload-link`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        device_id: this.identity.deviceId,
                        device_signature: sig,
                        timestamp_ms: timestampMs,
                    }),
                }
            );
            const data = (await res.json().catch(() => ({}))) as {
                ok?: boolean;
                upload_url?: string;
                error?: string;
            };
            if (!res.ok || !data.ok || !data.upload_url) {
                this.errorMessage.set(
                    data.error || 'Could not generate mobile upload link.'
                );
                return;
            }
            this.mobileUploadUrl.set(data.upload_url);
            const qrcode = await import('qrcode');
            const qrDataUrl = await qrcode.toDataURL(data.upload_url, {
                width: 240,
                margin: 2,
                color: { dark: '#0b1020', light: '#ffffff' },
            });
            this.mobileQrDataUrl.set(qrDataUrl);
        } catch {
            this.errorMessage.set(
                'Could not generate mobile QR code. Check internet connection.'
            );
        } finally {
            this.mobileQrLoading.set(false);
        }
    }

    async compressScreenshotFile(
        file: File
    ): Promise<{ dataUrl: string; mime: string }> {
        const mime = (file.type || '').toLowerCase();
        if (
            mime !== 'image/jpeg' &&
            mime !== 'image/jpg' &&
            mime !== 'image/png' &&
            mime !== 'image/webp'
        ) {
            throw new Error('Only JPG, PNG, and WEBP images are supported.');
        }
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () =>
                reject(new Error('Could not read the selected image file.'));
            reader.onload = () => {
                const img = new Image();
                img.onerror = () =>
                    reject(new Error('The selected file is not a valid image.'));
                img.onload = () => {
                    const maxDim = 1280;
                    let width = img.width;
                    let height = img.height;
                    if (width > maxDim || height > maxDim) {
                        const scale = Math.min(maxDim / width, maxDim / height);
                        width = Math.max(1, Math.round(width * scale));
                        height = Math.max(1, Math.round(height * scale));
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) {
                        reject(new Error('Could not process image in canvas.'));
                        return;
                    }
                    ctx.drawImage(img, 0, 0, width, height);
                    const targetMime =
                        mime === 'image/png'
                            ? 'image/png'
                            : mime === 'image/webp'
                              ? 'image/webp'
                              : 'image/jpeg';
                    let quality = 0.82;
                    let dataUrl = canvas.toDataURL(targetMime, quality);
                    while (
                        dataUrl.length >
                            SMARTVIEW_MAX_SCREENSHOT_DATA_URL_LEN &&
                        quality > 0.36
                    ) {
                        quality -= 0.12;
                        dataUrl = canvas.toDataURL('image/jpeg', quality);
                    }
                    if (dataUrl.length > SMARTVIEW_MAX_SCREENSHOT_DATA_URL_LEN) {
                        reject(
                            new Error(
                                'Image is still too large after compression. Choose a smaller screenshot.'
                            )
                        );
                        return;
                    }
                    const outMime = dataUrl.startsWith('data:image/png')
                        ? 'image/png'
                        : dataUrl.startsWith('data:image/webp')
                          ? 'image/webp'
                          : 'image/jpeg';
                    resolve({ dataUrl, mime: outMime });
                };
                img.src = String(reader.result || '');
            };
            reader.readAsDataURL(file);
        });
    }

    async copyText(text: string): Promise<boolean> {
        if (!text) return false;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch {
            // Fall through to legacy textarea copy
        }
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return ok;
        } catch {
            return false;
        }
    }

    async fetchManagedIptvConfig(knownRevision: number): Promise<{
        ok: boolean;
        unchanged?: boolean;
        config_revision: number;
        managed_only?: boolean;
        sources?: unknown[];
    } | null> {
        if (!this.identity || !this.unlocked()) return null;
        const chalRes = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/challenge`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ device_id: this.identity.deviceId }),
            }
        );
        const chalData = (await chalRes.json().catch(() => ({}))) as {
            ok?: boolean;
            nonce?: string;
        };
        if (!chalRes.ok || !chalData.ok || !chalData.nonce) return null;

        const sig = await this.signWithDeviceKey(
            `${this.identity.deviceId}:${chalData.nonce}`
        );
        const res = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/iptv-config`,
            {
                method: 'POST',
                cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    device_id: this.identity.deviceId,
                    nonce: chalData.nonce,
                    challenge_signature: sig,
                    known_revision: knownRevision,
                }),
            }
        );
        if (!res.ok) return null;
        return (await res.json().catch(() => null)) as {
            ok: boolean;
            unchanged?: boolean;
            config_revision: number;
            managed_only?: boolean;
            sources?: unknown[];
        } | null;
    }

    async ackManagedIptvConfig(
        appliedRevision: number,
        status: 'SYNCED' | 'ERROR',
        errorMessage = ''
    ): Promise<void> {
        if (!this.identity || !this.unlocked()) return;
        const chalRes = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/challenge`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ device_id: this.identity.deviceId }),
            }
        );
        const chalData = (await chalRes.json().catch(() => ({}))) as {
            ok?: boolean;
            nonce?: string;
        };
        if (!chalRes.ok || !chalData.ok || !chalData.nonce) return;

        const sig = await this.signWithDeviceKey(
            `${this.identity.deviceId}:${chalData.nonce}`
        );
        await fetch(`${SMARTVIEW_AUTH_API_URL}/api/device/iptv-config/ack`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                device_id: this.identity.deviceId,
                nonce: chalData.nonce,
                challenge_signature: sig,
                applied_revision: appliedRevision,
                status,
                error_message: errorMessage,
            }),
        }).catch(() => undefined);
    }

    async fetchSignedContentPermissions(knownRevision: number): Promise<{
        ok: boolean;
        unchanged?: boolean;
        payload_b64?: string;
        signature_b64?: string;
        permission_revision: number;
        managed_only?: boolean;
        display_mode?: string;
        config_revision?: number;
        catalog_refresh_requests?: Array<{
            source_key: string;
            catalog_revision: number;
            refresh_requested_at: string;
        }>;
    } | null> {
        if (!this.identity || !this.unlocked()) return null;
        await this.ensureServerPublicKey();
        const chalRes = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/challenge`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ device_id: this.identity.deviceId }),
            }
        );
        const chalData = (await chalRes.json().catch(() => ({}))) as {
            ok?: boolean;
            nonce?: string;
        };
        if (!chalRes.ok || !chalData.ok || !chalData.nonce) return null;

        const sig = await this.signWithDeviceKey(
            `${this.identity.deviceId}:${chalData.nonce}`
        );
        const res = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/permissions`,
            {
                method: 'POST',
                cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    device_id: this.identity.deviceId,
                    nonce: chalData.nonce,
                    challenge_signature: sig,
                    known_revision: knownRevision,
                }),
            }
        );
        if (!res.ok) return null;
        const data = (await res.json().catch(() => null)) as {
            ok: boolean;
            unchanged?: boolean;
            payload_b64?: string;
            signature_b64?: string;
            permission_revision: number;
            managed_only?: boolean;
            display_mode?: string;
            config_revision?: number;
            catalog_refresh_requests?: Array<{
                source_key: string;
                catalog_revision: number;
                refresh_requested_at: string;
            }>;
        } | null;
        if (!data || !data.ok) return null;
        if (!data.unchanged && data.payload_b64 && data.signature_b64) {
            const ok = await this.verifyRawSignedPayload(
                data.payload_b64,
                data.signature_b64,
                chalData.nonce
            );
            if (!ok) return null;
        }
        return data;
    }

    async verifyRawSignedPayload(
        payloadB64: string,
        signatureB64: string,
        expectedNonce?: string
    ): Promise<Record<string, unknown> | null> {
        if (!this.identity?.serverPublicJwk) return null;
        try {
            const pubKey = await crypto.subtle.importKey(
                'jwk',
                this.identity.serverPublicJwk,
                { name: 'ECDSA', namedCurve: 'P-256' },
                false,
                ['verify']
            );
            const sigBytes = base64UrlToBytes(signatureB64);
            const ok = await crypto.subtle.verify(
                { name: 'ECDSA', hash: 'SHA-256' },
                pubKey,
                sigBytes as BufferSource,
                new TextEncoder().encode(payloadB64)
            );
            if (!ok) return null;
            const parsed = JSON.parse(
                new TextDecoder().decode(base64UrlToBytes(payloadB64))
            ) as Record<string, unknown>;
            if (parsed['app'] !== undefined && parsed['app'] !== 'SmartView') {
                return null;
            }
            if (parsed['device_id'] !== this.identity.deviceId) return null;
            if (parsed['public_key_hash'] !== this.identity.publicKeyHash) {
                return null;
            }
            if (expectedNonce && parsed['nonce'] !== expectedNonce) return null;
            return parsed;
        } catch {
            return null;
        }
    }

    async ackContentPermissions(
        appliedRevision: number,
        status: 'SYNCED' | 'ERROR',
        errorMessage = ''
    ): Promise<void> {
        if (!this.identity || !this.unlocked()) return;
        const chalRes = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/challenge`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ device_id: this.identity.deviceId }),
            }
        );
        const chalData = (await chalRes.json().catch(() => ({}))) as {
            ok?: boolean;
            nonce?: string;
        };
        if (!chalRes.ok || !chalData.ok || !chalData.nonce) return;

        const sig = await this.signWithDeviceKey(
            `${this.identity.deviceId}:${chalData.nonce}`
        );
        await fetch(`${SMARTVIEW_AUTH_API_URL}/api/device/permissions/ack`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                device_id: this.identity.deviceId,
                nonce: chalData.nonce,
                challenge_signature: sig,
                applied_revision: appliedRevision,
                status,
                error_message: errorMessage,
            }),
        }).catch(() => undefined);
    }

    async fetchCatalogPrepJobs(): Promise<
        Array<{
            source_key: string;
            source_type: 'stalker' | 'xtream' | 'm3u';
            config: Record<string, unknown>;
        }>
    > {
        if (!this.identity || !this.identity.activationCode) return [];
        const chalRes = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/challenge`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ device_id: this.identity.deviceId }),
            }
        );
        const chalData = (await chalRes.json().catch(() => ({}))) as {
            ok?: boolean;
            nonce?: string;
        };
        if (!chalRes.ok || !chalData.ok || !chalData.nonce) return [];
        const sig = await this.signWithDeviceKey(
            `${this.identity.deviceId}:${chalData.nonce}`
        );
        const res = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/catalog-prep`,
            {
                method: 'POST',
                cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    device_id: this.identity.deviceId,
                    nonce: chalData.nonce,
                    challenge_signature: sig,
                }),
            }
        );
        if (!res.ok) return [];
        const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            jobs?: Array<{
                source_key: string;
                source_type: 'stalker' | 'xtream' | 'm3u';
                config: Record<string, unknown>;
            }>;
        } | null;
        return data?.ok && Array.isArray(data.jobs) ? data.jobs : [];
    }

    async uploadCatalogChunk(payload: {
        source_key: string;
        content_type: 'live' | 'movie' | 'series' | 'catchup';
        items: Array<{
            content_id: string;
            category_id?: string;
            category_name?: string;
            title: string;
            has_catchup?: boolean;
        }>;
        replace?: boolean;
        final_chunk?: boolean;
    }): Promise<boolean> {
        if (!this.identity || !this.identity.activationCode) return false;
        const chalRes = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/challenge`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ device_id: this.identity.deviceId }),
            }
        );
        const chalData = (await chalRes.json().catch(() => ({}))) as {
            ok?: boolean;
            nonce?: string;
        };
        if (!chalRes.ok || !chalData.ok || !chalData.nonce) return false;

        const sig = await this.signWithDeviceKey(
            `${this.identity.deviceId}:${chalData.nonce}`
        );
        // Strip strictly to metadata-only fields (never URLs, cmd, tokens, passwords).
        const sanitizedItems = payload.items
            .map((it) => ({
                content_id: String(it.content_id || '').trim().slice(0, 120),
                category_id: String(it.category_id || '').trim().slice(0, 120),
                category_name: String(it.category_name || '')
                    .trim()
                    .slice(0, 120),
                title: String(it.title || '').trim().slice(0, 200),
                has_catchup: Boolean(it.has_catchup),
            }))
            .filter((it) => it.content_id && it.title);

        const res = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/device/catalog-upload`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    device_id: this.identity.deviceId,
                    nonce: chalData.nonce,
                    challenge_signature: sig,
                    source_key: payload.source_key,
                    content_type: payload.content_type,
                    items: sanitizedItems,
                    replace: payload.replace === true,
                    final_chunk: payload.final_chunk === true,
                }),
            }
        );
        return res.ok;
    }

    async reportCatalogPrepError(payload: {
        source_key: string;
        stage: string;
        http_status?: number;
        code?: string;
        message: string;
    }): Promise<void> {
        if (!this.identity || !this.identity.activationCode) return;
        try {
            const chalRes = await fetch(
                `${SMARTVIEW_AUTH_API_URL}/api/device/challenge`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ device_id: this.identity.deviceId }),
                }
            );
            const chalData = (await chalRes.json().catch(() => ({}))) as {
                ok?: boolean;
                nonce?: string;
            };
            if (!chalRes.ok || !chalData.ok || !chalData.nonce) return;
            const sig = await this.signWithDeviceKey(
                `${this.identity.deviceId}:${chalData.nonce}`
            );
            await fetch(`${SMARTVIEW_AUTH_API_URL}/api/device/catalog-error`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    device_id: this.identity.deviceId,
                    nonce: chalData.nonce,
                    challenge_signature: sig,
                    source_key: payload.source_key,
                    stage: payload.stage.slice(0, 40),
                    http_status: payload.http_status ?? 0,
                    code: (payload.code ?? 'device_sync_error').slice(0, 40),
                    message: payload.message.slice(0, 240),
                }),
            });
        } catch {
            // Non-fatal: avoid crashing startup/background sync if reporting fails.
        }
    }

    ngOnDestroy(): void {
        this.stopPollTimer();
        this.stopReverifyTimer();
    }

    private async registerAndVerify(): Promise<void> {
        if (!this.identity) return;
        try {
            await this.registerDevice();
        } catch (err) {
            if (this.unlocked()) return;
            this.errorMessage.set(
                err instanceof Error
                    ? err.message
                    : 'Could not reach SmartView authorization server.'
            );
            if (this.status() === 'INITIALIZING') {
                this.status.set('ERROR');
            }
            return;
        }
        await this.verifyOnline(false);
    }

    private async registerDevice(): Promise<void> {
        if (!this.identity) return;
        const res = await fetch(`${SMARTVIEW_AUTH_API_URL}/api/device/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                device_id: this.identity.deviceId,
                public_key_spki: this.identity.publicKeySpki,
                device_name: getDeviceDisplayName(),
                device_model: navigator.userAgent.slice(0, 100),
                platform: this.platform(),
                app_version: SMARTVIEW_APP_VERSION,
            }),
        });
        const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            activation_code?: string;
            license_status?: SmartViewAuthStatus;
            status_reason?: string;
            custom_price?: string;
            effective_price?: string;
            currency?: string;
            error?: string;
        };
        if (!res.ok || !data.ok) {
            if (data.license_status === 'TRANSFER_REQUIRED') {
                this.status.set('TRANSFER_REQUIRED');
                this.statusReason.set(
                    data.error || 'Device key mismatch. Contact owner.'
                );
            }
            throw new Error(
                data.error || 'Device registration failed. Retry shortly.'
            );
        }
        if (data.activation_code) {
            this.identity.activationCode = data.activation_code;
            this.activationCode.set(data.activation_code);
            await this.saveIdentity(this.identity);
        }
        if (data.custom_price !== undefined) {
            this.customPrice.set(data.custom_price || '');
        }
        if (data.effective_price !== undefined) {
            this.effectivePrice.set(data.effective_price || '');
        }
        if (data.currency) {
            this.currency.set(data.currency);
        }
        if (data.license_status) {
            this.status.set(data.license_status);
        }
        if (data.status_reason !== undefined) {
            this.statusReason.set(data.status_reason || '');
        }
    }

    private async verifyOnline(isBackground: boolean): Promise<void> {
        if (!this.identity) return;
        if (this.verifyInFlight) return this.verifyInFlight;
        const run = async () => {
            try {
                await this.ensureServerPublicKey();
                const chalRes = await fetch(
                    `${SMARTVIEW_AUTH_API_URL}/api/device/challenge`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            device_id: this.identity!.deviceId,
                        }),
                    }
                );
                const chalData = (await chalRes.json().catch(() => ({}))) as {
                    ok?: boolean;
                    nonce?: string;
                    error?: string;
                };
                if (!chalRes.ok || !chalData.ok || !chalData.nonce) {
                    if (
                        chalRes.status === 404 ||
                        chalRes.status === 403 ||
                        chalRes.status === 401
                    ) {
                        throw makeExplicitDenial(
                            chalData.error ||
                                'Device is no longer authorized. Please submit your activation code for owner approval.',
                            chalRes.status
                        );
                    }
                    throw new Error(chalData.error || 'Challenge failed.');
                }

                const sig = await this.signWithDeviceKey(
                    `${this.identity!.deviceId}:${chalData.nonce}`
                );
                const verRes = await fetch(
                    `${SMARTVIEW_AUTH_API_URL}/api/device/verify`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            device_id: this.identity!.deviceId,
                            nonce: chalData.nonce,
                            challenge_signature: sig,
                            app_version: SMARTVIEW_APP_VERSION,
                        }),
                    }
                );
                const verData = (await verRes.json().catch(() => ({}))) as {
                    ok?: boolean;
                    payload_b64?: string;
                    signature_b64?: string;
                    license_status?: SmartViewAuthStatus;
                    status_reason?: string;
                    custom_price?: string;
                    effective_price?: string;
                    currency?: string;
                    error?: string;
                };
                if (
                    !verRes.ok ||
                    !verData.ok ||
                    !verData.payload_b64 ||
                    !verData.signature_b64
                ) {
                    if (
                        verRes.status === 404 ||
                        verRes.status === 403 ||
                        verRes.status === 401
                    ) {
                        throw makeExplicitDenial(
                            verData.error ||
                                'Device authorization was revoked or deleted by the owner.',
                            verRes.status
                        );
                    }
                    throw new Error(verData.error || 'Verification failed.');
                }

                const payload = await this.verifyServerGrantSignature(
                    verData.payload_b64,
                    verData.signature_b64,
                    this.identity!,
                    chalData.nonce
                );
                if (!payload) {
                    throw new Error(
                        'Server authorization signature verification failed.'
                    );
                }

                if (verData.custom_price !== undefined) {
                    this.customPrice.set(verData.custom_price || '');
                }
                if (verData.effective_price !== undefined) {
                    this.effectivePrice.set(verData.effective_price || '');
                }
                if (verData.currency) {
                    this.currency.set(verData.currency);
                }

                this.offlineGraceActive.set(false);
                this.errorMessage.set('');
                this.applyGrantToSignals(payload);

                if (payload.license_status === 'ACTIVE') {
                    this.identity!.cachedGrant = {
                        payloadB64: verData.payload_b64,
                        signatureB64: verData.signature_b64,
                        payload,
                    };
                    await this.saveIdentity(this.identity!);
                    this.unlocked.set(true);
                    this.stopPollTimer();
                    this.startReverifyTimer();
                } else {
                    // Server revoked/blocked/expired/rejected — lock immediately and clear cached grant
                    this.identity!.cachedGrant = null;
                    await this.saveIdentity(this.identity!);
                    this.unlocked.set(false);
                    this.stopReverifyTimer();
                    this.startPollTimer();
                }
            } catch (err) {
                const isExplicitDenial = Boolean(
                    err &&
                        typeof err === 'object' &&
                        'explicitDenial' in err &&
                        (err as ExplicitDenialError).explicitDenial === true
                );
                const denialStatus = isExplicitDenial
                    ? (err as ExplicitDenialError).httpStatus
                    : 0;
                const isSignatureFailure =
                    err instanceof Error &&
                    /signature verification failed/i.test(err.message);

                // Explicit backend denial (404 deleted device, 403 revoked/blocked, 401 rejected)
                // MUST NEVER fall back to cached offline grace approval!
                if (isExplicitDenial && this.identity) {
                    this.identity.cachedGrant = null;
                    if (denialStatus === 404) {
                        this.identity.activationCode = '';
                        this.activationCode.set('');
                    }
                    await this.saveIdentity(this.identity).catch(() => undefined);
                    try {
                        localStorage.removeItem('smartview_content_policy_v1');
                        localStorage.removeItem('smartview_managed_iptv_meta_v1');
                    } catch {
                        // Ignore storage errors
                    }
                    this.offlineGraceActive.set(false);
                    this.unlocked.set(false);
                    this.status.set(
                        denialStatus === 404 ? 'PENDING_PAYMENT' : 'REVOKED'
                    );
                    this.statusReason.set(
                        err instanceof Error
                            ? err.message
                            : 'Device access requires fresh owner approval.'
                    );
                    this.stopReverifyTimer();
                    this.startPollTimer();
                    void this.ensureWhatsAppQr();
                    return;
                }

                if (isBackground && this.unlocked() && !isSignatureFailure) {
                    const stillWithinGrace = await this.checkCachedGrantValid(
                        this.identity!
                    );
                    if (stillWithinGrace) {
                        this.offlineGraceActive.set(true);
                        return;
                    }
                    // Cached grant or offline grace window expired: lock now.
                    this.identity!.cachedGrant = null;
                    await this.saveIdentity(this.identity!).catch(() => undefined);
                    this.offlineGraceActive.set(false);
                    this.unlocked.set(false);
                    this.status.set('EXPIRED');
                    this.statusReason.set(
                        'Offline verification grace period expired. Connect to the internet to verify your license.'
                    );
                    this.stopReverifyTimer();
                    this.startPollTimer();
                    return;
                }
                if (isSignatureFailure && this.identity) {
                    this.identity.cachedGrant = null;
                    await this.saveIdentity(this.identity).catch(() => undefined);
                    this.unlocked.set(false);
                    this.status.set('ERROR');
                    this.stopReverifyTimer();
                    this.startPollTimer();
                }
                if (!this.unlocked()) {
                    this.errorMessage.set(
                        err instanceof Error
                            ? err.message
                            : 'Unable to contact authorization server.'
                    );
                }
            }
        };
        this.verifyInFlight = run().finally(() => {
            this.verifyInFlight = null;
        });
        return this.verifyInFlight;
    }

    private applyGrantToSignals(payload: SignedGrantPayload): void {
        this.activationCode.set(payload.activation_code || this.activationCode());
        this.status.set(payload.license_status);
        this.statusReason.set(payload.status_reason || '');
        this.isLifetime.set(Boolean(payload.is_lifetime));
        this.licenseExpiresAt.set(payload.license_expires_at || null);
    }

    private async ensureServerPublicKey(): Promise<void> {
        if (!this.identity || this.identity.serverPublicJwk) return;
        const res = await fetch(
            `${SMARTVIEW_AUTH_API_URL}/api/auth/public-key`,
            { cache: 'no-store' }
        );
        const data = (await res.json()) as {
            ok?: boolean;
            public_jwk?: JsonWebKey;
        };
        if (res.ok && data.ok && data.public_jwk && !('d' in data.public_jwk)) {
            this.identity.serverPublicJwk = data.public_jwk;
            await this.saveIdentity(this.identity);
        }
    }

    private async verifyServerGrantSignature(
        payloadB64: string,
        signatureB64: string,
        identity: StoredIdentityRecord,
        expectedNonce?: string
    ): Promise<SignedGrantPayload | null> {
        if (!identity.serverPublicJwk) return null;
        try {
            const pubKey = await crypto.subtle.importKey(
                'jwk',
                identity.serverPublicJwk,
                { name: 'ECDSA', namedCurve: 'P-256' },
                false,
                ['verify']
            );
            const sigBytes = base64UrlToBytes(signatureB64);
            const ok = await crypto.subtle.verify(
                { name: 'ECDSA', hash: 'SHA-256' },
                pubKey,
                sigBytes as BufferSource,
                new TextEncoder().encode(payloadB64)
            );
            if (!ok) return null;
            const jsonText = new TextDecoder().decode(
                base64UrlToBytes(payloadB64)
            );
            const payload = JSON.parse(jsonText) as SignedGrantPayload;
            if (payload.app !== undefined && payload.app !== 'SmartView') {
                return null;
            }
            if (payload.device_id !== identity.deviceId) return null;
            if (payload.public_key_hash !== identity.publicKeyHash) return null;
            if (expectedNonce && payload.nonce !== expectedNonce) return null;
            return payload;
        } catch {
            return null;
        }
    }

    private applyVersionPolicy(settings: SmartViewPublicSettings): void {
        const minVersion = (settings.min_supported_version || '').trim();
        const latestVersion = (settings.latest_app_version || '').trim();
        const belowMin =
            Boolean(minVersion) &&
            compareSmartViewVersions(SMARTVIEW_APP_VERSION, minVersion) < 0;
        const hasUpdate =
            Boolean(latestVersion) &&
            compareSmartViewVersions(SMARTVIEW_APP_VERSION, latestVersion) < 0;
        // Expose version status for UI notices without locking approved users
        // while production app_settings still carries legacy min_supported_version.
        this.versionBlocked.set(belowMin);
        this.updateAvailable.set(hasUpdate);
    }

    private async checkCachedGrantValid(
        identity: StoredIdentityRecord
    ): Promise<boolean> {
        const cached = identity.cachedGrant;
        if (!cached || !identity.serverPublicJwk) return false;
        const verified = await this.verifyServerGrantSignature(
            cached.payloadB64,
            cached.signatureB64,
            identity
        );
        if (!verified || verified.license_status !== 'ACTIVE') return false;
        const now = Date.now();
        if (!Number.isFinite(verified.expires_at_ms) || verified.expires_at_ms <= now) {
            return false;
        }
        // Enforce client-side offline grace ceiling even if a grant carried a wider expiry.
        if (
            !Number.isFinite(verified.issued_at_ms) ||
            now > verified.issued_at_ms + SMARTVIEW_AUTH_OFFLINE_GRACE_MS
        ) {
            return false;
        }
        if (verified.issued_at_ms > now + 10 * 60 * 1000) {
            return false;
        }
        if (!verified.is_lifetime && verified.license_expires_at) {
            const expMs = Date.parse(verified.license_expires_at);
            if (Number.isFinite(expMs) && expMs <= now) return false;
        }
        return true;
    }

    private async signWithDeviceKey(message: string): Promise<string> {
        if (!this.identity) throw new Error('Device identity missing.');
        const sig = await crypto.subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            this.identity.privateKey,
            new TextEncoder().encode(message)
        );
        return bytesToBase64(new Uint8Array(sig));
    }

    private startPollTimer(): void {
        if (this.pollTimer) return;
        this.pollTimer = setInterval(() => {
            if (!this.unlocked()) {
                void this.registerAndVerify();
            }
        }, SMARTVIEW_AUTH_POLL_MS);
    }

    private stopPollTimer(): void {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    private startReverifyTimer(): void {
        if (this.reverifyTimer) return;
        this.reverifyTimer = setInterval(() => {
            if (this.unlocked()) {
                void this.verifyOnline(true);
            }
        }, SMARTVIEW_AUTH_REVERIFY_MS);
    }

    private stopReverifyTimer(): void {
        if (this.reverifyTimer) {
            clearInterval(this.reverifyTimer);
            this.reverifyTimer = null;
        }
    }

    private async loadOrCreateIdentity(): Promise<StoredIdentityRecord> {
        const existing = await this.readIdentityFromDb();
        if (existing && existing.deviceId && existing.privateKey && existing.publicKeySpki) {
            return existing;
        }
        const keyPair = await crypto.subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            false,
            ['sign', 'verify']
        );
        const spkiBuf = await crypto.subtle.exportKey('spki', keyPair.publicKey);
        const publicKeySpki = bytesToBase64(new Uint8Array(spkiBuf));
        const publicKeyHash = await sha256Hex(publicKeySpki);
        const deviceId = `sv-${generateSafeId()}`;
        const record: StoredIdentityRecord = {
            deviceId,
            privateKey: keyPair.privateKey,
            publicKey: keyPair.publicKey,
            publicKeySpki,
            publicKeyHash,
            activationCode: '',
            serverPublicJwk: null,
            cachedGrant: null,
        };
        await this.saveIdentity(record);
        return record;
    }

    private openAuthDb(): Promise<IDBDatabase> {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(
                SMARTVIEW_AUTH_DB_NAME,
                SMARTVIEW_AUTH_DB_VERSION
            );
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(SMARTVIEW_AUTH_STORE_NAME)) {
                    db.createObjectStore(SMARTVIEW_AUTH_STORE_NAME);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () =>
                reject(req.error || new Error('Could not open auth database.'));
        });
    }

    private async readIdentityFromDb(): Promise<StoredIdentityRecord | null> {
        const db = await this.openAuthDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(SMARTVIEW_AUTH_STORE_NAME, 'readonly');
            const req = tx
                .objectStore(SMARTVIEW_AUTH_STORE_NAME)
                .get(SMARTVIEW_AUTH_RECORD_KEY);
            req.onsuccess = () => {
                db.close();
                resolve((req.result as StoredIdentityRecord) || null);
            };
            req.onerror = () => {
                db.close();
                reject(req.error || new Error('Could not read auth identity.'));
            };
        });
    }

    private async saveIdentity(record: StoredIdentityRecord): Promise<void> {
        const db = await this.openAuthDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(SMARTVIEW_AUTH_STORE_NAME, 'readwrite');
            tx.objectStore(SMARTVIEW_AUTH_STORE_NAME).put(
                record,
                SMARTVIEW_AUTH_RECORD_KEY
            );
            tx.oncomplete = () => {
                db.close();
                resolve();
            };
            tx.onerror = () => {
                db.close();
                reject(reqError(tx.error));
            };
        });
    }

    private hasWebCrypto(): boolean {
        return typeof crypto !== 'undefined' && Boolean(crypto.subtle);
    }

    private hasIndexedDb(): boolean {
        return typeof indexedDB !== 'undefined';
    }
}

export function compareSmartViewVersions(a: string, b: string): number {
    const parse = (v: string) =>
        v
            .trim()
            .replace(/^v/i, '')
            .split(/[.+-]/)
            .slice(0, 3)
            .map((part) => {
                const n = Number.parseInt(part, 10);
                return Number.isFinite(n) && n >= 0 ? n : 0;
            });
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < 3; i++) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (diff !== 0) return diff < 0 ? -1 : 1;
    }
    return 0;
}

function reqError(err: DOMException | null): Error {
    return err || new Error('Could not save auth identity.');
}

function detectSmartViewPlatform(): string {
    if (typeof window === 'undefined') return 'unknown';
    const w = window as unknown as {
        electron?: unknown;
        HostedAccessApi?: unknown;
        tizen?: unknown;
        webapis?: unknown;
    };
    const ua = navigator.userAgent || '';
    if (w.electron) return 'windows';
    if (w.tizen || w.webapis || /Tizen|SMART-TV|SmartTV/i.test(ua)) {
        return 'samsung-tizen';
    }
    if (w.HostedAccessApi || /AndroidTV|AFT|BRAVIA|SmartView\//i.test(ua)) {
        return 'android-tv';
    }
    if (/Android/i.test(ua)) return 'android-tv';
    return 'web';
}

function getDeviceDisplayName(): string {
    const plat = detectSmartViewPlatform();
    if (plat === 'windows') return 'SmartView Windows';
    if (plat === 'samsung-tizen') {
        try {
            const w = window as unknown as {
                webapis?: {
                    productinfo?: { getRealModel?: () => string };
                };
            };
            const model = w.webapis?.productinfo?.getRealModel?.();
            return model
                ? `SmartView Samsung TV (${model})`
                : 'SmartView Samsung TV';
        } catch {
            return 'SmartView Samsung TV';
        }
    }
    if (plat === 'android-tv') return 'SmartView Android TV';
    return 'SmartView Web';
}

function generateSafeId(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

async function sha256Hex(str: string): Promise<string> {
    const buf = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(str)
    );
    return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

function bytesToBase64(bytes: Uint8Array): string {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

function base64UrlToBytes(b64u: string): Uint8Array {
    const norm = b64u.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
    const bin = atob(norm + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}
