import {
    ChangeDetectionStrategy,
    Component,
    computed,
    inject,
    input,
    signal,
    ViewEncapsulation,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { selectAllPlaylistsMeta } from '@iptvnator/m3u-state';
import {
    DataService,
    ParentalContentKind,
    ParentalContentVisibilityService,
    ParentalLockService,
    PlaylistsService,
} from '@iptvnator/services';
import {
    executeStalkerRequest,
    StalkerItvCacheService,
    StalkerPortalRepairService,
    StalkerSessionService,
} from '@iptvnator/portal/stalker/data-access';
import { XtreamApiService } from '@iptvnator/portal/xtream/data-access';
import {
    PlaylistMeta,
    ParentalLockStalkerCategoryType,
    ParentalLockXtreamCategoryType,
} from '@iptvnator/shared/interfaces';

type ContentTab =
    | 'live-categories'
    | 'live-items'
    | 'vod-categories'
    | 'vod-items'
    | 'series-categories'
    | 'series-items';

type FilterMode = 'all' | 'selected' | 'hidden';

interface ContentEntry {
    id: string;
    name: string;
    groupId?: string;
    groupName?: string;
}

interface CatalogSnapshot {
    playlistId: string;
    sourceKind: 'stalker' | 'xtream' | 'm3u';
    liveCategories: ContentEntry[];
    liveItems: ContentEntry[];
    vodCategories: ContentEntry[];
    vodItems: ContentEntry[];
    seriesCategories: ContentEntry[];
    seriesItems: ContentEntry[];
}

const PAGE_SIZE = 50;

@Component({
    selector: 'app-settings-parental-content',
    imports: [
        FormsModule,
        MatButtonModule,
        MatCheckboxModule,
        MatIconModule,
        MatProgressSpinnerModule,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
    styles: [
        `
            .pc-manager {
                margin-top: 12px;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .pc-toolbar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 8px;
            }
            .pc-tabs {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
            }
            .pc-tab {
                font-size: 12px;
                padding: 6px 12px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: transparent;
                color: inherit;
                cursor: pointer;
            }
            .pc-tab--active {
                border-color: rgba(124, 196, 255, 0.85);
                background: rgba(124, 196, 255, 0.18);
                font-weight: 600;
            }
            .pc-input,
            .pc-select {
                padding: 6px 10px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.2);
                background: rgba(0, 0, 0, 0.25);
                color: inherit;
                font-size: 13px;
            }
            .pc-list {
                display: flex;
                flex-direction: column;
                gap: 6px;
                max-height: 440px;
                overflow-y: auto;
                padding-right: 4px;
            }
            .pc-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                padding: 8px 10px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.08);
            }
            .pc-row-label {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
                flex: 1;
            }
            .pc-row-meta {
                font-size: 11px;
                opacity: 0.68;
                white-space: nowrap;
            }
            .pc-badge {
                font-size: 11px;
                padding: 2px 8px;
                border-radius: 6px;
                white-space: nowrap;
            }
            .pc-badge--visible {
                background: rgba(129, 199, 132, 0.18);
                color: #c8e6c9;
            }
            .pc-badge--hidden {
                background: rgba(239, 83, 80, 0.18);
                color: #ffcdd2;
            }
            .pc-badge--partial {
                background: rgba(255, 183, 77, 0.18);
                color: #ffe0b2;
            }
            .pc-pager {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                font-size: 13px;
            }
        `,
    ],
    template: `
        <div class="pc-manager" data-test-id="parental-content-manager">
            @if (parentalLock.enabled() && !parentalLock.unlocked()) {
                <div class="setting-item">
                    <div class="setting-item__meta">
                        <div class="setting-item__title">
                            Content Management Locked
                        </div>
                        <p>
                            Enter your Parental PIN to view or modify hidden
                            categories, channels, movies, and series.
                        </p>
                    </div>
                    <div class="setting-item__control">
                        <button
                            mat-flat-button
                            type="button"
                            data-test-id="parental-content-unlock"
                            (click)="unlockManager()"
                        >
                            <mat-icon>lock_open</mat-icon>
                            Enter PIN to Manage Content
                        </button>
                    </div>
                </div>
            } @else if (playlists().length === 0) {
                <p style="margin: 4px 0; font-size: 13px; opacity: 0.78;">
                    No active IPTV source is available yet. Your IPTV
                    configuration is being prepared by the owner.
                </p>
            } @else {
                <div class="pc-toolbar">
                    @if (playlists().length > 1) {
                        <select
                            class="pc-select"
                            aria-label="IPTV Source"
                            [ngModel]="selectedPlaylistId()"
                            (ngModelChange)="selectPlaylist($event)"
                        >
                            @for (pl of playlists(); track pl._id) {
                                <option [value]="pl._id">
                                    {{ pl.title || pl._id }}
                                </option>
                            }
                        </select>
                    }
                    <button
                        mat-stroked-button
                        type="button"
                        data-test-id="parental-content-load"
                        [disabled]="loading()"
                        (click)="loadCatalog(true)"
                    >
                        <mat-icon>refresh</mat-icon>
                        {{ snapshot() ? 'Refresh Catalog' : 'Load Full Catalog' }}
                    </button>
                    @if (loading()) {
                        <mat-spinner diameter="18" />
                        <span style="font-size: 12px; opacity: 0.8;">{{
                            statusMessage()
                        }}</span>
                    }
                </div>

                @if (errorMessage()) {
                    <p
                        style="margin: 0; font-size: 13px; color: #ffab91;"
                        data-test-id="parental-content-error"
                    >
                        {{ errorMessage() }}
                    </p>
                }
                @if (noticeMessage()) {
                    <p
                        style="margin: 0; font-size: 13px; color: #a5d6a7;"
                        data-test-id="parental-content-notice"
                    >
                        {{ noticeMessage() }}
                    </p>
                }

                @if (snapshot()) {
                    <div class="pc-tabs" role="tablist">
                        @for (tab of tabs; track tab.id) {
                            <button
                                type="button"
                                role="tab"
                                class="pc-tab"
                                [class.pc-tab--active]="activeTab() === tab.id"
                                [attr.aria-selected]="activeTab() === tab.id"
                                [attr.data-test-id]="'parental-tab-' + tab.id"
                                (click)="setTab(tab.id)"
                            >
                                {{ tab.label }} ({{ tabCount(tab.id) }})
                            </button>
                        }
                    </div>

                    <div class="pc-toolbar">
                        <input
                            type="search"
                            class="pc-input"
                            style="flex: 1; min-width: 180px;"
                            placeholder="Search categories or titles..."
                            data-test-id="parental-content-search"
                            [ngModel]="searchQuery()"
                            (ngModelChange)="onSearchChange($event)"
                        />
                        <button
                            type="button"
                            class="pc-tab"
                            [class.pc-tab--active]="filterMode() === 'all'"
                            (click)="setFilter('all')"
                        >
                            All
                        </button>
                        <button
                            type="button"
                            class="pc-tab"
                            [class.pc-tab--active]="filterMode() === 'selected'"
                            (click)="setFilter('selected')"
                        >
                            Selected
                        </button>
                        <button
                            type="button"
                            class="pc-tab"
                            [class.pc-tab--active]="filterMode() === 'hidden'"
                            (click)="setFilter('hidden')"
                        >
                            Hidden / Unselected
                        </button>
                        <button
                            type="button"
                            mat-stroked-button
                            data-test-id="parental-select-all"
                            [disabled]="filteredEntries().length === 0 || busy()"
                            (click)="bulkSetSelected(true)"
                        >
                            Select All
                        </button>
                        <button
                            type="button"
                            mat-stroked-button
                            data-test-id="parental-unselect-all"
                            [disabled]="filteredEntries().length === 0 || busy()"
                            (click)="bulkSetSelected(false)"
                        >
                            Unselect All
                        </button>
                    </div>

                    <div class="pc-list" data-test-id="parental-content-list">
                        @for (entry of pagedEntries(); track entry.id) {
                            @let visible = isEntrySelected(entry);
                            @let catState = categoryTriState(entry);
                            <div class="pc-row">
                                <div class="pc-row-label">
                                    <mat-checkbox
                                        [checked]="visible"
                                        [indeterminate]="catState === 'partial'"
                                        [disabled]="busy()"
                                        (change)="
                                            toggleEntry(entry, $event.checked)
                                        "
                                    >
                                        <span>{{ entry.name }}</span>
                                    </mat-checkbox>
                                    @if (entry.groupName) {
                                        <span class="pc-row-meta">{{
                                            entry.groupName
                                        }}</span>
                                    }
                                </div>
                                <span
                                    class="pc-badge"
                                    [class.pc-badge--visible]="
                                        catState === 'all' ||
                                        (!isCategoryTab() && visible)
                                    "
                                    [class.pc-badge--partial]="
                                        catState === 'partial'
                                    "
                                    [class.pc-badge--hidden]="
                                        catState === 'none' ||
                                        (!isCategoryTab() && !visible)
                                    "
                                >
                                    {{
                                        catState === 'partial'
                                            ? 'Partial'
                                            : visible
                                              ? 'Visible'
                                              : 'Hidden'
                                    }}
                                </span>
                            </div>
                        } @empty {
                            <p
                                style="margin: 8px 0; font-size: 13px; opacity: 0.72;"
                            >
                                No entries match the current filter.
                            </p>
                        }
                    </div>

                    <div class="pc-pager">
                        <span>
                            Showing {{ pageStart() }}–{{ pageEnd() }} of
                            {{ filteredEntries().length }}
                        </span>
                        <div style="display: flex; gap: 8px;">
                            <button
                                type="button"
                                mat-stroked-button
                                [disabled]="page() <= 0"
                                (click)="prevPage()"
                            >
                                Previous
                            </button>
                            <button
                                type="button"
                                mat-stroked-button
                                [disabled]="
                                    (page() + 1) * pageSize >=
                                    filteredEntries().length
                                "
                                (click)="nextPage()"
                            >
                                Next
                            </button>
                        </div>
                    </div>
                } @else if (!loading()) {
                    <p style="margin: 4px 0; font-size: 13px; opacity: 0.78;">
                        Click <strong>Load Full Catalog</strong> to browse and
                        select/unselect Live TV categories, Live TV channels,
                        Movie categories, Movies, Series categories, and Series
                        directly from your assigned IPTV source (no manual
                        category browsing required).
                    </p>
                }
            }
        </div>
    `,
})
export class SettingsParentalContentComponent {
    readonly enabled = input.required<boolean>();
    readonly unlocked = input.required<boolean>();

    protected readonly parentalLock = inject(ParentalLockService);
    private readonly itemVisibility = inject(ParentalContentVisibilityService);
    private readonly store = inject(Store);
    private readonly playlistsService = inject(PlaylistsService);
    private readonly xtreamApi = inject(XtreamApiService);
    private readonly dataService = inject(DataService);
    private readonly stalkerSession = inject(StalkerSessionService);
    private readonly portalRepair = inject(StalkerPortalRepairService);
    private readonly stalkerItvCache = inject(StalkerItvCacheService);

    protected readonly pageSize = PAGE_SIZE;
    protected readonly playlists = this.store.selectSignal(selectAllPlaylistsMeta);
    protected readonly selectedPlaylistId = signal('');
    protected readonly activeTab = signal<ContentTab>('live-categories');
    protected readonly filterMode = signal<FilterMode>('all');
    protected readonly searchQuery = signal('');
    protected readonly page = signal(0);
    protected readonly loading = signal(false);
    protected readonly busy = signal(false);
    protected readonly statusMessage = signal('');
    protected readonly errorMessage = signal('');
    protected readonly noticeMessage = signal('');
    protected readonly snapshot = signal<CatalogSnapshot | null>(null);

    protected readonly tabs: readonly { id: ContentTab; label: string }[] = [
        { id: 'live-categories', label: 'Live TV Categories' },
        { id: 'live-items', label: 'Live TV Channels' },
        { id: 'vod-categories', label: 'Movie Categories' },
        { id: 'vod-items', label: 'Movies' },
        { id: 'series-categories', label: 'Series Categories' },
        { id: 'series-items', label: 'Series' },
    ];

    protected readonly isCategoryTab = computed(() =>
        this.activeTab().endsWith('-categories')
    );

    protected readonly activeEntries = computed<ContentEntry[]>(() => {
        const snap = this.snapshot();
        if (!snap) return [];
        switch (this.activeTab()) {
            case 'live-categories':
                return snap.liveCategories;
            case 'live-items':
                return snap.liveItems;
            case 'vod-categories':
                return snap.vodCategories;
            case 'vod-items':
                return snap.vodItems;
            case 'series-categories':
                return snap.seriesCategories;
            case 'series-items':
                return snap.seriesItems;
        }
    });

    protected readonly filteredEntries = computed<ContentEntry[]>(() => {
        // React to lock store and item visibility changes immediately.
        this.parentalLock.version();
        this.itemVisibility.version();
        const query = this.searchQuery().trim().toLowerCase();
        const filter = this.filterMode();
        return this.activeEntries().filter((entry) => {
            if (query) {
                const hay = `${entry.name} ${entry.groupName ?? ''}`.toLowerCase();
                if (!hay.includes(query)) return false;
            }
            const selected = this.isEntrySelected(entry);
            if (filter === 'selected' && !selected) return false;
            if (filter === 'hidden' && selected) return false;
            return true;
        });
    });

    protected readonly pagedEntries = computed<ContentEntry[]>(() => {
        const start = this.page() * this.pageSize;
        return this.filteredEntries().slice(start, start + this.pageSize);
    });

    protected readonly pageStart = computed(() =>
        this.filteredEntries().length === 0 ? 0 : this.page() * this.pageSize + 1
    );

    protected readonly pageEnd = computed(() =>
        Math.min(
            (this.page() + 1) * this.pageSize,
            this.filteredEntries().length
        )
    );

    protected currentPlaylist(): PlaylistMeta | undefined {
        const list = this.playlists();
        if (!list.length) return undefined;
        const id = this.selectedPlaylistId();
        return list.find((p) => p._id === id) ?? list[0];
    }

    protected selectPlaylist(id: string): void {
        this.selectedPlaylistId.set(id);
        this.snapshot.set(null);
        this.page.set(0);
        this.errorMessage.set('');
    }

    protected setTab(tab: ContentTab): void {
        this.activeTab.set(tab);
        this.page.set(0);
    }

    protected setFilter(mode: FilterMode): void {
        this.filterMode.set(mode);
        this.page.set(0);
    }

    protected onSearchChange(value: string): void {
        this.searchQuery.set(value);
        this.page.set(0);
    }

    protected prevPage(): void {
        this.page.update((p) => Math.max(0, p - 1));
    }

    protected nextPage(): void {
        this.page.update((p) => p + 1);
    }

    protected tabCount(tab: ContentTab): number {
        const snap = this.snapshot();
        if (!snap) return 0;
        switch (tab) {
            case 'live-categories':
                return snap.liveCategories.length;
            case 'live-items':
                return snap.liveItems.length;
            case 'vod-categories':
                return snap.vodCategories.length;
            case 'vod-items':
                return snap.vodItems.length;
            case 'series-categories':
                return snap.seriesCategories.length;
            case 'series-items':
                return snap.seriesItems.length;
        }
    }

    protected async unlockManager(): Promise<void> {
        await this.parentalLock.requestUnlock();
    }

    protected async loadCatalog(forceRefresh = false): Promise<void> {
        const playlist = this.currentPlaylist();
        if (!playlist || this.loading()) return;
        this.selectedPlaylistId.set(playlist._id);
        this.loading.set(true);
        this.errorMessage.set('');
        this.noticeMessage.set('');
        try {
            if (playlist.serverUrl && playlist.username) {
                this.statusMessage.set('Loading Xtream categories and items...');
                const creds = {
                    serverUrl: playlist.serverUrl,
                    username: playlist.username,
                    password: playlist.password ?? '',
                    userAgent: playlist.userAgent,
                    referrer: playlist.referrer,
                    origin: playlist.origin,
                };
                const [liveCats, vodCats, seriesCats, liveItems, vodItems, seriesItems] =
                    await Promise.all([
                        this.xtreamApi.getCategories(creds, 'live').catch(() => []),
                        this.xtreamApi.getCategories(creds, 'vod').catch(() => []),
                        this.xtreamApi.getCategories(creds, 'series').catch(() => []),
                        this.xtreamApi.getLiveStreams(creds).catch(() => []),
                        this.xtreamApi.getVodStreams(creds).catch(() => []),
                        this.xtreamApi.getSeriesStreams(creds).catch(() => []),
                    ]);
                const liveCatMap = new Map<string, string>(
                    liveCats.map((c) => [String(c.category_id), c.category_name])
                );
                const vodCatMap = new Map<string, string>(
                    vodCats.map((c) => [String(c.category_id), c.category_name])
                );
                const serCatMap = new Map<string, string>(
                    seriesCats.map((c) => [String(c.category_id), c.category_name])
                );
                this.snapshot.set({
                    playlistId: playlist._id,
                    sourceKind: 'xtream',
                    liveCategories: liveCats.map((c) => ({ id: String(c.category_id), name: c.category_name })),
                    vodCategories: vodCats.map((c) => ({ id: String(c.category_id), name: c.category_name })),
                    seriesCategories: seriesCats.map((c) => ({ id: String(c.category_id), name: c.category_name })),
                    liveItems: liveItems.map((x) => ({
                        id: String(x.stream_id ?? ''),
                        name: x.name ?? 'Channel',
                        groupId: String(x.category_id ?? ''),
                        groupName: liveCatMap.get(String(x.category_id ?? '')) ?? '',
                    })).filter((x) => x.id),
                    vodItems: vodItems.map((x) => ({
                        id: String(x.stream_id ?? ''),
                        name: x.name ?? 'Movie',
                        groupId: String(x.category_id ?? ''),
                        groupName: vodCatMap.get(String(x.category_id ?? '')) ?? '',
                    })).filter((x) => x.id),
                    seriesItems: seriesItems.map((x) => ({
                        id: String(x.series_id ?? ''),
                        name: x.name ?? 'Series',
                        groupId: String(x.category_id ?? ''),
                        groupName: serCatMap.get(String(x.category_id ?? '')) ?? '',
                    })).filter((x) => x.id),
                });
            } else if (playlist.macAddress && playlist.portalUrl) {
                const deps = {
                    dataService: this.dataService,
                    stalkerSession: this.stalkerSession,
                    portalRepair: this.portalRepair,
                };
                this.statusMessage.set('Loading Stalker categories...');
                const [genresRes, vodCatsRes, seriesCatsRes] = await Promise.all([
                    executeStalkerRequest(deps, playlist, { type: 'itv', action: 'get_genres' }, { silent: true }).catch(() => null),
                    executeStalkerRequest(deps, playlist, { type: 'vod', action: 'get_categories' }, { silent: true }).catch(() => null),
                    executeStalkerRequest(deps, playlist, { type: 'series', action: 'get_categories' }, { silent: true }).catch(() => null),
                ]);
                const extractCats = (res: unknown): ContentEntry[] => {
                    const js = (res as { js?: unknown })?.js;
                    const arr = Array.isArray(js) ? js : [];
                    return arr
                        .map((item) => {
                            const rec = item as Record<string, unknown>;
                            const id = String(rec['id'] ?? '').trim();
                            const name = String(rec['title'] ?? rec['name'] ?? '').trim();
                            return id && name && id !== '*' ? { id, name } : null;
                        })
                        .filter((x): x is ContentEntry => x !== null);
                };
                const liveCategories = extractCats(genresRes);
                const vodCategories = extractCats(vodCatsRes);
                const seriesCategories = extractCats(seriesCatsRes);

                this.statusMessage.set('Loading Stalker live channels...');
                if (forceRefresh) {
                    await this.stalkerItvCache.refresh(playlist);
                } else {
                    await this.stalkerItvCache.ensureLoaded(playlist);
                }
                const channels = this.stalkerItvCache.getChannels(playlist) ?? [];
                const liveCatMap = new Map(liveCategories.map((c) => [c.id, c.name]));

                const loadOrderedItems = async (type: 'vod' | 'series', catMap: Map<string, string>): Promise<ContentEntry[]> => {
                    const items: ContentEntry[] = [];
                    const seen = new Set<string>();
                    for (let p = 1; p <= 8; p++) {
                        const res = await executeStalkerRequest(
                            deps,
                            playlist,
                            { type, action: 'get_ordered_list', p, sortby: 'added' },
                            { silent: true }
                        ).catch(() => null);
                        const data = (res as { js?: { data?: unknown[]; total_items?: number } })?.js;
                        const batch = Array.isArray(data?.data) ? data.data : [];
                        if (batch.length === 0) break;
                        for (const raw of batch) {
                            const rec = raw as Record<string, unknown>;
                            const id = String(rec['id'] ?? '').trim();
                            const name = String(rec['name'] ?? rec['o_name'] ?? '').trim();
                            const groupId = String(rec['category_id'] ?? '').trim();
                            if (!id || !name || seen.has(id)) continue;
                            seen.add(id);
                            items.push({ id, name, groupId, groupName: catMap.get(groupId) ?? '' });
                        }
                        if (data?.total_items && items.length >= Number(data.total_items)) break;
                    }
                    return items;
                };
                this.statusMessage.set('Loading Stalker movies and series...');
                const vodCatMap = new Map(vodCategories.map((c) => [c.id, c.name]));
                const serCatMap = new Map(seriesCategories.map((c) => [c.id, c.name]));
                const [vodItems, seriesItems] = await Promise.all([
                    loadOrderedItems('vod', vodCatMap),
                    loadOrderedItems('series', serCatMap),
                ]);

                this.snapshot.set({
                    playlistId: playlist._id,
                    sourceKind: 'stalker',
                    liveCategories,
                    vodCategories,
                    seriesCategories,
                    liveItems: channels.map((ch) => ({
                        id: String(ch.id),
                        name: ch.o_name || ch.name || 'Channel',
                        groupId: String(ch.tv_genre_id ?? ''),
                        groupName: liveCatMap.get(String(ch.tv_genre_id ?? '')) ?? '',
                    })),
                    vodItems,
                    seriesItems,
                });
            } else {
                this.statusMessage.set('Loading M3U groups and channels...');
                const full = await firstValueFrom(
                    this.playlistsService.getPlaylistById(playlist._id)
                );
                const rawItems = (full?.playlist?.items ?? []) as {
                    id?: string;
                    url?: string;
                    name?: string;
                    group?: { title?: string };
                }[];
                const groups = new Set<string>();
                const channels: ContentEntry[] = rawItems.map((item, idx) => {
                    const g = (item.group?.title ?? '').trim() || 'Ungrouped';
                    groups.add(g);
                    return {
                        id: String(item.id || item.url || idx),
                        name: item.name || `Channel ${idx + 1}`,
                        groupId: g,
                        groupName: g,
                    };
                });
                this.snapshot.set({
                    playlistId: playlist._id,
                    sourceKind: 'm3u',
                    liveCategories: [...groups].map((g) => ({ id: g, name: g })),
                    liveItems: channels,
                    vodCategories: [],
                    vodItems: [],
                    seriesCategories: [],
                    seriesItems: [],
                });
            }
            this.page.set(0);
            this.flashNotice('Full provider catalog loaded.');
        } catch (err) {
            this.errorMessage.set(
                err instanceof Error
                    ? err.message
                    : 'Could not load provider catalog.'
            );
        } finally {
            this.loading.set(false);
            this.statusMessage.set('');
        }
    }

    protected isEntrySelected(entry: ContentEntry): boolean {
        const snap = this.snapshot();
        if (!snap) return true;
        const pid = snap.playlistId;
        const tab = this.activeTab();
        if (this.isCategoryTab()) {
            if (snap.sourceKind === 'xtream') {
                const catType = this.xtreamCategoryType(tab);
                return !this.parentalLock
                    .lockedXtreamIds(pid, catType)
                    .includes(Number(entry.id));
            }
            if (snap.sourceKind === 'stalker') {
                const catType = this.stalkerCategoryType(tab);
                return !this.parentalLock
                    .lockedStalkerIds(pid, catType)
                    .includes(String(entry.id));
            }
            return !this.parentalLock.lockedGroupTitles(pid).includes(entry.id);
        }
        return !this.itemVisibility.isItemHidden(
            pid,
            this.itemKind(tab),
            entry.id
        );
    }

    protected categoryTriState(
        entry: ContentEntry
    ): 'all' | 'partial' | 'none' | null {
        if (!this.isCategoryTab()) return null;
        const snap = this.snapshot();
        if (!snap) return null;
        const selected = this.isEntrySelected(entry);
        if (!selected) return 'none';
        const items = this.itemsForCategoryTab(snap, this.activeTab()).filter(
            (i) => i.groupId === entry.id
        );
        if (items.length === 0) return 'all';
        const kind = this.itemKind(this.activeTab());
        let hidden = 0;
        for (const it of items) {
            if (this.itemVisibility.isItemHidden(snap.playlistId, kind, it.id))
                hidden++;
        }
        if (hidden === 0) return 'all';
        if (hidden === items.length) return 'none';
        return 'partial';
    }

    protected async toggleEntry(
        entry: ContentEntry,
        selected: boolean
    ): Promise<void> {
        const snap = this.snapshot();
        if (!snap || this.busy()) return;
        // Restoring/unhiding ANY hidden content requires Parental PIN confirmation.
        if (selected && !this.isEntrySelected(entry)) {
            const ok = await this.parentalLock.confirmPin();
            if (!ok) {
                this.flashNotice('PIN verification required to unhide content.');
                return;
            }
        }
        this.busy.set(true);
        try {
            if (this.isCategoryTab()) {
                await this.applyCategorySelection(snap, [entry.id], selected);
            } else {
                this.itemVisibility.setItemHidden(
                    snap.playlistId,
                    this.itemKind(this.activeTab()),
                    entry.id,
                    !selected
                );
            }
            this.flashNotice(
                selected
                    ? `Shown "${entry.name}".`
                    : `Hidden "${entry.name}".`
            );
        } finally {
            this.busy.set(false);
        }
    }

    protected async bulkSetSelected(selected: boolean): Promise<void> {
        const snap = this.snapshot();
        const targets = this.filteredEntries();
        if (!snap || targets.length === 0 || this.busy()) return;
        if (selected && targets.some((e) => !this.isEntrySelected(e))) {
            const ok = await this.parentalLock.confirmPin();
            if (!ok) {
                this.flashNotice(
                    'PIN verification required to restore hidden content.'
                );
                return;
            }
        }
        this.busy.set(true);
        try {
            const ids = targets.map((t) => t.id);
            if (this.isCategoryTab()) {
                await this.applyCategorySelection(snap, ids, selected);
            } else {
                this.itemVisibility.setManyItemsHidden(
                    snap.playlistId,
                    this.itemKind(this.activeTab()),
                    ids,
                    !selected
                );
            }
            this.flashNotice(
                selected
                    ? `Selected ${ids.length} items (now visible).`
                    : `Unselected ${ids.length} items (now hidden).`
            );
        } finally {
            this.busy.set(false);
        }
    }

    private async applyCategorySelection(
        snap: CatalogSnapshot,
        ids: string[],
        selected: boolean
    ): Promise<void> {
        const pid = snap.playlistId;
        const tab = this.activeTab();
        if (snap.sourceKind === 'xtream') {
            const catType = this.xtreamCategoryType(tab);
            const current = new Set(
                this.parentalLock.lockedXtreamIds(pid, catType)
            );
            for (const raw of ids) {
                const n = Number(raw);
                if (!Number.isFinite(n)) continue;
                if (selected) current.delete(n);
                else current.add(n);
            }
            await this.parentalLock.setXtreamLocks(pid, catType, [...current]);
        } else if (snap.sourceKind === 'stalker') {
            const catType = this.stalkerCategoryType(tab);
            const current = new Set(
                this.parentalLock.lockedStalkerIds(pid, catType)
            );
            for (const id of ids) {
                if (selected) current.delete(id);
                else current.add(id);
            }
            await this.parentalLock.setStalkerLocks(pid, catType, [...current]);
        } else {
            const current = new Set(this.parentalLock.lockedGroupTitles(pid));
            for (const id of ids) {
                if (selected) current.delete(id);
                else current.add(id);
            }
            await this.parentalLock.setM3uLocks(pid, [...current]);
        }
    }

    private xtreamCategoryType(tab: ContentTab): ParentalLockXtreamCategoryType {
        if (tab.startsWith('vod')) return 'movies';
        if (tab.startsWith('series')) return 'series';
        return 'live';
    }

    private stalkerCategoryType(tab: ContentTab): ParentalLockStalkerCategoryType {
        if (tab.startsWith('vod')) return 'vod';
        if (tab.startsWith('series')) return 'series';
        return 'itv';
    }

    private itemKind(tab: ContentTab): ParentalContentKind {
        if (tab.startsWith('vod')) return 'vod';
        if (tab.startsWith('series')) return 'series';
        return 'live';
    }

    private itemsForCategoryTab(
        snap: CatalogSnapshot,
        tab: ContentTab
    ): ContentEntry[] {
        if (tab.startsWith('vod')) return snap.vodItems;
        if (tab.startsWith('series')) return snap.seriesItems;
        return snap.liveItems;
    }

    private flashNotice(msg: string): void {
        this.noticeMessage.set(msg);
        setTimeout(() => {
            if (this.noticeMessage() === msg) this.noticeMessage.set('');
        }, 4000);
    }
}
