import { ControlsVolume } from '../player-controls/controls-volume';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ParentalLockService } from '@iptvnator/services';
import { setActivePersonalScope } from '@iptvnator/services/profiles/active-scope';
import { AndroidTvPlayback } from './android-tv-playback';

@Component({ template: '' })
class RenderHost {}

function setup(waitForActivity?: () => Promise<void>) {
    const postMessage = vi.fn();
    const parentalLock = signal(false);
    TestBed.configureTestingModule({
        providers: [
            {
                provide: ParentalLockService,
                useValue: { enabled: parentalLock },
            },
        ],
    });
    const shell = { postMessage };
    const tvWindow = Object.assign(window, {
        TvShell: shell,
        iptvnatorAndroidPlaybackEnabled: true,
        iptvnatorAndroidScopedCheckpoints: true,
    });
    const events: string[] = [];
    const storedVolume = localStorage.getItem('volume');
    const storedAudibleVolume = localStorage.getItem('volume.lastAudible');
    const token = signal(Symbol());
    const reload = vi.fn(() => token.set(Symbol()));
    const onPosition = vi.fn(() => events.push('position'));
    const fixture = TestBed.createComponent(RenderHost);
    const playback = TestBed.runInInjectionContext(
        () =>
            new AndroidTvPlayback(
                () => 'synthetic-session',
                token,
                signal(1),
                (seconds) => events.push(`played:${seconds}`),
                onPosition,
                () => events.push('ended'),
                reload,
                waitForActivity
            )
    );

    const surface = document.createElement('div');
    const video = surface.appendChild(document.createElement('video'));
    video.muted = true;

    function open() {
        playback.open(
            {
                streamUrl: 'https://media.example.test/synthetic-episode.mkv',
                title: 'Synthetic episode',
                contentInfo: {
                    playlistId: 'synthetic-playlist',
                    contentXtreamId: 17,
                    contentType: 'episode',
                    seriesXtreamId: 3,
                    activitySessionId: 'synthetic-activity',
                    activityTitle: 'Synthetic private title',
                },
            },
            false,
            0,
            false,
            surface
        );
        fixture.detectChanges();
        const message = postMessage.mock.lastCall?.[0] as string;
        const [, id, request] = JSON.parse(message);
        expect(request.volume).toBe(0);
        expect(request.checkpoint).toEqual({
            profile: 'iptvnator',
            playlistId: 'synthetic-playlist',
            contentXtreamId: 17,
            contentType: 'episode',
            seriesXtreamId: 3,
            activitySessionId: 'synthetic-activity',
        });
        return id as string;
    }

    function reply(
        id: string,
        ended: boolean,
        playedMs = 9000,
        durationMs = 9000,
        failed = false
    ) {
        window.dispatchEvent(
            new CustomEvent('iptvnator:android-playback-result', {
                detail: {
                    id,
                    result: {
                        positionMs: 9000,
                        durationMs,
                        playedMs,
                        ended,
                        failed,
                    },
                },
            })
        );
    }

    const clear = () => {
        Reflect.deleteProperty(tvWindow, 'TvShell');
        Reflect.deleteProperty(tvWindow, 'iptvnatorAndroidPlaybackEnabled');
        Reflect.deleteProperty(tvWindow, 'iptvnatorAndroidScopedCheckpoints');
        if (storedVolume === null) localStorage.removeItem('volume');
        else localStorage.setItem('volume', storedVolume);
        if (storedAudibleVolume === null)
            localStorage.removeItem('volume.lastAudible');
        else localStorage.setItem('volume.lastAudible', storedAudibleVolume);
    };
    return {
        clear,
        events,
        fixture,
        open,
        onPosition,
        parentalLock,
        playback,
        postMessage,
        reply,
        reload,
        surface,
        token,
        tvWindow,
    };
}

it('posts the native launch on a plain HTTP host', () => {
    const { clear, open } = setup();
    const descriptor = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
    Object.defineProperty(crypto, 'randomUUID', {
        configurable: true,
        value: undefined,
    });
    try {
        expect(open()).toMatch(/^[a-f0-9-]{36}$/);
    } finally {
        if (descriptor) Object.defineProperty(crypto, 'randomUUID', descriptor);
        else Reflect.deleteProperty(crypto, 'randomUUID');
        clear();
    }
});

it('keeps a Media3 failure scoped to the application that opened it', () => {
    const { clear, playback, open, reply, token } = setup();
    try {
        reply(open(), false, 0, 9000, true);
        expect(playback.failed()).toBe(true);
        token.set(Symbol());
        expect(playback.failed()).toBe(false);
    } finally {
        clear();
    }
});

it('cancels the posted native launch when retrying the web player', () => {
    const { clear, events, open, playback, postMessage, reply } = setup();
    try {
        const id = open();
        playback.returnToWeb();

        expect(postMessage).toHaveBeenLastCalledWith(
            JSON.stringify(['stopNative', id])
        );
        expect(playback.suspended()).toBe(false);
        reply(id, true);
        expect(events).toEqual([]);
    } finally {
        clear();
    }
});

it('keeps named-profile VOD on the web when the shell cannot retain checkpoint scope', () => {
    const { clear, fixture, playback, postMessage, surface } = setup();
    const request = {
        title: 'Synthetic movie',
        streamUrl: 'https://media.example.test/synthetic-movie.mp4',
        contentInfo: {
            playlistId: 'synthetic-source',
            contentXtreamId: 42,
            contentType: 'vod' as const,
        },
    };
    try {
        Reflect.deleteProperty(window, 'iptvnatorAndroidScopedCheckpoints');
        window.dispatchEvent(
            new Event('iptvnator:android-playback-availability')
        );
        expect(playback.canOpen(request)).toBe(true);
        setActivePersonalScope('profile:11111111-1111-4111-8111-111111111111');
        window.dispatchEvent(new Event('iptvnator-profile-switched'));
        expect(playback.canOpen(request)).toBe(false);
        playback.open(request, false, 0, false, surface);
        fixture.detectChanges();
        expect(postMessage).not.toHaveBeenCalled();
        expect(playback.suspended()).toBe(false);
    } finally {
        setActivePersonalScope('shared');
        clear();
    }
});

it.each([true, false])(
    'releases a posted native session on profile switch (pending: %s)',
    (waitingForResult) => {
        const { clear, events, open, playback, postMessage, reply } = setup();
        try {
            const id = open();
            if (!waitingForResult) reply(id, false);
            expect(playback.suspended()).toBe(true);
            expect(playback.pending()).toBe(waitingForResult);
            events.length = 0;
            postMessage.mockClear();
            setActivePersonalScope(
                'profile:11111111-1111-4111-8111-111111111111'
            );
            window.dispatchEvent(new Event('iptvnator-profile-switched'));
            expect(playback.pending()).toBe(false);
            expect(playback.suspended()).toBe(false);
            expect(
                postMessage.mock.calls.map(([message]) => JSON.parse(message))
            ).toEqual(waitingForResult ? [['finishNative', id]] : []);
            reply(id, true);
            expect(events).toEqual([]);
        } finally {
            setActivePersonalScope('shared');
            clear();
        }
    }
);

it('stops outgoing Default native playback on a shell without scoped-checkpoint support', () => {
    const { clear, events, open, playback, postMessage, reply } = setup();
    try {
        Reflect.deleteProperty(window, 'iptvnatorAndroidScopedCheckpoints');
        window.dispatchEvent(
            new Event('iptvnator:android-playback-availability')
        );
        const id = open();
        postMessage.mockClear();
        setActivePersonalScope('profile:11111111-1111-4111-8111-111111111111');
        window.dispatchEvent(new Event('iptvnator-profile-switched'));
        expect(JSON.parse(postMessage.mock.lastCall![0])).toEqual([
            'stopNative',
            id,
        ]);
        expect(playback.suspended()).toBe(false);
        reply(id, true);
        expect(events).toEqual([]);
    } finally {
        setActivePersonalScope('shared');
        clear();
    }
});

it('preserves a dispatched checkpoint when the owner effect retires before the event', () => {
    const {
        clear,
        events,
        fixture,
        open,
        playback,
        postMessage,
        reply,
        token,
    } = setup();
    try {
        const id = open();
        postMessage.mockClear();
        setActivePersonalScope('profile:11111111-1111-4111-8111-111111111111');
        token.set(Symbol());
        fixture.detectChanges();
        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(JSON.parse(postMessage.mock.lastCall![0])).toEqual([
            'finishNative',
            id,
        ]);
        expect(playback.suspended()).toBe(false);
        reply(id, true);
        expect(events).toEqual([]);
    } finally {
        setActivePersonalScope('shared');
        clear();
    }
});

it('reports only an owned natural end after recording the final position', () => {
    const { clear, events, open, reply, token } = setup();
    try {
        reply(open(), false, 100);
        expect(events).toEqual(['played:0.1', 'position']);

        const oldId = open();
        token.set(Symbol());
        reply(oldId, true);
        expect(events).toEqual(['played:0.1', 'position']);

        const id = open();
        reply(id, true);
        reply(id, true);
        expect(events).toEqual([
            'played:0.1',
            'position',
            'played:9',
            'position',
            'ended',
        ]);
    } finally {
        clear();
    }
});

it('uses half volume for Android unmute when no audible volume is known', () => {
    const { clear, open, postMessage, surface } = setup();
    try {
        localStorage.removeItem('volume.lastAudible');
        surface.querySelector('video')!.volume = 0;
        open();
        expect(JSON.parse(postMessage.mock.lastCall![0])[2].audibleVolume).toBe(
            0.5
        );
    } finally {
        clear();
    }
});

it('carries the previous audible volume through the native launch and the web remount', () => {
    const { clear, open, playback, postMessage, reply, surface } = setup();
    try {
        const apply = vi.fn();
        const controls = () =>
            new ControlsVolume({
                apply,
                flash: () => undefined,
                mutedLabel: () => 'Muted',
                openPopover: () => undefined,
                closePopover: () => undefined,
            });
        const priorControls = controls();
        priorControls.set(0.1);
        priorControls.toggleMute();
        surface.querySelector('video')!.volume = 0;
        const id = open();
        const [, , request] = JSON.parse(postMessage.mock.lastCall![0]);
        expect(request.audibleVolume).toBe(0.1);
        reply(id, false);
        playback.restoreWebVolume();
        expect(playback.webVolume()).toBe(0);

        const resumed = controls();
        resumed.toggleMute();
        expect(apply).toHaveBeenLastCalledWith(0.1);
    } finally {
        clear();
    }
});

it.each([
    '(format=m3u8-aapl)?token=synthetic',
    '(format=m3u8-aapl,filter=synthetic)',
    '(filter=synthetic,format=m3u8-aapl-v3)',
])('offers the HLS variant %s of a Smooth Streaming path', (suffix) => {
    const { clear, playback, fixture, postMessage, surface } = setup();
    try {
        const base = 'https://media.example.test/synthetic.ism/Manifest';
        expect(playback.canOpen({ streamUrl: base, title: 'Synthetic' })).toBe(
            false
        );
        expect(
            playback.canOpen({
                streamUrl: base.replace('.ism', '%2Eism'),
                title: 'Synthetic Smooth Streaming',
            })
        ).toBe(false);
        const request = {
            streamUrl: base + suffix,
            title: 'Synthetic HLS',
        };
        expect(playback.canOpen(request)).toBe(true);
        playback.open(request, true, 0, false, surface);
        fixture.detectChanges();
        expect(JSON.parse(postMessage.mock.lastCall![0])[2]).toMatchObject({
            hls: true,
        });
    } finally {
        clear();
    }
});

it.each(['.mpd', '%2Empd', '.mpd/', '%2Empd//'])(
    'rejects DASH path %s regardless of the extension hint',
    (suffix) => {
        const { clear, playback } = setup();
        try {
            expect(
                playback.canOpen({
                    streamUrl: `https://media.example.test/synthetic${suffix}?extension=m3u8`,
                    title: 'Synthetic DASH',
                })
            ).toBe(false);
        } finally {
            clear();
        }
    }
);

it('keeps mute on a second launch after the web video has unmounted', () => {
    const { clear, open, playback, reply, surface } = setup();
    try {
        reply(open(), false);
        surface.querySelector('video')?.remove();
        reply(open(), false);
        playback.restoreWebVolume();
        expect(playback.webVolume()).toBe(0);
        expect(localStorage.getItem('volume')).toBe('0');
    } finally {
        clear();
    }
});

it('reports a completed position with a separate replay point of zero', () => {
    const { clear, open, reply, onPosition } = setup();
    try {
        reply(open(), true);
        expect(onPosition).toHaveBeenCalledWith(
            expect.objectContaining({ currentTime: 9, checkpoint: true }),
            0
        );
    } finally {
        clear();
    }
});

it('uses the playhead as the resume point when VOD duration is unknown', () => {
    const { clear, open, reply, onPosition } = setup();
    try {
        reply(open(), false, 100, 0);
        expect(onPosition).toHaveBeenCalledWith(
            expect.objectContaining({
                currentTime: 9,
                duration: 0,
                checkpoint: true,
            }),
            9
        );
    } finally {
        clear();
    }
});

it('leaves malformed and credential-bearing URLs to the existing player', () => {
    const { clear, playback } = setup();
    try {
        for (const streamUrl of [
            'https://synthetic:synthetic@media.example.test/episode.mkv',
            'https://',
            'https://media.example.test/synthetic.ism/Manifest',
        ]) {
            expect(
                playback.canOpen({ streamUrl, title: 'Synthetic episode' })
            ).toBe(false);
        }
        expect(
            playback.canOpen({
                streamUrl: 'https://media.example.test/synthetic.mp4',
                title: 'Synthetic episode',
                requiresFreshStreamUrl: true,
            })
        ).toBe(true);
        expect(
            playback.canOpen({
                streamUrl: 'https://media.example.test/synthetic-movie.m3u8',
                title: 'Synthetic movie',
                requiresFreshStreamUrl: true,
                contentInfo: {
                    playlistId: 'synthetic-playlist',
                    contentXtreamId: 99,
                    contentType: 'vod',
                },
            })
        ).toBe(true);
        expect(
            playback.canOpen({
                streamUrl: 'https://media.example.test/synthetic-ep.m3u8',
                title: 'Synthetic episode',
                requiresFreshStreamUrl: true,
                contentInfo: {
                    playlistId: 'synthetic-playlist',
                    contentXtreamId: 17,
                    contentType: 'episode',
                    seriesXtreamId: 3,
                },
            })
        ).toBe(true);
    } finally {
        clear();
    }
});

it('keeps native Android playback enabled when parental controls are enabled', () => {
    const { clear, fixture, open, playback, postMessage, parentalLock } =
        setup();
    try {
        open();
        parentalLock.set(true);
        fixture.detectChanges();
        expect(postMessage).not.toHaveBeenCalledWith(
            expect.stringContaining('stopNative')
        );
        expect(
            playback.canOpen({
                streamUrl: 'https://media.example.test/synthetic.mp4',
                title: 'Synthetic episode',
            })
        ).toBe(true);
    } finally {
        clear();
    }
});

it('surfaces unavailable state instead of silently falling back to browser playback', () => {
    const { clear, open, playback, reload, reply, tvWindow } = setup();
    try {
        const id = open();
        expect(playback.suspended()).toBe(true);
        window.dispatchEvent(
            new CustomEvent('iptvnator:android-playback-result', {
                detail: { id, result: null },
            })
        );
        expect(playback.unavailable()).toBe(true);
        expect(reload).toHaveBeenCalledTimes(0);

        reply(open(), false);
        Reflect.deleteProperty(tvWindow, 'iptvnatorAndroidPlaybackEnabled');
        window.dispatchEvent(
            new Event('iptvnator:android-playback-availability')
        );
        expect(playback.isEnabled()).toBe(true);
        expect(reload).toHaveBeenCalledTimes(0);
    } finally {
        clear();
    }
});

it('carries provider headers and recovers if the native bridge throws', () => {
    const { clear, fixture, playback, postMessage, surface } = setup();
    try {
        postMessage.mockImplementation(() => {
            throw new Error('Synthetic bridge failure');
        });
        playback.open(
            {
                streamUrl: 'https://media.example.test/synthetic-live.m3u8',
                title: 'Synthetic live stream',
                headers: {
                    'User-Agent': 'Synthetic-Default',
                    Referer: 'https://example.test/default',
                },
                userAgent: 'Synthetic-Player',
                referer: 'https://example.test/player',
                origin: 'https://example.test',
            },
            true,
            0,
            false,
            surface
        );
        fixture.detectChanges();
        const [, , request] = JSON.parse(
            postMessage.mock.lastCall?.[0] as string
        );
        expect(request).toMatchObject({
            hls: true,
            headers: {
                'user-agent': 'Synthetic-Player',
                referer: 'https://example.test/player',
                origin: 'https://example.test',
            },
        });
        expect(playback.unavailable()).toBe(true);
    } finally {
        clear();
    }
});

it('opens a non-live Stalker-style HLS episode in Media3 with provider headers', () => {
    const { clear, fixture, playback, postMessage, surface } = setup();
    try {
        const episode = {
            streamUrl: 'https://media.example.test/series/ep-1.m3u8',
            title: 'Synthetic episode',
            requiresFreshStreamUrl: true,
            headers: {
                Cookie: 'mac=00:1A:79:00:00:01',
                Authorization: 'Bearer synthetic-token',
                'X-User-Agent': 'Model: MAG250; Link: WiFi',
            },
            userAgent: 'Mozilla/5.0 Synthetic-STB',
            referer: 'https://media.example.test',
            origin: 'https://media.example.test',
            contentInfo: {
                playlistId: 'synthetic-playlist',
                contentXtreamId: 21,
                contentType: 'episode' as const,
                seriesXtreamId: 5,
            },
        };
        expect(playback.canOpen(episode)).toBe(true);
        playback.open(episode, false, 42, false, surface);
        fixture.detectChanges();
        const [command, , request] = JSON.parse(
            postMessage.mock.lastCall?.[0] as string
        );
        expect(command).toBe('playNative');
        expect(request).toMatchObject({
            url: episode.streamUrl,
            hls: true,
            live: false,
            requiresFreshStreamUrl: true,
            startTime: 42,
            headers: {
                Cookie: 'mac=00:1A:79:00:00:01',
                Authorization: 'Bearer synthetic-token',
                'X-User-Agent': 'Model: MAG250; Link: WiFi',
                'user-agent': 'Mozilla/5.0 Synthetic-STB',
                referer: 'https://media.example.test',
                origin: 'https://media.example.test',
            },
        });
    } finally {
        clear();
    }
});

it('keeps the launch with the profile that opened it', () => {
    const { clear, fixture, playback, postMessage, surface } = setup();
    const scope = 'profile:00000000-0000-4000-8000-000000000001' as const;
    const launch = () =>
        playback.open(
            {
                streamUrl: 'https://media.example.test/synthetic-episode.mkv',
                title: 'Synthetic episode',
                contentInfo: {
                    playlistId: 'synthetic-playlist',
                    contentXtreamId: 17,
                    contentType: 'episode',
                },
            },
            false,
            0,
            false,
            surface
        );
    try {
        setActivePersonalScope(scope);
        launch();
        fixture.detectChanges();
        const [, , request] = JSON.parse(
            postMessage.mock.lastCall?.[0] as string
        );
        expect(request.checkpoint.personalScope).toBe(scope);
        playback.returnToWeb();
        postMessage.mockClear();

        // A switch between the launch and its deferred post cancels it.
        launch();
        setActivePersonalScope('shared');
        fixture.detectChanges();
        expect(postMessage.mock.calls.map(([m]) => JSON.parse(m)[0])).toEqual([
            'stopNative',
        ]);
        expect(playback.suspended()).toBe(false);
    } finally {
        setActivePersonalScope('shared');
        clear();
    }
});

it('releases a launch whose profile changes while it waits for activity', async () => {
    let begin!: () => void;
    const waiting = new Promise<void>((resolve) => (begin = resolve));
    const { clear, fixture, playback, postMessage, surface } = setup(
        () => waiting
    );
    try {
        playback.open(
            {
                streamUrl: 'https://media.example.test/synthetic-episode.mkv',
                title: 'Synthetic episode',
                contentInfo: {
                    playlistId: 'synthetic-playlist',
                    contentXtreamId: 17,
                    contentType: 'episode',
                    activitySessionId: 'synthetic-activity',
                },
            },
            false,
            0,
            false,
            surface
        );
        fixture.detectChanges();
        expect(playback.pending()).toBe(true);

        // The switch lands after the effect ran, while the post awaits activity.
        setActivePersonalScope('profile:00000000-0000-4000-8000-000000000001');
        begin();
        await new Promise((resolve) => setTimeout(resolve));

        expect(postMessage.mock.calls.map(([m]) => JSON.parse(m)[0])).toEqual([
            'stopNative',
        ]);
        expect(playback.pending()).toBe(false);
        expect(playback.suspended()).toBe(false);
    } finally {
        setActivePersonalScope('shared');
        clear();
    }
});

it('handles malformed percent-encoding in stream paths without crashing Media3 handoff', () => {
    const { clear, fixture, playback, postMessage, surface } = setup();
    try {
        const stream = {
            streamUrl: 'https://media.example.test/live/100%bad/stream',
            title: 'Synthetic malformed path',
            isLive: true,
            sourceKind: 'hls' as const,
        };
        playback.open(stream, true, 0, false, surface);
        fixture.detectChanges();
        const [command, , request] = JSON.parse(
            postMessage.mock.lastCall?.[0] as string
        );
        expect(command).toBe('playNative');
        expect(request.hls).toBe(true);
        expect(request.url).toBe(stream.streamUrl);
    } finally {
        clear();
    }
});

it('relaunches Media3 with preserved position when the native player requests a retry', () => {
    const { clear, fixture, playback, postMessage, surface } = setup();
    try {
        const stream = {
            streamUrl: 'https://media.example.test/synthetic-movie.mp4',
            title: 'Synthetic movie',
            isLive: false,
            contentInfo: {
                playlistId: 'synthetic-playlist',
                contentXtreamId: 42,
                contentType: 'vod' as const,
            },
        };
        playback.open(stream, false, 10, false, surface);
        fixture.detectChanges();
        const firstId = JSON.parse(postMessage.mock.lastCall?.[0] as string)[1];
        postMessage.mockClear();

        window.dispatchEvent(
            new CustomEvent('iptvnator:android-playback-result', {
                detail: {
                    id: firstId,
                    result: {
                        positionMs: 37_000,
                        durationMs: 120_000,
                        playedMs: 5_000,
                        started: true,
                        retryRequested: true,
                    },
                },
            })
        );
        fixture.detectChanges();

        const [command, secondId, request] = JSON.parse(
            postMessage.mock.lastCall?.[0] as string
        );
        expect(command).toBe('playNative');
        expect(secondId).not.toBe(firstId);
        expect(request.startTime).toBe(37);
        expect(request.url).toBe(stream.streamUrl);
    } finally {
        clear();
    }
});

it('bounds automatic fresh-link retries to prevent infinite loops', async () => {
    vi.useFakeTimers();
    const resolveFresh = vi.fn(async () => ({
        streamUrl: 'https://media.example.test/fresh-ep.m3u8',
        title: 'Fresh episode',
        isLive: false,
        requiresFreshStreamUrl: true,
        contentInfo: {
            playlistId: 'synthetic-playlist',
            contentXtreamId: 7,
            contentType: 'episode' as const,
        },
    }));
    const postMessage = vi.fn();
    TestBed.configureTestingModule({
        providers: [
            {
                provide: ParentalLockService,
                useValue: { enabled: signal(false) },
            },
        ],
    });
    const tvWindow = Object.assign(window, {
        TvShell: { postMessage },
        iptvnatorAndroidPlaybackEnabled: true,
        iptvnatorAndroidScopedCheckpoints: true,
    });
    const token = signal(Symbol());
    const fixture = TestBed.createComponent(RenderHost);
    const resolverObj = {
        available: () => true,
        resolve: resolveFresh,
    };
    const playback = TestBed.runInInjectionContext(
        () =>
            new AndroidTvPlayback(
                () => 'synthetic-retry-session',
                token,
                signal(1),
                vi.fn(),
                vi.fn(),
                vi.fn(),
                vi.fn(),
                undefined,
                {
                    resolver: () => resolverObj,
                    returnToWeb: vi.fn(),
                }
            )
    );
    const surface = document.createElement('div');
    try {
        playback.open(
            {
                streamUrl: 'https://media.example.test/stale-ep.m3u8',
                title: 'Stale episode',
                isLive: false,
                requiresFreshStreamUrl: true,
                contentInfo: {
                    playlistId: 'synthetic-playlist',
                    contentXtreamId: 7,
                    contentType: 'episode',
                },
            },
            false,
            12,
            false,
            surface
        );
        fixture.detectChanges();
        await Promise.resolve();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(10);
        const ids: string[] = [];
        const triggerFreshRetry = () => {
            const id = JSON.parse(postMessage.mock.lastCall?.[0] as string)[1];
            ids.push(id);
            window.dispatchEvent(
                new CustomEvent('iptvnator:android-playback-result', {
                    detail: {
                        id,
                        result: {
                            positionMs: 25_000,
                            durationMs: 120_000,
                            playedMs: 1_000,
                            started: true,
                            failed: false,
                            retryFreshLink: true,
                        },
                    },
                })
            );
        };
        // Retry 1 (1s backoff)
        triggerFreshRetry();
        await vi.advanceTimersByTimeAsync(1_100);
        fixture.detectChanges();
        await Promise.resolve();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(10);
        // Retry 2 (2.5s backoff)
        triggerFreshRetry();
        await vi.advanceTimersByTimeAsync(2_600);
        fixture.detectChanges();
        await Promise.resolve();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(10);
        // Third retry request must stop and surface failure instead of looping forever.
        triggerFreshRetry();
        expect(resolveFresh).toHaveBeenCalledTimes(3);
        expect(playback.failed()).toBe(true);
    } finally {
        vi.useRealTimers();
        Reflect.deleteProperty(tvWindow, 'TvShell');
        Reflect.deleteProperty(tvWindow, 'iptvnatorAndroidPlaybackEnabled');
        Reflect.deleteProperty(tvWindow, 'iptvnatorAndroidScopedCheckpoints');
    }
});
