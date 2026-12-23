#!/usr/bin/env node
/**
 * SmartView Desktop Development Launcher
 *
 * Starts (or reuses) the Angular frontend dev server on http://localhost:4200,
 * ensures backend workers and bundle are built, verifies better-sqlite3 loads
 * in the Electron runtime, and launches Electron with full stdout/stderr
 * diagnostics (avoiding nx-electron's silent unhandled rejection on port 4200
 * conflicts).
 *
 * Flags:
 *   --rebuild       Force rebuilding dist/apps/electron-backend even if present
 *   --skip-workers  Skip rebuilding workers/embedded-mpv (when Nx already ran them)
 *   --no-web        Do not auto-start the Angular dev server
 *   --check-only    Run preflight checks and exit without launching Electron
 *   -- <args...>    Extra arguments forwarded to Electron
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

const isWindows = process.platform === 'win32';
const pnpmBin = isWindows ? 'pnpm.cmd' : 'pnpm';
const FRONTEND_PORT = 4200;
const FRONTEND_URL = `http://localhost:${FRONTEND_PORT}`;
const REMOTE_DEBUGGING_PORT = 9222;
const BACKEND_ENTRY = path.join(
    workspaceRoot,
    'dist/apps/electron-backend/main.js'
);
const BACKEND_APP_ENTRY = path.join(
    workspaceRoot,
    'dist/apps/electron-backend/main.app.js'
);

const rawArgs = process.argv.slice(2);
const passthroughIndex = rawArgs.indexOf('--');
const scriptFlags = new Set(
    passthroughIndex === -1 ? rawArgs : rawArgs.slice(0, passthroughIndex)
);
const extraElectronArgs =
    passthroughIndex === -1 ? [] : rawArgs.slice(passthroughIndex + 1);

const forceRebuild = scriptFlags.has('--rebuild');
const skipWorkers = scriptFlags.has('--skip-workers');
const noWeb = scriptFlags.has('--no-web');
const checkOnly = scriptFlags.has('--check-only');

function log(msg) {
    process.stdout.write(`[smartview:desktop] ${msg}\n`);
}

function logError(msg) {
    process.stderr.write(`[smartview:desktop] ERROR: ${msg}\n`);
}

function probeUrl(url, timeoutMs = 1500) {
    return new Promise((resolve) => {
        const req = http.get(url, { timeout: timeoutMs }, (res) => {
            res.resume();
            resolve(res.statusCode !== undefined && res.statusCode < 500);
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => {
            req.destroy();
            resolve(false);
        });
    });
}

async function isFrontendReachable() {
    if (await probeUrl(FRONTEND_URL)) return true;
    if (await probeUrl(`http://[::1]:${FRONTEND_PORT}`)) return true;
    if (await probeUrl(`http://127.0.0.1:${FRONTEND_PORT}`)) return true;
    return false;
}

function runSync(command, args, label) {
    log(label);
    const result = spawnSync(command, args, {
        cwd: workspaceRoot,
        stdio: 'inherit',
        shell: isWindows && command.endsWith('.cmd'),
    });
    if (result.error) {
        logError(`${label} failed to spawn: ${result.error.message}`);
        return false;
    }
    if (result.status !== 0) {
        logError(`${label} exited with code ${result.status ?? 1}`);
        return false;
    }
    return true;
}

function resolveElectronBinary() {
    try {
        const electronPath = require('electron');
        if (typeof electronPath === 'string' && fs.existsSync(electronPath)) {
            return electronPath;
        }
    } catch {
        // Fallback below
    }
    const candidate = isWindows
        ? path.join(workspaceRoot, 'node_modules/electron/dist/electron.exe')
        : path.join(workspaceRoot, 'node_modules/electron/dist/electron');
    if (fs.existsSync(candidate)) {
        return candidate;
    }
    return null;
}

function verifyBetterSqliteInElectron(electronBin) {
    const check = spawnSync(
        electronBin,
        [
            '-e',
            "const D=require('better-sqlite3');const db=new D(':memory:');const v=db.prepare('select sqlite_version() as v').get().v;db.close();if(!v)process.exit(2);",
        ],
        {
            cwd: workspaceRoot,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: 'pipe',
        }
    );
    if (check.error) {
        logError(`Unable to verify better-sqlite3 in Electron: ${check.error.message}`);
        return false;
    }
    if (check.status !== 0) {
        const detail = check.stderr?.toString().trim() || `exit code ${check.status}`;
        logError(`better-sqlite3 failed to load in Electron: ${detail}`);
        return false;
    }
    log('Verified better-sqlite3 loads cleanly in Electron runtime.');
    return true;
}

async function waitForFrontend(maxWaitMs = 120_000) {
    const started = Date.now();
    while (Date.now() - started < maxWaitMs) {
        if (await isFrontendReachable()) {
            return true;
        }
        await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
}

async function main() {
    const electronBin = resolveElectronBinary();
    if (!electronBin) {
        logError(
            'Electron binary not found. Verify node_modules/electron is installed.'
        );
        process.exit(1);
    }

    if (!verifyBetterSqliteInElectron(electronBin)) {
        process.exit(1);
    }

    if (!skipWorkers) {
        if (
            !runSync(
                process.execPath,
                [path.join(workspaceRoot, 'apps/electron-backend/build-worker.js')],
                'Building backend workers...'
            )
        ) {
            process.exit(1);
        }

        // Embedded MPV is optional on platforms without a staged runtime.
        const mpvResult = spawnSync(
            process.execPath,
            [
                path.join(
                    workspaceRoot,
                    'apps/electron-backend/build-embedded-mpv.js'
                ),
            ],
            { cwd: workspaceRoot, stdio: 'inherit' }
        );
        if (mpvResult.status !== 0) {
            log(
                `Embedded MPV optional build exited with status ${mpvResult.status ?? 1}; continuing without embedded MPV.`
            );
        }
    }

    const bundleReady =
        fs.existsSync(BACKEND_ENTRY) && fs.existsSync(BACKEND_APP_ENTRY);
    if (forceRebuild || !bundleReady) {
        if (
            !runSync(
                pnpmBin,
                [
                    'nx',
                    'run',
                    'electron-backend:build',
                    '--excludeTaskDependencies',
                ],
                'Building electron-backend bundle...'
            )
        ) {
            process.exit(1);
        }
    } else {
        log(
            'Using existing dist/apps/electron-backend bundle (pass --rebuild to force rebuild).'
        );
    }

    if (checkOnly) {
        log('Preflight check passed.');
        return;
    }

    let webProcess = null;
    let electronProcess = null;
    let shuttingDown = false;

    const cleanup = (exitCode = 0) => {
        if (shuttingDown) return;
        shuttingDown = true;
        if (electronProcess && !electronProcess.killed) {
            try {
                electronProcess.kill('SIGTERM');
            } catch {
                // ignore
            }
        }
        if (webProcess && !webProcess.killed) {
            try {
                if (isWindows && webProcess.pid) {
                    spawnSync('taskkill', ['/pid', String(webProcess.pid), '/T', '/F'], {
                        stdio: 'ignore',
                    });
                } else {
                    webProcess.kill('SIGTERM');
                }
            } catch {
                // ignore
            }
        }
        process.exit(exitCode);
    };

    process.on('SIGINT', () => cleanup(0));
    process.on('SIGTERM', () => cleanup(0));

    if (await isFrontendReachable()) {
        log(`Frontend already running at ${FRONTEND_URL} — reusing it.`);
    } else if (noWeb) {
        logError(
            `Frontend is not reachable at ${FRONTEND_URL} and --no-web was passed.`
        );
        process.exit(1);
    } else {
        log(`Starting frontend dev server (${FRONTEND_URL})...`);
        webProcess = spawn(pnpmBin, ['nx', 'serve', 'web', '--no-tui'], {
            cwd: workspaceRoot,
            stdio: 'inherit',
            shell: isWindows,
        });
        webProcess.on('error', (err) => {
            logError(`Failed to start frontend dev server: ${err.message}`);
            cleanup(1);
        });
        webProcess.on('exit', (code) => {
            if (!shuttingDown) {
                logError(`Frontend dev server exited unexpectedly (code ${code ?? 'unknown'}).`);
                cleanup(code ?? 1);
            }
        });

        const ready = await waitForFrontend();
        if (!ready) {
            logError(`Timed out waiting for frontend at ${FRONTEND_URL}.`);
            cleanup(1);
        }
        log(`Frontend is ready at ${FRONTEND_URL}.`);
    }

    const electronArgs = [
        `--remote-debugging-port=${REMOTE_DEBUGGING_PORT}`,
        BACKEND_ENTRY,
        ...extraElectronArgs,
    ];
    log(`Launching Electron: ${path.basename(electronBin)} ${electronArgs.join(' ')}`);

    electronProcess = spawn(electronBin, electronArgs, {
        cwd: workspaceRoot,
        stdio: 'inherit',
        env: { ...process.env },
    });

    electronProcess.on('error', (err) => {
        logError(`Failed to launch Electron: ${err.message}`);
        cleanup(1);
    });
    electronProcess.on('exit', (code, signal) => {
        if (!shuttingDown) {
            if (signal) {
                log(`Electron exited via signal ${signal}`);
            } else if (code !== 0) {
                logError(`Electron exited with code ${code}`);
            } else {
                log('Electron closed cleanly.');
            }
            cleanup(code ?? 0);
        }
    });
}

main().catch((error) => {
    logError(error instanceof Error ? error.stack || error.message : String(error));
    process.exit(1);
});
