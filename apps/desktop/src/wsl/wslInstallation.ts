import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const PROCESS_TERMINATE_GRACE = Duration.seconds(1);

// Store/MSI WSL registers WSLService and inbox WSL registers LxssManager; either key means installed.
const WSL_SERVICE_KEYS = [
  "HKLM\\SYSTEM\\CurrentControlSet\\Services\\WSLService",
  "HKLM\\SYSTEM\\CurrentControlSet\\Services\\LxssManager",
] as const;
const SERVICE_QUERY_TIMEOUT = Duration.seconds(5);

export type WslInstallationPresence = "installed" | "absent" | "unknown";

const wslServicePresence = Effect.scoped(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const registered = yield* Effect.forEach(
      WSL_SERVICE_KEYS,
      (key) =>
        spawner
          .spawn(
            ChildProcess.make("reg.exe", ["query", key], {
              stdin: "ignore",
              stdout: "ignore",
              stderr: "ignore",
              killSignal: "SIGTERM",
              forceKillAfter: PROCESS_TERMINATE_GRACE,
            }),
          )
          .pipe(
            Effect.flatMap((handle) => handle.exitCode),
            Effect.result,
          ),
      { concurrency: "unbounded" },
    );
    const codes = registered.map((result) =>
      result._tag === "Success" ? Number(result.success) : null,
    );
    return codes.includes(0)
      ? "installed"
      : codes.every((code) => code === 1)
        ? "absent"
        : "unknown";
  }),
).pipe(
  Effect.timeoutOption(SERVICE_QUERY_TIMEOUT),
  Effect.map(Option.getOrElse((): WslInstallationPresence => "unknown")),
);

export const makeWslAvailability = Effect.fn("DesktopWslEnvironment.makeWslAvailability")(
  function* (
    platform: NodeJS.Platform,
    windir: string,
  ): Effect.fn.Return<
    WslInstallationPresence,
    never,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    if (platform !== "win32") return "absent";
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const wslExePath = path.join(windir, "System32", "wsl.exe");
    const binary = yield* Effect.result(fileSystem.exists(wslExePath));
    if (binary._tag === "Failure") return "unknown";
    // System32\wsl.exe can be only an installer stub; confirm a registered WSL service.
    return binary.success ? yield* wslServicePresence : "absent";
  },
);

export const makeIsAvailable = (platform: NodeJS.Platform, windir: string) =>
  makeWslAvailability(platform, windir).pipe(Effect.map((presence) => presence === "installed"));
