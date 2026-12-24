import type { Playlist } from '@iptvnator/shared/interfaces';

export interface OwnerManagedIptvSource {
    source_key: string;
    source_type: 'stalker' | 'xtream' | 'm3u';
    display_name: string;
    revision: number;
    config: {
        displayName?: string;
        portalUrl?: string;
        macAddress?: string;
        isFullStalkerPortal?: boolean;
        stalkerSerialNumber?: string;
        stalkerDeviceId1?: string;
        stalkerDeviceId2?: string;
        stalkerSignature1?: string;
        stalkerSignature2?: string;
        serverUrl?: string;
        url?: string;
        epgUrls?: string[];
        username?: string;
        password?: string;
        userAgent?: string;
        referrer?: string;
        origin?: string;
        autoRefresh?: boolean;
    };
}

export interface ManagedSourceReconcilePlan {
    toCreate: Playlist[];
    toUpdate: Playlist[];
    toDeleteIds: string[];
}

export function managedPlaylistId(sourceKey: string): string {
    return `sv-managed-${sourceKey}`;
}

function stalkerIdentityChanged(
    existing: Playlist,
    next: OwnerManagedIptvSource['config']
): boolean {
    return (
        (existing.portalUrl ?? '') !== (next.portalUrl ?? '') ||
        (existing.macAddress ?? '') !== (next.macAddress ?? '') ||
        (existing.stalkerSerialNumber ?? '') !==
            (next.stalkerSerialNumber ?? '') ||
        (existing.stalkerDeviceId1 ?? '') !== (next.stalkerDeviceId1 ?? '') ||
        (existing.stalkerDeviceId2 ?? '') !== (next.stalkerDeviceId2 ?? '') ||
        (existing.stalkerSignature1 ?? '') !== (next.stalkerSignature1 ?? '') ||
        (existing.stalkerSignature2 ?? '') !== (next.stalkerSignature2 ?? '') ||
        (existing.username ?? '') !== (next.username ?? '') ||
        (existing.password ?? '') !== (next.password ?? '')
    );
}

export function buildPlaylistFromManagedSource(
    src: OwnerManagedIptvSource,
    existing?: Playlist,
    nowIso: string = new Date().toISOString()
): Playlist {
    const cfg = src.config || {};
    const title = (cfg.displayName || src.display_name || 'SmartView Source').trim();
    const id = existing?._id ?? managedPlaylistId(src.source_key);

    const base: Playlist = {
        ...(existing ?? {}),
        _id: id,
        title,
        importDate: existing?.importDate ?? nowIso,
        lastUsage: existing?.lastUsage ?? nowIso,
        count: existing?.count ?? 0,
        autoRefresh:
            src.source_type === 'm3u'
                ? cfg.autoRefresh !== false
                : existing?.autoRefresh ?? false,
        favorites: existing?.favorites ?? [],
        recentlyViewed: existing?.recentlyViewed ?? [],
        hiddenStalkerCategories: existing?.hiddenStalkerCategories,
        hiddenGroupTitles: existing?.hiddenGroupTitles,
        position: existing?.position,
        ownerManaged: true,
        ownerManagedSourceKey: src.source_key,
        ownerManagedRevision: src.revision,
    };

    if (src.source_type === 'stalker') {
        const changed = existing ? stalkerIdentityChanged(existing, cfg) : false;
        return {
            ...base,
            portalUrl: cfg.portalUrl ?? '',
            macAddress: cfg.macAddress ?? '',
            isFullStalkerPortal: cfg.isFullStalkerPortal !== false,
            stalkerSerialNumber: cfg.stalkerSerialNumber || undefined,
            stalkerDeviceId1: cfg.stalkerDeviceId1 || undefined,
            stalkerDeviceId2: cfg.stalkerDeviceId2 || undefined,
            stalkerSignature1: cfg.stalkerSignature1 || undefined,
            stalkerSignature2: cfg.stalkerSignature2 || undefined,
            username: cfg.username || undefined,
            password: cfg.password || undefined,
            userAgent: cfg.userAgent || undefined,
            referrer: cfg.referrer || undefined,
            origin: cfg.origin || undefined,
            ...(changed
                ? {
                      stalkerToken: undefined,
                      stalkerSessionIdentity: undefined,
                  }
                : {}),
            // Clear unrelated source fields when source type is replaced.
            serverUrl: undefined,
            url: undefined,
        };
    }

    if (src.source_type === 'xtream') {
        return {
            ...base,
            serverUrl: cfg.serverUrl ?? '',
            username: cfg.username ?? '',
            password: cfg.password ?? '',
            userAgent: cfg.userAgent || undefined,
            // Clear unrelated source fields when source type is replaced.
            portalUrl: undefined,
            macAddress: undefined,
            url: undefined,
        };
    }

    // M3U source
    return {
        ...base,
        url: cfg.url ?? '',
        epgUrls: Array.isArray(cfg.epgUrls) ? cfg.epgUrls : existing?.epgUrls,
        userAgent: cfg.userAgent || undefined,
        referrer: cfg.referrer || undefined,
        origin: cfg.origin || undefined,
        portalUrl: undefined,
        macAddress: undefined,
        serverUrl: undefined,
        username: undefined,
        password: undefined,
    };
}

export function reconcileManagedPlaylists(
    existingPlaylists: Playlist[],
    remoteSources: OwnerManagedIptvSource[],
    nowIso: string = new Date().toISOString()
): ManagedSourceReconcilePlan {
    const existingManagedByKey = new Map<string, Playlist>();
    for (const p of existingPlaylists) {
        if (p.ownerManaged && p.ownerManagedSourceKey) {
            existingManagedByKey.set(p.ownerManagedSourceKey, p);
        }
    }

    const activeRemoteKeys = new Set<string>();
    const toCreate: Playlist[] = [];
    const toUpdate: Playlist[] = [];

    for (const src of remoteSources) {
        if (!src?.source_key) continue;
        activeRemoteKeys.add(src.source_key);
        const existing = existingManagedByKey.get(src.source_key);
        if (!existing) {
            toCreate.push(buildPlaylistFromManagedSource(src, undefined, nowIso));
        } else if ((existing.ownerManagedRevision ?? 0) !== src.revision) {
            toUpdate.push(buildPlaylistFromManagedSource(src, existing, nowIso));
        }
    }

    // Only remove owner-managed sources that were disabled/deleted by the owner.
    // Unrelated manually configured playlists are NEVER removed.
    const toDeleteIds: string[] = [];
    for (const [key, playlist] of existingManagedByKey.entries()) {
        if (!activeRemoteKeys.has(key)) {
            toDeleteIds.push(playlist._id);
        }
    }

    return { toCreate, toUpdate, toDeleteIds };
}
