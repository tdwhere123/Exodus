import {
  BotId,
  EnvironmentId,
  ProjectId,
  Revision,
  AutomationGrantId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ObservationDeliveryId,
  EntityVersion,
  RequestId,
  type WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { ToolId } from "@exodus/contracts/execution";
import { enforceUsageBudgetsInTx } from "../../execution/usage/usageBudget.ts";
import type {
  StartWorkerPayload,
  WorkAttempt,
  WorkItem,
  WorkPlacement,
} from "@exodus/contracts/work";
import {
  WorkflowRemoteReadTarget,
  type WorkflowRemoteReadApproval,
  type WorkflowRemoteReadReview,
  WorkflowRemoteReadPin,
} from "@exodus/contracts/workflow";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { readGrants } from "../../access/project-grants/remoteHostGrantLookup.ts";
import {
  canonicalJsonDigest,
  readInternalReceipt,
  fingerprintRequest,
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  AutomationDraftDecisionResult,
  AutomationGrantCeiling,
} from "@exodus/contracts/automation";
import {
  readObservationRuleInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import type { ReviewedRemoteScheduleAdmission } from "../../observation/fact-sink/workflowAdmissionPort.ts";
import { CLEANUP_PENDING, CLEANUP_CONFIRMED } from "../../host/connection/peer/peerLinkCleanup.ts";
import {
  assertWorkflowStepActiveInTx,
  resolveWorkflowStepAdmissionInTx,
} from "../../execution/binding/continuation/workflowStepCausality.ts";

const denied = { _tag: "permission_denied" } as const;

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const commonReview = {
  schemaVersion: Schema.Literal(1),
  botId: BotId,
  environmentId: EnvironmentId,
  remoteProjectId: ProjectId,
  planDigest: digest,
  hostGrantRevision: Revision,
  peerLinkDigest: digest,
  approvedBySessionId: Schema.NonEmptyString,
};
const automationReview = Schema.Struct({
  ...commonReview,
  kind: Schema.Literal("automation_remote_read"),
  runId: Schema.NonEmptyString,
  deliveryId: ObservationDeliveryId,
  ruleId: ObservationRuleId,
  ruleVersion: EntityVersion,
  subscriptionId: ObservationSubscriptionId,
  grantId: AutomationGrantId,
  grantRevision: Revision,
  approvalRequestId: RequestId,
  maxCostUnitsPerHour: WorkflowRemoteReadPin.fields.maxCostUnitsPerHour,
});
export const ReviewedRemoteScope = Schema.Union([
  Schema.Struct({ ...commonReview, kind: Schema.Literal("human_remote_read") }),
  automationReview,
]);
type AutomationReview = typeof automationReview.Type;
export type ReviewedRemoteScope = typeof ReviewedRemoteScope.Type;
export const encodeReviewedRemoteScope = Schema.encodeSync(
  Schema.fromJsonString(ReviewedRemoteScope),
);
const decodeScope = Schema.decodeUnknownOption(Schema.fromJsonString(ReviewedRemoteScope), {
  onExcessProperty: "error",
});

export const remoteReadToolIds = ["read", "grep", "find", "ls"].map((id) => ToolId.make(id));

export const isReadOnlyRemoteToolCeiling = (ids: ReadonlyArray<ToolId> | undefined) =>
  ids !== undefined &&
  ids.length > 0 &&
  new Set(ids).size === ids.length &&
  ids.every((id) => remoteReadToolIds.includes(id));

const readPeerLinkDigest = Effect.fn("WorkflowRemoteReview.readLink")(function* (
  target: WorkflowRemoteReadTarget,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const [peer] = yield* sql<{ readonly secret_name: string }>`
    SELECT secret_name FROM peer_environment_links
    WHERE environment_id = ${target.environmentId}
      AND access = 'full-access' AND fenced = 1 AND expires_at > ${now}
      AND (last_error IS NULL OR last_error NOT IN (${CLEANUP_PENDING}, ${CLEANUP_CONFIRMED}))
  `;
  if (!peer) return undefined;
  // Do not persist its internal name or credential.
  return canonicalJsonDigest([target.environmentId, peer.secret_name]);
});

const readReviewFacts = Effect.fn("WorkflowRemoteReview.readFacts")(function* (
  botId: BotId,
  target: WorkflowRemoteReadTarget,
) {
  const sql = yield* SqlClient.SqlClient;
  const peerLinkDigest = yield* readPeerLinkDigest(target);
  if (peerLinkDigest === undefined) return undefined;
  const [bot] = yield* sql`
    SELECT 1 FROM exodus_bots WHERE bot_id = ${botId}
      AND lifecycle = 'active' AND deletion_barrier_at IS NULL
  `;
  if (!bot) return undefined;
  const grant = (yield* readGrants(botId)).find(
    (candidate) =>
      candidate.status === "active" &&
      candidate.environmentId === target.environmentId &&
      candidate.projectId === target.remoteProjectId &&
      candidate.capabilityCeiling.includes("read") &&
      candidate.capabilityCeiling.includes("dispatch"),
  );
  if (!grant) return undefined;
  return {
    hostGrantRevision: Revision.make(grant.revision),
    peerLinkDigest,
  };
});

export const remoteReadTargetIsAvailableInTx = Effect.fn("WorkflowRemoteReview.available")(
  function* (botId: BotId, target: WorkflowRemoteReadTarget) {
    return (yield* readReviewFacts(botId, target)) !== undefined;
  },
);

export const pinReviewedRemoteScheduleInTx = Effect.fn("WorkflowRemoteReview.pinSchedule")(
  function* (
    botId: BotId,
    review: WorkflowRemoteReadReview,
    sessionId: string,
    requestId: RequestId,
  ) {
    const facts = yield* readReviewFacts(botId, review.target);
    if (!facts) return undefined;
    return {
      ...review,
      botId,
      ...facts,
      approvedBySessionId: sessionId,
      approvalRequestId: requestId,
    } satisfies WorkflowRemoteReadPin;
  },
);

export const freezeReviewedRemoteScopeInTx = Effect.fn("WorkflowRemoteReview.freeze")(function* (
  botId: BotId,
  approval: WorkflowRemoteReadApproval,
  sessionId: string,
) {
  const facts = yield* readReviewFacts(botId, approval.target);
  if (facts === undefined) return undefined;
  return {
    schemaVersion: 1,
    kind: "human_remote_read",
    botId,
    ...approval.target,
    planDigest: approval.planDigest,
    ...facts,
    approvedBySessionId: sessionId,
  } satisfies ReviewedRemoteScope;
});

export const readReviewedRemoteScopeInTx = Effect.fn("WorkflowRemoteReview.read")(function* (
  runId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly reviewed_remote_scope_json: string | null }>`
    SELECT reviewed_remote_scope_json FROM workflow_runs WHERE run_id = ${runId}
  `;
  return Option.getOrUndefined(decodeScope(row?.reviewed_remote_scope_json));
});

const scopeReview = (scope: AutomationReview) => ({
  target: { environmentId: scope.environmentId, remoteProjectId: scope.remoteProjectId },
  planDigest: scope.planDigest,
  maxCostUnitsPerHour: scope.maxCostUnitsPerHour,
});

const scopePin = (scope: AutomationReview): WorkflowRemoteReadPin => ({
  ...scopeReview(scope),
  botId: scope.botId,
  hostGrantRevision: scope.hostGrantRevision,
  peerLinkDigest: scope.peerLinkDigest,
  approvedBySessionId: scope.approvedBySessionId,
  approvalRequestId: scope.approvalRequestId,
});

const decodeDecision = Schema.decodeUnknownOption(AutomationDraftDecisionResult);
const decodeCeiling = Schema.decodeUnknownOption(Schema.fromJsonString(AutomationGrantCeiling));

// Only the original successful human draft decision may authorize a recurring schedule.
const decisionIsCurrent = Effect.fn("WorkflowRemoteReview.decision")(function* (
  scope: AutomationReview,
) {
  const sql = yield* SqlClient.SqlClient;
  const stored = yield* readInternalReceipt(sql, scope.approvalRequestId).pipe(Effect.option);
  if (Option.isNone(stored)) return false;
  const receipt = stored.value;
  if (
    !receipt ||
    receipt.command !== "automation.draft.decide" ||
    receipt.receipt.outcome.kind !== "success"
  )
    return false;
  const decision = Option.getOrUndefined(decodeDecision(receipt.receipt.outcome.value));
  if (
    decision?.status !== "active" ||
    decision.ruleId !== scope.ruleId ||
    decision.subscriptionId !== scope.subscriptionId ||
    decision.grantId !== scope.grantId ||
    decision.version !== scope.ruleVersion
  )
    return false;
  const fingerprint = fingerprintRequest({
    command: receipt.command,
    payload: {
      ref: decision.ref,
      approve: true,
      remoteReadReview: scopeReview(scope),
      reviewedBySessionId: scope.approvedBySessionId,
    },
  });
  return (
    receipt.requestDigest === fingerprint.requestDigest &&
    receipt.payloadHash === fingerprint.payloadHash
  );
});

const liveScheduleCeiling = Effect.fn("WorkflowRemoteReview.scheduleCeiling")(function* (
  scope: AutomationReview,
) {
  const sql = yield* SqlClient.SqlClient;
  const [grant] = yield* sql<{ readonly ceiling: string }>`
    SELECT ceiling_json AS ceiling FROM exodus_automation_grants
    WHERE grant_id = ${scope.grantId} AND bot_id = ${scope.botId} AND project_id IS NULL
      AND revision = ${scope.grantRevision} AND revoked_at IS NULL
      AND command_request_id = ${scope.approvalRequestId}
  `;
  if (scope.grantRevision !== 1 || !grant) return;
  const ceiling = Option.getOrUndefined(decodeCeiling(grant.ceiling));
  if (
    !ceiling ||
    ceiling.allowWebhook ||
    ceiling.allowOfflineCatchup ||
    ceiling.summaryTransform ||
    ceiling.quotaWindowMs !== 3_600_000 ||
    ceiling.maxCostUnitsPerWindow !== scope.maxCostUnitsPerHour ||
    !isReadOnlyRemoteToolCeiling(ceiling.allowedToolIds)
  )
    return;
  return ceiling;
});

const liveScheduleIsCurrent = Effect.fn("WorkflowRemoteReview.schedule")(function* (
  scope: AutomationReview,
) {
  const rule = yield* readObservationRuleInTx(scope.ruleId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.undefined }),
  );
  const sub = yield* readSubscriptionInTx(scope.subscriptionId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.undefined }),
  );
  const ceiling = yield* liveScheduleCeiling(scope);
  if (
    !rule ||
    !sub ||
    !ceiling ||
    rule.status !== "active" ||
    sub.status !== "active" ||
    rule.version !== scope.ruleVersion ||
    rule.grantRevision !== scope.grantRevision ||
    rule.grantId !== scope.grantId ||
    rule.subscriptionId !== scope.subscriptionId ||
    rule.responsibleBotId !== scope.botId ||
    rule.targetProjectId !== null ||
    rule.executorKind !== "deterministic_workflow" ||
    rule.offlineCatchupEnabled ||
    rule.action.workflowPlanDigest !== scope.planDigest ||
    rule.action.toolIds.length !== 0 ||
    rule.action.externalMcp !== undefined ||
    (rule.action.allowedSkillIds?.length ?? 0) !== 0 ||
    rule.action.matterId !== undefined ||
    canonicalJsonDigest(rule.action.remoteReadPin ?? null) !==
      canonicalJsonDigest(scopePin(scope)) ||
    rule.action.audience.kind !== "bot_private" ||
    rule.action.audience.botId !== scope.botId ||
    sub.sourceKind !== "builtin.schedule" ||
    sub.ownerKind !== "bot_private" ||
    sub.ownerId !== scope.botId ||
    sub.exclusiveBotId !== scope.botId ||
    sub.projectId !== null ||
    sub.credentialScopeKey !== "local" ||
    sub.schedule === null
  )
    return false;
  const action = ceiling.allowedActions[0];
  const selector = ceiling.sourceSelectors[0];
  return (
    ceiling.allowedActions.length === 1 &&
    ceiling.sourceSelectors.length === 1 &&
    action?.executorKind === "deterministic_workflow" &&
    action.workflowName === rule.workflowName &&
    action.workflowVersion === rule.action.workflowVersion &&
    action.workflowPlanDigest === scope.planDigest &&
    canonicalJsonDigest(action.remoteReadPin ?? null) === canonicalJsonDigest(scopePin(scope)) &&
    canonicalJsonDigest(action.audience) === canonicalJsonDigest(rule.action.audience) &&
    selector?.ownerKind === "bot_private" &&
    selector.botId === scope.botId &&
    selector.sourceKind === sub.sourceKind &&
    selector.subscription?.subscriptionId === sub.subscriptionId &&
    selector.subscription.ruleId === rule.ruleId &&
    selector.subscription.targetKey === sub.targetKey &&
    selector.subscription.filterDigest === sub.filterDigest &&
    selector.subscription.scheduleDigest === canonicalJsonDigest(sub.schedule)
  );
});

const claimedScheduleIsCurrent = Effect.fn("WorkflowRemoteReview.claimedSchedule")(function* (
  scope: AutomationReview,
) {
  const sql = yield* SqlClient.SqlClient;
  const [claim] = yield* sql<{ readonly pinJson: string | null }>`
    SELECT json_extract(delivery.sealed_action_json, '$.action.remoteReadPin') AS pinJson
    FROM exodus_observation_deliveries AS delivery
    JOIN workflow_runs AS run ON run.run_id = delivery.execution_ref
    JOIN exodus_observation_rules AS rule ON rule.rule_id = delivery.rule_id
    WHERE delivery.delivery_id = ${scope.deliveryId} AND delivery.execution_ref = ${scope.runId}
      AND delivery.channel = 'deterministic_execution' AND delivery.claim_generation IS NOT NULL
      AND delivery.rule_id = ${scope.ruleId} AND delivery.rule_version = ${scope.ruleVersion}
      AND delivery.subscription_id = ${scope.subscriptionId}
      AND delivery.grant_id = ${scope.grantId} AND delivery.grant_revision = ${scope.grantRevision}
      AND json_extract(delivery.sealed_action_json, '$.causalDepth') = 0
      AND json_extract(delivery.sealed_action_json, '$.causalParentId') IS NULL
      AND json_array_length(delivery.sealed_action_json, '$.disclosures') = 0
      AND json_extract(delivery.sealed_action_json, '$.target.botId') = ${scope.botId}
      AND json_extract(delivery.sealed_action_json, '$.target.projectId') IS NULL
      AND run.parent_run_id IS NULL AND run.workflow = rule.workflow_name
      AND run.version = json_extract(rule.action_json, '$.workflowVersion')
  `;
  const pin = Option.getOrUndefined(decodeRemotePin(claim?.pinJson));
  return pin !== undefined && canonicalJsonDigest(pin) === canonicalJsonDigest(scopePin(scope));
});
const decodeRemotePin = Schema.decodeUnknownOption(Schema.fromJsonString(WorkflowRemoteReadPin));

export const freezeReviewedScheduleScopeInTx = Effect.fn("WorkflowRemoteReview.freezeSchedule")(
  function* (admission: ReviewedRemoteScheduleAdmission, runId: string) {
    const { pin, ...identity } = admission;
    const { target, ...rest } = pin;
    const scope: AutomationReview = {
      ...identity,
      ...rest,
      ...target,
      runId,
      schemaVersion: 1,
      kind: "automation_remote_read",
    };
    if (!(yield* decisionIsCurrent(scope)) || !(yield* liveScheduleIsCurrent(scope)))
      return undefined;
    const facts = yield* readReviewFacts(scope.botId, scope);
    return facts?.hostGrantRevision === scope.hostGrantRevision &&
      facts.peerLinkDigest === scope.peerLinkDigest
      ? scope
      : undefined;
  },
);

export const reviewedRemoteScopeIsCurrentInTx = Effect.fn("WorkflowRemoteReview.current")(
  function* (scope: ReviewedRemoteScope) {
    const facts = yield* readReviewFacts(scope.botId, scope);
    return (
      facts !== undefined &&
      facts.hostGrantRevision === scope.hostGrantRevision &&
      facts.peerLinkDigest === scope.peerLinkDigest &&
      (scope.kind === "human_remote_read" ||
        ((yield* decisionIsCurrent(scope)) &&
          (yield* liveScheduleIsCurrent(scope)) &&
          (yield* claimedScheduleIsCurrent(scope))))
    );
  },
);

export const matchesReviewedRemoteScope = (
  scope: ReviewedRemoteScope,
  input: {
    readonly botId: BotId;
    readonly environmentId: string;
    readonly remoteProjectId: ProjectId | null;
  },
) =>
  scope.botId === input.botId &&
  scope.environmentId === input.environmentId &&
  scope.remoteProjectId === input.remoteProjectId;

export const reviewedRemoteLinkIsCurrentInTx = Effect.fn("WorkflowRemoteReview.linkCurrent")(
  function* (scope: ReviewedRemoteScope) {
    return (yield* readPeerLinkDigest(scope)) === scope.peerLinkDigest;
  },
);

export const authorizeReviewedWorkflowRemoteInTx = Effect.fn("WorkflowRemoteReview.admitWorker")(
  function* (input: {
    readonly payload: StartWorkerPayload;
    readonly placement: WorkPlacement;
    readonly runId: string;
    readonly stepName: string;
    readonly ancestorBotIds?: ReadonlyArray<BotId> | undefined;
    readonly allowedToolIds: ReadonlyArray<ToolId>;
  }) {
    const { payload, placement, runId, stepName } = input;
    const origin = payload.origin;
    const scope = yield* readReviewedRemoteScopeInTx(runId);
    if (
      !scope ||
      !matchesReviewedRemoteScope(scope, {
        botId: payload.responsibleBotId,
        environmentId: placement.targetEnvironmentId,
        remoteProjectId: placement.remoteProjectId,
      }) ||
      payload.targetEnvironmentId !== scope.environmentId ||
      payload.remoteProjectId !== scope.remoteProjectId ||
      payload.projectId !== null ||
      placement.workspaceStrategy !== "project_root" ||
      origin.bindingId !== null ||
      origin.conversationId !== null ||
      origin.messageId !== null ||
      origin.initiator.kind !== "workflow_step" ||
      origin.initiator.runId !== runId ||
      origin.initiator.stepName !== stepName ||
      origin.audience.kind !== "bot_private" ||
      origin.audience.botId !== scope.botId ||
      (input.ancestorBotIds?.length ?? 0) > 0 ||
      payload.parentRunId != null ||
      payload.modelSelection !== undefined ||
      payload.outputSchema !== undefined ||
      payload.externalMcp !== undefined ||
      payload.requiredArtifacts !== undefined ||
      (payload.explicitSources?.length ?? 0) > 0 ||
      (payload.allowedSkillIds?.length ?? 0) > 0 ||
      !isReadOnlyRemoteToolCeiling(payload.allowedToolIds) ||
      !isReadOnlyRemoteToolCeiling(input.allowedToolIds) ||
      !(yield* reviewedRemoteScopeIsCurrentInTx(scope))
    )
      return yield* Effect.fail(denied);
    const sql = yield* SqlClient.SqlClient;
    const [fresh] = yield* sql`
      SELECT 1 FROM workflow_steps WHERE run_id = ${runId} AND name = ${stepName}
        AND kind = 'agent' AND status = 'running' AND attempts = 1
        AND formal_remote_attempt_id IS NULL
    `;
    if (!fresh) return yield* Effect.fail(denied);
    const authority = yield* resolveWorkflowStepAdmissionInTx({
      payload,
      runId,
      stepName,
      resolvedAudience: origin.audience,
      resumeWorkItem: undefined,
      retry: undefined,
    });
    const ref = authority.automation?.automationGrant;
    const validAuthority =
      scope.kind === "human_remote_read"
        ? ref === undefined
        : ref?.grantId === scope.grantId &&
          ref.grantRevision === scope.grantRevision &&
          ref.actionVersion === scope.ruleVersion &&
          isReadOnlyRemoteToolCeiling(authority.automationToolIds) &&
          input.allowedToolIds.every((id) => authority.automationToolIds?.includes(id));
    if (!validAuthority || authority.workerCausality.roots.length !== 1)
      return yield* Effect.fail(denied);
    return authority.workItemCausality;
  },
);

export const bindReviewedRemoteAttemptInTx = Effect.fn("WorkflowRemoteReview.bindAttempt")(
  function* (runId: string, stepName: string, attemptId: WorkAttemptId) {
    const sql = yield* SqlClient.SqlClient;
    const [bound] = yield* sql`
      UPDATE workflow_steps SET formal_remote_attempt_id = ${attemptId}
      WHERE run_id = ${runId} AND name = ${stepName} AND status = 'running'
        AND attempts = 1 AND formal_remote_attempt_id IS NULL
      RETURNING formal_remote_attempt_id
    `;
    if (!bound) return yield* Effect.fail(denied);
  },
);

export const readBoundReviewedRemoteScopeInTx = Effect.fn("WorkflowRemoteReview.bound")(function* (
  attempt: WorkAttempt,
  work: WorkItem,
) {
  const origin = work.origin.initiator;
  if (origin.kind !== "workflow_step" || work.currentAttemptId !== attempt.attemptId)
    return undefined;
  const sql = yield* SqlClient.SqlClient;
  const [step] = yield* sql`
      SELECT 1 FROM workflow_steps AS step
      JOIN exodus_execution_bindings AS binding ON binding.binding_id = ${attempt.bindingId}
        AND binding.thread_id = ${attempt.childThreadId} AND binding.bot_id = ${work.responsibleBotId}
        AND binding.kind = 'ephemeral_worker' AND binding.status = 'valid'
        AND binding.environment_id = ${attempt.targetEnvironmentId ?? "local"}
        AND binding.project_id IS ${attempt.remoteProjectId ?? null}
      WHERE step.run_id = ${origin.runId} AND step.name = ${origin.stepName}
        AND step.formal_remote_attempt_id = ${attempt.attemptId}
    `;
  if (!step) return undefined;
  const scope = yield* readReviewedRemoteScopeInTx(origin.runId);
  if (
    !scope ||
    !matchesReviewedRemoteScope(scope, {
      botId: work.responsibleBotId,
      environmentId: attempt.targetEnvironmentId ?? "local",
      remoteProjectId: attempt.remoteProjectId ?? null,
    }) ||
    work.targetEnvironmentId !== scope.environmentId ||
    work.remoteProjectId !== scope.remoteProjectId ||
    work.projectId !== null ||
    (attempt.workspaceStrategy ?? "project_root") !== "project_root" ||
    attempt.dispatchReceiptKey == null ||
    !isReadOnlyRemoteToolCeiling(attempt.remoteAllowedToolIds)
  )
    return undefined;
  return scope;
});

export const reviewedWorkflowRemoteMayDispatchInTx = Effect.fn("WorkflowRemoteReview.mayDispatch")(
  function* (attempt: WorkAttempt, work: WorkItem) {
    const origin = work.origin.initiator;
    if (origin.kind !== "workflow_step") return true;
    const scope = yield* readBoundReviewedRemoteScopeInTx(attempt, work);
    if (!scope || !(yield* reviewedRemoteScopeIsCurrentInTx(scope))) return false;
    const authority = yield* assertWorkflowStepActiveInTx(origin.runId, origin.stepName).pipe(
      Effect.option,
    );
    return (
      Option.isSome(authority) &&
      authority.value.lineage.length === 1 &&
      (scope.kind === "human_remote_read"
        ? authority.value.kind === "native"
        : authority.value.kind === "automation" &&
          authority.value.delivery.deliveryId === scope.deliveryId &&
          authority.value.delivery.grantId === scope.grantId &&
          authority.value.delivery.grantRevision === scope.grantRevision)
    );
  },
);

// Only the exact admitted Attempt may exclude its own unresolved reservation,
// never its actual ledger or any other work. This runs before the first call.
export const reviewedRemoteBudgetAtReserveInTx = Effect.fn("WorkflowRemoteReview.reserveBudget")(
  function* (attempt: WorkAttempt, work: WorkItem) {
    if (work.origin.initiator.kind !== "workflow_step") return undefined;
    if (
      attempt.phase !== "accepted" ||
      !(yield* reviewedWorkflowRemoteMayDispatchInTx(attempt, work))
    )
      return { reason: "The reviewed remote Worker is no longer eligible." };
    const scope = yield* readBoundReviewedRemoteScopeInTx(attempt, work);
    if (!scope) return { reason: "The reviewed remote Worker is no longer eligible." };
    return yield* enforceUsageBudgetsInTx({
      botId: work.responsibleBotId,
      maxCostUnitsPerWindow:
        scope.kind === "automation_remote_read" ? scope.maxCostUnitsPerHour : null,
      quotaWindowMs: scope.kind === "automation_remote_read" ? 3_600_000 : 0,
      verifiedRemoteReservationAttempt: attempt.attemptId,
    });
  },
);

// A nonnull historical marker is never allowed to fall back to a local Worker,
// even if its JSON becomes unreadable or the registered definition changes.
export const hasReviewedRemoteRunInTx = Effect.fn("WorkflowRemoteReview.hasScope")(function* (
  runId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`SELECT 1 FROM workflow_runs
    WHERE run_id = ${runId} AND reviewed_remote_scope_json IS NOT NULL`;
  return row !== undefined;
});
