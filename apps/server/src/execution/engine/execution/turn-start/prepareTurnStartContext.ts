import { projectComposerContextForProvider } from "@exodus/shared/composerContextReferences";
import {
  latestProviderTurnForAttempt,
  withMessageSenderNote,
  parseGoalCommand,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as ContextHandoffService from "../../continuity/ContextHandoffService.ts";
import { canForkBusySourceNatively, isActiveRun } from "../../policy/CommandPolicy.ts";
import * as ThreadForkService from "../../continuity/ThreadForkService.ts";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  handoffTokenCapConfig,
  historicalMessage,
} from "@exodus/provider-core/server/handoffBudget";
import {
  deliverContextHandoffs,
  isSlashCommandMessage,
} from "../../continuity/ContextHandoffDelivery.ts";
import { isProviderCommand, outputInstructions } from "../../policy/messages/runOutput.ts";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import {
  ContextHandoffBackgroundWorkError,
  makeProviderFailure,
} from "@exodus/provider-core/server/failure";
import {
  isRestartNoteContinuation,
  pendingRestartCancelledBackgroundWork,
  pendingStoppedDelegatedTasks,
  restartCancelledBackgroundWorkNote,
  stoppedDelegatedTasksNote,
} from "../../policy/messages/RestartBackgroundNote.ts";
import { nativeSessionMissesKeptTurns } from "../turnStartPreparation.ts";
import { makeHandoffContextForThread } from "../turnHandoffContext.ts";
import { ProviderTurnStartError, startFailureMessage } from "./turnStartTypes.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";
import type { makeTurnStartSettlement } from "./turnStartSettlement.ts";
import type { prepareTurnStartPermit } from "./turnStartPermit.ts";
import type { TurnStartInput } from "./turnStartTypes.ts";

export const prepareTurnStartContext = Effect.fnUntraced(function* ({
  eventSink,
  settleNativeFork,
  sql,
  contextHandoffService,
  idAllocator,
  projectionStore,
  providerSessions,
  turnItemPositions,
  runId,
  projection,
  snapshot,
  run,
  rootNode,
  attempt,
  providerThread,
  handoffs,
  incomingFork,
  nativeForkTransfer,
  providerMessage,
  settleStartFailure,
  providerSessionId,
  isCurrentAttemptInStatus,
  resolvedRuntimePolicy,
  opensFreshSession,
  session,
  input,
}: Pick<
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
    | "providerMessage"
  > &
  Pick<ReturnType<typeof makeTurnStartSettlement>, "settleStartFailure"> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof prepareTurnStartPermit>>>,
    | "providerSessionId"
    | "isCurrentAttemptInStatus"
    | "resolvedRuntimePolicy"
    | "opensFreshSession"
    | "session"
  > & { readonly input: TurnStartInput }) {
  const loadFromProvider = Effect.fn("ProviderTurnStartService.loadFromProvider")(function* (
    load: Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapter.ProviderAdapterV2Error>,
  ) {
    const loaded = yield* Effect.result(load);
    if (loaded._tag === "Success") return loaded.success;
    if (input.willRetry === true) {
      return yield* loaded.failure;
    }
    yield* settleStartFailure({
      signal: "provider-thread-load-failure",
      title: "Provider turn failed to start",
      error: loaded.failure,
    });
    return undefined;
  });
  let effectiveHandoffs = handoffs;
  let resumeFellBack = false;
  const messageText = withMessageSenderNote(
    providerMessage,
    projectComposerContextForProvider({
      text: providerMessage.text,
      records: providerMessage.context?.records ?? [],
    }),
  );
  const slashCommand = isSlashCommandMessage(providerMessage);
  const goalDriver = session.providerSession?.capabilities?.turns.supportsNativeGoals === true;
  const goalCommand = goalDriver && parseGoalCommand(providerMessage) !== null;
  // Part of the user text, so every way a turn starts carries it, after the user's own words.
  const userText =
    run.outputSchema === undefined || goalCommand || isProviderCommand(providerMessage)
      ? messageText
      : `${messageText}\n\n${outputInstructions(run.outputSchema)}`;
  // The provider turn marks cancellation work delivered; restart continuations use their own text or resume natively.
  const noteContinuation = isRestartNoteContinuation(
    run,
    projection.runs,
    projection.providerTurns,
    projection.attempts,
  );
  let compactionMessageIdSet: ReadonlySet<string> | undefined;
  const compactionMessageIds = () =>
    (compactionMessageIdSet ??= new Set(
      projection.messages.filter(isSlashCommandMessage).map((candidate) => candidate.id),
    ));
  const restartCancelledWork = pendingRestartCancelledBackgroundWork({
    runs: projection.runs,
    providerTurns: projection.providerTurns,
    compactionMessageIds,
    run,
    attempts: projection.attempts,
  });
  // The turn start context omits settled tasks, so read them only after a Stop disposed some.
  // A failed read fails the start: a turn that ran without the note would count as telling it.
  const stoppedRunIds = projection.runs
    .filter(
      (source) =>
        source.providerThreadId === run.providerThreadId &&
        source.delegatedCompletion?.disposition === "stopped",
    )
    .map((source) => source.id);
  const stoppedTasks =
    stoppedRunIds.length === 0 || compactionMessageIds().has(run.userMessageId)
      ? []
      : pendingStoppedDelegatedTasks({
          providerThreadId: run.providerThreadId,
          runs: projection.runs,
          providerTurns: projection.providerTurns,
          attempts: projection.attempts,
          compactionMessageIds: compactionMessageIds(),
          subagents: (yield* projectionStore.getThreadRecords(projection.thread.id, ["subagents"], {
            subagentRunIds: stoppedRunIds,
          })).subagents,
        });
  const restartNote = [
    restartCancelledWork.length === 0
      ? ""
      : restartCancelledBackgroundWorkNote(restartCancelledWork),
    stoppedTasks.length === 0 ? "" : stoppedDelegatedTasksNote(stoppedTasks),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  const tokenCap = yield* handoffTokenCapConfig.pipe(
    Effect.orElseSucceed(() => DEFAULT_HANDOFF_TOKEN_CAP),
  );
  const handoffContextForThread = makeHandoffContextForThread({
    projection,
    run,
    projectionStore,
    session,
    providerThread,
    cwd: resolvedRuntimePolicy.cwd,
    threadId: input.threadId,
    tokenCap,
    userText,
    restartNote,
    attachments: providerMessage.attachments,
  });
  const prepareRetryHandoff = Effect.fn("ProviderTurnStartService.prepareRetryHandoff")(function* (
    context: ReturnType<typeof handoffContextForThread>,
  ) {
    const { missedRunIds, coveredItemIds, missedRuns, acceptedAttempts } = context;
    const missedHistory =
      missedRunIds.size === 0
        ? []
        : (yield* projectionStore.getTurnStartHistory(input.threadId, [...missedRunIds])).filter(
            (item) => item.runId !== null && missedRunIds.has(item.runId),
          );
    const missedItems = missedHistory.filter(
      (item) => !coveredItemIds.has(item.id) && historicalMessage(item) !== null,
    );
    // The resume fallback summary already covers every earlier run in order. A
    // retry copy after it would rank older missed requests as the newest history.
    const handoffs =
      missedItems.length === 0 || resumeFellBack
        ? []
        : [
            yield* contextHandoffService.prepareProviderHandoff({
              threadId: projection.thread.id,
              targetRunId: run.id,
              transferId: null,
              fromProviderThreadIds: [providerThread.id],
              toProviderThreadId: providerThread.id,
              fromProviderInstanceId: run.providerInstanceId,
              toProviderInstanceId: run.providerInstanceId,
              coveredRunOrdinals: {
                from: missedRuns[0]!.ordinal,
                to: missedRuns.at(-1)!.ordinal,
              },
              strategy: "delta_since_target_last_seen",
              items: missedItems,
              runs: projection.runs,
              createdAt: yield* DateTime.now,
            }),
          ];
    // History delivery (inline or injected) is text only, so missed images ride on prompts
    // until a later run's is accepted. Slash command starts carry none. A missed run's
    // own accepted attempt predates its unsent steering input, so it does not count.
    const runsById = new Map(projection.runs.map((source) => [source.id, source]));
    const messagesById = new Map(projection.messages.map((message) => [message.id, message]));
    let lastPromptOrdinal = 0;
    for (const attempt of acceptedAttempts) {
      if (missedRunIds.has(attempt.runId)) continue;
      const source = runsById.get(attempt.runId);
      if (source === undefined) continue;
      const message = messagesById.get(source.userMessageId);
      if (message !== undefined && isSlashCommandMessage(message)) continue;
      lastPromptOrdinal = Math.max(lastPromptOrdinal, source.ordinal);
    }
    const attachments = missedHistory.flatMap((item) =>
      item.type === "user_message" &&
      item.runId !== null &&
      (runsById.get(item.runId)?.ordinal ?? 0) > lastPromptOrdinal
        ? item.attachments
        : [],
    );
    return { handoffs, attachments };
  });
  const prepareRecoveryHandoff = Effect.fn("ProviderTurnStartService.prepareRecoveryHandoff")(
    function* () {
      const transferId = yield* idAllocator.allocate.contextTransfer({
        sourceThreadId: projection.thread.id,
        targetThreadId: projection.thread.id,
        type: "provider_resume_fallback",
      });
      const createdAt = yield* DateTime.now;
      const history = yield* projectionStore.getTurnStartHistory(input.threadId);
      const boundary = contextBoundaryOrdinal({ runs: projection.runs, turnItems: history });
      const from = Math.max(1, boundary);
      const handoff = yield* contextHandoffService.prepareProviderHandoff({
        threadId: projection.thread.id,
        targetRunId: run.id,
        transferId,
        fromProviderThreadIds: [providerThread.id],
        toProviderThreadId: providerThread.id,
        fromProviderInstanceId: providerThread.providerInstanceId,
        toProviderInstanceId: run.providerInstanceId,
        coveredRunOrdinals: { from, to: Math.max(from, run.ordinal - 1) },
        strategy: "full_thread_summary",
        runs: projection.runs,
        items: [
          ...(boundary === 0
            ? yield* ContextHandoffService.readInheritedHandoffItems(
                projectionStore,
                projection.thread,
              )
            : []),
          ...history.filter((item) =>
            item.runId === null
              ? boundary === 0
              : projection.runs.some(
                  (source) =>
                    source.id === item.runId &&
                    source.ordinal >= boundary &&
                    source.ordinal < run.ordinal &&
                    source.status !== "rolled_back",
                ),
          ),
        ],
        createdAt,
      });
      return { handoff, transferId, createdAt };
    },
  );
  const recoveryHandoff = yield* Effect.cached(prepareRecoveryHandoff());
  const withRecoveryHandoff = (handoff: OrchestrationV2ContextHandoff) => {
    // Delivery ranks later handoffs as newer history. Pending handoffs from
    // earlier runs predate this summary; handoffs for this run (provider-switch
    // delta, merge-back) are newer and must stay last.
    return [
      ...effectiveHandoffs.filter((candidate) => candidate.targetRunId !== run.id),
      handoff,
      ...effectiveHandoffs.filter((candidate) => candidate.targetRunId === run.id),
    ];
  };
  let resumedRetryHandoff: Effect.Success<ReturnType<typeof prepareRetryHandoff>> | undefined;
  let resumedHandoffContext: ReturnType<typeof handoffContextForThread> | undefined;
  let portableForkFallback: OrchestrationV2ContextHandoff | undefined;
  let recoveryTurnItem: OrchestrationV2TurnItem | undefined;
  const loadedProviderThread = yield* Effect.gen(function* () {
    const strict =
      incomingFork === undefined
        ? null
        : yield* ThreadForkService.startStrictForkIfRequired({
            transfer: incomingFork,
            thread: projection.thread,
            run,
            session,
            projectionStore,
            sql,
            runtimePolicy: resolvedRuntimePolicy,
          });
    if (strict !== null) {
      if (strict._tag === "Success") {
        return strict.success;
      }
      // Persist the failed transfer and its binding invalidation in the same transaction.
      yield* settleStartFailure({
        signal: "strict-native-fork-failed",
        title: "Strict native Fork failed",
        error: strict.failure,
        message: strict.failure.message,
        ...(nativeForkTransfer === undefined ? {} : { forkTransfer: nativeForkTransfer }),
      }).pipe(settleNativeFork(run.threadId, true));
      return undefined;
    }
    if (nativeForkTransfer !== undefined) {
      let sourceProjection = yield* projectionStore.getThreadRecords(
        nativeForkTransfer.sourceThreadId,
        ["runs", "providerThreads", "attempts", "providerTurns"],
      );
      const sourceRun = sourceProjection.runs.find(
        (candidate) => candidate.id === nativeForkTransfer.sourcePoint.runId,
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
          runId,
          cause: `Native fork transfer ${nativeForkTransfer.id} has no source provider execution.`,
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
            session.providerSession.capabilities,
            sourceProviderTurn?.nativeTurnRef != null,
          ))
      ) {
        const forkInput = {
          sourceProviderThread,
          sourceProviderTurns: ThreadForkService.forkProviderTurns(sourceProjection),
          targetThreadId: projection.thread.id,
          modelSelection: run.modelSelection,
          runtimePolicy: resolvedRuntimePolicy,
          ...(sourceProviderTurn === undefined ? {} : { providerTurnId: sourceProviderTurn.id }),
        };
        const forked = yield* Effect.result(session.forkThread(forkInput));
        if (forked._tag === "Success") return forked.success;
        if (input.willRetry === true) return yield* forked.failure;
        if (!(yield* isCurrentAttemptInStatus("starting"))) return undefined;
        // Retries are spent (e.g. the source's native session is gone): start fresh with portable history.
        yield* Effect.logWarning("Starting a native fork in a fresh native session", {
          driver: session.driver,
          providerThreadId: providerThread.id,
          sourceProviderThreadId: sourceProviderThread.id,
          runId,
          errorTag: forked.failure._tag,
        });
        nativeForkFailure = makeProviderFailure({
          cause: forked.failure,
          message: startFailureMessage(forked.failure),
          class: "provider_error",
        }).message;
        sourceProjection = {
          ...sourceProjection,
          ...(yield* projectionStore.getThreadRecords(nativeForkTransfer.sourceThreadId, [
            "runs",
            "attempts",
          ])),
        };
      }
      const nativeForkFailed = nativeForkFailure !== undefined;
      const { handoff, createdAt } = yield* ThreadForkService.prepareLegacyForkHandoff({
        contextHandoffService,
        projectionStore,
        transfer: nativeForkTransfer,
        sourceProjection,
        sourceRun,
        sourceProviderThread,
        providerThread,
        run,
      });
      const loaded = yield* loadFromProvider(
        session.ensureThread({
          threadId: projection.thread.id,
          title: projection.thread.title,
          modelSelection: run.modelSelection,
          runtimePolicy: resolvedRuntimePolicy,
          providerSessionId,
          existingProviderThread: nativeForkFailed
            ? { ...providerThread, nativeThreadRef: null, forkedFrom: null }
            : { ...providerThread, forkedFrom: null },
          // The failed fork may have left the adapter's session half-switched.
          ...(nativeForkFailed ? { forceNewNativeThread: true } : {}),
        }),
      );
      if (loaded === undefined) return undefined;
      portableForkFallback = handoff;
      effectiveHandoffs = [handoff, ...effectiveHandoffs];
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
            type: "context-handoff.updated",
            threadId: projection.thread.id,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: createdAt,
            payload: handoff,
          },
          {
            id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
            type: "context-transfer.updated",
            threadId: projection.thread.id,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: createdAt,
            payload: {
              ...nativeForkTransfer,
              targetProviderInstanceId: run.providerInstanceId,
              status: "resolved_portable",
              resolution: { strategy: "portable_context", contextHandoffId: handoff.id },
              error: null,
              updatedAt: createdAt,
            },
          },
          ...(nativeForkFailure === undefined
            ? []
            : [
                {
                  id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                  type: "turn-item.updated" as const,
                  threadId: projection.thread.id,
                  runId: run.id,
                  providerInstanceId: run.providerInstanceId,
                  occurredAt: createdAt,
                  payload: ThreadForkService.legacyForkFallbackNotice({
                    id: idAllocator.derive.runSignalTurnItem({
                      runId,
                      signal: "native-fork-fallback",
                    }),
                    run,
                    rootNode,
                    providerThread,
                    createdAt,
                    turnItems: projection.turnItems,
                    nativeForkFailure,
                  }),
                },
              ]),
        ],
      });
      return loaded;
    }
    if (providerThread.nativeThreadRef === null) {
      // Pass the stored provider row for adoption; adapter-minted duplicates make activeProviderThreadId flap.
      return yield* loadFromProvider(
        session.ensureThread({
          threadId: projection.thread.id,
          title: projection.thread.title,
          modelSelection: run.modelSelection,
          runtimePolicy: resolvedRuntimePolicy,
          providerSessionId,
          existingProviderThread: providerThread,
        }),
      );
    }
    const uncertainDelivery = projection.contextHandoffs.some(
      (handoff) =>
        handoff.toProviderThreadId === providerThread.id &&
        handoff.delivery?.nativeThreadId === providerThread.nativeThreadRef?.nativeId &&
        handoff.delivery?.status === "pending",
    );
    // A fresh session would orphan background work still running on the native thread.
    const hasPendingWork = (thread: OrchestrationV2ProviderThread) =>
      session.hasPendingBackgroundWorkForThread?.(thread, { includeSubagents: true }) ??
      session.hasPendingBackgroundWork ??
      Effect.succeed(false);
    const failForPendingWork = loadFromProvider(
      Effect.fail(
        new ProviderAdapter.ProviderAdapterTurnStartError({
          driver: session.driver,
          threadId: projection.thread.id,
          providerThreadId: providerThread.id,
          runId,
          cause: new ContextHandoffBackgroundWorkError(),
        }),
      ),
    );
    // A provider that cannot truncate rolls back into a fresh native session holding none of the kept turns.
    const nativeSessionLacksKeptTurns =
      !session.providerSession.capabilities.checkpointing.providerCanRollbackConversation &&
      nativeSessionMissesKeptTurns(projection, providerThread, run);
    const resumed = yield* Effect.result(
      uncertainDelivery || nativeSessionLacksKeptTurns
        ? Effect.fail(
            new ProviderAdapter.ProviderAdapterTurnStartError({
              driver: session.driver,
              threadId: projection.thread.id,
              providerThreadId: providerThread.id,
              runId,
              cause: uncertainDelivery
                ? "Uncertain native history injection"
                : "Native session holds none of the kept conversation",
            }),
          )
        : session.resumeThread({
            providerThread,
            threadId: projection.thread.id,
            modelSelection: run.modelSelection,
            runtimePolicy: resolvedRuntimePolicy,
          }),
    );
    if (resumed._tag === "Success") {
      const context = handoffContextForThread(resumed.success);
      context.budget = yield* Effect.cached(context.budget);
      resumedHandoffContext = context;
      resumedRetryHandoff = yield* prepareRetryHandoff(context);
      const fits = yield* deliverContextHandoffs({
        handoffs: [...handoffs, ...resumedRetryHandoff.handoffs],
        providerThread: { ...resumed.success, id: providerThread.id },
        budget: context.budget,
        deferInline: slashCommand,
        requireSourceAuthorization: snapshot !== undefined,
        alreadyDeliveredItemIds: context.deliveredItemIds,
        persist: () => Effect.void,
      }).pipe(
        Effect.as(true),
        Effect.catchTags({ ContextHandoffBudgetError: () => Effect.succeed(false) }),
      );
      if (fits) return resumed.success;
      const freshThread = { ...resumed.success, nativeThreadRef: null };
      const freshContext = handoffContextForThread(freshThread);
      const { handoff } = yield* recoveryHandoff;
      const fitsFresh = yield* deliverContextHandoffs({
        handoffs: withRecoveryHandoff(handoff),
        providerThread: freshThread,
        budget: freshContext.budget,
        requireSourceAuthorization: snapshot !== undefined,
        alreadyDeliveredItemIds: freshContext.deliveredItemIds,
        persist: () => Effect.void,
      }).pipe(
        Effect.as(true),
        Effect.catchTags({ ContextHandoffBudgetError: () => Effect.succeed(false) }),
      );
      if (!fitsFresh) return resumed.success;
      if (yield* hasPendingWork(resumed.success)) return yield* failForPendingWork;
    }
    resumedHandoffContext = undefined;
    resumedRetryHandoff = undefined;
    if (!(yield* isCurrentAttemptInStatus("starting"))) return undefined;
    // Another client is still writing to the native thread, or the provider may have
    // resumed it without answering. A fresh session would split the conversation.
    if (resumed._tag === "Failure" && resumed.failure._tag === "ProviderAdapterThreadInUseError") {
      return yield* loadFromProvider(Effect.fail(resumed.failure));
    }

    yield* Effect.logWarning("Recovering provider context in a fresh native session", {
      driver: session.driver,
      providerThreadId: providerThread.id,
      runId,
      reason: uncertainDelivery
        ? "uncertain_history_delivery"
        : nativeSessionLacksKeptTurns
          ? "native_session_lacks_kept_turns"
          : resumed._tag === "Success"
            ? "handoff_budget_exhausted"
            : "resume_failed",
      errorTag: resumed._tag === "Failure" ? resumed.failure._tag : "ContextHandoffBudgetError",
    });
    const replacement = yield* loadFromProvider(
      session.ensureThread({
        threadId: projection.thread.id,
        title: projection.thread.title,
        modelSelection: run.modelSelection,
        runtimePolicy: resolvedRuntimePolicy,
        providerSessionId,
        // Clear the native ref to force a fresh session while preserving row identity.
        existingProviderThread: { ...providerThread, nativeThreadRef: null },
        // A fresh session that never loaded the broken history needs no replacement.
        ...(opensFreshSession && resumed._tag === "Failure" ? {} : { forceNewNativeThread: true }),
      }),
    );
    if (replacement === undefined) return undefined;
    if (
      replacement.nativeThreadRef?.nativeId != null &&
      replacement.nativeThreadRef.driver === providerThread.nativeThreadRef?.driver &&
      replacement.nativeThreadRef.nativeId === providerThread.nativeThreadRef.nativeId
    ) {
      // Never retried. Forget the load first, or the next turn would skip resume and start on
      // the reused session without this error or the recovery handoff.
      yield* providerSessions.forgetLoadedProviderThread({
        providerSessionId: session.providerSessionId,
        threadId: projection.thread.id,
        providerThread: replacement,
        modelSelection: run.modelSelection,
        runtimePolicy: resolvedRuntimePolicy,
      });
      yield* settleStartFailure({
        signal: "provider-thread-load-failure",
        title: "Provider turn failed to start",
        error: new ProviderAdapter.ProviderAdapterProtocolError({
          driver: session.driver,
          detail:
            "the provider returned its existing session when asked for a fresh one, so the conversation context could not be moved to a new session",
        }),
      });
      return undefined;
    }
    const { handoff, transferId, createdAt } = yield* recoveryHandoff;
    const previousRun = projection.runs.findLast(
      (candidate) =>
        candidate.providerThreadId === providerThread.id &&
        candidate.ordinal < run.ordinal &&
        candidate.startedAt !== null,
    );
    // Stable per run so a retried start reuses the reserved run-start position.
    const handoffTurnItemId = idAllocator.derive.runSignalTurnItem({
      runId,
      signal: "resume-fallback-handoff",
    });
    const handoffTurnItem: OrchestrationV2TurnItem = {
      id: handoffTurnItemId,
      threadId: projection.thread.id,
      runId,
      nodeId: rootNode.id,
      providerThreadId: providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      // The summary is delivered ahead of this run's own handoffs and message.
      ordinal: yield* turnItemPositions.allocate({
        threadId: projection.thread.id,
        turnItemId: handoffTurnItemId,
        runId,
        runOrdinal: run.ordinal,
        placement: "run_start",
      }),
      status: "completed",
      title: "Recovered context",
      startedAt: createdAt,
      completedAt: createdAt,
      updatedAt: createdAt,
      type: "handoff",
      contextHandoffId: handoff.id,
      fromProviderThreadIds: handoff.fromProviderThreadIds,
      toProviderThreadId: handoff.toProviderThreadId,
      fromProviderInstanceIds: [providerThread.providerInstanceId],
      toProviderInstanceId: run.providerInstanceId,
      fromModelSelections: previousRun === undefined ? [] : [previousRun.modelSelection],
      toModel: run.modelSelection.model,
      strategy: handoff.strategy,
      summary: handoff.summaryText,
    };
    const replacementWrite = yield* eventSink.writeIfRunCurrent({
      threadId: projection.thread.id,
      runId: run.id,
      activeAttemptId: attempt.id,
      expectedStatus: "starting",
      events: [
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "context-handoff.updated",
          threadId: projection.thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: createdAt,
          payload: handoff,
        },
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "context-transfer.updated",
          threadId: projection.thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: createdAt,
          payload: {
            id: transferId,
            type: "provider_handoff",
            sourceThreadId: projection.thread.id,
            targetThreadId: projection.thread.id,
            sourcePoint: { threadId: projection.thread.id },
            basePoint: null,
            sourceProviderInstanceId: providerThread.providerInstanceId,
            targetProviderInstanceId: run.providerInstanceId,
            targetRunId: run.id,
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
    effectiveHandoffs = withRecoveryHandoff(handoff);
    resumeFellBack = true;
    recoveryTurnItem = handoffTurnItem;
    return replacement;
  });
  if (loadedProviderThread === undefined) return;
  if (!(yield* isCurrentAttemptInStatus("starting"))) {
    return;
  }
  return {
    effectiveHandoffs,
    slashCommand,
    userText,
    noteContinuation,
    restartNote,
    handoffContextForThread,
    prepareRetryHandoff,
    resumedRetryHandoff,
    resumedHandoffContext,
    portableForkFallback,
    recoveryTurnItem,
    loadedProviderThread,
  };
});
