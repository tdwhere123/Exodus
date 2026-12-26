/**
 * Thread operation builders adapting `AgentRuntimeSession` into the
 * server execution-engine session runtime.
 */
import type { ExecutionProviderThread } from "@exodus/contracts/execution";
import {
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { AgentRuntimeSession } from "@exodus/provider-core/server/AgentRuntimeProtocol";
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
import type { BridgeMutableState } from "./types.ts";

interface BridgeThreadOpsCtx {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly openInput: ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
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
    const { driver, instanceId, openInput, idAllocator, state, openUnderlying } = ctx;
    const existingNativeId = ensureInput.existingProviderThread?.nativeThreadRef?.nativeId;
    const needsFreshSession =
      ensureInput.forceNewNativeThread === true ||
      (state.activeThreadId !== null && ensureInput.existingProviderThread === undefined);
    const session = needsFreshSession ? undefined : state.currentRuntime?.session;
    let currentNative = session ? yield* session.nativeSessionId : null;
    if (!session || (existingNativeId && currentNative !== existingNativeId)) {
      const opened = yield* openUnderlying(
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
      currentNative = yield* opened.nativeSessionId;
    }
    const nativeId = currentNative ?? openInput.providerSessionId;
    const t = yield* DateTime.now;
    const thread: ExecutionProviderThread = ensureInput.existingProviderThread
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
    state.activeThreadId = thread.id;
    return thread;
  });

const makeResumeThreadOp = (ctx: BridgeThreadOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.resumeThread")(function* (resumeInput: {
    readonly providerThread: ExecutionProviderThread;
    readonly threadId?: ThreadId;
  }) {
    const { driver, openInput, state, openUnderlying } = ctx;
    const nativeId = resumeInput.providerThread.nativeThreadRef?.nativeId;
    let currentNative = yield* state.currentRuntime!.session.nativeSessionId;
    if (nativeId && currentNative !== nativeId) {
      const opened = yield* openUnderlying(
        resumeInput.threadId ?? openInput.threadId,
        nativeId,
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
      );
      currentNative = yield* opened.nativeSessionId;
    }
    const resolvedNative = currentNative ?? nativeId ?? openInput.providerSessionId;
    const thread: ExecutionProviderThread = {
      ...resumeInput.providerThread,
      providerSessionId: openInput.providerSessionId,
      nativeThreadRef: { driver, nativeId: resolvedNative, strength: "strong" },
      status: "idle",
      updatedAt: yield* DateTime.now,
    };
    state.activeThreadId = thread.id;
    return thread;
  });

const makeForkThreadOp = (ctx: BridgeThreadOpsCtx) =>
  Effect.fn("AgentRuntimeBridge.forkThread")(function* (
    forkInput: ProviderAdapterV2ForkThreadInput,
  ) {
    const { driver, instanceId, openInput, state, openUnderlying } = ctx;
    const forkError = (cause: unknown) =>
      new ProviderAdapterForkThreadError({
        driver,
        providerThreadId: forkInput.sourceProviderThread.id,
        cause,
      });
    const forked = yield* state
      .currentRuntime!.session.forkSession(forkInput)
      .pipe(Effect.mapError(forkError));
    if (forked.cancelled) return yield* forkError("Native fork cancelled.");
    const reopened = yield* openUnderlying(forkInput.targetThreadId, forked.sessionId).pipe(
      Effect.mapError(forkError),
    );
    const resolvedNative = (yield* reopened.nativeSessionId) ?? forked.sessionId;
    const t = yield* DateTime.now;
    const forkedThread: ExecutionProviderThread = {
      // The projection reserved this row before Pi minted the native fork file.
      id: forkInput.targetProviderThreadId,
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
    state.activeThreadId = forkedThread.id;
    return forkedThread;
  });

export function makeBridgeThreadOps(ctx: BridgeThreadOpsCtx) {
  return {
    ensureThread: makeEnsureThreadOp(ctx),
    resumeThread: makeResumeThreadOp(ctx),
    forkThread: makeForkThreadOp(ctx),
  };
}
