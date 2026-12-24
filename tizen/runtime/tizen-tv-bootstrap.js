/*
 * SmartView — Samsung Tizen bootstrap.
 * Connects platform detection, local networking adapter, AVPlay native player,
 * and TvShell bridge before the Angular SmartView app boots.
 */
(function (root) {
    'use strict';

    if (root.__smartViewTizenNetwork && typeof root.__smartViewTizenNetwork.init === 'function') {
        root.__smartViewTizenNetwork.init();
    }

    var platform = root.__smartViewTizenPlatform;
    var bridgeModule = root.__smartViewTizenBridge;

    // Create wired AVPlay + Bridge instance so results & checkpoints route cleanly.
    var avplay = root.__smartViewTizenAvplay;
    if (
        bridgeModule &&
        typeof bridgeModule.createBridge === 'function' &&
        avplay &&
        typeof avplay.open === 'function'
    ) {
        var bridge = bridgeModule.createBridge({
            window: root,
            avplay: avplay,
            platform: platform,
        });
        if (typeof avplay.setCallbacks === 'function') {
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
    }

    if (platform && typeof platform.init === 'function') {
        platform.init();
    }

    if (root.console && root.console.info && platform) {
        var info = platform.getDeviceInfo(root);
        root.console.info(
            '[SmartView Tizen] initialized',
            info.model,
            'Tizen=' + (info.tizenVersion || 'unknown'),
            'AVPlay=' + info.avplayAvailable,
            'WebCrypto=' + info.cryptoSubtleAvailable
        );
    }

    root.__smartViewTizenReady = true;
})(typeof window !== 'undefined' ? window : globalThis);
