import type { DesktopWindowsBackendModeInput } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../app/DesktopLifecycle.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "./DesktopWslEnvironment.ts";
import { nativeOnlyWslReason } from "./windowsBackendSelection.ts";
import { isValidDistroName, selectWsl2Distro } from "./wslPathParsing.ts";

export class WindowsBackendModeError extends Schema.TaggedError<WindowsBackendModeError>()(
  "WindowsBackendModeError",
  { message: Schema.String },
) {}

/** One guarded desktop preference transaction; a second caller cannot supersede a pending restart. */
export const applyWindowsBackendMode = Effect.fn("desktop.wsl.applyWindowsBackendMode")(function* (
  input: DesktopWindowsBackendModeInput,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (environment.platform !== "win32") {
    return yield* new WindowsBackendModeError({ message: "Only Windows can change this backend." });
  }
  const state = yield* DesktopState.DesktopState;
  const settings = yield* DesktopAppSettings.DesktopAppSettings;
  const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
  const wsl = yield* DesktopWslEnvironment.DesktopWslEnvironment;
  const scheduled = state.windowsBackendRestartScheduled;
  if (yield* Ref.getAndSet(scheduled, true)) {
    return yield* new WindowsBackendModeError({ message: "Exodus is already restarting." });
  }
  return yield* Effect.gen(function* () {
    if (input.mode !== "wsl2" && input.distro !== null) {
      return yield* new WindowsBackendModeError({
        message: "Choose a distribution only for WSL2.",
      });
    }
    if (input.distro !== null && !isValidDistroName(input.distro)) {
      return yield* new WindowsBackendModeError({ message: "Invalid WSL distribution name." });
    }
    if (input.mode === "wsl2") {
      const availability = yield* wsl.availability;
      if (availability === "notBundled") {
        return yield* new WindowsBackendModeError({ message: nativeOnlyWslReason });
      }
      if (availability !== "installed") {
        return yield* new WindowsBackendModeError({
          message: "WSL is not available on this system.",
        });
      }
      const probe = yield* Effect.result(wsl.probeDistros);
      if (probe._tag === "Failure") {
        return yield* new WindowsBackendModeError({
          message: "Could not confirm a registered WSL2 distribution.",
        });
      }
      const target = selectWsl2Distro(probe.success, input.distro);
      if (!target.ok) return yield* new WindowsBackendModeError({ message: target.reason });
    }
    const change = yield* settings.setWindowsBackendMode(input).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Could not save Windows backend choice", { error }),
      ),
      Effect.mapError(
        () =>
          new WindowsBackendModeError({
            message: "Could not save the backend choice. Exodus did not restart.",
          }),
      ),
    );
    if (change.changed) yield* lifecycle.relaunch(`windowsBackendMode=${input.mode}`);
    return change;
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit) && exit.value.changed ? Effect.void : Ref.set(scheduled, false),
    ),
  );
});
