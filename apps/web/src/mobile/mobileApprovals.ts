import {
  makeConfirmAutomationProposalEnvelope,
  makeRejectAutomationProposalEnvelope,
  selectAutomationGrants,
} from "@exodus/client-runtime/automation";
import type { ThreadPendingApproval } from "@exodus/client-runtime/execution";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  makeAnswerWorkRuntimeRequestEnvelope,
  selectCurrentWorkAttempt,
  type PendingAttentionItem,
} from "@exodus/client-runtime/work";
import type { AutomationGrant } from "@exodus/contracts/automation";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import type { ObservationRule } from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  CommandId,
  RequestId,
  RuntimeRequestId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";

import type { MobileChatTimelineItem } from "./mobileState";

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

/**
 * Projects a thread `approval_request` turn item into a mobile timeline approval card.
 * Only items whose turn status is `waiting` AND whose runtime request is still `live`
 * remain actionable; completed, cancelled, and expired items show their resolved state.
 */
export function projectMobileApprovalTurnItem(
  turnItem: MobileApprovalTurnItemInput,
  liveApprovals: ReadonlyArray<Pick<ThreadPendingApproval, "requestId" | "responseCapability">>,
  labels: MobileApprovalStatusLabels,
): MobileApprovalCard {
  const title = turnItem.title ?? labels.fallbackTitle;
  const command = turnItem.prompt ?? turnItem.title ?? turnItem.requestId;

  if (turnItem.status === "completed") {
    return {
      id: turnItem.requestId,
      title,
      badge: labels.completed,
      command,
      canApprove: false,
    };
  }
  if (turnItem.status === "cancelled") {
    return {
      id: turnItem.requestId,
      title,
      badge: labels.cancelled,
      command,
      canApprove: false,
    };
  }
  if (turnItem.status === "waiting") {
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
  return {
    id: turnItem.requestId,
    title,
    badge: labels.completed,
    command,
    canApprove: false,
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
 * Determines whether a pending attention card can be directly approved from mobile.
 * - `runtime_approval`: only when the underlying thread request is live.
 * - `automation_approval`: only when a single unambiguous eligible automation grant exists.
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
  readonly selectedGrant?: Pick<AutomationGrant, "grantId" | "revision"> | undefined;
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
    selectedGrant,
    newId,
  } = input;

  const matched = rawPendingAttention.find(
    (item) => item.runtimeRequestId === requestId || item.id === requestId,
  );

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

  if (matched?.workItemId && matched.runtimeRequestId) {
    const attempt = selectCurrentWorkAttempt(domainState, matched.workItemId);
    if (attempt?.childThreadId && attempt.childThreadId === matched.threadId) {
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
