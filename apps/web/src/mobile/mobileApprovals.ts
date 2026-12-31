import {
  makeApproveProjectGrantRequestEnvelope,
  makeRejectProjectGrantRequestEnvelope,
} from "@exodus/client-runtime/access";
import {
  makeConfirmAutomationProposalEnvelope,
  makeRejectAutomationProposalEnvelope,
  selectAutomationGrants,
} from "@exodus/client-runtime/automation";
import type { ThreadPendingApproval } from "@exodus/client-runtime/execution";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  makeDecideHostGrantEnvelope,
  makeAnswerWorkRuntimeRequestEnvelope,
  selectCurrentWorkAttempt,
  type PendingAttentionItem,
} from "@exodus/client-runtime/work";
import type { AutomationGrant } from "@exodus/contracts/automation";
import type {
  ExecutionRuntimeRequest,
  ProviderApprovalDecision,
} from "@exodus/contracts/execution";
import type { ObservationRule } from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  CommandId,
  RequestId,
  RuntimeRequestId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";

import type { MobileAutomationGrantOption, MobileChatTimelineItem } from "./mobileState";

export type MobileApprovalCard = NonNullable<MobileChatTimelineItem["approval"]>;

export interface MobileApprovalTurnItemInput {
  readonly id: string;
  readonly requestId: RuntimeRequestId;
  readonly status: string;
  readonly title: string | null;
  readonly prompt?: string | undefined;
}

export interface MobileApprovalStatusLabels {
  readonly pending: string;
  readonly completed: string;
  readonly cancelled: string;
  readonly expired: string;
  readonly fallbackTitle: string;
}

export interface MobileAutomationApprovalContext {
  readonly rule: ObservationRule & {
    readonly pendingProposal: NonNullable<ObservationRule["pendingProposal"]>;
  };
  readonly grants: ReadonlyArray<AutomationGrant>;
}

export type MobileApprovalDispatchCommand =
  | { readonly channel: "exodus"; readonly envelope: CommandEnvelope }
  | {
      readonly channel: "orchestration";
      readonly input: {
        readonly type: "runtime-request.respond";
        readonly commandId: CommandId;
        readonly threadId: ThreadId;
        readonly requestId: RuntimeRequestId;
        readonly decision: ProviderApprovalDecision;
      };
    };

type RuntimeRequestStatus = ExecutionRuntimeRequest["status"];

function isTerminalRuntimeRequestStatus(
  status: RuntimeRequestStatus | undefined,
): status is "expired" | "cancelled" | "resolved" {
  return status === "expired" || status === "cancelled" || status === "resolved";
}

function isPendingTurnItemStatus(status: string): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

/**
 * Projects a thread `approval_request` turn item into a mobile timeline approval card.
 * Mirrors desktop `TimelineRuntimeRequestCard.tsx`: checks authoritative runtime request
 * status first so `expired` displays as expired even when the turn item status is `cancelled`.
 */
export function projectMobileApprovalTurnItem(
  turnItem: MobileApprovalTurnItemInput,
  liveApprovals: ReadonlyArray<Pick<ThreadPendingApproval, "requestId" | "responseCapability">>,
  labels: MobileApprovalStatusLabels,
  runtimeRequests?: ReadonlyArray<Pick<ExecutionRuntimeRequest, "id" | "status">>,
): MobileApprovalCard {
  const title = turnItem.title ?? labels.fallbackTitle;
  const command = turnItem.prompt ?? turnItem.title ?? turnItem.requestId;
  const authoritativeStatus = runtimeRequests?.find(
    (candidate) => candidate.id === turnItem.requestId,
  )?.status;

  if (authoritativeStatus === "expired") {
    return { id: turnItem.requestId, title, badge: labels.expired, command, canApprove: false };
  }
  if (authoritativeStatus === "cancelled") {
    return { id: turnItem.requestId, title, badge: labels.cancelled, command, canApprove: false };
  }
  if (authoritativeStatus === "resolved") {
    return { id: turnItem.requestId, title, badge: labels.completed, command, canApprove: false };
  }

  if (!isPendingTurnItemStatus(turnItem.status)) {
    return {
      id: turnItem.requestId,
      title,
      badge: turnItem.status === "cancelled" ? labels.cancelled : labels.completed,
      command,
      canApprove: false,
    };
  }

  const liveMatch = liveApprovals.find((candidate) => candidate.requestId === turnItem.requestId);
  const isLive = liveMatch?.responseCapability === "live";
  return {
    id: turnItem.requestId,
    title,
    badge: isLive ? labels.pending : labels.expired,
    command,
    canApprove: isLive,
  };
}

/**
 * Resolves the pending automation rule proposal and eligible grants using the same
 * criteria as desktop `attentionController.ts` / `AttentionItemActions.tsx`.
 */
export function resolveMobileAutomationApproval(
  item: Pick<PendingAttentionItem, "kind" | "ruleId">,
  observationState: Pick<
    ObservationProjectionState,
    "rules" | "automationGrants" | "subscriptions"
  >,
): MobileAutomationApprovalContext | null {
  if (item.kind !== "automation_approval" || item.ruleId === null) return null;
  const rule = observationState.rules[item.ruleId];
  const proposal = rule?.pendingProposal;
  if (!rule || !proposal) return null;
  const grants =
    rule.responsibleBotId === null
      ? []
      : selectAutomationGrants(observationState, {
          botId: rule.responsibleBotId,
          forRuleId: rule.ruleId,
        }).filter(
          (grant) =>
            grant.projectId === rule.targetProjectId &&
            (proposal.expectedGrantRevision === null ||
              grant.revision === proposal.expectedGrantRevision),
        );
  return {
    rule: { ...rule, pendingProposal: proposal },
    grants,
  };
}

/**
 * Determines whether a pending attention card can be approved directly from mobile.
 * For multi-grant automation approvals, approval requires selecting a grant in the UI.
 */
export function canApproveMobilePendingItem(
  item: Pick<PendingAttentionItem, "kind" | "ruleId" | "runtimeRequestId" | "threadId">,
  observationState: Pick<
    ObservationProjectionState,
    "rules" | "automationGrants" | "subscriptions"
  >,
  liveApprovals: ReadonlyArray<Pick<ThreadPendingApproval, "requestId" | "responseCapability">>,
  activeThreadId: ThreadId | null,
): boolean {
  if (item.kind === "project_grant_required" || item.kind === "host_grant_required") return true;
  if (item.kind === "automation_approval") {
    const context = resolveMobileAutomationApproval(item, observationState);
    return context !== null && context.grants.length === 1;
  }
  if (item.kind === "runtime_approval") {
    if (!item.runtimeRequestId) return false;
    if (item.threadId !== null && item.threadId === activeThreadId) {
      return liveApprovals.some(
        (candidate) =>
          candidate.requestId === item.runtimeRequestId && candidate.responseCapability === "live",
      );
    }
    return item.threadId !== null;
  }
  return false;
}

/** Routes automation proposals to confirm/reject envelopes and blocks stale runtime approvals. */
export function buildMobileApprovalDispatch(input: {
  readonly requestId: string;
  readonly decision: ProviderApprovalDecision;
  readonly rawPendingAttention: ReadonlyArray<PendingAttentionItem>;
  readonly domainState: DomainProjectionState;
  readonly observationState: Pick<
    ObservationProjectionState,
    "rules" | "automationGrants" | "subscriptions"
  >;
  readonly activeThreadId: ThreadId | null;
  readonly liveApprovals: ReadonlyArray<
    Pick<ThreadPendingApproval, "requestId" | "responseCapability">
  >;
  readonly turnItems?: ReadonlyArray<Pick<MobileApprovalTurnItemInput, "requestId" | "status">>;
  readonly runtimeRequests?: ReadonlyArray<Pick<ExecutionRuntimeRequest, "id" | "status">>;
  readonly selectedGrant?: MobileAutomationGrantOption | undefined;
  readonly newId: () => string;
}): MobileApprovalDispatchCommand | null {
  const {
    requestId,
    decision,
    rawPendingAttention,
    domainState,
    observationState,
    activeThreadId,
    liveApprovals,
    turnItems,
    runtimeRequests,
    selectedGrant,
    newId,
  } = input;

  const matched = rawPendingAttention.find(
    (item) => item.runtimeRequestId === requestId || item.id === requestId,
  );

  const decline = decision === "decline" || decision === "cancel";
  if (matched?.kind === "project_grant_required") {
    const request =
      matched.projectGrantRequestId &&
      input.domainState.projectGrantRequests[matched.projectGrantRequestId];
    if (
      !request ||
      request.status !== "pending" ||
      request.botId !== matched.botId ||
      request.projectId !== matched.projectId
    )
      return null;
    const base = {
      requestId: newId(),
      grantRequestId: request.requestId,
      expectedVersion: request.version,
    };
    if (decline)
      return { channel: "exodus", envelope: makeRejectProjectGrantRequestEnvelope(base) };
    if (decision !== "accept" && decision !== "acceptAlways") return null;
    return {
      channel: "exodus",
      envelope: makeApproveProjectGrantRequestEnvelope({
        ...base,
        access: request.requestedAccess ?? "read",
        once:
          decision === "accept" &&
          !!request.operation &&
          !request.approvalScope &&
          request.projectId !== null &&
          request.requestedAccess === "work",
      }),
    };
  }
  if (matched?.kind === "host_grant_required") {
    const host =
      matched.workItemId && input.domainState.workItems[matched.workItemId]?.hostGrantRequest;
    if (
      !host ||
      host.status !== "pending" ||
      host.requestId !== matched.hostGrantRequestId ||
      host.workItemId !== matched.workItemId ||
      host.botId !== matched.botId
    )
      return null;
    return {
      channel: "exodus",
      envelope: makeDecideHostGrantEnvelope({
        requestId: newId(),
        grantRequestId: host.requestId,
        decision: decline ? "reject" : "approve",
      }),
    };
  }
  if (
    !matched &&
    (requestId.startsWith("project-grant-request:") || requestId.startsWith("host-grant-request:"))
  )
    return null;
  if (matched?.kind === "automation_approval") {
    const context = resolveMobileAutomationApproval(matched, observationState);
    if (!context) return null;
    const { rule, grants } = context;
    const base = {
      requestId: RequestId.make(newId()),
      expectedVersion: rule.version,
      subscriptionId: rule.subscriptionId,
      ruleId: rule.ruleId,
      proposalDigest: rule.pendingProposal.proposalDigest,
      proposalRequestId: rule.pendingProposal.requestId,
    };
    if (decision === "decline" || decision === "cancel") {
      return {
        channel: "exodus",
        envelope: makeRejectAutomationProposalEnvelope(base),
      };
    }
    const resolvedGrant = selectedGrant
      ? grants.find(
          (candidate) =>
            candidate.grantId === selectedGrant.grantId &&
            candidate.revision === selectedGrant.revision,
        )
      : grants.length === 1
        ? grants[0]
        : undefined;
    if (!resolvedGrant) return null;
    return {
      channel: "exodus",
      envelope: makeConfirmAutomationProposalEnvelope({
        ...base,
        grantId: resolvedGrant.grantId,
        expectedGrantRevision: resolvedGrant.revision,
      }),
    };
  }

  if (matched && matched.kind !== "runtime_approval") {
    return null;
  }

  const runtimeRequestId = matched?.runtimeRequestId ?? requestId;
  const authoritativeStatus = runtimeRequests?.find(
    (candidate) => candidate.id === runtimeRequestId,
  )?.status;
  if (isTerminalRuntimeRequestStatus(authoritativeStatus)) {
    return null;
  }

  const matchedTurnItem = turnItems?.findLast(
    (candidate) => candidate.requestId === runtimeRequestId,
  );
  if (matchedTurnItem && !isPendingTurnItemStatus(matchedTurnItem.status)) {
    return null;
  }

  const isLiveInActiveThread = liveApprovals.some(
    (candidate) =>
      candidate.requestId === runtimeRequestId && candidate.responseCapability === "live",
  );
  const isLive =
    matched?.kind === "runtime_approval" &&
    matched.threadId !== null &&
    matched.threadId !== activeThreadId
      ? true
      : isLiveInActiveThread;

  if (!isLive) return null;

  if (matched?.workItemId) {
    if (!matched.runtimeRequestId) return null;
    const attempt = selectCurrentWorkAttempt(domainState, matched.workItemId);
    if (
      attempt?.workItemId === matched.workItemId &&
      attempt.childThreadId &&
      attempt.childThreadId === matched.threadId
    ) {
      return {
        channel: "exodus",
        envelope: makeAnswerWorkRuntimeRequestEnvelope({
          requestId: RequestId.make(newId()),
          workItemId: matched.workItemId,
          attemptId: attempt.attemptId,
          childThreadId: attempt.childThreadId,
          runtimeRequestId: matched.runtimeRequestId,
          response: { kind: "approval", decision },
        }),
      };
    }
    // Worker approvals must resolve to the current exact attempt, never the generic thread route.
    return null;
  }

  const targetThreadId = matched?.threadId ?? activeThreadId;
  if (!targetThreadId) return null;

  return {
    channel: "orchestration",
    input: {
      type: "runtime-request.respond",
      commandId: CommandId.make(newId()),
      threadId: targetThreadId,
      requestId: RuntimeRequestId.make(runtimeRequestId),
      decision,
    },
  };
}
