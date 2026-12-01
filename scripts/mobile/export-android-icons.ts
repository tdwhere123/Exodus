#!/usr/bin/env node

// Android masks a 72dp safe area inside 108dp; full-bleed backgrounds and a separate wordmark avoid double silhouettes/cropping.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

import {
  buildExodusAndroidBackgroundSvg,
  buildExodusAndroidForegroundSvg,
  buildExodusAndroidMonochromeSvg,
  buildExodusAndroidNotificationSvg,
  type ExodusIconBrand,
} from "../lib/icon-export.ts";

const ADAPTIVE_CANVAS = 432;
const SPLASH_CANVAS = 1152;
const NOTIFICATION_CANVAS = 96;
const OUTPUT_DIRECTORY = "apps/mobile/assets";

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const rasterize = (layer: string, svg: string, size: number) =>
  Effect.tryPromise({
    try: () =>
      sharp(Buffer.from(svg))
        .resize(size, size, { kernel: sharp.kernel.lanczos3 })
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer, cause }),
  });

const composite = (layer: string, base: Buffer, foreground: Buffer) =>
  Effect.tryPromise({
    try: () =>
      sharp(base)
        .composite([{ input: foreground }])
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer, cause }),
  });

const renderSplashIcon = Effect.fn("androidIcons.renderSplashIcon")(function* (
  brand: ExodusIconBrand,
) {
  const background = yield* rasterize(
    `${brand}-splash-background`,
    buildExodusAndroidBackgroundSvg(SPLASH_CANVAS, brand),
    SPLASH_CANVAS,
  );
  const foreground = yield* rasterize(
    `${brand}-splash-foreground`,
    buildExodusAndroidForegroundSvg(SPLASH_CANVAS, brand),
    SPLASH_CANVAS,
  );
  return yield* composite(`${brand}-splash`, background, foreground);
});

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "../..");
  const outputs = [
    [
      "android-icon-foreground.png",
      yield* rasterize(
        "prod-foreground",
        buildExodusAndroidForegroundSvg(ADAPTIVE_CANVAS, "production"),
        ADAPTIVE_CANVAS,
      ),
    ],
    [
      "android-icon-foreground-dev.png",
      yield* rasterize(
        "dev-foreground",
        buildExodusAndroidForegroundSvg(ADAPTIVE_CANVAS, "development"),
        ADAPTIVE_CANVAS,
      ),
    ],
    [
      "android-icon-background-dev.png",
      yield* rasterize(
        "dev-background",
        buildExodusAndroidBackgroundSvg(ADAPTIVE_CANVAS, "development"),
        ADAPTIVE_CANVAS,
      ),
    ],
    [
      "android-icon-mark.png",
      yield* rasterize(
        "monochrome-mark",
        buildExodusAndroidMonochromeSvg(ADAPTIVE_CANVAS),
        ADAPTIVE_CANVAS,
      ),
    ],
    [
      "android-notification-icon.png",
      yield* rasterize(
        "notification-icon",
        buildExodusAndroidNotificationSvg(NOTIFICATION_CANVAS),
        NOTIFICATION_CANVAS,
      ),
    ],
    ["android-splash-icon-dev.png", yield* renderSplashIcon("development")],
    ["android-splash-icon-prod.png", yield* renderSplashIcon("production")],
  ] as const;

  for (const [name, contents] of outputs) {
    yield* fs.writeFile(path.join(repositoryRoot, OUTPUT_DIRECTORY, name), contents);
    yield* Console.log(`wrote ${OUTPUT_DIRECTORY}/${name}`);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
