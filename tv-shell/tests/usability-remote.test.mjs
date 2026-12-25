import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..', '..');

const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('Android exit toast matches exact SmartView message', () => {
    const strings = read('tv-shell/android/app/src/main/res/values/strings.xml');
    assert.match(
        strings,
        /<string name="press_back_again">Press Back again to exit SmartView\.<\/string>/
    );
});

test('MainActivity forwards TV colored/guide/info keys and exits cleanly releasing native playback', () => {
    const java = read('tv-shell/android/app/src/main/java/org/tvshell/iptvnator/ui/MainActivity.java');
    const bridge = read('tv-shell/android/app/src/main/java/org/tvshell/iptvnator/ui/TvShellBridge.java');
    assert.match(java, /KEYCODE_PROG_RED/);
    assert.match(java, /KEYCODE_PROG_GREEN/);
    assert.match(java, /KEYCODE_PROG_YELLOW/);
    assert.match(java, /KEYCODE_PROG_BLUE/);
    assert.match(java, /KEYCODE_GUIDE/);
    assert.match(java, /KEYCODE_INFO/);
    assert.match(java, /void exitApp\(\)/);
    assert.match(java, /NativePlayerActivity\.finishRequest/);
    assert.match(bridge, /activity\.exitApp\(\)/);
});

test('tv.js includes customizable mappings, conflict protection, async detail focus waiter, and 2s double-press exit', () => {
    const tv = read('tv-shell/android/app/src/main/assets/tvshell/tv.js');
    assert.match(tv, /smartview_tv_remote_mappings_v1/);
    assert.match(tv, /api\.getRemoteMappings\s*=/);
    assert.match(tv, /api\.setRemoteMapping\s*=/);
    assert.match(tv, /api\.resetRemoteMappings\s*=/);
    assert.match(tv, /api\.setMappingCaptureActive\s*=/);
    assert.match(tv, /api\.describeKeyAction\s*=/);
    assert.match(tv, /api\.handleMappedKey\s*=/);
    assert.match(tv, /PROTECTED_KEYS\s*=\s*\{\s*ArrowUp:\s*true/);
    assert.match(tv, /error:\s*'conflict'/);
    assert.match(tv, /exitArmedUntil\s*=\s*now\s*\+\s*2000/);
    assert.match(tv, /startPendingDetailFocus/);
    assert.match(tv, /cancelPendingDetailFocus/);
    assert.match(tv, /lastEpisodeBySeriesPath/);
    assert.match(tv, /html\.android-tv-shell\s+\.content-container\s+\.video-player/);
    assert.match(tv, /__tvshellMapped\s*=\s*true/);
});

test('Live TV enforces list view only with zero grid toggle', () => {
    const stalkerHtml = read(
        'libs/portal/stalker/feature/src/lib/stalker-live-stream-layout/stalker-itv-all-items.component.html'
    );
    const xtreamHtml = read(
        'libs/portal/xtream/feature/src/lib/live-stream-layout/live-stream-layout.component.html'
    );
    assert.doesNotMatch(stalkerHtml, /mat-button-toggle-group/);
    assert.doesNotMatch(stalkerHtml, /app-grid-list/);
    assert.match(stalkerHtml, /app-channel-list-item/);
    assert.doesNotMatch(xtreamHtml, /live-all-items-grid/);
    assert.match(xtreamHtml, /live-all-items-list/);
    assert.match(xtreamHtml, /app-channel-list-item/);
});

test('Hide/Unhide category lock menu is removed outside Settings -> Parental Controls', () => {
    const groupsHtml = read(
        'libs/ui/components/src/lib/channel-list-container/groups-view/groups-view.component.html'
    );
    const parentalHtml = read(
        'libs/workspace/settings/feature/src/lib/settings-parental-section.component.html'
    );
    const parentalContent = read(
        'libs/workspace/settings/feature/src/lib/settings-parental-content.component.ts'
    );
    assert.doesNotMatch(groupsHtml, /app-category-lock-menu/);
    assert.match(parentalHtml, /app-settings-parental-content/);
    assert.match(parentalContent, /Live TV Categories/);
    assert.match(parentalContent, /Live TV Channels/);
    assert.match(parentalContent, /Movie Categories/);
    assert.match(parentalContent, /Movies/);
    assert.match(parentalContent, /Series Categories/);
    assert.match(parentalContent, /Series/);
    assert.match(parentalContent, /confirmPin/);
});

test('Settings -> Remote Control includes customization, conflict prompt, and test checklist', () => {
    const remoteTs = read(
        'libs/workspace/settings/feature/src/lib/settings-tv-remote-section.component.ts'
    );
    assert.match(remoteTs, /Customize Remote Buttons/);
    assert.match(remoteTs, /tv-remote-conflict-banner/);
    assert.match(remoteTs, /tv-remote-test-checklist/);
    assert.match(remoteTs, /Assigned Action:/);
    assert.match(remoteTs, /Protected/);
});
