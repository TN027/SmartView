import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { StalkerItvChannel } from '@iptvnator/portal/stalker/data-access';
import { StalkerItvAllItemsComponent } from './stalker-itv-all-items.component';
import { SettingsStore } from '@iptvnator/services';

function buildChannels(count: number): StalkerItvChannel[] {
    return Array.from({ length: count }, (_, index) => ({
        id: `ch-${index}`,
        cmd: `ffrt4://itv/${index}`,
        name: index === count - 1 ? 'Needle TV' : `Channel ${index}`,
        o_name: index === count - 1 ? 'Needle TV' : `Channel ${index}`,
        logo: `logo-${index}.png`,
        is_series: null,
    }));
}

describe('StalkerItvAllItemsComponent', () => {
    let fixture: ComponentFixture<StalkerItvAllItemsComponent>;
    let component: StalkerItvAllItemsComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [StalkerItvAllItemsComponent, TranslateModule.forRoot()],
        }).compileComponents();

        fixture = TestBed.createComponent(StalkerItvAllItemsComponent);
        component = fixture.componentInstance;
    });

    it('always renders Live TV channels in list view without a grid toggle', () => {
        fixture.componentRef.setInput('channels', buildChannels(5));
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('.view-toggle')).toBeNull();
        expect(fixture.nativeElement.querySelector('app-grid-list')).toBeNull();
        expect(
            fixture.nativeElement.querySelectorAll('app-channel-list-item')
        ).toHaveLength(5);
    });

    it('keeps double-click mode in the list until explicit pointer or keyboard activation', () => {
        jest.spyOn(
            TestBed.inject(SettingsStore),
            'openStreamOnDoubleClick'
        ).mockReturnValue(true);
        const activate = jest.fn();
        component.channelActivated.subscribe(activate);
        fixture.componentRef.setInput('channels', buildChannels(1));
        fixture.detectChanges();
        const row = fixture.nativeElement.querySelector(
            '.channel-list-item'
        ) as HTMLElement;
        row.dispatchEvent(
            new MouseEvent('click', { bubbles: true, detail: 1 })
        );
        expect(activate).not.toHaveBeenCalled();
        row.dispatchEvent(
            new MouseEvent('dblclick', { bubbles: true, detail: 2 })
        );
        expect(activate).toHaveBeenCalledTimes(1);
        (row.querySelector('.channel-content') as HTMLButtonElement).click();
        expect(activate).toHaveBeenCalledTimes(2);
    });

    it('shows EPG in list view and hides it when disabled', () => {
        const program = {
            start: '2026-11-02T19:00:00Z',
            stop: '2026-11-02T20:00:00Z',
            channel: 'ch-0',
            title: 'Evening news',
            desc: null,
            category: null,
        };
        fixture.componentRef.setInput('channels', buildChannels(1));
        fixture.componentRef.setInput('showEpg', true);
        fixture.componentRef.setInput(
            'epgPrograms',
            new Map([['ch-0', program]])
        );
        fixture.componentRef.setInput('epgProgress', new Map([['ch-0', 35]]));
        fixture.detectChanges();
        expect(
            fixture.nativeElement.querySelector('.epg-title')?.textContent
        ).toContain('Evening news');
        fixture.componentRef.setInput('showEpg', false);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.epg-title')).toBeNull();
    });

    it('places panel restoration in the overview header and emits the rendered window', () => {
        const restore = jest.fn();
        const visible = jest.fn();
        component.restorePanels.subscribe(restore);
        component.visibleChannelsChanged.subscribe(visible);
        fixture.componentRef.setInput('channels', buildChannels(120));
        fixture.componentRef.setInput('sidebarCollapsed', true);
        fixture.detectChanges();

        const button = fixture.nativeElement.querySelector(
            '.category-content-header .overview-restore'
        ) as HTMLButtonElement;
        expect(button).not.toBeNull();
        button.click();
        expect(restore).toHaveBeenCalledTimes(1);
        expect(visible).toHaveBeenLastCalledWith(
            buildChannels(120).slice(0, 50)
        );
    });

    it('shows the way back to the categories rail only while it is folded', () => {
        const show = jest.fn();
        component.showCategories.subscribe(show);
        fixture.componentRef.setInput('channels', buildChannels(2));
        fixture.detectChanges();
        const selector =
            '.category-content-header [data-test-id="live-show-categories"]';
        expect(fixture.nativeElement.querySelector(selector)).toBeNull();

        fixture.componentRef.setInput('categoriesFolded', true);
        fixture.detectChanges();
        (
            fixture.nativeElement.querySelector(selector) as HTMLButtonElement
        ).click();

        expect(show).toHaveBeenCalledTimes(1);
        expect(component.showCategoriesButton()).toBeDefined();
    });

    it('uses row skeletons and a labelled busy state while loading', () => {
        fixture.componentRef.setInput('channels', []);
        fixture.componentRef.setInput('loading', true);
        fixture.componentRef.setInput('progress', { loaded: 140, total: 400 });
        fixture.detectChanges();
        expect(
            fixture.nativeElement.querySelector('app-channel-list-skeleton')
        ).not.toBeNull();
        expect(
            fixture.nativeElement.querySelector('[aria-busy="true"]')
        ).not.toBeNull();
        expect(
            fixture.nativeElement
                .querySelector('.all-items-progress')
                ?.textContent?.replace(/\s+/g, '')
        ).toContain('140/400');
    });

    it('renders the first window of channels and grows with loadMore', () => {
        fixture.componentRef.setInput('channels', buildChannels(120));
        fixture.detectChanges();

        expect(component.visibleChannels()).toHaveLength(50);
        expect(component.hasMoreItems()).toBe(true);
        component.loadMore();
        expect(component.visibleChannels()).toHaveLength(100);
        component.loadMore();
        expect(component.visibleChannels()).toHaveLength(120);
        expect(component.hasMoreItems()).toBe(false);
    });

    it('filters by search term across all channels and resets window', () => {
        fixture.componentRef.setInput('channels', buildChannels(120));
        fixture.detectChanges();
        component.loadMore();
        fixture.componentRef.setInput('searchTerm', 'needle');
        fixture.detectChanges();

        expect(component.renderLimit()).toBe(50);
        expect(component.visibleChannels().map((item) => item.name)).toEqual([
            'Needle TV',
        ]);
    });

    it('emits channelActivated when a channel row is clicked', () => {
        const activated = jest.fn();
        fixture.componentRef.setInput('channels', buildChannels(3));
        component.channelActivated.subscribe(activated);
        fixture.detectChanges();

        (
            fixture.nativeElement.querySelector('.channel-content') as HTMLElement
        ).click();

        expect(activated).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'ch-0' })
        );
    });
});
