import {
  NonNegativeInt,
  PositiveInt,
  EntityVersion,
  ObservationRuleId,
  type ConversationId,
  type ObservationDeliveryId,
  type RequestId,
  type Revision,
} from "@exodus/contracts/protocol/identity";
import {
  AutomationRuleAction,
  AutomationRuleProposal,
  type AutomationConfirmProposalCommand,
  type AutomationRuleCreateCommand,
  type AutomationRulePauseCommand,
  type AutomationRulePolicyPatch,
  type AutomationRuleResumeCommand,
  type AutomationRuleRevokeCommand,
  type AutomationRuleUpdateCommand,
  type AutomationSetPausedCommand,
} from "@exodus/contracts/automation";
import { ObservationRule, type ObservationInstant } from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  appendObservationChangeInTx,
  createRuleInTx,
  readObservationDeliveryInTx,
  readObservationRuleInTx,
} from "../../observation/truth/observationStore.ts";
import {
  automationProposalDigest,
  checkRuleActivationInTx,
  resolvedRuleReportTarget,
  validateReportTargetConversationInTx,
} from "./automationRuleActivation.ts";

type Registry = EnvironmentSourceRegistry["Service"] | undefined;
type SetRuleStatusCommand =
  | typeof AutomationRulePauseCommand
  | typeof AutomationRuleResumeCommand
  | typeof AutomationSetPausedCommand;
type RuleMutation = CommandEnvelope<
  | typeof AutomationConfirmProposalCommand
  | typeof AutomationRuleRevokeCommand
  | typeof AutomationRuleUpdateCommand
  | SetRuleStatusCommand
>;
const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const denied = { _tag: "permission_denied" } as const;
const decodeRule = Schema.decodeUnknownEffect(ObservationRule);
const encodeAction = Schema.encodeEffect(Schema.fromJsonString(AutomationRuleAction));
const encodeProposal = Schema.encodeEffect(Schema.fromJsonString(AutomationRuleProposal));

function propose(
  candidate: Pick<ObservationRule, "action" | keyof AutomationRulePolicyPatch>,
  version: EntityVersion,
  grantRevision: Revision | null,
  requestId: RequestId,
): AutomationRuleProposal {
  const { action, coalesceWindowMs, offlineCatchupEnabled, maxWakesPerWindow, quotaWindowMs } =
    candidate;
  const policy = { coalesceWindowMs, offlineCatchupEnabled, maxWakesPerWindow, quotaWindowMs };
  return {
    schemaVersion: 1,
    proposalDigest: automationProposalDigest(action, policy),
    expectedRuleVersion: version,
    expectedGrantRevision: grantRevision,
    requestId,
    proposedAction: action,
    proposedPolicy: policy,
  };
}

function syncRuleReportTarget(input: {
  readonly action: ObservationRule["action"];
  readonly explicitTarget: ConversationId | null | undefined;
  readonly hasExplicitActionTarget: boolean;
  readonly previousTarget?: ConversationId | null;
}) {
  const { action, explicitTarget, hasExplicitActionTarget, previousTarget = null } = input;
  if (
    explicitTarget !== undefined &&
    hasExplicitActionTarget &&
    action.reportTargetConversationId !== undefined &&
    explicitTarget !== action.reportTargetConversationId
  ) {
    return { ok: false } as const;
  }
  const target =
    explicitTarget !== undefined
      ? explicitTarget
      : hasExplicitActionTarget && action.reportTargetConversationId !== undefined
        ? action.reportTargetConversationId
        : previousTarget;
  const { reportTargetConversationId: _omitted, ...actionRest } = action;
  const normalizedAction: ObservationRule["action"] =
    target !== null
      ? { ...actionRest, reportTargetConversationId: target }
      : previousTarget !== null || action.reportTargetConversationId === null
        ? { ...actionRest, reportTargetConversationId: null }
        : actionRest;
  return {
    ok: true,
    action: normalizedAction,
    reportTargetConversationId: target,
  } as const;
}

export const createRule = Effect.fn("ObservationCrud.createRule")(function* (
  { payload, requestId }: CommandEnvelope<typeof AutomationRuleCreateCommand>,
  now: ObservationInstant,
  registry: Registry,
  creatorKind: "user" | "bot" = "user",
) {
  const sql = yield* SqlClient.SqlClient;
  const ruleId = payload.ruleId ?? ObservationRuleId.make(uuidV4Unsafe());
  if ((yield* readObservationRuleInTx(ruleId)) !== undefined) {
    return yield* Effect.fail(invalidated);
  }
  const synced = syncRuleReportTarget({
    action: payload.action,
    explicitTarget: payload.reportTargetConversationId,
    hasExplicitActionTarget: payload.action.reportTargetConversationId !== undefined,
  });
  if (!synced.ok) return yield* Effect.fail(invalidated);
  const {
    reportTargetConversationId: _ignoredTarget,
    action: _ignoredAction,
    ...restPayload
  } = payload;
  const version = EntityVersion.make(1);
  const policy = {
    coalesceWindowMs: payload.coalesceWindowMs ?? NonNegativeInt.make(0),
    offlineCatchupEnabled: payload.offlineCatchupEnabled ?? false,
    maxWakesPerWindow: payload.maxWakesPerWindow ?? PositiveInt.make(10),
    quotaWindowMs: payload.quotaWindowMs ?? PositiveInt.make(3_600_000),
  };
  const proposal = propose({ action: synced.action, ...policy }, version, null, requestId);
  const candidate = yield* decodeRule({
    ...restPayload,
    action: synced.action,
    ...(synced.reportTargetConversationId === null
      ? {}
      : { reportTargetConversationId: synced.reportTargetConversationId }),
    ruleId,
    creatorKind,
    grantId: null,
    grantRevision: null,
    resumeAfterSequence: null,
    ...policy,
    status: "awaiting_approval",
    pendingProposal: proposal,
    version,
    createdAt: now,
    updatedAt: now,
  }).pipe(Effect.mapError(() => unavailable));

  if (candidate.responsibleBotId !== null) {
    const [bot] = yield* sql`
      SELECT 1 FROM exodus_bots WHERE bot_id = ${candidate.responsibleBotId}
        AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    `;
    if (bot === undefined) return yield* Effect.fail(invalidated);
  }
  if (candidate.targetProjectId !== null) {
    const [project] = yield* sql`
      SELECT 1 FROM exodus_projects
      WHERE project_id = ${candidate.targetProjectId} AND deleted_at IS NULL
    `;
    if (project === undefined) return yield* Effect.fail(invalidated);
  }
  if (synced.reportTargetConversationId !== null) {
    yield* validateReportTargetConversationInTx(synced.reportTargetConversationId);
  }
  const { grant, authorized } = yield* checkRuleActivationInTx(
    candidate,
    payload.grantId ?? null,
    registry,
  );
  const active = creatorKind === "user" && authorized && grant !== undefined;
  const rule = yield* createRuleInTx({
    ...candidate,
    grantId: active ? grant.grantId : null,
    grantRevision: active ? grant.revision : null,
    status: active ? "active" : "awaiting_approval",
    pendingProposal: active
      ? null
      : { ...proposal, expectedGrantRevision: grant?.revision ?? null },
  });
  return { rule, approvalRequired: !active };
});

export const readRuleForMutation = Effect.fn("ObservationCrud.readRuleForMutation")(function* (
  envelope: RuleMutation,
) {
  const rule = yield* readObservationRuleInTx(envelope.payload.ruleId);
  if (
    rule === undefined ||
    rule.subscriptionId !== envelope.payload.subscriptionId ||
    rule.status === "revoked" ||
    (rule.status === "unbound" && envelope.command !== "automation.rule.revoke")
  ) {
    return yield* Effect.fail(invalidated);
  }
  if (rule.version !== envelope.expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: envelope.expectedVersion,
      actualVersion: rule.version,
    } as const);
  }
  return rule;
});

export const writeRuleInTx = Effect.fn("ObservationCrud.writeRule")(function* (
  rule: ObservationRule,
  requestId: RequestId,
) {
  const sql = yield* SqlClient.SqlClient;
  const reportTargetConversationId = resolvedRuleReportTarget(rule);
  const { reportTargetConversationId: _ignoredRuleTarget, ...ruleRest } = rule;
  const syncedRule: ObservationRule =
    reportTargetConversationId === null ? ruleRest : { ...ruleRest, reportTargetConversationId };
  const action = yield* encodeAction(syncedRule.action);
  const proposal =
    syncedRule.pendingProposal === null ? null : yield* encodeProposal(syncedRule.pendingProposal);
  const [updated] = yield* sql`
    UPDATE exodus_observation_rules
    SET status = ${syncedRule.status}, action_json = ${action}, pending_proposal_json = ${proposal},
        grant_id = ${syncedRule.grantId}, grant_revision = ${syncedRule.grantRevision},
        report_target_conversation_id = ${reportTargetConversationId},
        coalesce_window_ms = ${syncedRule.coalesceWindowMs},
        offline_catchup_enabled = ${Number(syncedRule.offlineCatchupEnabled)},
        max_wakes_per_window = ${syncedRule.maxWakesPerWindow}, quota_window_ms = ${syncedRule.quotaWindowMs},
        resume_after_sequence = ${syncedRule.resumeAfterSequence},
        updated_at = ${syncedRule.updatedAt}, version = ${syncedRule.version}
    WHERE rule_id = ${syncedRule.ruleId} AND version = ${syncedRule.version - 1}
    RETURNING rule_id
  `;
  if (updated === undefined) return yield* Effect.fail(invalidated);
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "rule", value: syncedRule } },
    syncedRule.updatedAt,
    requestId,
  );
});

function widensRule(current: ObservationRule, next: ObservationRule): boolean {
  const currentTarget = resolvedRuleReportTarget(current);
  const nextTarget = resolvedRuleReportTarget(next);
  return (
    next.action.matterId !== current.action.matterId ||
    next.action.eventHandling !== current.action.eventHandling ||
    next.action.toolIds.some((tool) => !current.action.toolIds.includes(tool)) ||
    (next.action.allowedSkillIds ?? []).some(
      (id) => !current.action.allowedSkillIds?.includes(id),
    ) ||
    canonicalJsonDigest(next.action.externalMcp ?? null) !==
      canonicalJsonDigest(current.action.externalMcp ?? null) ||
    canonicalJsonDigest(next.action.audience) !== canonicalJsonDigest(current.action.audience) ||
    (nextTarget !== null && nextTarget !== currentTarget) ||
    next.action.executorKind !== current.action.executorKind ||
    next.action.workflowVersion !== current.action.workflowVersion ||
    next.action.workflowPlanDigest !== current.action.workflowPlanDigest ||
    canonicalJsonDigest(next.action.remoteReadPin ?? null) !==
      canonicalJsonDigest(current.action.remoteReadPin ?? null) ||
    next.action.subject !== current.action.subject ||
    canonicalJsonDigest(next.action.params) !== canonicalJsonDigest(current.action.params) ||
    next.coalesceWindowMs < current.coalesceWindowMs ||
    next.maxWakesPerWindow > current.maxWakesPerWindow ||
    next.quotaWindowMs < current.quotaWindowMs ||
    (next.offlineCatchupEnabled && !current.offlineCatchupEnabled)
  );
}

export const updateRule = Effect.fn("ObservationCrud.updateRule")(function* (
  envelope: CommandEnvelope<typeof AutomationRuleUpdateCommand>,
  now: ObservationInstant,
  registry: Registry,
) {
  const current = yield* readRuleForMutation(envelope);
  const {
    grantId,
    expectedGrantRevision,
    action: patchedAction,
    reportTargetConversationId: patchedTarget,
    ...policyPatch
  } = envelope.payload;
  const previousTarget = resolvedRuleReportTarget(current);
  const synced = syncRuleReportTarget({
    action: patchedAction ?? current.action,
    explicitTarget: patchedTarget,
    hasExplicitActionTarget: patchedAction?.reportTargetConversationId !== undefined,
    previousTarget,
  });
  if (!synced.ok) return yield* Effect.fail(invalidated);
  const nextVersion = EntityVersion.make(current.version + 1);
  const { reportTargetConversationId: _ignoredCurrentTarget, ...currentWithoutTarget } = current;
  const candidate: ObservationRule = {
    ...currentWithoutTarget,
    ...policyPatch,
    action: synced.action,
    ...(synced.reportTargetConversationId === null
      ? {}
      : { reportTargetConversationId: synced.reportTargetConversationId }),
    updatedAt: now,
    version: nextVersion,
  };
  if (synced.reportTargetConversationId !== null) {
    yield* validateReportTargetConversationInTx(synced.reportTargetConversationId);
  }
  const { grant, authorized } = yield* checkRuleActivationInTx(
    candidate,
    grantId === undefined ? current.grantId : grantId,
    registry,
  );
  const canApply = authorized && grant !== undefined && !widensRule(current, candidate);
  // An unrelated edit must not silently bind a replacement title transform.
  const replacingTitleGrant =
    grant?.ceiling.summaryTransform &&
    (grant.grantId !== current.grantId || grant.revision !== current.grantRevision);
  if (
    (replacingTitleGrant && expectedGrantRevision === undefined) ||
    (expectedGrantRevision !== undefined &&
      (!canApply || grant?.revision !== expectedGrantRevision))
  ) {
    return yield* Effect.fail(invalidated);
  }
  const appliedAction =
    canApply &&
    synced.reportTargetConversationId === null &&
    candidate.action.reportTargetConversationId === null
      ? (() => {
          const { reportTargetConversationId: _cleared, ...rest } = candidate.action;
          return rest;
        })()
      : candidate.action;
  const rule: ObservationRule = canApply
    ? {
        ...candidate,
        action: appliedAction,
        grantId: grant.grantId,
        grantRevision: grant.revision,
        pendingProposal: null,
        status: current.status === "awaiting_approval" ? "active" : current.status,
      }
    : {
        ...current,
        updatedAt: now,
        version: nextVersion,
        pendingProposal: propose(
          candidate,
          nextVersion,
          grant?.revision ?? null,
          envelope.requestId,
        ),
      };
  yield* writeRuleInTx(rule, envelope.requestId);
  return { rule, approvalRequired: !canApply };
});

export const setRuleStatus = Effect.fn("ObservationCrud.setRuleStatus")(function* (
  envelope: CommandEnvelope<SetRuleStatusCommand>,
  now: ObservationInstant,
  registry: Registry,
) {
  const current = yield* readRuleForMutation(envelope);
  const paused =
    envelope.command === "automation.setPaused"
      ? envelope.payload.paused
      : envelope.command === "automation.rule.pause";
  if (current.status === "awaiting_approval") {
    return yield* Effect.fail(invalidated);
  }
  let resumeAfterSequence = current.resumeAfterSequence;
  if (!paused) {
    const { grant, authorized } = yield* checkRuleActivationInTx(
      current,
      current.grantId,
      registry,
    );
    if (!authorized || grant?.revision !== current.grantRevision) {
      return yield* Effect.fail(denied);
    }
    const sql = yield* SqlClient.SqlClient;
    const [cursor] = yield* sql<{ head: number }>`
      SELECT coalesce(max(sequence), 0) AS head FROM exodus_observation_changes
      WHERE subscription_id = ${current.subscriptionId}
    `;
    resumeAfterSequence = NonNegativeInt.make(cursor?.head ?? 0);
  }
  const version = EntityVersion.make(current.version + 1);
  const rule: ObservationRule = {
    ...current,
    status: paused ? "paused" : "active",
    resumeAfterSequence,
    pendingProposal:
      current.pendingProposal === null
        ? null
        : { ...current.pendingProposal, expectedRuleVersion: version },
    version,
    updatedAt: now,
  };
  yield* writeRuleInTx(rule, envelope.requestId);
  return { rule };
});

export const denyPendingRuleDeliveriesInTx = Effect.fn("ObservationCrud.denyPendingDeliveries")(
  function* (
    ruleId: ObservationRuleId,
    reason: string,
    now: ObservationInstant,
    requestId: RequestId,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ deliveryId: ObservationDeliveryId }>`
      UPDATE exodus_observation_deliveries SET status = 'denied_auth', reason = ${reason},
        updated_at = ${now}
      WHERE rule_id = ${ruleId} AND status = 'pending'
      RETURNING delivery_id AS deliveryId
    `;
    for (const { deliveryId } of rows) {
      const delivery = yield* readObservationDeliveryInTx(deliveryId);
      if (delivery === undefined) return yield* Effect.fail(invalidated);
      yield* appendObservationChangeInTx(
        { kind: "upsert", entity: { entity: "delivery", value: delivery } },
        now,
        requestId,
      );
    }
  },
);

export const revokeRule = Effect.fn("ObservationCrud.revokeRule")(function* (
  envelope: CommandEnvelope<typeof AutomationRuleRevokeCommand>,
  now: ObservationInstant,
) {
  const current = yield* readRuleForMutation(envelope);
  const rule: ObservationRule = {
    ...current,
    status: "revoked",
    pendingProposal: null,
    grantId: null,
    grantRevision: null,
    version: EntityVersion.make(current.version + 1),
    updatedAt: now,
  };
  yield* writeRuleInTx(rule, envelope.requestId);
  yield* denyPendingRuleDeliveriesInTx(
    rule.ruleId,
    "Automation rule revoked",
    now,
    envelope.requestId,
  );
  return { rule };
});
