/*
 * SmartView — Samsung Tizen TvShell bridge adapter.
 *
 * Exposes the exact window.TvShell contract expected by SmartView's existing
 * native-first Angular playback pipeline so live channels, movies, and series
 * open directly in Samsung AVPlay without modifying Android or Windows code.
 */
(function (root) {
    'use strict';

    var CHECKPOINT_KEY = 'smartview_tizen_checkpoints_v1';

    function readCheckpoints(storage) {
        try {
            var raw = storage && storage.getItem(CHECKPOINT_KEY);
            var parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch (_err) {
            return [];
        }
    }

    function writeCheckpoints(storage, list) {
        try {
            storage && storage.setItem(CHECKPOINT_KEY, JSON.stringify(list));
        } catch (_err) {
            /* storage quota exceeded or unavailable */
        }
    }

    function createBridge(deps) {
        var w = (deps && deps.window) || root;
        var avplay = (deps && deps.avplay) || w.__smartViewTizenAvplay;
        var platform = (deps && deps.platform) || w.__smartViewTizenPlatform;
        var storage =
            (deps && deps.storage) ||
            (typeof w.localStorage !== 'undefined' ? w.localStorage : null);
        var lastRequestId = null;

        function dispatch(name, detail) {
            if (!w.dispatchEvent || typeof w.CustomEvent !== 'function') return;
            w.dispatchEvent(new w.CustomEvent(name, { detail: detail }));
        }

        function dispatchEvent(name) {
            if (!w.dispatchEvent || typeof w.Event !== 'function') return;
            w.dispatchEvent(new w.Event(name));
        }

        function emitResult(id, result) {
            dispatch('iptvnator:android-playback-result', {
                id: id,
                result: result,
            });
        }

        function saveCheckpoint(entry) {
            var list = readCheckpoints(storage).filter(function (row) {
                return row && row.id !== entry.id;
            });
            list.unshift(entry);
            if (list.length > 50) list.length = 50;
            writeCheckpoints(storage, list);
        }

        function deliverCheckpoints() {
            var list = readCheckpoints(storage);
            for (var i = 0; i < list.length; i += 1) {
                dispatch('iptvnator:android-playback-checkpoint', list[i]);
            }
            if (list.length === 0) {
                dispatch('iptvnator:android-playback-checkpoints-idle', lastRequestId);
            }
        }

        function acknowledgeCheckpoint(id) {
            var next = readCheckpoints(storage).filter(function (row) {
                return row && row.id !== id;
            });
            writeCheckpoints(storage, next);
            if (next.length === 0) {
                dispatch('iptvnator:android-playback-checkpoints-idle', lastRequestId);
            }
        }

        function showToast(text) {
            if (!text || !w.document || !w.document.body) return;
            var el = w.document.getElementById('smartview-tizen-toast');
            if (!el) {
                el = w.document.createElement('div');
                el.id = 'smartview-tizen-toast';
                el.style.cssText =
                    'position:fixed;bottom:48px;left:50%;transform:translateX(-50%);' +
                    'background:rgba(16,16,20,0.92);color:#f5f5f7;padding:12px 24px;' +
                    'border-radius:8px;font-size:18px;z-index:100000;pointer-events:none;';
                w.document.body.appendChild(el);
            }
            el.textContent = String(text);
            el.style.display = 'block';
            clearTimeout(el.__timer);
            el.__timer = setTimeout(function () {
                el.style.display = 'none';
            }, 2500);
        }

        function postMessage(message) {
            if (typeof message !== 'string' || message.length > 65536) return;
            var args;
            try {
                args = JSON.parse(message);
            } catch (_err) {
                return;
            }
            if (!Array.isArray(args) || typeof args[0] !== 'string') return;
            var cmd = args[0];
            switch (cmd) {
                case 'onReady':
                    w.iptvnatorAndroidPlaybackEnabled = true;
                    w.iptvnatorAndroidScopedCheckpoints = true;
                    dispatchEvent('iptvnator:android-playback-availability');
                    deliverCheckpoints();
                    break;
                case 'setSmartViewAuthorized':
                    avplay && avplay.setAuthorized && avplay.setAuthorized(args[1] === true);
                    break;
                case 'playNative':
                    if (args.length === 3 && typeof args[1] === 'string') {
                        lastRequestId = args[1];
                        if (avplay && avplay.open) {
                            avplay.open(args[1], args[2]);
                        } else {
                            emitResult(args[1], null);
                        }
                    }
                    break;
                case 'finishNative':
                    avplay && avplay.finish && avplay.finish(args[1]);
                    break;
                case 'stopNative':
                    avplay && avplay.stop && avplay.stop(args[1]);
                    break;
                case 'requestNativePlaybackCheckpoints':
                    deliverCheckpoints();
                    break;
                case 'acknowledgeNativePlaybackCheckpoint':
                    if (typeof args[1] === 'string') acknowledgeCheckpoint(args[1]);
                    break;
                case 'checkExternalPlayback':
                    // Tizen TV has no VLC / MX Player handoff.
                    dispatch('iptvnator:android-external-playback', {
                        id: args[1],
                        available: false,
                    });
                    break;
                case 'chooseExternalPlayback':
                case 'openExternal':
                    showToast('Use the built-in SmartView Samsung TV player.');
                    break;
                case 'onPlaybackError':
                case 'onUrlCopied':
                    // Suppress automatic external-player error dialogs on Samsung TV.
                    break;
                case 'setKeepScreenOn':
                    platform && platform.setKeepScreenOn && platform.setKeepScreenOn(args[1] === true);
                    break;
                case 'exitApp':
                    platform && platform.exitApp && platform.exitApp();
                    break;
                case 'showExitHint':
                    showToast('Press Back again to exit SmartView');
                    break;
                case 'toast':
                    showToast(args[1]);
                    break;
                default:
                    break;
            }
        }

        function install() {
            w.iptvnatorAndroidPlaybackEnabled = true;
            w.iptvnatorAndroidScopedCheckpoints = true;
            w.__tvShellTouchLayout = false;
            w.__tvShellViewport =
                'width=1280, initial-scale=1.5, minimum-scale=1.5, maximum-scale=1.5, user-scalable=no';
            w.TvShell = { postMessage: postMessage };
            if (typeof w.addEventListener === 'function') {
                w.addEventListener('smartview:content-policy-revoked', function () {
                    if (lastRequestId && avplay && typeof avplay.stop === 'function') {
                        avplay.stop(lastRequestId);
                    }
                });
            }
        }

        return {
            install: install,
            postMessage: postMessage,
            emitResult: emitResult,
            saveCheckpoint: saveCheckpoint,
        };
    }

    root.__smartViewTizenBridge = {
        createBridge: createBridge,
        init: function () {
            var avplay = root.__smartViewTizenAvplay;
            var platform = root.__smartViewTizenPlatform;
            var bridge = createBridge({
                window: root,
                avplay: avplay,
                platform: platform,
            });
            if (avplay && typeof avplay.setCallbacks === 'function') {
                avplay.setCallbacks({
                    onResult: function (id, result) {
                        bridge.emitResult(id, result);
                    },
                    onCheckpoint: function (entry) {
                        bridge.saveCheckpoint(entry);
                    },
                    setKeepScreenOn: function (on) {
                        if (platform && typeof platform.setKeepScreenOn === 'function') {
                            platform.setKeepScreenOn(on, root);
                        }
                    },
                });
            }
            bridge.install();
            return bridge;
        },
    };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { createBridge: createBridge, CHECKPOINT_KEY: CHECKPOINT_KEY };
    }
})(typeof window !== 'undefined' ? window : globalThis);
