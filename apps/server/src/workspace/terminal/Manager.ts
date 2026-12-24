// @effect-diagnostics-next-line nodeBuiltinImport:off -- randomUUID is a sync identity for this manager instance.
import * as NodeCrypto from "node:crypto";

import type { ResourceMonitorProcessTableEntry } from "@exodus/contracts/host";
import {
  TerminalCwdError,
  TerminalCwdNotDirectoryError,
  TerminalCwdNotFoundError,
  TerminalCwdStatError,
  TerminalError,
  TerminalHistoryError,
  TerminalNotRunningError,
  TerminalProviderEnvironmentError,
  TerminalProviderInstanceNotFoundError,
  TerminalResizeError,
  TerminalSessionLookupError,
  TerminalWriteError,
  type TerminalAttachInput,
  type TerminalAttachStreamEvent,
  type TerminalClearInput,
  type TerminalCloseInput,
  type TerminalEvent,
  type TerminalMetadataStreamEvent,
  type TerminalObserveInput,
  type TerminalOpenInput,
  type TerminalResizeInput,
  type TerminalSessionSnapshot,
  type TerminalWriteInput,
} from "@exodus/contracts/workspace";
import { AgentScope } from "@exodus/shared/AgentScope";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as PtyAdapter from "@exodus/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@exodus/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import * as ProcessRunner from "../../platform/process/processRunner.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import * as PortScanner from "../preview/session/PortScanner.ts";
import * as NativeTelemetryClient from "../../host/perception/telemetry/NativeTelemetryClient.ts";
import {
  resolveProviderInstanceTerminalEnvironment,
  type TerminalProviderEnvironmentConfig,
} from "./providerInstanceEnvironment.ts";
import {
  DEFAULT_HISTORY_BYTE_LIMIT,
  DEFAULT_HISTORY_LINE_LIMIT,
  DEFAULT_INACTIVE_HISTORY_POOL_BYTES,
} from "./TerminalHistory.ts";
import { makeTerminalHistoryStore } from "./TerminalHistoryStore.ts";
import {
  DEFAULT_SUBPROCESS_POLL_INTERVAL_MS,
  makeSubprocessInspectorSource,
  resolvePosixPsCommand,
  TerminalSubprocessCheckError,
  type TerminalSubprocessInspector,
} from "./TerminalProcess.ts";
import { defaultShellResolver } from "./TerminalShell.ts";
import {
  createTerminalSessionAccess,
  createTerminalViewers,
  DEFAULT_MAX_RETAINED_INACTIVE_SESSIONS,
  DEFAULT_PROCESS_KILL_GRACE_MS,
  type TerminalManagerState,
} from "./TerminalSession.ts";
import { makeTerminalSessionSpawn } from "./TerminalSessionSpawn.ts";
import { makeTerminalProcessControl } from "./session/TerminalSessionProcess.ts";
import { makeTerminalSessionLifecycle } from "./session/TerminalSessionLifecycle.ts";
import { makeTerminalSessionStreams } from "./session/TerminalSessionStreams.ts";

export {
  TerminalCwdError,
  TerminalCwdNotDirectoryError,
  TerminalCwdNotFoundError,
  TerminalCwdStatError,
  TerminalError,
  TerminalHistoryError,
  TerminalNotRunningError,
  TerminalProviderEnvironmentError,
  TerminalProviderInstanceNotFoundError,
  TerminalResizeError,
  TerminalSessionLookupError,
  TerminalWriteError,
};

export { TerminalCwdRecovery } from "./TerminalSession.ts";
export type { ShellCandidate } from "./TerminalShell.ts";

export class TerminalManager extends Context.Service<
  TerminalManager,
  {
    readonly open: (
      input: TerminalOpenInput,
    ) => Effect.Effect<TerminalSessionSnapshot, TerminalError>;

    readonly getShell: (input: TerminalObserveInput) => Effect.Effect<string, TerminalError>;

    /**
     * Attached viewers share one PTY sized to the smallest of them, so a narrow client
     * still sees the whole TUI. Streams and resizes with the same `viewerId` (one client
     * connection) count as one viewer; streams without one are each their own viewer.
     */
    readonly attachStream: (
      input: TerminalAttachInput,
      listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
      registerCleanup?: (stop: () => void) => void,
      viewerId?: string,
    ) => Effect.Effect<() => void, TerminalError>;

    /**
     * The `terminal.attach` RPC stream. Overflow recovery swaps the inner subscription, so
     * `viewerId` and the size it reported stay attached until the whole stream ends.
     */
    readonly attachOutputStream: (
      input: TerminalAttachInput,
      viewerId: string,
    ) => Stream.Stream<TerminalAttachStreamEvent, TerminalError>;

    readonly observeStream: (
      input: TerminalObserveInput,
      listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
      registerCleanup?: (stop: () => void) => void,
    ) => Effect.Effect<() => void, TerminalError>;

    readonly resyncStream: (
      input: TerminalObserveInput,
      listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
      registerCleanup?: (stop: () => void) => void,
    ) => Effect.Effect<() => void, TerminalError>;

    /**
     * Attached viewers share one reply owner per PTY until it detaches. Marked replies
     * from other or detached viewer IDs are dropped; identity-free writes do not claim ownership.
     */
    readonly write: (
      input: TerminalWriteInput,
      viewerId?: string,
    ) => Effect.Effect<void, TerminalError>;

    readonly resize: (
      input: TerminalResizeInput,
      viewerId?: string,
    ) => Effect.Effect<void, TerminalError>;

    readonly clear: (input: TerminalClearInput) => Effect.Effect<void, TerminalError>;

    /** Omit terminalId to close all sessions for the thread. */
    readonly close: (input: TerminalCloseInput) => Effect.Effect<void, TerminalError>;

    readonly closeOnSettle: (input: { readonly threadId: string }) => Effect.Effect<void>;

    readonly closeIdle: (input: {
      readonly threadId: string;
      readonly terminalId?: string;
    }) => Effect.Effect<void>;

    readonly hasActiveSubprocess: (input: { readonly threadId: string }) => Effect.Effect<boolean>;

    readonly subscribe: (
      listener: (event: TerminalEvent) => Effect.Effect<void>,
      registerCleanup?: (stop: () => void) => void,
    ) => Effect.Effect<() => void>;

    readonly subscribeMetadata: (
      listener: (event: TerminalMetadataStreamEvent) => Effect.Effect<void>,
    ) => Effect.Effect<() => void>;
  }
>()("@exodus/server/workspace/terminal/Manager/TerminalManager") {}

interface TerminalManagerOptions {
  logsDir: string;
  historyLineLimit?: number;
  historyByteLimit?: number;
  ptyAdapter: PtyAdapter.PtyAdapter["Service"];
  shellResolver?: () => string;
  env?: NodeJS.ProcessEnv;
  managedBinaryCacheDir?: string;
  managedBinaryToolsDir?: string;
  subprocessInspector?: TerminalSubprocessInspector;
  processTable?: Effect.Effect<
    ReadonlyArray<ResourceMonitorProcessTableEntry>,
    TerminalSubprocessCheckError
  >;
  foregroundProcessGroup?: (terminalPid: number) => Effect.Effect<number | null>;
  subprocessPollIntervalMs?: number;
  processKillGraceMs?: number;
  maxRetainedInactiveSessions?: number;
  inactiveHistoryPoolBytes?: number;
  registerTerminalProcesses?: (input: {
    readonly threadId: string;
    readonly terminalId: string;
    readonly processIds: ReadonlyArray<number>;
  }) => Effect.Effect<void>;
  unregisterTerminal?: (input: {
    readonly threadId: string;
    readonly terminalId: string;
  }) => Effect.Effect<void>;
  resolveProviderInstanceEnvironment?: (
    providerInstanceId: string,
    env: Record<string, string> | undefined,
  ) => Effect.Effect<
    Record<string, string>,
    TerminalProviderInstanceNotFoundError | TerminalProviderEnvironmentError
  >;
}

/** @public */
export const make = Effect.fn("TerminalManager.make")(function* (
  providerEnvironment: TerminalProviderEnvironmentConfig,
) {
  const { terminalLogsDir, providerStatusCacheDir, baseDir } = yield* ServerConfig.ServerConfig;
  const ptyAdapter = yield* PtyAdapter.PtyAdapter;
  const portDiscovery = yield* PortScanner.PortDiscovery;
  const nativeTelemetry = yield* NativeTelemetryClient.NativeTelemetryClient;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const path = yield* Path.Path;
  const resolveProviderInstanceEnvironment = Effect.fn(
    "terminal.resolveProviderInstanceEnvironment",
  )((rawProviderInstanceId: string, env: Record<string, string> | undefined) =>
    resolveProviderInstanceTerminalEnvironment({
      providerEnvironment,
      serverSettings,
      path,
      rawProviderInstanceId,
      env,
      baseDir,
    }),
  );
  return yield* makeWithOptions({
    logsDir: terminalLogsDir,
    ptyAdapter,
    processTable: nativeTelemetry.processTable.pipe(
      Effect.mapError(
        (cause) => new TerminalSubprocessCheckError({ cause, command: "resource-monitor" }),
      ),
    ),
    managedBinaryCacheDir: providerStatusCacheDir,
    managedBinaryToolsDir: path.join(baseDir, "tools"),
    registerTerminalProcesses: portDiscovery.registerTerminalProcesses,
    unregisterTerminal: portDiscovery.unregisterTerminal,
    resolveProviderInstanceEnvironment,
  });
});

export const makeWithOptions = Effect.fn("TerminalManager.makeWithOptions")(function* (
  options: TerminalManagerOptions,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);

  const logsDir = options.logsDir;
  const historyLineLimit = options.historyLineLimit ?? DEFAULT_HISTORY_LINE_LIMIT;
  const historyByteLimit = options.historyByteLimit ?? DEFAULT_HISTORY_BYTE_LIMIT;
  const platform = yield* HostProcess.Platform;
  const agentScope = yield* AgentScope;
  const resolveExecutable = yield* SpawnExecutableResolution;
  // Inherit the full environment minus createTerminalSpawnEnv's blocklist; allowlists silently drop user tooling variables.
  const baseEnv = options.env ?? process.env;
  const shellResolver = options.shellResolver ?? (() => defaultShellResolver(platform, baseEnv));
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const posixPsCommand = platform === "win32" ? undefined : yield* resolvePosixPsCommand();
  const subprocessPollIntervalMs =
    options.subprocessPollIntervalMs ?? DEFAULT_SUBPROCESS_POLL_INTERVAL_MS;
  const processKillGraceMs = options.processKillGraceMs ?? DEFAULT_PROCESS_KILL_GRACE_MS;
  const maxRetainedInactiveSessions =
    options.maxRetainedInactiveSessions ?? DEFAULT_MAX_RETAINED_INACTIVE_SESSIONS;
  const inactiveHistoryPoolBytes =
    options.inactiveHistoryPoolBytes ?? DEFAULT_INACTIVE_HISTORY_POOL_BYTES;
  const rawRegisterTerminalProcesses = options.registerTerminalProcesses ?? (() => Effect.void);
  const registerTerminalProcesses: NonNullable<
    TerminalManagerOptions["registerTerminalProcesses"]
  > = (registration) =>
    rawRegisterTerminalProcesses(registration).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to register terminal processes with port discovery", {
          threadId: registration.threadId,
          terminalId: registration.terminalId,
          cause,
        }),
      ),
    );
  const rawUnregisterTerminal = options.unregisterTerminal ?? (() => Effect.void);
  const unregisterTerminal: NonNullable<TerminalManagerOptions["unregisterTerminal"]> = (
    registration,
  ) =>
    rawUnregisterTerminal(registration).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to unregister terminal from port discovery", {
          threadId: registration.threadId,
          terminalId: registration.terminalId,
          cause,
        }),
      ),
    );

  yield* fileSystem.makeDirectory(logsDir, { recursive: true }).pipe(Effect.orDie);

  const managerId = NodeCrypto.randomUUID();
  const managerStateRef = yield* SynchronizedRef.make<TerminalManagerState>({
    sessions: new Map(),
    killFibers: new Map(),
  });
  // Keep close markers in memory so unknown IDs recover after a server restart.
  const closedSessionKeys = new Set<string>();
  const threadLocks = yield* KeyedLock.make<string>();
  const terminalEventListeners = new Set<(event: TerminalEvent) => Effect.Effect<void>>();
  const workerScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(workerScope, Exit.void));

  const publishEvent =
    /* Provider events include streaming deltas; avoid a span for each update. */
    Effect.fnUntraced(function* (event: TerminalEvent) {
      for (const listener of terminalEventListeners) {
        yield* listener(event).pipe(Effect.ignoreCause({ log: true }));
      }
    });

  const access = createTerminalSessionAccess(
    managerStateRef,
    threadLocks,
    maxRetainedInactiveSessions,
    inactiveHistoryPoolBytes,
    closedSessionKeys,
  );
  const viewers = createTerminalViewers(access, publishEvent);
  const historyStore = yield* makeTerminalHistoryStore({
    logsDir,
    historyLineLimit,
    historyByteLimit,
    fileSystem,
    path,
  });
  const inspectorSource = makeSubprocessInspectorSource({
    platform,
    processRunner,
    posixPsCommand,
    fileSystem,
    ...(options.processTable === undefined ? {} : { processTable: options.processTable }),
    ...(options.subprocessInspector === undefined
      ? {}
      : { subprocessInspector: options.subprocessInspector }),
    ...(options.foregroundProcessGroup === undefined
      ? {}
      : { foregroundProcessGroup: options.foregroundProcessGroup }),
  });
  const forkBackground = <A, E>(effect: Effect.Effect<A, E>) => {
    runFork(effect);
  };
  const processControl = makeTerminalProcessControl({
    platform,
    processKillGraceMs,
    subprocessPollIntervalMs,
    workerScope,
    access,
    historyStore,
    inspectorSource,
    publishEvent,
    registerTerminalProcesses,
    unregisterTerminal,
  });
  const spawn = makeTerminalSessionSpawn({
    platform,
    path,
    fileSystem,
    baseEnv,
    shellResolver,
    ptyAdapter: options.ptyAdapter,
    agentScope,
    resolveExecutable,
    access,
    processControl,
    publishEvent,
    runFork: forkBackground,
    unregisterTerminal,
  });
  const lifecycle = makeTerminalSessionLifecycle({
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
    withSharedGrid: viewers.withSharedGrid,
    resizeSession: viewers.resizeSession,
    ...(options.resolveProviderInstanceEnvironment === undefined
      ? {}
      : { resolveProviderInstanceEnvironment: options.resolveProviderInstanceEnvironment }),
    unregisterTerminal,
  });
  const streams = makeTerminalSessionStreams({
    managerId,
    access,
    viewers,
    lifecycle,
    historyStore,
    publishEvent,
    runFork: forkBackground,
    terminalEventListeners,
  });

  yield* processControl.startSubprocessPolling;
  yield* Effect.addFinalizer(() => processControl.cleanupOnShutdown);

  return TerminalManager.of({
    open: lifecycle.open,
    getShell: lifecycle.getShell,
    attachStream: streams.attachStream,
    attachOutputStream: streams.attachOutputStream,
    observeStream: streams.observeStream,
    resyncStream: streams.resyncStream,
    write: streams.write,
    resize: streams.resize,
    clear: streams.clear,
    close: lifecycle.close,
    closeIdle: lifecycle.closeIdle,
    closeOnSettle: lifecycle.closeOnSettle,
    hasActiveSubprocess: lifecycle.hasActiveSubprocess,
    subscribe: streams.subscribe,
    subscribeMetadata: streams.subscribeMetadata,
  });
});

export const layer = (providerEnvironment: TerminalProviderEnvironmentConfig) =>
  Layer.effect(TerminalManager, make(providerEnvironment)).pipe(Layer.provide(ProcessRunner.layer));
