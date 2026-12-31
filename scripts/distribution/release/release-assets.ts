import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Console from "effect/Console";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";

type Platform = "mac" | "linux" | "win";
type Arch = "arm64" | "x64";
type WindowsVariant = "native" | "wsl2";

class MissingReleaseAsset extends Schema.TaggedError<MissingReleaseAsset>()("MissingReleaseAsset", {
  path: Schema.String,
}) {
  override get message() {
    return `Missing release asset: ${this.path}`;
  }
}

export function desktopReleaseAssets(
  version: string,
  platform: Platform,
  arch: Arch,
  preview: boolean,
  windowsVariant: WindowsVariant = "native",
) {
  if (platform !== "win" && windowsVariant !== "native")
    throw new Error("WSL2 edition is only supported on Windows");
  const stem = `Exodus-${version}${windowsVariant === "wsl2" ? "-wsl2" : ""}-${arch}`;
  const installers =
    platform === "mac"
      ? [`${stem}.dmg`, `${stem}.zip`]
      : platform === "win"
        ? [`${stem}.exe`]
        : [
            preview
              ? `Exodus-${version}-${arch === "x64" ? "x86_64" : arch}.AppImage`
              : `Exodus-${arch === "x64" ? "x86_64" : arch}.AppImage`,
            `Exodus-${version}-${arch === "x64" ? "amd64" : arch}.deb`,
          ];
  const manifest =
    platform === "mac"
      ? "latest-mac.yml"
      : platform === "win"
        ? windowsVariant === "native"
          ? "latest-native.yml"
          : "latest.yml"
        : arch === "arm64"
          ? "latest-linux-arm64.yml"
          : "latest-linux.yml";
  return { installers, manifests: preview ? [] : [manifest] };
}

export function releaseAssets(version: string, preview: boolean) {
  const required = new Set<string>(["SHA256SUMS"]);
  const optional = new Set<string>();
  for (const platform of ["mac", "linux", "win"] as const) {
    for (const arch of ["arm64", "x64"] as const) {
      const variants: readonly WindowsVariant[] =
        platform === "win" ? ["native", "wsl2"] : ["native"];
      for (const variant of variants) {
        const assets = desktopReleaseAssets(version, platform, arch, preview, variant);
        for (const name of [...assets.installers, ...assets.manifests]) required.add(name);
        if (!preview) for (const name of assets.installers) optional.add(`${name}.blockmap`);
      }
      if (platform !== "mac" || arch !== "x64") {
        const key = platform === "mac" ? "darwin" : platform === "win" ? "win32" : "linux";
        required.add(`exodus-${version}-${key}-${arch}.${platform === "win" ? "zip" : "tar.gz"}`);
      }
    }
  }
  return { required: [...required].toSorted(), optional: [...optional].toSorted() };
}

const command = Command.make(
  "release-assets",
  {
    directory: Argument.String("directory"),
    version: Argument.String("version"),
    channel: Flag.Literals("channel", ["stable", "preview"]).pipe(Flag.withDefault("stable")),
    platform: Flag.Literals("platform", ["mac", "linux", "win"]).pipe(Flag.withDefault("mac")),
    arch: Flag.Literals("arch", ["arm64", "x64"]).pipe(Flag.withDefault("arm64")),
    desktop: Flag.Boolean("desktop").pipe(Flag.withDefault(false)),
    windowsVariant: Flag.Literals("windows-variant", ["native", "wsl2"]).pipe(
      Flag.withDefault("native"),
    ),
  },
  (input) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const preview = input.channel === "preview";
      const assets = desktopReleaseAssets(
        input.version,
        input.platform,
        input.arch,
        preview,
        input.windowsVariant,
      );
      const { required, optional } = input.desktop
        ? {
            required: [...assets.installers, ...assets.manifests],
            optional: preview ? [] : assets.installers.map((name) => `${name}.blockmap`),
          }
        : releaseAssets(input.version, preview);
      for (const name of required) {
        const file = path.join(input.directory, name);
        const stat = yield* fs.stat(file);
        if (stat.type !== "File" || stat.size === 0n)
          return yield* new MissingReleaseAsset({ path: file });
        yield* Console.log(file);
      }
      for (const name of optional) {
        const file = path.join(input.directory, name);
        if (yield* fs.exists(file)) yield* Console.log(file);
      }
    }),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
