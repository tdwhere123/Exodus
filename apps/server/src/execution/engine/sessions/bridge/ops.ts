/**
 * Thread and turn operation builders adapting `AgentRuntimeSession` into the
 * server execution-engine session runtime.
 */
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@exodus/contracts/execution";
import {
  MessageId,
  PositiveInt,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type {
  AgentRuntimeForkInput,
  AgentRuntimeSession,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import {
  ProviderAdapterEnsureThreadError,
  ProviderAdapterForkThreadError,
  ProviderAdapterInterruptError,
  ProviderAdapterOpenSessionError,
  ProviderAdapterProtocolError,
  ProviderAdapterResumeThreadError,
  ProviderAdapterRuntimeRequestResponseError,
  ProviderAdapterSteerRunError,
  ProviderAdapterTurnStartError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2EnsureThreadInput,
  ProviderAdapterV2ForkThreadInput,
  ProviderAdapterV2InterruptInput,
  ProviderAdapterV2OpenSessionInput,
  ProviderAdapterV2RuntimeRequestResponseInput,
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2SteerClear,
  ProviderAdapterV2SteerInput,
  ProviderAdapterV2TurnInput,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import { type BridgeMutableState, type EmitEvent, publishSessionStatus } from "./types.ts";

interface BridgeThreadOpsCtx {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly openInput: ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly emit: EmitEvent;
  readonly state: BridgeMutableState;
  readonly openUnderlying: (
    threadId: ThreadId,
    resumeNativeId?: string,
  ) => Effect.Effect<AgentRuntimeSession, ProviderAdapterOpenSessionError>;
}

const makeEnsureThreadOp = (ctx: BridgeThreadOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.ensureThread")(function* (
    ensureInput: ProviderAdapterV2EnsureThreadInput,
  ) {
    const { driver, instanceId, openInput, idAllocator, emit, state, openUnderlying } = ctx;
    const existingNativeId = ensureInput.existingProviderThread?.nativeThreadRef?.nativeId;
    let session = state.currentRuntime!.session;
    const currentNative = yield* session.nativeSessionId;
    if (
      (existingNativeId && currentNative !== existingNativeId) ||
      ensureInput.forceNewNativeThread === true ||
      (state.activeThread !== null && ensureInput.existingProviderThread === undefined)
    ) {
      session = yield* openUnderlying(
        ensureInput.threadId,
        ensureInput.forceNewNativeThread ? undefined : (existingNativeId ?? undefined),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterEnsureThreadError({
              driver,
              threadId: ensureInput.threadId,
              cause,
            }),
        ),
      );
    }
    const nativeId = (yield* session.nativeSessionId) ?? openInput.providerSessionId;
    const t = yield* DateTime.now;
    state.activeThread = ensureInput.existingProviderThread
      ? {
          ...ensureInput.existingProviderThread,
          providerSessionId: openInput.providerSessionId,
          nativeThreadRef: { driver, nativeId, strength: "strong" },
          status: "idle",
          updatedAt: t,
        }
      : {
          id: idAllocator.derive.providerThread({
            driver,
            providerInstanceId: instanceId,
            nativeThreadId: nativeId,
          }),
          driver,
          providerInstanceId: instanceId,
          providerSessionId: openInput.providerSessionId,
          appThreadId: ensureInput.threadId,
          ownerNodeId: null,
          nativeThreadRef: { driver, nativeId, strength: "strong" },
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          pendingBackgroundTasks: [],
          createdAt: t,
          updatedAt: t,
        };
    yield* emit({ type: "provider_thread.updated", driver, providerThread: state.activeThread });
    return state.activeThread;
  });

const makeResumeThreadOp = (ctx: BridgeThreadOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.resumeThread")(function* (resumeInput: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly threadId?: ThreadId;
  }) {
    const { driver, openInput, emit, state, openUnderlying } = ctx;
    const nativeId = resumeInput.providerThread.nativeThreadRef?.nativeId;
    const session =
      nativeId && (yield* state.currentRuntime!.session.nativeSessionId) !== nativeId
        ? yield* openUnderlying(
            resumeInput.threadId ?? openInput.threadId,
            nativeId ?? undefined,
          ).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapterResumeThreadError({
                  driver,
                  providerSessionId: openInput.providerSessionId,
                  providerThreadId: resumeInput.providerThread.id,
                  cause,
                }),
            ),
          )
        : state.currentRuntime!.session;
    const resolvedNative =
      (yield* session.nativeSessionId) ?? nativeId ?? openInput.providerSessionId;
    state.activeThread = {
      ...resumeInput.providerThread,
      providerSessionId: openInput.providerSessionId,
      nativeThreadRef: { driver, nativeId: resolvedNative, strength: "strong" },
      status: "idle",
      updatedAt: yield* DateTime.now,
    };
    yield* emit({ type: "provider_thread.updated", driver, providerThread: state.activeThread });
    return state.activeThread;
  });

const makeForkThreadOp = (ctx: BridgeThreadOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.forkThread")(function* (
    forkInput: ProviderAdapterV2ForkThreadInput,
  ) {
    const { driver, instanceId, openInput, idAllocator, emit, state, openUnderlying } = ctx;
    const sourceSessionId = forkInput.sourceProviderThread.nativeThreadRef?.nativeId ?? undefined;
    const target = forkInput.providerTurnId
      ? forkInput.sourceProviderTurns?.find((turn) => turn.id === forkInput.providerTurnId)
      : undefined;
    const boundary = (forkInput.sourceProviderTurns ?? [])
      .filter(
        (turn) =>
          turn.ordinal > (target?.ordinal ?? 0) &&
          turn.nativeTurnRef !== null &&
          (sourceSessionId === undefined || turn.nativeThreadRef?.nativeId === sourceSessionId),
      )
      .sort((a, b) => a.ordinal - b.ordinal)[0];
    const boundaryEntryId =
      boundary?.nativeTurnRef?.strength === "strong"
        ? (boundary.nativeTurnRef.nativeId ?? undefined)
        : undefined;
    const targetEntryId =
      target?.nativeTurnRef?.strength === "strong"
        ? (target.nativeTurnRef.nativeId ?? undefined)
        : undefined;
    const strictNativeFork = "strictNativeFork" in forkInput && forkInput.strictNativeFork === true;
    const forkReq: AgentRuntimeForkInput = {
      ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
      ...(boundaryEntryId !== undefined ? { entryId: boundaryEntryId } : {}),
      ...(targetEntryId !== undefined ? { targetEntryId } : {}),
      ...(target?.completedAt
        ? { targetCompletedAtMs: DateTime.toEpochMillis(target.completedAt) }
        : {}),
      ...(strictNativeFork ? { strictBoundary: true } : {}),
    };
    const forked = yield* state.currentRuntime!.session.forkSession(forkReq).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterForkThreadError({
            driver,
            providerThreadId: forkInput.sourceProviderThread.id,
            cause,
          }),
      ),
    );
    const reopened = yield* openUnderlying(forkInput.targetThreadId, forked.sessionId).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterForkThreadError({
            driver,
            providerThreadId: forkInput.sourceProviderThread.id,
            cause,
          }),
      ),
    );
    const resolvedNative = (yield* reopened.nativeSessionId) ?? forked.sessionId;
    const t = yield* DateTime.now;
    const forkedThread: OrchestrationV2ProviderThread = {
      id: idAllocator.derive.providerThread({
        driver,
        providerInstanceId: instanceId,
        nativeThreadId: resolvedNative,
      }),
      driver,
      providerInstanceId: instanceId,
      providerSessionId: openInput.providerSessionId,
      appThreadId: forkInput.targetThreadId,
      ownerNodeId: forkInput.ownerNodeId ?? null,
      nativeThreadRef: { driver, nativeId: resolvedNative, strength: "strong" },
      nativeConversationHeadRef: forked.forkEntryId
        ? { driver, nativeId: forked.forkEntryId, strength: "strong" }
        : null,
      status: "idle",
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: {
        providerThreadId: forkInput.sourceProviderThread.id,
        ...(forkInput.providerTurnId ? { providerTurnId: forkInput.providerTurnId } : {}),
      },
      pendingBackgroundTasks: [],
      createdAt: t,
      updatedAt: t,
    };
    state.activeThread = forkedThread;
    yield* emit({ type: "provider_thread.updated", driver, providerThread: forkedThread });
    return forkedThread;
  });

export function makeBridgeThreadOps(ctx: BridgeThreadOpsCtx) {
  return {
    ensureThread: makeEnsureThreadOp(ctx),
    resumeThread: makeResumeThreadOp(ctx),
    forkThread: makeForkThreadOp(ctx),
  };
}

interface BridgeTurnOpsCtx {
  readonly driver: ProviderDriverKind;
  readonly openInput: ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly emit: EmitEvent;
  readonly state: BridgeMutableState;
}

const makeStartTurnOp = ({ driver, idAllocator, emit, state }: BridgeTurnOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.startTurn")(function* (turnInput: ProviderAdapterV2TurnInput) {
    const turnIdStr = idAllocator.derive.providerTurn({
      driver,
      nativeTurnId: `${turnInput.runId}:${turnInput.providerTurnOrdinal}`,
    });
    const t = yield* DateTime.now;
    const providerTurn: OrchestrationV2ProviderTurn = {
      id: turnIdStr,
      providerThreadId: turnInput.providerThread.id,
      nodeId: turnInput.rootNodeId,
      runAttemptId: turnInput.attemptId,
      nativeTurnRef: { driver, nativeId: turnIdStr, strength: "weak" },
      ...(turnInput.providerThread.nativeThreadRef === null
        ? {}
        : { nativeThreadRef: turnInput.providerThread.nativeThreadRef }),
      ordinal: PositiveInt.make(Math.max(1, turnInput.providerTurnOrdinal)),
      status: "running",
      startedAt: t,
      completedAt: null,
    };
    state.activeThread = turnInput.providerThread;
    state.activeTurn = {
      threadId: turnInput.threadId,
      runId: turnInput.runId,
      runOrdinal: turnInput.runOrdinal,
      attemptId: turnInput.attemptId,
      rootNodeId: turnInput.rootNodeId,
      providerThread: turnInput.providerThread,
      providerTurn,
      startedAt: t,
      toolItems: new Map(),
      contentItems: new Map(),
      requests: new Map(),
      nextItemOrdinal: 1,
    };
    yield* emit({
      type: "provider_turn.updated",
      driver,
      threadId: turnInput.threadId,
      providerTurn,
    });
    yield* state
      .currentRuntime!.session.startTurn({
        turnId: turnIdStr,
        prompt: turnInput.message.text,
        attachments: turnInput.message.attachments,
        modelSelection: turnInput.modelSelection,
        runtimeMode: turnInput.runtimePolicy.runtimeMode,
        interactionMode: turnInput.runtimePolicy.interactionMode,
        ...(turnInput.inlineContextLength !== undefined
          ? { inlineContextLength: turnInput.inlineContextLength }
          : {}),
        ...(turnInput.assembledContext ? { contextAssembly: turnInput.assembledContext } : {}),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterTurnStartError({
              driver,
              threadId: turnInput.threadId,
              providerThreadId: turnInput.providerThread.id,
              runId: turnInput.runId,
              cause,
            }),
        ),
      );
  });

const makeSteerAndInterruptOps = ({ driver, emit, state }: BridgeTurnOpsCtx) => ({
  steerTurn: (steerInput: ProviderAdapterV2SteerInput) =>
    state
      .currentRuntime!.session.steer({
        turnId: steerInput.providerTurnId,
        messageId: steerInput.message.messageId,
        prompt: steerInput.message.text,
        attachments: steerInput.message.attachments,
        mode: "steer",
        ...(steerInput.modelSelection ? { modelSelection: steerInput.modelSelection } : {}),
        ...(steerInput.assembledContext ? { contextAssembly: steerInput.assembledContext } : {}),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterSteerRunError({
              driver,
              providerThreadId: steerInput.providerThread.id,
              providerTurnId: steerInput.providerTurnId,
              cause,
            }),
        ),
        Effect.asVoid,
      ),
  interruptTurn: (i: ProviderAdapterV2InterruptInput) =>
    state
      .currentRuntime!.session.abort({
        turnId: i.providerTurnId,
        reason: i.requestRuntimeRestart ? "shutdown" : "interrupt",
        ...(i.interruptCommandId ? { commandId: i.interruptCommandId } : {}),
      })
      .pipe(
        Effect.tap(() =>
          i.requestRuntimeRestart
            ? DateTime.now.pipe(
                Effect.flatMap((ts) =>
                  publishSessionStatus(driver, state, emit, (c) => ({
                    ...c,
                    extensionStatuses: [],
                    status: "stopped",
                    updatedAt: ts,
                  })),
                ),
              )
            : Effect.void,
        ),
        Effect.map((res): ProviderAdapterV2SteerClear =>
          res && res.status === "cleared"
            ? {
                status: "cleared",
                unreadMessageIds: (res.unconsumedMessageIds ?? []).map((id) => MessageId.make(id)),
              }
            : { status: "unknown" },
        ),
        Effect.mapError(
          (cause) =>
            new ProviderAdapterInterruptError({
              driver,
              providerThreadId: i.providerThread.id,
              providerTurnId: i.providerTurnId,
              cause,
            }),
        ),
      ),
});

const makeRespondToRuntimeRequestOp = ({ driver, state }: BridgeTurnOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.respondToRuntimeRequest")(function* (
    respInput: ProviderAdapterV2RuntimeRequestResponseInput,
  ) {
    const entry = [...state.pendingRequests.entries()].find(
      ([, v]) => v.runtimeRequestId === respInput.requestId,
    );
    if (!entry) return;
    const decision =
      respInput.decision === "acceptAlways" || respInput.decision === "acceptForSession"
        ? "accept"
        : respInput.decision;
    yield* state
      .currentRuntime!.session.respondToInteraction({
        requestId: entry[0],
        method: entry[1].method,
        ...(decision ? { decision } : {}),
        ...(respInput.answers ? { answers: respInput.answers } : {}),
        ...(respInput.feedback ? { text: respInput.feedback } : {}),
        confirmed: decision === "accept",
        cancelled: decision === "cancel",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterRuntimeRequestResponseError({
              driver,
              requestId: respInput.requestId,
              cause,
            }),
        ),
      );
  });

const makeCompactThreadOp = ({ driver, idAllocator, emit, state }: BridgeTurnOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.compactThread")(function* (c: ProviderAdapterV2TurnInput) {
    const turnIdStr = idAllocator.derive.providerTurn({
      driver,
      nativeTurnId: `compact:${c.runId}:${c.providerTurnOrdinal}`,
    });
    const t = yield* DateTime.now;
    const providerTurn: OrchestrationV2ProviderTurn = {
      id: turnIdStr,
      providerThreadId: c.providerThread.id,
      nodeId: c.rootNodeId,
      runAttemptId: c.attemptId,
      nativeTurnRef: null,
      ordinal: PositiveInt.make(Math.max(1, c.providerTurnOrdinal)),
      status: "running",
      startedAt: t,
      completedAt: null,
    };
    state.activeThread = c.providerThread;
    state.activeTurn = {
      threadId: c.threadId,
      runId: c.runId,
      runOrdinal: c.runOrdinal,
      attemptId: c.attemptId,
      rootNodeId: c.rootNodeId,
      providerThread: c.providerThread,
      providerTurn,
      startedAt: t,
      toolItems: new Map(),
      contentItems: new Map(),
      requests: new Map(),
      nextItemOrdinal: 1,
    };
    yield* emit({ type: "provider_turn.updated", driver, threadId: c.threadId, providerTurn });
    const result = yield* state.currentRuntime!.session.compact().pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterTurnStartError({
            driver,
            threadId: c.threadId,
            providerThreadId: c.providerThread.id,
            runId: c.runId,
            cause,
          }),
      ),
    );
    yield* emit({
      type: "provider_turn.updated",
      driver,
      threadId: c.threadId,
      providerTurn: {
        ...providerTurn,
        status: "completed",
        completedAt: yield* DateTime.now,
        nativeTurnRef: result.firstKeptEntryId
          ? { driver, nativeId: result.firstKeptEntryId, strength: "strong" }
          : null,
      },
    });
    yield* emit({
      type: "turn.terminal",
      driver,
      providerThreadId: c.providerThread.id,
      providerTurnId: turnIdStr,
      runOrdinal: PositiveInt.make(Math.max(1, c.runOrdinal)),
      status: "completed",
      failure: null,
      threadDisposition: "reusable",
    });
    state.activeTurn = null;
  });

const makeObserveAndIdleCompactOps = ({ driver, openInput, state }: BridgeTurnOpsCtx) => ({
  observeExecution: Effect.suspend(() =>
    state.currentRuntime!.session.readTranscript({ includeSkills: true }).pipe(
      Effect.map((tr) => ({
        model: tr.activeModel ?? openInput.modelSelection.model,
        effort: tr.thinkingLevel ?? "",
        skills: tr.skills ?? [],
      })),
      Effect.mapError(
        (cause) =>
          new ProviderAdapterProtocolError({
            driver,
            detail: String(cause),
            cause,
          }),
      ),
    ),
  ),
  ...(driver === "pi"
    ? {
        compactIdle: (
          candidate: Parameters<NonNullable<ProviderAdapterV2SessionRuntime["compactIdle"]>>[0],
        ) =>
          state
            .currentRuntime!.session.compact({
              idleMaintenance: {
                sessionId: candidate.providerThread.nativeThreadRef?.nativeId ?? "",
                settledRunId: candidate.settledRunId,
                operationId: candidate.operationId,
                startDeadlineMs: candidate.startDeadlineMs,
              },
            })
            .pipe(
              Effect.map(
                (r) =>
                  r.outcome ?? {
                    status: "unknown" as const,
                    reason: "Pi did not confirm a maintenance compaction.",
                  },
              ),
              Effect.orElseSucceed(() => ({
                status: "unknown" as const,
                reason: "Maintenance compaction failed.",
              })),
            ),
      }
    : {}),
});

export function makeBridgeTurnOps(ctx: BridgeTurnOpsCtx) {
  return {
    startTurn: makeStartTurnOp(ctx),
    ...makeSteerAndInterruptOps(ctx),
    respondToRuntimeRequest: makeRespondToRuntimeRequestOp(ctx),
    compactThread: makeCompactThreadOp(ctx),
    ...makeObserveAndIdleCompactOps(ctx),
  };
}
