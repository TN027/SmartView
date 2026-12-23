/** Generate the SmartView Android TV brand assets from the shared artwork. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const icons = new URL('../../apps/web/src/assets/icons/', import.meta.url);
const resources = new URL('../android/app/src/main/res/', import.meta.url);
const launcher = await readFile(new URL('android-chrome-512x512.png', icons));
const mark = await sharp(await readFile(new URL('icon-tv-256.png', icons)))
    .trim()
    .png()
    .toBuffer();

const sizes = { mdpi: 80, hdpi: 120, xhdpi: 160, xxhdpi: 240, xxxhdpi: 320 };
for (const [density, size] of Object.entries(sizes)) {
    const dir = new URL(`mipmap-${density}/`, resources);
    const square = await sharp(launcher).resize(size, size).png().toBuffer();
    const circle = Buffer.from(
        `<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="white"/></svg>`
    );
    const round = await sharp(square)
        .composite([{ input: circle, blend: 'dest-in' }])
        .png()
        .toBuffer();
    await writeFile(new URL('ic_launcher.png', dir), square);
    await writeFile(new URL('ic_launcher_round.png', dir), round);
}

const drawables = new URL('drawable-nodpi/', resources);
await mkdir(drawables, { recursive: true });
await writeFile(new URL('iptvnator_mark.png', drawables), mark);
// 108 dp layers at 4x density with the mark inside the central 66 dp safe zone.
const foreground = await sharp(mark)
    .resize(256, 256, { fit: 'contain', background: '#00000000' })
    .extend({ top: 88, bottom: 88, left: 88, right: 88, background: '#00000000' })
    .png()
    .toBuffer();
await writeFile(
    new URL('iptvnator_launcher_foreground.png', drawables),
    foreground
);

const bannerIcon = await readFile(new URL('android-chrome-192x192.png', icons));
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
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
  <image href="data:image/png;base64,${bannerIcon.toString('base64')}" x="22" y="42" width="96" height="96"/>
  <text x="132" y="88" fill="#F8FAFC" font-family="Arial, sans-serif" font-size="31" font-weight="700" letter-spacing="0.4">SmartView</text>
  <text x="133" y="112" fill="#A5B4FC" font-family="Arial, sans-serif" font-size="13" font-weight="500">Android TV · Google TV</text>
</svg>`;
const banner = await sharp(Buffer.from(svg)).png().toBuffer();
await writeFile(new URL('drawable/banner.png', resources), banner);
