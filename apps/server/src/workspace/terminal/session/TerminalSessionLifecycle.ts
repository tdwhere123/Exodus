import {
  DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
  TerminalCwdNotDirectoryError,
  TerminalCwdNotFoundError,
  TerminalCwdStatError,
  TerminalNotRunningError,
  TerminalProviderEnvironmentError,
  TerminalProviderInstanceNotFoundError,
  TerminalSessionLookupError,
  type TerminalAttachInput,
  type TerminalCloseInput,
  type TerminalError,
  type TerminalEvent,
  type TerminalObserveInput,
  type TerminalOpenInput,
  type TerminalSessionSnapshot,
} from "@exodus/contracts/workspace";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { withWorkspaceLease } from "../../files/leases/workspaceLease.ts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import { BoundedTerminalHistory, neutralizeInheritedHistory } from "../TerminalHistory.ts";
import type { TerminalHistoryStore } from "../TerminalHistoryStore.ts";
import { CLOSE_IDLE_QUERY_TIMEOUT, type SubprocessInspectorSource } from "../TerminalProcess.ts";
import { normalizedRuntimeEnv } from "../TerminalEnv.ts";
import {
  DEFAULT_OPEN_COLS,
  DEFAULT_OPEN_ROWS,
  nowIso,
  snapshot,
  terminalActivityMark,
  TerminalCwdRecovery,
  toSessionKey,
  type TerminalSessionAccess,
  type TerminalSessionState,
} from "../TerminalSession.ts";
import type { TerminalSessionSpawn } from "../TerminalSessionSpawn.ts";
import type { TerminalProcessControl } from "./TerminalSessionProcess.ts";

export interface TerminalSessionLifecycle {
  readonly open: (
    input: TerminalOpenInput,
  ) => Effect.Effect<TerminalSessionSnapshot, TerminalError>;
  readonly getShell: (input: TerminalObserveInput) => Effect.Effect<string, TerminalError>;
  readonly close: (input: TerminalCloseInput) => Effect.Effect<void, TerminalError>;
  readonly closeIdle: (input: {
    readonly threadId: string;
    readonly terminalId?: string;
  }) => Effect.Effect<void>;
  readonly closeOnSettle: (input: { readonly threadId: string }) => Effect.Effect<void>;
  readonly hasActiveSubprocess: (input: { readonly threadId: string }) => Effect.Effect<boolean>;
  readonly openLocked: (
    input: TerminalOpenInput,
  ) => Effect.Effect<TerminalSessionSnapshot, TerminalError>;
  readonly openOrAttachForStream: (
    requestedInput: TerminalAttachInput,
  ) => Effect.Effect<TerminalSessionSnapshot | null, TerminalError>;
  readonly resolveLaunchInputEnvironment: <Input extends TerminalOpenInput | TerminalAttachInput>(
    input: Input,
  ) => Effect.Effect<
    Input,
    TerminalProviderInstanceNotFoundError | TerminalProviderEnvironmentError
  >;
}

export function makeTerminalSessionLifecycle(input: {
  readonly platform: NodeJS.Platform;
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
  readonly historyLineLimit: number;
  readonly historyByteLimit: number;
  readonly closedSessionKeys: Set<string>;
  readonly access: TerminalSessionAccess;
  readonly historyStore: TerminalHistoryStore;
  readonly spawn: TerminalSessionSpawn;
  readonly processControl: TerminalProcessControl;
  readonly inspectorSource: SubprocessInspectorSource;
  readonly publishEvent: (event: TerminalEvent) => Effect.Effect<void>;
  readonly withSharedGrid: <
    A extends { readonly cols?: number | undefined; readonly rows?: number | undefined },
  >(
    sessionKey: string,
    value: A,
  ) => A;
  readonly resizeSession: (
    session: TerminalSessionState,
    process: NonNullable<TerminalSessionState["process"]>,
    cols: number,
    rows: number,
  ) => Effect.Effect<void, TerminalError>;
  readonly resolveProviderInstanceEnvironment?: (
    providerInstanceId: string,
    env: Record<string, string> | undefined,
  ) => Effect.Effect<
    Record<string, string>,
    TerminalProviderInstanceNotFoundError | TerminalProviderEnvironmentError
  >;
  readonly unregisterTerminal: (input: {
    readonly threadId: string;
    readonly terminalId: string;
  }) => Effect.Effect<void>;
}): TerminalSessionLifecycle {
  const {
    platform,
    path,
    fileSystem,
    historyLineLimit,
    historyByteLimit,
    closedSessionKeys,
    access,
    historyStore,
    spawn,
    processControl,
    inspectorSource,
    publishEvent,
    withSharedGrid,
    resizeSession,
    resolveProviderInstanceEnvironment,
    unregisterTerminal,
  } = input;
  const {
    modifyManagerState,
    withThreadLock,
    getSession,
    requireSession,
    sessionsForThread,
    evictInactiveSessionsIfNeeded,
  } = access;

  const resolveLaunchInputEnvironment = Effect.fn("terminal.resolveLaunchInputEnvironment")(
    function* <Input extends TerminalOpenInput | TerminalAttachInput>(
      launchInput: Input,
    ): Effect.fn.Return<
      Input,
      TerminalProviderInstanceNotFoundError | TerminalProviderEnvironmentError
    > {
      if (launchInput.providerInstanceId === undefined) return launchInput;
      const resolver = resolveProviderInstanceEnvironment;
      if (resolver === undefined) {
        return yield* new TerminalProviderInstanceNotFoundError({
          providerInstanceId: ProviderInstanceId.make(launchInput.providerInstanceId),
        });
      }
      const env = yield* resolver(launchInput.providerInstanceId, launchInput.env);
      return { ...launchInput, env };
    },
  );

  const assertValidCwd = Effect.fn("terminal.assertValidCwd")(function* (cwd: string) {
    const stat = fileSystem.stat(cwd).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? new TerminalCwdNotFoundError({ cwd })
            : new TerminalCwdStatError({ cwd, cause }),
      }),
    );
    const stats = yield* stat.pipe(
      Effect.catchTags({
        TerminalCwdNotFoundError: (error) =>
          Effect.flatMap(TerminalCwdRecovery, (recover) =>
            recover(error).pipe(Effect.andThen(stat)),
          ),
      }),
    );
    if (stats.type !== "Directory") {
      return yield* new TerminalCwdNotDirectoryError({ cwd });
    }
  });

  const closeSession = Effect.fn("terminal.closeSession")(function* (
    threadId: string,
    terminalId: string,
    deleteHistoryOnClose: boolean,
  ) {
    const key = toSessionKey(threadId, terminalId);
    const session = yield* getSession(threadId, terminalId);
    const closedEventSequence = Option.isSome(session) ? session.value.eventSequence + 1 : 0;

    if (Option.isSome(session)) {
      yield* processControl.stopProcess(session.value);
      yield* unregisterTerminal({ threadId, terminalId });
      yield* historyStore.persistHistory(threadId, terminalId, session.value.history);
    }

    yield* historyStore.flushPersist(threadId, terminalId);

    const removed = yield* modifyManagerState((state) => {
      closedSessionKeys.add(key);
      if (!state.sessions.has(key)) {
        return [false, state] as const;
      }
      const sessions = new Map(state.sessions);
      sessions.delete(key);
      return [true, { ...state, sessions }] as const;
    });

    if (removed) {
      yield* publishEvent({
        type: "closed",
        threadId,
        terminalId,
        sequence: closedEventSequence,
      });
    }

    if (deleteHistoryOnClose) {
      yield* historyStore.deleteHistory(threadId, terminalId);
    }
  });

  const openWithWorkspaceLease = Effect.fn("terminal.openLocked")(function* (
    requestedInput: TerminalOpenInput,
  ) {
    const terminalId = requestedInput.terminalId;
    yield* assertValidCwd(requestedInput.cwd);

    const sessionKey = toSessionKey(requestedInput.threadId, terminalId);
    const openInput = withSharedGrid(sessionKey, requestedInput);
    const existing = yield* getSession(openInput.threadId, terminalId);
    if (Option.isNone(existing)) {
      yield* historyStore.flushPersist(openInput.threadId, terminalId);
      const inherited = yield* historyStore.readHistory(openInput.threadId, terminalId);
      const history = new BoundedTerminalHistory(
        historyLineLimit,
        neutralizeInheritedHistory(
          inherited.value(),
          historyLineLimit,
          Math.min(historyByteLimit, DEFAULT_MAX_TERMINAL_BUFFER_BYTES),
        ),
        historyByteLimit,
      );
      const cols = openInput.cols ?? DEFAULT_OPEN_COLS;
      const rows = openInput.rows ?? DEFAULT_OPEN_ROWS;
      const session: TerminalSessionState = {
        threadId: openInput.threadId,
        terminalId,
        cwd: openInput.cwd,
        worktreePath: openInput.worktreePath ?? null,
        status: "starting",
        pid: null,
        history,
        pendingHistoryControlSequence: "",
        pendingProcessEvents: [],
        pendingProcessEventIndex: 0,
        processEventDrainRunning: false,
        exitCode: null,
        exitSignal: null,
        updatedAt: yield* nowIso,
        eventSequence: 0,
        inputCount: 0,
        cols,
        rows,
        process: null,
        shell: null,
        unsubscribeData: null,
        unsubscribeExit: null,
        hasRunningSubprocess: false,
        childCommandLabel: null,
        runtimeEnv: normalizedRuntimeEnv(openInput.env),
        stopOnSettle: openInput.stopOnSettle ?? false,
        startupError: null,
      };

      const createdSession = session;
      yield* modifyManagerState((state) => {
        const sessions = new Map(state.sessions);
        sessions.set(sessionKey, createdSession);
        closedSessionKeys.delete(sessionKey);
        return [undefined, { ...state, sessions }] as const;
      });

      yield* evictInactiveSessionsIfNeeded();
      yield* spawn.startSession(
        session,
        {
          cwd: openInput.cwd,
          ...(openInput.worktreePath !== undefined ? { worktreePath: openInput.worktreePath } : {}),
          cols,
          rows,
        },
        "started",
      );
      return snapshot(session);
    }

    const liveSession = existing.value;
    if (openInput.stopOnSettle !== undefined) liveSession.stopOnSettle = openInput.stopOnSettle;
    const nextRuntimeEnv = normalizedRuntimeEnv(openInput.env);
    const currentRuntimeEnv = liveSession.runtimeEnv;
    const targetCols = openInput.cols ?? liveSession.cols;
    const targetRows = openInput.rows ?? liveSession.rows;
    const runtimeEnvChanged = !Equal.equals(currentRuntimeEnv, nextRuntimeEnv);
    const nextWorktreePath =
      openInput.worktreePath !== undefined
        ? (openInput.worktreePath ?? null)
        : liveSession.worktreePath;
    const launchContextChanged =
      liveSession.cwd !== openInput.cwd ||
      runtimeEnvChanged ||
      liveSession.worktreePath !== nextWorktreePath;

    if (launchContextChanged) {
      yield* processControl.stopProcess(liveSession);
      liveSession.cwd = openInput.cwd;
      liveSession.worktreePath = nextWorktreePath;
      liveSession.runtimeEnv = nextRuntimeEnv;
      liveSession.history.clear();
      liveSession.pendingHistoryControlSequence = "";
      liveSession.pendingProcessEvents = [];
      liveSession.pendingProcessEventIndex = 0;
      liveSession.processEventDrainRunning = false;
      yield* historyStore.persistHistory(
        liveSession.threadId,
        liveSession.terminalId,
        liveSession.history,
      );
    } else if (liveSession.status === "exited" || liveSession.status === "error") {
      liveSession.runtimeEnv = nextRuntimeEnv;
      liveSession.worktreePath = nextWorktreePath;
      liveSession.history.clear();
      liveSession.pendingHistoryControlSequence = "";
      liveSession.pendingProcessEvents = [];
      liveSession.pendingProcessEventIndex = 0;
      liveSession.processEventDrainRunning = false;
      yield* historyStore.persistHistory(
        liveSession.threadId,
        liveSession.terminalId,
        liveSession.history,
      );
    }

    if (!liveSession.process) {
      yield* spawn.startSession(
        liveSession,
        {
          cwd: openInput.cwd,
          worktreePath: liveSession.worktreePath,
          cols: targetCols,
          rows: targetRows,
        },
        "started",
      );
      return snapshot(liveSession);
    }

    if (liveSession.cols !== targetCols || liveSession.rows !== targetRows) {
      yield* resizeSession(liveSession, liveSession.process, targetCols, targetRows);
    }

    return snapshot(liveSession);
  });

  const openLocked = (openInput: TerminalOpenInput) =>
    withWorkspaceLease(
      path.resolve(openInput.worktreePath ?? openInput.cwd),
      openWithWorkspaceLease(openInput),
    );

  const open: TerminalSessionLifecycle["open"] = (openInput) =>
    withThreadLock(
      openInput.threadId,
      resolveLaunchInputEnvironment(openInput).pipe(Effect.flatMap(openLocked)),
    );

  const getShell = Effect.fn("terminal.getShell")(function* (observeInput: TerminalObserveInput) {
    const session = yield* requireSession(observeInput.threadId, observeInput.terminalId);
    if (session.status !== "running" || session.shell === null) {
      return yield* new TerminalNotRunningError(observeInput);
    }
    return session.shell;
  });

  const openOrAttachForStream = Effect.fnUntraced(function* (requestedInput: TerminalAttachInput) {
    const terminalId = requestedInput.terminalId;
    const attachInput = withSharedGrid(
      toSessionKey(requestedInput.threadId, terminalId),
      requestedInput,
    );
    const existing = yield* getSession(attachInput.threadId, terminalId);

    if (Option.isNone(existing)) {
      if (
        attachInput.resume &&
        closedSessionKeys.has(toSessionKey(attachInput.threadId, terminalId))
      ) {
        return null;
      }
      if (!attachInput.cwd) {
        return yield* new TerminalSessionLookupError({
          threadId: attachInput.threadId,
          terminalId,
        });
      }

      const resolvedInput = yield* resolveLaunchInputEnvironment({
        ...attachInput,
        terminalId,
        cwd: attachInput.cwd,
      });
      return yield* Effect.uninterruptible(openLocked(resolvedInput));
    }

    const session = existing.value;
    const targetCols = attachInput.cols ?? session.cols;
    const targetRows = attachInput.rows ?? session.rows;

    if (
      !attachInput.resume &&
      !session.process &&
      attachInput.cwd &&
      attachInput.restartIfNotRunning === true
    ) {
      const resolvedInput = yield* resolveLaunchInputEnvironment({
        ...attachInput,
        terminalId,
        cwd: attachInput.cwd,
      });
      return yield* Effect.uninterruptible(openLocked(resolvedInput));
    }

    if (
      session.process &&
      session.status === "running" &&
      (session.cols !== targetCols || session.rows !== targetRows)
    ) {
      yield* resizeSession(session, session.process, targetCols, targetRows);
    }

    return snapshot(session);
  });

  const close: TerminalSessionLifecycle["close"] = (closeInput: TerminalCloseInput) =>
    withThreadLock(
      closeInput.threadId,
      Effect.gen(function* () {
        if (closeInput.terminalId) {
          yield* closeSession(
            closeInput.threadId,
            closeInput.terminalId,
            closeInput.deleteHistory === true,
          );
          return;
        }

        const threadSessions = yield* sessionsForThread(closeInput.threadId);
        yield* Effect.forEach(
          threadSessions,
          (session) => closeSession(closeInput.threadId, session.terminalId, false),
          { discard: true },
        );

        if (closeInput.deleteHistory) {
          yield* historyStore.deleteAllHistoryForThread(closeInput.threadId);
        }
      }),
    );

  const closeIdle = Effect.fn("terminal.closeIdle")(
    function* (idleInput: Parameters<TerminalSessionLifecycle["closeIdle"]>[0]) {
      const running = yield* withThreadLock(
        idleInput.threadId,
        sessionsForThread(idleInput.threadId).pipe(
          Effect.map((sessions) =>
            sessions.flatMap((session) =>
              session.status === "running" &&
              session.pid !== null &&
              Number.isInteger(session.pid) &&
              (idleInput.terminalId === undefined || session.terminalId === idleInput.terminalId)
                ? [
                    {
                      session,
                      pid: session.pid,
                      process: session.process,
                      mark: terminalActivityMark(session),
                    },
                  ]
                : [],
            ),
          ),
        ),
      );
      if (running.length === 0) return;
      // Process inspection can block. Let terminal input and process replacement run while it does.
      const { inspector: inspectorResult } = yield* inspectorSource.acquireSubprocessInspector(
        platform === "win32" ? CLOSE_IDLE_QUERY_TIMEOUT.win32 : CLOSE_IDLE_QUERY_TIMEOUT.posix,
      );
      const inspector = yield* Effect.fromResult(inspectorResult);
      for (const { session, pid, process, mark } of running) {
        const result = yield* inspector(pid, session.shell);
        if (result.hasRunningSubprocess) continue;
        yield* withThreadLock(
          idleInput.threadId,
          Effect.gen(function* () {
            const current = yield* getSession(idleInput.threadId, session.terminalId);
            if (
              Option.isSome(current) &&
              current.value === session &&
              session.status === "running" &&
              session.process === process &&
              session.pid === pid &&
              terminalActivityMark(session) === mark
            ) {
              yield* closeSession(idleInput.threadId, session.terminalId, false);
            }
          }),
        );
      }
    },
    (effect, idleInput) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to close idle terminals", {
            threadId: idleInput.threadId,
            error: error.message,
          }),
        ),
      ),
  );

  const closeOnSettle = Effect.fn("terminal.closeOnSettle")(function* (settleInput: {
    readonly threadId: string;
  }) {
    yield* withThreadLock(
      settleInput.threadId,
      Effect.gen(function* () {
        const sessions = yield* sessionsForThread(settleInput.threadId);
        yield* Effect.forEach(
          sessions.filter((session) => session.stopOnSettle),
          (session) => closeSession(settleInput.threadId, session.terminalId, false),
          { discard: true },
        );
      }),
    );
    yield* closeIdle(settleInput);
  });

  const hasActiveSubprocess = Effect.fn("terminal.hasActiveSubprocess")(function* (activeInput: {
    readonly threadId: string;
  }) {
    // Settling closes stopOnSettle sessions, so their work must not hold settlement back.
    const running = (yield* sessionsForThread(activeInput.threadId)).filter(
      (session): session is TerminalSessionState & { pid: number } =>
        session.status === "running" && Number.isInteger(session.pid) && !session.stopOnSettle,
    );
    if (running.length === 0) return false;
    const { inspector } = yield* inspectorSource.acquireSubprocessInspector(
      platform === "win32" ? CLOSE_IDLE_QUERY_TIMEOUT.win32 : CLOSE_IDLE_QUERY_TIMEOUT.posix,
    );
    // A failed process query falls back to the last poll's answer.
    const isActive = (session: (typeof running)[number]) =>
      Result.isFailure(inspector)
        ? Effect.succeed(session.hasRunningSubprocess)
        : inspector.success(session.pid, session.shell).pipe(
            Effect.map((result) => result.hasRunningSubprocess),
            Effect.orElseSucceed(() => session.hasRunningSubprocess),
          );
    return Option.isSome(yield* Effect.findFirst(running, isActive));
  });

  return {
    open,
    getShell,
    close,
    closeIdle,
    closeOnSettle,
    hasActiveSubprocess,
    openLocked,
    openOrAttachForStream,
    resolveLaunchInputEnvironment,
  };
}
