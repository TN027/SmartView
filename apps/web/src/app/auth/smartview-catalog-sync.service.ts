import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { DataService, PlaylistsService } from '@iptvnator/services';
import {
    loadStalkerProtocolHash,
    normalizeStalkerMacAddress,
    normalizeStalkerSerialNumber,
    STALKER_REQUEST,
    STALKER_STB_PROFILE_PARAMS,
    XTREAM_REQUEST,
    type ContentPermissionType,
    type Playlist,
} from '@iptvnator/shared/interfaces';
import { SmartViewAuthService } from './smartview-auth.service';
import { SmartViewContentPermissionsService } from './smartview-content-permissions.service';

interface CatalogUploadItem {
    content_id: string;
    category_id?: string;
    category_name?: string;
    title: string;
    has_catchup?: boolean;
}

class CatalogSyncStageError extends Error {
    constructor(
        public readonly stage: string,
        message: string,
        public readonly httpStatus = 0,
        public readonly code = 'device_sync_error'
    ) {
        super(message);
        this.name = 'CatalogSyncStageError';
    }
}

const MAX_UPLOAD_ITEMS_PER_TYPE = 15_000;

function extractHttpStatus(err: unknown): number {
    const obj = err as { status?: unknown; message?: unknown } | null;
    if (obj && typeof obj.status === 'number' && Number.isFinite(obj.status)) {
        return obj.status;
    }
    const msg = String(obj?.message ?? err ?? '');
    const m = /HTTP\s+(?:Error\s+)?(\d{3})/i.exec(msg);
    return m ? Number(m[1]) : 0;
}

function makeRandomHex(len = 40): string {
    const chars = 'abcdef0123456789';
    let out = '';
    for (let i = 0; i < len; i += 1) {
        out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
}

@Injectable({ providedIn: 'root' })
export class SmartViewCatalogSyncService {
    private readonly auth = inject(SmartViewAuthService);
    private readonly playlistsService = inject(PlaylistsService);
    private readonly dataService = inject(DataService, { optional: true });
    private readonly contentPermissions = inject(
        SmartViewContentPermissionsService
    );

    private readonly inFlightKeys = new Set<string>();
    private readonly lastFailedAt = new Map<string, number>();

    /**
     * Narrowly-scoped pre-approval catalog preparation for PENDING devices.
     * Runs silently in the background ONLY when the owner requested a refresh.
     * Reuses SmartView's real native/backend IPTV transport (STALKER_REQUEST /
     * XTREAM_REQUEST) so provider cookies, MAG250 headers, and residential IP
     * are used without CORS issues. NEVER unlocks playback or saves credentials.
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
            if (!job?.source_key || this.inFlightKeys.has(job.source_key)) {
                continue;
            }
            // Avoid spamming a rejected provider between explicit owner refreshes.
            const prevFail = this.lastFailedAt.get(job.source_key) ?? 0;
            if (Date.now() - prevFail < 60_000) continue;

            this.inFlightKeys.add(job.source_key);
            try {
                const cfg = job.config || {};
                const tempPlaylist = {
                    _id: `prep-${job.source_key}`,
                    title: String(cfg['displayName'] || 'Prep'),
                    serverUrl: cfg['serverUrl']
                        ? String(cfg['serverUrl'])
                        : undefined,
                    username: cfg['username']
                        ? String(cfg['username'])
                        : undefined,
                    password: cfg['password']
                        ? String(cfg['password'])
                        : undefined,
                    portalUrl: cfg['portalUrl']
                        ? String(cfg['portalUrl'])
                        : undefined,
                    macAddress: cfg['macAddress']
                        ? String(cfg['macAddress'])
                        : undefined,
                    url: cfg['url'] ? String(cfg['url']) : undefined,
                    userAgent: cfg['userAgent']
                        ? String(cfg['userAgent'])
                        : undefined,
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
                    stalkerSignature2: cfg['stalkerSignature2']
                        ? String(cfg['stalkerSignature2'])
                        : undefined,
                } as unknown as Playlist;
                await this.syncSourceCatalog(job.source_key, tempPlaylist);
                this.lastFailedAt.delete(job.source_key);
            } catch (err) {
                this.lastFailedAt.set(job.source_key, Date.now());
                await this.reportFailure(job.source_key, err);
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
            const prevFail = this.lastFailedAt.get(sourceKey) ?? 0;
            if (Date.now() - prevFail < 60_000) continue;

            const playlist = playlists.find(
                (p) => p.ownerManaged && p.ownerManagedSourceKey === sourceKey
            );
            if (!playlist) continue;

            this.inFlightKeys.add(sourceKey);
            try {
                await this.syncSourceCatalog(sourceKey, playlist);
                this.lastFailedAt.delete(sourceKey);
            } catch (err) {
                this.lastFailedAt.set(sourceKey, Date.now());
                await this.reportFailure(sourceKey, err);
            } finally {
                this.inFlightKeys.delete(sourceKey);
            }
        }
    }

    private async reportFailure(
        sourceKey: string,
        err: unknown
    ): Promise<void> {
        const stageErr =
            err instanceof CatalogSyncStageError
                ? err
                : new CatalogSyncStageError(
                      'sync',
                      err instanceof Error
                          ? err.message
                          : 'Device catalog sync failed.',
                      extractHttpStatus(err)
                  );
        await this.auth.reportCatalogPrepError({
            source_key: sourceKey,
            stage: stageErr.stage,
            http_status: stageErr.httpStatus,
            code: stageErr.code,
            message: stageErr.message,
        });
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
        } else {
            throw new CatalogSyncStageError(
                'config',
                'Assigned IPTV source is missing required connection fields.',
                0,
                'invalid_config'
            );
        }

        const order: ContentPermissionType[] = [
            'live',
            'movie',
            'series',
            'catchup',
        ];
        const nonEmptyTypes = order.filter((ct) => byType[ct].length > 0);
        if (!nonEmptyTypes.length) {
            throw new CatalogSyncStageError(
                'empty_catalog',
                'Provider returned 0 channels, movies, or series on device.',
                0,
                'empty_catalog'
            );
        }

        let uploadedAny = false;
        for (let i = 0; i < nonEmptyTypes.length; i += 1) {
            const contentType = nonEmptyTypes[i];
            const list = byType[contentType];
            const ok = await this.contentPermissions.uploadCatalogSnapshot(
                sourceKey,
                contentType,
                list.slice(0, MAX_UPLOAD_ITEMS_PER_TYPE)
            );
            if (!ok) {
                throw new CatalogSyncStageError(
                    'upload',
                    `Failed to upload ${contentType} catalog metadata.`,
                    0,
                    'upload_failed'
                );
            }
            uploadedAny = true;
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
        const getJson = async (action: string): Promise<unknown> => {
            if (this.dataService) {
                const res = await this.dataService.sendIpcEvent<unknown>(
                    XTREAM_REQUEST,
                    {
                        url: base,
                        params: {
                            username: playlist.username || '',
                            password: playlist.password || '',
                            action,
                        },
                        silent: true,
                    }
                );
                return res ?? [];
            }
            const qs = `username=${encodeURIComponent(playlist.username || '')}&password=${encodeURIComponent(playlist.password || '')}`;
            const res = await fetch(`${base}/player_api.php?${qs}&action=${action}`);
            if (!res.ok) {
                throw new CatalogSyncStageError(
                    action,
                    `Xtream server returned HTTP ${res.status}.`,
                    res.status,
                    res.status === 401 || res.status === 403
                        ? 'auth_failed'
                        : 'provider_error'
                );
            }
            return res.json().catch(() => []);
        };

        const [
            liveCats,
            liveStreams,
            vodCats,
            vodStreams,
            seriesCats,
            seriesList,
        ] = await Promise.all([
            getJson('get_live_categories').catch(() => []),
            getJson('get_live_streams'),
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
                            String(c['category_name'] ?? c['category_id']).slice(
                                0,
                                120
                            )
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
                    category_name: (
                        liveMap.get(catId) ||
                        catId ||
                        'Live TV'
                    ).slice(0, 120),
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
                    category_name: (
                        vodMap.get(catId) ||
                        catId ||
                        'Movies'
                    ).slice(0, 120),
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
                    category_name: (
                        serMap.get(catId) ||
                        catId ||
                        'Series'
                    ).slice(0, 120),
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
        const withoutC = cleanBase
            .replace(/\/stalker_portal\/c$/i, '/stalker_portal')
            .replace(/\/c$/i, '');
        const candidates = /\.php(\?|$)/i.test(cleanBase)
            ? [cleanBase]
            : Array.from(
                  new Set([
                      `${withoutC}/portal.php`,
                      `${withoutC}/server/load.php`,
                      `${withoutC}/stalker_portal/server/load.php`,
                  ])
              );

        const rawMac = String(playlist.macAddress || '').trim();
        const mac = normalizeStalkerMacAddress(rawMac) || rawMac;
        const serialNumber = normalizeStalkerSerialNumber(
            playlist.stalkerSerialNumber
        );
        const { hashStalkerProtocolValue, STALKER_HASH_ALGORITHM } =
            await loadStalkerProtocolHash();
        const prehash = await hashStalkerProtocolValue(
            mac.toUpperCase(),
            STALKER_HASH_ALGORITHM.SHA1
        );

        const callPortal = async <T>(
            endpoint: string,
            params: Record<string, string>,
            token?: string
        ): Promise<T> => {
            if (this.dataService) {
                return this.dataService.sendIpcEvent<T>(STALKER_REQUEST, {
                    url: endpoint,
                    macAddress: mac,
                    params,
                    silent: true,
                    skipConnectionGuard: false,
                    ...(token ? { token } : {}),
                    ...(serialNumber ? { serialNumber } : {}),
                });
            }
            const qs = new URLSearchParams(params).toString();
            const headers: Record<string, string> = {
                Accept: '*/*',
                'Accept-Language': 'en-US,en;q=0.9',
            };
            if (token) headers['Authorization'] = `Bearer ${token}`;
            const res = await fetch(`${endpoint}?${qs}`, { headers });
            if (!res.ok) {
                const err = new Error(
                    `Provider returned HTTP ${res.status}.`
                ) as Error & { status: number };
                err.status = res.status;
                throw err;
            }
            return (await res.json()) as T;
        };

        let endpoint = '';
        let token = playlist.stalkerToken || '';
        let handshakeRandom = '';
        let notValidToken = false;
        let lastErr: unknown = null;

        if (token) {
            endpoint = candidates[0];
        } else {
            for (const cand of candidates) {
                try {
                    const hsJson = await callPortal<{
                        js?: {
                            token?: string;
                            random?: string;
                            not_valid?: number | string;
                        };
                    }>(cand, {
                        type: 'stb',
                        action: 'handshake',
                        token: '',
                        prehash,
                        JsHttpRequest: '1-xml',
                    });
                    if (hsJson?.js?.token) {
                        endpoint = cand;
                        token = String(hsJson.js.token);
                        handshakeRandom = String(
                            hsJson.js.random || makeRandomHex(40)
                        );
                        notValidToken = Number(hsJson.js.not_valid ?? 0) === 1;
                        break;
                    }
                } catch (e) {
                    lastErr = e;
                }
            }
        }

        if (!endpoint || !token) {
            const status = extractHttpStatus(lastErr);
            throw new CatalogSyncStageError(
                'handshake',
                status
                    ? `Stalker handshake returned HTTP ${status} on device.`
                    : `Stalker handshake failed on device: ${lastErr instanceof Error ? lastErr.message : 'no token'}`,
                status,
                status === 401 || status === 403
                    ? 'provider_auth_403'
                    : 'provider_error'
            );
        }

        const runGetProfile = async (authSecondStep: boolean) => {
            const metrics: Record<string, string> = {
                mac,
                model: 'MAG250',
                type: 'STB',
                random: handshakeRandom || makeRandomHex(40),
                ...(serialNumber ? { sn: serialNumber } : {}),
            };
            const params: Record<string, string> = {
                type: 'stb',
                action: 'get_profile',
                ...STALKER_STB_PROFILE_PARAMS,
                not_valid_token: notValidToken ? '1' : '0',
                auth_second_step: authSecondStep ? '1' : '0',
                metrics: JSON.stringify(metrics),
                ...(serialNumber ? { sn: serialNumber } : {}),
                ...(playlist.stalkerDeviceId1
                    ? { device_id: playlist.stalkerDeviceId1 }
                    : {}),
                ...(playlist.stalkerDeviceId2
                    ? { device_id2: playlist.stalkerDeviceId2 }
                    : {}),
                ...(playlist.stalkerSignature1
                    ? { signature: playlist.stalkerSignature1 }
                    : {}),
                ...(playlist.stalkerSignature2
                    ? { signature2: playlist.stalkerSignature2 }
                    : {}),
                prehash,
                JsHttpRequest: '1-xml',
            };
            return callPortal<{
                js?: { status?: number | string; block_msg?: string; msg?: string };
            }>(endpoint, params, token);
        };

        let profileResp: {
            js?: { status?: number | string; block_msg?: string; msg?: string };
        } | null = null;
        try {
            profileResp = await runGetProfile(false);
        } catch (e) {
            const status = extractHttpStatus(e);
            if (status === 401 || status === 403) {
                throw new CatalogSyncStageError(
                    'get_profile',
                    `Stalker get_profile returned HTTP ${status} on device.`,
                    status,
                    'provider_auth_403'
                );
            }
        }

        if (
            profileResp?.js &&
            Number(profileResp.js.status) === 2 &&
            playlist.username &&
            playlist.password
        ) {
            const doAuthResp = await callPortal<{ js?: boolean }>(
                endpoint,
                {
                    type: 'stb',
                    action: 'do_auth',
                    login: playlist.username,
                    password: playlist.password,
                    ...(playlist.stalkerDeviceId1
                        ? { device_id: playlist.stalkerDeviceId1 }
                        : {}),
                    ...(playlist.stalkerDeviceId2
                        ? { device_id2: playlist.stalkerDeviceId2 }
                        : {}),
                    JsHttpRequest: '1-xml',
                },
                token
            );
            if (doAuthResp?.js === true) {
                profileResp = await runGetProfile(true);
            } else {
                throw new CatalogSyncStageError(
                    'do_auth',
                    'Stalker portal login/password authentication failed.',
                    403,
                    'auth_failed'
                );
            }
        }

        if (profileResp?.js && Number(profileResp.js.status) === 1) {
            const reason = String(
                profileResp.js.block_msg ||
                    profileResp.js.msg ||
                    'Account blocked by portal.'
            ).slice(0, 160);
            throw new CatalogSyncStageError(
                'get_profile',
                reason,
                403,
                'provider_auth_403'
            );
        }

        const genresRes = await callPortal<{ js?: unknown[] }>(
            endpoint,
            { type: 'itv', action: 'get_genres', JsHttpRequest: '1-xml' },
            token
        ).catch(() => ({ js: [] }));

        let chRes: { js?: { data?: unknown[] } | unknown[] } | null = null;
        let chErr: unknown = null;
        try {
            chRes = await callPortal<{ js?: { data?: unknown[] } | unknown[] }>(
                endpoint,
                {
                    type: 'itv',
                    action: 'get_all_channels',
                    JsHttpRequest: '1-xml',
                },
                token
            );
        } catch (e) {
            chErr = e;
        }

        let channels: unknown[] = Array.isArray(chRes?.js)
            ? chRes.js
            : Array.isArray((chRes?.js as { data?: unknown[] } | undefined)?.data)
              ? (chRes?.js as { data: unknown[] }).data
              : [];

        // Fallback to paginated itv get_ordered_list if get_all_channels failed or was empty.
        if (!channels.length && extractHttpStatus(chErr) !== 403) {
            const paged: unknown[] = [];
            for (let p = 1; p <= 25; p += 1) {
                const listResp = await callPortal<{
                    js?: {
                        data?: unknown[];
                        total_items?: number;
                        max_page_items?: number;
                    };
                }>(
                    endpoint,
                    {
                        type: 'itv',
                        action: 'get_ordered_list',
                        genre: '*',
                        p: String(p),
                        JsHttpRequest: '1-xml',
                    },
                    token
                ).catch((e) => {
                    if (!chErr) chErr = e;
                    return null;
                });
                const pageItems = Array.isArray(listResp?.js?.data)
                    ? listResp.js.data
                    : [];
                if (!pageItems.length) break;
                paged.push(...pageItems);
                const total = Number(listResp?.js?.total_items ?? 0);
                const perPage = Number(
                    listResp?.js?.max_page_items ?? (pageItems.length || 14)
                );
                if (total > 0 && p * perPage >= total) break;
            }
            channels = paged;
        }

        if (!channels.length && chErr) {
            const status = extractHttpStatus(chErr);
            throw new CatalogSyncStageError(
                'get_all_channels',
                status
                    ? `Stalker channel list returned HTTP ${status} on device.`
                    : `Stalker channel list failed on device: ${chErr instanceof Error ? chErr.message : 'unknown error'}`,
                status,
                status === 401 || status === 403
                    ? 'provider_auth_403'
                    : 'provider_error'
            );
        }

        const genreMap = new Map<string, string>();
        if (Array.isArray(genresRes?.js)) {
            for (const g of genresRes.js as Array<Record<string, unknown>>) {
                if (g && g['id'] !== undefined) {
                    genreMap.set(
                        String(g['id']),
                        String(g['title'] ?? g['name'] ?? g['id']).slice(0, 120)
                    );
                }
            }
        }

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

        // Fetch Stalker Movies (VOD) & Series with bounded pagination (metadata only).
        for (const [stalkerType, mappedType, defaultCat] of [
            ['vod', 'movie', 'Movies'],
            ['series', 'series', 'Series'],
        ] as const) {
            try {
                const catResp = await callPortal<{ js?: unknown[] }>(
                    endpoint,
                    {
                        type: stalkerType,
                        action: 'get_categories',
                        JsHttpRequest: '1-xml',
                    },
                    token
                ).catch(() => ({ js: [] }));
                const catMap = new Map<string, string>();
                if (Array.isArray(catResp?.js)) {
                    for (const c of catResp.js as Array<Record<string, unknown>>) {
                        if (c && c['id'] !== undefined) {
                            catMap.set(
                                String(c['id']),
                                String(c['title'] ?? c['name'] ?? c['id']).slice(
                                    0,
                                    120
                                )
                            );
                        }
                    }
                }
                for (let p = 1; p <= 25; p += 1) {
                    const listResp = await callPortal<{
                        js?: {
                            data?: unknown[];
                            total_items?: number;
                            max_page_items?: number;
                        };
                    }>(
                        endpoint,
                        {
                            type: stalkerType,
                            action: 'get_ordered_list',
                            category: '*',
                            p: String(p),
                            JsHttpRequest: '1-xml',
                        },
                        token
                    ).catch(() => null);
                    const pageItems = Array.isArray(listResp?.js?.data)
                        ? listResp.js.data
                        : [];
                    if (!pageItems.length) break;
                    for (const entry of pageItems as Array<Record<string, unknown>>) {
                        if (!entry || entry['id'] === undefined) continue;
                        const cid = String(entry['category_id'] ?? '');
                        const title = String(
                            entry['name'] ??
                                entry['o_name'] ??
                                entry['title'] ??
                                entry['id']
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
        if (!res.ok) {
            throw new CatalogSyncStageError(
                'm3u_fetch',
                `M3U URL returned HTTP ${res.status} on device.`,
                res.status,
                res.status === 401 || res.status === 403
                    ? 'provider_auth_403'
                    : 'provider_error'
            );
        }
        const text = await res.text();
        const lines = text.split(/\r?\n/);
        const seen = new Set<string>();
        for (let i = 0; i < lines.length && out.live.length < MAX_UPLOAD_ITEMS_PER_TYPE; i += 1) {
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
