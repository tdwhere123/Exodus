import {
  NonNegativeInt,
  PositiveInt,
  EntityVersion,
  ObservationRuleId,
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

import { canonicalJsonDigest } from "../../protocol/command/CommandReceipts.ts";
import {
  appendObservationChangeInTx,
  createRuleInTx,
  readObservationDeliveryInTx,
  readObservationRuleInTx,
} from "../../observation/truth/observationStore.ts";
import { automationProposalDigest, checkRuleActivationInTx } from "./automationRuleActivation.ts";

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

export const createRule = Effect.fn("ObservationCrud.createRule")(function* (
  { payload, requestId }: CommandEnvelope<typeof AutomationRuleCreateCommand>,
  now: ObservationInstant,
  registry: Registry,
) {
  const sql = yield* SqlClient.SqlClient;
  const ruleId = payload.ruleId ?? ObservationRuleId.make(uuidV4Unsafe());
  if ((yield* readObservationRuleInTx(ruleId)) !== undefined) {
    return yield* Effect.fail(invalidated);
  }
  const version = EntityVersion.make(1);
  const policy = {
    coalesceWindowMs: payload.coalesceWindowMs ?? NonNegativeInt.make(0),
    offlineCatchupEnabled: payload.offlineCatchupEnabled ?? false,
    maxWakesPerWindow: payload.maxWakesPerWindow ?? PositiveInt.make(10),
    quotaWindowMs: payload.quotaWindowMs ?? PositiveInt.make(3_600_000),
  };
  const proposal = propose({ action: payload.action, ...policy }, version, null, requestId);
  const candidate = yield* decodeRule({
    ...payload,
    ruleId,
    creatorKind: "user",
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
      SELECT 1 FROM projection_projects
      WHERE project_id = ${candidate.targetProjectId} AND deleted_at IS NULL
    `;
    if (project === undefined) return yield* Effect.fail(invalidated);
  }
  const reportTargetConversationId =
    candidate.reportTargetConversationId ?? candidate.action.reportTargetConversationId ?? null;
  if (reportTargetConversationId !== null) {
    const [conversation] = yield* sql`
      SELECT 1 FROM exodus_conversations WHERE conversation_id = ${reportTargetConversationId}
    `;
    if (conversation === undefined) return yield* Effect.fail(invalidated);
  }
  const { grant, authorized } = yield* checkRuleActivationInTx(
    candidate,
    payload.grantId ?? null,
    registry,
  );
  const active = authorized && grant !== undefined;
  const rule = yield* createRuleInTx({
    ...candidate,
    grantId: active ? grant.grantId : null,
    grantRevision: active ? grant.revision : null,
    status: active ? "active" : "awaiting_approval",
    pendingProposal: active ? null : { ...proposal, expectedGrantRevision: grant?.revision ?? null },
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
  const action = yield* encodeAction(rule.action);
  const proposal = rule.pendingProposal === null ? null : yield* encodeProposal(rule.pendingProposal);
  const reportTargetConversationId =
    rule.reportTargetConversationId ?? rule.action.reportTargetConversationId ?? null;
  const [updated] = yield* sql`
    UPDATE exodus_observation_rules
    SET status = ${rule.status}, action_json = ${action}, pending_proposal_json = ${proposal},
        grant_id = ${rule.grantId}, grant_revision = ${rule.grantRevision},
        report_target_conversation_id = ${reportTargetConversationId},
        coalesce_window_ms = ${rule.coalesceWindowMs},
        offline_catchup_enabled = ${Number(rule.offlineCatchupEnabled)},
        max_wakes_per_window = ${rule.maxWakesPerWindow}, quota_window_ms = ${rule.quotaWindowMs},
        resume_after_sequence = ${rule.resumeAfterSequence},
        updated_at = ${rule.updatedAt}, version = ${rule.version}
    WHERE rule_id = ${rule.ruleId} AND version = ${rule.version - 1}
    RETURNING rule_id
  `;
  if (updated === undefined) return yield* Effect.fail(invalidated);
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "rule", value: rule } },
    rule.updatedAt,
    requestId,
  );
});

function resolvedReportTarget(rule: ObservationRule) {
  return rule.reportTargetConversationId ?? rule.action.reportTargetConversationId ?? null;
}

function widensRule(current: ObservationRule, next: ObservationRule): boolean {
  return (
    next.action.toolIds.some((tool) => !current.action.toolIds.includes(tool)) ||
    canonicalJsonDigest(next.action.audience) !== canonicalJsonDigest(current.action.audience) ||
    resolvedReportTarget(next) !== resolvedReportTarget(current) ||
    next.action.executorKind !== current.action.executorKind ||
    next.action.workflowVersion !== current.action.workflowVersion ||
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
  const { grantId, ...patch } = envelope.payload;
  const nextVersion = EntityVersion.make(current.version + 1);
  const candidate = { ...current, ...patch, updatedAt: now, version: nextVersion };
  const nextReportTarget = resolvedReportTarget(candidate);
  if (nextReportTarget !== null) {
    const sql = yield* SqlClient.SqlClient;
    const [conversation] = yield* sql`
      SELECT 1 FROM exodus_conversations WHERE conversation_id = ${nextReportTarget}
    `;
    if (conversation === undefined) return yield* Effect.fail(invalidated);
  }
  const { grant, authorized } = yield* checkRuleActivationInTx(
    candidate,
    grantId === undefined ? current.grantId : grantId,
    registry,
  );
  const canApply = authorized && grant !== undefined && !widensRule(current, candidate);
  const rule: ObservationRule = canApply
    ? {
        ...candidate,
        grantId: grant.grantId,
        grantRevision: grant.revision,
        pendingProposal: null,
        status: current.status === "awaiting_approval" ? "active" : current.status,
      }
    : {
        ...current,
        updatedAt: now,
        version: nextVersion,
        pendingProposal: propose(candidate, nextVersion, grant?.revision ?? null, envelope.requestId),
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
    const { grant, authorized } = yield* checkRuleActivationInTx(current, current.grantId, registry);
    if (!authorized || grant?.revision !== current.grantRevision) {
      return yield* Effect.fail(denied);
    }
    // Execution compares replayed event positions in the projection sequence space.
    const sql = yield* SqlClient.SqlClient;
    const [cursor] = yield* sql<{ head: number }>`
      SELECT coalesce(max(sequence), 0) AS head FROM orchestration_events
      WHERE aggregate_kind = 'exodus_observation'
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
  function* (ruleId: ObservationRuleId, reason: string, now: ObservationInstant, requestId: RequestId) {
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
  yield* denyPendingRuleDeliveriesInTx(rule.ruleId, "Automation rule revoked", now, envelope.requestId);
  return { rule };
});
