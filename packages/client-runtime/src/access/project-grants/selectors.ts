import type {
  ProjectGrantRequest,
  ProjectGrantRequestStatus,
  ProjectGrantRequestTargetKind,
} from "@exodus/contracts/access";
import type {
  BotId,
  ConversationId,
  ProjectGrantRequestId,
  ProjectId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";

export interface ProjectGrantRequestSelectorState {
  readonly projectGrantRequests: Readonly<Record<string, ProjectGrantRequest>>;
}

export interface ProjectGrantRequestFilter {
  readonly botId?: BotId;
  readonly projectId?: ProjectId;
  readonly targetKind?: ProjectGrantRequestTargetKind;
  readonly conversationId?: ConversationId;
  readonly workItemId?: WorkItemId;
  readonly status?: ProjectGrantRequestStatus;
}

export function selectProjectGrantRequest(
  state: ProjectGrantRequestSelectorState,
  requestId: ProjectGrantRequestId,
): ProjectGrantRequest | null {
  return state.projectGrantRequests[requestId] ?? null;
}

export function selectPendingProjectGrantRequests(
  state: ProjectGrantRequestSelectorState,
  filter?: Omit<ProjectGrantRequestFilter, "status">,
): ReadonlyArray<ProjectGrantRequest> {
  return Object.values(state.projectGrantRequests)
    .filter(
      (request) =>
        request.status === "pending" &&
        (filter?.botId === undefined || request.botId === filter.botId) &&
        (filter?.projectId === undefined || request.projectId === filter.projectId) &&
        (filter?.targetKind === undefined || request.targetKind === filter.targetKind) &&
        (filter?.conversationId === undefined ||
          request.conversationId === filter.conversationId) &&
        (filter?.workItemId === undefined || request.workItemId === filter.workItemId),
    )
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.requestId.localeCompare(right.requestId),
    );
}

export function selectPendingProjectGrantRequestForWorkItem(
  state: ProjectGrantRequestSelectorState,
  workItemId: WorkItemId,
): ProjectGrantRequest | null {
  return selectPendingProjectGrantRequests(state, { workItemId })[0] ?? null;
}

export function selectPendingProjectGrantRequestForMainSwitch(
  state: ProjectGrantRequestSelectorState,
  botId: BotId,
  projectId: ProjectId,
  conversationId?: ConversationId,
): ProjectGrantRequest | null {
  return (
    selectPendingProjectGrantRequests(state, {
      targetKind: "main_project_switch",
      botId,
      projectId,
      ...(conversationId === undefined ? {} : { conversationId }),
    })[0] ?? null
  );
}
