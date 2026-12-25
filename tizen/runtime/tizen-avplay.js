/*
 * SmartView — Samsung AVPlay (webapis.avplay) native playback engine.
 *
 * Strictly manages the AVPlay state machine:
 *   NONE -> IDLE -> READY -> PLAYING <-> PAUSED -> NONE
 * Prevents duplicate sessions, invalid-state exceptions, and decoder leaks.
 * Enforces SmartView authorization before opening any stream.
 */
(function (root) {
    'use strict';

    var DISPLAY_MODES = [
        { id: 'PLAYER_DISPLAY_MODE_LETTER_BOX', label: 'Fit' },
        { id: 'PLAYER_DISPLAY_MODE_FULL_SCREEN', label: 'Full' },
        { id: 'PLAYER_DISPLAY_MODE_CROPPED_FULL', label: 'Crop' },
        { id: 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO', label: 'Auto' },
    ];

    var SEEK_BACK_MS = 15000;
    var SEEK_FORWARD_MS = 30000;
    var OSD_HIDE_DELAY_MS = 5000;
    var MAX_TRANSIENT_RETRIES = 2;

    function formatTime(ms) {
        var total = Math.max(0, Math.floor((ms || 0) / 1000));
        var h = Math.floor(total / 3600);
        var m = Math.floor((total % 3600) / 60);
        var s = total % 60;
        var pad = function (n) {
            return n < 10 ? '0' + n : String(n);
        };
        return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
    }

    function normalizeHttpUrl(raw) {
        if (!raw || typeof raw !== 'string') return null;
        try {
            var u = new URL(raw);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
            if (u.username || u.password) return null;
            return u.href;
        } catch (_err) {
            return null;
        }
    }

    function classifyAvplayError(err) {
        var msg = String(err || '');
        if (/AUTHENTICATION|UNAUTHORIZED|FORBIDDEN|401|403|410/i.test(msg)) {
            return 'auth';
        }
        if (
            /CONNECTION_FAILED|NETWORK|TIMEOUT|CONNECT|408|429|502|503|504/i.test(
                msg
            )
        ) {
            return 'network';
        }
        if (
            /NOT_SUPPORTED_FORMAT|NOT_SUPPORTED_FILE|CODEC|UNSUPPORTED/i.test(
                msg
            )
        ) {
            return 'format';
        }
        return 'unknown';
    }

    function createController(options) {
        var w = (options && options.window) || root;
        var getAvplay =
            (options && options.getAvplay) ||
            function () {
                return w.webapis && w.webapis.avplay;
            };
        var onResult = (options && options.onResult) || function () {};
        var onCheckpoint = (options && options.onCheckpoint) || function () {};
        var setKeepScreenOn =
            (options && options.setKeepScreenOn) || function () {};

        var authorized = false;
        var state = 'NONE'; // NONE | IDLE | READY | PLAYING | PAUSED
        var current = null; // active playback session
        var aspectIndex = 0;
        var osdTimer = null;
        var retryTimer = null;
        var checkpointTimer = null;
        var ui = null;
        var audioTracks = [];
        var audioTrackPos = 0;
        var textTracks = [];
        var textTrackPos = -1; // -1 = subtitles off
        var focusButtons = [];
        var focusIndex = 0;

        function clearTimers() {
            if (osdTimer !== null) {
                clearTimeout(osdTimer);
                osdTimer = null;
            }
            if (retryTimer !== null) {
                clearTimeout(retryTimer);
                retryTimer = null;
            }
            if (checkpointTimer !== null) {
                clearInterval(checkpointTimer);
                checkpointTimer = null;
            }
        }

        function ensureDom() {
            if (ui || !w.document || !w.document.body) return ui;
            var doc = w.document;

            var obj = doc.getElementById('smartview-avplay-object');
            if (!obj) {
                obj = doc.createElement('object');
                obj.id = 'smartview-avplay-object';
                obj.type = 'application/avplayer';
                doc.body.appendChild(obj);
            }

            var layer = doc.getElementById('smartview-avplay-layer');
            if (!layer) {
                layer = doc.createElement('div');
                layer.id = 'smartview-avplay-layer';
                layer.innerHTML =
                    '<div class="sv-avplay-subtitle" id="sv-av-subtitle"></div>' +
                    '<div class="sv-avplay-buffer" id="sv-av-buffer">Buffering…</div>' +
                    '<div class="sv-avplay-osd" id="sv-av-osd">' +
                    '  <div class="sv-avplay-top">' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-back">Back</button>' +
                    '    <div class="sv-avplay-title" id="sv-av-title">SmartView</div>' +
                    '    <span class="sv-avplay-badge" id="sv-av-live">LIVE</span>' +
                    '  </div>' +
                    '  <div class="sv-avplay-bottom">' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-playpause">Pause</button>' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-rw">-15s</button>' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-ff">+30s</button>' +
                    '    <div class="sv-avplay-progress-wrap" id="sv-av-progress-wrap">' +
                    '      <div class="sv-avplay-progress"><div class="sv-avplay-progress-bar" id="sv-av-bar"></div></div>' +
                    '      <span class="sv-avplay-time" id="sv-av-time">00:00 / 00:00</span>' +
                    '    </div>' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-audio">Audio</button>' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-sub">Subtitles</button>' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-aspect">Fit</button>' +
                    '  </div>' +
                    '</div>' +
                    '<div class="sv-avplay-error" id="sv-av-error">' +
                    '  <h2>Unable to play stream</h2>' +
                    '  <p id="sv-av-error-msg">SmartView could not play this stream.</p>' +
                    '  <div class="sv-avplay-error-actions">' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-retry">Retry</button>' +
                    '    <button type="button" class="sv-avplay-btn" id="sv-av-err-back">Back</button>' +
                    '  </div>' +
                    '</div>';
                doc.body.appendChild(layer);
            }

            ui = {
                layer: layer,
                object: obj,
                osd: doc.getElementById('sv-av-osd'),
                title: doc.getElementById('sv-av-title'),
                live: doc.getElementById('sv-av-live'),
                subtitle: doc.getElementById('sv-av-subtitle'),
                buffer: doc.getElementById('sv-av-buffer'),
                back: doc.getElementById('sv-av-back'),
                playPause: doc.getElementById('sv-av-playpause'),
                rw: doc.getElementById('sv-av-rw'),
                ff: doc.getElementById('sv-av-ff'),
                progressWrap: doc.getElementById('sv-av-progress-wrap'),
                bar: doc.getElementById('sv-av-bar'),
                time: doc.getElementById('sv-av-time'),
                audio: doc.getElementById('sv-av-audio'),
                sub: doc.getElementById('sv-av-sub'),
                aspect: doc.getElementById('sv-av-aspect'),
                error: doc.getElementById('sv-av-error'),
                errorMsg: doc.getElementById('sv-av-error-msg'),
                retry: doc.getElementById('sv-av-retry'),
                errBack: doc.getElementById('sv-av-err-back'),
            };

            ui.back.addEventListener('click', function () {
                closeAndReport({ ended: false, failed: false });
            });
            ui.playPause.addEventListener('click', function () {
                togglePlayPause();
            });
            ui.rw.addEventListener('click', function () {
                seekBy(-SEEK_BACK_MS);
            });
            ui.ff.addEventListener('click', function () {
                seekBy(SEEK_FORWARD_MS);
            });
            ui.audio.addEventListener('click', function () {
                cycleAudioTrack();
            });
            ui.sub.addEventListener('click', function () {
                cycleSubtitleTrack();
            });
            ui.aspect.addEventListener('click', function () {
                cycleAspectRatio();
            });
            ui.retry.addEventListener('click', function () {
                handleRetry();
            });
            ui.errBack.addEventListener('click', function () {
                closeAndReport({ ended: false, failed: true });
            });
            return ui;
        }

        function updateFocusButtons() {
            if (!ui) return;
            if (current && current.errorVisible) {
                focusButtons = [ui.retry, ui.errBack];
            } else {
                var list = [ui.back, ui.playPause];
                if (current && !current.live) {
                    list.push(ui.rw, ui.ff);
                }
                list.push(ui.audio, ui.sub, ui.aspect);
                focusButtons = list;
            }
            if (focusIndex >= focusButtons.length) focusIndex = 0;
            if (focusIndex < 0) focusIndex = 0;
            applyFocus();
        }

        function applyFocus() {
            for (var i = 0; i < focusButtons.length; i += 1) {
                var btn = focusButtons[i];
                if (!btn) continue;
                if (i === focusIndex) {
                    btn.classList && btn.classList.add('sv-focused');
                    btn.focus && btn.focus();
                } else {
                    btn.classList && btn.classList.remove('sv-focused');
                }
            }
        }

        function showOsd() {
            if (!ui || !current || current.errorVisible) return;
            ui.osd.classList.remove('sv-hidden');
            if (osdTimer !== null) clearTimeout(osdTimer);
            if (state === 'PLAYING') {
                osdTimer = setTimeout(function () {
                    if (ui && state === 'PLAYING' && !current.errorVisible) {
                        ui.osd.classList.add('sv-hidden');
                    }
                }, OSD_HIDE_DELAY_MS);
            }
        }

        function setBuffering(visible) {
            if (ui && ui.buffer) {
                if (visible) ui.buffer.classList.add('sv-visible');
                else ui.buffer.classList.remove('sv-visible');
            }
        }

        function safeStopAndCloseAvplay() {
            var avplay = getAvplay();
            if (!avplay) {
                state = 'NONE';
                return;
            }
            try {
                if (state === 'PLAYING' || state === 'PAUSED' || state === 'READY') {
                    avplay.stop();
                }
            } catch (_err) {
                /* ignore invalid state on teardown */
            }
            try {
                if (state !== 'NONE') {
                    avplay.close();
                }
            } catch (_err) {
                /* ignore already closed */
            }
            state = 'NONE';
        }

        function refreshProgressUi() {
            if (!ui || !current) return;
            ui.playPause.textContent = state === 'PAUSED' ? 'Play' : 'Pause';
            if (current.live) {
                ui.time.textContent = 'LIVE';
                ui.bar.style.width = '100%';
                return;
            }
            var pos = current.positionMs || 0;
            var dur = current.durationMs || 0;
            ui.time.textContent = formatTime(pos) + ' / ' + formatTime(dur);
            ui.bar.style.width = dur > 0 ? Math.min(100, (pos / dur) * 100) + '%' : '0%';
        }

        function loadTracks() {
            audioTracks = [];
            textTracks = [];
            audioTrackPos = 0;
            textTrackPos = -1;
            var avplay = getAvplay();
            if (!avplay || typeof avplay.getTotalTrackInfo !== 'function') return;
            try {
                var tracks = avplay.getTotalTrackInfo() || [];
                for (var i = 0; i < tracks.length; i += 1) {
                    var t = tracks[i];
                    if (t.type === 'AUDIO') audioTracks.push(t);
                    else if (t.type === 'TEXT') textTracks.push(t);
                }
                if (current && current.captions && textTracks.length > 0) {
                    textTrackPos = 0;
                    avplay.setSelectTrack('TEXT', textTracks[0].index);
                    avplay.setSilentSubtitle(false);
                } else if (typeof avplay.setSilentSubtitle === 'function') {
                    avplay.setSilentSubtitle(true);
                }
            } catch (_err) {
                /* TV may not expose tracks on all streams */
            }
            if (ui) {
                ui.audio.disabled = audioTracks.length <= 1;
                ui.sub.disabled = textTracks.length === 0;
                ui.sub.textContent =
                    textTrackPos >= 0 ? 'Sub: On' : 'Subtitles';
            }
        }

        function applyStreamingHeaders(avplay, headers) {
            if (!headers || !avplay || typeof avplay.setStreamingProperty !== 'function') {
                return;
            }
            var ua = headers['user-agent'] || headers['User-Agent'];
            var cookie = headers.cookie || headers.Cookie;
            if (ua) {
                try {
                    avplay.setStreamingProperty('USER_AGENT', String(ua));
                } catch (_err) {
                    /* model may ignore custom UA */
                }
            }
            if (cookie) {
                try {
                    avplay.setStreamingProperty('COOKIE', String(cookie));
                } catch (_err) {
                    /* model may ignore custom Cookie */
                }
            }
            try {
                avplay.setStreamingProperty('PREBUFFER_MODE', '1');
            } catch (_err) {
                /* optional */
            }
        }

        function showError(kind) {
            clearTimers();
            safeStopAndCloseAvplay();
            setKeepScreenOn(false);
            setBuffering(false);
            if (!current) return;
            current.failed = true;
            current.errorVisible = true;
            var msg = 'SmartView could not play this stream. Try again or go back.';
            if (kind === 'auth') {
                msg = 'Stream access expired or was denied. Press Retry to refresh.';
            } else if (kind === 'network') {
                msg = 'Connection interrupted. Check your network and try again.';
            } else if (kind === 'format') {
                msg = 'This stream format is not supported by this Samsung TV.';
            }
            if (ui) {
                ui.errorMsg.textContent = msg;
                ui.error.classList.add('sv-visible');
                ui.osd.classList.add('sv-hidden');
                focusIndex = 0;
                updateFocusButtons();
            }
        }

        function handleAvplayFailure(err) {
            if (!current) return;
            var kind = classifyAvplayError(err);
            if (kind === 'auth' && current.requiresFreshStreamUrl) {
                closeAndReport({
                    ended: false,
                    failed: false,
                    retryFreshLink: true,
                });
                return;
            }
            if (kind === 'network') {
                if (current.transientRetries < MAX_TRANSIENT_RETRIES) {
                    var delayMs = current.transientRetries === 0 ? 1000 : 2500;
                    current.transientRetries += 1;
                    setBuffering(true);
                    safeStopAndCloseAvplay();
                    retryTimer = setTimeout(function () {
                        retryTimer = null;
                        if (current && !current.errorVisible) {
                            startAvplaySession(current);
                        }
                    }, delayMs);
                    return;
                }
                if (current.requiresFreshStreamUrl) {
                    closeAndReport({
                        ended: false,
                        failed: false,
                        retryFreshLink: true,
                    });
                    return;
                }
            }
            showError(kind);
        }

        function startAvplaySession(session) {
            var avplay = getAvplay();
            if (!avplay) {
                showError('format');
                return false;
            }
            safeStopAndCloseAvplay();
            setBuffering(true);
            try {
                avplay.open(session.url);
                state = 'IDLE';

                var width = w.innerWidth || 1920;
                var height = w.innerHeight || 1080;
                if (typeof avplay.setDisplayRect === 'function') {
                    avplay.setDisplayRect(0, 0, width, height);
                }
                if (typeof avplay.setDisplayMethod === 'function') {
                    avplay.setDisplayMethod(DISPLAY_MODES[aspectIndex].id);
                }
                if (typeof avplay.setBufferingParam === 'function') {
                    avplay.setBufferingParam(
                        'PLAYER_BUFFER_FOR_PLAY',
                        'PLAYER_BUFFER_SIZE_IN_SECOND',
                        2
                    );
                    avplay.setBufferingParam(
                        'PLAYER_BUFFER_FOR_RESUME',
                        'PLAYER_BUFFER_SIZE_IN_SECOND',
                        4
                    );
                }
                applyStreamingHeaders(avplay, session.headers);

                avplay.setListener({
                    onbufferingstart: function () {
                        setBuffering(true);
                    },
                    onbufferingprogress: function () {
                        setBuffering(true);
                    },
                    onbufferingcomplete: function () {
                        setBuffering(false);
                    },
                    oncurrentplaytime: function (currentTimeMs) {
                        if (!current || current !== session) return;
                        if (typeof currentTimeMs === 'number' && currentTimeMs >= 0) {
                            if (!session.live) session.positionMs = currentTimeMs;
                            if (session.lastTickAt > 0 && state === 'PLAYING') {
                                session.playedMs += Math.min(
                                    5000,
                                    Math.max(0, Date.now() - session.lastTickAt)
                                );
                            }
                            session.lastTickAt = Date.now();
                        }
                        refreshProgressUi();
                    },
                    onstreamcompleted: function () {
                        if (!current || current !== session) return;
                        if (!session.live && session.durationMs > 0) {
                            session.positionMs = session.durationMs;
                        }
                        closeAndReport({ ended: true, failed: false });
                    },
                    onsubtitlechange: function (_duration, text) {
                        if (ui && ui.subtitle) {
                            ui.subtitle.textContent = textTrackPos >= 0 ? String(text || '') : '';
                        }
                    },
                    onerror: function (errorCode) {
                        if (!current || current !== session) return;
                        handleAvplayFailure(errorCode);
                    },
                });

                avplay.prepareAsync(
                    function onPrepared() {
                        if (!current || current !== session) {
                            safeStopAndCloseAvplay();
                            return;
                        }
                        state = 'READY';
                        session.transientRetries = 0;
                        try {
                            var dur =
                                typeof avplay.getDuration === 'function'
                                    ? avplay.getDuration()
                                    : 0;
                            if (!session.live && dur > 0) session.durationMs = dur;
                        } catch (_err) {
                            /* unknown duration */
                        }
                        loadTracks();
                        if (!session.live && session.positionMs > 0) {
                            try {
                                avplay.seekTo(session.positionMs);
                            } catch (_err) {
                                /* ignore unseekable */
                            }
                        }
                        try {
                            avplay.play();
                            state = 'PLAYING';
                            session.started = true;
                            session.lastTickAt = Date.now();
                            setKeepScreenOn(true);
                            setBuffering(false);
                            refreshProgressUi();
                            showOsd();
                        } catch (playErr) {
                            handleAvplayFailure(playErr);
                        }
                    },
                    function onPrepareError(prepErr) {
                        if (!current || current !== session) return;
                        handleAvplayFailure(prepErr);
                    }
                );
                return true;
            } catch (err) {
                handleAvplayFailure(err);
                return false;
            }
        }

        function emitCheckpoint(session) {
            if (!session || session.live || !session.checkpoint) return;
            if (session.positionMs <= 0 && session.durationMs <= 0) return;
            onCheckpoint({
                id: session.id,
                content: JSON.stringify(session.checkpoint),
                positionMs: Math.round(session.positionMs),
                durationMs: Math.round(session.durationMs),
                savedAt: Date.now(),
            });
        }

        function closeAndReport(extra) {
            clearTimers();
            var session = current;
            current = null;
            safeStopAndCloseAvplay();
            setKeepScreenOn(false);
            setBuffering(false);
            if (ui) {
                ui.layer.classList.remove('sv-open');
                ui.error.classList.remove('sv-visible');
                ui.subtitle.textContent = '';
            }
            if (w.document && w.document.body) {
                w.document.body.classList.remove('sv-avplay-active');
            }
            if (!session) return;
            var res = {
                positionMs: session.live ? 0 : Math.round(session.positionMs || 0),
                durationMs: session.live ? 0 : Math.round(session.durationMs || 0),
                playedMs: Math.round(session.playedMs || 0),
                savedAt: Date.now(),
                started: Boolean(session.started),
                ended: Boolean(extra && extra.ended),
                failed: Boolean(extra && extra.failed),
                retryFreshLink: Boolean(extra && extra.retryFreshLink),
                retryRequested: Boolean(extra && extra.retryRequested),
            };
            if (!extra || (!extra.discardCheckpoint && !extra.ended)) {
                emitCheckpoint(session);
            }
            onResult(session.id, res);
        }

        function open(id, request) {
            if (!authorized) {
                onResult(id, null);
                return false;
            }
            var url = normalizeHttpUrl(request && request.url);
            if (!url) {
                onResult(id, null);
                return false;
            }
            if (current) {
                closeAndReport({ ended: false, failed: false });
            }
            ensureDom();
            var live = Boolean(request && request.live);
            current = {
                id: id,
                url: url,
                title: (request && request.title) || 'SmartView',
                live: live,
                requiresFreshStreamUrl: Boolean(
                    request && request.requiresFreshStreamUrl
                ),
                captions: Boolean(request && request.captions),
                headers: (request && request.headers) || {},
                checkpoint: (request && request.checkpoint) || null,
                positionMs: live
                    ? 0
                    : Math.max(0, Math.round(((request && request.startTime) || 0) * 1000)),
                durationMs: 0,
                playedMs: 0,
                lastTickAt: 0,
                started: false,
                failed: false,
                errorVisible: false,
                transientRetries: 0,
            };
            if (ui) {
                ui.title.textContent = current.title;
                ui.live.style.display = live ? 'inline-block' : 'none';
                ui.rw.style.display = live ? 'none' : 'inline-block';
                ui.ff.style.display = live ? 'none' : 'inline-block';
                ui.progressWrap.style.visibility = live ? 'hidden' : 'visible';
                ui.error.classList.remove('sv-visible');
                ui.layer.classList.add('sv-open');
                ui.osd.classList.remove('sv-hidden');
                focusIndex = 1; // Play/Pause default focus
                updateFocusButtons();
            }
            if (w.document && w.document.body) {
                w.document.body.classList.add('sv-avplay-active');
            }
            if (!live) {
                checkpointTimer = setInterval(function () {
                    if (current) emitCheckpoint(current);
                }, 5000);
            }
            return startAvplaySession(current);
        }

        function togglePlayPause() {
            var avplay = getAvplay();
            if (!avplay || !current) return;
            try {
                if (state === 'PLAYING') {
                    avplay.pause();
                    state = 'PAUSED';
                    setKeepScreenOn(false);
                } else if (state === 'PAUSED' || state === 'READY') {
                    avplay.play();
                    state = 'PLAYING';
                    current.lastTickAt = Date.now();
                    setKeepScreenOn(true);
                }
                refreshProgressUi();
                showOsd();
            } catch (_err) {
                /* ignore */
            }
        }

        function seekBy(deltaMs) {
            var avplay = getAvplay();
            if (!avplay || !current || current.live) return;
            if (state !== 'PLAYING' && state !== 'PAUSED') return;
            try {
                if (deltaMs >= 0 && typeof avplay.jumpForward === 'function') {
                    avplay.jumpForward(deltaMs);
                } else if (deltaMs < 0 && typeof avplay.jumpBackward === 'function') {
                    avplay.jumpBackward(-deltaMs);
                } else if (typeof avplay.seekTo === 'function') {
                    var next = Math.max(0, (current.positionMs || 0) + deltaMs);
                    if (current.durationMs > 0) next = Math.min(current.durationMs, next);
                    avplay.seekTo(next);
                }
                current.positionMs = Math.max(0, (current.positionMs || 0) + deltaMs);
                refreshProgressUi();
                showOsd();
            } catch (_err) {
                /* ignore unseekable */
            }
        }

        function cycleAudioTrack() {
            var avplay = getAvplay();
            if (!avplay || audioTracks.length <= 1) return;
            audioTrackPos = (audioTrackPos + 1) % audioTracks.length;
            try {
                avplay.setSelectTrack('AUDIO', audioTracks[audioTrackPos].index);
                if (ui) ui.audio.textContent = 'Audio ' + (audioTrackPos + 1);
            } catch (_err) {
                /* ignore */
            }
            showOsd();
        }

        function cycleSubtitleTrack() {
            var avplay = getAvplay();
            if (!avplay || textTracks.length === 0) return;
            textTrackPos += 1;
            if (textTrackPos >= textTracks.length) textTrackPos = -1;
            try {
                if (textTrackPos < 0) {
                    avplay.setSilentSubtitle(true);
                    if (ui) {
                        ui.sub.textContent = 'Subtitles';
                        ui.subtitle.textContent = '';
                    }
                } else {
                    avplay.setSelectTrack('TEXT', textTracks[textTrackPos].index);
                    avplay.setSilentSubtitle(false);
                    if (ui) ui.sub.textContent = 'Sub ' + (textTrackPos + 1);
                }
            } catch (_err) {
                /* ignore */
            }
            showOsd();
        }

        function cycleAspectRatio() {
            var avplay = getAvplay();
            aspectIndex = (aspectIndex + 1) % DISPLAY_MODES.length;
            var mode = DISPLAY_MODES[aspectIndex];
            if (avplay && typeof avplay.setDisplayMethod === 'function') {
                try {
                    avplay.setDisplayMethod(mode.id);
                } catch (_err) {
                    /* ignore */
                }
            }
            if (ui) ui.aspect.textContent = mode.label;
            showOsd();
        }

        function handleRetry() {
            if (!current) return;
            if (current.requiresFreshStreamUrl) {
                closeAndReport({
                    ended: false,
                    failed: false,
                    retryRequested: true,
                });
                return;
            }
            current.failed = false;
            current.errorVisible = false;
            current.transientRetries = 0;
            if (ui) ui.error.classList.remove('sv-visible');
            updateFocusButtons();
            startAvplaySession(current);
        }

        function handleKey(keyCode) {
            if (!current) return false;
            showOsd();
            // Back / Return (10009), Escape (27), Stop (413)
            if (keyCode === 10009 || keyCode === 27 || keyCode === 413) {
                closeAndReport({ ended: false, failed: Boolean(current.failed) });
                return true;
            }
            if (keyCode === 37) {
                // Left
                focusIndex = Math.max(0, focusIndex - 1);
                applyFocus();
                return true;
            }
            if (keyCode === 39) {
                // Right
                focusIndex = Math.min(focusButtons.length - 1, focusIndex + 1);
                applyFocus();
                return true;
            }
            if (keyCode === 13) {
                // OK / Enter
                var active = focusButtons[focusIndex];
                if (active && typeof active.click === 'function') active.click();
                return true;
            }
            if (current.errorVisible) return true;
            if (keyCode === 415 && state !== 'PLAYING') {
                togglePlayPause();
                return true;
            }
            if (keyCode === 19 && state === 'PLAYING') {
                togglePlayPause();
                return true;
            }
            if (keyCode === 10252) {
                togglePlayPause();
                return true;
            }
            if (keyCode === 412) {
                seekBy(-SEEK_BACK_MS);
                return true;
            }
            if (keyCode === 417) {
                seekBy(SEEK_FORWARD_MS);
                return true;
            }
            return true;
        }

        function onSuspend() {
            var avplay = getAvplay();
            if (!current || !avplay) return;
            emitCheckpoint(current);
            try {
                if (typeof avplay.suspend === 'function') {
                    avplay.suspend();
                    state = 'PAUSED';
                } else if (state === 'PLAYING') {
                    avplay.pause();
                    state = 'PAUSED';
                }
            } catch (_err) {
                /* ignore */
            }
            setKeepScreenOn(false);
        }

        function onResume() {
            var avplay = getAvplay();
            if (!current || !avplay || current.errorVisible) return;
            try {
                if (typeof avplay.restore === 'function') {
                    avplay.restore(current.url, current.live ? 0 : current.positionMs, true);
                    state = 'PLAYING';
                    setKeepScreenOn(true);
                } else if (state === 'PAUSED') {
                    avplay.play();
                    state = 'PLAYING';
                    setKeepScreenOn(true);
                }
            } catch (_err) {
                handleAvplayFailure(_err);
            }
        }

        return {
            getState: function () {
                return state;
            },
            isOpen: function () {
                return current !== null;
            },
            isAuthorized: function () {
                return authorized;
            },
            setAuthorized: function (next) {
                authorized = Boolean(next);
                if (!authorized && current) {
                    closeAndReport({ ended: false, failed: false });
                }
            },
            open: open,
            finish: function (id) {
                if (current && current.id === id) {
                    closeAndReport({ ended: false, failed: false });
                }
            },
            stop: function (id) {
                if (current && current.id === id) {
                    closeAndReport({
                        ended: false,
                        failed: false,
                        discardCheckpoint: true,
                    });
                }
            },
            handleKey: handleKey,
            setCallbacks: function (callbacks) {
                if (!callbacks) return;
                if (typeof callbacks.onResult === 'function') {
                    onResult = callbacks.onResult;
                }
                if (typeof callbacks.onCheckpoint === 'function') {
                    onCheckpoint = callbacks.onCheckpoint;
                }
                if (typeof callbacks.setKeepScreenOn === 'function') {
                    setKeepScreenOn = callbacks.setKeepScreenOn;
                }
            },
            onSuspend: onSuspend,
            onResume: onResume,
            togglePlayPause: togglePlayPause,
            seekBy: seekBy,
            cycleAudioTrack: cycleAudioTrack,
            cycleSubtitleTrack: cycleSubtitleTrack,
            cycleAspectRatio: cycleAspectRatio,
            classifyAvplayError: classifyAvplayError,
            formatTime: formatTime,
        };
    }

    var singleton = createController();
    root.__smartViewTizenAvplay = singleton;
    root.__smartViewTizenAvplayFactory = createController;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            createController: createController,
            classifyAvplayError: classifyAvplayError,
            normalizeHttpUrl: normalizeHttpUrl,
            formatTime: formatTime,
            DISPLAY_MODES: DISPLAY_MODES,
        };
    }
})(typeof window !== 'undefined' ? window : globalThis);
