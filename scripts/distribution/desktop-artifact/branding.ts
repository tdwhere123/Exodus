import {
  BRAND_ASSET_PATHS,
  resolveWebAssetBrandForChannel,
  type WebAssetBrand,
} from "../../lib/brand-assets.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess } from "effect/process";
import { BuildPlatform } from "./build-options.ts";
import { runCommand } from "./build-process.ts";

const LINUX_ICON_SIZES = [16, 22, 24, 32, 48, 64, 128, 256, 512] as const;

interface DesktopBuildIconAssets {
  readonly macIconPng: string;
  readonly linuxIconPng: string;
  readonly windowsIconIco: string;
}

const desktopIconPlatformNames = {
  mac: "macOS",
  linux: "Linux",
  win: "Windows",
} satisfies Record<typeof BuildPlatform.Type, string>;

export class DesktopIconSourceMissingError extends Schema.TaggedError<DesktopIconSourceMissingError>()(
  "DesktopIconSourceMissingError",
  {
    platform: BuildPlatform,
    sourcePath: Schema.String,
  },
) {
  override get message(): string {
    return `Desktop ${desktopIconPlatformNames[this.platform]} icon source is missing at ${this.sourcePath}`;
  }
}

export class DesktopDmgBackgroundSourceMissingError extends Schema.TaggedError<DesktopDmgBackgroundSourceMissingError>()(
  "DesktopDmgBackgroundSourceMissingError",
  {
    sourcePath: Schema.String,
  },
) {
  override get message(): string {
    return `Desktop DMG background source is missing at ${this.sourcePath}`;
  }
}

export class BundledClientAssetsMissingError extends Schema.TaggedError<BundledClientAssetsMissingError>()(
  "BundledClientAssetsMissingError",
  {
    indexPath: Schema.String,
    missingFiles: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    const preview = this.missingFiles.slice(0, 6).join(", ");
    const suffix = this.missingFiles.length > 6 ? ` (+${this.missingFiles.length - 6} more)` : "";
    return `Bundled client references missing files in ${this.indexPath}: ${preview}${suffix}. Rebuild web/server artifacts.`;
  }
}

export class LinuxIconResizeError extends Schema.TaggedError<LinuxIconResizeError>()(
  "LinuxIconResizeError",
  {
    operation: Schema.Literal("resize"),
    iconSize: Schema.Int,
    primaryTool: Schema.Literal("magick"),
    fallbackTool: Schema.Literal("convert"),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} the Linux desktop icon to ${this.iconSize}x${this.iconSize} with \`${this.primaryTool}\` or \`${this.fallbackTool}\`. Install ImageMagick so either tool is available.`;
  }
}

const generateMacIconSet = Effect.fn("build-desktop-artifact.generateMacIconSet")(function* (
  sourcePng: string,
  targetIcns: string,
  tmpRoot: string,
  path: Path.Path,
  verbose: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const iconsetDir = path.join(tmpRoot, "icon.iconset");
  yield* fs.makeDirectory(iconsetDir, { recursive: true });

  const iconSizes = [16, 32, 128, 256, 512] as const;
  for (const size of iconSizes) {
    yield* runCommand(
      ChildProcess.make(
        {},
      )`sips -z ${size} ${size} ${sourcePng} --out ${path.join(iconsetDir, `icon_${size}x${size}.png`)}`,
      { label: `sips icon ${size}x${size}`, verbose },
    );

    const retinaSize = size * 2;
    yield* runCommand(
      ChildProcess.make(
        {},
      )`sips -z ${retinaSize} ${retinaSize} ${sourcePng} --out ${path.join(iconsetDir, `icon_${size}x${size}@2x.png`)}`,
      { label: `sips icon ${size}x${size}@2x`, verbose },
    );
  }

  yield* runCommand(ChildProcess.make({})`iconutil -c icns ${iconsetDir} -o ${targetIcns}`, {
    label: "iconutil icns",
    verbose,
  });
});

const stageMacIcons = Effect.fn("build-desktop-artifact.stageMacIcons")(function* (
  stageResourcesDir: string,
  sourcePng: string,
  verbose: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(sourcePng))) {
    return yield* new DesktopIconSourceMissingError({
      platform: "mac",
      sourcePath: sourcePng,
    });
  }

  const tmpRoot = yield* fs.makeTempDirectoryScoped({
    prefix: "exodus-icon-build-",
  });

  const iconPngPath = path.join(stageResourcesDir, "icon.png");
  const iconIcnsPath = path.join(stageResourcesDir, "icon.icns");

  yield* runCommand(ChildProcess.make({})`sips -z 512 512 ${sourcePng} --out ${iconPngPath}`, {
    label: "sips mac icon",
    verbose,
  });

  yield* generateMacIconSet(sourcePng, iconIcnsPath, tmpRoot, path, verbose);
});

export const stageDesktopDmgBackground = Effect.fn("stageDesktopDmgBackground")(function* (
  stageResourcesDir: string,
  verbose: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sourcePath = path.join(stageResourcesDir, "dmg", "dmg-background.svg");
  if (!(yield* fs.exists(sourcePath))) {
    return yield* new DesktopDmgBackgroundSourceMissingError({ sourcePath });
  }

  for (const output of [
    { suffix: "", width: 640, height: 432 },
    { suffix: "@2x", width: 1280, height: 864 },
  ] as const) {
    const targetPath = path.join(stageResourcesDir, "dmg", `dmg-background${output.suffix}.png`);
    yield* runCommand(
      ChildProcess.make(
        {},
      )`sips -s format png -z ${output.height} ${output.width} ${sourcePath} --out ${targetPath}`,
      {
        label: `sips DMG background${output.suffix || "@1x"}`,
        verbose,
      },
    );
  }
});

const stageLinuxIcons = Effect.fn("build-desktop-artifact.stageLinuxIcons")(function* (
  stageResourcesDir: string,
  sourcePng: string,
  verbose: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(sourcePng))) {
    return yield* new DesktopIconSourceMissingError({
      platform: "linux",
      sourcePath: sourcePng,
    });
  }

  const iconPath = path.join(stageResourcesDir, "icon.png");
  yield* fs.copyFile(sourcePng, iconPath);

  const iconsDir = path.join(stageResourcesDir, "icons");
  yield* fs.makeDirectory(iconsDir, { recursive: true });
  for (const iconSize of LINUX_ICON_SIZES) {
    yield* stageLinuxIconSize(
      sourcePng,
      path.join(iconsDir, `${iconSize}x${iconSize}.png`),
      iconSize,
      verbose,
    );
  }
});

export function stageLinuxIconSize(
  sourcePng: string,
  targetPng: string,
  iconSize: number,
  verbose: boolean,
) {
  const resize = (command: string) =>
    runCommand(
      ChildProcess.make(command, [sourcePng, "-resize", `${iconSize}x${iconSize}`, targetPng]),
      { label: `${command} linux icon ${iconSize}x${iconSize}`, verbose },
    );

  return resize("magick").pipe(
    Effect.catch((primaryCause) =>
      resize("convert").pipe(
        Effect.mapError(
          (fallbackCause) =>
            new LinuxIconResizeError({
              operation: "resize",
              iconSize,
              primaryTool: "magick",
              fallbackTool: "convert",
              cause: new AggregateError(
                [primaryCause, fallbackCause],
                "Both Linux icon resize tool attempts failed.",
                { cause: primaryCause },
              ),
            }),
        ),
      ),
    ),
  );
}

const stageWindowsIcons = Effect.fn("build-desktop-artifact.stageWindowsIcons")(function* (
  stageResourcesDir: string,
  sourceIco: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(sourceIco))) {
    return yield* new DesktopIconSourceMissingError({
      platform: "win",
      sourcePath: sourceIco,
    });
  }

  const iconPath = path.join(stageResourcesDir, "icon.ico");
  yield* fs.copyFile(sourceIco, iconPath);
});

export const validateBundledClientAssets = Effect.fn(
  "build-desktop-artifact.validateBundledClientAssets",
)(function* (clientDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const indexPath = path.join(clientDir, "index.html");
  const indexHtml = yield* fs.readFileString(indexPath);
  const refs = [...indexHtml.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)]
    .map((match) => match[1])
    .filter((value): value is string => value !== undefined);
  const missing: string[] = [];

  for (const ref of refs) {
    const normalizedRef = ref.split("#")[0]?.split("?")[0] ?? "";
    if (!normalizedRef) continue;
    if (normalizedRef.startsWith("http://") || normalizedRef.startsWith("https://")) continue;
    if (normalizedRef.startsWith("data:") || normalizedRef.startsWith("mailto:")) continue;

    const ext = path.extname(normalizedRef);
    if (!ext) continue;

    const relativePath = normalizedRef.replace(/^\/+/, "");
    const assetPath = path.join(clientDir, relativePath);
    if (!(yield* fs.exists(assetPath))) {
      missing.push(normalizedRef);
    }
  }

  if (missing.length > 0) {
    return yield* new BundledClientAssetsMissingError({
      indexPath,
      missingFiles: missing,
    });
  }
});

export function resolveDesktopWebAssetBrand(_version: string): WebAssetBrand {
  return resolveWebAssetBrandForChannel("latest");
}

export function resolveDesktopBuildIconAssets(_version: string): DesktopBuildIconAssets {
  return {
    macIconPng: BRAND_ASSET_PATHS.productionMacIconPng,
    linuxIconPng: BRAND_ASSET_PATHS.productionLinuxIconPng,
    windowsIconIco: BRAND_ASSET_PATHS.productionWindowsIconIco,
  };
}

export const assertPlatformBuildResources = Effect.fn("assertPlatformBuildResources")(function* (
  platform: typeof BuildPlatform.Type,
  stageResourcesDir: string,
  iconAssets: DesktopBuildIconAssets,
  verbose: boolean,
) {
  if (platform === "mac") {
    yield* stageMacIcons(stageResourcesDir, iconAssets.macIconPng, verbose);
    return;
  }

  if (platform === "linux") {
    yield* stageLinuxIcons(stageResourcesDir, iconAssets.linuxIconPng, verbose);
    return;
  }

  if (platform === "win") {
    yield* stageWindowsIcons(stageResourcesDir, iconAssets.windowsIconIco);
  }
});
