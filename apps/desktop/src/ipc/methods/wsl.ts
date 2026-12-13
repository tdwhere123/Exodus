import {
  DesktopWindowsBackendModeInputSchema,
  DesktopWindowsBackendModeResultSchema,
  DesktopWslStateSchema,
} from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import { applyWindowsBackendMode } from "../../wsl/applyWindowsBackendMode.ts";
import {
  isLegacyDualBackend,
  unresolvedWslDiscoveryReason,
  windowsBackendMode,
} from "../../wsl/windowsBackendSelection.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as DesktopWslBackend from "../../wsl/DesktopWslBackend.ts";
import * as DesktopWslEnvironment from "../../wsl/DesktopWslEnvironment.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

const readWslState = Effect.gen(function* () {
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const wslEnvironment = yield* DesktopWslEnvironment.DesktopWslEnvironment;
  const wslBackend = yield* DesktopWslBackend.DesktopWslBackend;
  const settings = yield* appSettings.get;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const state = yield* DesktopState.DesktopState;
  const platformSupported = environment.platform === "win32";
  const presence = platformSupported ? yield* wslEnvironment.availability : "absent";
  const available = settings.localEnvironmentEnabled && presence === "installed";
  const choice = yield* SynchronizedRef.get(state.windowsBackendChoice);
  const startup = yield* SubscriptionRef.get(state.primaryBackendStartup);
  const probe = available ? yield* Effect.result(wslEnvironment.probeDistros) : null;
  const discoveryError =
    settings.localEnvironmentEnabled && (presence === "unknown" || probe?._tag === "Failure");
  const preflightError = yield* wslBackend.lastPreflightError;
  return {
    platformSupported,
    nativeOnlyPackage: presence === "notBundled",
    mode: windowsBackendMode(settings),
    effectiveBackend:
      !platformSupported || !settings.localEnvironmentEnabled
        ? null
        : choice?.kind === "wsl2"
          ? "wsl2"
          : choice?.kind === "native"
            ? "windows"
            : null,
    effectiveDistro: choice?.kind === "wsl2" ? choice.distro : null,
    legacyDual: isLegacyDualBackend(settings),
    distro: settings.wslDistro,
    available,
    distros: probe?._tag === "Success" ? probe.success : [],
    preflightError:
      choice?.kind === "wsl2" || choice?.kind === "unresolved"
        ? startup._tag === "Failing"
          ? startup.reason
          : choice.kind === "unresolved"
            ? choice.reason
            : null
        : (Option.getOrNull(preflightError) ??
          (discoveryError ? unresolvedWslDiscoveryReason : null)),
  } as const;
});

export const getWslState = makeIpcMethod({
  channel: IpcChannels.GET_WSL_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopWslStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.getState")(function* () {
    return yield* readWslState;
  }),
});

export const setWindowsBackendMode = makeIpcMethod({
  channel: IpcChannels.SET_WINDOWS_BACKEND_MODE_CHANNEL,
  payload: DesktopWindowsBackendModeInputSchema,
  result: DesktopWindowsBackendModeResultSchema,
  handler: Effect.fn("desktop.ipc.wsl.setWindowsBackendMode")(function* (input) {
    // Switching to Windows must not depend on probing a slow or unavailable distribution.
    const { changed } = yield* applyWindowsBackendMode(input);
    return { restartScheduled: changed };
  }),
});
