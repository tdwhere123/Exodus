import {
  makeApproveProjectGrantRequestEnvelope,
  makeRejectProjectGrantRequestEnvelope,
} from "@exodus/client-runtime/access";
import {
  makeConfirmAutomationProposalEnvelope,
  makeRejectAutomationProposalEnvelope,
  selectAutomationGrants,
} from "@exodus/client-runtime/automation";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import { readWorkflowQuestion } from "@exodus/client-runtime/workflow";
import {
  selectThreadBindingIndex,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  activityFeedItems,
  makeAnswerWorkRuntimeRequestEnvelope,
  makeCancelWorkEnvelope,
  makeDecideHostGrantEnvelope,
  makeRetryWorkEnvelope,
  pendingAttentionItems,
  selectCurrentWorkAttempt,
  type PendingAttentionItem,
  type ThreadAttentionInput,
} from "@exodus/client-runtime/work";
import type { AutomationGrant } from "@exodus/contracts/automation";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import type { ObservationRule } from "@exodus/contracts/observation";
import type { WorkflowAnswerInput, WorkflowQuestion } from "@exodus/contracts/workflow";
import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@exodus/client-runtime/execution";
import type { ExecutionCommand } from "@exodus/contracts/execution";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  CommandId,
  TurnItemId,
  type BindingId,
  type ProjectId,
  type RequestId,
} from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type {
  WorkAttemptProjection,
  HostGrantRequest,
  WorkItemProjection,
  WorkRuntimeRequestResponse,
} from "@exodus/contracts/work";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import type { InboxCardProps } from "../inbox/InboxCard";
import type { InboxPendingItem, InboxPendingKind } from "../inbox/inboxTypes";
import {
  formatActivitySourceKindLabel,
  normalizeActivityAlertSourceId,
} from "../activity/activityAlertPreferences";
import { observedInboxSource, subscriptionSource } from "../inbox/sources/inboxObservedModel";

export interface AttentionThread extends ThreadAttentionInput {
  readonly approvals?: ReadonlyArray<ThreadPendingApproval>;
  readonly userInputs?: ReadonlyArray<ThreadPendingUserInput>;
  readonly sourceItemIds?: ReadonlyMap<string, string>;
}

type PendingProposalRule = ObservationRule & {
  readonly pendingProposal: NonNullable<ObservationRule["pendingProposal"]>;
};

export type AttentionActionContext =
  | {
      readonly kind: "workflow-question";
      readonly question: WorkflowQuestion;
      readonly canAnswer: boolean;
    }
  | {
      readonly kind: "approval";
      readonly request: ThreadPendingApproval;
      readonly attempt: WorkAttemptProjection | null;
    }
  | {
      readonly kind: "question";
      readonly request: ThreadPendingUserInput;
      readonly attempt: WorkAttemptProjection | null;
    }
  | { readonly kind: "project-grant"; readonly request: ProjectGrantRequest }
  | { readonly kind: "host-grant"; readonly request: HostGrantRequest }
  | {
      readonly kind: "extension-install";
      readonly request: NonNullable<PendingAttentionItem["extensionRequest"]>;
    }
  | {
      readonly kind: "composer";
      readonly request: NonNullable<PendingAttentionItem["composerRequest"]>;
    }
  | {
      readonly kind: "automation";
      readonly rule: PendingProposalRule;
      readonly grants: ReadonlyArray<AutomationGrant>;
    }
  | { readonly kind: "work"; readonly work: WorkItemProjection; readonly canRetry: boolean };

export interface AttentionRow extends InboxPendingItem {
  readonly item: PendingAttentionItem;
  readonly action: AttentionActionContext | null;
  readonly sourceAnchor?: { readonly bindingId: BindingId; readonly turnItemId: TurnItemId };
}

export type AttentionResponse =
  | WorkRuntimeRequestResponse
  | { readonly kind: "workflow-answer"; readonly choice: string }
  | { readonly kind: "approve" | "deny" | "retry" | "cancel"; readonly once?: boolean }
  | { readonly kind: "confirm-automation"; readonly grant: AutomationGrant };

export type AttentionCommand =
  | {
      readonly channel: "composer";
      readonly request: NonNullable<PendingAttentionItem["composerRequest"]>;
    }
  | { readonly channel: "exodus"; readonly envelope: CommandEnvelope }
  | { readonly channel: "workflow"; readonly input: typeof WorkflowAnswerInput.Type }
  | {
      readonly channel: "orchestration";
      readonly envelope: Extract<ExecutionCommand, { type: "runtime-request.respond" }>;
    };

export type DispatchAttentionCommand = (command: AttentionCommand) => Promise<boolean>;

const activityTarget = { kind: "activity-feed", filter: {} } satisfies ResourceRef;

const pendingKinds: Record<PendingAttentionItem["kind"], InboxPendingKind> = {
  runtime_approval: "approval",
  runtime_user_input: "question",
  workflow_question: "question",
  project_grant_required: "project-access",
  host_grant_required: "host-access",
  extension_install: "approval",
  composer_unknown: "decision",
  automation_approval: "approval",
  work_waiting: "decision",
};

function getAction(
  item: PendingAttentionItem,
  thread: AttentionThread | undefined,
  domain: DomainProjectionState,
  observation: ObservationProjectionState,
): AttentionActionContext | null {
  switch (item.kind) {
    case "extension_install":
      return item.extensionRequest
        ? { kind: "extension-install", request: item.extensionRequest }
        : null;
    case "composer_unknown":
      return item.composerRequest ? { kind: "composer", request: item.composerRequest } : null;
    case "workflow_question":
      return null;
    case "runtime_approval":
    case "runtime_user_input": {
      const attempt =
        item.workItemId === null ? null : selectCurrentWorkAttempt(domain, item.workItemId);
      if (item.workItemId !== null && attempt?.childThreadId !== item.threadId) return null;
      if (item.kind === "runtime_approval") {
        const request = thread?.approvals?.find(
          (candidate) => candidate.requestId === item.runtimeRequestId,
        );
        return request?.responseCapability === "live"
          ? { kind: "approval", request, attempt }
          : null;
      }
      const request = thread?.userInputs?.find(
        (candidate) => candidate.requestId === item.runtimeRequestId,
      );
      return request &&
        request.responseCapability !== "not_resumable" &&
        request.questions.length > 0
        ? { kind: "question", request, attempt }
        : null;
    }
    case "host_grant_required": {
      const request =
        item.workItemId === null ? undefined : domain.workItems[item.workItemId]?.hostGrantRequest;
      return request?.status === "pending" && request.requestId === item.hostGrantRequestId
        ? { kind: "host-grant", request }
        : null;
    }
    case "project_grant_required": {
      const request =
        item.projectGrantRequestId === undefined
          ? undefined
          : domain.projectGrantRequests[item.projectGrantRequestId];
      return request?.status === "pending" ? { kind: "project-grant", request } : null;
    }
    case "automation_approval": {
      const rule = item.ruleId === null ? undefined : observation.rules[item.ruleId];
      const proposal = rule?.pendingProposal;
      if (!rule || !proposal) return null;
      const grants =
        rule.responsibleBotId === null
          ? []
          : selectAutomationGrants(observation, {
              botId: rule.responsibleBotId,
              forRuleId: rule.ruleId,
            }).filter(
              (grant) =>
                grant.projectId === rule.targetProjectId &&
                (proposal.expectedGrantRevision === null ||
                  grant.revision === proposal.expectedGrantRevision),
            );
      return { kind: "automation", rule: { ...rule, pendingProposal: proposal }, grants };
    }
    case "work_waiting": {
      const work = item.workItemId === null ? undefined : domain.workItems[item.workItemId];
      if (
        work?.status !== "waiting" ||
        work.waitingReason === "project_grant_approval" ||
        work.waitingReason === "host_grant_approval"
      )
        return null;
      const attempt = selectCurrentWorkAttempt(domain, work.workItemId);
      const canRetry =
        !!attempt &&
        attempt.phase === "result_committed" &&
        work.waitingReason !== "unknown_outcome";
      return { kind: "work", work, canRetry };
    }
  }
}

export function projectAttention({
  pendingNotice,
  extensionRequests = [],
  composerRequests = [],
  domainState,
  observationState,
  threads = [],
  workflowQuestions,
  canAnswerWorkflowQuestions = true,
  canDecideHostGrants = true,
  projectNames,
  resolve = m,
  locale,
  now = Date.now(),
}: {
  readonly domainState: DomainProjectionState;
  readonly pendingNotice?: string;
  readonly extensionRequests?: readonly NonNullable<PendingAttentionItem["extensionRequest"]>[];
  readonly composerRequests?: readonly NonNullable<PendingAttentionItem["composerRequest"]>[];
  readonly observationState: ObservationProjectionState;
  readonly threads?: ReadonlyArray<AttentionThread>;
  readonly workflowQuestions?: ReadonlyArray<WorkflowQuestion>;
  readonly canAnswerWorkflowQuestions?: boolean;
  readonly canDecideHostGrants?: boolean;
  readonly projectNames?: ReadonlyMap<ProjectId, string>;
  readonly resolve?: MessageResolver;
  readonly locale?: string;
  readonly now?: number;
}) {
  const timestamp = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const today = new Date(now);
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
  const recentDate = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const elapsed = new Intl.RelativeTimeFormat(locale, { style: "short" });
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const bindingByThread = selectThreadBindingIndex(domainState);
  const botName = (id: PendingAttentionItem["botId"], fallback: string) =>
    (id === null ? undefined : domainState.bots[id]?.name) ?? fallback;

  const pendingItems = pendingAttentionItems({
    extensionRequests,
    composerRequests,
    domainState,
    observationState,
    threads,
    workflowQuestions: workflowQuestions ?? [],
    resolve,
  })
    .filter((item) => item.kind !== "host_grant_required" || canDecideHostGrants)
    .map((item): AttentionRow => {
      const thread = item.threadId === null ? undefined : threadsById.get(item.threadId);
      const action = item.workflowQuestion
        ? {
            kind: "workflow-question" as const,
            question: item.workflowQuestion,
            canAnswer: canAnswerWorkflowQuestions,
          }
        : getAction(item, thread, domainState, observationState);
      const sourceItemId =
        item.runtimeRequestId && thread?.sourceItemIds?.get(item.runtimeRequestId);
      const binding = item.threadId === null ? undefined : bindingByThread.get(item.threadId);
      const sourceAnchor =
        sourceItemId &&
        item.target.kind === "conversation" &&
        binding?.status === "valid" &&
        (binding.bindingKind === "bot_main" || binding.bindingKind === "bot_fork") &&
        binding.conversationId === item.target.conversationId
          ? { bindingId: binding.bindingId, turnItemId: TurnItemId.make(sourceItemId) }
          : undefined;
      const conversation =
        item.composerRequest && domainState.conversations[item.composerRequest.conversationId];
      const roomName =
        conversation?.kind === "room" ? domainState.rooms[conversation.roomId]?.name : undefined;
      return {
        id: item.id,
        kind: pendingKinds[item.kind],
        ...((item.composerRequest || item.extensionRequest) && {
          canApprove: false,
          canDismiss: false,
        }),
        summary: item.title,
        sourceLabel:
          roomName ??
          (item.kind === "workflow_question"
            ? resolve(msg("Workflow"))
            : botName(
                item.botId,
                item.kind === "automation_approval"
                  ? resolve(msg("Automation"))
                  : resolve(msg("Exodus")),
              )),
        timestampLabel: item.occurredAt
          ? timestamp.format(new Date(item.occurredAt))
          : resolve(msg("Time unknown")),
        item,
        action,
        ...(sourceAnchor ? { sourceAnchor } : {}),
      };
    });

  const running = Object.values(domainState.workItems).filter((item) => item.status === "running");
  const runningTasks = running.map((item) => {
    const startedAt =
      selectCurrentWorkAttempt(domainState, item.workItemId)?.createdAt ?? item.updatedAt;
    const minutes = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 60_000));
    return {
      id: item.workItemId,
      title: item.title ?? item.goal,
      sourceLabel: botName(item.responsibleBotId, resolve(msg("Worker"))),
      elapsedLabel:
        minutes === 0 ? resolve(msg("Just started")) : elapsed.format(-minutes, "minute"),
    };
  });
  const waiting = new Set(pendingItems.map(({ item }) => item.workItemId));
  const activity = activityFeedItems({ domainState, observationState, resolve }).filter((item) => {
    if (item.kind === "work_delivery") {
      return !(
        item.status === "waiting_notice" &&
        item.target.kind === "background-work" &&
        item.target.filter.workItemId &&
        waiting.has(item.target.filter.workItemId)
      );
    }
    if (item.kind === "observation_gap" || item.automationReportId !== undefined) return true;
    // Transport progress stays in All activity. Failures and unknown outcomes still surface here.
    return (
      item.status !== "pending" &&
      item.status !== "admitted" &&
      item.status !== "withheld_rule_paused"
    );
  });
  const activityEntries: InboxCardProps["activityEntries"] = activity.map((item) => {
    const observedSource = observedInboxSource(item, domainState, observationState, projectNames);
    const report =
      item.automationReportId && domainState.automationReports[item.automationReportId];
    const sourceKind =
      item.subscriptionId && observationState.subscriptions[item.subscriptionId]?.sourceKind;
    const alertSourceId =
      item.kind === "work_delivery" && item.status === "result_published"
        ? "background_work"
        : item.kind === "observation_execution" &&
            (report?.deliveryStatus === "delivered" ||
              item.status === "delivered" ||
              item.status === "failed")
          ? "automations"
          : item.kind === "observation_notification" && observedSource && sourceKind
            ? normalizeActivityAlertSourceId(sourceKind)
            : undefined;
    const date = new Date(item.occurredAt);
    const time =
      date.toDateString() === today.toDateString()
        ? clock
        : date.getFullYear() === today.getFullYear()
          ? recentDate
          : timestamp;
    return {
      id: item.id,
      occurredAt: item.occurredAt,
      ...(alertSourceId ? { alertSourceId } : {}),
      summary: report?.deliveryStatus === "delivered" ? report.title : item.title,
      ...(observedSource ? { observedSource } : {}),
      ...(item.inboxObservationTarget
        ? { inboxObservationTarget: item.inboxObservationTarget }
        : {}),
      ...(item.inboxNotification === undefined
        ? {}
        : { inboxNotification: item.inboxNotification }),
      sourceLabel: botName(
        item.botId,
        item.kind === "work_delivery"
          ? resolve(msg("Background work"))
          : item.subscriptionId === null
            ? resolve(msg("Observation"))
            : formatActivitySourceKindLabel(
                observationState.subscriptions[item.subscriptionId]?.sourceKind,
                resolve,
              ),
      ),
      timestampLabel: time.format(date),
      fullTimestampLabel: timestamp.format(date),
      tone:
        item.kind === "observation_gap"
          ? "gap"
          : item.status === "failed"
            ? "failed"
            : item.status === "result_published" || item.status === "completed"
              ? "completed"
              : "neutral",
    };
  });
  const activityTargets = new Map(activity.map((item) => [item.id, item.target]));
  const runningTargets = new Map(
    running.map((item): [string, ResourceRef] => [
      item.workItemId,
      { kind: "background-work", filter: { workItemId: item.workItemId } },
    ]),
  );
  return {
    connectedKinds: [
      ...new Set(
        Object.values(observationState.subscriptions).flatMap((subscription) => {
          const source = subscriptionSource(subscription);
          return source ? [source.kind] : [];
        }),
      ),
    ],
    workflowReady: workflowQuestions !== undefined,
    anchor: { pendingCount: pendingItems.length, runningCount: running.length },
    card: { pendingItems, runningTasks, activityEntries, ...(pendingNotice && { pendingNotice }) },
    activityTarget,
    activityTargets,
    runningTargets,
  };
}

export type AttentionProjection = ReturnType<typeof projectAttention>;

export function buildAttentionCommand(
  row: AttentionRow,
  requestId: RequestId,
  response: AttentionResponse,
): AttentionCommand | null {
  const { action, item } = row;
  if (!action) return null;
  switch (action.kind) {
    case "extension-install":
    case "composer":
      return null;
    case "workflow-question": {
      const { runId, name } = action.question;
      return action.canAnswer &&
        response.kind === "workflow-answer" &&
        readWorkflowQuestion(action.question).choices.includes(response.choice)
        ? { channel: "workflow", input: { runId, name, choice: response.choice } }
        : null;
    }
    case "approval":
    case "question": {
      if (response.kind !== (action.kind === "approval" ? "approval" : "user_input")) return null;
      if (response.kind !== "approval" && response.kind !== "user_input") return null;
      const threadId = item.threadId;
      if (threadId === null) return null;
      const answeredBy = { kind: "user" } as const;
      const request = action.request;
      if (action.attempt) {
        const { workItemId, attemptId } = action.attempt;
        return {
          channel: "exodus",
          envelope: makeAnswerWorkRuntimeRequestEnvelope({
            requestId,
            workItemId,
            attemptId,
            childThreadId: threadId,
            runtimeRequestId: request.requestId,
            response,
            answeredBy,
          }),
        };
      }
      const { kind: _, ...answer } = response;
      return {
        channel: "orchestration",
        envelope: {
          type: "runtime-request.respond",
          commandId: CommandId.make(requestId),
          threadId,
          requestId: request.requestId,
          ...answer,
          answeredBy,
        },
      };
    }
    case "host-grant": {
      if (response.kind !== "approve" && response.kind !== "deny") return null;
      return {
        channel: "exodus",
        envelope: makeDecideHostGrantEnvelope({
          requestId,
          grantRequestId: action.request.requestId,
          decision: response.kind === "approve" ? "approve" : "reject",
        }),
      };
    }
    case "project-grant": {
      if (response.kind !== "approve" && response.kind !== "deny") return null;
      if (response.kind === "approve") {
        return {
          channel: "exodus",
          envelope: makeApproveProjectGrantRequestEnvelope({
            requestId,
            once: !!response.once,
            grantRequestId: action.request.requestId,
            expectedVersion: action.request.version,
            ...(action.request.requestedAccess ? { access: action.request.requestedAccess } : {}),
          }),
        };
      }
      return {
        channel: "exodus",
        envelope: makeRejectProjectGrantRequestEnvelope({
          requestId,
          grantRequestId: action.request.requestId,
          expectedVersion: action.request.version,
        }),
      };
    }
    case "automation": {
      const { rule, grants } = action;
      const input = {
        requestId,
        expectedVersion: rule.version,
        subscriptionId: rule.subscriptionId,
        ruleId: rule.ruleId,
        proposalDigest: rule.pendingProposal.proposalDigest,
        proposalRequestId: rule.pendingProposal.requestId,
      };
      if (response.kind === "deny")
        return { channel: "exodus", envelope: makeRejectAutomationProposalEnvelope(input) };
      if (response.kind !== "confirm-automation") return null;
      const grant = grants.find(
        (candidate) =>
          candidate.grantId === response.grant.grantId &&
          candidate.revision === response.grant.revision,
      );
      return grant
        ? {
            channel: "exodus",
            envelope: makeConfirmAutomationProposalEnvelope({
              ...input,
              grantId: grant.grantId,
              expectedGrantRevision: grant.revision,
            }),
          }
        : null;
    }
    case "work": {
      const input = {
        requestId,
        workItemId: action.work.workItemId,
        expectedVersion: action.work.version,
      };
      if (response.kind === "cancel")
        return { channel: "exodus", envelope: makeCancelWorkEnvelope(input) };
      return response.kind === "retry" && action.canRetry
        ? { channel: "exodus", envelope: makeRetryWorkEnvelope(input) }
        : null;
    }
  }
}
