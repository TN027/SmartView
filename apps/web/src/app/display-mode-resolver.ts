import {
    DisplayMode,
    normalizeDisplayMode,
} from '@iptvnator/shared/interfaces';

export type ResolvedDisplayMode =
    | 'original'
    | 'phone-landscape'
    | 'tablet-landscape'
    | 'tv';

export interface DisplayModeEnvironment {
    viewportWidth: number;
    viewportHeight: number;
    hasCoarsePointer: boolean;
    hasHoverPointer: boolean;
    isTvShell: boolean;
}

/**
 * Resolves an optional SmartView DisplayMode into a concrete wide-screen
 * landscape layout mode using viewport geometry and input capabilities
 * (never device model names or browser User-Agent strings alone).
 *
 * Returns `'original'` when mode is `'original'` so zero display-mode CSS
 * overrides apply and the existing application layout remains unchanged.
 */
export function resolveDisplayMode(
    rawMode: unknown,
    env: DisplayModeEnvironment
): ResolvedDisplayMode {
    const mode: DisplayMode = normalizeDisplayMode(rawMode);
    if (mode === 'original') {
        return 'original';
    }
    if (mode !== 'auto-landscape') {
        return mode;
    }

    if (env.isTvShell && !env.hasCoarsePointer) {
        return 'tv';
    }

    const width = Math.max(0, env.viewportWidth);
    const height = Math.max(0, env.viewportHeight);
    const shortSide = Math.min(width, height);
    const longSide = Math.max(width, height);

    if (env.hasCoarsePointer) {
        if (shortSide <= 540 || longSide <= 960) {
            return 'phone-landscape';
        }
        return 'tablet-landscape';
    }

    if (!env.hasHoverPointer || longSide >= 1600) {
        return 'tv';
    }
    return 'tablet-landscape';
}
