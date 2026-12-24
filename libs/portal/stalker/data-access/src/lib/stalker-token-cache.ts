import {
    normalizeStalkerMacAddress,
    type PlaylistMeta,
} from '@iptvnator/shared/interfaces';
import {
    normalizeStalkerSessionEndpoint,
    stalkerSessionFingerprint,
} from '@iptvnator/shared/interfaces/stalker-session';
import type { StalkerWatchdogProfileTiming } from './stalker-watchdog.controller';

function normalizedMac(playlist: PlaylistMeta): string | undefined {
    return (
        normalizeStalkerMacAddress(playlist.macAddress) ?? playlist.macAddress
    );
}

export function stalkerPortalKey(playlist: PlaylistMeta): string {
    return JSON.stringify([
        normalizeStalkerSessionEndpoint(playlist.portalUrl),
        normalizedMac(playlist),
    ]);
}

export function runtimeSessionFingerprint(playlist: PlaylistMeta): string {
    return JSON.stringify([
        stalkerSessionFingerprint(playlist),
        playlist.macAddress,
    ]);
}

export interface StalkerSharedSession {
    token: string;
    timing?: StalkerWatchdogProfileTiming;
}

interface StalkerPendingAuth {
    promise: Promise<StalkerSharedSession>;
    playlistId: string;
    identityFingerprint: string;
}

/**
 * Cache sessions by fingerprint within each portal and MAC, while reserving
 * only one authentication slot for the portal and MAC.
 */
export class StalkerTokenCache {
    private readonly tokens = new Map<
        string,
        Map<string, StalkerSharedSession>
    >();
    private readonly retiredTokens = new Map<string, Set<string>>();
    private readonly pending = new Map<string, StalkerPendingAuth>();
    private readonly playlists = new Map<
        string,
        { portalKey: string; fingerprint: string }
    >();
    private readonly authenticationConfigurations = new Map<string, string>();

    bind(playlistId: string, portalKey: string, fingerprint: string): void {
        this.playlists.set(playlistId, { portalKey, fingerprint });
    }

    /** Playback callers can look up the last session used by their row. */
    getForPlaylist(playlistId: string): string | null {
        const binding = this.playlists.get(playlistId);
        return binding
            ? (this.get(binding.portalKey, binding.fingerprint)?.token ?? null)
            : null;
    }

    forgetPlaylist(playlistId: string): void {
        this.playlists.delete(playlistId);
        this.authenticationConfigurations.delete(playlistId);
    }

    set(
        portalKey: string,
        session: StalkerSharedSession,
        sessionFingerprint: string
    ): StalkerSharedSession {
        let sessions = this.tokens.get(portalKey);
        if (!sessions) {
            sessions = new Map();
            this.tokens.set(portalKey, sessions);
        }
        sessions.set(sessionFingerprint, session);
        return session;
    }

    clear(portalKey: string, fingerprint: string): void {
        const sessions = this.tokens.get(portalKey);
        sessions?.delete(fingerprint);
        if (sessions?.size === 0) {
            this.tokens.delete(portalKey);
        }
    }

    /**
     * The cached session when it was negotiated for this exact identity.
     */
    get(portalKey: string, fingerprint: string): StalkerSharedSession | null {
        return this.tokens.get(portalKey)?.get(fingerprint) ?? null;
    }

    private retiredKey(portalKey: string, fingerprint: string): string {
        return JSON.stringify([portalKey, fingerprint]);
    }

    isRetired(
        portalKey: string,
        fingerprint: string,
        token: string | undefined
    ): boolean {
        if (!token) return false;
        return (
            this.retiredTokens
                .get(this.retiredKey(portalKey, fingerprint))
                ?.has(token) ?? false
        );
    }

    clearRetired(portalKey: string, fingerprint: string): void {
        this.retiredTokens.delete(this.retiredKey(portalKey, fingerprint));
    }

    /**
     * Clears the cached token only while it is still the one that just
     * failed, and remembers it as retired so a retry never re-presents the
     * same dead token loaded back from persistent storage.
     */
    retireFailed(playlist: PlaylistMeta, failedToken: string | null): void {
        const portalKey = stalkerPortalKey(playlist);
        const fingerprint = runtimeSessionFingerprint(playlist);
        if (failedToken) {
            const key = this.retiredKey(portalKey, fingerprint);
            let retired = this.retiredTokens.get(key);
            if (!retired) {
                retired = new Set();
                this.retiredTokens.set(key, retired);
            }
            if (retired.size >= 16) {
                const oldest = retired.values().next().value;
                if (oldest !== undefined) retired.delete(oldest);
            }
            retired.add(failedToken);
        }
        if (
            failedToken &&
            this.get(portalKey, fingerprint)?.token === failedToken
        ) {
            this.clear(portalKey, fingerprint);
        }
    }

    getPending(portalKey: string): StalkerPendingAuth | undefined {
        return this.pending.get(portalKey);
    }

    /** True while no newer authentication has started for this row. */
    isAuthenticationCurrent(
        playlistId: string,
        configurationFingerprint: string
    ): boolean {
        return (
            this.authenticationConfigurations.get(playlistId) ===
            configurationFingerprint
        );
    }

    /** Publishes the slot before authentication can touch the portal. */
    authenticate<T extends StalkerSharedSession>(
        portalKey: string,
        playlistId: string,
        identityFingerprint: string,
        run: () => Promise<T>,
        configurationFingerprint = identityFingerprint
    ): Promise<T> {
        this.authenticationConfigurations.set(
            playlistId,
            configurationFingerprint
        );
        this.clear(portalKey, identityFingerprint);
        let settle: (result: Promise<T>) => void = () => undefined;
        const promise = new Promise<T>((resolve) => {
            settle = resolve;
        }).finally(() => {
            this.pending.delete(portalKey);
        });
        this.pending.set(portalKey, {
            promise,
            playlistId,
            identityFingerprint,
        });
        settle((async () => run())());
        return promise;
    }
}
