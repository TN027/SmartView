import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

const platform = require(path.join(ROOT, 'runtime/tizen-platform.js'));
const { createController, classifyAvplayError, normalizeHttpUrl, formatTime } = require(
    path.join(ROOT, 'runtime/tizen-avplay.js')
);
const { createBridge, CHECKPOINT_KEY } = require(
    path.join(ROOT, 'runtime/tizen-tvshell-adapter.js')
);
const { createAdapter, LOCAL_BACKEND_URL, parseM3uPlaylist } = require(
    path.join(ROOT, 'runtime/tizen-network-adapter.js')
);

function createFakeStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        _map: map,
    };
}

function createFakeWindow() {
    const events = [];
    const listeners = new Map();
    return {
        events,
        innerWidth: 1920,
        innerHeight: 1080,
        localStorage: createFakeStorage(),
        CustomEvent: class CustomEvent {
            constructor(type, init = {}) {
                this.type = type;
                this.detail = init.detail;
            }
        },
        Event: class Event {
            constructor(type) {
                this.type = type;
            }
        },
        dispatchEvent(evt) {
            events.push(evt);
            return true;
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
    };
}

function createMockAvplay(overrides = {}) {
    const calls = [];
    let listener = null;
    const mock = {
        calls,
        getListener: () => listener,
        open(url) {
            calls.push(['open', url]);
        },
        setDisplayRect(x, y, w, h) {
            calls.push(['setDisplayRect', x, y, w, h]);
        },
        setDisplayMethod(mode) {
            calls.push(['setDisplayMethod', mode]);
        },
        setBufferingParam(type, opt, amount) {
            calls.push(['setBufferingParam', type, opt, amount]);
        },
        setStreamingProperty(key, value) {
            calls.push(['setStreamingProperty', key, value]);
        },
        setListener(l) {
            listener = l;
            calls.push(['setListener']);
        },
        getDuration() {
            return 120000;
        },
        getTotalTrackInfo() {
            return [
                { type: 'VIDEO', index: 0 },
                { type: 'AUDIO', index: 1, extra_info: '{"language":"eng"}' },
                { type: 'AUDIO', index: 2, extra_info: '{"language":"hin"}' },
                { type: 'TEXT', index: 3, extra_info: '{"track_lang":"eng"}' },
            ];
        },
        setSelectTrack(type, index) {
            calls.push(['setSelectTrack', type, index]);
        },
        setSilentSubtitle(silent) {
            calls.push(['setSilentSubtitle', silent]);
        },
        prepareAsync(onSuccess, onError) {
            calls.push(['prepareAsync']);
            if (overrides.prepareError) {
                onError(overrides.prepareError);
                return;
            }
            if (!overrides.deferPrepare) {
                onSuccess();
            } else {
                mock._onPrepared = onSuccess;
                mock._onPrepareError = onError;
            }
        },
        play() {
            calls.push(['play']);
        },
        pause() {
            calls.push(['pause']);
        },
        stop() {
            calls.push(['stop']);
        },
        close() {
            calls.push(['close']);
        },
        seekTo(ms) {
            calls.push(['seekTo', ms]);
        },
        jumpForward(ms) {
            calls.push(['jumpForward', ms]);
        },
        jumpBackward(ms) {
            calls.push(['jumpBackward', ms]);
        },
        suspend() {
            calls.push(['suspend']);
        },
        restore(url, pos, pause) {
            calls.push(['restore', url, pos, pause]);
        },
        ...overrides,
    };
    return mock;
}

test('Tizen platform detection recognizes tizen, webapis, and SmartTV UAs', () => {
    assert.equal(platform.detectTizen({ tizen: {} }), true);
    assert.equal(platform.detectTizen({ webapis: {} }), true);
    assert.equal(
        platform.detectTizen({ navigator: { userAgent: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5)' } }),
        true
    );
    assert.equal(
        platform.detectTizen({ navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } }),
        false
    );
});

test('Tizen remote key registration registers Samsung media/channel/number keys safely', () => {
    const registered = [];
    const res = platform.registerRemoteKeys({
        tizen: {
            tvinputdevice: {
                registerKey(k) {
                    if (k === 'ColorF3Blue') throw new Error('not supported');
                    registered.push(k);
                },
            },
        },
    });
    assert.ok(res.registered.includes('MediaPlay'));
    assert.ok(res.registered.includes('MediaPlayPause'));
    assert.ok(res.registered.includes('ChannelUp'));
    assert.ok(res.registered.includes('0'));
    assert.deepEqual(res.failed, ['ColorF3Blue']);
    assert.equal(registered.length, platform.REMOTE_KEYS.length - 1);
});

test('Tizen getDeviceInfo reports model, Tizen version, AVPlay, and WebCrypto', () => {
    const info = platform.getDeviceInfo({
        webapis: {
            productinfo: {
                getRealModel: () => 'QN55Q80B',
                getModelCode: () => 'QN55Q80BAFXZA',
                getFirmware: () => 'T-PTMAKUC-1500.1',
                getVersion: () => '6.5',
                isUdPanelSupported: () => true,
            },
            avinfo: {
                isHdrTvSupport: () => true,
            },
            avplay: {},
        },
        tizen: {
            systeminfo: {
                getCapability: () => '6.5',
            },
        },
        crypto: { subtle: { generateKey: () => {} } },
        indexedDB: {},
    });
    assert.equal(info.platform, 'samsung-tizen');
    assert.equal(info.model, 'QN55Q80B');
    assert.equal(info.tizenVersion, '6.5');
    assert.equal(info.uhdSupported, true);
    assert.equal(info.hdrSupported, true);
    assert.equal(info.avplayAvailable, true);
    assert.equal(info.cryptoSubtleAvailable, true);
    assert.equal(info.indexedDbAvailable, true);
    assert.equal(info.displayName, 'SmartView Samsung TV (QN55Q80B)');
});

test('AVPlay blocks playback until SmartView authorization is granted and closes on revoke', () => {
    const mock = createMockAvplay();
    const results = [];
    const ctrl = createController({
        window: createFakeWindow(),
        getAvplay: () => mock,
        onResult: (id, r) => results.push({ id, r }),
    });

    assert.equal(
        ctrl.open('req-unauth', { url: 'https://stream.example.test/live.m3u8', live: true }),
        false
    );
    assert.equal(mock.calls.length, 0);
    assert.deepEqual(results[0], { id: 'req-unauth', r: null });

    ctrl.setAuthorized(true);
    assert.equal(
        ctrl.open('req-auth', { url: 'https://stream.example.test/live.m3u8', live: true }),
        true
    );
    assert.equal(ctrl.getState(), 'PLAYING');

    // Revoking authorization closes active playback immediately.
    ctrl.setAuthorized(false);
    assert.equal(ctrl.getState(), 'NONE');
    assert.equal(ctrl.isOpen(), false);
    assert.ok(mock.calls.some((c) => c[0] === 'stop'));
    assert.ok(mock.calls.some((c) => c[0] === 'close'));
});

test('AVPlay live playback applies headers, buffers, tracks, pause/resume, and prevents VOD seek', () => {
    const mock = createMockAvplay();
    const keepScreenOn = [];
    const results = [];
    const ctrl = createController({
        window: createFakeWindow(),
        getAvplay: () => mock,
        onResult: (id, r) => results.push({ id, r }),
        setKeepScreenOn: (on) => keepScreenOn.push(on),
    });
    ctrl.setAuthorized(true);

    ctrl.open('live-1', {
        url: 'https://tv.example.test/hls/ch1',
        title: 'News HD',
        live: true,
        headers: { 'User-Agent': 'CustomTV/1.0', Cookie: 'sid=abc' },
    });

    assert.equal(ctrl.getState(), 'PLAYING');
    assert.ok(mock.calls.some((c) => c[0] === 'setStreamingProperty' && c[1] === 'USER_AGENT' && c[2] === 'CustomTV/1.0'));
    assert.ok(mock.calls.some((c) => c[0] === 'setStreamingProperty' && c[1] === 'COOKIE' && c[2] === 'sid=abc'));
    assert.ok(mock.calls.some((c) => c[0] === 'setBufferingParam'));
    assert.equal(keepScreenOn.at(-1), true);

    // Live seek must be ignored.
    ctrl.seekBy(30000);
    assert.equal(mock.calls.some((c) => c[0] === 'jumpForward'), false);
    assert.equal(mock.calls.some((c) => c[0] === 'seekTo'), false);

    // Pause / resume.
    ctrl.togglePlayPause();
    assert.equal(ctrl.getState(), 'PAUSED');
    ctrl.togglePlayPause();
    assert.equal(ctrl.getState(), 'PLAYING');

    // Track cycling & aspect ratio cycling.
    ctrl.cycleAudioTrack();
    assert.ok(mock.calls.some((c) => c[0] === 'setSelectTrack' && c[1] === 'AUDIO' && c[2] === 2));
    ctrl.cycleSubtitleTrack();
    assert.ok(mock.calls.some((c) => c[0] === 'setSelectTrack' && c[1] === 'TEXT' && c[2] === 3));
    ctrl.cycleAspectRatio();
    assert.ok(mock.calls.some((c) => c[0] === 'setDisplayMethod' && c[1] === 'PLAYER_DISPLAY_MODE_FULL_SCREEN'));

    ctrl.finish('live-1');
    assert.equal(ctrl.getState(), 'NONE');
    assert.equal(results.at(-1).id, 'live-1');
    assert.equal(results.at(-1).r.positionMs, 0);
    assert.equal(keepScreenOn.at(-1), false);
});

test('AVPlay VOD resume, checkpoint emission, episode switch, and clean teardown', () => {
    const mock = createMockAvplay();
    const checkpoints = [];
    const results = [];
    const ctrl = createController({
        window: createFakeWindow(),
        getAvplay: () => mock,
        onResult: (id, r) => results.push({ id, r }),
        onCheckpoint: (cp) => checkpoints.push(cp),
    });
    ctrl.setAuthorized(true);

    ctrl.open('ep-1', {
        url: 'https://vod.example.test/series/s1e1.mkv',
        live: false,
        startTime: 42,
        checkpoint: { playlistId: 'p1', itemId: 's1e1' },
    });
    assert.ok(mock.calls.some((c) => c[0] === 'seekTo' && c[1] === 42000));

    // Simulate playback progress.
    mock.getListener().oncurrentplaytime(55000);

    // Switching directly to episode 2 must tear down episode 1 cleanly (no duplicate session).
    ctrl.open('ep-2', {
        url: 'https://vod.example.test/series/s1e2.mkv',
        live: false,
        checkpoint: { playlistId: 'p1', itemId: 's1e2' },
    });
    assert.equal(results[0].id, 'ep-1');
    assert.equal(results[0].r.positionMs, 55000);
    assert.equal(checkpoints[0].positionMs, 55000);
    assert.ok(mock.calls.some((c) => c[0] === 'open' && c[1].endsWith('s1e2.mkv')));

    // Suspend & resume.
    ctrl.onSuspend();
    assert.ok(mock.calls.some((c) => c[0] === 'suspend'));
    ctrl.onResume();
    assert.ok(mock.calls.some((c) => c[0] === 'restore'));

    // Completion.
    mock.getListener().onstreamcompleted();
    assert.equal(results[1].id, 'ep-2');
    assert.equal(results[1].r.ended, true);
    assert.equal(ctrl.getState(), 'NONE');
});

test('AVPlay triggers retryFreshLink on 401/403 auth errors when fresh URL is supported', () => {
    const mock = createMockAvplay({ prepareError: 'PLAYER_ERROR_CONNECTION_FAILED 403 Forbidden' });
    const results = [];
    const ctrl = createController({
        window: createFakeWindow(),
        getAvplay: () => mock,
        onResult: (id, r) => results.push({ id, r }),
    });
    ctrl.setAuthorized(true);
    ctrl.open('stalker-1', {
        url: 'https://portal.example.test/play/token-expired.ts',
        live: true,
        requiresFreshStreamUrl: true,
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].r.retryFreshLink, true);
    assert.equal(results[0].r.failed, false);
});

test('AVPlay URL normalization and helpers reject unsafe schemes and credentials', () => {
    assert.equal(normalizeHttpUrl('http://tv.example.test/a.m3u8'), 'http://tv.example.test/a.m3u8');
    assert.equal(normalizeHttpUrl('javascript:alert(1)'), null);
    assert.equal(normalizeHttpUrl('https://user:pass@tv.example.test/a.m3u8'), null);
    assert.equal(classifyAvplayError('401 Unauthorized'), 'auth');
    assert.equal(classifyAvplayError('PLAYER_ERROR_CONNECTION_FAILED'), 'network');
    assert.equal(classifyAvplayError('PLAYER_ERROR_NOT_SUPPORTED_FORMAT'), 'format');
    assert.equal(formatTime(3661000), '1:01:01');
});

test('TvShell bridge wires AVPlay callbacks, checkpoints, and disables external players', () => {
    const win = createFakeWindow();
    const mock = createMockAvplay();
    const keepScreen = [];
    const ctrl = createController({ window: win, getAvplay: () => mock });
    const bridge = createBridge({
        window: win,
        avplay: ctrl,
        platform: { setKeepScreenOn: (on) => keepScreen.push(on), exitApp: () => {} },
    });
    ctrl.setCallbacks({
        onResult: (id, r) => bridge.emitResult(id, r),
        onCheckpoint: (e) => bridge.saveCheckpoint(e),
        setKeepScreenOn: (on) => keepScreen.push(on),
    });
    bridge.install();

    assert.equal(win.iptvnatorAndroidPlaybackEnabled, true);

    // Pre-seed checkpoint and verify delivery + acknowledge.
    win.localStorage.setItem(
        CHECKPOINT_KEY,
        JSON.stringify([{ id: 'cp-1', content: '{}', positionMs: 10000, durationMs: 60000, savedAt: 1 }])
    );
    bridge.postMessage(JSON.stringify(['onReady']));
    assert.ok(win.events.some((e) => e.type === 'iptvnator:android-playback-availability'));
    assert.ok(win.events.some((e) => e.type === 'iptvnator:android-playback-checkpoint'));

    bridge.postMessage(JSON.stringify(['acknowledgeNativePlaybackCheckpoint', 'cp-1']));
    assert.ok(win.events.some((e) => e.type === 'iptvnator:android-playback-checkpoints-idle'));

    // External player check must report unavailable.
    bridge.postMessage(JSON.stringify(['checkExternalPlayback', 'ext-1']));
    const extEvt = win.events.find((e) => e.type === 'iptvnator:android-external-playback');
    assert.equal(extEvt.detail.available, false);

    // Authorization sync + native play + result emitted via bridge.
    bridge.postMessage(JSON.stringify(['setSmartViewAuthorized', true]));
    bridge.postMessage(
        JSON.stringify([
            'playNative',
            'play-1',
            { url: 'https://stream.example.test/movie.mp4', live: false },
        ])
    );
    mock.getListener().onstreamcompleted();
    const resEvt = win.events.find((e) => e.type === 'iptvnator:android-playback-result');
    assert.equal(resEvt.detail.id, 'play-1');
    assert.equal(resEvt.detail.result.ended, true);
    assert.equal(keepScreen[0], true);
});

test('Tizen network adapter serves /health, /provider-targets, /parse, /xtream, /stalker, and /parse-xml', async () => {
    const fetchLog = [];
    const adapter = createAdapter(async (url, init) => {
        fetchLog.push({ url, headers: init.headers });
        if (url.endsWith('.m3u')) {
            return {
                ok: true,
                status: 200,
                text: async () =>
                    '#EXTM3U\n#EXTINF:-1 tvg-id="c1" group-title="News",World News\n#EXTVLCOPT:http-user-agent=BoxUA\nhttps://tv.example.test/news.m3u8\n',
            };
        }
        if (url.includes('player_api.php')) {
            return {
                ok: true,
                status: 200,
                text: async () => '\uFEFF{"user_info":{"auth":1}}',
            };
        }
        return {
            ok: true,
            status: 200,
            text: async () => '\uFEFF{"js":{"cmd":"http://tv.example.test/live.ts"}}',
        };
    });

    const health = await adapter.handle('GET', `${LOCAL_BACKEND_URL}/health`, '');
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.bodyText).service, 'smartview-tizen-local-backend');

    const reg = await adapter.handle(
        'POST',
        `${LOCAL_BACKEND_URL}/provider-targets`,
        JSON.stringify({ url: 'https://portal.example.test/list.m3u' })
    );
    const { targetId } = JSON.parse(reg.bodyText);
    assert.ok(targetId);

    const parsed = await adapter.handle('GET', `${LOCAL_BACKEND_URL}/parse?targetId=${targetId}`, '');
    const pJson = JSON.parse(parsed.bodyText);
    assert.equal(pJson.count, 1);
    assert.equal(pJson.playlist.items[0].name, 'World News');
    assert.equal(pJson.playlist.items[0].headers['user-agent'], 'BoxUA');

    const xReg = JSON.parse(
        (
            await adapter.handle(
                'POST',
                `${LOCAL_BACKEND_URL}/provider-targets`,
                JSON.stringify({ url: 'https://xtream.example.test' })
            )
        ).bodyText
    );
    const xRes = await adapter.handle(
        'GET',
        `${LOCAL_BACKEND_URL}/xtream?targetId=${xReg.targetId}&username=u&password=p`,
        ''
    );
    assert.equal(JSON.parse(xRes.bodyText).payload.user_info.auth, 1);

    const sReg = JSON.parse(
        (
            await adapter.handle(
                'POST',
                `${LOCAL_BACKEND_URL}/provider-targets`,
                JSON.stringify({ url: 'https://stalker.example.test/portal.php' })
            )
        ).bodyText
    );
    const sRes = await adapter.handle(
        'GET',
        `${LOCAL_BACKEND_URL}/stalker?targetId=${sReg.targetId}&type=stb&action=get_profile&token=tok123&serialNumber=REALSER99&metrics=${encodeURIComponent(
            JSON.stringify({ sn: 'OLD' })
        )}`,
        ''
    );
    assert.equal(JSON.parse(sRes.bodyText).payload.js.cmd, 'http://tv.example.test/live.ts');
    const stalkerReq = fetchLog.at(-1);
    assert.equal(stalkerReq.headers.Authorization, 'Bearer tok123');
    assert.equal(stalkerReq.headers.SN, 'REALSER99');
    assert.ok(stalkerReq.url.includes('sn=REALSER99'));

    const xml = await adapter.handle('GET', `${LOCAL_BACKEND_URL}/parse-xml`, '');
    assert.equal(xml.status, 501);
});

test('Tizen network adapter XHR interception handles setRequestHeader and abort without throwing', async () => {
    class MockXHR {
        open() {}
        send() {}
        setRequestHeader() {
            throw new Error('InvalidStateError: should not call native setRequestHeader for local URL');
        }
        abort() {}
        dispatchEvent() {}
    }
    const win = {
        XMLHttpRequest: MockXHR,
        Event: class Event {
            constructor(type) {
                this.type = type;
            }
        },
    };
    const adapter = createAdapter(async () => ({ ok: true, status: 200, text: async () => '{}' }));
    adapter.install(win);

    const xhr = new win.XMLHttpRequest();
    xhr.open('GET', `${LOCAL_BACKEND_URL}/health`);
    assert.doesNotThrow(() => xhr.setRequestHeader('Accept', 'application/json'));
    let loaded = false;
    xhr.onload = () => {
        loaded = true;
    };
    xhr.send();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(loaded, true);
    assert.equal(xhr.status, 200);

    // Aborting prevents late onload delivery.
    const xhr2 = new win.XMLHttpRequest();
    xhr2.open('GET', `${LOCAL_BACKEND_URL}/health`);
    let loadedAfterAbort = false;
    xhr2.onload = () => {
        loadedAfterAbort = true;
    };
    xhr2.send();
    xhr2.abort();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(loadedAfterAbort, false);
});

test('parseM3uPlaylist extracts #EXTVLCOPT referrer and #KODIPROP cleanly', () => {
    const res = parseM3uPlaylist(
        '#EXTM3U\n#EXTINF:-1 tvg-logo="https://img/a.png" group-title="Movies",Sample\n#EXTVLCOPT:http-referrer=https://ref.test/\n#KODIPROP:inputstream.adaptive.manifest_type=hls\nhttps://cdn.test/movie\n',
        'https://list.test/movies.m3u',
        'DefaultUA'
    );
    assert.equal(res.count, 1);
    assert.equal(res.playlist.items[0].headers['user-agent'], 'DefaultUA');
    assert.equal(res.playlist.items[0].headers.referer, 'https://ref.test/');
    assert.equal(
        res.playlist.items[0].kodiprop['inputstream.adaptive.manifest_type'],
        'hls'
    );
});

test('Tizen config.xml declares required Samsung TV privileges and SmartView branding', () => {
    const xml = fs.readFileSync(path.join(ROOT, 'config.xml'), 'utf8');
    assert.ok(xml.includes('id="TN027SV001.SmartView"'));
    assert.ok(xml.includes('package="TN027SV001"'));
    assert.ok(xml.includes('<tizen:profile name="tv-samsung"/>'));
    assert.ok(xml.includes('http://developer.samsung.com/privilege/avplay'));
    assert.ok(xml.includes('http://tizen.org/privilege/tv.inputdevice'));
    assert.ok(xml.includes('http://tizen.org/privilege/internet'));
    assert.ok(xml.includes('<name>SmartView</name>'));
    assert.ok(xml.includes('Ravi Patidar'));
    assert.ok(xml.includes('TN027'));
    assert.ok(xml.includes('hwkey-event="enable"'));
});
