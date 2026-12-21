import {
  type DiscoveredLocalServer,
  type PreviewStopLocalServerError,
  type PreviewStopLocalServerInput,
} from "@exodus/contracts/workspace";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { HttpClient } from "effect/http";

import * as BackgroundPolicy from "../../../host/perception/BackgroundPolicy.ts";
import * as ProcessRunner from "../../../platform/process/processRunner.ts";
import * as WindowsTcpListeners from "../../../platform/process/windowsTcpListeners.ts";
import { UNOWNED } from "./portScannerListenerProjection.ts";
import { makePortProcessControl } from "./portScannerProcessControl.ts";
import {
  agentCommandsInGroup,
  normalizeConfiguredUrls,
  projectWebProbeSnapshot,
  serversEqual,
  stoppableProcessGroup,
  terminalOwnerKey,
  terminalOwnersOf,
  type AgentCommandStopWatcher,
  type AgentListener,
  type Listener,
  type ScannerState,
  type WebProbeCacheEntry,
  type WebProbeSnapshot,
} from "./portScannerProcessModel.ts";
import { makePortProbes } from "./portScannerProbes.ts";
import { discoveredWindowsListeners } from "./portScannerWindowsProjection.ts";

export { agentCommandsInGroup, stoppableProcessGroup, type AgentCommandStopWatcher };

export class PortDiscovery extends Context.Service<
  PortDiscovery,
  {
    readonly scan: (
      configuredUrls?: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<DiscoveredLocalServer>>;
    readonly subscribe: (
      input: {
        readonly configuredUrls: ReadonlyArray<string>;
        readonly initialSnapshot: ReadonlyArray<DiscoveredLocalServer>;
      },
      listener: (servers: ReadonlyArray<DiscoveredLocalServer>) => Effect.Effect<void>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Probe listener ownership, not HTTP responsiveness. Terminal jobs do not pin an agent. */
    readonly hasAgentServerForThreads: (threadIds: ReadonlySet<ThreadId>) => Effect.Effect<boolean>;
    readonly retain: Effect.Effect<void, never, Scope.Scope>;
    readonly registerTerminalProcesses: (input: {
      readonly threadId: string;
      readonly terminalId: string;
      readonly processIds: ReadonlyArray<number>;
    }) => Effect.Effect<void>;
    readonly unregisterTerminal: (input: {
      readonly threadId: string;
      readonly terminalId: string;
    }) => Effect.Effect<void>;
    /**
     * Counts a running agent until the returned function is called. While one runs, any
     * listener may be a server it started. Synchronous because provider spawn callbacks run
     * outside Effect.
     */
    readonly trackAgent: () => () => void;
    /**
     * Tells an agent CLI's adapter which of its commands a user stop is about to signal, so the
     * exit is not reported to the agent as the command finishing by itself.
     */
    readonly watchAgentCommandStops: (
      watcher: AgentCommandStopWatcher,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Stops a listed server's process group, never this server, an agent CLI, or a shell. */
    readonly stopServer: (
      input: PreviewStopLocalServerInput,
    ) => Effect.Effect<void, PreviewStopLocalServerError>;
  }
>()("@exodus/server/workspace/preview/session/PortScanner/PortDiscovery") {}

/** `0` turns off listener discovery; configured preview URLs are still probed. */
const PORT_DISCOVERY_ENV = "EXODUS_PORT_DISCOVERY";
const POLL_INTERVAL = Duration.seconds(3);

const makePollController = (
  layerScope: Scope.Scope,
  stateRef: Ref.Ref<ScannerState>,
  backgroundPolicy: BackgroundPolicy.BackgroundPolicy["Service"],
  scanSnapshot: (configuredUrls: ReadonlyArray<string>) => Effect.Effect<WebProbeSnapshot>,
  clearOwnerCaches: Effect.Effect<void>,
  scanSemaphore: Semaphore.Semaphore,
) => {
  const pollTick = Effect.fnUntraced(
    function* () {
      const configuredUrls = [
        ...new Set(
          [...(yield* Ref.get(stateRef)).listeners.values()].flatMap(
            (subscription) => subscription.configuredUrls,
          ),
        ),
      ];
      const snapshot = yield* scanSnapshot(configuredUrls);
      const notifications = yield* Ref.modify(stateRef, (state) => {
        const listeners = new Map(state.listeners);
        const changed: Array<readonly [Listener, ReadonlyArray<DiscoveredLocalServer>]> = [];
        for (const [listener, subscription] of listeners) {
          const next = projectWebProbeSnapshot(snapshot, subscription.configuredUrls);
          if (serversEqual(subscription.lastSnapshot, next)) continue;
          listeners.set(listener, { ...subscription, lastSnapshot: next });
          changed.push([listener, next]);
        }
        return [changed, { ...state, listeners }];
      });
      yield* Effect.forEach(notifications, ([listener, servers]) => listener(servers), {
        discard: true,
      });
    },
    Effect.catchCause((cause: Cause.Cause<never>) =>
      Effect.logWarning("preview port scan failed", Cause.pretty(cause)),
    ),
  );
  const pollIfRetained = Ref.get(stateRef).pipe(
    Effect.flatMap((state) => (state.retainCount > 0 ? pollTick() : Effect.void)),
  );
  const scheduledPoll = backgroundPolicy.shouldRunOpportunisticWork.pipe(
    Effect.flatMap((foreground) => (foreground ? pollIfRetained : Effect.void)),
  );

  const makeRetention = Effect.fnUntraced(function* () {
    const pollFiberRef = yield* Ref.make<Fiber.Fiber<number, never> | undefined>(undefined);
    const retentionLock = yield* Semaphore.make(1);
    const startPoll = Effect.gen(function* () {
      if ((yield* Ref.get(pollFiberRef)) !== undefined) return;
      const fiber = yield* scheduledPoll.pipe(
        Effect.delay(POLL_INTERVAL),
        Effect.repeat(Schedule.forever),
        Effect.interruptible,
        Effect.forkIn(layerScope),
      );
      yield* Ref.set(pollFiberRef, fiber);
    });
    const stopPoll = Effect.gen(function* () {
      const fiber = yield* Ref.getAndSet(pollFiberRef, undefined);
      if (fiber !== undefined) yield* Fiber.interrupt(fiber);
    });
    const acquireRetention = Effect.fn("PortDiscovery.retain")(function* () {
      const wasIdle = yield* Ref.modify(stateRef, (state) => [
        state.retainCount === 0,
        { ...state, retainCount: state.retainCount + 1 },
      ]);
      if (wasIdle) {
        yield* startPoll;
        yield* pollTick();
      }
    });
    const releaseRetention = Effect.gen(function* () {
      const idle = yield* Ref.modify(stateRef, (state) => {
        const retainCount = Math.max(0, state.retainCount - 1);
        return [retainCount === 0, { ...state, retainCount }];
      });
      if (!idle) return;
      yield* stopPoll;
      yield* scanSemaphore.withPermits(1)(clearOwnerCaches);
    });
    return Effect.acquireRelease(retentionLock.withPermits(1)(acquireRetention()), () =>
      retentionLock.withPermits(1)(releaseRetention),
    );
  });

  return { pollIfRetained, makeRetention };
};

const makeRegistryHandlers = (
  stateRef: Ref.Ref<ScannerState>,
  agentCommandStopWatchers: Set<AgentCommandStopWatcher>,
  onAgentReleased: () => void,
) => {
  const subscribe: PortDiscovery["Service"]["subscribe"] = Effect.fn("PortDiscovery.subscribe")(
    (input, listener) =>
      Effect.acquireRelease(
        Ref.update(stateRef, (state) => {
          const listeners = new Map(state.listeners);
          listeners.set(listener, {
            configuredUrls: normalizeConfiguredUrls(input.configuredUrls),
            lastSnapshot: input.initialSnapshot,
          });
          return { ...state, listeners };
        }),
        () =>
          Ref.update(stateRef, (state) => {
            const listeners = new Map(state.listeners);
            listeners.delete(listener);
            return { ...state, listeners };
          }),
      ),
  );
  const registerTerminalProcesses: PortDiscovery["Service"]["registerTerminalProcesses"] =
    Effect.fn("PortDiscovery.registerTerminalProcesses")(function* (input) {
      const owner = { threadId: ThreadId.make(input.threadId), terminalId: input.terminalId };
      const processIds = new Set(
        input.processIds.filter((processId) => Number.isInteger(processId) && processId > 0),
      );
      yield* Ref.update(stateRef, (state) => {
        const terminalProcesses = new Map(state.terminalProcesses);
        const key = terminalOwnerKey(owner);
        if (processIds.size === 0) terminalProcesses.delete(key);
        else terminalProcesses.set(key, { owner, processIds });
        return { ...state, terminalProcesses };
      });
    });
  const unregisterTerminal: PortDiscovery["Service"]["unregisterTerminal"] = Effect.fn(
    "PortDiscovery.unregisterTerminal",
  )(function* (input) {
    yield* Ref.update(stateRef, (state) => {
      const terminalProcesses = new Map(state.terminalProcesses);
      terminalProcesses.delete(terminalOwnerKey(input));
      return { ...state, terminalProcesses };
    });
  });
  const watchAgentCommandStops: PortDiscovery["Service"]["watchAgentCommandStops"] = (watcher) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        agentCommandStopWatchers.add(watcher);
      }),
      () => Effect.sync(() => agentCommandStopWatchers.delete(watcher)),
    );
  const makeAgentTracker = (onAcquire: () => void) => () => {
    onAcquire();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      onAgentReleased();
    };
  };
  return {
    subscribe,
    registerTerminalProcesses,
    unregisterTerminal,
    watchAgentCommandStops,
    makeAgentTracker,
  };
};

interface ScanContext {
  readonly stateRef: Ref.Ref<ScannerState>;
  readonly agentThreadsRef: Ref.Ref<ReadonlyMap<number, AgentListener | null>>;
  readonly scanSemaphore: Semaphore.Semaphore;
  readonly processRunner: ProcessRunner.ProcessRunner["Service"];
  readonly hostPlatform: NodeJS.Platform;
  readonly listenerDiscovery: boolean;
  readonly probes: ReturnType<typeof makePortProbes>;
  readonly isAgentsPossible: () => Effect.Effect<boolean>;
}

// Routine polling helpers share operation/probe spans instead of tracing every tick.
const scanUnlockedFor = Effect.fnUntraced(function* (
  ctx: ScanContext,
  configuredUrls: ReadonlyArray<string>,
) {
  if (!ctx.listenerDiscovery) return yield* ctx.probes.probeWebServers([], configuredUrls);
  const state = yield* Ref.get(ctx.stateRef);
  const terminalOwners = terminalOwnersOf(state);
  const agentsPossible = yield* ctx.isAgentsPossible();
  if (terminalOwners.size === 0 && configuredUrls.length === 0 && !agentsPossible) {
    return { discovered: [], configured: new Map() } satisfies WebProbeSnapshot;
  }
  const resolveOwners = (pids: ReadonlyArray<number>) =>
    agentsPossible
      ? ctx.probes.withAgentOwners(terminalOwners, pids)
      : Effect.succeed(terminalOwners);
  if (ctx.hostPlatform === "win32") {
    const recoverWindowsProbeFailure = ctx.probes.recoverProcessProbeFailure("windows-listeners");
    const listeners = yield* WindowsTcpListeners.queryWindowsTcpListeners(
      ctx.processRunner,
      "netstat.exe",
    ).pipe(
      Effect.map((snapshot) =>
        snapshot === null ? null : discoveredWindowsListeners(snapshot, terminalOwners, UNOWNED),
      ),
      Effect.catchTags({
        ProcessSpawnError: recoverWindowsProbeFailure,
        ProcessStdinError: recoverWindowsProbeFailure,
        ProcessOutputLimitError: recoverWindowsProbeFailure,
        ProcessReadError: recoverWindowsProbeFailure,
        ProcessTimeoutError: recoverWindowsProbeFailure,
      }),
    );
    return yield* ctx.probes.withWindowsProcessNames(
      yield* ctx.probes.probeWebServers(listeners ?? [], configuredUrls),
    );
  }
  return yield* ctx.probes.probeWebServers(
    yield* ctx.probes.scanUnixListeners(resolveOwners),
    configuredUrls,
  );
});

const hasAgentServerForThreadsIn = (ctx: ScanContext) =>
  Effect.fn("PortDiscovery.hasAgentServerForThreads")(function* (threadIds: ReadonlySet<ThreadId>) {
    if (threadIds.size === 0 || !ctx.listenerDiscovery || ctx.hostPlatform === "win32")
      return false;
    return yield* ctx.scanSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* Ref.get(ctx.stateRef);
        const detached = state.retainCount === 0;
        // Without a retained poller, stale PID/inode attribution must not pin a replacement.
        if (detached) yield* ctx.probes.clearOwnerCaches;
        const terminals = terminalOwnersOf(state);
        return yield* ctx.probes
          .scanUnixListeners((pids) => ctx.probes.withAgentOwners(terminals, pids))
          .pipe(
            Effect.map((listeners) =>
              listeners.some(
                (listener) =>
                  listener.terminal === null &&
                  listener.agent != null &&
                  threadIds.has(listener.agent.threadId),
              ),
            ),
            Effect.ensuring(detached ? ctx.probes.clearOwnerCaches : Effect.void),
          );
      }),
    );
  });

/** @public */
export const make = Effect.gen(function* PortDiscoveryMake() {
  const layerScope = yield* Effect.scope;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const hostPlatform = yield* HostProcess.Platform;
  const listenerDiscovery = (yield* HostProcess.Environment)[PORT_DISCOVERY_ENV] !== "0";
  const httpClient = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const stateRef = yield* Ref.make<ScannerState>({
    listeners: new Map(),
    terminalProcesses: new Map(),
    retainCount: 0,
  });
  const scanSemaphore = yield* Semaphore.make(1);
  const socketOwnersRef = yield* Ref.make<
    ReadonlyMap<string, { readonly pid: number; readonly processName: string | null }>
  >(new Map());
  // Each current listener pid's agent thread, or null without one. Cleared while no client retains
  // the scanner, since unscanned pids can be reused.
  const agentThreadsRef = yield* Ref.make<ReadonlyMap<number, AgentListener | null>>(new Map());
  const agentCommandStopWatchers = new Set<AgentCommandStopWatcher>();
  let runningAgents = 0;
  // An agent that exited, or a cache cleared with a marked listener, owes one listener read.
  let agentScanPending = true;
  const markAgentScanPending = () => {
    agentScanPending = true;
  };
  const probes = makePortProbes({
    processRunner,
    fileSystem,
    hostPlatform,
    httpClient,
    webProbeCacheRef: yield* Ref.make<ReadonlyMap<string, WebProbeCacheEntry>>(new Map()),
    lsofMissingRef: yield* Ref.make(false),
    windowsProcessNamesRef: yield* Ref.make<
      ReadonlyMap<number, { readonly name: string | null; readonly expiresAtMillis: number }>
    >(new Map()),
    socketOwnersRef,
    socketOwnerMissesRef: yield* Ref.make<ReadonlyMap<string, number>>(new Map()),
    agentThreadsRef,
    markAgentScanPending,
    clearAgentScanPending: () => {
      agentScanPending = false;
    },
  });
  const scanCtx: ScanContext = {
    stateRef,
    agentThreadsRef,
    scanSemaphore,
    processRunner,
    hostPlatform,
    listenerDiscovery,
    probes,
    // A server an agent started can outlive the agent, so listeners are read while the last scan still found one.
    isAgentsPossible: Effect.fnUntraced(function* () {
      return (
        hostPlatform !== "win32" &&
        (runningAgents > 0 ||
          agentScanPending ||
          [...(yield* Ref.get(agentThreadsRef)).values()].some((threadId) => threadId !== null))
      );
    }),
  };
  const scanSnapshot = (configuredUrls: ReadonlyArray<string>) =>
    scanSemaphore.withPermits(1)(scanUnlockedFor(scanCtx, configuredUrls));
  const scanOnce: PortDiscovery["Service"]["scan"] = (configuredUrls = []) => {
    const normalized = normalizeConfiguredUrls(configuredUrls);
    return scanSnapshot(normalized).pipe(
      Effect.map((snapshot) => projectWebProbeSnapshot(snapshot, normalized)),
      Effect.withSpan("PortDiscovery.scan"),
    );
  };
  const { pollIfRetained, makeRetention } = makePollController(
    layerScope,
    stateRef,
    backgroundPolicy,
    scanSnapshot,
    probes.clearOwnerCaches,
    scanSemaphore,
  );
  const retain = yield* makeRetention();
  const registry = makeRegistryHandlers(stateRef, agentCommandStopWatchers, () => {
    runningAgents -= 1;
    markAgentScanPending();
  });
  const control = makePortProcessControl({
    processRunner,
    fileSystem,
    hostPlatform,
    scanSemaphore,
    socketOwnersRef,
    agentThreadsRef,
    agentCommandStopWatchers,
    markAgentScanPending,
    scanOnce,
  });
  return PortDiscovery.of({
    scan: scanOnce,
    hasAgentServerForThreads: hasAgentServerForThreadsIn(scanCtx),
    subscribe: registry.subscribe,
    retain,
    registerTerminalProcesses: registry.registerTerminalProcesses,
    unregisterTerminal: registry.unregisterTerminal,
    trackAgent: registry.makeAgentTracker(() => {
      runningAgents += 1;
    }),
    watchAgentCommandStops: registry.watchAgentCommandStops,
    stopServer: Effect.fn("PortDiscovery.stopServer")((input: PreviewStopLocalServerInput) =>
      control.signalUntilStopped(input).pipe(Effect.andThen(pollIfRetained)),
    ),
  });
}).pipe(Effect.withSpan("PortDiscovery.make"));

export const layer = Layer.effect(PortDiscovery, make);

/** A scanner that tracks nothing, for tests that build provider runners without a host. */
export const layerTest = Layer.mock(PortDiscovery)({
  trackAgent: () => () => undefined,
  hasAgentServerForThreads: () => Effect.succeed(false),
  watchAgentCommandStops: () => Effect.void,
});
