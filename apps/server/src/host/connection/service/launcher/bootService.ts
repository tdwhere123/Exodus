import { DESKTOP_UPDATE_RESTART_MARKER_FILE } from "@exodus/contracts/host";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpClient } from "effect/http";

import { CLI_RELEASE_BASE_URL_ENV } from "@exodus/shared/cliRelease";

import * as ProcessRunner from "../../../../platform/process/processRunner.ts";
import { acquireServiceSelectionLock } from "./serviceSelectionLock.ts";
import {
  serviceLauncherLockPath,
  serviceTaskName,
  waitForServiceLauncherExit,
} from "../serviceLauncher.ts";
import {
  ensurePinnedRuntimeInstalled,
  launcherOwnsVersionsDir,
  pinnedRuntimeCommand,
  pinnedRuntimePaths,
  pinnedRuntimeVersionsDir,
  PinnedRuntimeInstallError,
} from "../../../../platform/lifecycle/pinnedRuntime.ts";
import {
  SERVICE_LAUNCHER_PROTOCOL,
  SERVICE_RESTART_PENDING_FILE,
  SERVICE_STATE_FILE,
  SERVICE_UNIT_ENV,
  compareExactServiceVersions,
  decodeServiceUnit,
  disabledServiceTask,
  encodeServiceTask,
  serviceTaskIsDisabled,
  serviceUnitBaseDirOf as bootServiceBaseDirOf,
  serviceUnitEnvironmentValueOf,
  parseServiceState,
  serviceStateActiveVersion,
  serviceStateHasPendingUpdate,
  type ServiceState,
} from "./serviceProtocol.ts";
import {
  BOOT_SERVICE_LOG_FILE,
  BOOT_SERVICE_TASK_FILE,
  BOOT_SERVICE_UNIT_FILE,
  BootServiceBaseDirUnsupportedError,
  BootServiceCommandError,
  BootServiceDowngradeRefusedError,
  BootServiceInstallError,
  BootServiceOtherBaseDirError,
  BootServiceUnsupportedError,
  BootServiceUpdatePendingError,
  type BootServiceError,
  type BootServiceHandoff,
  type BootServicePlan,
  type BootServiceStatus,
  type BootServiceStep,
  WINDOWS_TASK_NOT_FOUND,
  type WindowsSession,
  readSystemdUnitDirectory,
  selectBootServiceManager,
  systemdUnsafeValue,
} from "./bootServiceInstall.ts";
import { makeBootServiceControl } from "./bootServiceControl.ts";

export {
  serviceUnitBaseDirOf as bootServiceBaseDirOf,
  serviceUnitProgramOf as bootServiceProgramOf,
} from "./serviceProtocol.ts";

export {
  BOOT_SERVICE_LAUNCHD_LABEL,
  BOOT_SERVICE_PLIST_FILE,
  BOOT_SERVICE_UNIT_FILE,
  BootServiceBaseDirUnsupportedError,
  BootServiceCommandError,
  BootServiceDowngradeRefusedError,
  BootServiceInstallError,
  BootServiceOtherBaseDirError,
  BootServicePrerequisiteError,
  BootServiceUnsupportedError,
  BootServiceUpdatePendingError,
  formatBootServiceBaseDirOption,
  formatBootServiceProblem,
  type BootServiceError,
  type BootServiceManager,
  type BootServicePlan,
  type BootServiceStatus,
  type BootServiceStep,
  type WindowsSession,
  bootServiceUnitPath,
  renderBootServicePlist,
  renderBootServiceTask,
  renderBootServiceUnit,
} from "./bootServiceInstall.ts";

export class BootService extends Context.Service<
  BootService,
  {
    readonly install: (options?: {
      readonly allowDowngrade?: boolean;
      readonly start?: boolean;
    }) => Effect.Effect<BootServicePlan, BootServiceError>;
    /**
     * Only when the unit serves this base dir: the unit name is per user, so
     * another home's service is left alone, which resolves `skipped`. From
     * inside the service the restart can only be `queued` with the service
     * manager, since the stop ends this process.
     */
    readonly restart: Effect.Effect<"restarted" | "queued" | "skipped", BootServiceError>;
    /**
     * Runs the operation with this home's service stopped; other homes are left alone.
     * Restores a previously enabled or loaded service even if stopping failed.
     * The operation's failure takes precedence over a restart failure.
     */
    readonly withStopped: <A, E, R>(
      operation: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | BootServiceError, R>;
    readonly uninstall: Effect.Effect<boolean, BootServiceError>;
    readonly status: Effect.Effect<BootServiceStatus, BootServiceError>;
  }
>()("@exodus/server/host/connection/service/launcher/bootService") {}

export interface BootServiceHost {
  readonly execPath: string;
}

export const make = Effect.fn("cloud.boot_service.make")(function* (input: {
  readonly baseDir: string;
  readonly logsDir: string;
  readonly cliVersion: string;
  readonly host?: BootServiceHost;
}) {
  const hostExecPath = yield* HostProcess.ExecutablePath;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const uid = yield* HostProcess.UserId;
  const httpClient = yield* HttpClient.HttpClient;
  const releaseBaseUrl = Option.getOrUndefined(
    yield* Config.String(CLI_RELEASE_BASE_URL_ENV).pipe(Config.option),
  );
  const homeDir = yield* Config.String(platform === "win32" ? "USERPROFILE" : "HOME").pipe(
    Config.withDefault(""),
  );
  const xdgConfigHome = yield* Config.String("XDG_CONFIG_HOME").pipe(Config.withDefault(""));
  const installerPath = yield* Config.String("PATH").pipe(Config.withDefault(""));
  const installBinDir = Option.getOrUndefined(
    yield* Config.String("EXODUS_INSTALL_BIN_DIR").pipe(Config.option),
  );
  const xdgRuntimeDir = yield* Config.String("XDG_RUNTIME_DIR").pipe(Config.withDefault(""));
  // Root under sudo must not reach or start a separate root service.
  const rootUnderSudo =
    uid === 0 && (yield* Config.String("SUDO_USER").pipe(Config.withDefault(""))) !== "";
  const runningInsideService = [BOOT_SERVICE_UNIT_FILE, BOOT_SERVICE_TASK_FILE].includes(
    yield* Config.String(SERVICE_UNIT_ENV).pipe(Config.withDefault("")),
  );
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  // Without a login session nothing sets this, so `--user` commands cannot find the user bus.
  // The directory only appears once lingering starts the manager, so it need not exist yet.
  const userManagerEnv =
    platform === "linux" && xdgRuntimeDir === "" && uid !== undefined && !rootUnderSudo
      ? { XDG_RUNTIME_DIR: `/run/user/${uid}` }
      : undefined;
  const runner: ProcessRunner.ProcessRunner["Service"] =
    userManagerEnv === undefined
      ? processRunner
      : {
          run: (request) =>
            processRunner.run({ ...request, env: { ...userManagerEnv, ...request.env } }),
        };
  const host = input.host ?? { execPath: hostExecPath };
  const runtimePaths = pinnedRuntimePaths(path, input.baseDir, input.cliVersion, platform);
  const versionsDir = pinnedRuntimeVersionsDir(path, input.baseDir);
  const xmlSafeInstallerDirectories = installerPath.split(":").filter(
    (directory) =>
      directory.length > 0 &&
      Array.from(directory).every((character) => {
        const code = character.charCodeAt(0);
        return code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
      }),
  );
  // During an update, the running CLI and a PATH inherited from the service name the runtime
  // being replaced. The service and its agent shells should find the runtime it starts.
  const environmentPath = Array.from(
    new Set(
      [
        ...xmlSafeInstallerDirectories,
        path.dirname(host.execPath),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ].map((directory) =>
        launcherOwnsVersionsDir(path, versionsDir, directory) ? runtimePaths.versionDir : directory,
      ),
    ),
  ).join(":");

  const windowsVariable = (name: string) =>
    platform === "win32" ? Config.String(name).pipe(Config.withDefault("")) : Config.succeed("");
  const windowsSession: WindowsSession = {
    localAppData: yield* windowsVariable("LOCALAPPDATA"),
    userId: `${yield* windowsVariable("USERDOMAIN")}\\${yield* windowsVariable("USERNAME")}`,
    taskName: serviceTaskName(
      yield* windowsVariable("USERDOMAIN"),
      yield* windowsVariable("USERNAME"),
    ),
    systemRoot: (yield* windowsVariable("SystemRoot")) || "C:\\Windows",
  };
  // The unit is per user, so the launcher to stop is the one serving the installed unit's home.
  const launcherLockPath = (unit: Option.Option<string>) =>
    serviceLauncherLockPath(
      Option.getOrUndefined(Option.flatMapNullishOr(unit, bootServiceBaseDirOf)) ?? input.baseDir,
    );
  const windowsTask = ["/TN", windowsSession.taskName];
  /** Runs a command that changes the task; a task that is not registered has nothing to change. */
  const changeWindowsTask = Effect.fn("cloud.boot_service.change_windows_task")(function* (
    step: string,
    verb: string,
    flag: string,
  ) {
    const toError = (cause: unknown) => new BootServiceCommandError({ step, cause });
    const changed = yield* runner
      .run({ command: "schtasks", args: [verb, ...windowsTask, flag] })
      .pipe(Effect.mapError(toError));
    if (changed.code === 0) return;
    const queried = yield* runner
      .run({
        command: "schtasks",
        args: ["/Query", ...windowsTask, "/HRESULT"],
        timeout: Duration.seconds(5),
      })
      .pipe(Effect.mapError(toError));
    if (Number(queried.code) >>> 0 === WINDOWS_TASK_NOT_FOUND) return;
    return yield* new BootServiceCommandError({
      step,
      exitCode: Number(changed.code),
      stdoutLength: changed.stdout.length,
      stderrLength: changed.stderr.length,
    });
  });
  // Under the unit lease: a launcher registering its task again reads whether it is disabled
  // first, and must not do that around this.
  const disableWindowsTask = Effect.suspend(() =>
    Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => acquireServiceSelectionLock(unitPath),
        catch: (cause) =>
          new BootServiceCommandError({ step: "disabling the scheduled task", cause }),
      }),
      () => changeWindowsTask("disabling the scheduled task", "/Change", "/DISABLE"),
      (release) => Effect.sync(release),
    ),
  );
  const readUnit = () => fs.readFile(unitPath).pipe(Effect.map(decodeServiceUnit));
  /**
   * Task Scheduler runs its own copy of the task, so an install that starts nothing still
   * registers the new one. A task that was disabled or absent stays stopped.
   */
  const refreshWindowsTask = Effect.fn("cloud.boot_service.refresh_windows_task")(function* (
    unit: string,
  ) {
    const register = (xmlPath: string) =>
      runStep("registering the scheduled task", "schtasks", [
        "/Create",
        "/XML",
        xmlPath,
        ...windowsTask,
        "/F",
      ]);
    const registered = yield* probe("schtasks", ["/Query", ...windowsTask, "/XML"]);
    if (
      Option.isSome(registered) &&
      registered.value.code === 0 &&
      !serviceTaskIsDisabled(registered.value.stdout)
    ) {
      return yield* register(unitPath);
    }
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const disabledPath = yield* fs.makeTempFileScoped({
          directory: path.dirname(unitPath),
          prefix: ".service-task-",
        });
        yield* fs.writeFile(disabledPath, encodeServiceTask(disabledServiceTask(unit)));
        yield* register(disabledPath);
      }),
    );
  });
  // Ending the task closes the launcher's console, which the launcher takes as its SIGTERM.
  // Task Scheduler then reports the task stopped at once, so the lock says when it really is.
  const stopWindowsLauncher = Effect.gen(function* () {
    const unit = yield* readUnit().pipe(Effect.option);
    yield* runner.run({ command: "schtasks", args: ["/End", ...windowsTask] }).pipe(Effect.ignore);
    yield* Effect.tryPromise({
      try: (signal) => waitForServiceLauncherExit(launcherLockPath(unit), signal),
      catch: (cause) =>
        new BootServiceCommandError({ step: "stopping the installed service", cause }),
    });
  });
  const logPath = path.join(input.logsDir, BOOT_SERVICE_LOG_FILE);
  const resolveTarget = (systemdUnitDir: string | undefined) => {
    const manager = selectBootServiceManager({
      platform,
      homeDir,
      xdgConfigHome,
      systemdUnitDir,
      uid,
      path,
      environmentPath,
      ...(windowsSession.localAppData === "" || windowsSession.userId === "\\"
        ? {}
        : {
            windows: {
              session: windowsSession,
              steps: {
                disable: disableWindowsTask,
                stopLauncher: stopWindowsLauncher,
                remove: changeWindowsTask("removing the scheduled task", "/Delete", "/F"),
              },
            },
          }),
    });
    const unitPath = manager?.unitPath ?? "";
    const plan: BootServicePlan = {
      program: [runtimePaths.entryPath, "__service-launcher"],
      baseDir: input.baseDir,
      logPath,
      unitPath,
      environmentPath,
    };
    return { manager, unitPath, plan };
  };
  let systemdUnitDir = platform === "linux" ? yield* readSystemdUnitDirectory(runner) : undefined;
  let { manager: detectedManager, unitPath, plan } = resolveTarget(systemdUnitDir);
  const statePath = path.join(input.baseDir, "runtime", SERVICE_STATE_FILE);
  const restartPendingPath = path.join(input.baseDir, "runtime", SERVICE_RESTART_PENDING_FILE);
  const otherBaseDirOf = (unit: string) => {
    const installedBaseDir = bootServiceBaseDirOf(unit);
    return installedBaseDir !== undefined &&
      path.resolve(installedBaseDir) !== path.resolve(input.baseDir)
      ? installedBaseDir
      : undefined;
  };
  const writeDurably = (filePath: string, contents: string | Uint8Array) =>
    Effect.scoped(
      Effect.gen(function* () {
        const directory = path.dirname(filePath);
        yield* fs.makeDirectory(directory, { recursive: true });
        const tempPath = yield* fs.makeTempFileScoped({ directory, prefix: ".service-write-" });
        yield* typeof contents === "string"
          ? fs.writeFileString(tempPath, contents, { mode: 0o600 })
          : fs.writeFile(tempPath, contents, { mode: 0o600 });
        // Opened read-write: Windows refuses to flush a handle without write access.
        yield* (yield* fs.open(tempPath, { flag: "r+" })).sync;
        yield* fs.rename(tempPath, filePath);
        // Windows has no directory fsync (EPERM); NTFS journals the rename.
        yield* (yield* fs.open(directory, { flag: "r" })).sync.pipe(
          Effect.catchIf(
            (error) => (error.reason.cause as NodeJS.ErrnoException | undefined)?.code === "EPERM",
            () => Effect.void,
          ),
        );
      }),
    ).pipe(Effect.mapError((cause) => new BootServiceInstallError({ cause })));
  const planForUnit = (unit: string): BootServicePlan => {
    const effectiveInstallBinDir =
      installBinDir || serviceUnitEnvironmentValueOf(unit, "EXODUS_INSTALL_BIN_DIR");
    return effectiveInstallBinDir ? { ...plan, installBinDir: effectiveInstallBinDir } : plan;
  };
  const requireManager = Effect.suspend(() =>
    detectedManager === undefined
      ? new BootServiceUnsupportedError({ platform })
      : Effect.succeed(detectedManager),
  );

  const logFailure = (error: { readonly message: string }) =>
    DateTime.now.pipe(
      Effect.flatMap((now) =>
        fs.writeFileString(logPath, `${DateTime.formatIso(now)} ${error.message}\n`, { flag: "a" }),
      ),
      Effect.ignore,
    );

  const runStep = Effect.fn("cloud.boot_service.run_step")(function* (
    step: string,
    command: string,
    args: ReadonlyArray<string>,
    options?: { readonly timeout?: Duration.Input },
  ) {
    return yield* runner.run({ command, args, timeout: options?.timeout }).pipe(
      Effect.mapError((cause) => new BootServiceCommandError({ step, cause })),
      Effect.filterOrFail(
        (result) => result.code === 0,
        (result) =>
          new BootServiceCommandError({
            step,
            exitCode: Number(result.code),
            stdoutLength: result.stdout.length,
            stderrLength: result.stderr.length,
          }),
      ),
      Effect.tapError(logFailure),
    );
  });

  const runSteps = (steps: ReadonlyArray<BootServiceStep>) =>
    Effect.forEach(
      steps,
      (entry) => {
        const run =
          "run" in entry
            ? entry.run.pipe(
                Effect.timeoutOrElse({
                  duration: entry.timeout ?? Duration.seconds(60),
                  orElse: () => Effect.fail(new BootServiceCommandError({ step: entry.step })),
                }),
                Effect.tapError(logFailure),
              )
            : runStep(
                entry.step,
                entry.command,
                entry.args,
                entry.timeout === undefined ? undefined : { timeout: entry.timeout },
              );
        return entry.optional === true ? run.pipe(Effect.ignore) : run.pipe(Effect.asVoid);
      },
      { discard: true },
    );

  const probe = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: Duration.seconds(5) }).pipe(Effect.option);
  const succeeded = (result: Option.Option<ProcessRunner.ProcessRunOutput>) =>
    Option.isSome(result) && result.value.code === 0;
  const probeSystemdService = () =>
    Effect.all(
      [
        probe("systemctl", ["--user", "is-enabled", BOOT_SERVICE_UNIT_FILE]),
        probe("systemctl", ["--user", "is-active", BOOT_SERVICE_UNIT_FILE]),
      ],
      { concurrency: "unbounded" },
    );
  const withSelectionLock = <A, E, R>(selectionPath: string, operation: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => acquireServiceSelectionLock(selectionPath),
        catch: (cause) => new BootServiceInstallError({ cause }),
      }),
      () => operation,
      (release) => Effect.sync(release),
    );

  // Reuse the desktop marker so already released servers recognize the restart.
  const restartMarker = path.join(input.baseDir, "runtime", DESKTOP_UPDATE_RESTART_MARKER_FILE);
  const markRestart = fs.writeFileString(restartMarker, "", { mode: 0o600 }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.logWarning("Could not mark the service restart to preserve its relay tunnel", {
        errorTag: error._tag,
      }).pipe(Effect.as(false)),
    ),
  );
  const stopForRestart = (steps: ReadonlyArray<BootServiceStep>, queued = false) =>
    Effect.acquireUseRelease(
      markRestart,
      () => runSteps(steps),
      (marked, exit) =>
        // When a restart is queued, the outgoing server still needs to read the marker.
        marked && (!queued || Exit.isFailure(exit))
          ? fs.remove(restartMarker, { force: true }).pipe(Effect.ignore)
          : Effect.void,
    );
  const handOffRestart = (handoff: BootServiceHandoff) =>
    runSteps(handoff.prepare).pipe(Effect.andThen(stopForRestart(handoff.restart, true)));

  const install = Effect.fn("cloud.boot_service.install")(function* (options?: {
    readonly allowDowngrade?: boolean;
    readonly start?: boolean;
  }) {
    let manager = yield* requireManager;
    if (manager.kind === "systemd" && systemdUnsafeValue(plan)) {
      return yield* new BootServiceBaseDirUnsupportedError({ baseDir: input.baseDir });
    }
    // The unit is per user. Rewriting one that serves another home moves the
    // service onto this home's data, which looks like every thread vanished.
    const refuseOtherBaseDir = Effect.gen(function* () {
      const existingUnit = yield* readUnit().pipe(Effect.option);
      const installedBaseDir = Option.isSome(existingUnit)
        ? otherBaseDirOf(existingUnit.value)
        : undefined;
      if (installedBaseDir !== undefined) {
        return yield* new BootServiceOtherBaseDirError({
          installedBaseDir,
          baseDir: input.baseDir,
        });
      }
    });
    yield* refuseOtherBaseDir;
    yield* fs
      .makeDirectory(input.logsDir, { recursive: true })
      .pipe(Effect.mapError((cause) => new BootServiceInstallError({ cause })));

    if (manager.kind === "systemd") {
      yield* requireSystemdPrerequisites.pipe(Effect.tapError(logFailure));
      // Without a session the manager was unreachable at construction, and the one lingering
      // started may use another config root than this shell's XDG_CONFIG_HOME.
      if (systemdUnitDir === undefined) {
        systemdUnitDir = yield* readSystemdUnitDirectory(runner);
        ({ manager: detectedManager, unitPath, plan } = resolveTarget(systemdUnitDir));
        manager = yield* requireManager;
        yield* refuseOtherBaseDir;
      }
    }

    yield* ensurePinnedRuntimeInstalled({
      baseDir: input.baseDir,
      version: input.cliVersion,
      fs,
      path,
      runner,
      httpClient,
      platform,
      arch,
      releaseBaseUrl,
      validate: (runtime) =>
        runner
          .run({
            command: pinnedRuntimeCommand(runtime).command,
            args: [...pinnedRuntimeCommand(runtime).args, "--version"],
            timeout: Duration.seconds(30),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new PinnedRuntimeInstallError({
                  step: "verifying the pinned t3 runtime",
                  cause,
                }),
            ),
            Effect.flatMap((result) => {
              const reportedVersion = /\bv(\S+)\s*$/.exec(result.stdout)?.[1];
              return result.code === 0 && reportedVersion === input.cliVersion
                ? Effect.void
                : Effect.fail(
                    new PinnedRuntimeInstallError({
                      step: "verifying the pinned t3 runtime",
                      exitCode: Number(result.code),
                      stdoutLength: result.stdout.length,
                      stderrLength: result.stderr.length,
                    }),
                  );
            }),
          ),
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "PinnedRuntimeInstallError"
          ? new BootServiceCommandError({
              step: error.step,
              exitCode: error.exitCode,
              stdoutLength: error.stdoutLength,
              stderrLength: error.stderrLength,
              cause: error,
            })
          : new BootServiceInstallError({ cause: error }),
      ),
    );
    const installed = yield* fs
      .exists(unitPath)
      .pipe(Effect.mapError((cause) => new BootServiceInstallError({ cause })));
    // Stop outside the selection lock: the launcher may be waiting to acquire it.
    const start = options?.start !== false;
    if (installed && start && runningInsideService && manager.kind === "systemd") {
      // Stopping the unit from inside it kills this process before the start.
      // A transient unit runs the same install from outside, stop first, so it
      // still serialises with a remote update the launcher may be starting.
      yield* runStep("handing the install to a transient unit", "systemd-run", [
        "--user",
        "--collect",
        "--quiet",
        // Transient properties reach systemd literally, unlike unit-file specifiers.
        `--property=StandardOutput=append:${logPath}`,
        `--property=StandardError=append:${logPath}`,
        `--setenv=${SERVICE_UNIT_ENV}=`,
        runtimePaths.entryPath,
        "service",
        "install",
        "--base-dir",
        // systemd expands $VAR in arguments (not in the executable path).
        input.baseDir.replaceAll("$", () => "$$"),
        ...(options?.allowDowngrade === true ? ["--allow-downgrade"] : []),
      ]);
      const unit = yield* readUnit().pipe(
        Effect.mapError((cause) => new BootServiceInstallError({ cause })),
      );
      return { ...planForUnit(unit), handedOff: true };
    }
    // Task Scheduler restarts the task itself, so the files are written as for a deferred
    // restart while this launcher keeps running, then the restart is handed to the manager.
    const handoff =
      installed && start && runningInsideService && manager.kind === "schtasks"
        ? manager.handoff
        : undefined;
    if (installed && start && handoff === undefined) {
      yield* stopForRestart(manager.stop);
    }

    // State first, then unit. The launcher acquires only one at a time, and a
    // failure to lock the unit must never prevent its durable update commit.
    const installedPlan = yield* withSelectionLock(
      statePath,
      withSelectionLock(
        unitPath,
        Effect.gen(function* () {
          const currentlyInstalled = yield* fs.exists(unitPath);
          const previousStateText = yield* fs.readFileString(statePath).pipe(Effect.option);
          if (Option.isSome(previousStateText)) {
            const installedVersion = serviceStateActiveVersion(previousStateText.value);
            if (serviceStateHasPendingUpdate(previousStateText.value)) {
              const windows = platform === "win32";
              const quote = (word: string) => `'${word.replaceAll("'", windows ? "''" : "'\\''")}'`;
              const launcher = (version: string) =>
                quote(pinnedRuntimePaths(path, input.baseDir, version, platform).entryPath);
              return yield* new BootServiceUpdatePendingError(
                !currentlyInstalled && installedVersion !== undefined
                  ? {
                      // PowerShell has no inline variable assignment; the launcher takes a flag.
                      recoveryCommand: windows
                        ? `& ${launcher(installedVersion)} __service-launcher --base-dir ${quote(input.baseDir)}`
                        : `EXODUS_HOME=${quote(input.baseDir)} ${launcher(installedVersion)} __service-launcher`,
                    }
                  : {},
              );
            }
            // Read the final version after stopping the launcher; a remote update may finish after the status check.
            if (
              installedVersion !== undefined &&
              options?.allowDowngrade !== true &&
              compareExactServiceVersions(input.cliVersion, installedVersion) < 0
            ) {
              return yield* new BootServiceDowngradeRefusedError({
                installedVersion,
                targetVersion: input.cliVersion,
              });
            }
          }
          yield* fs
            .makeDirectory(path.dirname(unitPath), { recursive: true })
            .pipe(Effect.mapError((cause) => new BootServiceInstallError({ cause })));
          // Files can match the new version even when activation fails; keep that install retryable.
          yield* fs.writeFileString(restartPendingPath, `${input.cliVersion}\n`, { mode: 0o600 });
          const plan = planForUnit(currentlyInstalled ? yield* readUnit() : "");
          yield* writeDurably(
            statePath,
            // @effect-diagnostics-next-line globalJsonInEffect:off - fixed launcher-owned document.
            `${JSON.stringify(
              {
                protocol: SERVICE_LAUNCHER_PROTOCOL,
                activeVersion: input.cliVersion,
              } satisfies ServiceState,
              null,
              2,
            )}\n`,
          );
          if (
            (!start || handoff !== undefined) &&
            (currentlyInstalled || Option.isSome(previousStateText))
          ) {
            const written = yield* fs.readFileString(statePath);
            if (serviceStateActiveVersion(written) !== input.cliVersion) {
              return yield* new BootServiceUpdatePendingError();
            }
          }
          const unit = manager.render(plan);
          yield* writeDurably(
            unitPath,
            manager.kind === "schtasks" ? encodeServiceTask(unit) : unit,
          );
          if (!start && manager.kind === "schtasks") yield* refreshWindowsTask(unit);
          return plan;
        }),
      ),
    ).pipe(
      Effect.tap(
        Effect.gen(function* () {
          if (handoff !== undefined) {
            yield* handOffRestart(handoff);
          } else if (start) {
            yield* runSteps(manager.activate);
            yield* withSelectionLock(
              statePath,
              Effect.gen(function* () {
                // A concurrent deferred install may now be waiting for a newer restart.
                const selected = parseServiceState(yield* fs.readFileString(statePath));
                if (selected?.activeVersion === input.cliVersion && selected.update === undefined) {
                  yield* fs.remove(restartPendingPath, { force: true });
                }
              }),
            );
          }
        }),
      ),
      Effect.mapError((cause) =>
        cause._tag === "PlatformError" ? new BootServiceInstallError({ cause }) : cause,
      ),
      Effect.tapError(() =>
        installed && start && handoff === undefined
          ? runSteps(manager.restart).pipe(Effect.ignore)
          : Effect.void,
      ),
    );
    return handoff !== undefined ? { ...installedPlan, handedOff: true } : installedPlan;
  });

  const { requireSystemdPrerequisites, restart, withStopped, uninstall, status } =
    makeBootServiceControl({
      fs,
      path,
      input,
      uid,
      rootUnderSudo,
      runningInsideService,
      logPath,
      statePath,
      restartPendingPath,
      requireManager,
      readUnit,
      bootServiceBaseDirOf,
      otherBaseDirOf,
      planForUnit,
      systemdUnsafeValue,
      runStep,
      runSteps,
      handOffRestart,
      stopForRestart,
      probe,
      succeeded,
      probeSystemdService,
      launcherLockPath,
      windowsTaskName: windowsSession.taskName,
      runtimePaths,
      get detectedManager() {
        return detectedManager;
      },
      get unitPath() {
        return unitPath;
      },
    });

  return BootService.of({ install, restart, withStopped, uninstall, status });
});

export const layer = (input: {
  readonly baseDir: string;
  readonly logsDir: string;
  readonly cliVersion: string;
  readonly host?: BootServiceHost;
}) => Layer.effect(BootService, make(input));
