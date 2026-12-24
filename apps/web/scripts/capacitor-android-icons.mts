// Generates the Capacitor Android launcher icons and splash screens from the tracked
// Exodus development web icon (assets/dev/exodus-dev-web-icon-512x512.png, identical to
// apps/web/public/icon-512x512.png). Run: node apps/web/scripts/capacitor-android-icons.mts [--check]
// @effect-diagnostics nodeBuiltinImport:off - Offline asset generator runs in Node.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeModule from "node:module";

const sharp = NodeModule.createRequire(new URL("../../../scripts/package.json", import.meta.url))(
  "sharp",
) as typeof import("sharp");

const WEB_ROOT = NodePath.resolve(import.meta.dirname, "..");
const SOURCE_ICON = NodePath.resolve(WEB_ROOT, "../../assets/dev/exodus-dev-web-icon-512x512.png");
const RES_ROOT = NodePath.join(WEB_ROOT, "android/app/src/main/res");

/** Grove warm paper, the R10 default canvas (--ex-canvas) and the boot theme-color in index.html. */
export const SPLASH_BACKGROUND = "#f6f8f5";

const DENSITIES = {
  mdpi: 1,
  hdpi: 1.5,
  xhdpi: 2,
  xxhdpi: 3,
  xxxhdpi: 4,
} as const;

const SPLASH_SIZES = {
  "drawable-port-mdpi": [320, 480],
  "drawable-port-hdpi": [480, 800],
  "drawable-port-xhdpi": [720, 1280],
  "drawable-port-xxhdpi": [960, 1600],
  "drawable-port-xxxhdpi": [1280, 1920],
  "drawable-land-mdpi": [480, 320],
  "drawable-land-hdpi": [800, 480],
  "drawable-land-xhdpi": [1280, 720],
  "drawable-land-xxhdpi": [1600, 960],
  "drawable-land-xxxhdpi": [1920, 1280],
  drawable: [480, 320],
} as const;

const PNG_OPTIONS = { compressionLevel: 9, adaptiveFiltering: true } as const;

async function renderLegacyIcon(size: number, round: boolean): Promise<Buffer> {
  const icon = await sharp(SOURCE_ICON).resize(size, size, { kernel: "lanczos3" }).png().toBuffer();
  if (!round) return sharp(icon).png(PNG_OPTIONS).toBuffer();
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`,
  );
  return sharp(icon)
    .composite([{ input: mask, blend: "dest-in" }])
    .png(PNG_OPTIONS)
    .toBuffer();
}

/** Adaptive icons show the inner 72dp of the 108dp canvas; keep the whole Exodus icon inside it. */
async function renderAdaptiveForeground(canvas: number): Promise<Buffer> {
  const inner = Math.round((canvas * 72) / 108);
  const icon = await sharp(SOURCE_ICON)
    .resize(inner, inner, { kernel: "lanczos3" })
    .png()
    .toBuffer();
  const offset = Math.round((canvas - inner) / 2);
  return sharp({
    create: {
      width: canvas,
      height: canvas,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: icon, left: offset, top: offset }])
    .png(PNG_OPTIONS)
    .toBuffer();
}

async function renderSplash(width: number, height: number): Promise<Buffer> {
  const iconSize = Math.round(Math.min(width, height) * 0.36);
  const icon = await sharp(SOURCE_ICON)
    .resize(iconSize, iconSize, { kernel: "lanczos3" })
    .png()
    .toBuffer();
  return sharp({
    create: { width, height, channels: 3, background: SPLASH_BACKGROUND },
  })
    .composite([
      {
        input: icon,
        left: Math.round((width - iconSize) / 2),
        top: Math.round((height - iconSize) / 2),
      },
    ])
    .removeAlpha()
    .png(PNG_OPTIONS)
    .toBuffer();
}

export async function buildAndroidBrandAssets(): Promise<Map<string, Buffer>> {
  const outputs = new Map<string, Buffer>();
  for (const [density, scale] of Object.entries(DENSITIES)) {
    const legacy = Math.round(48 * scale);
    outputs.set(`mipmap-${density}/ic_launcher.png`, await renderLegacyIcon(legacy, false));
    outputs.set(`mipmap-${density}/ic_launcher_round.png`, await renderLegacyIcon(legacy, true));
    outputs.set(
      `mipmap-${density}/ic_launcher_foreground.png`,
      await renderAdaptiveForeground(Math.round(108 * scale)),
    );
  }
  for (const [dir, [width, height]] of Object.entries(SPLASH_SIZES)) {
    outputs.set(`${dir}/splash.png`, await renderSplash(width, height));
  }
  return outputs;
}

async function main(): Promise<void> {
  const check = process.argv.includes("--check");
  const outputs = await buildAndroidBrandAssets();
  const stale: string[] = [];
  for (const [relative, bytes] of outputs) {
    const target = NodePath.join(RES_ROOT, relative);
    if (check) {
      const current = await NodeFSP.readFile(target).catch(() => null);
      if (current === null || !current.equals(bytes)) stale.push(relative);
      continue;
    }
    await NodeFSP.writeFile(target, bytes);
  }
  if (stale.length > 0) {
    console.error(`Stale Android brand assets:\n${stale.join("\n")}`);
    process.exitCode = 1;
    return;
  }
  console.log(`${check ? "Checked" : "Wrote"} ${outputs.size} Android brand assets.`);
}

if (process.argv[1] !== undefined && NodePath.resolve(process.argv[1]) === import.meta.filename) {
  await main();
}
