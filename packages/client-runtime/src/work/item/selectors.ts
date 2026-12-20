import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import { threadRequestAction } from "../../execution/interaction.ts";
import type { BindingId, ConversationId, WorkItemId } from "@exodus/contracts/protocol/identity";
import {
  deriveWorkDelegationRowL1,
  type WorkAttemptProjection,
  type WorkDelegationRowL1,
  type WorkDeliveryProjection,
  type WorkItemProjection,
} from "@exodus/contracts/work";

import type { DomainProjectionState } from "../../protocol/projection/projectionReducer.ts";

function compareWorkItems(left: WorkItemProjection, right: WorkItemProjection): number {
  return (
    left.createdAt.localeCompare(right.createdAt) || left.workItemId.localeCompare(right.workItemId)
  );
}

function compareDeliveries(left: WorkDeliveryProjection, right: WorkDeliveryProjection): number {
  return (
    left.publishedAt.localeCompare(right.publishedAt) ||
    left.deliveryId.localeCompare(right.deliveryId)
  );
}

export function selectWorkItemById(
  state: DomainProjectionState,
  workItemId: WorkItemId,
): WorkItemProjection | undefined {
  return state.workItems[workItemId];
}

export function selectWorkItemsByOriginConversation(
  state: DomainProjectionState,
  conversationId: ConversationId,
): ReadonlyArray<WorkItemProjection> {
  return Object.values(state.workItems)
    .filter((item) => item.origin.conversationId === conversationId)
    .sort(compareWorkItems);
}

export function selectWorkItemsByOriginBinding(
  state: DomainProjectionState,
  bindingId: BindingId,
): ReadonlyArray<WorkItemProjection> {
  return Object.values(state.workItems)
    .filter((item) => item.origin.bindingId === bindingId)
    .sort(compareWorkItems);
}

export function selectWorkAttemptsForItem(
  state: DomainProjectionState,
  workItemId: WorkItemId,
): ReadonlyArray<WorkAttemptProjection> {
  return Object.values(state.workAttempts)
    .filter((attempt) => attempt.workItemId === workItemId)
    .sort((left, right) => left.attemptOrdinal - right.attemptOrdinal);
}

export function selectCurrentWorkAttempt(
  state: DomainProjectionState,
  workItemId: WorkItemId,
): WorkAttemptProjection | null {
  const item = state.workItems[workItemId];
  if (item === undefined || item.currentAttemptId === null) return null;
  return state.workAttempts[item.currentAttemptId] ?? null;
}

export function selectWorkDeliveriesForItem(
  state: DomainProjectionState,
  workItemId: WorkItemId,
): ReadonlyArray<WorkDeliveryProjection> {
  return Object.values(state.workDeliveries)
    .filter((delivery) => delivery.workItemId === workItemId)
    .sort(compareDeliveries);
}

export function selectLatestWorkDeliveryForItem(
  state: DomainProjectionState,
  workItemId: WorkItemId,
): WorkDeliveryProjection | null {
  const item = state.workItems[workItemId];
  const deliveries = selectWorkDeliveriesForItem(state, workItemId);
  if (deliveries.length === 0) return null;

  if (item !== undefined && item.currentAttemptId !== null) {
    const currentAuthoritative = deliveries.filter(
      (delivery) =>
        delivery.attemptId === item.currentAttemptId && delivery.kind !== "archived_late_result",
    );
    if (currentAuthoritative.length > 0) {
      return currentAuthoritative[currentAuthoritative.length - 1]!;
    }
  }

  const authoritative = deliveries.filter((delivery) => delivery.kind !== "archived_late_result");
  if (authoritative.length > 0) {
    return authoritative[authoritative.length - 1]!;
  }
  return deliveries[deliveries.length - 1] ?? null;
}

export function isUiDelivered(
  delivery: Pick<WorkDeliveryProjection, "uiDeliveredAt"> | null | undefined,
): boolean {
  return delivery !== null && delivery !== undefined && delivery.uiDeliveredAt !== null;
}

export function isUserViewed(
  delivery: Pick<WorkDeliveryProjection, "userViewedAt"> | null | undefined,
): boolean {
  return delivery !== null && delivery !== undefined && delivery.userViewedAt !== null;
}

export function isObservedByParentRun(
  delivery: Pick<WorkDeliveryProjection, "observedByRunId" | "observedAt"> | null | undefined,
): boolean {
  return (
    delivery !== null &&
    delivery !== undefined &&
    delivery.observedByRunId !== null &&
    delivery.observedAt !== null
  );
}

export function workerRequestAction(
  workItem: WorkItemProjection,
  request: OrchestrationV2RuntimeRequest,
): "approval" | "question" | "bot_question" | null {
  if (workItem.status !== "running" && workItem.status !== "waiting") return null;
  const action = threadRequestAction(request);
  return action === "question" &&
    workItem.origin.initiator.kind === "bot" &&
    request.escalatedToUserAt == null
    ? "bot_question"
    : action;
}

export function selectWorkDelegationRowsL1(
  state: DomainProjectionState,
  options?: {
    readonly conversationId?: ConversationId;
    readonly bindingId?: BindingId;
    readonly threadDetailsByThreadId?: Readonly<
      Record<
        string,
        | {
            readonly runtimeRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest> | undefined;
          }
        | undefined
      >
    >;
  },
): ReadonlyArray<WorkDelegationRowL1> {
  const items = Object.values(state.workItems)
    .filter(
      (item) =>
        (options?.conversationId === undefined ||
          item.origin.conversationId === options.conversationId) &&
        (options?.bindingId === undefined || item.origin.bindingId === options.bindingId),
    )
    .sort(compareWorkItems);

  return items.map((workItem) => {
    const currentAttempt = selectCurrentWorkAttempt(state, workItem.workItemId);
    const latestDelivery = selectLatestWorkDeliveryForItem(state, workItem.workItemId);
    const requests = currentAttempt
      ? options?.threadDetailsByThreadId?.[currentAttempt.childThreadId]?.runtimeRequests
      : undefined;
    return deriveWorkDelegationRowL1({
      workItem,
      latestDelivery,
      hasPendingHumanRequest:
        requests?.some((request) => {
          const action = workerRequestAction(workItem, request);
          return action === "approval" || action === "question";
        }) ?? false,
    });
  });
}
