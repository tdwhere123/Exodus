import type { HostPowerSnapshot } from "@exodus/contracts/execution";
import {
  RESOURCE_MONITOR_PROTOCOL_VERSION,
  ResourceMonitorCommand as ResourceMonitorCommandSchema,
  ResourceMonitorEvent as ResourceMonitorEventSchema,
  type ResourceMonitorCapabilities,
  type ResourceMonitorCommand,
  type ResourceMonitorEvent,
  type ResourceMonitorExternalProcess,
  type ResourceMonitorHelloEvent,
  type ResourceMonitorProcessTableEntry,
  type ResourceMonitorSnapshotEvent,
  type ResourceTelemetrySourceStatus,
} from "@exodus/contracts/host";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Ndjson from "effect/encoding/Ndjson";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as ResourceMonitorBinary from "../ResourceMonitorBinary.ts";
import * as ServerConfig from "../../../../platform/config/ServerConfig.ts";
import {
  NativeTelemetrySpawnFailed,
  NativeTelemetryProtocolMismatch,
  NativeTelemetryDecodeFailed,
  NativeTelemetryCommandFailed,
  type NativeTelemetryClientError,
} from "../NativeTelemetryErrors.ts";

const SAMPLE_INTERVAL_MS = 1_000;

// The sidecar treats 0 as "sample only on request".
export const IDLE_SAMPLE_INTERVAL_MS = 0;

const BATTERY_SAMPLE_INTERVAL_MS = 5_000;

const CONSTRAINED_SAMPLE_INTERVAL_MS = 15_000;

export const HANDSHAKE_TIMEOUT = Duration.seconds(5);

export const SAMPLE_REQUEST_TIMEOUT = Duration.seconds(5);

export const PROCESS_TABLE_REQUEST_TIMEOUT = Duration.seconds(5);

export const HISTORY_REQUEST_TIMEOUT = Duration.seconds(15);

const INITIAL_RESTART_DELAY = Duration.millis(500);

const MAX_RESTART_DELAY = Duration.seconds(10);

const FAILURE_WINDOW_MS = 60_000;

export const MAX_FAILURES_PER_WINDOW = 5;

export interface NativeTelemetryClientHealth {
  readonly status: ResourceTelemetrySourceStatus;
  readonly hello: Option.Option<ResourceMonitorHelloEvent>;
  readonly lastSampleAt: Option.Option<DateTime.Utc>;
  readonly lastError: Option.Option<string>;
  readonly restartCount: number;
  readonly sampleIntervalMs: number;
}

export interface NativeTelemetrySnapshot {
  readonly generation: number;
  readonly snapshot: ResourceMonitorSnapshotEvent;
}

export class NativeTelemetryClient extends Context.Service<
  NativeTelemetryClient,
  {
    readonly capabilities: Effect.Effect<ResourceMonitorCapabilities, NativeTelemetryClientError>;
    readonly snapshots: Stream.Stream<NativeTelemetrySnapshot, NativeTelemetryClientError>;
    readonly readHistory: (
      windowMs: number,
    ) => Effect.Effect<ReadonlyArray<ResourceMonitorSnapshotEvent>, NativeTelemetryClientError>;
    readonly setExternalProcesses: (
      processes: ReadonlyArray<ResourceMonitorExternalProcess>,
    ) => Effect.Effect<void, NativeTelemetryClientError>;
    readonly setHostPowerState: (
      snapshot: HostPowerSnapshot,
    ) => Effect.Effect<void, NativeTelemetryClientError>;
    readonly sampleNow: Effect.Effect<NativeTelemetrySnapshot, NativeTelemetryClientError>;
    readonly processTable: Effect.Effect<
      ReadonlyArray<ResourceMonitorProcessTableEntry>,
      NativeTelemetryClientError
    >;
    readonly retry: Effect.Effect<boolean>;
    readonly health: Effect.Effect<NativeTelemetryClientHealth>;
    readonly subscribeHealth: Effect.Effect<
      {
        readonly latest: NativeTelemetryClientHealth;
        readonly changes: Stream.Stream<NativeTelemetryClientHealth>;
      },
      never,
      Scope.Scope
    >;
  }
>()(
  "@exodus/server/host/perception/telemetry/sidecar/NativeTelemetryProtocol/NativeTelemetryClient",
) {}

interface ClientState {
  readonly status: ResourceTelemetrySourceStatus;
  readonly handle: Option.Option<ChildProcessSpawner.ChildProcessHandle>;
  readonly hello: Option.Option<ResourceMonitorHelloEvent>;
  readonly lastSampleAt: Option.Option<DateTime.Utc>;
  readonly lastError: Option.Option<string>;
  readonly restartCount: number;
}

export interface CollectionControl {
  readonly hostPower: HostPowerSnapshot;
  readonly liveSubscriberCount: number;
  readonly sampleIntervalMs: number;
}

interface PendingHistoryRequest {
  readonly deferred: Deferred.Deferred<
    ReadonlyArray<ResourceMonitorSnapshotEvent>,
    NativeTelemetryClientError
  >;
  readonly snapshots: ReadonlyArray<ResourceMonitorSnapshotEvent>;
}

const initialState: ClientState = {
  status: "stopped",
  handle: Option.none(),
  hello: Option.none(),
  lastSampleAt: Option.none(),
  lastError: Option.none(),
  restartCount: 0,
};

function toHealth(state: ClientState, sampleIntervalMs: number): NativeTelemetryClientHealth {
  return {
    status: state.status,
    hello: state.hello,
    lastSampleAt: state.lastSampleAt,
    lastError: state.lastError,
    restartCount: state.restartCount,
    sampleIntervalMs,
  };
}

function isThermallyConstrained(snapshot: HostPowerSnapshot): boolean {
  return snapshot.thermalState === "serious" || snapshot.thermalState === "critical";
}

// Without a live subscriber the sidecar does not sample on a timer, so an idle server
// never walks the process table. History then covers only time with a subscriber.
export function resolveNativeSampleIntervalMs(
  snapshot: HostPowerSnapshot,
  liveSubscriberCount: number,
): number {
  if (liveSubscriberCount === 0) return IDLE_SAMPLE_INTERVAL_MS;
  if (snapshot.stale || snapshot.source === "unknown") return SAMPLE_INTERVAL_MS;
  if (
    snapshot.suspended ||
    snapshot.locked === "true" ||
    snapshot.lowPowerMode === "true" ||
    isThermallyConstrained(snapshot)
  ) {
    return CONSTRAINED_SAMPLE_INTERVAL_MS;
  }
  if (snapshot.onBattery === "true") return BATTERY_SAMPLE_INTERVAL_MS;
  return SAMPLE_INTERVAL_MS;
}

// Desktop power samples also commit control state; avoid a span for each sample.
export const commitCollectionControlUpdate = Effect.fnUntraced(function* <E, R>(
  desiredState: Ref.Ref<CollectionControl>,
  appliedState: Ref.Ref<CollectionControl>,
  update: (current: CollectionControl) => CollectionControl,
  apply: (previous: CollectionControl, next: CollectionControl) => Effect.Effect<void, E, R>,
): Effect.fn.Return<readonly [CollectionControl, CollectionControl], E, R> {
  const [previousDesired, next] = yield* Ref.modify(desiredState, (previous) => {
    const next = update(previous);
    return [[previous, next] as const, next];
  });
  const previousApplied = yield* Ref.get(appliedState);
  yield* apply(previousApplied, next);
  yield* Ref.set(appliedState, next);
  return [previousDesired, next] as const;
});

export function synchronizeCollectionControlOnStart<E1, R1, E2, R2>(
  mutex: Semaphore.Semaphore,
  desiredState: Ref.Ref<CollectionControl>,
  appliedState: Ref.Ref<CollectionControl>,
  apply: (control: CollectionControl) => Effect.Effect<void, E1, R1>,
  markReady: Effect.Effect<void, E2, R2>,
) {
  return mutex.withPermits(1)(
    Effect.gen(function* () {
      const control = yield* Ref.get(desiredState);
      yield* apply(control);
      yield* Ref.set(appliedState, control);
      yield* markReady;
      return control;
    }),
  );
}

const decodeMonitorEvent: (
  value: unknown,
) => Effect.Effect<ResourceMonitorEvent, Schema.SchemaError> = Schema.decodeUnknownEffect(
  ResourceMonitorEventSchema,
);

const encodeMonitorCommand = Schema.encodeEffect(
  Schema.fromJsonString(ResourceMonitorCommandSchema),
);

const isProtocolMismatch = Schema.is(NativeTelemetryProtocolMismatch);

const isDecodeFailed = Schema.is(NativeTelemetryDecodeFailed);

const isCommandFailed = Schema.is(NativeTelemetryCommandFailed);

export function eventVersion(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const version = Reflect.get(value, "version");
  return typeof version === "number" ? version : undefined;
}

export function restartDelay(attempt: number): Duration.Duration {
  return Duration.min(Duration.times(INITIAL_RESTART_DELAY, 2 ** attempt), MAX_RESTART_DELAY);
}

export function retainRecentNativeTelemetryFailures(
  failures: ReadonlyArray<number>,
  now: number,
): ReadonlyArray<number> {
  return failures.filter((failedAt) => now - failedAt <= FAILURE_WINDOW_MS);
}

export function errorMessage(error: NativeTelemetryClientError): string {
  return error.message;
}

export function canRequestNativeTelemetryRetry(
  status: ResourceTelemetrySourceStatus,
  hasHandle: boolean,
): boolean {
  return status !== "healthy" && status !== "starting" && !hasHandle;
}

export function canCommandNativeTelemetrySidecar(
  status: ResourceTelemetrySourceStatus,
  hasHandle: boolean,
): boolean {
  return hasHandle && (status === "healthy" || status === "degraded");
}

// Untraced setup runs once during service construction.
export const makeMonitorState = Effect.fnUntraced(function* () {
  const binary = yield* ResourceMonitorBinary.ResourceMonitorBinary;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const initializedAt = yield* DateTime.now;
  const state = yield* Ref.make(initialState);
  const collectionControl = yield* Ref.make<CollectionControl>({
    hostPower: {
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: true,
      updatedAt: initializedAt,
    },
    liveSubscriberCount: 0,
    sampleIntervalMs: IDLE_SAMPLE_INTERVAL_MS,
  });
  const appliedCollectionControl = yield* Ref.make(yield* Ref.get(collectionControl));
  const externalProcesses = yield* Ref.make<ReadonlyArray<ResourceMonitorExternalProcess>>([]);
  const pendingSamples = yield* Ref.make(
    new Map<string, Deferred.Deferred<NativeTelemetrySnapshot, NativeTelemetryClientError>>(),
  );
  const pendingProcessTables = yield* Ref.make(
    new Map<
      string,
      Deferred.Deferred<ReadonlyArray<ResourceMonitorProcessTableEntry>, NativeTelemetryClientError>
    >(),
  );
  const pendingHistories = yield* Ref.make(new Map<string, PendingHistoryRequest>());
  const snapshots = yield* PubSub.sliding<NativeTelemetrySnapshot>(8);
  const healthChanges = yield* PubSub.sliding<NativeTelemetryClientHealth>(4);
  const retryQueue = yield* Queue.sliding<void>(1);
  const commandMutex = yield* Semaphore.make(1);
  const controlMutex = yield* Semaphore.make(1);
  const currentHealth = Effect.all([Ref.get(state), Ref.get(collectionControl)]).pipe(
    Effect.map(([current, control]) => toHealth(current, control.sampleIntervalMs)),
  );
  const publishHealth = currentHealth.pipe(
    Effect.flatMap((health) => PubSub.publish(healthChanges, health)),
    Effect.asVoid,
  );
  return {
    pendingSamples,
    pendingProcessTables,
    pendingHistories,
    commandMutex,
    state,
    publishHealth,
    snapshots,
    binary,
    config,
    spawner,
    controlMutex,
    collectionControl,
    appliedCollectionControl,
    externalProcesses,
    retryQueue,
    healthChanges,
    currentHealth,
    random,
  };
});

export const makeMonitorCommands = ({
  pendingSamples,
  pendingProcessTables,
  pendingHistories,
  commandMutex,
}: Effect.Success<ReturnType<typeof makeMonitorState>>) => {
  const failPending = Effect.fn("NativeTelemetryClient.failPending")(function* (
    error: NativeTelemetryClientError,
  ) {
    const samples = yield* Ref.getAndSet(pendingSamples, new Map());
    const processTables = yield* Ref.getAndSet(pendingProcessTables, new Map());
    const histories = yield* Ref.getAndSet(pendingHistories, new Map());
    yield* Effect.forEach(samples.values(), (deferred) => Deferred.fail(deferred, error), {
      discard: true,
    });
    yield* Effect.forEach(processTables.values(), (deferred) => Deferred.fail(deferred, error), {
      discard: true,
    });
    yield* Effect.forEach(histories.values(), (request) => Deferred.fail(request.deferred, error), {
      discard: true,
    });
  });

  const writeCommand = (
    handle: ChildProcessSpawner.ChildProcessHandle,
    command: ResourceMonitorCommand,
  ): Effect.Effect<void, NativeTelemetryClientError> =>
    commandMutex.withPermits(1)(
      encodeMonitorCommand(command).pipe(
        Effect.map((encoded) => `${encoded}\n`),
        Effect.mapError(
          (cause) =>
            new NativeTelemetryCommandFailed({
              operation: command.type,
              cause,
            }),
        ),
        Effect.flatMap((encoded) =>
          Stream.run(Stream.encodeText(Stream.make(encoded)), handle.stdin),
        ),
        Effect.mapError(
          (cause) =>
            new NativeTelemetryCommandFailed({
              operation: command.type,
              cause,
            }),
        ),
      ),
    );

  const takePendingProcessTable = (requestId: string) =>
    Ref.modify(pendingProcessTables, (pending) => {
      const deferred = pending.get(requestId);
      if (deferred === undefined) return [undefined, pending] as const;
      const next = new Map(pending);
      next.delete(requestId);
      return [deferred, next] as const;
    });
  return { takePendingProcessTable, writeCommand, failPending };
};

// History chunks are processed in the existing monitor event stream.
const historyReceiver = ({
  state,
  publishHealth,
  pendingHistories,
}: Pick<
  Effect.Success<ReturnType<typeof makeMonitorState>>,
  "state" | "publishHealth" | "pendingHistories"
>) =>
  Effect.fnUntraced(function* (event: Extract<ResourceMonitorEvent, { type: "historyChunk" }>) {
    const latestSnapshot = event.snapshots.at(-1);
    const healthChanged = yield* Ref.modify(state, (current) => [
      current.status !== "healthy" || Option.isSome(current.lastError),
      {
        ...current,
        status: "healthy" as const,
        lastSampleAt: latestSnapshot
          ? Option.some(DateTime.makeUnsafe(latestSnapshot.sampledAtUnixMs))
          : current.lastSampleAt,
        lastError: Option.none(),
      },
    ]);
    if (healthChanged) yield* publishHealth;
    const completed = yield* Ref.modify(pendingHistories, (pending) => {
      const request = pending.get(event.requestId);
      if (!request) return [Option.none(), pending] as const;
      const snapshots = [...request.snapshots, ...event.snapshots];
      const next = new Map(pending);
      if (event.done) {
        next.delete(event.requestId);
        return [Option.some({ deferred: request.deferred, snapshots }), next] as const;
      }
      next.set(event.requestId, { deferred: request.deferred, snapshots });
      return [Option.none(), next] as const;
    });
    if (Option.isSome(completed)) {
      yield* Deferred.succeed(completed.value.deferred, completed.value.snapshots);
    }
  });
export const makeMonitorEvents = (
  {
    state,
    publishHealth,
    snapshots,
    pendingSamples,
    pendingHistories,
  }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { takePendingProcessTable }: ReturnType<typeof makeMonitorCommands>,
) => {
  const receiveHistory = historyReceiver({ state, publishHealth, pendingHistories });
  // Process snapshots in the monitor stream without a span per sample.
  const receiveSnapshot = Effect.fnUntraced(function* (
    event: ResourceMonitorSnapshotEvent,
    generation: number,
  ) {
    const nativeSnapshot = { generation, snapshot: event } satisfies NativeTelemetrySnapshot;
    const sampledAt = DateTime.makeUnsafe(event.sampledAtUnixMs);
    const healthChanged = yield* Ref.modify(state, (current) => [
      current.status !== "healthy" || Option.isSome(current.lastError),
      {
        ...current,
        status: "healthy" as const,
        lastSampleAt: Option.some(sampledAt),
        lastError: Option.none(),
      },
    ]);
    if (healthChanged) yield* publishHealth;
    yield* PubSub.publish(snapshots, nativeSnapshot);
    if (event.requestId) {
      const deferred = yield* Ref.modify(pendingSamples, (pending) => {
        const next = new Map(pending);
        const current = next.get(event.requestId!);
        next.delete(event.requestId!);
        return [Option.fromUndefinedOr(current), next];
      });
      if (Option.isSome(deferred)) {
        yield* Deferred.succeed(deferred.value, nativeSnapshot);
      }
    }
  });

  const processEvent = (
    event: ResourceMonitorEvent,
    helloDeferred: Deferred.Deferred<ResourceMonitorHelloEvent>,
    generation: number,
  ): Effect.Effect<void, NativeTelemetryClientError> => {
    switch (event.type) {
      case "hello":
        return Ref.update(state, (current) => ({
          ...current,
          status: "starting" as const,
          hello: Option.some(event),
          lastError: Option.none(),
        })).pipe(
          Effect.andThen(publishHealth),
          Effect.andThen(Deferred.succeed(helloDeferred, event)),
          Effect.asVoid,
        );
      case "snapshot":
        return receiveSnapshot(event, generation);
      case "processTable":
        return takePendingProcessTable(event.requestId).pipe(
          Effect.flatMap((deferred) =>
            deferred === undefined ? Effect.void : Deferred.succeed(deferred, event.processes),
          ),
          Effect.asVoid,
        );
      case "historyChunk":
        return receiveHistory(event);
      case "error":
        if (event.recoverable && event.requestId !== undefined) {
          const error = new NativeTelemetryCommandFailed({
            operation: "processTable",
            cause: event.message,
          });
          return takePendingProcessTable(event.requestId).pipe(
            Effect.flatMap((deferred) =>
              deferred === undefined ? Effect.void : Deferred.fail(deferred, error),
            ),
            Effect.asVoid,
          );
        }
        return Ref.update(state, (current) => ({
          ...current,
          status: "degraded" as const,
          lastError: Option.some(event.message),
        })).pipe(
          Effect.andThen(publishHealth),
          Effect.andThen(
            event.recoverable
              ? Effect.void
              : Effect.fail(
                  new NativeTelemetryCommandFailed({
                    operation: event.code,
                    cause: event.message,
                  }),
                ),
          ),
        );
    }
  };
  return { processEvent };
};

export const makeMonitorConnection = (
  {
    binary,
    config,
    spawner,
    state,
    publishHealth,
  }: Effect.Success<ReturnType<typeof makeMonitorState>>,
  { processEvent }: ReturnType<typeof makeMonitorEvents>,
) => {
  // The attempt scope owns the process and its release.
  const spawnMonitor = Effect.fnUntraced(function* () {
    const executablePath = yield* binary.resolve;
    const command = ChildProcess.make(executablePath, [], {
      cwd: config.cwd,
      stdin: {
        stream: "pipe",
        endOnDone: false,
      },
      stdout: "pipe",
      stderr: "pipe",
      killSignal: "SIGTERM",
      forceKillAfter: Duration.seconds(2),
    });
    const handle = yield* Effect.acquireRelease(
      spawner
        .spawn(command)
        .pipe(
          Effect.mapError(
            (cause) => new NativeTelemetrySpawnFailed({ path: executablePath, cause }),
          ),
        ),
      (child) => child.kill().pipe(Effect.ignore),
    );
    return handle;
  });

  // The attempt owns both decoder fibers and the child process.
  return Effect.fnUntraced(function* () {
    const handle = yield* spawnMonitor();
    yield* Ref.update(state, (current) => ({
      ...current,
      status: "starting" as const,
      handle: Option.some(handle),
      hello: Option.none(),
    }));
    yield* publishHealth;
    const generation = (yield* Ref.get(state)).restartCount;

    const helloDeferred = yield* Deferred.make<ResourceMonitorHelloEvent>();
    const eventFiber = yield* handle.stdout.pipe(
      Stream.pipeThroughChannel(Ndjson.decode({ ignoreEmptyLines: true })),
      Stream.mapEffect(
        (
          value,
        ): Effect.Effect<
          ResourceMonitorEvent,
          NativeTelemetryProtocolMismatch | NativeTelemetryDecodeFailed
        > => {
          const version = eventVersion(value);
          if (version !== undefined && version !== RESOURCE_MONITOR_PROTOCOL_VERSION) {
            return Effect.fail(
              new NativeTelemetryProtocolMismatch({
                expectedVersion: RESOURCE_MONITOR_PROTOCOL_VERSION,
                receivedVersion: version,
              }),
            );
          }
          return decodeMonitorEvent(value).pipe(
            Effect.mapError((cause) => new NativeTelemetryDecodeFailed({ cause })),
          );
        },
      ),
      Stream.runForEach((event) => processEvent(event, helloDeferred, generation)),
      Effect.mapError((cause) =>
        isProtocolMismatch(cause) || isDecodeFailed(cause) || isCommandFailed(cause)
          ? cause
          : new NativeTelemetryDecodeFailed({ cause }),
      ),
      Effect.forkScoped,
    );
    yield* handle.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);
    return { handle, eventFiber, helloDeferred };
  });
};
