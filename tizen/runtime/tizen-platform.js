/*
 * SmartView — Samsung Tizen platform adapter.
 * Handles Tizen detection, Samsung Smart Remote & traditional remote keys,
 * TV model/capability inspection, screensaver control, and app lifecycle.
 */
(function (root) {
    'use strict';

    if (root.__smartViewTizenPlatform) {
        return;
    }

    var REMOTE_KEYS = [
        'MediaPlay',
        'MediaPause',
        'MediaPlayPause',
        'MediaStop',
        'MediaRewind',
        'MediaFastForward',
        'ChannelUp',
        'ChannelDown',
        'ColorF0Red',
        'ColorF1Green',
        'ColorF2Yellow',
        'ColorF3Blue',
        'Info',
        '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    ];

    // Official Samsung Tizen TV key codes.
    var KEY = {
        RETURN: 10009,
        EXIT: 10182,
        PLAY: 415,
        PAUSE: 19,
        PLAY_PAUSE: 10252,
        STOP: 413,
        REWIND: 412,
        FAST_FORWARD: 417,
        CH_UP: 427,
        CH_DOWN: 428,
        INFO: 457,
        RED: 403,
        GREEN: 404,
        YELLOW: 405,
        BLUE: 406,
    };

    function detectTizen(win) {
        var ua = (win && win.navigator && win.navigator.userAgent) || '';
        return Boolean(
            (win && win.tizen) ||
            (win && win.webapis) ||
            /Tizen|SMART-TV|SmartTV/i.test(ua)
        );
    }

    function safeCall(fn, fallback) {
        try {
            var value = fn();
            return value === undefined || value === null ? fallback : value;
        } catch (_err) {
            return fallback;
        }
    }

    function getDeviceInfo(win) {
        var w = win || root;
        var model = safeCall(function () {
            return w.webapis.productinfo.getRealModel();
        }, '');
        var modelCode = safeCall(function () {
            return w.webapis.productinfo.getModelCode();
        }, '');
        var firmware = safeCall(function () {
            return w.webapis.productinfo.getFirmware();
        }, '');
        var productVersion = safeCall(function () {
            return w.webapis.productinfo.getVersion();
        }, '');
        var tizenVersion = safeCall(function () {
            return w.tizen.systeminfo.getCapability(
                'http://tizen.org/feature/platform.version'
            );
        }, '');
        var uhdSupported = safeCall(function () {
            return Boolean(w.webapis.productinfo.isUdPanelSupported());
        }, false);
        var hdrSupported = safeCall(function () {
            return Boolean(w.webapis.avinfo.isHdrTvSupport());
        }, false);
        var displayName = model
            ? 'SmartView Samsung TV (' + model + ')'
            : 'SmartView Samsung TV';
        return {
            platform: 'samsung-tizen',
            model: model || modelCode || 'Samsung Tizen TV',
            modelCode: modelCode,
            firmware: firmware,
            productVersion: productVersion,
            tizenVersion: tizenVersion,
            uhdSupported: uhdSupported,
            hdrSupported: hdrSupported,
            displayName: displayName,
            cryptoSubtleAvailable: Boolean(
                w.crypto && w.crypto.subtle && typeof w.crypto.subtle.generateKey === 'function'
            ),
            indexedDbAvailable: typeof w.indexedDB !== 'undefined',
            avplayAvailable: Boolean(w.webapis && w.webapis.avplay),
        };
    }

    function registerRemoteKeys(win) {
        var w = win || root;
        var registered = [];
        var failed = [];
        var inputDevice = w.tizen && w.tizen.tvinputdevice;
        if (!inputDevice || typeof inputDevice.registerKey !== 'function') {
            return { registered: registered, failed: failed };
        }
        for (var i = 0; i < REMOTE_KEYS.length; i += 1) {
            var name = REMOTE_KEYS[i];
            try {
                inputDevice.registerKey(name);
                registered.push(name);
            } catch (_err) {
                failed.push(name);
            }
        }
        return { registered: registered, failed: failed };
    }

    function setKeepScreenOn(on, win) {
        var w = win || root;
        var appcommon = w.webapis && w.webapis.appcommon;
        if (!appcommon || typeof appcommon.setScreenSaver !== 'function') {
            return false;
        }
        return safeCall(function () {
            var state = on
                ? appcommon.AppCommonScreenSaverState.SCREEN_SAVER_OFF
                : appcommon.AppCommonScreenSaverState.SCREEN_SAVER_ON;
            appcommon.setScreenSaver(state);
            return true;
        }, false);
    }

    function exitApp(win) {
        var w = win || root;
        if (
            w.tizen &&
            w.tizen.application &&
            typeof w.tizen.application.getCurrentApplication === 'function'
        ) {
            safeCall(function () {
                w.tizen.application.getCurrentApplication().exit();
            }, undefined);
            return true;
        }
        return false;
    }

    function dispatchChannelKey(direction, win) {
        var doc = (win || root).document;
        if (!doc || !doc.body) return false;
        var key = direction > 0 ? 'PageUp' : 'PageDown';
        try {
            doc.activeElement &&
                doc.activeElement.dispatchEvent(
                    new KeyboardEvent('keydown', { key: key, bubbles: true, cancelable: true })
                );
            return true;
        } catch (_err) {
            return false;
        }
    }

    function installKeyHandler(win) {
        var w = win || root;
        if (!w.document || typeof w.document.addEventListener !== 'function') return;
        w.document.addEventListener(
            'keydown',
            function (event) {
                var code = event.keyCode;
                if (w.__smartViewTizenAvplay && w.__smartViewTizenAvplay.handleKey(code, event)) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                var tvShell = w.__tvShell;
                switch (code) {
                    case KEY.RETURN:
                        event.preventDefault();
                        event.stopPropagation();
                        if (tvShell && typeof tvShell.back === 'function') {
                            tvShell.back();
                        } else if (w.history && w.history.length > 1) {
                            w.history.back();
                        } else {
                            exitApp(w);
                        }
                        break;
                    case KEY.EXIT:
                        event.preventDefault();
                        exitApp(w);
                        break;
                    case KEY.PLAY:
                        event.preventDefault();
                        tvShell && tvShell.media && tvShell.media('play');
                        break;
                    case KEY.PAUSE:
                        event.preventDefault();
                        tvShell && tvShell.media && tvShell.media('pause');
                        break;
                    case KEY.PLAY_PAUSE:
                        event.preventDefault();
                        tvShell && tvShell.media && tvShell.media('playpause');
                        break;
                    case KEY.STOP:
                        event.preventDefault();
                        tvShell && tvShell.media && tvShell.media('stop');
                        break;
                    case KEY.REWIND:
                        event.preventDefault();
                        tvShell && tvShell.media && tvShell.media('rewind');
                        break;
                    case KEY.FAST_FORWARD:
                        event.preventDefault();
                        tvShell && tvShell.media && tvShell.media('fastforward');
                        break;
                    case KEY.CH_UP:
                        event.preventDefault();
                        dispatchChannelKey(1, w);
                        break;
                    case KEY.CH_DOWN:
                        event.preventDefault();
                        dispatchChannelKey(-1, w);
                        break;
                    case KEY.INFO:
                        event.preventDefault();
                        tvShell && tvShell.menu && tvShell.menu();
                        break;
                    default:
                        break;
                }
            },
            true
        );
    }

    function installLifecycleHandler(win) {
        var w = win || root;
        if (!w.document || typeof w.document.addEventListener !== 'function') return;
        w.document.addEventListener('visibilitychange', function () {
            var hidden = Boolean(w.document.hidden);
            if (w.__tvShell && typeof w.__tvShell.setForeground === 'function') {
                w.__tvShell.setForeground(!hidden);
            }
            if (w.__smartViewTizenAvplay) {
                if (hidden) {
                    w.__smartViewTizenAvplay.onSuspend();
                } else {
                    w.__smartViewTizenAvplay.onResume();
                }
            }
        });
    }

    var platform = {
        KEY: KEY,
        REMOTE_KEYS: REMOTE_KEYS,
        isTizen: detectTizen(root),
        detectTizen: detectTizen,
        getDeviceInfo: getDeviceInfo,
        registerRemoteKeys: registerRemoteKeys,
        setKeepScreenOn: setKeepScreenOn,
        exitApp: exitApp,
        init: function () {
            if (!platform.isTizen) return false;
            registerRemoteKeys(root);
            installKeyHandler(root);
            installLifecycleHandler(root);
            return true;
        },
    };

    root.__smartViewTizenPlatform = platform;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = platform;
    }
})(typeof window !== 'undefined' ? window : globalThis);
