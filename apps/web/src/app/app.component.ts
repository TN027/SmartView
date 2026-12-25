import { startAppMenuActions } from './services/app-menu-actions';
import {
    Component,
    effect,
    inject,
    Injector,
    OnInit,
    signal,
    ChangeDetectionStrategy,
} from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { Actions, ofType } from '@ngrx/effects';
import { watchState } from '@ngrx/signals';
import { Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import {
    WorkspaceShellContextDrawerService,
    WORKSPACE_SHELL_ACTIONS,
} from '@iptvnator/workspace/shell/util';
import { EpgProgressPanelComponent } from '@iptvnator/ui/epg/progress-panel';
// File-level entry: the @iptvnator/ui/components barrel would put the whole
// library (channel lists, EPG, forms, date-fns) on the initial path.
import { WindowControlsComponent } from '@iptvnator/ui/components/window-controls';
import { PlaylistActions, selectAllPlaylistsMeta } from '@iptvnator/m3u-state';
import { take } from 'rxjs';
import {
    ParentalLockService,
    RuntimeCapabilitiesService,
    SettingsStore,
    EpgSourceSettingsService,
} from '@iptvnator/services';
import {
    Language,
    normalizeDisplayMode,
    Settings,
    STORE_KEY,
    Theme,
    normalizeAppLanguage,
} from '@iptvnator/shared/interfaces';
import { AppDateLocaleService } from '@iptvnator/workspace/runtime/data-access';
import { SettingsService } from '@iptvnator/workspace/runtime/data-access';
import { ParentalLockEnforcementService } from './services/parental-lock-enforcement.service';
import { PlaybackKeepAwakeService } from './services/playback-keep-awake.service';
import { PlaylistOpenRequestService } from './services/playlist-open-request.service';
import { AppUpdateNotificationPanelComponent } from './app-update-notification-panel.component';
import { AppStartupStatusComponent } from './app-startup-status.component';
import { syncDocumentLanguage } from './services/document-language';
import { SourceSyncStatusComponent } from './source-sync-status.component';
import { SmartViewAuthGateComponent } from './auth/smartview-auth-gate.component';
import { SmartViewAuthService } from './auth/smartview-auth.service';
import { SmartViewCatalogSyncService } from './auth/smartview-catalog-sync.service';
import { SmartViewContentPermissionsService } from './auth/smartview-content-permissions.service';
import { SmartViewIptvConfigSyncService } from './auth/smartview-iptv-config-sync.service';
import { resolveDisplayMode } from './display-mode-resolver';
import { createLogger } from '@iptvnator/shared/logging';

const logger = createLogger('App');

@Component({
    selector: 'app-root',
    templateUrl: './app.component.html',
    styles: `
        :host {
            display: flex;
            flex-direction: column;
            height: 100%;
        }
        .app-viewport {
            flex: 1;
            min-height: 0;
            overflow: auto;
        }
        .app-route {
            height: 100%;
        }
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [
        AppStartupStatusComponent,
        AppUpdateNotificationPanelComponent,
        EpgProgressPanelComponent,
        RouterOutlet,
        SmartViewAuthGateComponent,
        WindowControlsComponent,
        SourceSyncStatusComponent,
    ],
})
export class AppComponent implements OnInit {
    readonly routeReady = signal(false);
    readonly smartViewAuth = inject(SmartViewAuthService);
    private readonly iptvConfigSync = inject(SmartViewIptvConfigSyncService);
    private readonly catalogSync = inject(SmartViewCatalogSyncService);
    private readonly contentPermissions = inject(
        SmartViewContentPermissionsService
    );
    private authenticatedBooted = false;
    private displayModeResizeListener: (() => void) | null = null;
    private visibilitySyncBound = false;
    private pendingCatalogPrepTimer: ReturnType<typeof setInterval> | null =
        null;
    private activeCatalogPollTimer: ReturnType<typeof setInterval> | null =
        null;
    get mountWindowControls() {
        return (
            this.runtime.usesCustomWindowControls &&
            !this.settingsStore.hideWindowControls?.()
        );
    }
    private actions$ = inject(Actions);
    private readonly dateLocales = inject(AppDateLocaleService);
    private router = inject(Router);
    private store = inject(Store);
    private translate = inject(TranslateService);
    private settingsService = inject(SettingsService);
    private settingsStore = inject(SettingsStore);
    private readonly epgSources = inject(EpgSourceSettingsService);
    private playbackKeepAwake = inject(PlaybackKeepAwakeService);
    private readonly parentalLock = inject(ParentalLockService);
    private readonly parentalLockEnforcement = inject(
        ParentalLockEnforcementService
    );
    private playlistOpenRequests = inject(PlaylistOpenRequestService);
    private runtime = inject(RuntimeCapabilitiesService);
    private readonly injector = inject(Injector);
    private readonly workspaceShellActions = inject(WORKSPACE_SHELL_ACTIONS);
    private readonly contextDrawer = inject(WorkspaceShellContextDrawerService);

    /** Default language as fallback */
    private readonly DEFAULT_LANG = Language.ENGLISH;

    constructor() {
        startAppMenuActions();
        syncDocumentLanguage();

        document.documentElement.classList.toggle(
            'electron',
            this.runtime.isElectron
        );

        // Playlist files the OS asked us to open (command line argument, file
        // association, macOS `open-file`) are resolved in the main process and
        // queued there until the renderer subscribes. Start listening as early
        // as possible so a first-launch file is not delayed behind app init.
        this.playlistOpenRequests.start();

        // Keep the display awake while a built-in player is playing video
        // (Electron powerSaveBlocker / PWA Screen Wake Lock, issue #1095).
        this.playbackKeepAwake.start();

        // Parental lock: load the PIN hash and lock store, then keep the
        // in-memory catalogs in step with lock/unlock (issue #285).
        void this.parentalLock.initialize();
        this.parentalLockEnforcement.start();

        effect(() => {
            const size = this.settingsStore.coverSize?.() ?? 'medium';
            document.documentElement.dataset.coverSize = size;
        });

        effect(() => {
            const userMode = normalizeDisplayMode(
                this.settingsStore.displayMode?.()
            );
            const ownerMode = this.contentPermissions.ownerDisplayMode();
            const mode =
                userMode === 'original' && ownerMode
                    ? normalizeDisplayMode(ownerMode)
                    : userMode;
            this.applyDisplayMode(mode);
            this.syncDisplayModeResizeListener(mode);
        });

        effect(() => {
            const authorized = this.smartViewAuth.unlocked();
            const bridge = (
                window as unknown as {
                    TvShell?: { postMessage(message: string): void };
                }
            ).TvShell;
            if (typeof bridge?.postMessage === 'function') {
                try {
                    bridge.postMessage(
                        JSON.stringify(['setSmartViewAuthorized', authorized])
                    );
                } catch {
                    // Bridge may be unavailable during teardown.
                }
            }
            if (authorized && !this.authenticatedBooted) {
                this.authenticatedBooted = true;
                this.startAuthenticatedApp();
            }
        });

        // Mount with the first render, but keep the strip and its space hidden
        // until the read settles. Updating the body synchronously avoids a
        // second Angular render for the default (visible) preference.
        if (this.runtime.usesCustomWindowControls) {
            watchState(this.settingsStore, () => {
                document.body.classList.toggle(
                    'frameless-platform',
                    this.settingsStore.showWindowControls()
                );
            });
        }

        if (this.runtime.isElectron) {
            document.addEventListener('keydown', (event) => {
                if (event.ctrlKey || event.metaKey) {
                    // While the phone context drawer is modal, workspace
                    // shortcuts must not navigate away behind it — same gate
                    // as Ctrl/Cmd+F, Ctrl/Cmd+K, and the shortcuts dialog.
                    if (this.contextDrawer.isOpen()) {
                        return;
                    }
                    if (event.key === 'r') {
                        event.preventDefault();
                        this.workspaceShellActions.openGlobalRecent();
                    }
                }
            });
        }
    }

    ngOnInit() {
        this.translate.setDefaultLang(this.DEFAULT_LANG);
        this.initSettings();
        void this.smartViewAuth.initialize().then(() => {
            if (!this.smartViewAuth.unlocked()) {
                void this.catalogSync.runPendingCatalogPrep();
                if (!this.pendingCatalogPrepTimer) {
                    this.pendingCatalogPrepTimer = setInterval(() => {
                        if (document.hidden || this.smartViewAuth.unlocked()) {
                            return;
                        }
                        void this.catalogSync.runPendingCatalogPrep();
                    }, 20_000);
                }
            }
        });
        if (this.smartViewAuth.unlocked() && !this.authenticatedBooted) {
            this.authenticatedBooted = true;
            this.startAuthenticatedApp();
        }
    }

    private startAuthenticatedApp(): void {
        if (this.pendingCatalogPrepTimer) {
            clearInterval(this.pendingCatalogPrepTimer);
            this.pendingCatalogPrepTimer = null;
        }
        this.triggerAutoUpdatePlaylists();
        this.store.dispatch(PlaylistActions.loadPlaylists());
        void this.contentPermissions
            .hydrateCachedPolicy()
            .then(() => this.contentPermissions.syncPermissions())
            .then(() => this.iptvConfigSync.syncIfAuthorized())
            .then(() => this.catalogSync.fulfillPendingRequests());
        if (!this.visibilitySyncBound) {
            this.visibilitySyncBound = true;
            document.addEventListener('visibilitychange', () => {
                if (!document.hidden && this.smartViewAuth.unlocked()) {
                    void this.contentPermissions
                        .syncPermissions()
                        .then(() => this.catalogSync.fulfillPendingRequests());
                } else if (!document.hidden && !this.smartViewAuth.unlocked()) {
                    void this.catalogSync.runPendingCatalogPrep();
                }
            });
        }
        if (!this.activeCatalogPollTimer) {
            this.activeCatalogPollTimer = setInterval(() => {
                if (document.hidden || !this.smartViewAuth.unlocked()) return;
                void this.contentPermissions
                    .syncPermissions()
                    .then(() => this.catalogSync.fulfillPendingRequests());
            }, 30_000);
        }
    }

    private applyDisplayMode(rawMode: unknown): void {
        const mode = normalizeDisplayMode(rawMode);
        const root = document.documentElement;
        if (mode === 'original') {
            delete root.dataset.displayMode;
            delete root.dataset.resolvedDisplayMode;
        } else {
            const resolved = resolveDisplayMode(mode, {
                viewportWidth: window.innerWidth || 0,
                viewportHeight: window.innerHeight || 0,
                hasCoarsePointer: Boolean(
                    window.matchMedia?.('(pointer: coarse)').matches
                ),
                hasHoverPointer: Boolean(
                    window.matchMedia?.('(hover: hover)').matches
                ),
                isTvShell:
                    root.classList.contains('tv-shell') ||
                    root.classList.contains('android-tv-shell'),
            });
            root.dataset.displayMode = mode;
            root.dataset.resolvedDisplayMode = resolved;
        }
        const bridge = (
            window as unknown as {
                TvShell?: { postMessage(message: string): void };
            }
        ).TvShell;
        if (typeof bridge?.postMessage === 'function') {
            try {
                bridge.postMessage(JSON.stringify(['setDisplayMode', mode]));
            } catch {
                // Bridge may be unavailable during teardown.
            }
        }
    }

    private syncDisplayModeResizeListener(mode: string): void {
        if (this.displayModeResizeListener) {
            window.removeEventListener(
                'resize',
                this.displayModeResizeListener
            );
            this.displayModeResizeListener = null;
        }
        if (mode !== 'auto-landscape') return;
        const listener = () => {
            // Do not abruptly change layout during active fullscreen video playback.
            if (document.fullscreenElement) return;
            this.applyDisplayMode('auto-landscape');
        };
        this.displayModeResizeListener = listener;
        window.addEventListener('resize', listener, { passive: true });
    }

    /**
     * Reads the settings object from local storage and initializes the
     * application based on them
     */
    initSettings(): void {
        this.settingsService
            .getValueFromLocalStorage<Settings>(STORE_KEY.Settings)
            .subscribe((settings: Settings) => {
                if (settings && Object.keys(settings).length > 0) {
                    // No need to send settings to Electron on init
                    // Settings are stored in IndexedDB and loaded by the settings store
                    // Only specific Electron settings (MPV/VLC paths) are sent when changed in settings component

                    const resolvedLang = normalizeAppLanguage(
                        settings.language
                    );
                    // The switch re-renders every date with the new locale;
                    // its data is a lazy chunk that must be registered first.
                    void this.dateLocales.use(resolvedLang);
                    if (this.runtime.supportsEpgImport)
                        void this.fetchStaleEpgData();

                    // System resolves through the saved pair.
                    this.settingsService.changeSystemThemes(
                        settings.systemLightTheme,
                        settings.systemDarkTheme
                    );
                    if (settings.theme) {
                        this.settingsService.changeTheme(settings.theme);
                    } else {
                        this.detectDarkMode();
                    }
                    void this.settingsService.changeThemeAccent(
                        settings.themeAccent
                    );
                } else {
                    this.detectDarkMode();
                }
            });
    }

    /**
     * Applies the operating system color scheme when no explicit theme is set
     */
    detectDarkMode(): void {
        this.settingsService.changeTheme(Theme.SystemTheme);
    }

    /**
     * Navigate to the specified route
     * @param route route to navigate to
     */
    navigateToRoute(route: string) {
        this.router.navigateByUrl(route);
    }

    private async fetchStaleEpgData(): Promise<void> {
        await this.settingsStore.loadSettings();
        const urls = this.settingsStore.epgUrl();
        if (!urls.length) return;

        const revision = this.epgSources.revision();
        const { refreshStartupEpg } =
            await import('./services/startup-epg-refresh');
        await refreshStartupEpg(this.injector, urls, revision);
    }

    /**
     * Triggers auto-update for playlists that have autoRefresh enabled
     */
    private triggerAutoUpdatePlaylists(): void {
        this.actions$
            .pipe(
                ofType(PlaylistActions.loadPlaylistsSuccess),
                take(1) // Only trigger once on app startup
            )
            .subscribe(() => {
                const playlists = this.store.selectSignal(
                    selectAllPlaylistsMeta
                )();
                if (
                    !playlists.some((playlist) => playlist.autoRefresh === true)
                )
                    return;
                void import('./services/startup-playlist-refresh')
                    .then(({ refreshStartupPlaylists }) =>
                        refreshStartupPlaylists(this.injector, playlists)
                    )
                    .catch((error: unknown) =>
                        logger.error(
                            'Could not refresh sources on startup.',
                            error
                        )
                    );
            });
    }
}
