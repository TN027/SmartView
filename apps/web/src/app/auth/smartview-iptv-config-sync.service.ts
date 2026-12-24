import { inject, Injectable, signal } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { PlaylistsService } from '@iptvnator/services';
import { PlaylistActions } from '@iptvnator/m3u-state';
import { SmartViewAuthService } from './smartview-auth.service';
import {
    reconcileManagedPlaylists,
    type OwnerManagedIptvSource,
} from './smartview-iptv-config-mapper';

const MANAGED_META_STORAGE_KEY = 'smartview_managed_iptv_meta_v1';

interface StoredManagedMeta {
    configRevision: number;
    managedOnly: boolean;
    lastSyncedAt: string;
}

function readStoredMeta(): StoredManagedMeta {
    try {
        const raw = localStorage.getItem(MANAGED_META_STORAGE_KEY);
        if (!raw) {
            return { configRevision: -1, managedOnly: false, lastSyncedAt: '' };
        }
        const parsed = JSON.parse(raw) as Partial<StoredManagedMeta>;
        return {
            configRevision:
                typeof parsed.configRevision === 'number'
                    ? parsed.configRevision
                    : -1,
            managedOnly: parsed.managedOnly === true,
            lastSyncedAt:
                typeof parsed.lastSyncedAt === 'string'
                    ? parsed.lastSyncedAt
                    : '',
        };
    } catch {
        return { configRevision: -1, managedOnly: false, lastSyncedAt: '' };
    }
}

function writeStoredMeta(meta: StoredManagedMeta): void {
    try {
        localStorage.setItem(MANAGED_META_STORAGE_KEY, JSON.stringify(meta));
    } catch {
        // Ignore storage quota errors
    }
}

@Injectable({ providedIn: 'root' })
export class SmartViewIptvConfigSyncService {
    private readonly auth = inject(SmartViewAuthService);
    private readonly playlistsService = inject(PlaylistsService);
    private readonly store = inject(Store);

    private syncInFlight: Promise<void> | null = null;
    readonly managedOnlyPolicy = signal(readStoredMeta().managedOnly);
    readonly lastSyncedRevision = signal(readStoredMeta().configRevision);
    readonly lastSyncedAt = signal(readStoredMeta().lastSyncedAt);

    async syncIfAuthorized(force = false): Promise<void> {
        if (!this.auth.unlocked()) return;
        if (this.syncInFlight) return this.syncInFlight;

        const run = async () => {
            const meta = readStoredMeta();
            const knownRevision = force ? -1 : meta.configRevision;
            try {
                const resp = await this.auth.fetchManagedIptvConfig(
                    knownRevision
                );
                if (!resp || !resp.ok) return;

                const nextManagedOnly = resp.managed_only === true;
                this.managedOnlyPolicy.set(nextManagedOnly);

                if (resp.unchanged) {
                    writeStoredMeta({
                        ...meta,
                        configRevision: resp.config_revision,
                        managedOnly: nextManagedOnly,
                    });
                    return;
                }

                const remoteSources = (resp.sources ??
                    []) as OwnerManagedIptvSource[];
                const existing = await firstValueFrom(
                    this.playlistsService.getAllPlaylists()
                );
                const plan = reconcileManagedPlaylists(existing, remoteSources);

                // Apply updates atomically to existing SmartView playlist storage
                // without touching manually configured playlists or interrupting active playback.
                for (const created of plan.toCreate) {
                    await firstValueFrom(
                        this.playlistsService.addPlaylist(created)
                    );
                }
                for (const updated of plan.toUpdate) {
                    await firstValueFrom(
                        this.playlistsService.updatePlaylist(
                            updated._id,
                            updated
                        )
                    );
                }
                for (const removeId of plan.toDeleteIds) {
                    await firstValueFrom(
                        this.playlistsService.deletePlaylist(removeId)
                    );
                }

                const hasChanges =
                    plan.toCreate.length > 0 ||
                    plan.toUpdate.length > 0 ||
                    plan.toDeleteIds.length > 0;
                if (hasChanges) {
                    this.store.dispatch(PlaylistActions.loadPlaylists());
                }

                const nowIso = new Date().toISOString();
                writeStoredMeta({
                    configRevision: resp.config_revision,
                    managedOnly: nextManagedOnly,
                    lastSyncedAt: nowIso,
                });
                this.lastSyncedRevision.set(resp.config_revision);
                this.lastSyncedAt.set(nowIso);

                await this.auth.ackManagedIptvConfig(
                    resp.config_revision,
                    'SYNCED'
                );
            } catch {
                // Non-fatal: keep existing local sources and retry on next launch/reverify.
            }
        };

        this.syncInFlight = run().finally(() => {
            this.syncInFlight = null;
        });
        return this.syncInFlight;
    }
}
