import {
  latestProviderTurnForAttempt,
  type OrchestrationV2ProviderThread,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import { canForkBusySourceNatively } from "../../policy/CommandPolicy.ts";
import { isActiveRun } from "../../../kernel/queue/queueOrder.ts";
import * as ThreadForkService from "../../continuity/ThreadForkService.ts";
import { deliverContextHandoffs } from "../../continuity/ContextHandoffDelivery.ts";
import {
  type ProviderAdapterV2Error,
  ProviderAdapterProtocolError,
  ProviderAdapterTurnStartError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import {
  ContextHandoffBackgroundWorkError,
  makeProviderFailure,
} from "@exodus/provider-core/server/failure";
import { nativeSessionMissesKeptTurns } from "../turnStartPreparation.ts";
import { makeHandoffContextForThread } from "../turnHandoffContext.ts";
import { ProviderTurnStartError, startFailureMessage } from "./turnStartTypes.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";
import type { makeTurnStartSettlement } from "./turnStartSettlement.ts";
import type { prepareTurnStartPermit } from "./turnStartPermit.ts";
import type { TurnStartInput } from "./turnStartTypes.ts";
import {
  makePrepareRetryHandoff,
  makePrepareRecoveryHandoff,
  withRecoveryHandoff,
  type TurnStartLoadState,
} from "./prepareTurnStartHandoffs.ts";

export type TurnStartLoadArgs = Pick<
  Effect.Success<ReturnType<typeof captureTurnStartDependencies>>,
  | "eventSink"
  | "settleNativeFork"
  | "sql"
  | "contextHandoffService"
  | "idAllocator"
  | "projectionStore"
  | "providerSessions"
  | "turnItemPositions"
> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof freezeTurnStartInput>>>,
    | "runId"
    | "projection"
    | "snapshot"
    | "run"
    | "rootNode"
    | "attempt"
    | "providerThread"
    | "handoffs"
    | "incomingFork"
    | "nativeForkTransfer"
  > &
  Pick<ReturnType<typeof makeTurnStartSettlement>, "settleStartFailure"> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof prepareTurnStartPermit>>>,
    | "providerSessionId"
    | "isCurrentAttemptInStatus"
    | "resolvedRuntimePolicy"
    | "opensFreshSession"
    | "session"
  > & {
    readonly input: TurnStartInput;
    readonly slashCommand: boolean;
    readonly handoffContextForThread: ReturnType<typeof makeHandoffContextForThread>;
    readonly prepareRetryHandoff: ReturnType<typeof makePrepareRetryHandoff>;
    readonly recoveryHandoff: ReturnType<ReturnType<typeof makePrepareRecoveryHandoff>>;
    readonly state: TurnStartLoadState;
  };

type NativeForkFallback = {
  readonly sourceProjection: Parameters<
    typeof ThreadForkService.prepareLegacyForkHandoff
  >[0]["sourceProjection"];
  readonly sourceRun: Parameters<typeof ThreadForkService.prepareLegacyForkHandoff>[0]["sourceRun"];
  readonly sourceProviderThread: Parameters<
    typeof ThreadForkService.prepareLegacyForkHandoff
  >[0]["sourceProviderThread"];
  readonly nativeForkFailure: string | undefined;
};

const loadFromProvider = Effect.fn("ProviderTurnStartService.loadFromProvider")(function* (
  ctx: TurnStartLoadArgs,
  load: Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>,
) {
  const loaded = yield* Effect.result(load);
  if (loaded._tag === "Success") return loaded.success;
  if (ctx.input.willRetry === true) {
    return yield* loaded.failure;
  }
  yield* ctx.settleStartFailure({
    signal: "provider-thread-load-failure",
    title: "Provider turn failed to start",
    error: loaded.failure,
  });
  return undefined;
});

const startStrictNativeFork = Effect.fnUntraced(function* (ctx: TurnStartLoadArgs) {
  const strict =
    ctx.incomingFork === undefined
      ? null
      : yield* ThreadForkService.startStrictForkIfRequired({
          targetProviderThreadId: ctx.providerThread.id,
          transfer: ctx.incomingFork,
          thread: ctx.projection.thread,
          run: ctx.run,
          session: ctx.session,
          projectionStore: ctx.projectionStore,
          sql: ctx.sql,
          runtimePolicy: ctx.resolvedRuntimePolicy,
        });
  if (strict === null) return undefined;
  if (strict._tag === "Success") return strict.success;
  // Persist the failed transfer and its binding invalidation in the same transaction.
  yield* ctx
    .settleStartFailure({
      signal: "strict-native-fork-failed",
      title: "Strict native Fork failed",
      error: strict.failure,
      message: strict.failure.message,
      ...(ctx.nativeForkTransfer === undefined ? {} : { forkTransfer: ctx.nativeForkTransfer }),
    })
    .pipe(ctx.settleNativeFork(ctx.run.threadId, true));
  return null;
});

const attemptNativeFork = Effect.fnUntraced(function* (ctx: TurnStartLoadArgs) {
  const transfer = ctx.nativeForkTransfer!;
  let sourceProjection = yield* ctx.projectionStore.getThreadRecords(transfer.sourceThreadId, [
    "runs",
    "providerThreads",
    "attempts",
    "providerTurns",
  ]);
  const sourceRun = sourceProjection.runs.find(
    (candidate) => candidate.id === transfer.sourcePoint.runId,
  );
  const sourceProviderThread = sourceProjection.providerThreads.find(
    (candidate) => candidate.id === sourceRun?.providerThreadId,
  );
  const sourceAttempt = sourceProjection.attempts.find(
    (candidate) => candidate.id === sourceRun?.activeAttemptId,
  );
  const sourceProviderTurn =
    latestProviderTurnForAttempt(sourceProjection.providerTurns, sourceAttempt?.id) ??
    sourceProjection.providerTurns.find(
      (candidate) => candidate.id === sourceAttempt?.providerTurnId,
    );
  if (sourceRun === undefined || sourceProviderThread === undefined) {
    return yield* new ProviderTurnStartError({
      runId: ctx.runId,
      cause: `Native fork transfer ${transfer.id} has no source provider execution.`,
    });
  }
  // The source may have started a turn after dispatch planned this fork.
  const sourceBusy = sourceProjection.runs.some(
    (candidate) => candidate.ordinal > sourceRun.ordinal && isActiveRun(candidate),
  );
  let nativeForkFailure: string | undefined;
  if (
    (sourceRun.status === "completed" || sourceRun.status === "waiting") &&
    (!sourceBusy ||
      canForkBusySourceNatively(
        ctx.session.providerSession.capabilities,
        sourceProviderTurn?.nativeTurnRef != null,
      ))
  ) {
    const forkInput = {
      sourceProviderThread,
      sourceProviderTurns: ThreadForkService.forkProviderTurns(sourceProjection),
      targetThreadId: ctx.projection.thread.id,
      targetProviderThreadId: ctx.providerThread.id,
      modelSelection: ctx.run.modelSelection,
      runtimePolicy: ctx.resolvedRuntimePolicy,
      ...(sourceProviderTurn === undefined ? {} : { providerTurnId: sourceProviderTurn.id }),
    };
    const forked = yield* Effect.result(ctx.session.forkThread(forkInput));
    if (forked._tag === "Success") return forked.success;
    if (ctx.input.willRetry === true) return yield* forked.failure;
    if (!(yield* ctx.isCurrentAttemptInStatus("starting"))) return null;
    // Retries are spent (e.g. the source's native session is gone): start fresh with portable history.
    yield* Effect.logWarning("Starting a native fork in a fresh native session", {
      driver: ctx.session.driver,
      providerThreadId: ctx.providerThread.id,
      sourceProviderThreadId: sourceProviderThread.id,
      runId: ctx.runId,
      errorTag: forked.failure._tag,
    });
    nativeForkFailure = makeProviderFailure({
      cause: forked.failure,
      message: startFailureMessage(forked.failure),
      class: "provider_error",
    }).message;
    sourceProjection = {
      ...sourceProjection,
      ...(yield* ctx.projectionStore.getThreadRecords(transfer.sourceThreadId, [
        "runs",
        "attempts",
      ])),
    };
  }
  return {
    sourceProjection,
    sourceRun,
    sourceProviderThread,
    nativeForkFailure,
  } satisfies NativeForkFallback;
});

const fallbackPortableNativeFork = Effect.fnUntraced(function* (
  ctx: TurnStartLoadArgs,
  fallback: NativeForkFallback,
) {
  const nativeForkFailed = fallback.nativeForkFailure !== undefined;
  const { handoff, createdAt } = yield* ThreadForkService.prepareLegacyForkHandoff({
    contextHandoffService: ctx.contextHandoffService,
    projectionStore: ctx.projectionStore,
    transfer: ctx.nativeForkTransfer!,
    sourceProjection: fallback.sourceProjection,
    sourceRun: fallback.sourceRun,
    sourceProviderThread: fallback.sourceProviderThread,
    providerThread: ctx.providerThread,
    run: ctx.run,
  });
  const loaded = yield* loadFromProvider(
    ctx,
    ctx.session.ensureThread({
      threadId: ctx.projection.thread.id,
      title: ctx.projection.thread.title,
      modelSelection: ctx.run.modelSelection,
      runtimePolicy: ctx.resolvedRuntimePolicy,
      providerSessionId: ctx.providerSessionId,
      existingProviderThread: nativeForkFailed
        ? { ...ctx.providerThread, nativeThreadRef: null, forkedFrom: null }
        : { ...ctx.providerThread, forkedFrom: null },
      // The failed fork may have left the adapter's session half-switched.
      ...(nativeForkFailed ? { forceNewNativeThread: true } : {}),
    }),
  );
  if (loaded === undefined) return undefined;
  ctx.state.portableForkFallback = handoff;
  ctx.state.effectiveHandoffs = [handoff, ...ctx.state.effectiveHandoffs];
  yield* ctx.eventSink.write({
    events: [
      {
        id: yield* ctx.idAllocator.allocate.event({ threadId: ctx.projection.thread.id }),
        type: "context-handoff.updated",
        threadId: ctx.projection.thread.id,
        runId: ctx.run.id,
        providerInstanceId: ctx.run.providerInstanceId,
        occurredAt: createdAt,
        payload: handoff,
      },
      {
        id: yield* ctx.idAllocator.allocate.event({ threadId: ctx.projection.thread.id }),
        type: "context-transfer.updated",
        threadId: ctx.projection.thread.id,
        runId: ctx.run.id,
        providerInstanceId: ctx.run.providerInstanceId,
        occurredAt: createdAt,
        payload: {
          ...ctx.nativeForkTransfer!,
          targetProviderInstanceId: ctx.run.providerInstanceId,
          status: "resolved_portable",
          resolution: { strategy: "portable_context", contextHandoffId: handoff.id },
          error: null,
          updatedAt: createdAt,
        },
      },
      ...(fallback.nativeForkFailure === undefined
        ? []
        : [
            {
              id: yield* ctx.idAllocator.allocate.event({ threadId: ctx.projection.thread.id }),
              type: "turn-item.updated" as const,
              threadId: ctx.projection.thread.id,
              runId: ctx.run.id,
              providerInstanceId: ctx.run.providerInstanceId,
              occurredAt: createdAt,
              payload: ThreadForkService.legacyForkFallbackNotice({
                id: ctx.idAllocator.derive.runSignalTurnItem({
                  runId: ctx.runId,
                  signal: "native-fork-fallback",
                }),
                run: ctx.run,
                rootNode: ctx.rootNode,
                providerThread: ctx.providerThread,
                createdAt,
                turnItems: ctx.projection.turnItems,
                nativeForkFailure: fallback.nativeForkFailure,
              }),
            },
          ]),
    ],
  });
  return loaded;
});

const ensureFreshNativeThread = Effect.fnUntraced(function* (ctx: TurnStartLoadArgs) {
  // Pass the stored provider row for adoption; adapter-minted duplicates make activeProviderThreadId flap.
  return yield* loadFromProvider(
    ctx,
    ctx.session.ensureThread({
      threadId: ctx.projection.thread.id,
      title: ctx.projection.thread.title,
      modelSelection: ctx.run.modelSelection,
      runtimePolicy: ctx.resolvedRuntimePolicy,
      providerSessionId: ctx.providerSessionId,
      existingProviderThread: ctx.providerThread,
    }),
  );
});

type ResumeRecover = {
  readonly resumed:
    | { readonly _tag: "Success"; readonly success: OrchestrationV2ProviderThread }
    | { readonly _tag: "Failure"; readonly failure: ProviderAdapterV2Error };
  readonly uncertainDelivery: boolean;
  readonly nativeSessionLacksKeptTurns: boolean;
};

const tryResumeProviderThread = Effect.fnUntraced(function* (ctx: TurnStartLoadArgs) {
  const uncertainDelivery = ctx.projection.contextHandoffs.some(
    (handoff) =>
      handoff.toProviderThreadId === ctx.providerThread.id &&
      handoff.delivery?.nativeThreadId === ctx.providerThread.nativeThreadRef?.nativeId &&
      handoff.delivery?.status === "pending",
  );
  // A fresh session would orphan background work still running on the native thread.
  const hasPendingWork = (thread: OrchestrationV2ProviderThread) =>
    ctx.session.hasPendingBackgroundWorkForThread?.(thread, { includeSubagents: true }) ??
    ctx.session.hasPendingBackgroundWork ??
    Effect.succeed(false);
  const failForPendingWork = loadFromProvider(
    ctx,
    Effect.fail(
      new ProviderAdapterTurnStartError({
        driver: ctx.session.driver,
        threadId: ctx.projection.thread.id,
        providerThreadId: ctx.providerThread.id,
        runId: ctx.runId,
        cause: new ContextHandoffBackgroundWorkError(),
      }),
    ),
  );
  // A provider that cannot truncate rolls back into a fresh native session holding none of the kept turns.
  const nativeSessionLacksKeptTurns =
    !ctx.session.providerSession.capabilities.checkpointing.providerCanRollbackConversation &&
    nativeSessionMissesKeptTurns(ctx.projection, ctx.providerThread, ctx.run);
  const resumed = yield* Effect.result(
    uncertainDelivery || nativeSessionLacksKeptTurns
      ? Effect.fail(
          new ProviderAdapterTurnStartError({
            driver: ctx.session.driver,
            threadId: ctx.projection.thread.id,
            providerThreadId: ctx.providerThread.id,
            runId: ctx.runId,
            cause: uncertainDelivery
              ? "Uncertain history handoff delivery"
              : "Native session holds none of the kept conversation",
          }),
        )
      : ctx.session.resumeThread({
          providerThread: ctx.providerThread,
          threadId: ctx.projection.thread.id,
          modelSelection: ctx.run.modelSelection,
          runtimePolicy: ctx.resolvedRuntimePolicy,
        }),
  );
  if (resumed._tag === "Success") {
    const context = ctx.handoffContextForThread(resumed.success);
    context.budget = yield* Effect.cached(context.budget);
    ctx.state.resumedHandoffContext = context;
    ctx.state.resumedRetryHandoff = yield* ctx.prepareRetryHandoff(
      context,
      ctx.state.resumeFellBack,
    );
    const fits = yield* deliverContextHandoffs({
      handoffs: [...ctx.handoffs, ...ctx.state.resumedRetryHandoff.handoffs],
      providerThread: { ...resumed.success, id: ctx.providerThread.id },
      budget: context.budget,
      deferInline: ctx.slashCommand,
      requireSourceAuthorization: ctx.snapshot !== undefined,
      alreadyDeliveredItemIds: context.deliveredItemIds,
      persist: () => Effect.void,
    }).pipe(
      Effect.as(true),
      Effect.catchTags({ ContextHandoffBudgetError: () => Effect.succeed(false) }),
    );
    if (fits) return resumed.success;
    const freshThread = { ...resumed.success, nativeThreadRef: null };
    const freshContext = ctx.handoffContextForThread(freshThread);
    const { handoff } = yield* ctx.recoveryHandoff;
    const fitsFresh = yield* deliverContextHandoffs({
      handoffs: withRecoveryHandoff(ctx.state.effectiveHandoffs, ctx.run.id, handoff),
      providerThread: freshThread,
      budget: freshContext.budget,
      requireSourceAuthorization: ctx.snapshot !== undefined,
      alreadyDeliveredItemIds: freshContext.deliveredItemIds,
      persist: () => Effect.void,
    }).pipe(
      Effect.as(true),
      Effect.catchTags({ ContextHandoffBudgetError: () => Effect.succeed(false) }),
    );
    if (!fitsFresh) return resumed.success;
    if (yield* hasPendingWork(resumed.success)) return yield* failForPendingWork;
  }
  return { resumed, uncertainDelivery, nativeSessionLacksKeptTurns } satisfies ResumeRecover;
});

const replaceBrokenNativeSession = Effect.fnUntraced(function* (
  ctx: TurnStartLoadArgs,
  recover: ResumeRecover,
) {
  ctx.state.resumedHandoffContext = undefined;
  ctx.state.resumedRetryHandoff = undefined;
  if (!(yield* ctx.isCurrentAttemptInStatus("starting"))) return undefined;
  // Another client is still writing to the native thread, or the provider may have
  // resumed it without answering. A fresh session would split the conversation.
  if (
    recover.resumed._tag === "Failure" &&
    recover.resumed.failure._tag === "ProviderAdapterThreadInUseError"
  ) {
    return yield* loadFromProvider(ctx, Effect.fail(recover.resumed.failure));
  }

  yield* Effect.logWarning("Recovering provider context in a fresh native session", {
    driver: ctx.session.driver,
    providerThreadId: ctx.providerThread.id,
    runId: ctx.runId,
    reason: recover.uncertainDelivery
      ? "uncertain_history_delivery"
      : recover.nativeSessionLacksKeptTurns
        ? "native_session_lacks_kept_turns"
        : recover.resumed._tag === "Success"
          ? "handoff_budget_exhausted"
          : "resume_failed",
    errorTag:
      recover.resumed._tag === "Failure"
        ? recover.resumed.failure._tag
        : "ContextHandoffBudgetError",
  });
  const replacement = yield* loadFromProvider(
    ctx,
    ctx.session.ensureThread({
      threadId: ctx.projection.thread.id,
      title: ctx.projection.thread.title,
      modelSelection: ctx.run.modelSelection,
      runtimePolicy: ctx.resolvedRuntimePolicy,
      providerSessionId: ctx.providerSessionId,
      // Clear the native ref to force a fresh session while preserving row identity.
      existingProviderThread: { ...ctx.providerThread, nativeThreadRef: null },
      // A fresh session that never loaded the broken history needs no replacement.
      ...(ctx.opensFreshSession && recover.resumed._tag === "Failure"
        ? {}
        : { forceNewNativeThread: true }),
    }),
  );
  if (replacement === undefined) return undefined;
  if (
    replacement.nativeThreadRef?.nativeId != null &&
    replacement.nativeThreadRef.driver === ctx.providerThread.nativeThreadRef?.driver &&
    replacement.nativeThreadRef.nativeId === ctx.providerThread.nativeThreadRef.nativeId
  ) {
    // Never retried. Forget the load first, or the next turn would skip resume and start on
    // the reused session without this error or the recovery handoff.
    yield* ctx.providerSessions.forgetLoadedProviderThread({
      providerSessionId: ctx.session.providerSessionId,
      threadId: ctx.projection.thread.id,
      providerThread: replacement,
      modelSelection: ctx.run.modelSelection,
      runtimePolicy: ctx.resolvedRuntimePolicy,
    });
    yield* ctx.settleStartFailure({
      signal: "provider-thread-load-failure",
      title: "Provider turn failed to start",
      error: new ProviderAdapterProtocolError({
        driver: ctx.session.driver,
        detail:
          "the provider returned its existing session when asked for a fresh one, so the conversation context could not be moved to a new session",
      }),
    });
    return undefined;
  }
  return replacement;
});

const persistRecoveryHandoff = Effect.fnUntraced(function* (
  ctx: TurnStartLoadArgs,
  replacement: OrchestrationV2ProviderThread,
) {
  const { handoff, transferId, createdAt } = yield* ctx.recoveryHandoff;
  const previousRun = ctx.projection.runs.findLast(
    (candidate) =>
      candidate.providerThreadId === ctx.providerThread.id &&
      candidate.ordinal < ctx.run.ordinal &&
      candidate.startedAt !== null,
  );
  // Stable per run so a retried start reuses the reserved run-start position.
  const handoffTurnItemId = ctx.idAllocator.derive.runSignalTurnItem({
    runId: ctx.runId,
    signal: "resume-fallback-handoff",
  });
  const handoffTurnItem = {
    id: handoffTurnItemId,
    threadId: ctx.projection.thread.id,
    runId: ctx.runId,
    nodeId: ctx.rootNode.id,
    providerThreadId: ctx.providerThread.id,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    // The summary is delivered ahead of this run's own handoffs and message.
    ordinal: yield* ctx.turnItemPositions.allocate({
      threadId: ctx.projection.thread.id,
      turnItemId: handoffTurnItemId,
      runId: ctx.runId,
      runOrdinal: ctx.run.ordinal,
      placement: "run_start",
    }),
    status: "completed" as const,
    title: "Recovered context",
    startedAt: createdAt,
    completedAt: createdAt,
    updatedAt: createdAt,
    type: "handoff" as const,
    contextHandoffId: handoff.id,
    fromProviderThreadIds: handoff.fromProviderThreadIds,
    toProviderThreadId: handoff.toProviderThreadId,
    fromProviderInstanceIds: [ctx.providerThread.providerInstanceId],
    toProviderInstanceId: ctx.run.providerInstanceId,
    fromModelSelections: previousRun === undefined ? [] : [previousRun.modelSelection],
    toModel: ctx.run.modelSelection.model,
    strategy: handoff.strategy,
    summary: handoff.summaryText,
  };
  const replacementWrite = yield* ctx.eventSink.writeIfRunCurrent({
    threadId: ctx.projection.thread.id,
    runId: ctx.run.id,
    activeAttemptId: ctx.attempt.id,
    expectedStatus: "starting",
    events: [
      {
        id: yield* ctx.idAllocator.allocate.event({ threadId: ctx.projection.thread.id }),
        type: "context-handoff.updated",
        threadId: ctx.projection.thread.id,
        runId: ctx.run.id,
        providerInstanceId: ctx.run.providerInstanceId,
        occurredAt: createdAt,
        payload: handoff,
      },
      {
        id: yield* ctx.idAllocator.allocate.event({ threadId: ctx.projection.thread.id }),
        type: "context-transfer.updated",
        threadId: ctx.projection.thread.id,
        runId: ctx.run.id,
        providerInstanceId: ctx.run.providerInstanceId,
        occurredAt: createdAt,
        payload: {
          id: transferId,
          type: "provider_handoff",
          sourceThreadId: ctx.projection.thread.id,
          targetThreadId: ctx.projection.thread.id,
          sourcePoint: { threadId: ctx.projection.thread.id },
          basePoint: null,
          sourceProviderInstanceId: ctx.providerThread.providerInstanceId,
          targetProviderInstanceId: ctx.run.providerInstanceId,
          targetRunId: ctx.run.id,
          status: "resolved_portable",
          resolution: { strategy: "portable_context", contextHandoffId: handoff.id },
          createdBy: "system",
          error: null,
          createdAt,
          updatedAt: createdAt,
          consumedAt: null,
        },
      },
    ],
  });
  if (!replacementWrite.committed) return undefined;
  ctx.state.effectiveHandoffs = withRecoveryHandoff(
    ctx.state.effectiveHandoffs,
    ctx.run.id,
    handoff,
  );
  ctx.state.resumeFellBack = true;
  ctx.state.recoveryTurnItem = handoffTurnItem;
  return replacement;
});

export const loadTurnStartProviderThread = Effect.fnUntraced(function* (ctx: TurnStartLoadArgs) {
  const strict = yield* startStrictNativeFork(ctx);
  if (strict !== undefined) return strict === null ? undefined : strict;
  if (ctx.nativeForkTransfer !== undefined) {
    const attempted = yield* attemptNativeFork(ctx);
    if (attempted === null || attempted === undefined) return undefined;
    if (!("sourceProjection" in attempted)) return attempted;
    return yield* fallbackPortableNativeFork(ctx, attempted);
  }
  if (ctx.providerThread.nativeThreadRef === null) {
    return yield* ensureFreshNativeThread(ctx);
  }
  const resumed = yield* tryResumeProviderThread(ctx);
  if (resumed === undefined || !("resumed" in resumed)) return resumed;
  const replacement = yield* replaceBrokenNativeSession(ctx, resumed);
  if (replacement === undefined) return undefined;
  return yield* persistRecoveryHandoff(ctx, replacement);
});
