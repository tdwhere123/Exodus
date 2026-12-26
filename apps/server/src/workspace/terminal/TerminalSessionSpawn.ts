import type { TerminalEvent } from "@exodus/contracts/workspace";
import type { AgentScopeShape } from "@exodus/shared/AgentScope";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as PtyAdapter from "@exodus/shared/PtyAdapter";
import type { SpawnExecutableResolver } from "@exodus/shared/shell";
import * as Effect from "effect/Effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- A PTY incarnation stays unique across manager restarts and PID reuse.
import * as NodeCrypto from "node:crypto";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { increment, terminalSessionsTotal } from "../../platform/observability/Metrics.ts";
import { createTerminalSpawnEnv } from "./TerminalEnv.ts";
import {
  formatShellCandidate,
  isRetryableShellSpawnError,
  resolveShellCandidates,
  type ShellCandidate,
} from "./TerminalShell.ts";
import {
  advanceEventSequence,
  cleanupProcessHandles,
  enqueueProcessEvent,
  nowIso,
  snapshot,
  type TerminalSessionAccess,
  type TerminalSessionState,
  type TerminalStartInput,
} from "./TerminalSession.ts";
import type { TerminalProcessControl } from "./session/TerminalSessionProcess.ts";

export interface TerminalSessionSpawn {
  readonly trySpawn: (
    shellCandidates: ReadonlyArray<ShellCandidate>,
    spawnEnv: NodeJS.ProcessEnv,
    session: TerminalSessionState,
    index?: number,
    lastError?: PtyAdapter.PtySpawnError | null,
  ) => Effect.Effect<
    { process: PtyAdapter.PtyProcess; shell: string; shellLabel: string },
    PtyAdapter.PtySpawnError
  >;
  readonly startSession: (
    session: TerminalSessionState,
    input: TerminalStartInput,
    eventType: "started" | "restarted",
  ) => Effect.Effect<void>;
}

export function makeTerminalSessionSpawn(input: {
  readonly platform: NodeJS.Platform;
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly shellResolver: () => string;
  readonly ptyAdapter: PtyAdapter.PtyAdapter["Service"];
  readonly agentScope: AgentScopeShape;
  readonly resolveExecutable: SpawnExecutableResolver;
  readonly access: TerminalSessionAccess;
  readonly processControl: TerminalProcessControl;
  readonly publishEvent: (event: TerminalEvent) => Effect.Effect<void>;
  readonly runFork: <A, E>(effect: Effect.Effect<A, E>) => unknown;
  readonly unregisterTerminal: (input: {
    readonly threadId: string;
    readonly terminalId: string;
  }) => Effect.Effect<void>;
}): TerminalSessionSpawn {
  const {
    platform,
    path,
    fileSystem,
    baseEnv,
    shellResolver,
    ptyAdapter,
    agentScope,
    resolveExecutable,
    access,
    processControl,
    publishEvent,
    runFork,
    unregisterTerminal,
  } = input;
  const { modifyManagerState, evictInactiveSessionsIfNeeded } = access;

  const trySpawn = Effect.fn("terminal.trySpawn")(function* (
    shellCandidates: ReadonlyArray<ShellCandidate>,
    spawnEnv: NodeJS.ProcessEnv,
    session: TerminalSessionState,
    index = 0,
    lastError: PtyAdapter.PtySpawnError | null = null,
  ): Effect.fn.Return<
    { process: PtyAdapter.PtyProcess; shell: string; shellLabel: string },
    PtyAdapter.PtySpawnError
  > {
    if (index >= shellCandidates.length) {
      return yield* new PtyAdapter.PtySpawnError({
        adapter: "terminal-manager",
        attemptedShells: shellCandidates.map((candidate) => formatShellCandidate(candidate)),
        ...(lastError ? { cause: lastError } : {}),
      });
    }

    const candidate = shellCandidates[index];
    if (!candidate) {
      return yield* (
        lastError ??
          new PtyAdapter.PtySpawnError({
            adapter: "terminal-manager",
            attemptedShells: [],
          })
      );
    }

    // PATH lookup must use the child's working directory, not the server's.
    const lookupEnv =
      platform === "win32"
        ? spawnEnv
        : {
            ...spawnEnv,
            PATH: (spawnEnv.PATH ?? spawnEnv.Path ?? spawnEnv.path ?? "")
              .split(":")
              // An empty entry means the working directory, which resolve("") yields.
              .map((entry) => path.resolve(session.cwd, entry.replace(/^"+|"+$/g, "")))
              .join(":"),
          };
    // POSIX node-pty can return a PTY before exec fails, so validate before accepting a candidate.
    const shellCommand = candidate.shell.includes("/")
      ? path.resolve(session.cwd, candidate.shell)
      : candidate.shell;
    const executable =
      platform !== "win32"
        ? yield* Effect.promise(async () => resolveExecutable(shellCommand, platform, lookupEnv))
        : candidate.shell;
    if (executable === undefined) {
      return yield* trySpawn(
        shellCandidates,
        spawnEnv,
        session,
        index + 1,
        new PtyAdapter.PtySpawnError({ adapter: "terminal-manager", shell: candidate.shell }),
      );
    }

    const launch = yield* agentScope.wrap({
      command: executable,
      args: candidate.args ?? [],
      name: "terminal",
      env: spawnEnv,
      survivesRestart: true,
    });
    const attempt = yield* Effect.result(
      ptyAdapter.spawn({
        shell: launch.command,
        ...(launch.args.length > 0 ? { args: [...launch.args] } : {}),
        cwd: session.cwd,
        cols: session.cols,
        rows: session.rows,
        env: spawnEnv,
      }),
    );

    if (attempt._tag === "Success") {
      return {
        process: attempt.success,
        shell: candidate.shell,
        shellLabel: formatShellCandidate(candidate),
      };
    }

    const spawnError = attempt.failure;
    if (!isRetryableShellSpawnError(spawnError)) {
      return yield* spawnError;
    }

    return yield* trySpawn(shellCandidates, spawnEnv, session, index + 1, spawnError);
  });

  const startSession = Effect.fn("terminal.startSession")(function* (
    session: TerminalSessionState,
    startInput: TerminalStartInput,
    eventType: "started" | "restarted",
  ) {
    yield* processControl.stopProcess(session);
    yield* Effect.annotateCurrentSpan({
      "terminal.thread_id": session.threadId,
      "terminal.id": session.terminalId,
      "terminal.event_type": eventType,
      "terminal.cwd": startInput.cwd,
    });

    const startingAt = yield* nowIso;
    yield* modifyManagerState((state) => {
      session.status = "starting";
      session.startupError = null;
      session.shell = null;
      session.cwd = startInput.cwd;
      session.worktreePath = startInput.worktreePath ?? null;
      session.cols = startInput.cols;
      session.rows = startInput.rows;
      session.exitCode = null;
      session.exitSignal = null;
      session.hasRunningSubprocess = false;
      session.childCommandLabel = null;
      session.pendingProcessEvents = [];
      session.pendingProcessEventIndex = 0;
      session.processEventDrainRunning = false;
      session.updatedAt = startingAt;
      return [undefined, state] as const;
    });

    let ptyProcess: PtyAdapter.PtyProcess | null = null;
    let startedShell: string | null = null;

    const startResult = yield* Effect.result(
      increment(terminalSessionsTotal, { lifecycle: eventType }).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const shellCandidates = yield* resolveShellCandidates(
              shellResolver,
              platform,
              baseEnv,
              session.runtimeEnv?.EXODUS_TERMINAL_SHELL ?? baseEnv.EXODUS_TERMINAL_SHELL,
            ).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
            const terminalEnv = createTerminalSpawnEnv(
              baseEnv,
              session.runtimeEnv,
              platform,
              yield* HostProcess.HomeDirectory,
              session.threadId,
            );
            const spawnResult = yield* trySpawn(shellCandidates, terminalEnv, session);
            ptyProcess = spawnResult.process;
            startedShell = spawnResult.shellLabel;

            const processPid = ptyProcess.pid;
            const processGeneration = NodeCrypto.randomUUID();
            let eventsActivated = false;

            let eventStamp: ReturnType<typeof advanceEventSequence> = {
              updatedAt: session.updatedAt,
              sequence: session.eventSequence,
            };
            yield* modifyManagerState((state) => {
              session.process = ptyProcess;
              session.processGeneration = processGeneration;
              session.shell = spawnResult.shell;
              session.pid = processPid;
              session.status = "running";
              // onExit may replay an exit immediately; accept it before subscribing.
              session.unsubscribeData = spawnResult.process.onData((data) => {
                if (!enqueueProcessEvent(session, processPid, { type: "output", data })) {
                  return;
                }
                if (eventsActivated)
                  runFork(processControl.drainProcessEvents(session, processPid));
              });
              session.unsubscribeExit = spawnResult.process.onExit((event) => {
                if (!enqueueProcessEvent(session, processPid, { type: "exit", event })) {
                  return;
                }
                if (eventsActivated)
                  runFork(processControl.drainProcessEvents(session, processPid));
              });
              eventStamp = advanceEventSequence(session);
              return [undefined, state] as const;
            });

            yield* publishEvent({
              type: eventType,
              threadId: session.threadId,
              terminalId: session.terminalId,
              sequence: eventStamp.sequence,
              snapshot: snapshot(session),
            });
            // Publish startup before draining any events replayed during subscription.
            eventsActivated = true;
            if (session.processEventDrainRunning)
              runFork(processControl.drainProcessEvents(session, processPid));
          }),
        ),
      ),
    );

    if (startResult._tag === "Success") {
      return;
    }

    {
      const error = startResult.failure;
      const message = error.message;
      if (ptyProcess) {
        yield* processControl.startKillEscalation(ptyProcess, session.threadId, session.terminalId);
      }

      yield* modifyManagerState((state) => {
        cleanupProcessHandles(session);
        session.status = "error";
        session.startupError = message;
        session.pid = null;
        session.process = null;
        session.hasRunningSubprocess = false;
        session.childCommandLabel = null;
        session.pendingProcessEvents = [];
        session.pendingProcessEventIndex = 0;
        session.processEventDrainRunning = false;
        advanceEventSequence(session);
        return [undefined, state] as const;
      });
      yield* unregisterTerminal({
        threadId: session.threadId,
        terminalId: session.terminalId,
      });

      yield* evictInactiveSessionsIfNeeded();

      yield* publishEvent({
        type: "error",
        threadId: session.threadId,
        terminalId: session.terminalId,
        sequence: session.eventSequence,
        message,
      });
      yield* Effect.logError("failed to start terminal", {
        threadId: session.threadId,
        terminalId: session.terminalId,
        cause: error,
        ...(startedShell ? { shell: startedShell } : {}),
      });
    }
  });

  return { trySpawn, startSession };
}
