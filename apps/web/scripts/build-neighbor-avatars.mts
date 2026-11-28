// @effect-diagnostics nodeBuiltinImport:off - offline asset build script executed directly by Node.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const webRoot = NodePath.resolve(scriptDir, "..");
const repoRoot = NodePath.resolve(webRoot, "../..");
const defaultMainInbox = "/home/tdwhere/vibe/Exodus/.do-it/tmp/asset-inbox";
const localInbox = NodePath.join(repoRoot, ".do-it/tmp/asset-inbox");
const inboxDir =
  process.env.EXODUS_AVATAR_INBOX ??
  (NodeFS.existsSync(localInbox) ? localInbox : defaultMainInbox);

const outRoot = NodePath.join(webRoot, "src/assets/avatars");
const catalogPath = NodePath.join(outRoot, "avatarCatalog.ts");

interface SharpRawResult {
  readonly data: Buffer;
  readonly info: { readonly width: number; readonly height: number; readonly channels: number };
}

interface SharpInstance {
  metadata(): Promise<{ width?: number; height?: number; hasAlpha?: boolean }>;
  resize(
    width: number,
    height: number,
    options?: { fit?: "inside"; withoutEnlargement?: boolean },
  ): SharpInstance;
  flatten(options: { background: string }): SharpInstance;
  extractChannel(channel: number): SharpInstance;
  removeAlpha(): SharpInstance;
  joinChannel(
    input: Buffer,
    options: { raw: { width: number; height: number; channels: number } },
  ): SharpInstance;
  trim(): SharpInstance;
  ensureAlpha(): SharpInstance;
  raw(): SharpInstance;
  png(): SharpInstance;
  webp(options: { quality: number; alphaQuality: number; effort: number }): SharpInstance;
  toBuffer(): Promise<Buffer>;
  toBuffer(options: { resolveWithObject: true }): Promise<SharpRawResult>;
  toFile(path: string): Promise<{ size: number; width: number; height: number }>;
}

type SharpFactory = (input: Buffer | string) => SharpInstance;

const sharp = NodeModule.createRequire(NodePath.join(repoRoot, "scripts/package.json"))(
  "sharp",
) as SharpFactory;

const NATIVE_WIDTH = 384;
const NATIVE_HEIGHT = 512;
const MASK_EROSION_STROKE_WIDTH = 2.4;

type Generation = "young" | "middle" | "senior";

interface CharacterSpec {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly generationDir: string;
  readonly generation: Generation;
}

const CHARACTERS: readonly CharacterSpec[] = [
  { id: "xi", slug: "01-xi", displayName: "Xi", generationDir: "01-young", generation: "young" },
  {
    id: "noah",
    slug: "02-noah",
    displayName: "Noah",
    generationDir: "01-young",
    generation: "young",
  },
  {
    id: "mira",
    slug: "03-mira",
    displayName: "Mira",
    generationDir: "01-young",
    generation: "young",
  },
  {
    id: "finn",
    slug: "04-finn",
    displayName: "Finn",
    generationDir: "01-young",
    generation: "young",
  },
  {
    id: "ren",
    slug: "05-ren",
    displayName: "Ren",
    generationDir: "02-middle",
    generation: "middle",
  },
  {
    id: "ada",
    slug: "06-ada",
    displayName: "Ada",
    generationDir: "02-middle",
    generation: "middle",
  },
  {
    id: "arun",
    slug: "07-arun",
    displayName: "Arun",
    generationDir: "02-middle",
    generation: "middle",
  },
  {
    id: "clara",
    slug: "08-clara",
    displayName: "Clara",
    generationDir: "02-middle",
    generation: "middle",
  },
  {
    id: "lan",
    slug: "09-lan",
    displayName: "Lan",
    generationDir: "03-senior",
    generation: "senior",
  },
  {
    id: "ellis",
    slug: "10-ellis",
    displayName: "Ellis",
    generationDir: "03-senior",
    generation: "senior",
  },
  {
    id: "nila",
    slug: "11-nila",
    displayName: "Nila",
    generationDir: "03-senior",
    generation: "senior",
  },
  {
    id: "hugo",
    slug: "12-hugo",
    displayName: "Hugo",
    generationDir: "03-senior",
    generation: "senior",
  },
];

const VARIANT_BOUNDS = {
  headshot: { maxWidth: 256, maxHeight: 256 },
  "half-body": { maxWidth: 384, maxHeight: 512 },
} as const;

function extractSilhouettePath(svgText: string, svgPath: string): { d: string; fillRule: string } {
  const clipMatch = /<clipPath[^>]*id="silhouette"[^>]*>([\s\S]*?)<\/clipPath>/u.exec(svgText);
  if (!clipMatch?.[1]) {
    throw new Error(`Missing <clipPath id="silhouette"> in ${svgPath}`);
  }
  const pathMatch = /<path\b([^>]*?)\/?>/u.exec(clipMatch[1]);
  if (!pathMatch?.[1]) {
    throw new Error(`Missing <path> inside silhouette clipPath in ${svgPath}`);
  }
  const attrs = pathMatch[1];
  const dMatch = /\bd="([^"]+)"/u.exec(attrs);
  if (!dMatch?.[1]) {
    throw new Error(`Missing path d attribute inside silhouette clipPath in ${svgPath}`);
  }
  const fillRuleMatch = /\bfill-rule="([^"]+)"/u.exec(attrs);
  return {
    d: dMatch[1],
    fillRule: fillRuleMatch?.[1] ?? "evenodd",
  };
}

function buildMaskSvg(pathData: { d: string; fillRule: string }): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${NATIVE_WIDTH}" height="${NATIVE_HEIGHT}" viewBox="0 0 ${NATIVE_WIDTH} ${NATIVE_HEIGHT}">`,
    `  <rect width="${NATIVE_WIDTH}" height="${NATIVE_HEIGHT}" fill="black"/>`,
    `  <path d="${pathData.d}" fill="white" fill-rule="${pathData.fillRule}" stroke="black" stroke-width="${MASK_EROSION_STROKE_WIDTH}" stroke-linejoin="round"/>`,
    `</svg>`,
  ].join("\n");
}

async function computeOpticalMetrics(
  webpPath: string,
): Promise<{ width: number; height: number; x: number; y: number }> {
  const { data, info } = await sharp(webpPath)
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
    throw new Error(`Compiled avatar has empty alpha mask: ${webpPath}`);
  }
  if (transparentBorderPixels === 0) {
    throw new Error(`Compiled avatar lacks transparent border pixels: ${webpPath}`);
  }
  return {
    width: info.width,
    height: info.height,
    x: Number((sumX / sumAlpha / info.width).toFixed(3)),
    y: Number((sumY / sumAlpha / info.height).toFixed(3)),
  };
}

async function compileVariant(
  character: CharacterSpec,
  variant: "headshot" | "half-body",
): Promise<{
  importPath: string;
  fileName: string;
  sizeBytes: number;
  width: number;
  height: number;
  x: number;
  y: number;
}> {
  const pngPath = NodePath.join(
    inboxDir,
    "artworks",
    character.generationDir,
    character.slug,
    `${variant}.png`,
  );
  const svgPath = NodePath.join(
    inboxDir,
    "avatars",
    character.generationDir,
    character.slug,
    `${variant}.svg`,
  );
  const outDir = NodePath.join(outRoot, character.generation);
  NodeFS.mkdirSync(outDir, { recursive: true });
  const fileName = `${character.id}-${variant}.webp`;
  const outPath = NodePath.join(outDir, fileName);

  const [pngBuf, svgText] = await Promise.all([
    NodeFS.promises.readFile(pngPath),
    NodeFS.promises.readFile(svgPath, "utf8"),
  ]);
  const pngMeta = await sharp(pngBuf).metadata();
  if (pngMeta.width !== NATIVE_WIDTH || pngMeta.height !== NATIVE_HEIGHT) {
    throw new Error(
      `Expected ${NATIVE_WIDTH}x${NATIVE_HEIGHT} PNG at ${pngPath}, got ${pngMeta.width}x${pngMeta.height}`,
    );
  }

  const silhouette = extractSilhouettePath(svgText, svgPath);
  const maskSvg = buildMaskSvg(silhouette);
  const { data: maskAlphaBuf, info: maskInfo } = await sharp(Buffer.from(maskSvg))
    .resize(NATIVE_WIDTH, NATIVE_HEIGHT)
    .flatten({ background: "#000000" })
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (
    maskInfo.width !== NATIVE_WIDTH ||
    maskInfo.height !== NATIVE_HEIGHT ||
    maskInfo.channels !== 1
  ) {
    throw new Error(
      `Unexpected mask buffer geometry for ${svgPath}: ${maskInfo.width}x${maskInfo.height}x${maskInfo.channels}`,
    );
  }

  // Sharp applies removeAlpha() after joinChannel() when chained; strip alpha into raw RGB first.
  const { data: rgbBuf, info: rgbInfo } = await sharp(pngBuf)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Materialize each stage separately to avoid sharp 0.35 chained trim+resize scaling glitches.
  const maskedPng = await sharp(rgbBuf, {
    raw: { width: rgbInfo.width, height: rgbInfo.height, channels: 3 },
  })
    .joinChannel(maskAlphaBuf, {
      raw: { width: NATIVE_WIDTH, height: NATIVE_HEIGHT, channels: 1 },
    })
    .png()
    .toBuffer();

  const trimmedPng = await sharp(maskedPng).trim().png().toBuffer();

  const { maxWidth, maxHeight } = VARIANT_BOUNDS[variant];
  const written = await sharp(trimmedPng)
    .resize(maxWidth, maxHeight, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82, alphaQuality: 90, effort: 6 })
    .toFile(outPath);

  const metrics = await computeOpticalMetrics(outPath);
  return {
    importPath: `./${character.generation}/${fileName}`,
    fileName,
    sizeBytes: written.size,
    ...metrics,
  };
}

function toCamelCaseVar(id: string, variant: "headshot" | "half-body"): string {
  return variant === "headshot" ? `${id}Headshot` : `${id}HalfBody`;
}

async function main() {
  if (!NodeFS.existsSync(inboxDir)) {
    throw new Error(`Avatar asset inbox not found at ${inboxDir}`);
  }

  let totalBytes = 0;
  const compiled: Array<{
    spec: CharacterSpec;
    headshot: Awaited<ReturnType<typeof compileVariant>>;
    halfBody: Awaited<ReturnType<typeof compileVariant>>;
  }> = [];

  for (const spec of CHARACTERS) {
    const headshot = await compileVariant(spec, "headshot");
    const halfBody = await compileVariant(spec, "half-body");
    totalBytes += headshot.sizeBytes + halfBody.sizeBytes;
    compiled.push({ spec, headshot, halfBody });
    console.log(
      `${spec.slug}: headshot=${headshot.width}x${headshot.height} (${(headshot.sizeBytes / 1024).toFixed(1)} KB), half-body=${halfBody.width}x${halfBody.height} (${(halfBody.sizeBytes / 1024).toFixed(1)} KB)`,
    );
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
    ...importLines,
    "",
    'export type NeighborGeneration = "young" | "middle" | "senior";',
    "",
    "export type NeighborAvatarId =",
    ...CHARACTERS.map((spec) => `  | "${spec.id}"`),
    ";",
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
    "  return NEIGHBOR_AVATAR_BY_ID.get(id);",
    "}",
    "",
  ].join("\n");

  NodeFS.writeFileSync(catalogPath, catalogSource, "utf8");
  console.log(
    `Total compiled WebP size: ${totalBytes} bytes (${(totalBytes / 1024).toFixed(1)} KB)`,
  );
}

await main();
