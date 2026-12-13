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
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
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
    enabled: settings.wslBackendEnabled,
    distro: settings.wslDistro,
    available,
    wslOnly: settings.wslOnly,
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

export const setWslBackendEnabled = makeIpcMethod({
  channel: IpcChannels.SET_WSL_BACKEND_ENABLED_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopWslStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.setEnabled")(function* (enabled) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const wslBackend = yield* DesktopWslBackend.DesktopWslBackend;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const previousSettings = yield* appSettings.get;
    const updateSettings = enabled
      ? appSettings.setWslBackendEnabled(true)
      : appSettings.applyWslWindowsFallback;
    const change = yield* updateSettings;
    const settings = yield* appSettings.get;
    const changedWslOnlyPrimary = enabled
      ? settings.wslOnly
      : previousSettings.wslBackendEnabled && previousSettings.wslOnly;
    if (changedWslOnlyPrimary && change.changed) {
      const state = yield* readWslState;
      yield* lifecycle.relaunch(`wslBackendEnabled=${enabled}`);
      return state;
    }
    // Reconcile never fails, so no rollback is needed.
    yield* wslBackend.reconcile;
    return yield* readWslState;
  }),
});

export const setWslDistro = makeIpcMethod({
  channel: IpcChannels.SET_WSL_DISTRO_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: DesktopWslStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.setDistro")(function* (distro) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const wslBackend = yield* DesktopWslBackend.DesktopWslBackend;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const change = yield* appSettings.setWslDistro(distro);
    const settings = yield* appSettings.get;
    // WSL-only primary backends capture their distro at startup; relaunch to change it.
    if (settings.wslBackendEnabled && settings.wslOnly && change.changed) {
      const state = yield* readWslState;
      yield* lifecycle.relaunch(`wslDistro=${distro ?? "default"}`);
      return state;
    }
    yield* wslBackend.reconcile;
    return yield* readWslState;
  }),
});

export const setWslOnly = makeIpcMethod({
  channel: IpcChannels.SET_WSL_ONLY_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopWslStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.setOnly")(function* (enabled) {
    // The pool captures its primary at initialization; disabled WSL can stage mode changes until enable.
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const change = yield* appSettings.setWslOnly(enabled);
    const state = yield* readWslState;
    if (state.enabled && change.changed) {
      yield* lifecycle.relaunch(`wslOnly=${enabled}`);
    }
    return state;
  }),
});

export const setWindowsBackendMode = makeIpcMethod({
  channel: IpcChannels.SET_WINDOWS_BACKEND_MODE_CHANNEL,
  payload: DesktopWindowsBackendModeInputSchema,
  result: DesktopWindowsBackendModeResultSchema,
  handler: Effect.fn("desktop.ipc.wsl.setWindowsBackendMode")(function* (input) {
    // Snapshot before scheduling exit: never wait for a new distro process after relaunch.
    const state = yield* readWslState;
    const { settings, changed } = yield* applyWindowsBackendMode(input);
    return {
      restartScheduled: changed,
      state: {
        ...state,
        mode: windowsBackendMode(settings),
        legacyDual: isLegacyDualBackend(settings),
        enabled: settings.wslBackendEnabled,
        wslOnly: settings.wslOnly,
        distro: settings.wslDistro,
      },
    };
  }),
});
