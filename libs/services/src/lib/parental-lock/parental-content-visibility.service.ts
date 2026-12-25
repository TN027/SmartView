import { Injectable, signal } from '@angular/core';

export type ParentalContentKind = 'live' | 'vod' | 'series';

type HiddenItemsStore = Record<
    string,
    Partial<Record<ParentalContentKind, string[]>>
>;

const STORAGE_KEY = 'smartview_parental_hidden_items_v1';

/**
 * Persists individual hidden (unselected) Live TV channels, Movies, and Series
 * per playlist so Parental Controls can manage both categories and individual
 * items completely locally — without touching Cloudflare or playback engines.
 */
@Injectable({ providedIn: 'root' })
export class ParentalContentVisibilityService {
    private readonly store = signal<HiddenItemsStore>(this.load());
    readonly version = signal(0);

    getHiddenIds(playlistId: string, kind: ParentalContentKind): string[] {
        return this.store()[playlistId]?.[kind] ?? [];
    }

    isItemHidden(
        playlistId: string,
        kind: ParentalContentKind,
        itemId: string | number | null | undefined
    ): boolean {
        if (!playlistId || itemId === null || itemId === undefined) return false;
        const list = this.store()[playlistId]?.[kind];
        return Array.isArray(list) && list.includes(String(itemId));
    }

    hiddenCount(playlistId: string, kind: ParentalContentKind): number {
        return this.getHiddenIds(playlistId, kind).length;
    }

    setItemHidden(
        playlistId: string,
        kind: ParentalContentKind,
        itemId: string | number,
        hidden: boolean
    ): void {
        this.setManyItemsHidden(playlistId, kind, [String(itemId)], hidden);
    }

    setManyItemsHidden(
        playlistId: string,
        kind: ParentalContentKind,
        itemIds: readonly string[],
        hidden: boolean
    ): void {
        if (!playlistId || itemIds.length === 0) return;
        const current = this.store();
        const prevList = current[playlistId]?.[kind] ?? [];
        const set = new Set(prevList);
        let changed = false;
        for (const raw of itemIds) {
            const id = String(raw);
            if (!id) continue;
            if (hidden && !set.has(id)) {
                set.add(id);
                changed = true;
            } else if (!hidden && set.has(id)) {
                set.delete(id);
                changed = true;
            }
        }
        if (!changed) return;
        const nextEntry: Partial<Record<ParentalContentKind, string[]>> = {
            ...(current[playlistId] ?? {}),
            [kind]: [...set],
        };
        if (nextEntry[kind]?.length === 0) {
            delete nextEntry[kind];
        }
        const next: HiddenItemsStore = { ...current };
        if (Object.keys(nextEntry).length === 0) {
            delete next[playlistId];
        } else {
            next[playlistId] = nextEntry;
        }
        this.store.set(next);
        this.persist(next);
        this.version.update((v) => v + 1);
    }

    private load(): HiddenItemsStore {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object'
                ? (parsed as HiddenItemsStore)
                : {};
        } catch {
            return {};
        }
    }

    private persist(value: HiddenItemsStore): void {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
        } catch {
            // Storage may be unavailable or full in restricted environments.
        }
    }
}
