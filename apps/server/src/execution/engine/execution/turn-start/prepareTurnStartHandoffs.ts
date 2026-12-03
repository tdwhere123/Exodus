import {
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { contextBoundaryOrdinal } from "../../policy/messages/contextBoundary.ts";
import { historicalMessage } from "@exodus/provider-core/server/handoffBudget";
import * as ContextHandoffService from "../../continuity/ContextHandoffService.ts";
import { isSlashCommandMessage } from "../../continuity/ContextHandoffDelivery.ts";
import { makeHandoffContextForThread } from "../turnHandoffContext.ts";
import type { captureTurnStartDependencies } from "./turnStartDependencies.ts";
import type { freezeTurnStartInput } from "./freezeTurnStartInput.ts";

export const withRecoveryHandoff = (
  effectiveHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff>,
  runId: RunId,
  handoff: OrchestrationV2ContextHandoff,
) => {
  // Delivery ranks later handoffs as newer history. Pending handoffs from
  // earlier runs predate this summary; handoffs for this run (provider-switch
  // delta, merge-back) are newer and must stay last.
  return [
    ...effectiveHandoffs.filter((candidate) => candidate.targetRunId !== runId),
    handoff,
    ...effectiveHandoffs.filter((candidate) => candidate.targetRunId === runId),
  ];
};

export const makePrepareRetryHandoff = ({
  projectionStore,
  contextHandoffService,
  projection,
  run,
  providerThread,
  threadId,
}: Pick<
  Effect.Success<ReturnType<typeof captureTurnStartDependencies>>,
  "projectionStore" | "contextHandoffService"
> &
  Pick<
    NonNullable<Effect.Success<ReturnType<typeof freezeTurnStartInput>>>,
    "projection" | "run" | "providerThread"
  > & { readonly threadId: ThreadId }) =>
  Effect.fn("ProviderTurnStartService.prepareRetryHandoff")(function* (
    context: ReturnType<ReturnType<typeof makeHandoffContextForThread>>,
    resumeFellBack: boolean,
  ) {
    const { missedRunIds, coveredItemIds, missedRuns, acceptedAttempts } = context;
    const missedHistory =
      missedRunIds.size === 0
        ? []
        : (yield* projectionStore.getTurnStartHistory(threadId, [...missedRunIds])).filter(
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

export const makePrepareRecoveryHandoff = ({
  idAllocator,
  projectionStore,
  contextHandoffService,
  projection,
  run,
  providerThread,
  threadId,
}: Pick<
  Effect.Success<ReturnType<typeof captureTurnStartDependencies>>,
  "idAllocator" | "projectionStore" | "contextHandoffService"
> & {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">;
  readonly run: Pick<OrchestrationV2Run, "id" | "ordinal" | "providerInstanceId">;
  readonly providerThread: NonNullable<
    Effect.Success<ReturnType<typeof freezeTurnStartInput>>
  >["providerThread"];
  readonly threadId: ThreadId;
}) =>
  Effect.fn("ProviderTurnStartService.prepareRecoveryHandoff")(function* () {
    const transferId = yield* idAllocator.allocate.contextTransfer({
      sourceThreadId: projection.thread.id,
      targetThreadId: projection.thread.id,
      type: "provider_resume_fallback",
    });
    const createdAt = yield* DateTime.now;
    const history = yield* projectionStore.getTurnStartHistory(threadId);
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
  });

export type TurnStartLoadState = {
  effectiveHandoffs: OrchestrationV2ContextHandoff[];
  resumeFellBack: boolean;
  resumedRetryHandoff:
    | Effect.Success<ReturnType<ReturnType<typeof makePrepareRetryHandoff>>>
    | undefined;
  resumedHandoffContext: ReturnType<ReturnType<typeof makeHandoffContextForThread>> | undefined;
  portableForkFallback: OrchestrationV2ContextHandoff | undefined;
  recoveryTurnItem: OrchestrationV2TurnItem | undefined;
};
