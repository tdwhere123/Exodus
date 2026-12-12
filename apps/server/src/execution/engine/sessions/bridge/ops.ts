/**
 * Thread operation builders adapting `AgentRuntimeSession` into the
 * server execution-engine session runtime.
 */
import type { OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import {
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
  ProviderAdapterOpenSessionError,
  ProviderAdapterResumeThreadError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2EnsureThreadInput,
  ProviderAdapterV2ForkThreadInput,
  ProviderAdapterV2OpenSessionInput,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import type { BridgeMutableState, EmitEvent } from "./types.ts";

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
    let session = state.currentRuntime?.session;
    const currentNative = session ? yield* session.nativeSessionId : null;
    if (
      !session ||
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
