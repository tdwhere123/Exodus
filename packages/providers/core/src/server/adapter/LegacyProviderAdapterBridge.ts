/**
 * Temporary V2 adapter bridge adapting `AgentRuntimeDriver` (`AgentRuntimeProtocol`)
 * to `ProviderAdapterV2` for `apps/server/src/execution/engine`.
 *
 * Consumer: `apps/server/src/execution/engine` and `packages/providers/pi` adapter exports.
 * Removal gate: delete alongside `ProviderAdapter.ts` once `apps/server/src/execution/engine` is removed.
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

import type { AgentRuntimeDriver, AgentRuntimeSession } from "../AgentRuntimeProtocol.ts";
import type * as IdAllocator from "./IdAllocator.ts";
import * as ProviderAdapter from "./ProviderAdapter.ts";
import { translateRuntimeEvent } from "./legacyBridge/events.ts";
import { makeBridgeThreadOps, makeBridgeTurnOps } from "./legacyBridge/ops.ts";
import {
  type BridgeMutableState,
  DEFAULT_CAPABILITIES,
  type EmitEvent,
  publishSessionStatus,
} from "./legacyBridge/types.ts";
import { turnScopedSelectionTransition } from "./selectionTransition.ts";

const makeOpenUnderlyingSession = (input: {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly runtimeDriver: AgentRuntimeDriver;
  readonly openInput: ProviderAdapter.ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly events: Queue.Queue<
    ProviderAdapter.ProviderAdapterV2Event,
    ProviderAdapter.ProviderAdapterV2Error
  >;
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
  return Effect.fn("LegacyBridge.openUnderlying")(function* (
    threadId: ThreadId,
    resumeNativeId?: string,
  ): Effect.fn.Return<AgentRuntimeSession, ProviderAdapter.ProviderAdapterOpenSessionError> {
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
            new ProviderAdapter.ProviderAdapterOpenSessionError({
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
  readThreadSnapshot: (
    r: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["readThreadSnapshot"]>[0],
  ) =>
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
          new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
            driver,
            providerThreadId: r.providerThread.id,
            cause,
          }),
      ),
    ),
  rollbackThread: (
    r: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["rollbackThread"]>[0],
  ) => {
    const entryId =
      r.target.type === "provider_turn"
        ? (r.target.providerTurn.nativeTurnRef?.nativeId ?? undefined)
        : undefined;
    return state.currentRuntime!.session.forkSession(entryId ? { entryId } : {}).pipe(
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
          new ProviderAdapter.ProviderAdapterRollbackThreadError({
            driver,
            providerThreadId: r.providerThread.id,
            cause,
          }),
      ),
    );
  },
  applyModelSelection: (
    s: Parameters<
      NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["applyModelSelection"]>
    >[0],
  ) =>
    state.currentRuntime!.session.setModel({ modelSelection: s.modelSelection }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapter.ProviderAdapterProtocolError({
            driver,
            detail: String(cause),
            cause,
          }),
      ),
      Effect.asVoid,
    ),
});

const createBridgeSessionRuntime = Effect.fn("LegacyBridge.createSessionRuntime")(
  function* (input: {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
    readonly runtimeDriver: AgentRuntimeDriver;
    readonly openInput: ProviderAdapter.ProviderAdapterV2OpenSessionInput;
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly events: Queue.Queue<
      ProviderAdapter.ProviderAdapterV2Event,
      ProviderAdapter.ProviderAdapterV2Error
    >;
    readonly emit: EmitEvent;
    readonly initialSessionEntity: OrchestrationV2ProviderSession;
    readonly sessionEntityRef: Ref.Ref<OrchestrationV2ProviderSession>;
    readonly outerScope: Scope.Scope;
    readonly getModelContextWindow?:
      | ProviderAdapter.ProviderAdapterV2SessionRuntime["getModelContextWindow"]
      | undefined;
    readonly normalizeThreadLoadModelSelection?:
      | ProviderAdapter.ProviderAdapterV2SessionRuntime["normalizeThreadLoadModelSelection"]
      | undefined;
  }): Effect.fn.Return<
    ProviderAdapter.ProviderAdapterV2SessionRuntime,
    ProviderAdapter.ProviderAdapterV2Error
  > {
    const { driver, instanceId, openInput, idAllocator, events, emit, outerScope } = input;
    const state: BridgeMutableState = {
      fallbackAppThreadId: openInput.threadId,
      fallbackSessionId: openInput.providerSessionId,
      activeThread: null,
      activeTurn: null,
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
      canResumeAfterRestart: true,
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

export const makeLegacyProviderAdapterBridge = (input: {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly runtimeDriver: AgentRuntimeDriver;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly capabilities?: Partial<OrchestrationV2ProviderCapabilities>;
  readonly getModelContextWindow?: ProviderAdapter.ProviderAdapterV2SessionRuntime["getModelContextWindow"];
  readonly normalizeThreadLoadModelSelection?: ProviderAdapter.ProviderAdapterV2SessionRuntime["normalizeThreadLoadModelSelection"];
}): ProviderAdapter.ProviderAdapterV2["Service"] => {
  const capabilities: OrchestrationV2ProviderCapabilities = {
    ...DEFAULT_CAPABILITIES,
    ...input.capabilities,
  };
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
    openSession: Effect.fn("LegacyBridge.openSession")(function* (openInput) {
      const outerScope = yield* Effect.scope;
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterV2Event,
        ProviderAdapter.ProviderAdapterV2Error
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
    }),
  };
};
