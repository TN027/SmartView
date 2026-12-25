import {
    ChangeDetectionStrategy,
    Component,
    DestroyRef,
    inject,
    signal,
    ViewEncapsulation,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';

interface DetectedKeyEvent {
    key: string;
    code: string;
    keyCode: number;
    assignedAction: string;
    recognized: boolean;
    isProtected: boolean;
    time: string;
}

interface RemoteMappingRow {
    action: string;
    label: string;
    key: string;
    keyCode: number;
    defaultKey: string;
    defaultKeyCode: number;
}

interface PendingConflict {
    action: string;
    actionLabel: string;
    key: string;
    keyCode: number;
    conflictLabel: string;
}

interface TvShellRemoteBridge {
    getRemoteMappings?: () => RemoteMappingRow[];
    setRemoteMapping?: (
        action: string,
        key: string,
        keyCode: number,
        force?: boolean
    ) => {
        ok: boolean;
        error?: string;
        conflictWith?: { action: string; label: string };
    };
    resetRemoteMappings?: () => RemoteMappingRow[];
    resetRemotePreferences?: () => boolean;
    setMappingCaptureActive?: (active: boolean) => boolean;
    describeKeyAction?: (
        key: string,
        keyCode: number
    ) => {
        action: string;
        label: string;
        recognized: boolean;
        isProtected: boolean;
    };
}

const FALLBACK_ACTIONS: RemoteMappingRow[] = [
    { action: 'back', label: 'Back / Exit', key: 'Escape', keyCode: 27, defaultKey: 'Escape', defaultKeyCode: 27 },
    { action: 'menu', label: 'Context Menu', key: 'ContextMenu', keyCode: 93, defaultKey: 'ContextMenu', defaultKeyCode: 93 },
    { action: 'settings', label: 'Open Settings', key: 'Settings', keyCode: 0, defaultKey: 'Settings', defaultKeyCode: 0 },
    { action: 'home', label: 'Home / Dashboard', key: 'ColorF0Red', keyCode: 403, defaultKey: 'ColorF0Red', defaultKeyCode: 403 },
    { action: 'search', label: 'Search', key: 'ColorF1Green', keyCode: 404, defaultKey: 'ColorF1Green', defaultKeyCode: 404 },
    { action: 'favorites', label: 'Favorites', key: 'ColorF2Yellow', keyCode: 405, defaultKey: 'ColorF2Yellow', defaultKeyCode: 405 },
    { action: 'live_tv', label: 'Live TV', key: 'Guide', keyCode: 458, defaultKey: 'Guide', defaultKeyCode: 458 },
    { action: 'movies', label: 'Movies', key: '', keyCode: 0, defaultKey: '', defaultKeyCode: 0 },
    { action: 'series', label: 'Series', key: '', keyCode: 0, defaultKey: '', defaultKeyCode: 0 },
    { action: 'play_pause', label: 'Play / Pause', key: 'MediaPlayPause', keyCode: 179, defaultKey: 'MediaPlayPause', defaultKeyCode: 179 },
    { action: 'fast_forward', label: 'Fast Forward (+30s)', key: 'MediaFastForward', keyCode: 228, defaultKey: 'MediaFastForward', defaultKeyCode: 228 },
    { action: 'rewind', label: 'Rewind (-15s)', key: 'MediaRewind', keyCode: 227, defaultKey: 'MediaRewind', defaultKeyCode: 227 },
    { action: 'channel_up', label: 'Channel Up', key: 'ChannelUp', keyCode: 427, defaultKey: 'ChannelUp', defaultKeyCode: 427 },
    { action: 'channel_down', label: 'Channel Down', key: 'ChannelDown', keyCode: 428, defaultKey: 'ChannelDown', defaultKeyCode: 428 },
    { action: 'next_episode', label: 'Next Episode', key: 'MediaTrackNext', keyCode: 176, defaultKey: 'MediaTrackNext', defaultKeyCode: 176 },
    { action: 'previous_episode', label: 'Previous Episode', key: 'MediaTrackPrevious', keyCode: 177, defaultKey: 'MediaTrackPrevious', defaultKeyCode: 177 },
    { action: 'aspect_ratio', label: 'Aspect Ratio / Picture Mode', key: 'Info', keyCode: 457, defaultKey: 'Info', defaultKeyCode: 457 },
    { action: 'audio_track', label: 'Audio Track', key: '', keyCode: 0, defaultKey: '', defaultKeyCode: 0 },
    { action: 'subtitle_track', label: 'Subtitle Track', key: 'ColorF3Blue', keyCode: 406, defaultKey: 'ColorF3Blue', defaultKeyCode: 406 },
];

const PROTECTED_KEY_NAMES = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Enter',
]);

@Component({
    selector: 'app-settings-tv-remote-section',
    imports: [MatButtonModule, MatIconModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
    styles: [
        `
            :host {
                display: contents;
            }
            .tv-remote-key-table {
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
                gap: 8px 14px;
                margin-top: 8px;
            }
            .tv-remote-key-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                padding: 8px 12px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.08);
            }
            .tv-remote-key-row--active {
                border-color: rgba(124, 196, 255, 0.75);
                background: rgba(124, 196, 255, 0.08);
            }
            .tv-remote-key-meta {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
            }
            .tv-remote-key-actions {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-shrink: 0;
            }
            .tv-remote-key-badge {
                font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                font-size: 12px;
                padding: 2px 8px;
                border-radius: 6px;
                background: rgba(124, 196, 255, 0.14);
                white-space: nowrap;
            }
            .tv-remote-key-badge--protected {
                background: rgba(129, 199, 132, 0.16);
                color: #a5d6a7;
            }
            .tv-remote-key-badge--warn {
                background: rgba(255, 183, 77, 0.16);
                color: #ffcc80;
            }
            .tv-remote-test-box {
                margin-top: 10px;
                padding: 12px 14px;
                border-radius: 10px;
                border: 1px dashed rgba(124, 196, 255, 0.45);
                font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                font-size: 13px;
                line-height: 1.5;
            }
            .tv-remote-checklist {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                margin-top: 10px;
            }
            .tv-remote-check-chip {
                font-size: 12px;
                padding: 4px 10px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                opacity: 0.72;
            }
            .tv-remote-check-chip--ok {
                opacity: 1;
                border-color: rgba(129, 199, 132, 0.7);
                background: rgba(129, 199, 132, 0.16);
                color: #c8e6c9;
            }
            .tv-remote-banner {
                margin: 10px 0;
                padding: 10px 14px;
                border-radius: 8px;
                border: 1px solid rgba(255, 183, 77, 0.5);
                background: rgba(255, 183, 77, 0.1);
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
            }
        `,
    ],
    template: `
        <section class="settings-group" id="tv-remote">
            <header class="settings-group__header">
                <h1>Remote Control</h1>
                <p>
                    TV remote navigation status, customizable button mappings,
                    button instructions, and live button testing.
                </p>
            </header>

            <section class="settings-section">
                <div class="settings-card">
                    <div class="setting-item" data-setting-id="tv-remote-status">
                        <div class="setting-item__meta">
                            <div class="setting-item__title">
                                Remote Navigation Status
                            </div>
                            <p>
                                {{
                                    isAndroidShell
                                        ? 'Active — Android TV Bluetooth and IR remotes are handled natively with single-press protection.'
                                        : 'Ready — Directional keys, Enter/OK, and customizable shortcuts are enabled.'
                                }}
                            </p>
                        </div>
                        <div class="setting-item__control">
                            <span class="tv-remote-key-badge">{{
                                isAndroidShell ? 'ACTIVE (TV)' : 'READY'
                            }}</span>
                        </div>
                    </div>

                    <div class="setting-item" data-setting-id="tv-remote-reset">
                        <div class="setting-item__meta">
                            <div class="setting-item__title">
                                Reset Remote Preferences
                            </div>
                            <p>
                                Restores default button assignments and clears
                                saved TV focus, scroll, and category memory.
                            </p>
                        </div>
                        <div class="setting-item__control">
                            <button
                                type="button"
                                mat-stroked-button
                                data-test-id="reset-tv-remote-prefs"
                                (click)="resetRemotePreferences()"
                            >
                                Reset to Defaults
                            </button>
                        </div>
                    </div>
                    @if (notice()) {
                        <p
                            style="margin: 0 0 8px 0; font-size: 13px;"
                            data-test-id="tv-remote-notice"
                        >
                            {{ notice() }}
                        </p>
                    }
                </div>
            </section>

            <section class="settings-section">
                <div class="settings-section__header">
                    <h2>Customize Remote Buttons</h2>
                </div>
                <div class="settings-card">
                    @if (capturingAction(); as cap) {
                        <div
                            class="tv-remote-banner"
                            data-test-id="tv-remote-capture-banner"
                        >
                            <span>
                                Press any remote button to assign to
                                <strong>{{ cap.label }}</strong>
                                (directional arrows and OK are protected).
                            </span>
                            <button
                                type="button"
                                mat-stroked-button
                                (click)="cancelCapture()"
                            >
                                Cancel
                            </button>
                        </div>
                    }
                    @if (pendingConflict(); as conflict) {
                        <div
                            class="tv-remote-banner"
                            data-test-id="tv-remote-conflict-banner"
                        >
                            <span>
                                <strong>{{ conflict.key }}</strong> is already
                                assigned to
                                <strong>{{ conflict.conflictLabel }}</strong
                                >. Replace it?
                            </span>
                            <div style="display: flex; gap: 8px;">
                                <button
                                    type="button"
                                    mat-flat-button
                                    data-test-id="tv-remote-confirm-replace"
                                    (click)="confirmConflictReplace()"
                                >
                                    Replace
                                </button>
                                <button
                                    type="button"
                                    mat-stroked-button
                                    (click)="cancelConflict()"
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    }

                    <div class="tv-remote-key-table">
                        @for (row of protectedControls; track row.button) {
                            <div class="tv-remote-key-row">
                                <div class="tv-remote-key-meta">
                                    <span>{{ row.action }}</span>
                                    <small style="opacity: 0.7">{{
                                        row.button
                                    }}</small>
                                </div>
                                <span
                                    class="tv-remote-key-badge tv-remote-key-badge--protected"
                                    >Protected</span
                                >
                            </div>
                        }
                    </div>

                    <div class="tv-remote-key-table" style="margin-top: 14px;">
                        @for (item of mappings(); track item.action) {
                            <div
                                class="tv-remote-key-row"
                                [class.tv-remote-key-row--active]="
                                    capturingAction()?.action === item.action
                                "
                                [attr.data-test-id]="
                                    'tv-mapping-row-' + item.action
                                "
                            >
                                <div class="tv-remote-key-meta">
                                    <span>{{ item.label }}</span>
                                    <span
                                        class="tv-remote-key-badge"
                                        style="width: fit-content;"
                                        >{{
                                            item.key || 'Unassigned'
                                        }}</span
                                    >
                                </div>
                                <div class="tv-remote-key-actions">
                                    <button
                                        type="button"
                                        mat-stroked-button
                                        [attr.data-test-id]="
                                            'tv-mapping-change-' + item.action
                                        "
                                        (click)="startCapture(item)"
                                    >
                                        {{
                                            capturingAction()?.action ===
                                            item.action
                                                ? 'Listening...'
                                                : 'Change'
                                        }}
                                    </button>
                                </div>
                            </div>
                        }
                    </div>
                </div>
            </section>

            <section class="settings-section">
                <div class="settings-section__header">
                    <h2>Remote Button Test</h2>
                </div>
                <div class="settings-card">
                    <div class="setting-item" data-setting-id="tv-remote-test">
                        <div class="setting-item__meta">
                            <div class="setting-item__title">
                                Press any remote button
                            </div>
                            <p>
                                Displays the last detected button, key code,
                                assigned SmartView action, and recognition
                                status. System-reserved buttons (Power, Volume,
                                Home) are controlled by Android OS.
                            </p>
                            <div
                                class="tv-remote-test-box"
                                data-test-id="tv-remote-last-key"
                                tabindex="0"
                            >
                                @if (lastKey(); as k) {
                                    <div>
                                        Key: <strong>{{ k.key }}</strong> ·
                                        Code: <strong>{{ k.code }}</strong> ·
                                        KeyCode:
                                        <strong>{{ k.keyCode }}</strong>
                                    </div>
                                    <div>
                                        Assigned Action:
                                        <strong>{{ k.assignedAction }}</strong>
                                        · Status:
                                        <span
                                            class="tv-remote-key-badge"
                                            [class.tv-remote-key-badge--protected]="
                                                k.recognized
                                            "
                                            [class.tv-remote-key-badge--warn]="
                                                !k.recognized
                                            "
                                            >{{
                                                k.recognized
                                                    ? 'Recognized'
                                                    : 'Unrecognized / Unassigned'
                                            }}</span
                                        >
                                        · {{ k.time }}
                                    </div>
                                } @else {
                                    Waiting for remote button press...
                                }
                            </div>
                            <div
                                class="tv-remote-checklist"
                                data-test-id="tv-remote-test-checklist"
                            >
                                @for (btn of testButtons; track btn.key) {
                                    <span
                                        class="tv-remote-check-chip"
                                        [class.tv-remote-check-chip--ok]="
                                            testedKeys().has(btn.key)
                                        "
                                    >
                                        {{
                                            testedKeys().has(btn.key)
                                                ? '✓ '
                                                : ''
                                        }}{{ btn.label }}
                                    </span>
                                }
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <section class="settings-section">
                <div class="settings-section__header">
                    <h2>Button Instructions</h2>
                </div>
                <div class="settings-card">
                    <div class="tv-remote-key-table">
                        @for (row of shortcuts; track row.button) {
                            <div class="tv-remote-key-row">
                                <span>{{ row.action }}</span>
                                <span class="tv-remote-key-badge">{{
                                    row.button
                                }}</span>
                            </div>
                        }
                    </div>
                </div>
            </section>
        </section>
    `,
})
export class SettingsTvRemoteSectionComponent {
    private readonly destroyRef = inject(DestroyRef);
    protected readonly isAndroidShell =
        typeof window !== 'undefined' &&
        typeof (window as unknown as { TvShell?: { postMessage?: unknown } })
            .TvShell?.postMessage === 'function';

    protected readonly mappings = signal<RemoteMappingRow[]>(this.readMappings());
    protected readonly lastKey = signal<DetectedKeyEvent | null>(null);
    protected readonly testedKeys = signal<Set<string>>(new Set());
    protected readonly capturingAction = signal<RemoteMappingRow | null>(null);
    protected readonly pendingConflict = signal<PendingConflict | null>(null);
    protected readonly notice = signal('');

    protected readonly protectedControls = [
        { button: 'ArrowUp / Down / Left / Right', action: 'Directional Navigation' },
        { button: 'Enter / DPAD Center', action: 'OK / Select / Play' },
    ];

    protected readonly testButtons = [
        { key: 'ArrowUp', label: 'Up' },
        { key: 'ArrowDown', label: 'Down' },
        { key: 'ArrowLeft', label: 'Left' },
        { key: 'ArrowRight', label: 'Right' },
        { key: 'Enter', label: 'OK' },
        { key: 'Escape', label: 'Back' },
    ];

    protected readonly shortcuts = [
        { button: 'D-pad Arrows', action: 'Move focus directly in that direction' },
        { button: 'OK / Enter', action: 'Select item / Play in native player' },
        { button: 'Back (×2 at home)', action: 'Go back, or double-press to exit SmartView' },
        { button: 'Settings / Menu', action: 'Open Settings or context menu' },
        { button: 'Play / Pause', action: 'Toggle playback' },
        { button: 'Fast Forward / Rewind', action: 'Seek +30s / -15s' },
        { button: 'CH+ / CH-', action: 'Next / Previous channel or episode' },
        { button: '0 – 9', action: 'Numeric PIN entry & input' },
    ];

    constructor() {
        if (typeof window === 'undefined') return;
        const onKey = (ev: KeyboardEvent) => {
            const key = ev.key || '(unknown)';
            const keyCode = ev.keyCode || 0;
            const bridge = this.tvBridge();
            const desc = bridge?.describeKeyAction?.(key, keyCode) ?? {
                action: '',
                label: PROTECTED_KEY_NAMES.has(key) ? 'Navigation (Protected)' : 'Unassigned',
                recognized: PROTECTED_KEY_NAMES.has(key),
                isProtected: PROTECTED_KEY_NAMES.has(key),
            };
            this.lastKey.set({
                key,
                code: ev.code || '(none)',
                keyCode,
                assignedAction: desc.label,
                recognized: desc.recognized,
                isProtected: desc.isProtected,
                time: new Date().toLocaleTimeString(),
            });
            const tracked = key === 'BrowserBack' ? 'Escape' : key;
            if (this.testButtons.some((b) => b.key === tracked)) {
                const next = new Set(this.testedKeys());
                next.add(tracked);
                this.testedKeys.set(next);
            }

            const cap = this.capturingAction();
            if (!cap) return;
            ev.preventDefault();
            ev.stopImmediatePropagation();
            if (PROTECTED_KEY_NAMES.has(key)) {
                this.flashNotice(
                    `${key} is protected for navigation and cannot be reassigned.`
                );
                return;
            }
            this.applyCapturedKey(cap, key, keyCode, false);
        };
        window.addEventListener('keydown', onKey, true);
        this.destroyRef.onDestroy(() => {
            window.removeEventListener('keydown', onKey, true);
            this.tvBridge()?.setMappingCaptureActive?.(false);
        });
    }

    protected startCapture(item: RemoteMappingRow): void {
        this.pendingConflict.set(null);
        this.capturingAction.set(item);
        this.tvBridge()?.setMappingCaptureActive?.(true);
    }

    protected cancelCapture(): void {
        this.capturingAction.set(null);
        this.tvBridge()?.setMappingCaptureActive?.(false);
    }

    protected confirmConflictReplace(): void {
        const conflict = this.pendingConflict();
        if (!conflict) return;
        const target = this.mappings().find((m) => m.action === conflict.action);
        this.pendingConflict.set(null);
        if (target) {
            this.applyCapturedKey(target, conflict.key, conflict.keyCode, true);
        }
    }

    protected cancelConflict(): void {
        this.pendingConflict.set(null);
    }

    protected resetRemotePreferences(): void {
        const bridge = this.tvBridge();
        this.cancelCapture();
        this.pendingConflict.set(null);
        bridge?.resetRemotePreferences?.();
        bridge?.resetRemoteMappings?.();
        this.mappings.set(this.readMappings());
        this.testedKeys.set(new Set());
        this.flashNotice(
            'Remote button mappings and focus preferences reset to defaults.'
        );
    }

    private applyCapturedKey(
        target: RemoteMappingRow,
        key: string,
        keyCode: number,
        force: boolean
    ): void {
        const bridge = this.tvBridge();
        this.cancelCapture();
        if (!bridge?.setRemoteMapping) {
            const next = this.mappings().map((row) =>
                row.action === target.action ? { ...row, key, keyCode } : row
            );
            this.mappings.set(next);
            this.flashNotice(`Assigned ${key} to ${target.label}.`);
            return;
        }
        const res = bridge.setRemoteMapping(target.action, key, keyCode, force);
        if (!res.ok && res.error === 'conflict' && res.conflictWith) {
            this.pendingConflict.set({
                action: target.action,
                actionLabel: target.label,
                key,
                keyCode,
                conflictLabel: res.conflictWith.label,
            });
            return;
        }
        if (!res.ok) {
            this.flashNotice(`Could not assign ${key}: ${res.error || 'rejected'}.`);
            return;
        }
        this.mappings.set(this.readMappings());
        this.flashNotice(`Assigned ${key} to ${target.label}.`);
    }

    private readMappings(): RemoteMappingRow[] {
        const rows = this.tvBridge()?.getRemoteMappings?.();
        return Array.isArray(rows) && rows.length > 0
            ? rows
            : FALLBACK_ACTIONS.map((r) => ({ ...r }));
    }

    private tvBridge(): TvShellRemoteBridge | undefined {
        if (typeof window === 'undefined') return undefined;
        return (window as unknown as { __tvShell?: TvShellRemoteBridge }).__tvShell;
    }

    private flashNotice(msg: string): void {
        this.notice.set(msg);
        setTimeout(() => {
            if (this.notice() === msg) this.notice.set('');
        }, 4500);
    }
}
