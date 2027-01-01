import type { DesktopUpdateChannel } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type { DesktopEnvironment } from "../app/DesktopEnvironment.ts";
import { readWindowsPackageVariant } from "../wsl/wslInstallation.ts";

/** An existing installer never silently migrates between runtime editions. */
export const makeWindowsEditionUpdatePolicy = Effect.fn("desktop.updates.windowsEditionPolicy")(
  function* (environment: DesktopEnvironment["Service"], fileSystem: FileSystem.FileSystem) {
    const readWindowsEdition = yield* Effect.cached(
      environment.platform === "win32" && environment.isPackaged
        ? readWindowsPackageVariant(
            fileSystem.readFileString(environment.path.join(environment.appRoot, "package.json")),
          )
        : Effect.succeed(Option.none<"native" | "wsl2">()),
    );

    // A mirror or a stale manifest cannot offer another edition or architecture,
    // even if it carries a valid stable version and installer signature.
    const matchesWindowsEdition = Effect.fn("desktop.updates.matchesWindowsEdition")(
      function* (info: { readonly version: string; readonly files?: unknown }) {
        if (environment.platform !== "win32") return true;
        const edition = yield* readWindowsEdition;
        if (Option.isNone(edition) || !Array.isArray(info.files)) return false;
        const stem = `Exodus-${info.version}${edition.value === "wsl2" ? "-wsl2" : ""}`;
        const names = info.files.map((file: unknown) =>
          typeof file === "object" && file !== null && "url" in file ? file.url : null,
        );
        const expected = [`${stem}-x64.exe`, `${stem}-arm64.exe`];
        return (
          names.length > 0 &&
          names.every((name) => expected.some((file) => file === name)) &&
          new Set(names).size === names.length &&
          names.includes(`${stem}-${environment.runtimeInfo.appArch}.exe`)
        );
      },
    );

    const blockedReason = Effect.gen(function* () {
      if (environment.platform === "win32" && Option.isNone(yield* readWindowsEdition))
        return Option.some(
          "Automatic updates are unavailable because the Windows installation edition could not be verified.",
        );
      return Option.none<string>();
    });

    const feedChannel = (channel: DesktopUpdateChannel) =>
      Effect.map(readWindowsEdition, (edition) =>
        Option.isSome(edition) && edition.value === "native" ? "latest-native" : channel,
      );

    return { matchesWindowsEdition, blockedReason, feedChannel } as const;
  },
);
