import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  getExodusEnvironmentStreams,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { HostResourcesSnapshot, type ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import { CommandReceipt } from "@exodus/contracts/protocol/command";
import { HandoffId } from "@exodus/contracts/conversation";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  PositiveInt,
  ReceiptId,
  RequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  atomOverrides: new Map<Atom.Atom<unknown>, AsyncResult.AsyncResult<unknown, unknown>>(),
  projectionRegistry: null as AtomRegistry.AtomRegistry | null,
  runAtomCommand: vi.fn(),
}));

const registry = await vi.hoisted(async () =>
  (await import("effect/reactivity")).AtomRegistry.make(),
);

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useContext: () => registry,
}));

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: Atom.Atom<unknown>) => {
    if (testState.atomOverrides.has(atom)) {
      return testState.atomOverrides.get(atom);
    }
    return (testState.projectionRegistry ?? registry).get(atom);
  },
}));

vi.mock("@exodus/client-runtime/transport/rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@exodus/client-runtime/transport/rpc")>();
  return {
    ...actual,
    runAtomCommand: (...args: Parameters<typeof actual.runAtomCommand>) =>
      testState.runAtomCommand(...args),
  };
});

import { connectionAtomRuntime } from "~/connection/runtime";
import {
  exodusDispatchCommand,
  exodusHostResourcesAtom,
  exodusObservationSubscriptionAtom,
  exodusProjectionSubscriptionAtom,
  exodusResourceTelemetryAtom,
} from "~/observability/debug/exodusDebugClient";
import {
  exodusStreams,
  mapAsyncResultToProjectionStatus,
  newExodusRequestId,
  useExodusDispatchCommand,
  useBindingOwner,
  useExodusDomainProjection,
  useExodusHostResources,
  useExodusObservationProjection,
  useExodusPhysicalResource,
  useExodusPhysicalResourceAdmission,
  useExodusResourceTelemetry,
  type ExodusPhysicalResourceState,
  type ExodusProjectionStatus,
} from "~/environments/exodus";

const ENV_PRIMARY = EnvironmentId.make("env-primary");
const BOT_ATLAS = BotId.make("bot-atlas");
const T0 = "2026-11-30T00:00:00.000Z";
const decodeRequestId = Schema.decodeUnknownSync(RequestId);
const decodeReceipt = Schema.decodeUnknownSync(CommandReceipt);
const decodeHostResources = Schema.decodeUnknownSync(HostResourcesSnapshot);
const decodeAdmission = Schema.decodeUnknownSync(PhysicalResourceAdmissionProjectionSnapshotSchema);

function makeHostResourcesFixture(availableMemoryBytes = 4_000_000_000): HostResourcesSnapshot {
  return decodeHostResources({
    epoch: "epoch-1",
    revision: 1,
    sampledAt: 1_700_000_000_000,
    freshness: {
      status: "fresh",
      maxStalenessMs: 10_000,
    },
    measurementScope: {
      containment: "cgroup_and_host",
      cgroupPath: null,
      memoryDomain: "cgroup_clamped_host",
    },
    provenance: {
      cpuUtilization: "proc_meminfo",
      cpuCount: "os_sysinfo",
      availableMemoryBytes: "proc_meminfo",
      totalMemoryBytes: "os_sysinfo",
      cgroupHeadroom: "cgroup_v2",
    },
    cpuUtilization: 0.25,
    cpuCount: 8,
    availableMemoryBytes,
    totalMemoryBytes: 16_000_000_000,
    limitingHeadroomBytes: availableMemoryBytes,
    cpuQuotaPercent: null,
  });
}

function makeTelemetryFixture(processCount = 2): ResourceTelemetrySnapshot {
  const readAt = DateTime.makeUnsafe(1_700_000_000_000);
  const aggregate = {
    processCount,
    currentCpuPercent: 12,
    cpuTimeMs: 1_000,
    currentRssBytes: 256_000_000,
    peakRssBytes: 256_000_000,
    ioReadBytes: 0,
    ioWriteBytes: 0,
    ioReadBytesPerSecond: 0,
    ioWriteBytesPerSecond: 0,
    processStarts: 0,
    processExits: 0,
  };
  const sourceHealth = {
    status: "healthy" as const,
    lastSampleAt: Option.some(readAt),
    lastError: Option.none<string>(),
  };
  return {
    readAt,
    sampleIntervalMs: 1_000,
    processes: [],
    groups: {
      backend: aggregate,
      electron: aggregate,
      monitor: aggregate,
      allT3: aggregate,
    },
    power: {
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: false,
      updatedAt: readAt,
    },
    speedLimitPercent: Option.none(),
    attribution: {
      readAt,
      entries: [],
    },
    health: {
      native: sourceHealth,
      desktop: sourceHealth,
      sidecarVersion: Option.none(),
      sidecarPid: Option.none(),
      restartCount: 0,
      collectionDurationMicros: 0,
      scannedProcessCount: 0,
      retainedProcessCount: 0,
      inaccessibleProcessCount: 0,
    },
  };
}

describe("apps/web/src/state/exodus", () => {
  beforeEach(() => {
    testState.atomOverrides.clear();
    testState.projectionRegistry?.dispose();
    testState.projectionRegistry = null;
    testState.runAtomCommand.mockReset();
  });

  it("shares the exact WeakMap-cached streams singleton with exodusDebugClient", () => {
    const shared = getExodusEnvironmentStreams(connectionAtomRuntime);
    expect(exodusStreams).toBe(shared);
    expect(exodusStreams.domainProjection).toBe(exodusProjectionSubscriptionAtom);
    expect(exodusStreams.observationProjection).toBe(exodusObservationSubscriptionAtom);
    expect(exodusStreams.hostResources).toBe(exodusHostResourcesAtom);
    expect(exodusStreams.resourceTelemetry).toBe(exodusResourceTelemetryAtom);
    expect(exodusStreams.dispatchCommand).toBe(exodusDispatchCommand);
  });

  it("maps AsyncResult variants to ExodusProjectionStatus and preserves stale values on failure", () => {
    const readyState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      cursor: ProjectionCursor.make({ streamId: "stream-1", sequence: 4 }),
    };
    const staleState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      cursor: ProjectionCursor.make({ streamId: "stream-1", sequence: 2 }),
    };

    const idle: ExodusProjectionStatus<DomainProjectionState> = mapAsyncResultToProjectionStatus(
      AsyncResult.initial<DomainProjectionState, Error>(false),
      emptyDomainProjectionState,
    );
    expect(idle).toEqual({
      status: "idle",
      state: emptyDomainProjectionState,
      error: null,
    });

    const loading = mapAsyncResultToProjectionStatus(
      AsyncResult.initial<DomainProjectionState, Error>(true),
      emptyDomainProjectionState,
    );
    expect(loading).toEqual({
      status: "loading",
      state: emptyDomainProjectionState,
      error: null,
    });

    const ready = mapAsyncResultToProjectionStatus(
      AsyncResult.success(readyState, { timestamp: 1_000 }),
      emptyDomainProjectionState,
    );
    expect(ready).toEqual({
      status: "ready",
      state: readyState,
      error: null,
    });

    const refreshingReady = mapAsyncResultToProjectionStatus(
      AsyncResult.waiting(AsyncResult.success(readyState, { timestamp: 1_000 })),
      emptyDomainProjectionState,
    );
    expect(refreshingReady).toEqual({
      status: "ready",
      state: readyState,
      error: null,
    });

    const replayingState: DomainProjectionState = {
      ...readyState,
      replaying: true,
    };
    expect(
      mapAsyncResultToProjectionStatus(
        AsyncResult.success(replayingState, { timestamp: 1_100 }),
        emptyDomainProjectionState,
      ),
    ).toEqual({
      status: "syncing",
      state: replayingState,
      error: null,
    });

    const resyncingState: DomainProjectionState = {
      ...readyState,
      resync: { reason: "gap" },
    };
    expect(
      mapAsyncResultToProjectionStatus(
        AsyncResult.success(resyncingState, { timestamp: 1_200 }),
        emptyDomainProjectionState,
      ),
    ).toEqual({
      status: "syncing",
      state: resyncingState,
      error: null,
    });

    const obsReplayingState: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      cursor: ProjectionCursor.make({ streamId: "obs-1", sequence: 2 }),
      replaying: true,
    };
    expect(
      mapAsyncResultToProjectionStatus(
        AsyncResult.success(obsReplayingState, { timestamp: 1_300 }),
        emptyObservationProjectionState,
      ),
    ).toEqual({
      status: "syncing",
      state: obsReplayingState,
      error: null,
    });

    const typedError = new globalThis.Error("projection unavailable");
    const failedWithoutPrevious = mapAsyncResultToProjectionStatus(
      AsyncResult.failure<DomainProjectionState, Error>(Cause.fail(typedError)),
      emptyDomainProjectionState,
    );
    expect(failedWithoutPrevious).toEqual({
      status: "error",
      state: emptyDomainProjectionState,
      error: typedError,
    });

    const failedWithStale = mapAsyncResultToProjectionStatus(
      AsyncResult.failWithPrevious<DomainProjectionState, Error>(typedError, {
        previous: Option.some(AsyncResult.success(staleState, { timestamp: 900 })),
      }),
      emptyDomainProjectionState,
    );
    expect(failedWithStale).toEqual({
      status: "error",
      state: staleState,
      error: typedError,
    });

    const defect = { code: "E_DEFECT" };
    const failedWithDefect = mapAsyncResultToProjectionStatus(
      AsyncResult.failure<DomainProjectionState, Error>(Cause.die(defect)),
      emptyDomainProjectionState,
    );
    expect(failedWithDefect).toEqual({
      status: "error",
      state: emptyDomainProjectionState,
      error: defect,
    });

    const interrupted = mapAsyncResultToProjectionStatus(
      AsyncResult.failure<DomainProjectionState, Error>(Cause.interrupt(1)),
      emptyDomainProjectionState,
    );
    expect(interrupted.status).toBe("error");
    expect(interrupted.state).toBe(emptyDomainProjectionState);
    expect(interrupted.error).toBeInstanceOf(globalThis.Error);
  });

  it("generates distinct schema-valid UUIDv4 RequestIds via newExodusRequestId", () => {
    const first = newExodusRequestId();
    const second = newExodusRequestId();

    expect(first).not.toBe(second);
    expect(decodeRequestId(first)).toBe(first);
    expect(decodeRequestId(second)).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it("subscribes to domain and observation projections with explicit idle and error semantics", () => {
    const idleDomain = useExodusDomainProjection(null);
    expect(idleDomain).toEqual({
      status: "idle",
      state: emptyDomainProjectionState,
      error: null,
    });

    const idleObservation = useExodusObservationProjection(null);
    expect(idleObservation).toEqual({
      status: "idle",
      state: emptyObservationProjectionState,
      error: null,
    });

    const domainAtom = exodusStreams.domainProjection({ environmentId: ENV_PRIMARY, input: {} });
    const domainReady: DomainProjectionState = {
      ...emptyDomainProjectionState,
      cursor: ProjectionCursor.make({ streamId: "dom-1", sequence: 9 }),
    };
    const obsAtomDefault = exodusStreams.observationProjection({
      environmentId: ENV_PRIMARY,
      input: {},
    });
    const obsAtomFiltered = exodusStreams.observationProjection({
      environmentId: ENV_PRIMARY,
      input: { botId: BOT_ATLAS },
    });
    const obsError = new globalThis.Error("observation stream failed");
    const obsStale: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      cursor: ProjectionCursor.make({ streamId: "obs-1", sequence: 3 }),
    };
    testState.projectionRegistry = AtomRegistry.make({
      initialValues: [
        [
          domainAtom,
          AsyncResult.success(domainReady, { timestamp: 1_000 }),
          { skipInitialRun: true },
        ],
        [
          obsAtomDefault,
          AsyncResult.initial<ObservationProjectionState, Error>(true),
          { skipInitialRun: true },
        ],
        [
          obsAtomFiltered,
          AsyncResult.failWithPrevious(obsError, {
            previous: Option.some(AsyncResult.success(obsStale, { timestamp: 950 })),
          }),
          { skipInitialRun: true },
        ],
      ],
    });
    expect(useExodusDomainProjection(ENV_PRIMARY)).toEqual({
      status: "ready",
      state: domainReady,
      error: null,
    });
    expect(useExodusDomainProjection(ENV_PRIMARY, ["bots"]).state).toBe(domainReady);
    expect(useBindingOwner(ENV_PRIMARY, BindingId.make("binding-missing"))).toStrictEqual({
      binding: undefined,
      bot: undefined,
    });

    expect(useExodusObservationProjection(ENV_PRIMARY, { botId: undefined })).toEqual({
      status: "loading",
      state: emptyObservationProjectionState,
      error: null,
    });
    expect(useExodusObservationProjection(ENV_PRIMARY, { botId: BOT_ATLAS })).toEqual({
      status: "error",
      state: obsStale,
      error: obsError,
    });

    // Reconnect replay preserves old projection tables while reporting syncing until caught up.
    const domainReplaying: DomainProjectionState = { ...domainReady, replaying: true };
    testState.projectionRegistry.dispose();
    testState.projectionRegistry = AtomRegistry.make({
      initialValues: [
        [
          domainAtom,
          AsyncResult.success(domainReplaying, { timestamp: 1_100 }),
          { skipInitialRun: true },
        ],
      ],
    });
    expect(useExodusDomainProjection(ENV_PRIMARY, ["bots"])).toEqual({
      status: "syncing",
      state: domainReplaying,
      error: null,
    });
    testState.projectionRegistry.dispose();
    testState.projectionRegistry = AtomRegistry.make({
      initialValues: [
        [
          domainAtom,
          AsyncResult.success(domainReady, { timestamp: 1_200 }),
          { skipInitialRun: true },
        ],
      ],
    });
    expect(useExodusDomainProjection(ENV_PRIMARY, ["bots"]).status).toBe("ready");
  });

  it("exposes physical resource admission, host resources, telemetry, and waitSummary without hiding failures", () => {
    const idleCombined: ExodusPhysicalResourceState = useExodusPhysicalResource(null);
    expect(idleCombined.admission).toEqual({ status: "idle", state: null, error: null });
    expect(idleCombined.hostResources).toEqual({ status: "idle", state: null, error: null });
    expect(idleCombined.telemetry).toEqual({ status: "idle", state: null, error: null });
    expect(idleCombined.waitSummary.status).toBe("unavailable");

    const admissionAtom = exodusStreams.physicalResource({ environmentId: ENV_PRIMARY, input: {} });
    const hostAtom = exodusStreams.hostResources({ environmentId: ENV_PRIMARY, input: {} });
    const telemetryAtom = exodusStreams.resourceTelemetry({
      environmentId: ENV_PRIMARY,
      input: {},
    });

    const hostFromAdmission = makeHostResourcesFixture(4_000_000_000);
    const admissionSnapshot = decodeAdmission({
      hostResources: hostFromAdmission,
      epoch: "epoch-1",
      revision: 2,
      reservedBytes: 512_000_000,
      availableBytes: 3_488_000_000,
      operations: [],
      notices: [],
    });
    const hostError = new globalThis.Error("host probe failed");
    const telemetrySnapshot = makeTelemetryFixture(3);

    testState.atomOverrides.set(
      admissionAtom,
      AsyncResult.success(admissionSnapshot, { timestamp: 1_000 }),
    );
    testState.atomOverrides.set(hostAtom, AsyncResult.failure(Cause.fail(hostError)));
    testState.atomOverrides.set(
      telemetryAtom,
      AsyncResult.success(telemetrySnapshot, { timestamp: 1_000 }),
    );

    expect(useExodusPhysicalResourceAdmission(ENV_PRIMARY)).toEqual({
      status: "ready",
      state: admissionSnapshot,
      error: null,
    });
    expect(useExodusHostResources(ENV_PRIMARY)).toEqual({
      status: "error",
      state: null,
      error: hostError,
    });
    expect(useExodusResourceTelemetry(ENV_PRIMARY)).toEqual({
      status: "ready",
      state: telemetrySnapshot,
      error: null,
    });

    const combined = useExodusPhysicalResource(ENV_PRIMARY);
    expect(combined.hostResources).toEqual({
      status: "error",
      state: null,
      error: hostError,
    });
    expect(combined.waitSummary).toMatchObject({
      status: "healthy",
      availableBytes: 4_000_000_000,
      trackedProcessCount: 3,
    });
  });

  it("dispatches CommandEnvelopes via useAtomCommand preserving AtomCommandResult and CommandReceipt semantics", async () => {
    const requestId = newExodusRequestId();
    const envelope = {
      requestId,
      expectedVersion: null,
      command: "segment.switchProject" as const,
      payload: {
        botId: BOT_ATLAS,
        projectId: null,
      },
    };
    const receiptSuccess = decodeReceipt({
      requestId,
      receiptId: ReceiptId.make("receipt-1"),
      command: "segment.switchProject",
      outcome: {
        kind: "success",
        value: {
          kind: "switched",
          botId: BOT_ATLAS,
          conversationId: ConversationId.make("conv-1"),
          binding: {
            botId: BOT_ATLAS,
            conversationId: ConversationId.make("conv-1"),
            bindingId: BindingId.make("binding-1"),
            generation: PositiveInt.make(1),
            threadId: ThreadId.make("thread-1"),
            projectId: null,
            status: "valid",
            invalidationReason: null,
            version: EntityVersion.make(1),
          },
          previousBindingId: null,
          action: "resumed",
          handoffPrepared: true,
          handoffId: HandoffId.make("handoff-receipt-1"),
        },
      },
      createdAt: T0,
    });
    const receiptDomainError = decodeReceipt({
      requestId,
      receiptId: ReceiptId.make("receipt-2"),
      command: "segment.switchProject",
      outcome: {
        kind: "error",
        error: {
          _tag: "version_conflict",
          expectedVersion: PositiveInt.make(1),
          actualVersion: PositiveInt.make(2),
        },
      },
      createdAt: T0,
    });

    testState.runAtomCommand
      .mockResolvedValueOnce(AsyncResult.success(receiptSuccess, { timestamp: 1_000 }))
      .mockResolvedValueOnce(AsyncResult.success(receiptDomainError, { timestamp: 1_000 }))
      .mockResolvedValueOnce(
        AsyncResult.failure(Cause.fail(new globalThis.Error("environment offline"))),
      );

    const dispatch = useExodusDispatchCommand({ reportFailure: false });
    const controller = new AbortController();

    const firstResult = await dispatch(ENV_PRIMARY, envelope, { signal: controller.signal });
    expect(testState.runAtomCommand).toHaveBeenCalledWith(
      registry,
      exodusStreams.dispatchCommand,
      { environmentId: ENV_PRIMARY, input: envelope },
      {
        label: exodusStreams.dispatchCommand.label,
        reportFailure: false,
        reportDefect: true,
        signal: controller.signal,
      },
    );
    expect(firstResult._tag).toBe("Success");
    if (firstResult._tag === "Success") {
      expect(firstResult.value.outcome.kind).toBe("success");
    }

    const secondResult = await dispatch(ENV_PRIMARY, envelope);
    expect(secondResult._tag).toBe("Success");
    if (secondResult._tag === "Success") {
      expect(secondResult.value.outcome.kind).toBe("error");
    }

    const thirdResult = await dispatch(ENV_PRIMARY, envelope);
    expect(thirdResult._tag).toBe("Failure");
  });
});
