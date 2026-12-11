/**
 * Opens an `AgentRuntimeSession` directly from an `AgentRuntimeDriver`
 * (`AgentRuntimeProtocol`) and adapts its event stream and lifecycle operations
 * for the server execution engine.
 */
import type {
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
} from "@exodus/contracts/execution";
import {
  EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type {
  AgentRuntimeDriver,
  AgentRuntimeSession,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type * as Cause from "effect/Cause";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { PI_PROVIDER_CAPABILITIES } from "../../policy/runtime/piCapabilities.ts";
import {
  type ProviderAdapterV2Error,
  ProviderAdapterOpenSessionError,
  ProviderAdapterProtocolError,
  ProviderAdapterReadThreadSnapshotError,
  ProviderAdapterRollbackThreadError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type { ProviderAdapterV2Event } from "../../policy/runtime/providerRuntimeEvents.ts";
import type {
  ProviderAdapterV2OpenSessionInput,
  ProviderAdapterV2SessionRuntime,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import { translateRuntimeEvent } from "./events.ts";
import { makeBridgeThreadOps, makeBridgeTurnOps } from "./ops.ts";
import { type BridgeMutableState, type EmitEvent, publishSessionStatus } from "./types.ts";

const makeOpenUnderlyingSession = (input: {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly runtimeDriver: AgentRuntimeDriver;
  readonly openInput: ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly events: Queue.Queue<ProviderAdapterV2Event, ProviderAdapterV2Error | Cause.Done>;
  readonly emit: EmitEvent;
  readonly outerScope: Scope.Scope;
  readonly state: BridgeMutableState;
}) => {
  const {
    driver,
    instanceId,
    runtimeDriver,
    openInput,
    idAllocator,
    events,
    emit,
    outerScope,
    state,
  } = input;
  return Effect.fn("AgentRuntimeBridge.openUnderlying")(function* (
    threadId: ThreadId,
    resumeNativeId?: string,
  ): Effect.fn.Return<AgentRuntimeSession, ProviderAdapterOpenSessionError> {
    const replacing = state.currentRuntime !== null;
    if (state.currentRuntime !== null) {
      yield* Fiber.interrupt(state.currentRuntime.forwarder).pipe(Effect.ignore);
      yield* Scope.close(state.currentRuntime.scope, Exit.void).pipe(Effect.ignore);
      state.currentRuntime = null;
    }
    if (replacing) {
      const ts = yield* DateTime.now;
      yield* publishSessionStatus(driver, state, emit, (cur) => ({
        ...cur,
        extensionStatuses: [],
        status: "ready",
        updatedAt: ts,
      }));
    }
    const childScope = yield* Scope.fork(outerScope, "sequential");
    const session = yield* runtimeDriver
      .openSession({
        sessionId: openInput.providerSessionId,
        threadId,
        instanceId,
        environmentId: EnvironmentId.make("local"),
        cwd: openInput.runtimePolicy.cwd?.trim() || ".",
        modelSelection: openInput.modelSelection,
        runtimeMode: openInput.runtimePolicy.runtimeMode,
        interactionMode: openInput.runtimePolicy.interactionMode,
        ...(resumeNativeId ? { resumeNativeSessionId: resumeNativeId } : {}),
        ...(openInput.execution
          ? {
              projectId: openInput.execution.projectId,
              executionIdentity: openInput.execution.identity,
              toolCeiling: { allowedToolIds: openInput.execution.allowedToolIds },
              allowedSkills: openInput.execution.skills,
            }
          : {}),
        ...(openInput.maintenanceOperationId
          ? { maintenanceOperationId: openInput.maintenanceOperationId }
          : {}),
        ...(openInput.promptSuggestions ? { promptSuggestions: openInput.promptSuggestions } : {}),
      })
      .pipe(
        Effect.provideService(Scope.Scope, childScope),
        Effect.mapError(
          (cause) =>
            new ProviderAdapterOpenSessionError({
              driver,
              providerSessionId: openInput.providerSessionId,
              cause,
            }),
        ),
      );
    const forwarder = yield* Stream.runForEach(session.events, (ev) =>
      translateRuntimeEvent({ driver, idAllocator, event: ev, state, emit }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (ev.type === "turn.settled") state.activeTurn = null;
          }),
        ),
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        DateTime.now.pipe(
          Effect.flatMap((ts) =>
            publishSessionStatus(driver, state, emit, (c) => ({
              ...c,
              extensionStatuses: [],
              status: "error",
              updatedAt: ts,
            })),
          ),
          Effect.andThen(Queue.failCause(events, cause as never)),
        ),
      ),
      Effect.asVoid,
      Effect.forkIn(childScope),
    );
    state.currentRuntime = { session, scope: childScope, forwarder };
    return session;
  });
};

const makeBridgeTranscriptOps = (driver: ProviderDriverKind, state: BridgeMutableState) => ({
  readThreadSnapshot: (r: Parameters<ProviderAdapterV2SessionRuntime["readThreadSnapshot"]>[0]) =>
    state.currentRuntime!.session.readTranscript().pipe(
      Effect.map((tr) => ({
        providerThread: r.providerThread,
        providerTurns: [],
        messages: [],
        runtimeRequests: [],
        providerPayload: tr,
      })),
      Effect.mapError(
        (cause) =>
          new ProviderAdapterReadThreadSnapshotError({
            driver,
            providerThreadId: r.providerThread.id,
            cause,
          }),
      ),
    ),
  rollbackThread: Effect.fn("AgentRuntimeBridge.rollbackThread")(function* (
    r: Parameters<ProviderAdapterV2SessionRuntime["rollbackThread"]>[0],
  ) {
    const targetOrdinal = r.target.type === "provider_turn" ? r.target.providerTurn.ordinal : 0;
    const sessionFile = r.providerThread.nativeThreadRef?.nativeId;
    const boundary = [...r.providerThreadTurns]
      .filter(
        (turn) =>
          turn.ordinal > targetOrdinal &&
          turn.nativeTurnRef !== null &&
          (sessionFile == null || turn.nativeThreadRef?.nativeId === sessionFile),
      )
      .toSorted((a, b) => a.ordinal - b.ordinal)[0];
    const entryId =
      boundary?.nativeTurnRef?.strength === "strong"
        ? (boundary.nativeTurnRef.nativeId ?? undefined)
        : undefined;
    if (r.target.type === "provider_turn" && entryId === undefined) {
      return {
        providerThread: r.providerThread,
        providerTurns: [],
        messages: [],
        runtimeRequests: [],
      };
    }
    return yield* state.currentRuntime!.session.forkSession(entryId ? { entryId } : {}).pipe(
      Effect.map((f) => ({
        providerThread: {
          ...r.providerThread,
          nativeThreadRef: { driver, nativeId: f.sessionId, strength: "strong" as const },
        },
        providerTurns: [],
        messages: [],
        runtimeRequests: [],
      })),
      Effect.mapError(
        (cause) =>
          new ProviderAdapterRollbackThreadError({
            driver,
            providerThreadId: r.providerThread.id,
            cause,
          }),
      ),
    );
  }),
  applyModelSelection: (
    s: Parameters<NonNullable<ProviderAdapterV2SessionRuntime["applyModelSelection"]>>[0],
  ) =>
    state.currentRuntime!.session.setModel({ modelSelection: s.modelSelection }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterProtocolError({
            driver,
            detail: String(cause),
            cause,
          }),
      ),
      Effect.asVoid,
    ),
});

const createBridgeSessionRuntime = Effect.fn("AgentRuntimeBridge.createSessionRuntime")(
  function* (input: {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
    readonly runtimeDriver: AgentRuntimeDriver;
    readonly openInput: ProviderAdapterV2OpenSessionInput;
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly events: Queue.Queue<ProviderAdapterV2Event, ProviderAdapterV2Error | Cause.Done>;
    readonly emit: EmitEvent;
    readonly initialSessionEntity: OrchestrationV2ProviderSession;
    readonly sessionEntityRef: Ref.Ref<OrchestrationV2ProviderSession>;
    readonly outerScope: Scope.Scope;
    readonly getModelContextWindow?:
      | ProviderAdapterV2SessionRuntime["getModelContextWindow"]
      | undefined;
    readonly normalizeThreadLoadModelSelection?:
      | ProviderAdapterV2SessionRuntime["normalizeThreadLoadModelSelection"]
      | undefined;
  }): Effect.fn.Return<ProviderAdapterV2SessionRuntime, ProviderAdapterV2Error> {
    const { driver, instanceId, openInput, idAllocator, events, emit, outerScope } = input;
    const state: BridgeMutableState = {
      fallbackAppThreadId: openInput.threadId,
      fallbackSessionId: openInput.providerSessionId,
      activeThread: null,
      activeTurn: null,
      stopRequested: false,
      endEvents: () => Queue.end(events).pipe(Effect.asVoid, Effect.ignore),
      sessionEntity: input.initialSessionEntity,
      sessionEntityRef: input.sessionEntityRef,
      pendingRequests: new Map(),
      currentRuntime: null,
    };
    const openUnderlying = makeOpenUnderlyingSession({ ...input, state });
    yield* openUnderlying(openInput.threadId, openInput.initialNativeThreadId);
    yield* Scope.addFinalizer(
      outerScope,
      DateTime.now.pipe(
        Effect.flatMap((ts) =>
          publishSessionStatus(driver, state, emit, (c) => ({
            ...c,
            extensionStatuses: [],
            status: "stopped",
            updatedAt: ts,
          })),
        ),
        Effect.ignore,
      ),
    );
    return {
      instanceId,
      driver,
      providerSessionId: openInput.providerSessionId,
      get providerSession() {
        return state.sessionEntity;
      },
      backgroundTasksEndWithProcess: true,
      events: Stream.fromQueue(events),
      getModelContextWindow: (selection) =>
        state.currentRuntime?.session.getModelContextWindow?.(selection) ??
        input.getModelContextWindow?.(selection),
      ...(input.normalizeThreadLoadModelSelection
        ? { normalizeThreadLoadModelSelection: input.normalizeThreadLoadModelSelection }
        : {}),
      ...makeBridgeThreadOps({
        driver,
        instanceId,
        openInput,
        idAllocator,
        emit,
        state,
        openUnderlying,
      }),
      ...makeBridgeTurnOps({ driver, openInput, idAllocator, emit, state }),
      ...makeBridgeTranscriptOps(driver, state),
    };
  },
);

export const openAgentRuntimeSession = Effect.fn("AgentRuntimeBridge.openSession")(
  function* (input: {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
    readonly runtimeDriver: AgentRuntimeDriver;
    readonly openInput: ProviderAdapterV2OpenSessionInput;
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
    readonly getModelContextWindow?: ProviderAdapterV2SessionRuntime["getModelContextWindow"];
    readonly normalizeThreadLoadModelSelection?: ProviderAdapterV2SessionRuntime["normalizeThreadLoadModelSelection"];
  }): Effect.fn.Return<ProviderAdapterV2SessionRuntime, ProviderAdapterV2Error, Scope.Scope> {
    const capabilities: OrchestrationV2ProviderCapabilities =
      input.capabilities ?? PI_PROVIDER_CAPABILITIES;
    const { openInput } = input;
    const outerScope = yield* Effect.scope;
    const events = yield* Queue.unbounded<
      ProviderAdapterV2Event,
      ProviderAdapterV2Error | Cause.Done
    >();
    const emit: EmitEvent = (ev) => Queue.offer(events, ev).pipe(Effect.asVoid);
    const now = yield* DateTime.now;
    const initial: OrchestrationV2ProviderSession = {
      id: openInput.providerSessionId,
      driver: input.driver,
      providerInstanceId: input.instanceId,
      status: "ready",
      cwd: openInput.runtimePolicy.cwd?.trim() || ".",
      model: openInput.modelSelection.model,
      capabilities,
      extensionStatuses: [],
      createdAt: now,
      updatedAt: now,
      lastError: null,
    };
    const sessionEntityRef = yield* Ref.make(initial);
    yield* Effect.addFinalizer(() => Queue.shutdown(events).pipe(Effect.ignore));
    return yield* createBridgeSessionRuntime({
      driver: input.driver,
      instanceId: input.instanceId,
      runtimeDriver: input.runtimeDriver,
      openInput,
      idAllocator: input.idAllocator,
      events,
      emit,
      initialSessionEntity: initial,
      sessionEntityRef,
      outerScope,
      getModelContextWindow: input.getModelContextWindow,
      normalizeThreadLoadModelSelection: input.normalizeThreadLoadModelSelection,
    });
  },
);
