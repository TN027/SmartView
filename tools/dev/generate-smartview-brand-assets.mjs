/**
 * Generates original SmartView brand artwork (dark navy background with blue
 * and purple accents, modern television bezel + centered play button) across
 * web, desktop (Electron), and Android TV asset targets.
 *
 * Usage: node tools/dev/generate-smartview-brand-assets.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.resolve(__dirname, '../..');
const webIconsDir = path.join(workspaceRoot, 'apps/web/src/assets/icons');
const androidResDir = path.join(
    workspaceRoot,
    'tv-shell/android/app/src/main/res'
);

/** Full square icon SVG (dark navy rounded background + TV bezel + play). */
function buildIconSvg(size = 1024, maskable = false) {
    const pad = maskable ? 120 : 48;
    const rx = maskable ? 0 : 220;
    const tvScale = maskable ? 0.72 : 0.84;
    const center = size / 2;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#070B1E"/>
      <stop offset="55%" stop-color="#0D1638"/>
      <stop offset="100%" stop-color="#19103D"/>
    </linearGradient>
    <radialGradient id="ambientGlow" cx="50%" cy="46%" r="48%">
      <stop offset="0%" stop-color="#4F46E5" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="#2563EB" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#070B1E" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="accentGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="45%" stop-color="#3B82F6"/>
      <stop offset="100%" stop-color="#8B5CF6"/>
    </linearGradient>
    <linearGradient id="screenGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0F1B42"/>
      <stop offset="100%" stop-color="#1B1240"/>
    </linearGradient>
    <linearGradient id="playGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#60A5FA"/>
      <stop offset="50%" stop-color="#6366F1"/>
      <stop offset="100%" stop-color="#A855F7"/>
    </linearGradient>
    <filter id="softGlow" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="16" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>

  <rect x="${maskable ? 0 : pad}" y="${maskable ? 0 : pad}"
        width="${maskable ? size : size - pad * 2}"
        height="${maskable ? size : size - pad * 2}"
        rx="${rx}" fill="url(#bgGrad)"/>
  <rect x="${maskable ? 0 : pad}" y="${maskable ? 0 : pad}"
        width="${maskable ? size : size - pad * 2}"
        height="${maskable ? size : size - pad * 2}"
        rx="${rx}" fill="url(#ambientGlow)"/>

  <g transform="translate(${center}, ${center}) scale(${tvScale}) translate(${-center}, ${-center})">
    <!-- Subtle top broadcast signal arcs -->
    <path d="M 412 198 A 142 142 0 0 1 612 198" fill="none" stroke="url(#accentGrad)" stroke-width="22" stroke-linecap="round" opacity="0.55"/>
    <path d="M 458 242 A 76 76 0 0 1 566 242" fill="none" stroke="#60A5FA" stroke-width="22" stroke-linecap="round" opacity="0.88"/>

    <!-- Modern TV frame outer glow stroke -->
    <rect x="132" y="290" width="760" height="466" rx="74"
          fill="url(#screenGrad)" stroke="url(#accentGrad)" stroke-width="34" filter="url(#softGlow)"/>

    <!-- Inner screen highlight -->
    <rect x="176" y="334" width="672" height="378" rx="46"
          fill="#0B1330" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="6"/>

    <!-- Minimal diagonal sheen -->
    <path d="M 222 334 L 490 334 L 270 712 L 222 712 Q 176 712 176 666 L 176 380 Q 176 334 222 334 Z"
          fill="#38BDF8" fill-opacity="0.05"/>

    <!-- Centered Play button triangle -->
    <path d="M 442 426
             Q 442 396 468 412
             L 642 507
             Q 668 523 642 539
             L 468 634
             Q 442 650 442 620 Z"
          fill="url(#playGrad)" filter="url(#softGlow)"/>

    <!-- Subtle inner highlight on play icon -->
    <path d="M 468 446 L 610 523 L 468 600 Z"
          fill="#FFFFFF" fill-opacity="0.14"/>

    <!-- Sleek TV stand -->
    <rect x="448" y="772" width="128" height="28" rx="14" fill="url(#accentGrad)" opacity="0.85"/>
    <rect x="330" y="814" width="364" height="30" rx="15" fill="url(#accentGrad)"/>
  </g>
</svg>`;
}

/** Transparent TV + play mark SVG for Android adaptive foreground & splash. */
function buildMarkSvg(size = 512) {
    const center = size / 2;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="accentGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="45%" stop-color="#3B82F6"/>
      <stop offset="100%" stop-color="#8B5CF6"/>
    </linearGradient>
    <linearGradient id="screenGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0F1B42"/>
      <stop offset="100%" stop-color="#1B1240"/>
    </linearGradient>
    <linearGradient id="playGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#60A5FA"/>
      <stop offset="50%" stop-color="#6366F1"/>
      <stop offset="100%" stop-color="#A855F7"/>
    </linearGradient>
  </defs>
  <g transform="translate(${center}, ${center}) scale(1.02) translate(${-center}, ${-center})">
    <path d="M 412 198 A 142 142 0 0 1 612 198" fill="none" stroke="url(#accentGrad)" stroke-width="24" stroke-linecap="round" opacity="0.65"/>
    <path d="M 458 242 A 76 76 0 0 1 566 242" fill="none" stroke="#60A5FA" stroke-width="24" stroke-linecap="round" opacity="0.92"/>
    <rect x="132" y="290" width="760" height="466" rx="74"
          fill="url(#screenGrad)" stroke="url(#accentGrad)" stroke-width="38"/>
    <rect x="176" y="334" width="672" height="378" rx="46"
          fill="#0B1330" stroke="#FFFFFF" stroke-opacity="0.1" stroke-width="6"/>
    <path d="M 442 426 Q 442 396 468 412 L 642 507 Q 668 523 642 539 L 468 634 Q 442 650 442 620 Z"
          fill="url(#playGrad)"/>
    <path d="M 468 446 L 610 523 L 468 600 Z" fill="#FFFFFF" fill-opacity="0.14"/>
    <rect x="448" y="772" width="128" height="28" rx="14" fill="url(#accentGrad)" opacity="0.88"/>
    <rect x="330" y="814" width="364" height="30" rx="15" fill="url(#accentGrad)"/>
  </g>
</svg>`;
}

/** Build a valid multi-resolution ICO file containing PNG-encoded frames. */
function buildIco(pngEntries) {
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0); // reserved
    header.writeUInt16LE(1, 2); // type: icon
    header.writeUInt16LE(pngEntries.length, 4);

    let offset = 6 + pngEntries.length * 16;
    const dirs = pngEntries.map(({ size, buffer }) => {
        const entry = Buffer.alloc(16);
        entry.writeUInt8(size >= 256 ? 0 : size, 0);
        entry.writeUInt8(size >= 256 ? 0 : size, 1);
        entry.writeUInt8(0, 2);
        entry.writeUInt8(0, 3);
        entry.writeUInt16LE(1, 4); // planes
        entry.writeUInt16LE(32, 6); // bpp
        entry.writeUInt32LE(buffer.length, 8);
        entry.writeUInt32LE(offset, 12);
        offset += buffer.length;
        return entry;
    });

    return Buffer.concat([header, ...dirs, ...pngEntries.map((e) => e.buffer)]);
}

/** Build a valid macOS ICNS file containing PNG chunks (ic07..ic10). */
function buildIcns(pngChunks) {
    const chunks = pngChunks.map(({ type, buffer }) => {
        const head = Buffer.alloc(8);
        head.write(type, 0, 4, 'ascii');
        head.writeUInt32BE(buffer.length + 8, 4);
        return Buffer.concat([head, buffer]);
    });
    const totalLength = 8 + chunks.reduce((sum, c) => sum + c.length, 0);
    const header = Buffer.alloc(8);
    header.write('icns', 0, 4, 'ascii');
    header.writeUInt32BE(totalLength, 4);
    return Buffer.concat([header, ...chunks]);
}

async function main() {
    await mkdir(webIconsDir, { recursive: true });

    const iconSvg = Buffer.from(buildIconSvg(1024, false));
    const maskableSvg = Buffer.from(buildIconSvg(1024, true));
    const markSvg = Buffer.from(buildMarkSvg(1024));

    // Also store a clean vector source alongside icons for reference.
    await writeFile(path.join(webIconsDir, 'smartview-logo.svg'), iconSvg);

    const png = async (src, size) =>
        sharp(src).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

    const p1024 = await png(iconSvg, 1024);
    const p512 = await png(iconSvg, 512);
    const p256 = await png(iconSvg, 256);
    const p192 = await png(iconSvg, 192);
    const p180 = await png(iconSvg, 180);
    const p128 = await png(iconSvg, 128);
    const p64 = await png(iconSvg, 64);
    const p48 = await png(iconSvg, 48);
    const p32 = await png(iconSvg, 32);
    const p16 = await png(iconSvg, 16);

    const pm512 = await png(maskableSvg, 512);
    const pm192 = await png(maskableSvg, 192);
    const tvMark256 = await png(markSvg, 256);

    const writes = [
        ['icon-1024.png', p1024],
        ['icon-128.png', p128],
        ['icon-64.png', p64],
        ['icon-48.png', p48],
        ['icon-32.png', p32],
        ['icon-16.png', p16],
        ['icon.png', p512],
        ['icon-tv-256.png', tvMark256],
        ['favicon.png', p256],
        ['favicon.256x256.png', p256],
        ['favicon.512x512.png', p512],
        ['apple-touch-icon.png', p180],
        ['android-chrome-192x192.png', p192],
        ['android-chrome-512x512.png', p512],
        ['android-chrome-maskable-192x192.png', pm192],
        ['android-chrome-maskable-512x512.png', pm512],
        [
            'favicon.ico',
            buildIco([
                { size: 16, buffer: p16 },
                { size: 32, buffer: p32 },
                { size: 48, buffer: p48 },
            ]),
        ],
        [
            'favicon.icns',
            buildIcns([
                { type: 'ic07', buffer: p128 },
                { type: 'ic08', buffer: p256 },
                { type: 'ic09', buffer: p512 },
                { type: 'ic10', buffer: p1024 },
            ]),
        ],
    ];

    for (const [name, buf] of writes) {
        await writeFile(path.join(webIconsDir, name), buf);
    }

    // Android TV launcher icons, round icons, adaptive foreground, splash mark, and banner.
    const densities = { mdpi: 80, hdpi: 120, xhdpi: 160, xxhdpi: 240, xxxhdpi: 320 };
    for (const [density, size] of Object.entries(densities)) {
        const dir = path.join(androidResDir, `mipmap-${density}`);
        await mkdir(dir, { recursive: true });
        const square = await sharp(p512).resize(size, size).png().toBuffer();
        const circleMask = Buffer.from(
            `<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="white"/></svg>`
        );
        const round = await sharp(square)
            .composite([{ input: circleMask, blend: 'dest-in' }])
            .png()
            .toBuffer();
        await writeFile(path.join(dir, 'ic_launcher.png'), square);
        await writeFile(path.join(dir, 'ic_launcher_round.png'), round);
    }

    const nodpiDir = path.join(androidResDir, 'drawable-nodpi');
    await mkdir(nodpiDir, { recursive: true });
    const trimmedMark = await sharp(tvMark256).trim().png().toBuffer();
    await writeFile(path.join(nodpiDir, 'iptvnator_mark.png'), trimmedMark);

    const foreground = await sharp(trimmedMark)
        .resize(256, 256, { fit: 'contain', background: '#00000000' })
        .extend({
            top: 88,
            bottom: 88,
            left: 88,
            right: 88,
            background: '#00000000',
        })
        .png()
        .toBuffer();
    await writeFile(
        path.join(nodpiDir, 'iptvnator_launcher_foreground.png'),
        foreground
    );

    const drawableDir = path.join(androidResDir, 'drawable');
    await mkdir(drawableDir, { recursive: true });
    const bannerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
  <defs>
    <linearGradient id="bnBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#070B1E"/>
      <stop offset="55%" stop-color="#0F173A"/>
      <stop offset="100%" stop-color="#1E1145"/>
    </linearGradient>
    <radialGradient id="bnGlow" cx="24%" cy="50%" r="48%">
      <stop offset="0%" stop-color="#3B82F6" stop-opacity="0.32"/>
      <stop offset="60%" stop-color="#7C3AED" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="#070B1E" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="bnAccent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#A855F7"/>
    </linearGradient>
  </defs>
  <rect width="320" height="180" fill="url(#bnBg)"/>
  <rect width="320" height="180" fill="url(#bnGlow)"/>
  <rect x="0" y="176" width="320" height="4" fill="url(#bnAccent)" opacity="0.85"/>
  <image href="data:image/png;base64,${p192.toString('base64')}" x="22" y="42" width="96" height="96"/>
  <text x="132" y="88" fill="#F8FAFC" font-family="Arial, sans-serif" font-size="31" font-weight="700" letter-spacing="0.4">SmartView</text>
  <text x="133" y="112" fill="#A5B4FC" font-family="Arial, sans-serif" font-size="13" font-weight="500">Android TV · Google TV</text>
</svg>`;
    const banner = await sharp(Buffer.from(bannerSvg)).png().toBuffer();
    await writeFile(path.join(drawableDir, 'banner.png'), banner);

    process.stdout.write('Generated SmartView web, desktop, and Android TV brand assets.\n');
}

main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(1);
});
