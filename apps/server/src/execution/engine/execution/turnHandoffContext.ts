import { modelSelectionsEqual } from "@exodus/shared/model";
import {
  isDeliveredProviderTurn,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as ContextHandoffService from "../continuity/ContextHandoffService.ts";
import {
  handoffBudget,
  attachmentTokenAllowance,
  estimateTextTokens,
  contextUsageForHandoff,
  historicalMessage,
  latestNativeContextUsage,
} from "@exodus/provider-core/server/handoffBudget";
import { isSlashCommandMessage } from "../continuity/ContextHandoffDelivery.ts";
import {
  ProviderAdapterTurnStartError,
  ProviderResumeUnsupportedError,
} from "../policy/runtime/providerRuntimeErrors.ts";
import {
  resumeTurnInput,
  type ProviderAdapterV2ResumeTurnInput,
  type ProviderAdapterV2SessionRuntime,
} from "../policy/runtime/providerRuntimeTypes.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";

type TurnStartProjection = Effect.Success<
  ReturnType<ProjectionStore.ProjectionStoreV2Shape["getTurnStartContext"]>
>;

export function pendingTurnHandoffs(projection: TurnStartProjection, run: OrchestrationV2Run) {
  // Older versions also stored subagent replies as history handoffs. Their
  // queued completion messages carry the results without a history budget.
  const subagentResultTransfers = new Set(
    projection.contextTransfers
      .filter((transfer) => transfer.type === "subagent_result")
      .map((transfer) => transfer.id),
  );
  const isPendingForRun = (handoff: OrchestrationV2ContextHandoff, anyProviderThread = false) =>
    handoff.status === "ready" &&
    (handoff.targetRunId === run.id ||
      ((anyProviderThread || handoff.toProviderThreadId === run.providerThreadId) &&
        projection.runs.some(
          (source) =>
            source.id === handoff.targetRunId &&
            // A settled delivery retires history of this thread: the session that took it
            // holds it, and a fresh session starts from a full summary of the thread. That
            // summary lacks another thread's history (a fork source, a merge-back).
            (((source.status === "failed" ||
              source.status === "interrupted" ||
              source.status === "cancelled") &&
              !(
                (handoff.delivery?.status === "injected" ||
                  handoff.delivery?.status === "inline") &&
                handoff.fromProviderThreadIds.length > 0 &&
                handoff.fromProviderThreadIds.every((id) =>
                  projection.providerThreads.some((candidate) => candidate.id === id),
                )
              )) ||
              (source.status === "completed" &&
                handoff.delivery === undefined &&
                // Slash command turns defer history to the next turn.
                projection.messages.some(
                  (message) =>
                    message.id === source.userMessageId && isSlashCommandMessage(message),
                ))),
        )));
  const isSideChatHandoff = (handoff: OrchestrationV2ContextHandoff) =>
    projection.thread.lineage.sideChat === true &&
    ContextHandoffService.isSideChatContextHandoff(handoff);
  const handoffs = projection.contextHandoffs.filter(
    (handoff) =>
      !isSideChatHandoff(handoff) &&
      (handoff.transferId == null || !subagentResultTransfers.has(handoff.transferId)) &&
      isPendingForRun(handoff),
  );
  // Carried forward until a provider turn accepts them, also after a provider switch. A fresh
  // session starts without them, and an unscheduled fresh run retires them. A schedule's fresh
  // run is a side conversation, so the thread's next turn still gets them.
  const carriedSideChatHandoffs = projection.contextHandoffs.filter(
    (handoff) =>
      isSideChatHandoff(handoff) &&
      handoff.delivery === undefined &&
      isPendingForRun(handoff, true),
  );
  const sideChatHandoff = run.freshContext === true ? undefined : carriedSideChatHandoffs[0];
  return { handoffs, sideChatHandoff, carriedSideChatHandoffs };
}

function handoffHistory(
  projection: TurnStartProjection,
  run: OrchestrationV2Run,
  providerThread: OrchestrationV2ProviderThread,
  loadedProviderThread: OrchestrationV2ProviderThread,
) {
  const settledHandoffs = projection.contextHandoffs.filter(
    (handoff) =>
      handoff.toProviderThreadId === providerThread.id &&
      handoff.delivery?.nativeThreadId === loadedProviderThread.nativeThreadRef?.nativeId &&
      handoff.delivery?.status !== "pending",
  );
  const deliveredItemIds = new Set(
    settledHandoffs.flatMap((handoff) => handoff.delivery?.itemIds ?? []),
  );
  const coveredItemIds = new Set([
    ...deliveredItemIds,
    ...settledHandoffs.flatMap((handoff) => handoff.delivery?.omittedItemIds ?? []),
  ]);
  const deliveredAttemptIds = new Set(
    projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const droppedAttemptIds = new Set(
    projection.providerTurns
      .filter((turn) => !isDeliveredProviderTurn(turn))
      .map((turn) => turn.runAttemptId),
  );
  const acceptedAttempts = projection.attempts.filter(
    (source) => source.providerThreadId === providerThread.id && deliveredAttemptIds.has(source.id),
  );
  const nativeInputRunIds = new Set(
    acceptedAttempts
      .filter(
        (source) =>
          source.nativeThreadId !== undefined &&
          source.nativeThreadId === loadedProviderThread.nativeThreadRef?.nativeId,
      )
      .map((source) => source.runId),
  );
  const legacyInputRunIds = new Set(
    acceptedAttempts
      .filter((source) => source.nativeThreadId === undefined)
      .map((source) => source.runId),
  );
  const legacyRecoveredRunIds = new Set(
    projection.runs
      .filter(
        (source) =>
          source.providerThreadId === providerThread.id &&
          settledHandoffs.some(
            (handoff) =>
              handoff.strategy === "full_thread_summary" &&
              handoff.fromProviderThreadIds.includes(providerThread.id) &&
              source.ordinal >= handoff.coveredRunOrdinals.from &&
              source.ordinal <= handoff.coveredRunOrdinals.to,
          ),
      )
      .map((source) => source.id),
  );
  const missedRuns = projection.runs.filter(
    (source) =>
      source.ordinal < run.ordinal &&
      source.providerThreadId === providerThread.id &&
      (source.status === "failed" ||
        source.status === "interrupted" ||
        (source.status === "cancelled" && droppedAttemptIds.has(source.activeAttemptId))) &&
      !deliveredAttemptIds.has(source.activeAttemptId),
  );
  const missedRunIds = new Set(missedRuns.map((source) => source.id));
  return {
    deliveredItemIds,
    coveredItemIds,
    acceptedAttempts,
    nativeInputRunIds,
    legacyInputRunIds,
    legacyRecoveredRunIds,
    missedRuns,
    missedRunIds,
  };
}

interface HandoffInputs {
  readonly projection: TurnStartProjection;
  readonly run: OrchestrationV2Run;
  readonly projectionStore: ProjectionStore.ProjectionStoreV2Shape;
  readonly session: ProviderAdapterV2SessionRuntime;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly cwd: string | null | undefined;
  readonly threadId: ThreadId;
  readonly tokenCap: number;
  readonly userText: string;
  readonly restartNote: string;
  readonly attachments: Parameters<typeof handoffBudget>[0]["attachments"];
}
export const makeHandoffContextForThread =
  ({
    projection,
    run,
    projectionStore,
    session,
    providerThread,
    cwd,
    threadId,
    tokenCap,
    userText,
    restartNote,
    attachments,
  }: HandoffInputs) =>
  (loadedProviderThread: OrchestrationV2ProviderThread) => {
    const measuredContext = latestNativeContextUsage(projection, providerThread);
    const previousSelection =
      measuredContext?.modelSelection ??
      projection.runs.findLast(
        (source) =>
          source.ordinal < run.ordinal &&
          source.startedAt !== null &&
          source.providerThreadId === providerThread.id,
      )?.modelSelection;
    const sameSelection =
      previousSelection === undefined ||
      modelSelectionsEqual(previousSelection, run.modelSelection);
    const sameNativeThread =
      loadedProviderThread.nativeThreadRef?.nativeId === providerThread.nativeThreadRef?.nativeId;
    const threadUsage = loadedProviderThread.contextUsage ?? providerThread.contextUsage;
    const previousUsage = measuredContext
      ? { ...threadUsage, ...measuredContext.usage }
      : threadUsage;
    const reuseTelemetry =
      sameSelection ||
      (previousSelection !== undefined &&
        session.canReuseContextUsage?.(previousSelection, run.modelSelection) === true);
    const knownModelWindow = session.getModelContextWindow?.(run.modelSelection, cwd);
    const handoffUsage = contextUsageForHandoff({
      sameNativeThread,
      sameSelection,
      reuseTelemetry,
      previousUsage,
      knownModelWindow,
    });
    const {
      deliveredItemIds,
      coveredItemIds,
      acceptedAttempts,
      nativeInputRunIds,
      legacyInputRunIds,
      legacyRecoveredRunIds,
      missedRuns,
      missedRunIds,
    } = handoffHistory(projection, run, providerThread, loadedProviderThread);
    // Row identity survives recovery; only accepted native input and delivered history occupy the new session.
    const nativeContextEstimate = Effect.gen(function* () {
      return sameNativeThread
        ? (yield* projectionStore.getTurnStartHistory(threadId)).reduce((sum, item) => {
            const acceptedNatively =
              item.providerThreadId === providerThread.id &&
              item.runId !== null &&
              (nativeInputRunIds.has(item.runId) ||
                (legacyInputRunIds.has(item.runId) &&
                  !coveredItemIds.has(item.id) &&
                  !legacyRecoveredRunIds.has(item.runId)));
            if (item.runId === run.id || (!acceptedNatively && !deliveredItemIds.has(item.id)))
              return sum;
            const historical = historicalMessage(item);
            const nativeAttachments =
              item.type === "user_message" && acceptedNatively
                ? attachmentTokenAllowance(item.attachments)
                : 0;
            return (
              sum +
              (historical === null ? 0 : estimateTextTokens(historical.text)) +
              nativeAttachments
            );
          }, 0)
        : 0;
    });
    const modelContextWindow =
      knownModelWindow ??
      (handoffUsage !== null || reuseTelemetry ? previousUsage?.maxTokens : undefined);
    const budgetProviderThread = {
      ...loadedProviderThread,
      contextUsage: handoffUsage,
    };
    return {
      sameNativeThread,
      handoffUsage,
      deliveredItemIds,
      coveredItemIds,
      acceptedAttempts,
      nativeInputRunIds,
      legacyInputRunIds,
      missedRuns,
      missedRunIds,
      budget: Effect.gen(function* () {
        return handoffBudget({
          tokenCap,
          modelContextWindow,
          userText: restartNote === "" ? userText : `${restartNote}\n\n${userText}`,
          attachments,
          providerThread: budgetProviderThread,
          nativeContextEstimate:
            budgetProviderThread.contextUsage?.usedTokens === undefined
              ? yield* nativeContextEstimate
              : 0,
        });
      }),
    };
  };

export const makeDeliverySession = (
  session: ProviderAdapterV2SessionRuntime,
  startWithHandoffs: (
    input: Parameters<ProviderAdapterV2SessionRuntime["startTurn"]>[0],
    compact?: boolean,
  ) => ReturnType<ProviderAdapterV2SessionRuntime["startTurn"]>,
) => {
  let deliver: typeof startWithHandoffs | undefined = startWithHandoffs;
  const start = (
    input: Parameters<ProviderAdapterV2SessionRuntime["startTurn"]>[0],
    compact = false,
  ) =>
    Effect.suspend(() => {
      if (deliver !== undefined) return deliver(input, compact);
      return compact && session.compactThread !== undefined
        ? session.compactThread(input)
        : session.startTurn(input);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          deliver = undefined;
        }),
      ),
    );
  return {
    ...session,
    startTurn: (input: Parameters<typeof session.startTurn>[0]) => start(input),
    // Pending context can prompt a resume, so even a session without native resume takes one.
    resumeTurn: (input: ProviderAdapterV2ResumeTurnInput) =>
      session.resumeTurn === undefined && deliver === undefined
        ? Effect.fail(
            new ProviderAdapterTurnStartError({
              driver: session.driver,
              threadId: input.threadId,
              providerThreadId: input.providerThread.id,
              runId: input.runId,
              cause: new ProviderResumeUnsupportedError({
                driver: session.driver,
                providerThreadId: input.providerThread.id,
              }),
            }),
          )
        : start(resumeTurnInput(input)),
    ...(session.compactThread === undefined
      ? {}
      : {
          compactThread: (input: Parameters<typeof session.startTurn>[0]) => start(input, true),
        }),
  };
};
