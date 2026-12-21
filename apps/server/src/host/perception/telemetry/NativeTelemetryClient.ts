import {
  RESOURCE_MONITOR_PROTOCOL_VERSION,
  type ResourceMonitorHelloEvent,
  type ResourceMonitorProcessTableEntry,
  type ResourceMonitorSnapshotEvent,
} from "@exodus/contracts/host";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { subscribeBeforeSnapshotWithoutMutex } from "./subscribeBeforeSnapshot.ts";
import {
  NativeTelemetryHandshakeTimedOut,
  NativeTelemetryCommandFailed,
  NativeTelemetryExited,
  NativeTelemetryUnavailable,
  NativeTelemetryRequestTimedOut,
  NativeTelemetryStreamClosed,
  type NativeTelemetryClientError,
} from "./NativeTelemetryErrors.ts";
import {
  makeMonitorState,
  makeMonitorCommands,
  makeMonitorEvents,
  makeMonitorConnection,
  HANDSHAKE_TIMEOUT,
  synchronizeCollectionControlOnStart,
  retainRecentNativeTelemetryFailures,
  MAX_FAILURES_PER_WINDOW,
  errorMessage,
  restartDelay,
  canCommandNativeTelemetrySidecar,
  type CollectionControl,
  commitCollectionControlUpdate,
  NativeTelemetryClient,
  resolveNativeSampleIntervalMs,
  HISTORY_REQUEST_TIMEOUT,
  type NativeTelemetrySnapshot,
  SAMPLE_REQUEST_TIMEOUT,
  PROCESS_TABLE_REQUEST_TIMEOUT,
  canRequestNativeTelemetryRetry,
  IDLE_SAMPLE_INTERVAL_MS,
} from "./sidecar/NativeTelemetryProtocol.ts";
export {
  type NativeTelemetryClientHealth,
  type NativeTelemetrySnapshot,
  NativeTelemetryClient,
  type CollectionControl,
  commitCollectionControlUpdate,
  synchronizeCollectionControlOnStart,
  eventVersion,
} from "./sidecar/NativeTelemetryProtocol.ts";

export {
  NativeTelemetrySpawnFailed,
  NativeTelemetryHandshakeTimedOut,
  NativeTelemetryProtocolMismatch,
  NativeTelemetryDecodeFailed,
  NativeTelemetryCommandFailed,
  NativeTelemetryExited,
  NativeTelemetryUnavailable,
  type NativeTelemetryClientError,
} from "./NativeTelemetryErrors.ts";

const makeMonitorAttempt = (
  {
    state,
    publishHealth,
    controlMutex,
    collectionControl,
    appliedCollectionControl,
    externalProcesses,
  }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { writeCommand }: ReturnType<typeof makeMonitorCommands>,
  connect: ReturnType<typeof makeMonitorConnection>,
) => {
  const runAttempt: Effect.Effect<void, NativeTelemetryClientError> = Effect.scoped(
    Effect.gen(function* () {
      const { handle, eventFiber, helloDeferred } = yield* connect();

      const hello = yield* Deferred.await(helloDeferred).pipe(
        Effect.timeoutOption(HANDSHAKE_TIMEOUT),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new NativeTelemetryHandshakeTimedOut({
                  timeoutMs: Duration.toMillis(HANDSHAKE_TIMEOUT),
                }),
              ),
            onSome: Effect.succeed,
          }),
        ),
      );
      yield* synchronizeCollectionControlOnStart(
        controlMutex,
        collectionControl,
        appliedCollectionControl,
        (control) =>
          Effect.gen(function* () {
            yield* writeCommand(handle, {
              version: RESOURCE_MONITOR_PROTOCOL_VERSION,
              type: "configure",
              rootPid: process.pid,
              sampleIntervalMs: control.sampleIntervalMs,
              externalProcesses: [...(yield* Ref.get(externalProcesses))],
            });
            if (control.liveSubscriberCount > 0) {
              yield* writeCommand(handle, {
                version: RESOURCE_MONITOR_PROTOCOL_VERSION,
                type: "setStreaming",
                enabled: true,
              });
            }
          }),
        Ref.update(state, (current) => ({
          ...current,
          status: "healthy" as const,
          hello: Option.some(hello),
        })).pipe(Effect.andThen(publishHealth)),
      );

      yield* writeCommand(handle, {
        version: RESOURCE_MONITOR_PROTOCOL_VERSION,
        type: "setExternalProcesses",
        processes: [...(yield* Ref.get(externalProcesses))],
      });

      const exitEffect = handle.exitCode.pipe(
        Effect.mapError(
          (cause) =>
            new NativeTelemetryCommandFailed({
              operation: "waitForExit",
              cause,
            }),
        ),
        Effect.flatMap((exitCode) =>
          Effect.fail(new NativeTelemetryExited({ exitCode: Number(exitCode) })),
        ),
      );
      const decoderEffect = Fiber.join(eventFiber).pipe(
        Effect.andThen(Effect.fail(new NativeTelemetryStreamClosed())),
      );
      return yield* Effect.raceFirst(exitEffect, decoderEffect);
    }),
  ).pipe(
    Effect.ensuring(
      Ref.update(state, (current) => ({
        ...current,
        handle: Option.none(),
      })),
    ),
  );
  return { runAttempt };
};

// Untraced setup runs once during service construction.
const makeMonitorSupervisor = Effect.fnUntraced(function* (
  { state, publishHealth, retryQueue }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { failPending }: ReturnType<typeof makeMonitorCommands>,
  { runAttempt }: ReturnType<typeof makeMonitorAttempt>,
) {
  const layerScope = yield* Effect.scope;
  const supervisorStarted = yield* Ref.make(false);
  const runSupervisor = Effect.gen(function* () {
    let failures: ReadonlyArray<number> = [];
    let restartAttempt = 0;

    while (true) {
      const result = yield* Effect.result(runAttempt);
      if (Result.isSuccess(result)) {
        return;
      }

      const error = result.failure;
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const recentFailures = retainRecentNativeTelemetryFailures(failures, now);
      if (recentFailures.length === 0) {
        restartAttempt = 0;
      }
      failures = [...recentFailures, now];
      const exhausted = failures.length >= MAX_FAILURES_PER_WINDOW;
      yield* Ref.update(state, (current) => ({
        ...current,
        status: exhausted ? ("unavailable" as const) : ("degraded" as const),
        hello: Option.none(),
        lastError: Option.some(errorMessage(error)),
        restartCount: current.restartCount + 1,
      }));
      yield* publishHealth;
      yield* failPending(error);

      if (exhausted) {
        yield* Queue.take(retryQueue);
        failures = [];
        restartAttempt = 0;
        yield* Ref.update(state, (current) => ({
          ...current,
          status: "starting" as const,
          hello: Option.none(),
          lastError: Option.none(),
        }));
        yield* publishHealth;
        continue;
      }

      const manuallyRetried = yield* Effect.raceFirst(
        Effect.sleep(restartDelay(restartAttempt)).pipe(Effect.as(false)),
        Queue.take(retryQueue).pipe(Effect.as(true)),
      );
      restartAttempt = manuallyRetried ? 0 : restartAttempt + 1;
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Ref.update(state, (current) => ({
            ...current,
            status: "unavailable" as const,
            hello: Option.none(),
            lastError: Option.some("Resource monitor supervisor stopped unexpectedly."),
          })).pipe(
            Effect.andThen(publishHealth),
            Effect.andThen(
              Effect.logWarning("Resource monitor supervisor failed", {
                cause: Cause.pretty(cause),
              }),
            ),
          ),
    ),
  );

  const ensureSupervisor = Effect.fn("NativeTelemetryClient.ensureSupervisor")(function* () {
    const claimed = yield* Ref.modify(supervisorStarted, (started) =>
      started ? [false, true] : [true, true],
    );
    if (!claimed) return;
    yield* Ref.update(state, (current) => ({
      ...current,
      status: "starting" as const,
    }));
    yield* publishHealth;
    yield* runSupervisor.pipe(Effect.interruptible, Effect.forkIn(layerScope));
  }, Effect.uninterruptible);
  return { ensureSupervisor, supervisorStarted };
});

const makeCollectionUpdates = (
  {
    healthChanges,
    currentHealth,
    state,
    controlMutex,
    collectionControl,
    appliedCollectionControl,
    publishHealth,
  }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { writeCommand }: ReturnType<typeof makeMonitorCommands>,
  { ensureSupervisor }: Effect.Success<ReturnType<typeof makeMonitorSupervisor>>,
) => {
  const waitUntilCommandable = Effect.fn("NativeTelemetryClient.waitUntilCommandable")(
    function* () {
      yield* ensureSupervisor();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { latest, changes } = yield* subscribeBeforeSnapshotWithoutMutex(
            healthChanges,
            currentHealth,
          );
          const current = yield* Ref.get(state);
          if (canCommandNativeTelemetrySidecar(current.status, Option.isSome(current.handle)))
            return;
          if (current.status === "unavailable" || latest.status === "unavailable") return;
          yield* changes.pipe(
            Stream.mapEffect(() => Ref.get(state)),
            Stream.takeUntil(
              (stateNow) =>
                canCommandNativeTelemetrySidecar(stateNow.status, Option.isSome(stateNow.handle)) ||
                stateNow.status === "unavailable",
            ),
            Stream.runDrain,
            Effect.timeoutOption(HANDSHAKE_TIMEOUT),
            Effect.asVoid,
          );
        }),
      );
    },
  );

  // Desktop power samples reach this even when the control state has not changed.
  const applyCollectionControl = Effect.fnUntraced(function* (
    previous: CollectionControl,
    next: CollectionControl,
  ) {
    const current = yield* Ref.get(state);
    if (canCommandNativeTelemetrySidecar(current.status, Option.isSome(current.handle))) {
      const handle = Option.getOrThrow(current.handle);
      if (previous.sampleIntervalMs !== next.sampleIntervalMs) {
        yield* writeCommand(handle, {
          version: RESOURCE_MONITOR_PROTOCOL_VERSION,
          type: "setSampleInterval",
          sampleIntervalMs: next.sampleIntervalMs,
        });
      }
      const wasStreaming = previous.liveSubscriberCount > 0;
      const isStreaming = next.liveSubscriberCount > 0;
      if (wasStreaming !== isStreaming) {
        yield* writeCommand(handle, {
          version: RESOURCE_MONITOR_PROTOCOL_VERSION,
          type: "setStreaming",
          enabled: isStreaming,
        });
      }
    }
  });

  const updateCollectionControl = (update: (current: CollectionControl) => CollectionControl) =>
    controlMutex.withPermits(1)(
      commitCollectionControlUpdate(
        collectionControl,
        appliedCollectionControl,
        update,
        applyCollectionControl,
      ).pipe(Effect.ensuring(publishHealth), Effect.asVoid),
    );

  const setHostPowerState: NativeTelemetryClient["Service"]["setHostPowerState"] = (hostPower) =>
    updateCollectionControl((current) => ({
      ...current,
      hostPower,
      sampleIntervalMs: resolveNativeSampleIntervalMs(hostPower, current.liveSubscriberCount),
    }));
  return { updateCollectionControl, waitUntilCommandable, setHostPowerState };
};

const makeLiveCollection = (
  { snapshots, externalProcesses, state }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { writeCommand }: ReturnType<typeof makeMonitorCommands>,
  { ensureSupervisor }: Effect.Success<ReturnType<typeof makeMonitorSupervisor>>,
  { updateCollectionControl }: ReturnType<typeof makeCollectionUpdates>,
) => {
  const changeLiveSubscriberCount = Effect.fn(
    "resourceTelemetry.nativeTelemetryClient.changeLiveSubscriberCount",
  )(function* (delta: 1 | -1) {
    yield* updateCollectionControl((current) => {
      const liveSubscriberCount = Math.max(0, current.liveSubscriberCount + delta);
      return {
        ...current,
        liveSubscriberCount,
        sampleIntervalMs: resolveNativeSampleIntervalMs(current.hostPower, liveSubscriberCount),
      };
    });
    if (delta > 0) yield* ensureSupervisor();
  });

  const liveSnapshots = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(snapshots);
      yield* Effect.acquireRelease(changeLiveSubscriberCount(1), () =>
        changeLiveSubscriberCount(-1).pipe(Effect.ignore),
      );
      return Stream.fromSubscription(subscription);
    }),
  );

  // Desktop telemetry refreshes this process set on every sample.
  const setExternalProcesses: NativeTelemetryClient["Service"]["setExternalProcesses"] =
    Effect.fnUntraced(function* (processes) {
      yield* Ref.set(externalProcesses, [...processes]);
      const current = yield* Ref.get(state);
      if (!canCommandNativeTelemetrySidecar(current.status, Option.isSome(current.handle))) return;
      yield* writeCommand(Option.getOrThrow(current.handle), {
        version: RESOURCE_MONITOR_PROTOCOL_VERSION,
        type: "setExternalProcesses",
        processes: [...processes],
      });
    });
  return { liveSnapshots, setExternalProcesses };
};

const makeHistoryRequests = (
  { state, random, pendingHistories }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { writeCommand }: ReturnType<typeof makeMonitorCommands>,
  { waitUntilCommandable }: ReturnType<typeof makeCollectionUpdates>,
) => {
  const readHistory: NativeTelemetryClient["Service"]["readHistory"] = Effect.fn(
    "NativeTelemetryClient.readHistory",
  )(function* (windowMs) {
    yield* waitUntilCommandable();
    const current = yield* Ref.get(state);
    if (!canCommandNativeTelemetrySidecar(current.status, Option.isSome(current.handle))) {
      return yield* new NativeTelemetryUnavailable({
        reason: Option.getOrElse(current.lastError, () => "sidecar is not running"),
      });
    }
    const requestId = yield* random.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new NativeTelemetryCommandFailed({
            operation: "createHistoryRequestId",
            cause,
          }),
      ),
    );
    const deferred = yield* Deferred.make<
      ReadonlyArray<ResourceMonitorSnapshotEvent>,
      NativeTelemetryClientError
    >();
    yield* Ref.update(pendingHistories, (pending) => {
      const next = new Map(pending);
      next.set(requestId, { deferred, snapshots: [] });
      return next;
    });
    return yield* writeCommand(Option.getOrThrow(current.handle), {
      version: RESOURCE_MONITOR_PROTOCOL_VERSION,
      type: "readHistory",
      requestId,
      windowMs: Math.max(0, Math.round(windowMs)),
    }).pipe(
      Effect.andThen(
        Deferred.await(deferred).pipe(
          Effect.timeoutOption(HISTORY_REQUEST_TIMEOUT),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new NativeTelemetryRequestTimedOut({
                    operation: "readHistory",
                    timeoutMs: Duration.toMillis(HISTORY_REQUEST_TIMEOUT),
                  }),
                ),
              onSome: Effect.succeed,
            }),
          ),
        ),
      ),
      Effect.ensuring(
        Ref.update(pendingHistories, (pending) => {
          const next = new Map(pending);
          next.delete(requestId);
          return next;
        }),
      ),
    );
  });
  return { readHistory };
};

const makeSampleRequests = (
  { state, random, pendingSamples }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { writeCommand }: ReturnType<typeof makeMonitorCommands>,
  { waitUntilCommandable }: ReturnType<typeof makeCollectionUpdates>,
) => {
  const sampleNow: NativeTelemetryClient["Service"]["sampleNow"] = Effect.gen(function* () {
    yield* waitUntilCommandable();
    const current = yield* Ref.get(state);
    if (!canCommandNativeTelemetrySidecar(current.status, Option.isSome(current.handle))) {
      return yield* new NativeTelemetryUnavailable({
        reason: Option.getOrElse(current.lastError, () => "sidecar is not running"),
      });
    }

    const requestId = yield* random.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new NativeTelemetryCommandFailed({
            operation: "createRequestId",
            cause,
          }),
      ),
    );
    const deferred = yield* Deferred.make<NativeTelemetrySnapshot, NativeTelemetryClientError>();
    yield* Ref.update(pendingSamples, (pending) => {
      const next = new Map(pending);
      next.set(requestId, deferred);
      return next;
    });
    return yield* writeCommand(Option.getOrThrow(current.handle), {
      version: RESOURCE_MONITOR_PROTOCOL_VERSION,
      type: "sampleNow",
      requestId,
    }).pipe(
      Effect.andThen(
        Deferred.await(deferred).pipe(
          Effect.timeoutOption(SAMPLE_REQUEST_TIMEOUT),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new NativeTelemetryRequestTimedOut({
                    operation: "sampleNow",
                    timeoutMs: Duration.toMillis(SAMPLE_REQUEST_TIMEOUT),
                  }),
                ),
              onSome: Effect.succeed,
            }),
          ),
        ),
      ),
      Effect.ensuring(
        Ref.update(pendingSamples, (pending) => {
          const next = new Map(pending);
          next.delete(requestId);
          return next;
        }),
      ),
    );
  });
  return { sampleNow };
};

const makeProcessRequests = (
  {
    state,
    random,
    pendingProcessTables,
    currentHealth,
  }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { writeCommand, takePendingProcessTable }: ReturnType<typeof makeMonitorCommands>,
  { waitUntilCommandable }: ReturnType<typeof makeCollectionUpdates>,
) => {
  const processTable: NativeTelemetryClient["Service"]["processTable"] = Effect.gen(function* () {
    yield* waitUntilCommandable();
    const current = yield* Ref.get(state);
    if (!canCommandNativeTelemetrySidecar(current.status, Option.isSome(current.handle))) {
      return yield* new NativeTelemetryUnavailable({
        reason: Option.getOrElse(current.lastError, () => "sidecar is not running"),
      });
    }

    const requestId = yield* random
      .uuidV4()
      .pipe(
        Effect.mapError(
          (cause) => new NativeTelemetryCommandFailed({ operation: "createRequestId", cause }),
        ),
      );
    const deferred = yield* Deferred.make<
      ReadonlyArray<ResourceMonitorProcessTableEntry>,
      NativeTelemetryClientError
    >();
    yield* Ref.update(pendingProcessTables, (pending) => {
      const next = new Map(pending);
      next.set(requestId, deferred);
      return next;
    });
    return yield* writeCommand(Option.getOrThrow(current.handle), {
      version: RESOURCE_MONITOR_PROTOCOL_VERSION,
      type: "processTable",
      requestId,
    }).pipe(
      Effect.andThen(
        Deferred.await(deferred).pipe(
          Effect.timeoutOrElse({
            duration: PROCESS_TABLE_REQUEST_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new NativeTelemetryRequestTimedOut({
                  operation: "processTable",
                  timeoutMs: Duration.toMillis(PROCESS_TABLE_REQUEST_TIMEOUT),
                }),
              ),
          }),
        ),
      ),
      Effect.ensuring(Effect.asVoid(takePendingProcessTable(requestId))),
    );
  });

  const health = currentHealth;
  return { processTable, health };
};

/** @public */
export const make = Effect.fn("resourceTelemetry.nativeTelemetryClient.make")(function* () {
  const monitorState = yield* makeMonitorState();
  const monitorCommands = makeMonitorCommands(monitorState);
  const monitorEvents = makeMonitorEvents(monitorState, monitorCommands);
  const monitorAttempt = makeMonitorAttempt(
    monitorState,
    monitorCommands,
    makeMonitorConnection(monitorState, monitorEvents),
  );
  const monitorSupervisor = yield* makeMonitorSupervisor(
    monitorState,
    monitorCommands,
    monitorAttempt,
  );
  const collectionUpdates = makeCollectionUpdates(monitorState, monitorCommands, monitorSupervisor);
  const liveCollection = makeLiveCollection(
    monitorState,
    monitorCommands,
    monitorSupervisor,
    collectionUpdates,
  );
  const historyRequests = makeHistoryRequests(monitorState, monitorCommands, collectionUpdates);
  const sampleRequests = makeSampleRequests(monitorState, monitorCommands, collectionUpdates);
  const processRequests = makeProcessRequests(monitorState, monitorCommands, collectionUpdates);
  const { state, retryQueue, healthChanges } = monitorState;
  const { supervisorStarted } = monitorSupervisor;
  const { setHostPowerState } = collectionUpdates;
  const { liveSnapshots, setExternalProcesses } = liveCollection;
  const { readHistory } = historyRequests;
  const { sampleNow } = sampleRequests;
  const { processTable, health } = processRequests;

  return NativeTelemetryClient.of({
    capabilities: Ref.get(state).pipe(
      Effect.flatMap((current) =>
        Option.match(current.hello, {
          onNone: () =>
            Effect.fail(
              new NativeTelemetryUnavailable({
                reason: Option.getOrElse(current.lastError, () => "handshake is incomplete"),
              }),
            ),
          onSome: (hello) => Effect.succeed(hello.capabilities),
        }),
      ),
    ),
    snapshots: liveSnapshots,
    readHistory,
    setExternalProcesses,
    setHostPowerState,
    sampleNow,
    processTable,
    retry: Effect.gen(function* () {
      if (!(yield* Ref.get(supervisorStarted))) return false;
      const current = yield* Ref.get(state);
      if (!canRequestNativeTelemetryRetry(current.status, Option.isSome(current.handle))) {
        return false;
      }
      return yield* Queue.offer(retryQueue, undefined).pipe(Effect.as(true));
    }),
    health,
    subscribeHealth: subscribeBeforeSnapshotWithoutMutex(healthChanges, health),
  });
});

export const layer = Layer.effect(NativeTelemetryClient, make());

export const layerTest = (
  overrides: Partial<NativeTelemetryClient["Service"]> = {},
): Layer.Layer<NativeTelemetryClient> => {
  const health =
    overrides.health ??
    Effect.succeed({
      status: "unavailable" as const,
      hello: Option.none<ResourceMonitorHelloEvent>(),
      lastSampleAt: Option.none<DateTime.Utc>(),
      lastError: Option.some("Resource monitor test implementation is unavailable."),
      restartCount: 0,
      sampleIntervalMs: IDLE_SAMPLE_INTERVAL_MS,
    });
  return Layer.succeed(
    NativeTelemetryClient,
    NativeTelemetryClient.of({
      capabilities: Effect.succeed({
        cumulativeCpuTime: true,
        currentCpuPercent: true,
        residentMemory: true,
        virtualMemory: true,
        ioBytes: true,
        processStartTime: true,
        processTree: true,
      }),
      snapshots: Stream.empty,
      readHistory: Effect.fn("NativeTelemetryClient.readHistory")(function () {
        return Effect.fail(
          new NativeTelemetryUnavailable({
            reason: "No resource monitor history was configured for this test.",
          }),
        );
      }),
      setExternalProcesses: Effect.fn("NativeTelemetryClient.setExternalProcesses")(function () {
        return Effect.void;
      }),
      setHostPowerState: Effect.fn("NativeTelemetryClient.setHostPowerState")(function () {
        return Effect.void;
      }),
      sampleNow: Effect.fail(
        new NativeTelemetryUnavailable({
          reason: "No resource monitor sample was configured for this test.",
        }),
      ),
      processTable: Effect.fail(
        new NativeTelemetryUnavailable({
          reason: "No resource monitor process table was configured for this test.",
        }),
      ),
      retry: Effect.succeed(false),
      health,
      subscribeHealth:
        overrides.subscribeHealth ??
        health.pipe(
          Effect.map((initial) => ({
            latest: initial,
            changes: Stream.empty,
          })),
        ),
      ...overrides,
    }),
  );
};
