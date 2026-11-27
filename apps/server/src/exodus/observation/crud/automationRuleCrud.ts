import { NonNegativeInt, PositiveInt } from "@exodus/contracts";
import {
  AutomationRuleAction,
  AutomationRuleProposal,
  EntityVersion,
  ObservationRule,
  ObservationRuleId,
  type AutomationGrantId,
  type AutomationRuleCreateCommand,
  type AutomationRulePauseCommand,
  type AutomationRuleResumeCommand,
  type AutomationRuleRevokeCommand,
  type AutomationRuleUpdateCommand,
  type CommandEnvelope,
  type ObservationDeliveryId,
  type ObservationInstant,
  type ObservationSubscription,
  type RequestId,
  type Revision,
} from "@exodus/contracts/exodus";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  type EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { listActiveSourceDisclosuresInTx } from "../../authorization/sourceDisclosureStore.ts";
import { canonicalJsonDigest } from "../../persistence/CommandReceipts.ts";
import {
  automationScopeInTx,
  evaluateAutomationGrant,
  listAutomationGrantsInTx,
} from "../automationGrants.ts";
import {
  appendObservationChangeInTx,
  createRuleInTx,
  readObservationDeliveryInTx,
  readObservationRuleInTx,
  readSubscriptionInTx,
} from "../observationStore.ts";
import { isSupportedObservationSourceKind, unsupportedSourceKindError } from "./sourceKindSupport.ts";

type Registry = EnvironmentSourceRegistry["Service"] | undefined;
type RuleMutation = CommandEnvelope<
  | typeof AutomationRuleUpdateCommand
  | typeof AutomationRulePauseCommand
  | typeof AutomationRuleResumeCommand
  | typeof AutomationRuleRevokeCommand
>;
const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const denied = { _tag: "permission_denied" } as const;
const decodeRule = Schema.decodeUnknownEffect(ObservationRule);
const encodeAction = Schema.encodeEffect(Schema.fromJsonString(AutomationRuleAction));
const encodeProposal = Schema.encodeEffect(Schema.fromJsonString(AutomationRuleProposal));

const readRuleSubscription = Effect.fn("ObservationCrud.readRuleSubscription")(function* (
  subscriptionId: ObservationSubscription["subscriptionId"],
  registry: Registry,
) {
  const sub = yield* readSubscriptionInTx(subscriptionId);
  if (sub === undefined || sub.status === "deleted" || sub.status === "revoked") {
    return yield* Effect.fail(invalidated);
  }
  if (!isSupportedObservationSourceKind(sub.sourceKind, registry)) {
    return yield* Effect.fail(unsupportedSourceKindError(sub.sourceKind));
  }
  return sub;
});

const readGrantAuthority = Effect.fn("ObservationCrud.readGrantAuthority")(function* (
  subscription: ObservationSubscription,
  rule: ObservationRule,
  grantId: AutomationGrantId | null,
) {
  const botId = rule.responsibleBotId;
  if (botId === null || grantId === null) return { grant: undefined, authorized: false };
  const grants = yield* listAutomationGrantsInTx(botId, rule.targetProjectId);
  const grant = grants.find((candidate) => candidate.grantId === grantId);
  if (grant === undefined) return { grant, authorized: false };

  const scope = yield* automationScopeInTx(subscription, botId, rule.targetProjectId, rule.ruleId);
  if (subscription.ownerKind === "user_private") {
    const disclosures = yield* listActiveSourceDisclosuresInTx({
      targetBotId: botId,
      subscriptionId: subscription.subscriptionId,
    });
    if (!disclosures.some((item) => item.ruleId === null || item.ruleId === rule.ruleId)) {
      return { grant, authorized: false };
    }
  }
  const authorized =
    (subscription.sourceKind !== BUILTIN_OBSERVATION_SOURCE_KINDS.webhook ||
      grant.ceiling.allowWebhook) &&
    Object.values(evaluateAutomationGrant({ ...scope, subscription, rule, grant })).every(Boolean);
  return { grant, authorized };
});

function propose(
  action: AutomationRuleAction,
  version: EntityVersion,
  grantRevision: Revision | null,
  requestId: RequestId,
  policy?: {
    readonly coalesceWindowMs: ObservationRule["coalesceWindowMs"];
    readonly offlineCatchupEnabled: boolean;
    readonly maxWakesPerWindow: ObservationRule["maxWakesPerWindow"];
    readonly quotaWindowMs: ObservationRule["quotaWindowMs"];
  },
): AutomationRuleProposal {
  return {
    schemaVersion: 1,
    proposalDigest:
      policy === undefined
        ? canonicalJsonDigest(action)
        : canonicalJsonDigest({ action, policy }),
    expectedRuleVersion: version,
    expectedGrantRevision: grantRevision,
    requestId,
    proposedAction: action,
    ...(policy === undefined ? {} : { proposedPolicy: policy }),
  };
}

export const createRule = Effect.fn("ObservationCrud.createRule")(function* (
  { payload, requestId }: CommandEnvelope<typeof AutomationRuleCreateCommand>,
  now: ObservationInstant,
  registry: Registry,
) {
  const sql = yield* SqlClient.SqlClient;
  const subscription = yield* readRuleSubscription(payload.subscriptionId, registry);
  const ruleId = payload.ruleId ?? ObservationRuleId.make(uuidV4Unsafe());
  if ((yield* readObservationRuleInTx(ruleId)) !== undefined) {
    return yield* Effect.fail(invalidated);
  }
  const version = EntityVersion.make(1);
  const candidate = yield* decodeRule({
    ...payload,
    ruleId,
    creatorKind: "user",
    grantId: null,
    grantRevision: null,
    resumeAfterSequence: null,
    coalesceWindowMs: payload.coalesceWindowMs ?? NonNegativeInt.make(0),
    offlineCatchupEnabled: payload.offlineCatchupEnabled ?? false,
    maxWakesPerWindow: payload.maxWakesPerWindow ?? PositiveInt.make(10),
    quotaWindowMs: payload.quotaWindowMs ?? PositiveInt.make(3_600_000),
    status: "awaiting_approval",
    pendingProposal: propose(payload.action, version, null, requestId),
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
  const { grant, authorized } = yield* readGrantAuthority(subscription, candidate, payload.grantId ?? null);
  const active = authorized && grant !== undefined;
  const rule = yield* createRuleInTx({
    ...candidate,
    grantId: active ? grant.grantId : null,
    grantRevision: active ? grant.revision : null,
    status: active ? "active" : "awaiting_approval",
    pendingProposal: active ? null : propose(candidate.action, version, grant?.revision ?? null, requestId),
  });
  return { rule, approvalRequired: !active };
});

const readRuleForMutation = Effect.fn("ObservationCrud.readRuleForMutation")(function* (
  envelope: RuleMutation,
) {
  const rule = yield* readObservationRuleInTx(envelope.payload.ruleId);
  if (
    rule === undefined ||
    rule.subscriptionId !== envelope.payload.subscriptionId ||
    rule.status === "revoked" ||
    (rule.status === "unbound" && envelope.command !== "automation.rule.revoke") ||
    (rule.status === "awaiting_approval" &&
      (envelope.command === "automation.rule.pause" || envelope.command === "automation.rule.resume"))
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

const writeRuleInTx = Effect.fn("ObservationCrud.writeRule")(function* (
  rule: ObservationRule,
  requestId: RequestId,
) {
  const sql = yield* SqlClient.SqlClient;
  const action = yield* encodeAction(rule.action);
  const proposal = rule.pendingProposal === null ? null : yield* encodeProposal(rule.pendingProposal);
  const [updated] = yield* sql`
    UPDATE exodus_observation_rules
    SET status = ${rule.status}, action_json = ${action}, pending_proposal_json = ${proposal},
        grant_id = ${rule.grantId}, grant_revision = ${rule.grantRevision},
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

function widensRule(current: ObservationRule, next: ObservationRule): boolean {
  return (
    next.action.toolIds.some((tool) => !current.action.toolIds.includes(tool)) ||
    canonicalJsonDigest(next.action.audience) !== canonicalJsonDigest(current.action.audience) ||
    next.action.executorKind !== current.action.executorKind ||
    next.action.workflowVersion !== current.action.workflowVersion ||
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
  const subscription = yield* readRuleSubscription(current.subscriptionId, registry);
  const { grantId, ...patch } = envelope.payload;
  const nextVersion = EntityVersion.make(current.version + 1);
  const candidate = { ...current, ...patch, updatedAt: now, version: nextVersion };
  const { grant, authorized } = yield* readGrantAuthority(
    subscription,
    candidate,
    grantId === undefined ? current.grantId : grantId,
  );
  const canApply = authorized && grant !== undefined && !widensRule(current, candidate);
  const policyChanged =
    candidate.coalesceWindowMs !== current.coalesceWindowMs ||
    candidate.offlineCatchupEnabled !== current.offlineCatchupEnabled ||
    candidate.maxWakesPerWindow !== current.maxWakesPerWindow ||
    candidate.quotaWindowMs !== current.quotaWindowMs;
  const proposedPolicy = policyChanged
    ? {
        coalesceWindowMs: candidate.coalesceWindowMs,
        offlineCatchupEnabled: candidate.offlineCatchupEnabled,
        maxWakesPerWindow: candidate.maxWakesPerWindow,
        quotaWindowMs: candidate.quotaWindowMs,
      }
    : undefined;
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
        pendingProposal: propose(
          candidate.action,
          nextVersion,
          grant?.revision ?? null,
          envelope.requestId,
          proposedPolicy,
        ),
      };
  yield* writeRuleInTx(rule, envelope.requestId);
  return { rule, approvalRequired: !canApply };
});

export const setRuleStatus = Effect.fn("ObservationCrud.setRuleStatus")(function* (
  envelope: CommandEnvelope<typeof AutomationRulePauseCommand | typeof AutomationRuleResumeCommand>,
  now: ObservationInstant,
  registry: Registry,
) {
  const sql = yield* SqlClient.SqlClient;
  const current = yield* readRuleForMutation(envelope);
  const resume = envelope.command === "automation.rule.resume";
  let resumeAfterSequence = current.resumeAfterSequence;
  if (resume) {
    const subscription = yield* readRuleSubscription(current.subscriptionId, registry);
    const { grant, authorized } = yield* readGrantAuthority(subscription, current, current.grantId);
    if (!authorized || grant?.revision !== current.grantRevision) {
      return yield* Effect.fail(denied);
    }
    // Execution compares replayed event positions in the projection sequence space.
    const [cursor] = yield* sql<{ head: number }>`
      SELECT coalesce(max(sequence), 0) AS head FROM orchestration_events
      WHERE aggregate_kind = 'exodus_observation'
    `;
    resumeAfterSequence = NonNegativeInt.make(cursor?.head ?? 0);
  }
  const version = EntityVersion.make(current.version + 1);
  const rule: ObservationRule = {
    ...current,
    status: resume ? "active" : "paused",
    resumeAfterSequence,
    pendingProposal: current.pendingProposal === null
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
