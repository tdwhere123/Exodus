#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import sharp from "sharp";

import { BRAND_ASSET_PATHS, DEVELOPMENT_PUBLIC_ICON_OVERRIDES } from "../lib/brand-assets.ts";
import {
  buildExodusFaviconSvg,
  buildExodusIconComposerDevBackgroundSvg,
  buildExodusIconComposerWordmarkSvg,
  buildExodusIconSvg,
  encodePngIco,
  readPngDimensions,
  WINDOWS_ICON_SIZES,
  type ExodusIconBrand,
  type ExodusIconMark,
} from "../lib/icon-export.ts";

interface VariantOutputs {
  readonly iconSvg: string;
  readonly webFaviconSvg: string;
  readonly ios: string;
  readonly macos: string;
  readonly universal: string;
  readonly appleTouch: string;
  readonly webIcon192: string;
  readonly webIcon512: string;
  readonly favicon16: string;
  readonly favicon32: string;
  readonly faviconIco: string;
  readonly windowsIco: string;
}

interface IconVariant {
  readonly brand: ExodusIconBrand;
  readonly composerDirectory: string;
  readonly outputs: VariantOutputs;
}

export class IconExportFileSystemError extends Schema.TaggedError<IconExportFileSystemError>()(
  "IconExportFileSystemError",
  {
    operation: Schema.Literals([
      "resolve-repository-root",
      "check-path",
      "read-file",
      "make-directory",
      "make-temp-file",
      "write-file",
      "rename-file",
    ]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Icon export file-system operation '${this.operation}' failed for ${this.path}.`;
  }
}

export class IconExportRenditionError extends Schema.TaggedError<IconExportRenditionError>()(
  "IconExportRenditionError",
  {
    brand: Schema.String,
    expectedSize: Schema.Int,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to rasterize ${this.brand} icon at ${this.expectedSize}x${this.expectedSize}.`;
  }
}

export class IconExportEncodingError extends Schema.TaggedError<IconExportEncodingError>()(
  "IconExportEncodingError",
  {
    brand: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to encode ICO renditions for the ${this.brand} icon.`;
  }
}

export class IconExportAssetsStaleError extends Schema.TaggedError<IconExportAssetsStaleError>()(
  "IconExportAssetsStaleError",
  {
    paths: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `Generated icon assets are stale:\n${this.paths.map((path) => `- ${path}`).join("\n")}`;
  }
}

const ICON_VARIANTS = [
  {
    brand: "development",
    composerDirectory: BRAND_ASSET_PATHS.developmentIconComposerProject,
    outputs: {
      iconSvg: BRAND_ASSET_PATHS.developmentIconSvg,
      webFaviconSvg: BRAND_ASSET_PATHS.developmentWebFaviconSvg,
      ios: BRAND_ASSET_PATHS.developmentIosIconPng,
      macos: BRAND_ASSET_PATHS.developmentDesktopIconPng,
      universal: BRAND_ASSET_PATHS.developmentUniversalIconPng,
      appleTouch: BRAND_ASSET_PATHS.developmentWebAppleTouchIconPng,
      webIcon192: BRAND_ASSET_PATHS.developmentWebIcon192Png,
      webIcon512: BRAND_ASSET_PATHS.developmentWebIcon512Png,
      favicon16: BRAND_ASSET_PATHS.developmentWebFavicon16Png,
      favicon32: BRAND_ASSET_PATHS.developmentWebFavicon32Png,
      faviconIco: BRAND_ASSET_PATHS.developmentWebFaviconIco,
      windowsIco: BRAND_ASSET_PATHS.developmentWindowsIconIco,
    },
  },
  {
    brand: "production",
    composerDirectory: BRAND_ASSET_PATHS.productionIconComposerProject,
    outputs: {
      iconSvg: BRAND_ASSET_PATHS.productionIconSvg,
      webFaviconSvg: BRAND_ASSET_PATHS.productionWebFaviconSvg,
      ios: BRAND_ASSET_PATHS.productionIosIconPng,
      macos: BRAND_ASSET_PATHS.productionMacIconPng,
      universal: BRAND_ASSET_PATHS.productionLinuxIconPng,
      appleTouch: BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
      webIcon192: BRAND_ASSET_PATHS.productionWebIcon192Png,
      webIcon512: BRAND_ASSET_PATHS.productionWebIcon512Png,
      favicon16: BRAND_ASSET_PATHS.productionWebFavicon16Png,
      favicon32: BRAND_ASSET_PATHS.productionWebFavicon32Png,
      faviconIco: BRAND_ASSET_PATHS.productionWebFaviconIco,
      windowsIco: BRAND_ASSET_PATHS.productionWindowsIconIco,
    },
  },
] as const satisfies ReadonlyArray<IconVariant>;

const PROD_ICON_COMPOSER_JSON = `{
  "fill": {
    "solid": "display-p3:0.03500,0.03500,0.03200,1.00000"
  },
  "groups": [
    {
      "layers": [
        {
          "glass": true,
          "image-name": "wordmark.svg",
          "name": "Wordmark",
          "position": {
            "scale": 8,
            "translation-in-points": [0, 0]
          }
        }
      ],
      "shadow": {
        "kind": "neutral",
        "opacity": 0.55
      },
      "translucency": {
        "enabled": true,
        "value": 0.45
      }
    }
  ],
  "supported-platforms": {
    "circles": ["watchOS"],
    "squares": "shared"
  }
}
`;

const DEV_ICON_COMPOSER_JSON = `{
  "fill": {
    "solid": "display-p3:0.96500,0.94500,0.90200,1.00000"
  },
  "groups": [
    {
      "layers": [
        {
          "glass": true,
          "image-name": "wordmark.svg",
          "name": "Wordmark",
          "position": {
            "scale": 8,
            "translation-in-points": [0, 0]
          }
        },
        {
          "glass": true,
          "image-name": "background.svg",
          "name": "Background",
          "position": {
            "scale": 8.1,
            "translation-in-points": [0, 0]
          }
        }
      ],
      "shadow": {
        "kind": "neutral",
        "opacity": 0.5
      },
      "translucency": {
        "enabled": true,
        "value": 0.25
      }
    }
  ],
  "supported-platforms": {
    "circles": ["watchOS"],
    "squares": "shared"
  }
}
`;

const RepositoryRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("../..", import.meta.url))),
  Effect.mapError(
    (cause) =>
      new IconExportFileSystemError({
        operation: "resolve-repository-root",
        path: new URL("../..", import.meta.url).pathname,
        cause,
      }),
  ),
);

const rasterizeIconPng = Effect.fn("iconExport.rasterizeIconPng")(function* (
  brand: ExodusIconBrand,
  svg: string,
  size: number,
) {
  const buffer = yield* Effect.tryPromise({
    try: () =>
      sharp(Buffer.from(svg))
        .resize(size, size, { kernel: sharp.kernel.lanczos3 })
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toBuffer(),
    catch: (cause) => new IconExportRenditionError({ brand, expectedSize: size, cause }),
  });

  const dimensions = yield* Effect.try({
    try: () => readPngDimensions(buffer),
    catch: (cause) => new IconExportRenditionError({ brand, expectedSize: size, cause }),
  });
  if (dimensions.width !== size || dimensions.height !== size) {
    return yield* new IconExportRenditionError({
      brand,
      expectedSize: size,
      cause: new Error(`Unexpected PNG dimensions ${dimensions.width}x${dimensions.height}`),
    });
  }
  return buffer;
});

const renderVariant = Effect.fn("iconExport.renderVariant")(function* (variant: IconVariant) {
  const fullSvg = buildExodusIconSvg({ brand: variant.brand, mark: "full", macosInset: false });
  const exSvg = buildExodusIconSvg({ brand: variant.brand, mark: "ex", macosInset: false });
  const macosSvg = buildExodusIconSvg({ brand: variant.brand, mark: "full", macosInset: true });
  const faviconSvg = buildExodusFaviconSvg(variant.brand);

  const renditionCache = new Map<string, Buffer>();
  const render = Effect.fn("iconExport.renderVariant.rendition")(function* (
    mark: ExodusIconMark,
    size: number,
  ) {
    const key = `${mark}-${size}`;
    const cached = renditionCache.get(key);
    if (cached) return cached;
    const png = yield* rasterizeIconPng(variant.brand, mark === "full" ? fullSvg : exSvg, size);
    renditionCache.set(key, png);
    return png;
  });

  const ios1024 = yield* render("full", 1024);
  const macos1024 = yield* rasterizeIconPng(variant.brand, macosSvg, 1024);

  const windowsIcoRenditions = yield* Effect.forEach(
    WINDOWS_ICON_SIZES,
    (size) =>
      render(size <= 24 ? "ex" : "full", size).pipe(Effect.map((contents) => ({ size, contents }))),
    { concurrency: 1 },
  );
  const webFaviconIcoRenditions = yield* Effect.forEach(
    WINDOWS_ICON_SIZES,
    (size) =>
      render(size <= 32 ? "ex" : "full", size).pipe(Effect.map((contents) => ({ size, contents }))),
    { concurrency: 1 },
  );

  const windowsIco = yield* Effect.try({
    try: () => encodePngIco(windowsIcoRenditions),
    catch: (cause) => new IconExportEncodingError({ brand: variant.brand, cause }),
  });
  const faviconIco = yield* Effect.try({
    try: () => encodePngIco(webFaviconIcoRenditions),
    catch: (cause) => new IconExportEncodingError({ brand: variant.brand, cause }),
  });

  const entries = new Map<string, Buffer>([
    [variant.outputs.iconSvg, Buffer.from(fullSvg, "utf8")],
    [variant.outputs.webFaviconSvg, Buffer.from(faviconSvg, "utf8")],
    [variant.outputs.ios, ios1024],
    [variant.outputs.universal, ios1024],
    [variant.outputs.macos, macos1024],
    [variant.outputs.appleTouch, yield* render("full", 180)],
    [variant.outputs.webIcon192, yield* render("full", 192)],
    [variant.outputs.webIcon512, yield* render("full", 512)],
    [variant.outputs.favicon16, yield* render("ex", 16)],
    [variant.outputs.favicon32, yield* render("ex", 32)],
    [variant.outputs.faviconIco, faviconIco],
    [variant.outputs.windowsIco, windowsIco],
  ]);

  if (variant.brand === "production") {
    entries.set(`${variant.composerDirectory}/icon.json`, Buffer.from(PROD_ICON_COMPOSER_JSON));
    entries.set(
      `${variant.composerDirectory}/Assets/wordmark.svg`,
      Buffer.from(buildExodusIconComposerWordmarkSvg("#F7F4EC")),
    );
  } else {
    entries.set(`${variant.composerDirectory}/icon.json`, Buffer.from(DEV_ICON_COMPOSER_JSON));
    entries.set(
      `${variant.composerDirectory}/Assets/wordmark.svg`,
      Buffer.from(buildExodusIconComposerWordmarkSvg("#221E19")),
    );
    entries.set(
      `${variant.composerDirectory}/Assets/background.svg`,
      Buffer.from(buildExodusIconComposerDevBackgroundSvg()),
    );
  }

  return entries;
});

const writeAtomically = Effect.fn("iconExport.writeAtomically")(function* (
  repositoryRoot: string,
  relativePath: string,
  contents: Buffer,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const targetPath = path.join(repositoryRoot, relativePath);
  const targetDirectory = path.dirname(targetPath);
  yield* fs.makeDirectory(targetDirectory, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new IconExportFileSystemError({
          operation: "make-directory",
          path: targetDirectory,
          cause,
        }),
    ),
  );
  const temporaryPath = yield* fs
    .makeTempFileScoped({
      directory: targetDirectory,
      prefix: ".exodus-icon-export-",
      suffix: ".tmp",
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new IconExportFileSystemError({
            operation: "make-temp-file",
            path: targetDirectory,
            cause,
          }),
      ),
    );
  yield* fs.writeFile(temporaryPath, contents).pipe(
    Effect.mapError(
      (cause) =>
        new IconExportFileSystemError({
          operation: "write-file",
          path: temporaryPath,
          cause,
        }),
    ),
  );
  yield* fs.rename(temporaryPath, targetPath).pipe(
    Effect.mapError(
      (cause) =>
        new IconExportFileSystemError({
          operation: "rename-file",
          path: targetPath,
          cause,
        }),
    ),
  );
});

const isCurrent = Effect.fn("iconExport.isCurrent")(function* (
  repositoryRoot: string,
  relativePath: string,
  expected: Buffer,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const targetPath = path.join(repositoryRoot, relativePath);
  const exists = yield* fs.exists(targetPath).pipe(
    Effect.mapError(
      (cause) =>
        new IconExportFileSystemError({
          operation: "check-path",
          path: targetPath,
          cause,
        }),
    ),
  );
  if (!exists) return false;

  const actual = yield* fs.readFile(targetPath).pipe(
    Effect.mapError(
      (cause) =>
        new IconExportFileSystemError({
          operation: "read-file",
          path: targetPath,
          cause,
        }),
    ),
  );
  return Buffer.from(actual).equals(expected);
});

export const exportBrandIcons = Effect.fn("exportBrandIcons")(function* (checkOnly: boolean) {
  const repositoryRoot = yield* RepositoryRoot;
  const generated = new Map<string, Buffer>();

  for (const variant of ICON_VARIANTS) {
    yield* Console.log(`Rendering ${variant.brand} Exodus brand icons...`);
    const variantAssets = yield* renderVariant(variant);
    for (const [relativePath, contents] of variantAssets) {
      generated.set(relativePath, contents);
    }
  }

  for (const override of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
    const sourceContents = generated.get(override.sourceRelativePath);
    if (sourceContents === undefined) {
      return yield* Effect.die(
        new Error(`Generated development web icon is missing: ${override.sourceRelativePath}`),
      );
    }
    generated.set(override.targetRelativePath, sourceContents);
  }

  if (checkOnly) {
    const stale = yield* Effect.filter(
      [...generated.entries()],
      ([relativePath, contents]) =>
        isCurrent(repositoryRoot, relativePath, contents).pipe(Effect.map((current) => !current)),
      { concurrency: "unbounded" },
    );
    if (stale.length > 0) {
      return yield* new IconExportAssetsStaleError({
        paths: stale.map(([relativePath]) => relativePath),
      });
    }
    yield* Console.log(`All ${generated.size} generated Exodus icon assets are current.`);
    return;
  }

  yield* Effect.forEach(
    generated,
    ([relativePath, contents]) => writeAtomically(repositoryRoot, relativePath, contents),
    { concurrency: 1, discard: true },
  );
  yield* Console.log(`Updated ${generated.size} generated Exodus icon assets.`);
});

export const exportBrandIconsCommand = Command.make(
  "export-brand-icons",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Verify generated icon assets without modifying files."),
      Flag.withDefault(false),
    ),
  },
  ({ check }) => exportBrandIcons(check).pipe(Effect.scoped),
).pipe(
  Command.withDescription(
    "Export development and production Exodus icon assets across macOS, iOS, Linux, Windows, and web.",
  ),
);

if (import.meta.main) {
  Command.run(exportBrandIconsCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
