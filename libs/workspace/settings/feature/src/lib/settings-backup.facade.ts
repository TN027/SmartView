import {
    isAndroidShellRuntime,
    historyProfileUsed,
    loadHistoryRuntime,
    favoritesProfileUsed,
    loadFavoritesRuntime,
    activityEnabled,
    loadActivityRuntime,
} from '@iptvnator/workspace/runtime/data-access';
import {
    afterNextRender,
    computed,
    DestroyRef,
    EnvironmentInjector,
    inject,
    Injectable,
    Injector,
    signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, take } from 'rxjs';
import { Store } from '@ngrx/store';
import {
    PlaylistActions,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import { XtreamStore } from '@iptvnator/portal/xtream/data-access/store';
import { RuntimeCapabilitiesService } from '@iptvnator/services';
import {
    PlaylistBackupImportSummary,
    PlaylistBackupService,
} from '@iptvnator/services/playlist-backup';
import { SettingsSnackbarService } from './settings-snackbar.service';

@Injectable()
export class SettingsBackupFacade {
    private readonly environment = inject(EnvironmentInjector);
    private readonly playlistBackupService = inject(PlaylistBackupService);
    private readonly runtime = inject(RuntimeCapabilitiesService);
    private readonly settingsSnackbar = inject(SettingsSnackbarService);
    private readonly store = inject(Store);
    private readonly injector = inject(Injector);
    private readonly destroyRef = inject(DestroyRef);

    readonly isExportingData = signal(false);
    /** Android can pick a backup for import but has no save-file bridge. */
    readonly supportsExport = !isAndroidShellRuntime();
    readonly isImportingData = signal(false);
    private readonly isChoosingFile = signal(false);
    readonly isBusy = computed(
        () =>
            this.isExportingData() ||
            this.isImportingData() ||
            this.isChoosingFile()
    );
    readonly importSummary = signal<PlaylistBackupImportSummary | null>(null);
    readonly importFailed = signal(false);

    async exportData(_waitForUiFeedbackFrame: () => Promise<void>) {
        // Mandatory owner-managed-only mode: exporting IPTV credentials/backups is disabled.
        return;
    }

    importData(_onImported: () => void): void {
        // Mandatory owner-managed-only mode: importing source backups is disabled.
        return;
    }

    private restoreFocus(target: HTMLElement | null): void {
        this.store
            .select(selectPlaylistsLoadingFlag)
            .pipe(filter(Boolean), take(1), takeUntilDestroyed(this.destroyRef))
            .subscribe(() => {
                // Reloading the library hides the router outlet until sources are
                // ready. The trigger must be visible in the completed render.
                afterNextRender(
                    () => {
                        if (
                            target?.isConnected &&
                            document.activeElement === document.body
                        ) {
                            target.focus();
                        }
                    },
                    { injector: this.injector }
                );
            });
    }

    private downloadBackupInBrowser(
        defaultFileName: string,
        json: string
    ): void {
        const blob = new Blob([json], {
            type: 'application/json',
        });
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = defaultFileName;
        link.click();
        window.URL.revokeObjectURL(url);
    }
}
