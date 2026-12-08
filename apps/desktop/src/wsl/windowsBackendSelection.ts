import type { DesktopWindowsBackendMode } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";

import { selectWsl2Distro } from "./wslPathParsing.ts";
import type { DesktopWslEnvironment } from "./DesktopWslEnvironment.ts";

type ModeSettings = {
  readonly windowsBackendMode?: DesktopWindowsBackendMode;
  readonly wslBackendEnabled: boolean;
  readonly wslOnly: boolean;
  readonly wslDistro: string | null;
};

export type WindowsBackendChoice =
  | { readonly kind: "native" }
  | { readonly kind: "wsl2"; readonly distro: string | null }
  | { readonly kind: "unresolved"; readonly reason: string };

export const windowsBackendMode = (settings: ModeSettings): DesktopWindowsBackendMode =>
  settings.windowsBackendMode ??
  (settings.wslBackendEnabled && settings.wslOnly
    ? "wsl2"
    : settings.wslBackendEnabled || settings.wslOnly || settings.wslDistro !== null
      ? "windows"
      : "auto");

export const isLegacyDualBackend = (settings: ModeSettings) =>
  settings.windowsBackendMode === undefined && settings.wslBackendEnabled && !settings.wslOnly;

const decodeDesktopRuntimeFlavor = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ exodusWindowsWslBundled: Schema.optional(Schema.Boolean) }),
  ),
);

export const isNativeOnlyWindowsPackage = (
  readPackage: ReturnType<FileSystem.FileSystem["readFileString"]>,
) =>
  readPackage.pipe(
    Effect.flatMap(decodeDesktopRuntimeFlavor),
    Effect.map((metadata) => metadata.exodusWindowsWslBundled === false),
    // Old packages and invalid metadata retain the existing fail-closed WSL preflight.
    Effect.orElseSucceed(() => false),
  );

export const nativeOnlyWslReason =
  "This Windows build does not include WSL2. Install the Windows + WSL2 build or switch to Windows.";

export const unresolvedWslDiscoveryReason =
  "Exodus could not check which WSL2 distributions are installed. Try restarting, or explicitly choose Windows.";

export const resolveWindowsBackendChoice = Effect.fn("desktop.resolveWindowsBackendChoice")(
  function* (
    platform: NodeJS.Platform,
    settings: ModeSettings,
    wsl: Pick<DesktopWslEnvironment["Service"], "availability" | "probeDistros">,
    nativeOnlyPackage = false,
  ): Effect.fn.Return<WindowsBackendChoice> {
    const mode = windowsBackendMode(settings);
    if (platform !== "win32" || mode === "windows") return { kind: "native" };
    if (nativeOnlyPackage)
      return mode === "auto"
        ? { kind: "native" }
        : { kind: "unresolved", reason: nativeOnlyWslReason };
    const presence = yield* wsl.availability;
    if (presence !== "installed") {
      if (mode === "wsl2") return { kind: "wsl2", distro: settings.wslDistro };
      return presence === "absent"
        ? { kind: "native" }
        : {
            kind: "unresolved",
            reason: unresolvedWslDiscoveryReason,
          };
    }
    const probed = yield* Effect.result(wsl.probeDistros);
    if (mode === "wsl2") {
      // The selected backend remains WSL on preflight failure. Pin a known registered name.
      const target =
        probed._tag === "Success" ? selectWsl2Distro(probed.success, settings.wslDistro) : null;
      return { kind: "wsl2", distro: target?.ok ? target.distro.name : settings.wslDistro };
    }
    if (probed._tag === "Failure")
      return { kind: "unresolved", reason: unresolvedWslDiscoveryReason };
    const ordered = probed.success
      .filter((distro) => distro.version === 2)
      .sort((a, b) =>
        a.name.toLowerCase() < b.name.toLowerCase()
          ? -1
          : a.name.toLowerCase() > b.name.toLowerCase()
            ? 1
            : a.name < b.name
              ? -1
              : Number(a.name > b.name),
      );
    const candidate = ordered.find((distro) => distro.isDefault) ?? ordered[0];
    return candidate === undefined ? { kind: "native" } : { kind: "wsl2", distro: candidate.name };
  },
);

/** Select once per app process; normal backend restarts must not switch data stores. */
export const selectPrimaryBackend = (
  platform: NodeJS.Platform,
  settings: { readonly get: Effect.Effect<ModeSettings> },
  wsl: Pick<DesktopWslEnvironment["Service"], "availability" | "probeDistros">,
  state: {
    readonly windowsBackendChoice: SynchronizedRef.SynchronizedRef<WindowsBackendChoice | null>;
  },
  bundle?: {
    readonly environment: {
      readonly isPackaged: boolean;
      readonly appRoot: string;
      readonly path: { readonly join: (...parts: string[]) => string };
    };
    readonly fileSystem: Pick<FileSystem.FileSystem, "readFileString">;
  },
) => {
  const nativeOnlyPackage =
    platform === "win32" && bundle?.environment.isPackaged
      ? isNativeOnlyWindowsPackage(
          bundle.fileSystem.readFileString(
            bundle.environment.path.join(bundle.environment.appRoot, "package.json"),
          ),
        )
      : Effect.succeed(false);
  return SynchronizedRef.modifyEffect(state.windowsBackendChoice, (choice) =>
    (choice === null
      ? Effect.flatMap(Effect.all([settings.get, nativeOnlyPackage]), ([loaded, nativeOnly]) =>
          resolveWindowsBackendChoice(platform, loaded, wsl, nativeOnly),
        )
      : Effect.succeed(choice)
    ).pipe(Effect.map((selected) => [selected, selected] as const)),
  );
};

/** Read sync-safe startup labels only; resolution never probes from a synchronous IPC handler. */
export const windowsPrimaryLabel = Effect.fnUntraced(function* (
  platform: NodeJS.Platform,
  settings: { readonly get: Effect.Effect<ModeSettings> },
  state: {
    readonly windowsBackendChoice: SynchronizedRef.SynchronizedRef<WindowsBackendChoice | null>;
  },
) {
  if (platform !== "win32") return "Local environment";
  const choice = yield* SynchronizedRef.get(state.windowsBackendChoice);
  if (choice?.kind === "wsl2") return choice.distro ? `WSL (${choice.distro})` : "WSL";
  if (choice?.kind === "unresolved") return "Automatic backend";
  const configured = yield* settings.get;
  return choice === null && windowsBackendMode(configured) === "wsl2" ? "WSL" : "Windows";
});
