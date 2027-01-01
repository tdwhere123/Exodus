import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";

import { useEnvironmentScope } from "~/environments/access";
import { useWorkHistory } from "~/domains/work/history/workHistoryQuery";
import { mergeMobileArtifactWorkItems } from "../mobileProjections";
import type { MobileArtifactHistoryView } from "../mobileState";

export function useMobileArtifactHistory(input: {
  readonly environmentId: EnvironmentId | null;
  readonly conversationId: ConversationId | null;
  readonly visible: boolean;
  readonly ready: boolean;
  readonly failed: boolean;
  readonly state: DomainProjectionState;
}) {
  const canRead = useEnvironmentScope(input.environmentId, AuthOrchestrationReadScope);
  const enabled = input.visible && input.ready && input.conversationId !== null;
  const history = useWorkHistory(
    input.environmentId,
    enabled,
    {
      ...(input.conversationId ? { filter: { originConversationId: input.conversationId } } : {}),
      dispatcher: "all",
      order: "updated_desc",
      limit: 20,
    },
    input.state,
  );
  const view: MobileArtifactHistoryView | undefined = history
    ? {
        phase: history.phase,
        hasMore: history.page?.nextCursor != null,
        canRetry: history.canRetry,
        loadMore: history.loadMore,
        retry: history.retry,
      }
    : input.visible && input.conversationId !== null
      ? {
          phase: input.failed ? "error" : "loading",
          hasMore: false,
          canRetry: false,
          loadMore: () => {},
          retry: () => {},
        }
      : undefined;
  return {
    workItems: mergeMobileArtifactWorkItems(
      input.conversationId,
      input.ready && canRead ? Object.values(input.state.workItems) : [],
      history?.page?.items.map((item) => item.workItem) ?? [],
    ),
    view,
  };
}
