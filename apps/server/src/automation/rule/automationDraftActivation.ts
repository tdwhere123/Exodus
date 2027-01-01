import type {
  AutomationDraftReceipt,
  AutomationDraftCreateReceipt,
  AutomationDraftDecisionResult,
  AutomationRuleAction,
  AutomationGrantCeiling,
} from "@exodus/contracts/automation";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import {
  type WorkflowPlanConfirmationResult,
  type WorkflowRemoteReadReview,
  type WorkflowRemoteReadPin,
} from "@exodus/contracts/workflow";
import {
  AutomationGrantId,
  ObservationRuleId,
  NonNegativeInt,
  PositiveInt,
  type RequestId,
} from "@exodus/contracts/protocol/identity";
import {
  EnvironmentSourceRegistry,
  BUILTIN_OBSERVATION_SOURCE_KINDS,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { notifyObservationCommitted } from "../../observation/truth/observationStore.ts";
import { putOrRevokeGrantInTx, confirmProposalInTx } from "../grant/automationGrants.ts";
import { createRule } from "./automationRuleCrud.ts";
import { pinReviewedRemoteScheduleInTx } from "../../work/remote/reviewedRemoteScope.ts";
import {
  draftDenied,
  draftInvalid,
  resolveApprovedSubscription,
  sourceSelector,
} from "./automationDraftSource.ts";

export const validateDraftOwner = Effect.fn("AutomationDraft.validateOwner")(function* (
  data: AutomationDraftReceipt,
  auth: SourceAuthorization["Service"],
) {
  const caller = yield* auth.readLiveCallerByThread(data.threadId);
  if (
    !caller ||
    caller.kind !== "bot_main" ||
    caller.botId !== data.botId ||
    caller.bindingId !== data.bindingId ||
    caller.generation !== data.bindingGeneration ||
    caller.projectId !== data.projectId ||
    caller.conversationId !== data.conversationId
  )
    return yield* Effect.fail(draftDenied);
  if (
    data.projectId !== null &&
    (yield* auth.checkProjectAccessReadOnly(caller, data.projectId)).decision !== "allow"
  )
    return yield* Effect.fail(draftDenied);
});

function approvedRuleAction(
  data: AutomationDraftCreateReceipt,
  workflow?: WorkflowPlanConfirmationResult,
  remoteReadPin?: WorkflowRemoteReadPin,
): AutomationRuleAction {
  const { execution, title } = data.draft;
  const common = {
    schemaVersion: 1 as const,
    subject: title,
    audience: { kind: "bot_private" as const, botId: data.botId },
    reportTargetConversationId: data.conversationId,
  };
  if (execution.kind === "workflow") {
    if (!workflow?.registered) throw new Error("Workflow not confirmed.");
    return {
      ...common,
      executorKind: "deterministic_workflow",
      params: execution.input ?? {},
      toolIds: [],
      workflowVersion: workflow.version,
      workflowPlanDigest: workflow.planDigest,
      ...(remoteReadPin === undefined ? {} : { remoteReadPin }),
    };
  }
  return {
    ...common,
    executorKind: "bot_worker",
    params: { prompt: execution.prompt },
    // The claimed occurrence's event search/read tools are always pinned by Worker admission.
    toolIds: data.toolIds.filter(
      (id) => !id.endsWith("__exodus_events_search") && !id.endsWith("__exodus_events_read"),
    ),
    allowedSkillIds: [],
  };
}

/** Derive the exact grant from the reviewed draft, never from Model-specified permissions. */
function approvedGrantCeiling(
  data: AutomationDraftCreateReceipt,
  subscription: ObservationSubscription,
  rule: ObservationRule,
  action: AutomationRuleAction,
  workflow: WorkflowPlanConfirmationResult | undefined,
  workerCount: number,
): AutomationGrantCeiling {
  const audience = action.audience;
  const interval =
    subscription.schedule?.type === "interval"
      ? subscription.schedule.everyMs
      : subscription.schedule?.type === "fixed_time"
        ? 23 * 3_600_000
        : 0;
  return {
    schemaVersion: 1,
    sourceSelectors: [sourceSelector(subscription, rule.ruleId)],
    triggers: [subscription.sourceKind],
    allowedActions: workflow
      ? [
          {
            schemaVersion: 1,
            executorKind: "deterministic_workflow",
            workflowName: workflow.workflow,
            workflowVersion: workflow.version,
            workflowPlanDigest: workflow.planDigest,
            ...(action.remoteReadPin === undefined ? {} : { remoteReadPin: action.remoteReadPin }),
            audience,
          },
        ]
      : [
          {
            schemaVersion: 1,
            executorKind: "bot_worker",
            toolIds: action.toolIds,
            allowedSkillIds: [],
            audience,
          },
        ],
    allowedToolIds: data.toolIds,
    allowedAudiences: [audience],
    allowedReportConversationIds: [data.conversationId],
    runtimeCeiling: { maxRuntimeMode: "approval-required" },
    minIntervalMs: NonNegativeInt.make(interval),
    quotaWindowMs: rule.quotaWindowMs,
    maxRunsPerWindow: rule.maxWakesPerWindow,
    maxCostUnitsPerWindow: action.remoteReadPin?.maxCostUnitsPerHour ?? null,
    maxConcurrency: PositiveInt.make(workerCount ? Math.min(4, workerCount) : 1),
    // One claimed delivery plus the reviewed, finite Worker nodes. Sequential
    // admitted Workers advance causal depth; the grant cannot admit new nodes.
    maxDepth: NonNegativeInt.make(workerCount),
    maxFanOut: PositiveInt.make(1 + workerCount),
    allowWebhook:
      subscription.sourceKind === "webhook" ||
      subscription.sourceKind === BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
    allowOfflineCatchup: false,
  };
}

/** Compose existing grant / rule admission within one SQL transaction; no independent scheduler. */
export const activateAutomationDraft = Effect.fn("AutomationDraft.activate")(function* (
  data: AutomationDraftCreateReceipt,
  requestId: RequestId,
  auth: SourceAuthorization["Service"],
  registry: EnvironmentSourceRegistry["Service"] | undefined,
  workflow: WorkflowPlanConfirmationResult | undefined,
  workerCount: number,
  remoteReview?:
    | { readonly review: WorkflowRemoteReadReview; readonly sessionId: string }
    | undefined,
) {
  yield* validateDraftOwner(data, auth);
  const now = DateTime.formatIso(yield* DateTime.now);
  const draftRemote =
    data.draft.execution.kind === "workflow" ? data.draft.execution.remoteRead : undefined;
  if ((draftRemote === undefined) !== (remoteReview === undefined))
    return yield* Effect.fail(draftDenied);
  let pin: WorkflowRemoteReadPin | undefined;
  if (draftRemote !== undefined && remoteReview !== undefined) {
    if (
      !workflow?.registered ||
      data.projectId !== null ||
      data.draft.trigger.kind !== "schedule" ||
      data.draft.execution.readProjectFiles ||
      canonicalJsonDigest({ ...draftRemote, planDigest: workflow.planDigest }) !==
        canonicalJsonDigest(remoteReview.review)
    )
      return yield* Effect.fail(draftDenied);
    pin = yield* pinReviewedRemoteScheduleInTx(
      data.botId,
      remoteReview.review,
      remoteReview.sessionId,
      requestId,
    );
    if (!pin) return yield* Effect.fail(draftDenied);
  }
  const action = approvedRuleAction(data, workflow, pin);
  const identity = canonicalJsonDigest(data.ref);
  const ruleId = ObservationRuleId.make("bot-automation:" + identity);
  const grantId = AutomationGrantId.make("bot-automation:" + identity);
  const subscription = yield* resolveApprovedSubscription(data, identity, requestId, now, registry);
  const { rule } = yield* createRule(
    {
      command: "automation.rule.create",
      requestId,
      payload: {
        ruleId,
        subscriptionId: subscription.subscriptionId,
        executorKind: action.executorKind,
        responsibleBotId: data.botId,
        targetProjectId: data.projectId,
        workflowName: workflow?.workflow ?? null,
        action,
        reportTargetConversationId: data.conversationId,
        coalesceWindowMs: NonNegativeInt.make(0),
        offlineCatchupEnabled: false,
        maxWakesPerWindow: PositiveInt.make(data.maxRunsPerHour),
        quotaWindowMs: PositiveInt.make(3_600_000),
      },
    },
    now,
    registry,
    "bot",
  );
  if (rule.status !== "awaiting_approval" || rule.pendingProposal === null)
    return yield* Effect.fail(draftInvalid);
  const ceiling = approvedGrantCeiling(data, subscription, rule, action, workflow, workerCount);
  const grantPayload = { grantId, botId: data.botId, projectId: data.projectId, ceiling };
  const { value: grant } = yield* putOrRevokeGrantInTx(
    {
      command: "automation.putGrant",
      requestId,
      expectedVersion: null,
      payload: grantPayload,
    },
    { revoke: false, input: grantPayload },
    now,
  );
  const payload = {
    ruleId,
    subscriptionId: subscription.subscriptionId,
    grantId,
    expectedGrantRevision: grant.revision,
    proposalDigest: rule.pendingProposal.proposalDigest,
    proposalRequestId: rule.pendingProposal.requestId,
  };
  const confirmed = yield* confirmProposalInTx(
    {
      command: "automation.confirmProposal",
      requestId,
      expectedVersion: rule.version,
      payload,
    },
    payload,
    now,
    registry,
  );
  const sql = yield* SqlClient.SqlClient;
  yield* sql.afterCommit(notifyObservationCommitted);
  return {
    ref: data.ref,
    status: "active",
    ruleId,
    grantId,
    subscriptionId: subscription.subscriptionId,
    version: confirmed.value.version,
  } satisfies AutomationDraftDecisionResult;
});
