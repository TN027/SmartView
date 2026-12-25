import { computed, inject, Injectable, signal } from '@angular/core';
import {
    compilePermissionIndex,
    evaluateContentPermission,
    evaluateSourceAllowed,
    type CompiledPermissionIndex,
    type ContentPermissionType,
    type DeviceContentPermissionPolicy,
    type PermissionDecision,
} from '@iptvnator/shared/interfaces';
import { SmartViewAuthService } from './smartview-auth.service';
import { SmartViewIptvConfigSyncService } from './smartview-iptv-config-sync.service';

const POLICY_STORAGE_KEY = 'smartview_content_policy_v1';
const CATALOG_CHUNK_SIZE = 400;

interface StoredSignedPolicy {
    payloadB64: string;
    signatureB64: string;
    fetchedAtMs: number;
}

export interface ActivePlaybackPolicyContext {
    source?: { ownerManaged?: boolean; ownerManagedSourceKey?: string };
    contentType: ContentPermissionType;
    contentId: string;
    categoryId?: string;
    onRevoked?: () => void;
}

function readStoredPolicy(): StoredSignedPolicy | null {
    try {
        const raw = localStorage.getItem(POLICY_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<StoredSignedPolicy>;
        if (
            typeof parsed.payloadB64 === 'string' &&
            typeof parsed.signatureB64 === 'string' &&
            typeof parsed.fetchedAtMs === 'number'
        ) {
            return parsed as StoredSignedPolicy;
        }
        return null;
    } catch {
        return null;
    }
}

function writeStoredPolicy(record: StoredSignedPolicy): void {
    try {
        localStorage.setItem(POLICY_STORAGE_KEY, JSON.stringify(record));
    } catch {
        // Ignore storage quota errors
    }
}

@Injectable({ providedIn: 'root' })
export class SmartViewContentPermissionsService {
    private readonly auth = inject(SmartViewAuthService);
    private readonly configSync = inject(SmartViewIptvConfigSyncService);

    private readonly compiledIndex = signal<CompiledPermissionIndex | null>(
        null
    );
    private syncInFlight: Promise<void> | null = null;
    private activePlayback: ActivePlaybackPolicyContext | null = null;

    readonly policyRevision = computed(
        () => this.compiledIndex()?.permissionRevision ?? 0
    );
    readonly managedOnly = computed(
        () => this.compiledIndex()?.managedOnly === true
    );
    readonly hasRestrictions = computed(
        () => this.compiledIndex()?.hasRestrictions === true
    );
    readonly ownerDisplayMode = computed(
        () => this.compiledIndex()?.displayMode ?? ''
    );
    readonly pendingCatalogRefreshKeys = signal<string[]>([]);

    async hydrateCachedPolicy(): Promise<void> {
        const stored = readStoredPolicy();
        if (!stored) return;
        const payload = await this.auth.verifyRawSignedPayload(
            stored.payloadB64,
            stored.signatureB64
        );
        if (!payload) return;
        const index = compilePermissionIndex(
            payload as unknown as DeviceContentPermissionPolicy,
            stored.fetchedAtMs
        );
        if (index) {
            this.compiledIndex.set(index);
            this.publishGlobalEvaluator(index);
        }
    }

    async syncPermissions(force = false): Promise<void> {
        if (!this.auth.unlocked()) return;
        if (this.syncInFlight) return this.syncInFlight;

        const run = async () => {
            const knownRev = force
                ? -1
                : (this.compiledIndex()?.permissionRevision ?? -1);
            try {
                const resp = await this.auth.fetchSignedContentPermissions(
                    knownRev
                );
                if (!resp || !resp.ok) return;

                if (
                    Array.isArray(resp.catalog_refresh_requests) &&
                    resp.catalog_refresh_requests.length > 0
                ) {
                    this.pendingCatalogRefreshKeys.set(
                        resp.catalog_refresh_requests.map((r) => r.source_key)
                    );
                } else {
                    this.pendingCatalogRefreshKeys.set([]);
                }

                // Trigger IPTV config sync if owner bumped config revision.
                if (
                    typeof resp.config_revision === 'number' &&
                    resp.config_revision >
                        this.configSync.lastSyncedRevision()
                ) {
                    void this.configSync.syncIfAuthorized(false);
                }

                if (resp.unchanged) {
                    // Refresh fetchedAtMs timestamp for bounded offline policy validity.
                    const stored = readStoredPolicy();
                    if (stored) {
                        const nowMs = Date.now();
                        writeStoredPolicy({ ...stored, fetchedAtMs: nowMs });
                        const current = this.compiledIndex();
                        if (current) {
                            const refreshed = { ...current, fetchedAtMs: nowMs };
                            this.compiledIndex.set(refreshed);
                            this.publishGlobalEvaluator(refreshed);
                        }
                    }
                    return;
                }

                if (!resp.payload_b64 || !resp.signature_b64) return;
                const payload = await this.auth.verifyRawSignedPayload(
                    resp.payload_b64,
                    resp.signature_b64
                );
                if (!payload) return;

                const nowMs = Date.now();
                const index = compilePermissionIndex(
                    payload as unknown as DeviceContentPermissionPolicy,
                    nowMs
                );
                if (!index) return;

                // Reject stale policy revisions (defense against replay/downgrade).
                const prevRev = this.compiledIndex()?.permissionRevision ?? -1;
                if (index.permissionRevision < prevRev) return;

                writeStoredPolicy({
                    payloadB64: resp.payload_b64,
                    signatureB64: resp.signature_b64,
                    fetchedAtMs: nowMs,
                });
                this.compiledIndex.set(index);
                this.publishGlobalEvaluator(index);
                this.recheckActivePlayback();

                await this.auth.ackContentPermissions(
                    index.permissionRevision,
                    'SYNCED'
                );
            } catch {
                // Restricted devices keep their existing signed policy and enforce
                // its bounded offline expiration rather than falling back to unrestricted.
            }
        };

        this.syncInFlight = run().finally(() => {
            this.syncInFlight = null;
        });
        return this.syncInFlight;
    }

    isSourceAllowed(
        source:
            | { ownerManaged?: boolean; ownerManagedSourceKey?: string }
            | null
            | undefined
    ): PermissionDecision {
        return evaluateSourceAllowed(this.compiledIndex(), source);
    }

    canAccess(
        source:
            | { ownerManaged?: boolean; ownerManagedSourceKey?: string }
            | null
            | undefined,
        contentType: ContentPermissionType,
        contentId: string,
        categoryId = ''
    ): PermissionDecision {
        return evaluateContentPermission(
            this.compiledIndex(),
            source,
            contentType,
            contentId,
            categoryId
        );
    }

    registerActivePlayback(ctx: ActivePlaybackPolicyContext | null): void {
        this.activePlayback = ctx;
        if (ctx) {
            this.recheckActivePlayback();
        }
    }

    async uploadCatalogSnapshot(
        sourceKey: string,
        contentType: ContentPermissionType,
        items: Array<{
            content_id: string;
            category_id?: string;
            category_name?: string;
            title: string;
            has_catchup?: boolean;
        }>
    ): Promise<boolean> {
        if (!sourceKey || !Array.isArray(items)) return false;
        const totalChunks = Math.max(
            1,
            Math.ceil(items.length / CATALOG_CHUNK_SIZE)
        );
        for (let i = 0; i < totalChunks; i += 1) {
            const slice = items.slice(
                i * CATALOG_CHUNK_SIZE,
                (i + 1) * CATALOG_CHUNK_SIZE
            );
            const ok = await this.auth.uploadCatalogChunk({
                source_key: sourceKey,
                content_type: contentType,
                items: slice,
                replace: i === 0,
                final_chunk: i === totalChunks - 1,
            });
            if (!ok) return false;
        }
        return true;
    }

    private recheckActivePlayback(): void {
        const ctx = this.activePlayback;
        if (!ctx) return;
        const decision = this.canAccess(
            ctx.source,
            ctx.contentType,
            ctx.contentId,
            ctx.categoryId ?? ''
        );
        if (!decision.allowed) {
            this.activePlayback = null;
            ctx.onRevoked?.();
            window.dispatchEvent(
                new CustomEvent('smartview:content-policy-revoked', {
                    detail: { reason: decision.reason },
                })
            );
        }
    }

    /**
     * Exposes the compiled O(1) evaluator on window so shared playback bridges
     * (including Android native bridge checks and Samsung Tizen) can evaluate
     * permissions without circular DI dependencies.
     */
    private publishGlobalEvaluator(index: CompiledPermissionIndex): void {
        const w = window as unknown as {
            __smartViewContentPermissions?: {
                revision: number;
                managedOnly: boolean;
                hasRestrictions: boolean;
                canAccess: (
                    source:
                        | {
                              ownerManaged?: boolean;
                              ownerManagedSourceKey?: string;
                          }
                        | null
                        | undefined,
                    contentType: ContentPermissionType,
                    contentId: string,
                    categoryId?: string
                ) => PermissionDecision;
            };
        };
        w.__smartViewContentPermissions = {
            revision: index.permissionRevision,
            managedOnly: index.managedOnly,
            hasRestrictions: index.hasRestrictions,
            canAccess: (source, contentType, contentId, categoryId = '') =>
                evaluateContentPermission(
                    index,
                    source,
                    contentType,
                    contentId,
                    categoryId
                ),
        };
    }
}
