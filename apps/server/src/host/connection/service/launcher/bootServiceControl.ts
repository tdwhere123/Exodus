import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import type { PlatformError } from "effect/PlatformError";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import * as ProcessRunner from "../../../../platform/process/processRunner.ts";
import {
  BOOT_SERVICE_LAUNCHD_LABEL,
  BOOT_SERVICE_UNIT_FILE,
  BootServiceInstallError,
  BootServicePrerequisiteError,
  type BootServiceError,
  type BootServiceHandoff,
  type BootServiceManager,
  type BootServicePlan,
  type BootServiceProblem,
  type BootServiceStatus,
  type BootServiceStep,
} from "./bootServiceInstall.ts";
import { serviceLauncherIsRunning } from "../serviceLauncher.ts";
import {
  parseServiceState,
  serviceStateActiveVersion,
  serviceTaskIsDisabled,
  withoutSystemdEnvironmentAssignment,
} from "./serviceProtocol.ts";

type Probe = (
  command: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<Option.Option<ProcessRunner.ProcessRunOutput>>;

export const makeBootServiceControl = (d: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly input: { readonly baseDir: string; readonly cliVersion: string };
  readonly uid: number | undefined;
  readonly rootUnderSudo: boolean;
  readonly runningInsideService: boolean;
  readonly logPath: string;
  readonly statePath: string;
  readonly restartPendingPath: string;
  readonly requireManager: Effect.Effect<BootServiceManager, BootServiceError>;
  readonly readUnit: () => Effect.Effect<string, PlatformError>;
  readonly bootServiceBaseDirOf: (unit: string) => string | undefined;
  readonly otherBaseDirOf: (unit: string) => string | undefined;
  readonly planForUnit: (unit: string) => BootServicePlan;
  readonly systemdUnsafeValue: (plan: BootServicePlan) => boolean;
  readonly runStep: (
    step: string,
    command: string,
    args: ReadonlyArray<string>,
    options?: { readonly timeout?: Duration.Input },
  ) => Effect.Effect<ProcessRunner.ProcessRunOutput, BootServiceError>;
  readonly runSteps: (
    steps: ReadonlyArray<BootServiceStep>,
  ) => Effect.Effect<void, BootServiceError>;
  readonly handOffRestart: (handoff: BootServiceHandoff) => Effect.Effect<void, BootServiceError>;
  readonly stopForRestart: (
    steps: ReadonlyArray<BootServiceStep>,
    queued?: boolean,
  ) => Effect.Effect<void, BootServiceError>;
  readonly probe: Probe;
  readonly succeeded: (result: Option.Option<ProcessRunner.ProcessRunOutput>) => boolean;
  readonly probeSystemdService: () => Effect.Effect<
    readonly [
      Option.Option<ProcessRunner.ProcessRunOutput>,
      Option.Option<ProcessRunner.ProcessRunOutput>,
    ]
  >;
  readonly launcherLockPath: (unit: Option.Option<string>) => string;
  readonly windowsTaskName: string;
  readonly runtimePaths: { readonly entryPath: string; readonly sentinelPath: string };
  get detectedManager(): BootServiceManager | undefined;
  get unitPath(): string;
}) => {
  const {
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
    windowsTaskName,
    runtimePaths,
  } = d;
  const lingerArgs = [
    "show-user",
    ...(uid === undefined ? [] : [String(uid)]),
    "--property=Linger",
    "--value",
  ];
  const readSystemdProblems = Effect.fn("cloud.boot_service.read_systemd_problems")(function* (
    includeService: boolean,
  ) {
    const [manager, linger] = yield* Effect.all(
      [probe("systemctl", ["--user", "show-environment"]), probe("loginctl", lingerArgs)],
      { concurrency: "unbounded" },
    );
    const problems: BootServiceProblem[] = [];
    if (!succeeded(manager)) problems.push("user-manager-unavailable");
    const lingering = succeeded(linger) && Option.isSome(linger) ? linger.value.stdout.trim() : "";
    if (lingering !== "yes") {
      problems.push(lingering === "no" ? "linger-disabled" : "linger-unavailable");
    }
    if (includeService && succeeded(manager)) {
      const [enabled, active] = yield* probeSystemdService();
      if (
        !succeeded(enabled) ||
        (Option.isSome(enabled) && enabled.value.stdout.trim() !== "enabled")
      ) {
        problems.push("service-disabled");
      }
      if (!succeeded(active)) problems.push("service-stopped");
    }
    return problems;
  });

  const requireSystemdPrerequisites = Effect.gen(function* () {
    const problems = yield* readSystemdProblems(false);
    const firstProblem = problems[0];
    if (firstProblem === undefined) return;
    // Logind reports a user without a session, whose manager is not running yet, as linger-unavailable.
    const withoutSession =
      problems.includes("linger-unavailable") && problems.includes("user-manager-unavailable");
    const lingerDisabled = problems.includes("linger-disabled");
    if (rootUnderSudo || (!lingerDisabled && !withoutSession)) {
      return yield* new BootServicePrerequisiteError({ problem: firstProblem });
    }
    yield* runStep("enabling lingering for this user", "loginctl", [
      "enable-linger",
      "--no-ask-password",
      ...(uid === undefined ? [] : [String(uid)]),
    ]).pipe(
      Effect.mapError(
        // Without a session this also fails on hosts that do not run systemd at all.
        (cause) =>
          new BootServicePrerequisiteError({
            problem: lingerDisabled ? "linger-disabled" : firstProblem,
            cause,
          }),
      ),
    );
    // Lingering starts the user manager asynchronously.
    const remaining = yield* readSystemdProblems(false).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        times: 10,
        while: (current) => current.includes("user-manager-unavailable"),
      }),
    );
    if (remaining[0]) return yield* new BootServicePrerequisiteError({ problem: remaining[0] });
  });
  // Running means the launcher holds its lock: a task can stay running after the launcher exits, while agents it left behind hold the console host open.
  const readSchtasksProblems = Effect.fn("cloud.boot_service.read_schtasks_problems")(function* (
    unit: Option.Option<string>,
  ) {
    const [task, running] = yield* Effect.all(
      [
        probe("schtasks", ["/Query", "/TN", windowsTaskName, "/XML"]),
        Effect.promise(() => serviceLauncherIsRunning(launcherLockPath(unit))),
      ],
      { concurrency: "unbounded" },
    );
    const problems: BootServiceProblem[] = [];
    if (Option.isNone(task) || task.value.code !== 0 || serviceTaskIsDisabled(task.value.stdout)) {
      problems.push("service-disabled");
    }
    if (!running) problems.push("service-stopped");
    return problems;
  });
  const restart: Effect.Effect<"restarted" | "queued" | "skipped", BootServiceError> = Effect.gen(
    function* () {
      const manager = yield* requireManager;
      const unit = yield* readUnit().pipe(Effect.option);
      if (Option.isNone(unit)) return "skipped" as const;
      const installedBaseDir = bootServiceBaseDirOf(unit.value);
      if (
        installedBaseDir === undefined ||
        path.resolve(installedBaseDir) !== path.resolve(input.baseDir)
      ) {
        return "skipped" as const;
      }
      // Writes no state, and the launcher lets an update transition in flight
      // finish before the queued stop tears it down.
      if (runningInsideService && manager.handoff !== undefined) {
        yield* handOffRestart(manager.handoff);
        return "queued" as const;
      }
      yield* stopForRestart(manager.stop);
      yield* runSteps(manager.activate).pipe(
        Effect.tapError(() => runSteps(manager.restart).pipe(Effect.ignore)),
      );
      yield* fs.remove(restartPendingPath, { force: true });
      return "restarted" as const;
    },
  ).pipe(
    Effect.mapError((cause) =>
      cause._tag === "PlatformError" ? new BootServiceInstallError({ cause }) : cause,
    ),
    Effect.withSpan("cloud.boot_service.restart"),
  );

  const withStopped = Effect.fn("cloud.boot_service.with_stopped")(function* <A, E, R>(
    operation: Effect.Effect<A, E, R>,
  ): Effect.fn.Return<A, E | BootServiceError, R> {
    if (d.detectedManager === undefined) return yield* operation;
    const manager = d.detectedManager;
    const unit = yield* readUnit().pipe(Effect.option);
    if (Option.isNone(unit)) return yield* operation;
    const installedBaseDir = bootServiceBaseDirOf(unit.value);
    if (
      installedBaseDir === undefined ||
      path.resolve(installedBaseDir) !== path.resolve(input.baseDir)
    ) {
      return yield* operation;
    }
    // `is-active` misses crash-looping systemd units; launchd can be loaded without a pid.
    // Always stop; restore only if previously active, enabled, or loaded,
    // so disabled crash loops stay stopped.
    const restore =
      manager.kind === "systemd"
        ? yield* Effect.map(
            probeSystemdService(),
            ([enabled, active]) => succeeded(active) || succeeded(enabled),
          )
        : manager.kind === "schtasks"
          ? // A task disabled while its launcher runs was left that way by an interrupted stop.
            yield* Effect.map(
              readSchtasksProblems(unit),
              (problems) =>
                !problems.includes("service-disabled") || !problems.includes("service-stopped"),
            )
          : succeeded(
              yield* probe("launchctl", ["print", `gui/${uid}/${BOOT_SERVICE_LAUNCHD_LABEL}`]),
            );
    return yield* Effect.acquireUseRelease(
      // Require every stop before repair when restoring, so the server releases the database.
      // Otherwise stops are best-effort; launchd rejects bootout of an unloaded job.
      // A failed stop may still stop the service, so restoration runs either way.
      runSteps(manager.stop.map((step) => ({ ...step, optional: !restore }))).pipe(Effect.exit),
      (stopped): Effect.Effect<A, E | BootServiceError, R> =>
        Exit.isSuccess(stopped) ? operation : Effect.failCause(stopped.cause),
      (_, exit) => {
        if (!restore) return Effect.void;
        // Start only: `activate` would also enable a unit the user disabled.
        // When the operation itself failed, its error is the one worth reporting.
        const start = runSteps(manager.restart);
        return Exit.isFailure(exit) ? Effect.ignore(start) : start;
      },
    );
  });

  const uninstall: Effect.Effect<boolean, BootServiceError> = Effect.gen(function* () {
    const manager = yield* requireManager;
    if (
      !(yield* fs
        .exists(d.unitPath)
        .pipe(Effect.mapError((cause) => new BootServiceInstallError({ cause }))))
    )
      return false;
    yield* runSteps(manager.deactivate);
    yield* fs
      .remove(d.unitPath)
      .pipe(Effect.mapError((cause) => new BootServiceInstallError({ cause })));
    yield* runSteps(manager.finalize);
    return true;
  }).pipe(Effect.withSpan("cloud.boot_service.uninstall"));

  const status: Effect.Effect<BootServiceStatus, BootServiceError> = Effect.gen(function* () {
    const manager = d.detectedManager;
    if (manager === undefined) {
      return { supported: false, installed: false, current: false, unitPath: d.unitPath, logPath };
    }
    if (!(yield* fs.exists(d.unitPath))) {
      return { supported: true, installed: false, current: false, unitPath: d.unitPath, logPath };
    }
    const [unit, runtimeEntryExists, runtimeSentinel, stateText] = yield* Effect.all([
      readUnit(),
      fs.exists(runtimePaths.entryPath),
      fs.readFileString(runtimePaths.sentinelPath).pipe(Effect.option),
      fs.readFileString(statePath).pipe(Effect.option),
    ]);
    const state = Option.isSome(stateText) ? parseServiceState(stateText.value) : undefined;
    const installedVersion = Option.isSome(stateText)
      ? serviceStateActiveVersion(stateText.value)
      : undefined;
    const installedBaseDir = bootServiceBaseDirOf(unit);
    const otherBaseDir = otherBaseDirOf(unit);
    const normalizeUnit = (contents: string) =>
      withoutSystemdEnvironmentAssignment(contents, "PATH").replace(
        /(<key>PATH<\/key>\n\s*<string>)[^<]*(<\/string>)/,
        "$1$2",
      );
    const problems: BootServiceProblem[] =
      manager.kind === "systemd"
        ? [...(yield* readSystemdProblems(true))]
        : manager.kind === "schtasks"
          ? [...(yield* readSchtasksProblems(Option.some(unit)))]
          : [];
    if (yield* fs.exists(restartPendingPath)) problems.push("restart-pending");
    return {
      supported: true,
      installed: true,
      ...(installedVersion === undefined ? {} : { installedVersion }),
      ...(installedBaseDir === undefined ? {} : { installedBaseDir }),
      ...(otherBaseDir === undefined ? {} : { otherBaseDir }),
      problems,
      current:
        problems.length === 0 &&
        !(manager.kind === "systemd" && systemdUnsafeValue(planForUnit(unit))) &&
        normalizeUnit(unit) === normalizeUnit(manager.render(planForUnit(unit))) &&
        runtimeEntryExists &&
        Option.isSome(runtimeSentinel) &&
        runtimeSentinel.value.trim() === input.cliVersion &&
        state?.activeVersion === input.cliVersion &&
        state?.update?.status !== "pending",
      unitPath: d.unitPath,
      logPath,
    };
  }).pipe(
    Effect.mapError((cause) => new BootServiceInstallError({ cause })),
    Effect.withSpan("cloud.boot_service.status"),
  );

  return { requireSystemdPrerequisites, restart, withStopped, uninstall, status };
};
