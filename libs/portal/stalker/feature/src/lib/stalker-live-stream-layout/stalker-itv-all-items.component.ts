import {
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    ElementRef,
    input,
    inject,
    linkedSignal,
    output,
    viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { StateViewComponent } from '@iptvnator/ui/state';
import { TranslatePipe } from '@ngx-translate/core';
import { InfiniteScrollDirective } from '@iptvnator/portal/shared/ui';
import {
    StalkerItvChannel,
    StalkerItvLoadProgress,
} from '@iptvnator/portal/stalker/data-access';
import { EpgProgram, foldSearchText } from '@iptvnator/shared/interfaces';
import {
    ChannelListItemComponent,
    ChannelListSkeletonComponent,
} from '@iptvnator/ui/components';
import { SettingsStore } from '@iptvnator/services';

/** Initial render window and per-`loadMore` growth over the cached list. */
const RENDER_CHUNK = 50;

/**
 * "All channels" list shown in the Live TV main area before a category is
 * selected. Live TV is always displayed in list view; Movie and Series poster
 * grids remain unchanged.
 */
@Component({
    selector: 'app-stalker-itv-all-items',
    imports: [
        InfiniteScrollDirective,
        MatProgressSpinnerModule,
        TranslatePipe,
        MatButtonModule,
        MatIcon,
        MatTooltip,
        ChannelListItemComponent,
        ChannelListSkeletonComponent,
        StateViewComponent,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './stalker-itv-all-items.component.html',
    styleUrl: './stalker-itv-all-items.component.scss',
})
export class StalkerItvAllItemsComponent {
    protected readonly settingsStore = inject(SettingsStore);
    readonly channels = input<StalkerItvChannel[]>([]);
    readonly loading = input(false);
    readonly progress = input<StalkerItvLoadProgress | null>(null);
    readonly searchTerm = input('');
    readonly sidebarCollapsed = input(false);
    /** The categories rail is folded and this header carries the way back. */
    readonly categoriesFolded = input(false);
    readonly showEpg = input(false);
    readonly epgLoading = input(false);
    readonly epgPrograms = input<ReadonlyMap<string | number, EpgProgram>>(
        new Map()
    );
    readonly epgProgress = input<ReadonlyMap<string | number, number>>(
        new Map()
    );

    readonly channelActivated = output<StalkerItvChannel>();
    readonly restorePanels = output<void>();
    readonly showCategories = output<void>();
    readonly visibleChannelsChanged = output<StalkerItvChannel[]>();
    readonly previewRefreshRequested = output<void>();
    readonly restoreButton = viewChild('restoreButton', {
        read: ElementRef<HTMLButtonElement>,
    });
    readonly showCategoriesButton = viewChild('showCategoriesButton', {
        read: ElementRef<HTMLButtonElement>,
    });

    constructor() {
        effect(() => this.visibleChannelsChanged.emit(this.visibleChannels()));
    }

    /** Resets to the first chunk whenever the source list or search changes. */
    readonly renderLimit = linkedSignal({
        source: () => ({
            term: this.searchTerm(),
            channelCount: this.channels().length,
        }),
        computation: () => RENDER_CHUNK,
    });

    readonly filteredChannels = computed(() => {
        const term = foldSearchText(this.searchTerm().trim());
        const channels = this.channels();
        if (!term) {
            return channels;
        }

        return channels.filter((channel) =>
            foldSearchText(
                `${channel.o_name ?? ''} ${channel.name ?? ''}`
            ).includes(term)
        );
    });

    readonly hasMoreItems = computed(
        () => this.filteredChannels().length > this.renderLimit()
    );

    readonly visibleChannels = computed(() =>
        this.filteredChannels().slice(0, this.renderLimit())
    );

    loadMore(): void {
        if (!this.hasMoreItems()) {
            return;
        }

        this.renderLimit.update((limit) => limit + RENDER_CHUNK);
    }

    onChannelClicked(channel: StalkerItvChannel): void {
        if (!this.settingsStore.openStreamOnDoubleClick())
            this.channelActivated.emit(channel);
    }
}
