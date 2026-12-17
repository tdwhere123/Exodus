import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import * as DateTime from "effect/DateTime";
import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import type {
  ProjectId,
  ThreadId,
  BotId,
  AutomationReportId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectGrantRequestId,
  RuntimeRequestId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  InboxNotificationReference,
  ObservationDelivery,
} from "@exodus/contracts/observation";
import type { ResourceRef, ResourceRefOf } from "@exodus/contracts/protocol/resource-ref";
import type { WorkWaitingReason } from "@exodus/contracts/work";
import type { WorkflowQuestion } from "@exodus/contracts/workflow";
import { readWorkflowQuestion } from "../../workflow/run/workflows.ts";

import { selectPendingProjectGrantRequests } from "../../access/project-grants/selectors.ts";
import { buildObservationNotificationFeed } from "../../observation/awareness/feeds.ts";
import {
  selectAwaitingApprovalRules,
  selectObservationDeliveriesByChannel,
  selectSubscriptionsWithHistoryGap,
} from "../../observation/truth/selectors.ts";
import {
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "../../observation/truth/state.ts";
import {
  selectThreadBindingIndex,
  type ThreadBindingContext,
} from "../../protocol/projection/projection.ts";
import type { DomainProjectionState } from "../../protocol/projection/projectionReducer.ts";

export interface ThreadAttentionInput {
  readonly id: ThreadId;
  readonly title?: string;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly pendingUserInputAt?: string | null;
  readonly pendingSubagentRequest?: unknown | null;
  readonly runtimeRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  readonly updatedAt: string;
  readonly runtime?: {
    readonly status: string;
    readonly activeRunId: string | null;
    readonly lastError?: string | null;
  } | null;
  readonly latestRun?: {
    readonly status: string;
    readonly completedAt?: string | null;
  } | null;
}

export type PendingAttentionKind =
  | "runtime_approval"
  | "runtime_user_input"
  | "workflow_question"
  | "work_waiting"
  | "automation_approval"
  | "project_grant_required";

export interface PendingAttentionItem {
  readonly id: string;
  readonly kind: PendingAttentionKind;
  readonly botId: BotId | null;
  readonly projectId: ProjectId | null;
  readonly workItemId: WorkItemId | null;
  readonly ruleId: ObservationRuleId | null;
  readonly threadId: ThreadId | null;
  readonly runtimeRequestId?: RuntimeRequestId;
  readonly projectGrantRequestId?: ProjectGrantRequestId;
  readonly workflowQuestion?: WorkflowQuestion;
  readonly waitingReason: WorkWaitingReason | null;
  readonly title: string;
  readonly detail: string | null;
  readonly occurredAt: string;
  readonly target: ResourceRef;
}

export type ActivityFeedItemKind =
  | "work_delivery"
  | "observation_notification"
  | "observation_execution"
  | "observation_gap";

export interface ActivityFeedItem {
  readonly id: string;
  readonly automationReportId?: AutomationReportId;
  readonly kind: ActivityFeedItemKind;
  readonly botId: BotId | null;
  readonly projectId: ProjectId | null;
  readonly subscriptionId: ObservationSubscriptionId | null;
  readonly title: string;
  readonly status: string;
  readonly occurredAt: string;
  readonly target: ResourceRef;
  readonly wakesModel: boolean;
  readonly inboxNotification?: InboxNotificationReference;
  readonly inboxObservationTarget?: ResourceRefOf<"observation">;
}

const ATTENTION_KIND_PRIORITY: Record<PendingAttentionKind, number> = {
  runtime_approval: 0,
  runtime_user_input: 1,
  workflow_question: 1,
  project_grant_required: 2,
  automation_approval: 3,
  work_waiting: 4,
};

function matchesScope(
  item: { readonly botId: BotId | null; readonly projectId: ProjectId | null },
  filter?: { readonly botId?: BotId; readonly projectId?: ProjectId },
): boolean {
  if (filter?.botId !== undefined && item.botId !== filter.botId) return false;
  if (filter?.projectId !== undefined && item.projectId !== filter.projectId) return false;
  return true;
}

function resourceRefForThread(binding: ThreadBindingContext | undefined): ResourceRef {
  if (binding?.workItemId !== null && binding?.workItemId !== undefined) {
    return { kind: "background-work", filter: { workItemId: binding.workItemId } };
  }
  if (binding?.conversationId !== null && binding?.conversationId !== undefined) {
    return {
      kind: "conversation",
      conversationId: binding.conversationId,
      presentation: "timeline",
    };
  }
  return { kind: "attention" };
}

function latestEventIdForDelivery(
  state: ObservationProjectionState,
  delivery: ObservationDelivery,
): ObservationDelivery["eventIds"][number] | undefined {
  let latestId: ObservationDelivery["eventIds"][number] | undefined;
  let latestOccurredAt = "";
  for (const eventId of delivery.eventIds) {
    const event = state.events[eventId];
    if (event === undefined) {
      latestId ??= eventId;
      continue;
    }
    if (latestId === undefined || event.occurredAt > latestOccurredAt) {
      latestId = event.eventId;
      latestOccurredAt = event.occurredAt;
    }
  }
  return latestId;
}

function collectThreadAttentionItems(
  domainState: DomainProjectionState,
  threads: Iterable<ThreadAttentionInput> | undefined,
  filter: { readonly botId?: BotId; readonly projectId?: ProjectId },
  resolve: MFunctionType,
): Array<PendingAttentionItem> {
  if (threads === undefined) return [];
  const threadBindings = selectThreadBindingIndex(domainState);
  const items: PendingAttentionItem[] = [];
  for (const thread of threads) {
    const binding = threadBindings.get(thread.id);
    const botId = binding?.botId ?? null;
    const projectId = binding?.projectId ?? null;
    const target = resourceRefForThread(binding);
    if (thread.runtimeRequests !== undefined) {
      const workItem = binding?.workItemId ? domainState.workItems[binding.workItemId] : undefined;
      const isWorker = binding?.bindingKind === "ephemeral_worker";
      if (
        isWorker &&
        ((workItem?.status !== "running" && workItem?.status !== "waiting") ||
          workItem.currentAttemptId !== binding.attemptId)
      )
        continue;
      for (const request of thread.runtimeRequests) {
        if (
          request.status !== "pending" ||
          request.responseCapability.type === "not_resumable" ||
          request.kind === "dynamic_tool_call" ||
          request.kind === "auth_refresh"
        )
          continue;
        const isQuestion = request.kind === "user_input";
        if (
          isQuestion &&
          workItem?.origin.initiator.kind === "bot" &&
          request.escalatedToUserAt == null
        )
          continue;
        const kind = isQuestion ? "runtime_user_input" : "runtime_approval";
        const candidate: PendingAttentionItem = {
          id: `${kind}:${thread.id}:${request.id}`,
          kind,
          botId,
          projectId,
          workItemId: binding?.workItemId ?? null,
          ruleId: null,
          threadId: thread.id,
          runtimeRequestId: request.id,
          waitingReason: null,
          title:
            thread.title ??
            (isQuestion ? resolve(msg("Input requested")) : resolve(msg("Approval requested"))),
          detail: null,
          occurredAt: request.escalatedToUserAt ?? DateTime.formatIso(request.createdAt),
          target,
        };
        if (matchesScope(candidate, filter)) items.push(candidate);
      }
      continue;
    }
    if (thread.hasPendingApprovals) {
      const candidate: PendingAttentionItem = {
        id: `runtime-approval:${thread.id}`,
        kind: "runtime_approval",
        botId,
        projectId,
        workItemId: binding?.workItemId ?? null,
        ruleId: null,
        threadId: thread.id,
        waitingReason: null,
        title: thread.title ?? resolve(msg("Approval requested")),
        detail: null,
        occurredAt: thread.updatedAt,
        target,
      };
      if (matchesScope(candidate, filter)) items.push(candidate);
    }
    if (thread.hasPendingUserInput && binding?.bindingKind !== "ephemeral_worker") {
      const candidate: PendingAttentionItem = {
        id: `runtime-user-input:${thread.id}`,
        kind: "runtime_user_input",
        botId,
        projectId,
        workItemId: binding?.workItemId ?? null,
        ruleId: null,
        threadId: thread.id,
        waitingReason: null,
        title: thread.title ?? resolve(msg("Input requested")),
        detail: null,
        occurredAt: thread.pendingUserInputAt ?? thread.updatedAt,
        target,
      };
      if (matchesScope(candidate, filter)) items.push(candidate);
    }
  }
  return items;
}

function collectDomainAttentionItems(
  domainState: DomainProjectionState,
  filter: { readonly botId?: BotId; readonly projectId?: ProjectId },
  resolve: MFunctionType,
  runtimeWorkItemIds: ReadonlySet<WorkItemId>,
): Array<PendingAttentionItem> {
  const items: PendingAttentionItem[] = [];
  const pendingRequests = selectPendingProjectGrantRequests(domainState);

  for (const request of pendingRequests) {
    const bot = domainState.bots[request.botId];
    const workItem =
      request.workItemId === null ? undefined : domainState.workItems[request.workItemId];
    const candidate: PendingAttentionItem = {
      id: `project-grant-request:${request.requestId}`,
      kind: "project_grant_required",
      botId: request.botId,
      projectId: request.projectId,
      workItemId: request.workItemId,
      ruleId: null,
      threadId: null,
      projectGrantRequestId: request.requestId,
      waitingReason: request.targetKind === "worker_dispatch" ? "project_grant_approval" : null,
      title:
        request.targetKind === "worker_dispatch"
          ? (workItem?.title ??
            workItem?.goal ??
            resolve(
              msg("{botName} awaits project permission", {
                botName: bot?.name ?? request.botId,
              }),
            ))
          : resolve(
              msg("{botName} awaits project permission", {
                botName: bot?.name ?? request.botId,
              }),
            ),
      detail: request.projectId,
      occurredAt: request.createdAt,
      target:
        request.targetKind === "worker_dispatch" && request.workItemId !== null
          ? { kind: "background-work", filter: { workItemId: request.workItemId } }
          : request.conversationId !== null
            ? {
                kind: "conversation",
                conversationId: request.conversationId,
                presentation: "timeline",
              }
            : { kind: "attention" },
    };
    if (matchesScope(candidate, filter)) items.push(candidate);
  }

  for (const workItem of Object.values(domainState.workItems)) {
    if (
      workItem.status !== "waiting" ||
      workItem.waitingReason === "project_grant_approval" ||
      (workItem.waitingReason === "user_decision" && runtimeWorkItemIds.has(workItem.workItemId))
    ) {
      continue;
    }
    const candidate: PendingAttentionItem = {
      id: `work-waiting:${workItem.workItemId}`,
      kind: "work_waiting",
      botId: workItem.responsibleBotId,
      projectId: workItem.projectId,
      workItemId: workItem.workItemId,
      ruleId: null,
      threadId: null,
      waitingReason: workItem.waitingReason,
      title: workItem.title ?? workItem.goal,
      detail: workItem.waitingReason,
      occurredAt: workItem.updatedAt,
      target: { kind: "background-work", filter: { workItemId: workItem.workItemId } },
    };
    if (matchesScope(candidate, filter)) items.push(candidate);
  }
  return items;
}

function collectAutomationAttentionItems(
  observationState: ObservationProjectionState,
  filter: { readonly botId?: BotId; readonly projectId?: ProjectId },
  resolve: MFunctionType,
): Array<PendingAttentionItem> {
  const items: PendingAttentionItem[] = [];
  for (const rule of selectAwaitingApprovalRules(observationState)) {
    const candidate: PendingAttentionItem = {
      id: `automation-approval:${rule.ruleId}`,
      kind: "automation_approval",
      botId: rule.responsibleBotId,
      projectId: rule.targetProjectId,
      workItemId: null,
      ruleId: rule.ruleId,
      threadId: null,
      waitingReason: null,
      title:
        rule.pendingProposal?.proposedAction.subject ??
        rule.action.subject ??
        resolve(msg("Automation approval required")),
      detail: rule.workflowName,
      occurredAt: rule.updatedAt,
      target: { kind: "automation", ruleId: rule.ruleId },
    };
    if (matchesScope(candidate, filter)) items.push(candidate);
  }
  return items;
}

export function pendingAttentionItems(input: {
  readonly domainState: DomainProjectionState;
  readonly observationState?: ObservationProjectionState;
  readonly threads?: Iterable<ThreadAttentionInput>;
  readonly workflowQuestions?: ReadonlyArray<WorkflowQuestion>;
  readonly botId?: BotId;
  readonly projectId?: ProjectId;
  readonly resolve?: MFunctionType;
}): ReadonlyArray<PendingAttentionItem> {
  const observationState = input.observationState ?? emptyObservationProjectionState;
  const resolve = input.resolve ?? mFallback;
  const runtime = collectThreadAttentionItems(input.domainState, input.threads, input, resolve);
  const runtimeWorkItemIds = new Set(
    runtime.flatMap((item) => (item.workItemId === null ? [] : [item.workItemId])),
  );
  const items: PendingAttentionItem[] = [
    ...runtime,
    ...collectDomainAttentionItems(input.domainState, input, resolve, runtimeWorkItemIds),
    ...collectAutomationAttentionItems(observationState, input, resolve),
  ];
  if (input.botId === undefined && input.projectId === undefined) {
    for (const question of input.workflowQuestions ?? []) {
      const { title, body } = readWorkflowQuestion(question);
      items.push({
        id: `workflow-question:${JSON.stringify([question.runId, question.name, question.askedAt])}`,
        kind: "workflow_question",
        botId: null,
        projectId: null,
        workItemId: null,
        ruleId: null,
        threadId: null,
        workflowQuestion: question,
        waitingReason: null,
        title,
        detail: body,
        occurredAt: question.askedAt,
        target: { kind: "workflow", runId: question.runId },
      });
    }
  }

  items.sort(
    (left, right) =>
      ATTENTION_KIND_PRIORITY[left.kind] - ATTENTION_KIND_PRIORITY[right.kind] ||
      right.occurredAt.localeCompare(left.occurredAt) ||
      left.id.localeCompare(right.id),
  );
  return items;
}

function collectWorkActivityItems(
  domainState: DomainProjectionState,
  filter: {
    readonly botId?: BotId;
    readonly projectId?: ProjectId;
    readonly subscriptionId?: ObservationSubscriptionId;
  },
): Array<ActivityFeedItem> {
  if (filter.subscriptionId !== undefined) return [];
  const items: ActivityFeedItem[] = [];
  for (const delivery of Object.values(domainState.workDeliveries)) {
    const workItem = domainState.workItems[delivery.workItemId];
    if (workItem === undefined) continue;
    if (delivery.kind === "waiting_notice" && workItem.status !== "waiting") continue;
    const candidate: ActivityFeedItem = {
      id: `work-delivery:${delivery.deliveryId}`,
      kind: "work_delivery",
      botId: workItem.responsibleBotId,
      projectId: workItem.projectId,
      subscriptionId: null,
      title: workItem.title ?? workItem.goal,
      status: delivery.kind,
      occurredAt: delivery.publishedAt,
      target: { kind: "background-work", filter: { workItemId: delivery.workItemId } },
      wakesModel:
        delivery.kind === "waiting_notice" &&
        delivery.observedByRunId === null &&
        delivery.userViewedAt === null &&
        workItem.status === "waiting" &&
        workItem.waitingReason === "unknown_outcome",
    };
    if (matchesScope(candidate, filter)) items.push(candidate);
  }
  return items;
}

function collectObservationExecutionActivityItems(
  observationState: ObservationProjectionState,
  filter: {
    readonly domainState: DomainProjectionState;
    readonly botId?: BotId;
    readonly projectId?: ProjectId;
    readonly subscriptionId?: ObservationSubscriptionId;
  },
  resolve: MFunctionType,
): Array<ActivityFeedItem> {
  const items: ActivityFeedItem[] = [];
  const reportIds = new Map(
    Object.values(filter.domainState.automationReports).map((report) => [
      report.deliveryId,
      report.reportId,
    ]),
  );
  const channelFilter =
    filter.subscriptionId === undefined ? undefined : { subscriptionId: filter.subscriptionId };
  for (const channel of ["worker_execution", "deterministic_execution"] as const) {
    for (const delivery of selectObservationDeliveriesByChannel(
      observationState,
      channel,
      channelFilter,
    )) {
      const rule = delivery.ruleId === null ? undefined : observationState.rules[delivery.ruleId];
      const sub = observationState.subscriptions[delivery.subscriptionId];
      const botId = rule?.responsibleBotId ?? null;
      const projectId = rule?.targetProjectId ?? sub?.projectId ?? null;
      if (!matchesScope({ botId, projectId }, filter)) continue;
      const eventId = latestEventIdForDelivery(observationState, delivery);
      const sourceId = delivery.sourceRefs[0]?.sourceId;
      const automationReportId = reportIds.get(delivery.deliveryId);
      items.push({
        id: `obs-execution:${delivery.deliveryId}`,
        ...(automationReportId === undefined ? {} : { automationReportId }),
        kind: "observation_execution",
        botId,
        projectId,
        subscriptionId: delivery.subscriptionId,
        title: rule?.action.subject ?? rule?.workflowName ?? resolve(msg("Automation execution")),
        status: delivery.status,
        occurredAt: delivery.updatedAt,
        target: {
          kind: "observation",
          subscriptionId: delivery.subscriptionId,
          ...(eventId === undefined ? {} : { eventId }),
          ...(sourceId === undefined ? {} : { sourceId }),
        },
        wakesModel: channel === "worker_execution" && delivery.status === "admitted",
      });
    }
  }
  return items;
}

export function activityFeedItems(input: {
  readonly domainState: DomainProjectionState;
  readonly observationState?: ObservationProjectionState;
  readonly botId?: BotId;
  readonly projectId?: ProjectId;
  readonly subscriptionId?: ObservationSubscriptionId;
  readonly limit?: number;
  readonly resolve?: MFunctionType;
}): ReadonlyArray<ActivityFeedItem> {
  const observationState = input.observationState ?? emptyObservationProjectionState;
  const resolve = input.resolve ?? mFallback;
  const items: ActivityFeedItem[] = [
    ...collectWorkActivityItems(input.domainState, input),
    ...collectObservationExecutionActivityItems(observationState, input, resolve),
  ];

  if (input.botId === undefined) {
    const notificationFeed = buildObservationNotificationFeed(observationState, {
      resolve,
      ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      statuses: [
        "pending",
        "delivered",
        "admitted",
        "denied_auth",
        "suppressed_quota",
        "suppressed_offline",
        "withheld_rule_paused",
      ],
    });
    for (const notice of notificationFeed) {
      const [eventId] = notice.eventIds;
      const [sourceRef] = notice.sourceRefs;
      const event = eventId === undefined ? undefined : observationState.events[eventId];
      const matchesEvent =
        event !== undefined &&
        event.eventId === eventId &&
        sourceRef !== undefined &&
        event.subscriptionId === notice.subscriptionId &&
        event.sourceRef.sourceId === sourceRef.sourceId &&
        event.sourceRef.revision === sourceRef.revision;
      const exact =
        notice.status === "delivered" &&
        notice.eventIds.length === 1 &&
        notice.sourceRefs.length === 1 &&
        eventId !== undefined &&
        sourceRef !== undefined &&
        (event === undefined || matchesEvent)
          ? { deliveryId: notice.deliveryId, eventId, sourceRef }
          : undefined;
      // A cold event can be checked via its durable delivery, but that is not a client archive grant.
      const inboxNotification = matchesEvent ? exact : undefined;
      items.push({
        id: `obs-notification:${notice.deliveryId}`,
        kind: "observation_notification",
        botId: null,
        projectId: observationState.subscriptions[notice.subscriptionId]?.projectId ?? null,
        subscriptionId: notice.subscriptionId,
        title: notice.title,
        status: notice.status,
        occurredAt: notice.occurredAt,
        target: notice.deepLink?.target ?? {
          kind: "observation",
          subscriptionId: notice.subscriptionId,
        },
        wakesModel: false,
        inboxObservationTarget: {
          kind: "observation",
          subscriptionId: notice.subscriptionId,
          ...(exact
            ? {
                eventId: exact.eventId,
                sourceId: exact.sourceRef.sourceId,
                sourceRevision: exact.sourceRef.revision,
              }
            : {}),
        },
        ...(inboxNotification === undefined ? {} : { inboxNotification }),
      });
    }
  }

  for (const gap of selectSubscriptionsWithHistoryGap(
    observationState,
    input.projectId === undefined ? undefined : { projectId: input.projectId },
  )) {
    if (
      (input.subscriptionId !== undefined &&
        gap.subscription.subscriptionId !== input.subscriptionId) ||
      (input.botId !== undefined && gap.subscription.exclusiveBotId !== input.botId)
    ) {
      continue;
    }
    items.push({
      id: `obs-gap:${gap.subscription.subscriptionId}`,
      kind: "observation_gap",
      botId: gap.subscription.exclusiveBotId,
      projectId: gap.subscription.projectId,
      subscriptionId: gap.subscription.subscriptionId,
      title: resolve(msg("History gap")),
      status: gap.gapReason,
      occurredAt: gap.cursor?.lastSyncAt ?? gap.subscription.updatedAt,
      target: {
        kind: "observation",
        subscriptionId: gap.subscription.subscriptionId,
      },
      wakesModel: false,
    });
  }

  items.sort(
    (left, right) =>
      right.occurredAt.localeCompare(left.occurredAt) || left.id.localeCompare(right.id),
  );
  return input.limit !== undefined ? items.slice(0, Math.max(0, input.limit)) : items;
}
