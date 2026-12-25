import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { PlaylistsService } from '@iptvnator/services';
import type { ContentPermissionType, Playlist } from '@iptvnator/shared/interfaces';
import { SmartViewAuthService } from './smartview-auth.service';
import { SmartViewContentPermissionsService } from './smartview-content-permissions.service';

interface CatalogUploadItem {
    content_id: string;
    category_id?: string;
    category_name?: string;
    title: string;
    has_catchup?: boolean;
}

const MAX_UPLOAD_ITEMS_PER_TYPE = 15_000;

@Injectable({ providedIn: 'root' })
export class SmartViewCatalogSyncService {
    private readonly auth = inject(SmartViewAuthService);
    private readonly playlistsService = inject(PlaylistsService);
    private readonly contentPermissions = inject(
        SmartViewContentPermissionsService
    );

    private readonly inFlightKeys = new Set<string>();

    /**
     * Narrowly-scoped pre-approval catalog preparation for PENDING devices.
     * Runs silently in the background ONLY when the owner requested a refresh.
     * NEVER unlocks playback, opens IPTV screens, or saves credentials locally.
     */
    async runPendingCatalogPrep(): Promise<void> {
        let jobs: Array<{
            source_key: string;
            source_type: 'stalker' | 'xtream' | 'm3u';
            config: Record<string, unknown>;
        }> = [];
        try {
            jobs = await this.auth.fetchCatalogPrepJobs();
        } catch {
            return;
        }
        for (const job of jobs) {
            if (!job?.source_key || this.inFlightKeys.has(job.source_key)) continue;
            this.inFlightKeys.add(job.source_key);
            try {
                const cfg = job.config || {};
                const tempPlaylist = {
                    _id: `prep-${job.source_key}`,
                    title: String(cfg['displayName'] || 'Prep'),
                    serverUrl: cfg['serverUrl'] ? String(cfg['serverUrl']) : undefined,
                    username: cfg['username'] ? String(cfg['username']) : undefined,
                    password: cfg['password'] ? String(cfg['password']) : undefined,
                    portalUrl: cfg['portalUrl'] ? String(cfg['portalUrl']) : undefined,
                    macAddress: cfg['macAddress'] ? String(cfg['macAddress']) : undefined,
                    url: cfg['url'] ? String(cfg['url']) : undefined,
                    userAgent: cfg['userAgent'] ? String(cfg['userAgent']) : undefined,
                    stalkerSerialNumber: cfg['stalkerSerialNumber']
                        ? String(cfg['stalkerSerialNumber'])
                        : undefined,
                    stalkerDeviceId1: cfg['stalkerDeviceId1']
                        ? String(cfg['stalkerDeviceId1'])
                        : undefined,
                    stalkerDeviceId2: cfg['stalkerDeviceId2']
                        ? String(cfg['stalkerDeviceId2'])
                        : undefined,
                    stalkerSignature1: cfg['stalkerSignature1']
                        ? String(cfg['stalkerSignature1'])
                        : undefined,
                } as unknown as Playlist;
                await this.syncSourceCatalog(job.source_key, tempPlaylist);
            } catch {
                // Retry on next poll without exposing credentials or unlocking UI.
            } finally {
                this.inFlightKeys.delete(job.source_key);
            }
        }
    }

    async fulfillPendingRequests(): Promise<void> {
        if (!this.auth.unlocked()) return;
        const keys = this.contentPermissions.pendingCatalogRefreshKeys();
        if (!keys.length) return;

        let playlists: Playlist[] = [];
        try {
            playlists = await firstValueFrom(
                this.playlistsService.getAllPlaylists()
            );
        } catch {
            return;
        }

        for (const sourceKey of keys) {
            if (!sourceKey || this.inFlightKeys.has(sourceKey)) continue;
            const playlist = playlists.find(
                (p) => p.ownerManaged && p.ownerManagedSourceKey === sourceKey
            );
            if (!playlist) continue;

            this.inFlightKeys.add(sourceKey);
            try {
                await this.syncSourceCatalog(sourceKey, playlist);
            } catch {
                // Non-fatal: retry automatically on next permission poll without interrupting playback.
            } finally {
                this.inFlightKeys.delete(sourceKey);
            }
        }
    }

    private async syncSourceCatalog(
        sourceKey: string,
        playlist: Playlist
    ): Promise<void> {
        const byType: Record<ContentPermissionType, CatalogUploadItem[]> = {
            live: [],
            movie: [],
            series: [],
            catchup: [],
        };

        if (playlist.serverUrl && playlist.username && playlist.password) {
            await this.collectXtreamMetadata(playlist, byType);
        } else if (playlist.portalUrl && playlist.macAddress) {
            await this.collectStalkerMetadata(playlist, byType);
        } else if (playlist.url || playlist.playlist?.items?.length) {
            await this.collectM3uMetadata(playlist, byType);
        }

        let uploadedAny = false;
        const order: ContentPermissionType[] = [
            'live',
            'movie',
            'series',
            'catchup',
        ];
        for (const contentType of order) {
            const list = byType[contentType];
            if (list.length === 0) continue;
            const ok = await this.contentPermissions.uploadCatalogSnapshot(
                sourceKey,
                contentType,
                list.slice(0, MAX_UPLOAD_ITEMS_PER_TYPE)
            );
            if (ok) uploadedAny = true;
        }

        if (uploadedAny) {
            const remaining = this.contentPermissions
                .pendingCatalogRefreshKeys()
                .filter((k) => k !== sourceKey);
            this.contentPermissions.pendingCatalogRefreshKeys.set(remaining);
        }
    }

    private async collectXtreamMetadata(
        playlist: Playlist,
        out: Record<ContentPermissionType, CatalogUploadItem[]>
    ): Promise<void> {
        const base = String(playlist.serverUrl || '').replace(/\/+$/, '');
        const qs = `username=${encodeURIComponent(playlist.username || '')}&password=${encodeURIComponent(playlist.password || '')}`;
        const getJson = async (action: string): Promise<unknown> => {
            const res = await fetch(`${base}/player_api.php?${qs}&action=${action}`);
            if (!res.ok) return [];
            return res.json().catch(() => []);
        };

        const [liveCats, liveStreams, vodCats, vodStreams, seriesCats, seriesList] =
            await Promise.all([
                getJson('get_live_categories').catch(() => []),
                getJson('get_live_streams').catch(() => []),
                getJson('get_vod_categories').catch(() => []),
                getJson('get_vod_streams').catch(() => []),
                getJson('get_series_categories').catch(() => []),
                getJson('get_series').catch(() => []),
            ]);

        const toMap = (raw: unknown): Map<string, string> => {
            const map = new Map<string, string>();
            if (Array.isArray(raw)) {
                for (const c of raw as Array<Record<string, unknown>>) {
                    if (c && c['category_id'] !== undefined) {
                        map.set(
                            String(c['category_id']),
                            String(c['category_name'] ?? c['category_id']).slice(0, 120)
                        );
                    }
                }
            }
            return map;
        };
        const liveMap = toMap(liveCats);
        const vodMap = toMap(vodCats);
        const serMap = toMap(seriesCats);

        if (Array.isArray(liveStreams)) {
            for (const s of liveStreams as Array<Record<string, unknown>>) {
                if (!s || s['stream_id'] === undefined) continue;
                const catId = String(s['category_id'] ?? '');
                const hasCatchup = Number(s['tv_archive'] ?? 0) === 1;
                const item: CatalogUploadItem = {
                    content_id: String(s['stream_id']).slice(0, 120),
                    category_id: catId.slice(0, 120),
                    category_name: (liveMap.get(catId) || catId || 'Live TV').slice(0, 120),
                    title: String(s['name'] ?? s['stream_id']).slice(0, 200),
                    has_catchup: hasCatchup,
                };
                out.live.push(item);
                if (hasCatchup) out.catchup.push({ ...item });
            }
        }
        if (Array.isArray(vodStreams)) {
            for (const s of vodStreams as Array<Record<string, unknown>>) {
                if (!s || s['stream_id'] === undefined) continue;
                const catId = String(s['category_id'] ?? '');
                out.movie.push({
                    content_id: String(s['stream_id']).slice(0, 120),
                    category_id: catId.slice(0, 120),
                    category_name: (vodMap.get(catId) || catId || 'Movies').slice(0, 120),
                    title: String(s['name'] ?? s['stream_id']).slice(0, 200),
                    has_catchup: false,
                });
            }
        }
        if (Array.isArray(seriesList)) {
            for (const s of seriesList as Array<Record<string, unknown>>) {
                if (!s || s['series_id'] === undefined) continue;
                const catId = String(s['category_id'] ?? '');
                out.series.push({
                    content_id: String(s['series_id']).slice(0, 120),
                    category_id: catId.slice(0, 120),
                    category_name: (serMap.get(catId) || catId || 'Series').slice(0, 120),
                    title: String(s['name'] ?? s['series_id']).slice(0, 200),
                    has_catchup: false,
                });
            }
        }
    }

    private async collectStalkerMetadata(
        playlist: Playlist,
        out: Record<ContentPermissionType, CatalogUploadItem[]>
    ): Promise<void> {
        const cleanBase = String(playlist.portalUrl || '')
            .trim()
            .replace(/\/+$/, '');
        const candidates = /\.php(\?|$)/i.test(cleanBase)
            ? [cleanBase]
            : [
                  `${cleanBase}/portal.php`,
                  `${cleanBase}/server/load.php`,
                  `${cleanBase}/stalker_portal/server/load.php`,
              ];

        const baseHeaders: Record<string, string> = {
            Accept: 'application/json, text/plain, */*',
        };
        if (playlist.userAgent) baseHeaders['X-User-Agent'] = playlist.userAgent;

        let endpoint = '';
        let token = playlist.stalkerToken || '';

        if (token) {
            endpoint = candidates[0];
        } else {
            for (const cand of candidates) {
                try {
                    const hsRes = await fetch(
                        `${cand}?type=stb&action=handshake&token=&JsHttpRequest=1-xml`,
                        { headers: baseHeaders }
                    );
                    if (!hsRes.ok) continue;
                    const hsJson = (await hsRes.json().catch(() => null)) as {
                        js?: { token?: string };
                    } | null;
                    if (hsJson?.js?.token) {
                        endpoint = cand;
                        token = String(hsJson.js.token);
                        break;
                    }
                } catch {
                    // Try next candidate endpoint
                }
            }
        }
        if (!endpoint || !token) return;

        const authHeaders: Record<string, string> = {
            ...baseHeaders,
            Authorization: `Bearer ${token}`,
        };
        const [genresRes, chRes] = await Promise.all([
            fetch(
                `${endpoint}?type=itv&action=get_genres&JsHttpRequest=1-xml`,
                { headers: authHeaders }
            )
                .then((r) => (r.ok ? r.json() : {}))
                .catch(() => ({})),
            fetch(
                `${endpoint}?type=itv&action=get_all_channels&JsHttpRequest=1-xml`,
                { headers: authHeaders }
            )
                .then((r) => (r.ok ? r.json() : {}))
                .catch(() => ({})),
        ]);

        const genreMap = new Map<string, string>();
        const genres = (genresRes as { js?: unknown[] })?.js;
        if (Array.isArray(genres)) {
            for (const g of genres as Array<Record<string, unknown>>) {
                if (g && g['id'] !== undefined) {
                    genreMap.set(
                        String(g['id']),
                        String(g['title'] ?? g['name'] ?? g['id']).slice(0, 120)
                    );
                }
            }
        }

        const chJs = (chRes as { js?: { data?: unknown[] } | unknown[] })?.js;
        const channels = Array.isArray(chJs)
            ? chJs
            : Array.isArray((chJs as { data?: unknown[] })?.data)
              ? (chJs as { data: unknown[] }).data
              : [];

        // Strip strictly to metadata — NEVER upload cmd, stream URLs, MAC, tokens, or passwords.
        for (const ch of channels as Array<Record<string, unknown>>) {
            if (!ch || ch['id'] === undefined) continue;
            const catId = String(ch['tv_genre_id'] ?? ch['genre_id'] ?? '');
            const title = String(ch['name'] ?? ch['title'] ?? ch['id'])
                .trim()
                .slice(0, 200);
            if (!title) continue;
            const hasCatchup =
                Number(ch['enable_tv_archive'] ?? ch['tv_archive'] ?? 0) === 1;
            const item: CatalogUploadItem = {
                content_id: String(ch['id']).slice(0, 120),
                category_id: catId.slice(0, 120),
                category_name: (
                    genreMap.get(catId) ||
                    String(ch['genre_title'] ?? catId) ||
                    'Live TV'
                ).slice(0, 120),
                title,
                has_catchup: hasCatchup,
            };
            out.live.push(item);
            if (hasCatchup) out.catchup.push({ ...item });
        }

        // Also fetch Stalker Movies (VOD) & Series with bounded pagination (metadata only).
        for (const [stalkerType, mappedType, defaultCat] of [
            ['vod', 'movie', 'Movies'],
            ['series', 'series', 'Series'],
        ] as const) {
            try {
                const catResp = (await fetch(
                    `${endpoint}?type=${stalkerType}&action=get_categories&JsHttpRequest=1-xml`,
                    { headers: authHeaders }
                )
                    .then((r) => (r.ok ? r.json() : {}))
                    .catch(() => ({}))) as { js?: unknown[] };
                const catMap = new Map<string, string>();
                if (Array.isArray(catResp?.js)) {
                    for (const c of catResp.js as Array<Record<string, unknown>>) {
                        if (c && c['id'] !== undefined) {
                            catMap.set(
                                String(c['id']),
                                String(c['title'] ?? c['name'] ?? c['id']).slice(0, 120)
                            );
                        }
                    }
                }
                for (let p = 1; p <= 25; p++) {
                    const listResp = (await fetch(
                        `${endpoint}?type=${stalkerType}&action=get_ordered_list&category=*&p=${p}&JsHttpRequest=1-xml`,
                        { headers: authHeaders }
                    )
                        .then((r) => (r.ok ? r.json() : null))
                        .catch(() => null)) as {
                        js?: { data?: unknown[]; total_items?: number; max_page_items?: number };
                    } | null;
                    const pageItems = Array.isArray(listResp?.js?.data)
                        ? listResp.js.data
                        : [];
                    if (!pageItems.length) break;
                    for (const entry of pageItems as Array<Record<string, unknown>>) {
                        if (!entry || entry['id'] === undefined) continue;
                        const cid = String(entry['category_id'] ?? '');
                        const title = String(
                            entry['name'] ?? entry['o_name'] ?? entry['title'] ?? entry['id']
                        )
                            .trim()
                            .slice(0, 200);
                        if (!title) continue;
                        out[mappedType].push({
                            content_id: String(entry['id']).slice(0, 120),
                            category_id: cid.slice(0, 120),
                            category_name: (
                                catMap.get(cid) ||
                                String(entry['category_title'] ?? cid) ||
                                defaultCat
                            ).slice(0, 120),
                            title,
                            has_catchup: false,
                        });
                    }
                    const total = Number(listResp?.js?.total_items ?? 0);
                    const perPage = Number(
                        listResp?.js?.max_page_items ?? (pageItems.length || 14)
                    );
                    if (total > 0 && p * perPage >= total) break;
                }
            } catch {
                // Keep live items if portal restricts VOD/series endpoints.
            }
        }
    }

    private async collectM3uMetadata(
        playlist: Playlist,
        out: Record<ContentPermissionType, CatalogUploadItem[]>
    ): Promise<void> {
        const localItems = playlist.playlist?.items;
        if (Array.isArray(localItems) && localItems.length > 0) {
            const seen = new Set<string>();
            localItems.forEach((raw, idx) => {
                const it = raw as unknown as Record<string, unknown>;
                const tvg = (it['tvg'] as Record<string, unknown> | undefined) ?? {};
                const group = (it['group'] as Record<string, unknown> | undefined) ?? {};
                const title = String(it['name'] ?? tvg['name'] ?? '').trim().slice(0, 200);
                if (!title) return;
                const groupName = String(group['title'] ?? 'Uncategorized').trim().slice(0, 120);
                const rawId = String(tvg['id'] ?? `${groupName}:${title}`)
                    .replace(/[^a-zA-Z0-9_.:-]/g, '_')
                    .slice(0, 120);
                const contentId = seen.has(rawId)
                    ? `${rawId}_${idx}`.slice(0, 120)
                    : rawId || `m3u_${idx}`;
                seen.add(contentId);
                const catId = groupName.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 100) || 'uncategorized';
                out.live.push({
                    content_id: contentId,
                    category_id: catId,
                    category_name: groupName,
                    title,
                    has_catchup: Boolean(it['catchup']),
                });
            });
            return;
        }

        if (!playlist.url) return;
        const res = await fetch(playlist.url);
        if (!res.ok) return;
        const text = await res.text();
        const lines = text.split(/\r?\n/);
        const seen = new Set<string>();
        for (let i = 0; i < lines.length && out.live.length < MAX_UPLOAD_ITEMS_PER_TYPE; i++) {
            const line = lines[i].trim();
            if (!line.startsWith('#EXTINF:')) continue;
            const commaIdx = line.lastIndexOf(',');
            const attrs = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
            const title = (commaIdx >= 0 ? line.slice(commaIdx + 1) : '')
                .trim()
                .slice(0, 200);
            if (!title) continue;
            const tvgId = (/tvg-id="([^"]*)"/i.exec(attrs)?.[1] || '').trim();
            const groupName = (
                /group-title="([^"]*)"/i.exec(attrs)?.[1] || 'Uncategorized'
            )
                .trim()
                .slice(0, 120);
            const rawId = (tvgId || `${groupName}:${title}`)
                .replace(/[^a-zA-Z0-9_.:-]/g, '_')
                .slice(0, 120);
            const contentId = seen.has(rawId)
                ? `${rawId}_${out.live.length + 1}`.slice(0, 120)
                : rawId || `m3u_${out.live.length + 1}`;
            seen.add(contentId);
            const catId =
                groupName.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 100) ||
                'uncategorized';
            out.live.push({
                content_id: contentId,
                category_id: catId,
                category_name: groupName,
                title,
                has_catchup: /catchup="/i.test(attrs),
            });
        }
    }
}
