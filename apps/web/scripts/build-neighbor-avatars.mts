// @effect-diagnostics nodeBuiltinImport:off - offline asset build script executed directly by Node.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { parseBotLook, type BuiltInBotPortraitId } from "@exodus/contracts/bot";
import { chromium, type Page } from "playwright";
import { build } from "vite";

const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const webRoot = NodePath.resolve(scriptDir, "..");
const repoRoot = NodePath.resolve(webRoot, "../..");
const outRoot = NodePath.join(webRoot, "src/assets/avatars");
const catalogPath = NodePath.join(outRoot, "avatarCatalog.ts");

interface SharpRawResult {
  readonly data: Buffer;
  readonly info: { readonly width: number; readonly height: number; readonly channels: number };
}

interface SharpInstance {
  ensureAlpha(): SharpInstance;
  raw(): SharpInstance;
  webp(options: { quality: number; alphaQuality: number; effort: number }): SharpInstance;
  toBuffer(): Promise<Buffer>;
  toBuffer(options: { resolveWithObject: true }): Promise<SharpRawResult>;
}

type SharpFactory = (input: Buffer | string) => SharpInstance;

const sharp = NodeModule.createRequire(NodePath.join(repoRoot, "scripts/package.json"))(
  "sharp",
) as SharpFactory;

type Generation = "young" | "middle" | "senior";

interface CharacterSpec {
  readonly id: BuiltInBotPortraitId;
  readonly slug: string;
  readonly displayName: string;
  readonly generation: Generation;
}

const CHARACTERS: readonly CharacterSpec[] = [
  { id: "xi", slug: "01-xi", displayName: "Xi", generation: "young" },
  {
    id: "noah",
    slug: "02-noah",
    displayName: "Noah",
    generation: "young",
  },
  {
    id: "mira",
    slug: "03-mira",
    displayName: "Mira",
    generation: "young",
  },
  {
    id: "finn",
    slug: "04-finn",
    displayName: "Finn",
    generation: "young",
  },
  {
    id: "ren",
    slug: "05-ren",
    displayName: "Theo",
    generation: "middle",
  },
  {
    id: "ada",
    slug: "06-ada",
    displayName: "Ada",
    generation: "middle",
  },
  {
    id: "arun",
    slug: "07-arun",
    displayName: "Arun",
    generation: "middle",
  },
  {
    id: "clara",
    slug: "08-clara",
    displayName: "Clara",
    generation: "middle",
  },
  {
    id: "lan",
    slug: "09-lan",
    displayName: "Lan",
    generation: "senior",
  },
  {
    id: "ellis",
    slug: "10-ellis",
    displayName: "Ellis",
    generation: "senior",
  },
  {
    id: "nila",
    slug: "11-nila",
    displayName: "Nila",
    generation: "senior",
  },
  {
    id: "hugo",
    slug: "12-hugo",
    displayName: "Hugo",
    generation: "senior",
  },
];

async function computeOpticalMetrics(
  image: Buffer,
  label: string,
): Promise<{ width: number; height: number; x: number; y: number }> {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sumAlpha = 0;
  let sumX = 0;
  let sumY = 0;
  let transparentBorderPixels = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const alpha = data[(y * info.width + x) * 4 + 3] ?? 0;
      const isBorder = x === 0 || x === info.width - 1 || y === 0 || y === info.height - 1;
      if (isBorder && alpha === 0) {
        transparentBorderPixels += 1;
      }
      if (alpha === 0) continue;
      sumAlpha += alpha;
      sumX += x * alpha;
      sumY += y * alpha;
    }
  }
  if (sumAlpha === 0) {
    throw new Error(`Compiled avatar has empty alpha mask in ${label}`);
  }
  if (transparentBorderPixels === 0) {
    throw new Error(`Compiled avatar lacks transparent border pixels in ${label}`);
  }
  return {
    width: info.width,
    height: info.height,
    x: Number((sumX / sumAlpha / info.width).toFixed(3)),
    y: Number((sumY / sumAlpha / info.height).toFixed(3)),
  };
}

// Run the exact product painter, including the foreground hands, props and
// actor-specific crops. The right half of a turn still is a material map.
async function bundlePainter() {
  const bundle = await build({
    configFile: false,
    root: webRoot,
    publicDir: false,
    logLevel: "error",
    build: {
      write: false,
      lib: {
        entry: NodePath.join(outRoot, "portraitPaint.ts"),
        name: "AvatarRenderer",
        formats: ["iife"],
      },
    },
  });
  const script = (Array.isArray(bundle) ? bundle : [bundle])
    .flatMap((result) => ("output" in result ? result.output : []))
    .find((output) => output.type === "chunk" && output.isEntry);
  if (!script || script.type !== "chunk") throw new Error("Missing avatar painter");
  return script.code;
}

async function compileVariant(
  page: Page,
  character: CharacterSpec,
  variant: "headshot" | "half-body",
) {
  const look = parseBotLook(character.id);
  if (!look) throw new Error("Unknown catalog character");
  const still = NodeFS.readFileSync(NodePath.join(outRoot, "turns/daily", character.id + ".webp"));
  const pixels = await page.evaluate(
    async ({ look, variant, uri }) => {
      const renderer = (
        window as Window & { AvatarRenderer: typeof import("../src/assets/avatars/portraitPaint") }
      ).AvatarRenderer;
      const image = new Image();
      image.src = uri;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = variant === "headshot" ? 244 : 320;
      canvas.height = variant === "headshot" ? 244 : 400;
      renderer.paintPortrait(canvas, image, look, 60);
      return canvas.toDataURL("image/png").split(",")[1]!;
    },
    { look, variant, uri: "data:image/webp;base64," + still.toString("base64") },
  );
  const data = await sharp(Buffer.from(pixels, "base64"))
    .webp({ quality: 89, alphaQuality: 95, effort: 5 })
    .toBuffer();
  const importPath = `./${character.generation}/${character.id}-${variant}.webp`;
  return {
    importPath,
    data,
    sizeBytes: data.length,
    ...(await computeOpticalMetrics(data, importPath)),
  };
}

function toCamelCaseVar(id: string, variant: "headshot" | "half-body"): string {
  return variant === "headshot" ? `${id}Headshot` : `${id}HalfBody`;
}

async function main() {
  let totalBytes = 0;
  const compiled: Array<{
    spec: CharacterSpec;
    headshot: Awaited<ReturnType<typeof compileVariant>>;
    halfBody: Awaited<ReturnType<typeof compileVariant>>;
  }> = [];

  const script = await bundlePainter();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: script });
    for (const spec of CHARACTERS) {
      const headshot = await compileVariant(page, spec, "headshot");
      const halfBody = await compileVariant(page, spec, "half-body");
      totalBytes += headshot.sizeBytes + halfBody.sizeBytes;
      compiled.push({ spec, headshot, halfBody });
      console.log(
        `${spec.slug}: headshot=${headshot.width}x${headshot.height} (${(headshot.sizeBytes / 1024).toFixed(1)} KB), half-body=${halfBody.width}x${halfBody.height} (${(halfBody.sizeBytes / 1024).toFixed(1)} KB)`,
      );
    }
  } finally {
    await browser.close();
  }
  if (totalBytes > 500 * 1024) throw new Error("The avatar catalog exceeds 500 KiB");
  for (const { headshot, halfBody } of compiled) {
    for (const variant of [headshot, halfBody]) {
      const path = NodePath.join(outRoot, variant.importPath);
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      NodeFS.writeFileSync(path, variant.data);
    }
  }

  const importLines = compiled.flatMap(({ spec, headshot, halfBody }) => [
    `import ${toCamelCaseVar(spec.id, "headshot")} from "${headshot.importPath}";`,
    `import ${toCamelCaseVar(spec.id, "half-body")} from "${halfBody.importPath}";`,
  ]);

  const entryLines = compiled.map(({ spec, headshot, halfBody }) =>
    [
      "  {",
      `    id: "${spec.id}",`,
      `    slug: "${spec.slug}",`,
      `    displayName: "${spec.displayName}",`,
      `    generation: "${spec.generation}",`,
      "    headshot: {",
      `      src: ${toCamelCaseVar(spec.id, "headshot")},`,
      `      width: ${headshot.width},`,
      `      height: ${headshot.height},`,
      `      opticalCenter: { x: ${headshot.x}, y: ${headshot.y} },`,
      "    },",
      "    halfBody: {",
      `      src: ${toCamelCaseVar(spec.id, "half-body")},`,
      `      width: ${halfBody.width},`,
      `      height: ${halfBody.height},`,
      `      opticalCenter: { x: ${halfBody.x}, y: ${halfBody.y} },`,
      "    },",
      "  },",
    ].join("\n"),
  );

  const catalogSource = [
    "import {",
    "  isBuiltInBotPortraitId,",
    "  parseBotLook,",
    "  type BuiltInBotPortraitId,",
    '} from "@exodus/contracts/bot";',
    "",
    ...importLines,
    "",
    'export type NeighborGeneration = "young" | "middle" | "senior";',
    "",
    "export type NeighborAvatarId = BuiltInBotPortraitId;",
    "",
    "export interface AvatarVariantMetrics {",
    "  readonly src: string;",
    "  readonly width: number;",
    "  readonly height: number;",
    "  readonly opticalCenter: { readonly x: number; readonly y: number };",
    "}",
    "",
    "export interface NeighborAvatarEntry {",
    "  readonly id: NeighborAvatarId;",
    "  readonly slug: string;",
    "  readonly displayName: string;",
    "  readonly generation: NeighborGeneration;",
    "  readonly headshot: AvatarVariantMetrics;",
    "  readonly halfBody: AvatarVariantMetrics;",
    "}",
    "",
    "export const NEIGHBOR_AVATARS: readonly NeighborAvatarEntry[] = [",
    ...entryLines,
    "];",
    "",
    "const NEIGHBOR_AVATAR_BY_ID = new Map<string, NeighborAvatarEntry>(",
    "  NEIGHBOR_AVATARS.map((entry) => [entry.id, entry]),",
    ");",
    "",
    "export function getNeighborAvatarById(id: string): NeighborAvatarEntry | undefined {",
    "  const key = id.trim().toLowerCase();",
    "  if (isBuiltInBotPortraitId(key)) return NEIGHBOR_AVATAR_BY_ID.get(key);",
    "  const look = parseBotLook(key);",
    "  const base = look && NEIGHBOR_AVATAR_BY_ID.get(look.id);",
    "  if (!base) return undefined;",
    "  // Contact, room and worker projections carry a portrait URL. A fragment",
    "  // preserves the look through those projections and the browser still",
    "  // fetches the same cacheable catalog image for the static fallback.",
    "  return {",
    "    ...base,",
    '    headshot: { ...base.headshot, src: base.headshot.src + "#" + key },',
    '    halfBody: { ...base.halfBody, src: base.halfBody.src + "#" + key },',
    "  };",
    "}",
    "",
  ].join("\n");

  NodeFS.writeFileSync(catalogPath, catalogSource, "utf8");
  console.log(
    `Total compiled WebP size: ${totalBytes} bytes (${(totalBytes / 1024).toFixed(1)} KB)`,
  );
}

await main();
