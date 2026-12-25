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
    time: string;
}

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
                grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
                gap: 8px 16px;
                margin-top: 8px;
            }
            .tv-remote-key-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 8px 10px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.08);
            }
            .tv-remote-key-badge {
                font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                font-size: 12px;
                padding: 2px 8px;
                border-radius: 6px;
                background: rgba(124, 196, 255, 0.14);
                white-space: nowrap;
            }
            .tv-remote-test-box {
                margin-top: 10px;
                padding: 12px 14px;
                border-radius: 10px;
                border: 1px dashed rgba(124, 196, 255, 0.45);
                font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                font-size: 13px;
            }
        `,
    ],
    template: `
        <section class="settings-group" id="tv-remote">
            <header class="settings-group__header">
                <h1>Remote Control</h1>
                <p>
                    TV remote navigation status, supported button shortcuts,
                    and live button testing.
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
                                        ? 'Active — Android TV Bluetooth and IR remotes are handled natively.'
                                        : 'Ready — Directional keys and keyboard remote controls are enabled.'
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
                                Clears saved TV focus positions and last
                                selected Live TV category memory.
                            </p>
                        </div>
                        <div class="setting-item__control">
                            <button
                                type="button"
                                mat-stroked-button
                                data-test-id="reset-tv-remote-prefs"
                                (click)="resetRemotePreferences()"
                            >
                                Reset to defaults
                            </button>
                        </div>
                    </div>
                    @if (resetNotice()) {
                        <p style="margin: 0 0 8px 0; font-size: 13px;">
                            {{ resetNotice() }}
                        </p>
                    }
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
                                Shows the last key event delivered to SmartView
                                by Android. System-reserved buttons (Power,
                                Volume, Home) are handled by Android OS.
                            </p>
                            <div
                                class="tv-remote-test-box"
                                data-test-id="tv-remote-last-key"
                                tabindex="0"
                            >
                                @if (lastKey(); as k) {
                                    Key: <strong>{{ k.key }}</strong> · Code:
                                    <strong>{{ k.code }}</strong> · KeyCode:
                                    <strong>{{ k.keyCode }}</strong> ·
                                    {{ k.time }}
                                } @else {
                                    Waiting for remote button press...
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
    protected readonly lastKey = signal<DetectedKeyEvent | null>(null);
    protected readonly resetNotice = signal('');

    protected readonly shortcuts = [
        { button: 'D-pad Arrows', action: 'Move focus directly' },
        { button: 'OK / Enter', action: 'Select / Play / Open controls' },
        { button: 'Back', action: 'Return to previous logical screen' },
        { button: 'Settings / Menu', action: 'Open Settings or menu' },
        { button: 'Play / Pause', action: 'Toggle playback' },
        { button: 'Fast Forward', action: 'Seek forward (+30s)' },
        { button: 'Rewind', action: 'Seek backward (-15s)' },
        { button: 'CH+ / CH-', action: 'Next / Previous channel or episode' },
        { button: '0 – 9', action: 'Numeric PIN entry & input' },
    ];

    constructor() {
        if (typeof window === 'undefined') return;
        const onKey = (ev: KeyboardEvent) => {
            this.lastKey.set({
                key: ev.key || '(unknown)',
                code: ev.code || '(none)',
                keyCode: ev.keyCode || 0,
                time: new Date().toLocaleTimeString(),
            });
        };
        window.addEventListener('keydown', onKey, true);
        this.destroyRef.onDestroy(() =>
            window.removeEventListener('keydown', onKey, true)
        );
    }

    protected resetRemotePreferences(): void {
        const tv = (
            window as unknown as {
                __tvShell?: { resetRemotePreferences?: () => boolean };
            }
        ).__tvShell;
        tv?.resetRemotePreferences?.();
        this.resetNotice.set('Remote focus preferences reset to defaults.');
        setTimeout(() => this.resetNotice.set(''), 4000);
    }
}
