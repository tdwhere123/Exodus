import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { WorkHistoryRequest } from "@exodus/contracts/work";
import { useWorkHistory } from "~/domains/work/history/workHistoryQuery";

export function companionRecentWorkRequest(
  botId: BotId | null,
  mainConversationId: ConversationId | null,
): WorkHistoryRequest | null {
  return botId !== null && mainConversationId !== null
    ? {
        filter: {
          originConversationId: mainConversationId,
          responsibleBotId: botId,
          status: "completed",
        },
        order: "updated_time_desc",
        dispatcher: "all",
        limit: 3,
      }
    : null;
}

/** Recently completed is a precise owned-Main list, never the global projection's older Work. */
export function useCompanionRecentWork(
  host: EnvironmentId | null,
  botId: BotId | null,
  mainConversationId: ConversationId | null,
  state: DomainProjectionState,
) {
  const request = companionRecentWorkRequest(botId, mainConversationId);
  const query = useWorkHistory(
    host,
    request !== null,
    request ?? { order: "updated_time_desc", dispatcher: "all", limit: 3 },
    state,
  );
  const recentWork =
    query?.page?.items.map(({ workItem }) => ({
      id: workItem.workItemId,
      title: workItem.title ?? workItem.goal,
    })) ?? [];
  return {
    recentWork,
    recentWorkStatus:
      query?.phase === "error"
        ? ("error" as const)
        : query?.phase === "loading"
          ? ("loading" as const)
          : ("ready" as const),
    retryRecentWork: query?.canRetry ? query.retry : undefined,
  };
}
