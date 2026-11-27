import { NonNegativeInt, PositiveInt, ProjectId } from "@exodus/contracts";
import {
  AutomationConfirmProposalCommand,
  AutomationGrant,
  AutomationGrantCeiling,
  AutomationPutGrantCommand,
  AutomationRejectProposalCommand,
  AutomationRevokeGrantCommand,
  AutomationRuleAction,
  AutomationRuleProposal,
  AutomationSetPausedCommand,
  BotId,
  ConfirmAutomationProposalPayload,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  PutAutomationGrantPayload,
  RejectAutomationProposalPayload,
  RevokeAutomationGrantPayload,
  Revision,
  SetAutomationRulePausedPayload,
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
  type ObservationRule,
  type ObservationSubscription,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { listActiveSourceDisclosuresInTx } from "../authorization/sourceDisclosureStore.ts";
import { CommandAdmission } from "../admission/CommandAdmission.ts";
import { canonicalJsonDigest } from "../persistence/CommandReceipts.ts";
import { workerToolPolicy } from "../work/workAdmission.ts";
import {
  appendObservationChangeInTx,
  listObservationRulesInTx,
  notifyObservationCommitted,
  readSubscriptionInTx,
} from "./observationStore.ts";

const CeilingJson = Schema.fromJsonString(AutomationGrantCeiling);
const GrantRow = Schema.Struct({ ...AutomationGrant.fields, ceiling: CeilingJson });
const decodeGrant = Schema.decodeUnknownEffect(GrantRow);
const encodeCeiling = Schema.encodeEffect(CeilingJson);
const encodeAction = Schema.encodeEffect(Schema.fromJsonString(AutomationRuleAction));
const encodeExactSelectors = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Schema.NullOr(Schema.Number)]))),
);
const unavailable = { _tag: "configuration_unavailable" } as const;
const denied = { _tag: "permission_denied" } as const;
const invalidated = { _tag: "target_invalidated" } as const;
const internalFault = { _tag: "internal_fault" } as const;

export const listAutomationGrantsInTx = Effect.fn("AutomationGrants.list")(function* (
  botId: BotId,
  projectId: ProjectId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT grant_id AS grantId, bot_id AS botId, project_id AS projectId,
      ceiling_json AS ceiling, revision, revoked_at AS revokedAt,
      command_request_id AS commandRequestId, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_automation_grants WHERE bot_id = ${botId} AND project_id IS ${projectId}
    ORDER BY grant_id
  `;
  return yield* Effect.forEach(rows, (row) => decodeGrant(row));
});

export function evaluateAutomationGrant(input: {
  readonly subscription: ObservationSubscription;
  readonly rule: Pick<
    ObservationRule,
    | "responsibleBotId"
    | "targetProjectId"
    | "action"
    | "executorKind"
    | "workflowName"
    | "offlineCatchupEnabled"
    | "maxWakesPerWindow"
    | "quotaWindowMs"
  >;
  readonly grant: AutomationGrant;
  readonly liveSourceRead: boolean;
  readonly projectGranted: boolean;
  readonly effectiveToolIds: readonly string[];
  readonly intervalMs: number;
}) {
  const { subscription, rule, grant, intervalMs } = input;
  const { ceiling } = grant;
  const action = rule.action;
  const sameAudience = (audience: AutomationRuleProposal["proposedAction"]["audience"]) => {
    const target = action.audience;
    switch (audience.kind) {
      case "bot_private":
        return target.kind === audience.kind && target.botId === audience.botId;
      case "room":
        return target.kind === audience.kind && target.roomId === audience.roomId;
      case "project":
        return target.kind === audience.kind && target.projectId === audience.projectId;
      default:
        return target.kind === audience.kind;
    }
  };
  const source =
    input.liveSourceRead &&
    (subscription.ownerKind !== "user_private" ||
      action.audience.kind === "user_private" ||
      action.audience.kind === "restricted_work" ||
      (action.audience.kind === "bot_private" && action.audience.botId === grant.botId)) &&
    ceiling.sourceSelectors.some((selector) => {
      if (
        selector.ownerKind !== subscription.ownerKind ||
        (selector.sourceKind !== undefined && selector.sourceKind !== subscription.sourceKind)
      )
        return false;
      switch (selector.ownerKind) {
        case "user_private":
          return true;
        case "project":
          return selector.projectId === subscription.ownerId;
        case "room":
          return selector.roomId === subscription.ownerId;
        case "bot_private":
          return selector.botId === subscription.ownerId;
      }
    });
  const project =
    rule.targetProjectId === grant.projectId &&
    (rule.targetProjectId === null || input.projectGranted);
  const tools = action.toolIds.every(
    (id) => input.effectiveToolIds.includes(id) && ceiling.allowedToolIds.includes(id),
  );
  const execution =
    grant.revokedAt === null &&
    grant.botId === rule.responsibleBotId &&
    ceiling.triggers.includes(subscription.sourceKind) &&
    ceiling.allowedAudiences.some(sameAudience) &&
    ceiling.allowedActions.some((allowed) => {
      if (!sameAudience(allowed.audience) || allowed.executorKind !== action.executorKind)
        return false;
      return allowed.executorKind === "bot_worker"
        ? action.toolIds.every((id) => allowed.toolIds.includes(id))
        : allowed.workflowName === rule.workflowName &&
            allowed.workflowVersion !== undefined &&
            action.workflowVersion === allowed.workflowVersion;
    });
  const cadence =
    intervalMs >= ceiling.minIntervalMs &&
    rule.maxWakesPerWindow <= ceiling.maxRunsPerWindow &&
    rule.quotaWindowMs >= ceiling.quotaWindowMs &&
    ((subscription.sourceKind !== "webhook" && subscription.sourceKind !== "builtin.webhook") ||
      ceiling.allowWebhook) &&
    (!rule.offlineCatchupEnabled || ceiling.allowOfflineCatchup);
  return { source, project, tools, execution, cadence };
}

const hasPrivateObservationRead = Effect.fn("AutomationGrants.hasPrivateObservationRead")(
  function* (
    subscriptionId: ObservationSubscriptionId,
    targetBotId: BotId,
    ruleId?: ObservationRuleId,
  ) {
    const grants = (yield* listActiveSourceDisclosuresInTx({ targetBotId })).filter(
      (grant) => grant.ruleId === null || grant.ruleId === ruleId,
    );
    if (grants.some((grant) => grant.subscriptionId === subscriptionId)) return true;
    const exact = grants.flatMap((grant) =>
      grant.sourceId === null ? [] : [[grant.sourceId, grant.sourceRevision] as const],
    );
    if (exact.length === 0) return false;
    const sql = yield* SqlClient.SqlClient;
    const selectors = yield* encodeExactSelectors(exact).pipe(Effect.orDie);
    const [match] = yield* sql`
    SELECT 1 FROM json_each(${selectors}) selector
    JOIN exodus_source_refs source ON source.source_id = json_extract(selector.value, '$[0]')
      AND source.revision = json_extract(selector.value, '$[1]')
    WHERE source.native_kind = 'environment_event' AND source.native_scope_id = ${subscriptionId}
      AND source.owner_kind = 'user_private' AND source.deleted_at IS NULL
    LIMIT 1
  `;
    return match !== undefined;
  },
);

export const automationScopeInTx = Effect.fn("AutomationGrants.readScope")(function* (
  subscription: ObservationSubscription,
  botId: BotId,
  projectId: ProjectId | null,
  ruleId?: ObservationRuleId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [bot] = yield* sql`
    SELECT 1 FROM exodus_bots WHERE bot_id = ${botId}
      AND lifecycle = 'active' AND deletion_barrier_at IS NULL
  `;
  const [grant] =
    projectId === null
      ? []
      : yield* sql`
    SELECT 1 FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectId} AND status = 'active'
  `;
  const projectGranted = bot !== undefined && (projectId === null || grant !== undefined);
  const liveSourceRead =
    bot !== undefined &&
    (subscription.exclusiveBotId === null || subscription.exclusiveBotId === botId) &&
    ((subscription.ownerKind === "project" &&
      subscription.ownerId === projectId &&
      projectGranted) ||
      (subscription.ownerKind === "bot_private" && subscription.ownerId === botId) ||
      (subscription.ownerKind === "user_private" &&
        (yield* hasPrivateObservationRead(subscription.subscriptionId, botId, ruleId))));
  return {
    projectGranted,
    liveSourceRead,
    effectiveToolIds: workerToolPolicy(projectId, undefined),
    intervalMs:
      subscription.schedule?.type === "interval"
        ? subscription.schedule.everyMs
        : subscription.schedule?.type === "fixed_time"
          ? 23 * 60 * 60 * 1_000
          : subscription.schedule?.type === "once"
            ? Number.POSITIVE_INFINITY
            : 0,
  };
});

const decodePutGrantPayload = Schema.decodeUnknownEffect(PutAutomationGrantPayload, {
  onExcessProperty: "error",
});
const decodeRevokeGrantPayload = Schema.decodeUnknownEffect(RevokeAutomationGrantPayload, {
  onExcessProperty: "error",
});
const decodeConfirmProposalPayload = Schema.decodeUnknownEffect(ConfirmAutomationProposalPayload, {
  onExcessProperty: "error",
});
const decodeRejectProposalPayload = Schema.decodeUnknownEffect(RejectAutomationProposalPayload, {
  onExcessProperty: "error",
});
const decodeSetPausedPayload = Schema.decodeUnknownEffect(SetAutomationRulePausedPayload, {
  onExcessProperty: "error",
});

export type AutomationGrantCommandTag =
  | typeof AutomationPutGrantCommand
  | typeof AutomationRevokeGrantCommand
  | typeof AutomationConfirmProposalCommand
  | typeof AutomationRejectProposalCommand
  | typeof AutomationSetPausedCommand;

type GrantWriteCommand =
  | { readonly revoke: false; readonly input: PutAutomationGrantPayload }
  | { readonly revoke: true; readonly input: RevokeAutomationGrantPayload };

const confirmProposalInTx = Effect.fn("AutomationGrants.confirmProposal")(function* (
  envelope: CommandEnvelope<typeof AutomationConfirmProposalCommand>,
  input: ConfirmAutomationProposalPayload,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const sub = yield* readSubscriptionInTx(input.subscriptionId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  const rules = yield* listObservationRulesInTx(input.subscriptionId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  const rule = rules.find((candidate) => candidate.ruleId === input.ruleId);
  const proposal = rule?.pendingProposal;
  if (
    sub?.status !== "active" ||
    rule?.responsibleBotId == null ||
    rule.status === "revoked" ||
    rule.status === "unbound" ||
    proposal == null ||
    rule.version !== envelope.expectedVersion ||
    proposal.expectedRuleVersion !== rule.version ||
    (proposal.expectedGrantRevision !== null &&
      proposal.expectedGrantRevision !== input.expectedGrantRevision) ||
    proposal.requestId !== input.proposalRequestId ||
    proposal.proposalDigest !== input.proposalDigest
  ) {
    return yield* Effect.fail(invalidated);
  }
  const expectedDigest =
    proposal.proposedPolicy === undefined
      ? canonicalJsonDigest(proposal.proposedAction)
      : canonicalJsonDigest({ action: proposal.proposedAction, policy: proposal.proposedPolicy });
  if (expectedDigest !== proposal.proposalDigest) {
    return yield* Effect.fail(invalidated);
  }
  const grants = yield* listAutomationGrantsInTx(rule.responsibleBotId, rule.targetProjectId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  const grant = grants.find((item) => item.grantId === input.grantId);
  if (
    grant === undefined ||
    grant.revision !== input.expectedGrantRevision ||
    proposal.proposedAction.executorKind !== rule.executorKind
  )
    return yield* Effect.fail(invalidated);
  const candidate = {
    ...rule,
    action: proposal.proposedAction,
    ...proposal.proposedPolicy,
  };
  const [pausedPeer] = yield* sql`
    SELECT 1 FROM exodus_observation_rules
    WHERE responsible_bot_id = ${rule.responsibleBotId} AND target_project_id IS ${rule.targetProjectId}
      AND rule_id <> ${rule.ruleId} AND status = 'paused'
      AND grant_id = ${grant.grantId}
  `;
  if (pausedPeer !== undefined) return yield* Effect.fail(denied);
  const scope = yield* automationScopeInTx(
    sub,
    rule.responsibleBotId,
    rule.targetProjectId,
    rule.ruleId,
  );
  if (
    !Object.values(
      evaluateAutomationGrant({ ...scope, subscription: sub, rule: candidate, grant }),
    ).every(Boolean)
  )
    return yield* Effect.fail(denied);
  const updated: ObservationRule = {
    ...candidate,
    grantId: grant.grantId,
    grantRevision: grant.revision,
    pendingProposal: null,
    status: rule.status === "paused" ? "paused" : "active",
    version: EntityVersion.make(rule.version + 1),
    updatedAt: now,
  };
  const action = yield* encodeAction(updated.action).pipe(Effect.mapError(() => invalidated));
  yield* sql`
    UPDATE exodus_observation_rules
    SET action_json = ${action}, grant_id = ${grant.grantId},
      grant_revision = ${grant.revision}, pending_proposal_json = NULL,
      coalesce_window_ms = ${updated.coalesceWindowMs},
      offline_catchup_enabled = ${Number(updated.offlineCatchupEnabled)},
      max_wakes_per_window = ${updated.maxWakesPerWindow},
      quota_window_ms = ${updated.quotaWindowMs},
      status = ${updated.status}, version = ${updated.version}, updated_at = ${now}
    WHERE rule_id = ${rule.ruleId} AND version = ${rule.version}
  `;
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "rule", value: updated } },
    now,
    envelope.requestId,
  ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }));
  return { value: { ruleId: rule.ruleId, version: updated.version }, changes: [], effects: [] };
});

const rejectProposalInTx = Effect.fn("AutomationGrants.rejectProposal")(function* (
  envelope: CommandEnvelope<typeof AutomationRejectProposalCommand>,
  input: RejectAutomationProposalPayload,
  expectedVersion: EntityVersion,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const sub = yield* readSubscriptionInTx(input.subscriptionId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  const rules = yield* listObservationRulesInTx(input.subscriptionId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  const rule = rules.find((candidate) => candidate.ruleId === input.ruleId);
  const proposal = rule?.pendingProposal;
  if (
    sub?.status !== "active" ||
    rule === undefined ||
    rule.status === "revoked" ||
    rule.status === "unbound" ||
    proposal == null ||
    proposal.requestId !== input.proposalRequestId ||
    proposal.proposalDigest !== input.proposalDigest
  ) {
    return yield* Effect.fail(invalidated);
  }
  if (rule.version !== expectedVersion) {
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion,
      actualVersion: PositiveInt.make(rule.version),
    } as const);
  }
  if (proposal.expectedRuleVersion !== rule.version) {
    return yield* Effect.fail(invalidated);
  }
  const nextStatus: ObservationRule["status"] =
    rule.creatorKind === "bot" && rule.grantId === null
      ? "revoked"
      : rule.status === "awaiting_approval"
        ? "paused"
        : rule.status;
  const updated: ObservationRule = {
    ...rule,
    pendingProposal: null,
    status: nextStatus,
    version: EntityVersion.make(rule.version + 1),
    updatedAt: now,
  };
  const updatedRows = yield* sql`
    UPDATE exodus_observation_rules
    SET pending_proposal_json = NULL, status = ${updated.status},
        version = ${updated.version}, updated_at = ${now}
    WHERE rule_id = ${rule.ruleId} AND version = ${rule.version}
    RETURNING rule_id
  `;
  if (updatedRows.length !== 1) return yield* Effect.fail(invalidated);
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "rule", value: updated } },
    now,
    envelope.requestId,
  ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(internalFault) }));
  return {
    value: { ruleId: rule.ruleId, version: updated.version, status: updated.status },
    changes: [],
    effects: [],
  };
});

const setRulePausedInTx = Effect.fn("AutomationGrants.setRulePaused")(function* (
  envelope: CommandEnvelope<typeof AutomationSetPausedCommand>,
  input: SetAutomationRulePausedPayload,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rules = yield* listObservationRulesInTx(input.subscriptionId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  const rule = rules.find((candidate) => candidate.ruleId === input.ruleId);
  if (
    rule === undefined ||
    rule.version !== envelope.expectedVersion ||
    rule.status !== (input.paused ? "active" : "paused")
  ) {
    return yield* Effect.fail(invalidated);
  }
  if (!input.paused) {
    if (rule.responsibleBotId === null || rule.grantId === null) return yield* Effect.fail(denied);
    const grants = yield* listAutomationGrantsInTx(
      rule.responsibleBotId,
      rule.targetProjectId,
    ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }));
    if (
      !grants.some(
        (grant) =>
          grant.grantId === rule.grantId &&
          grant.revision === rule.grantRevision &&
          grant.revokedAt === null,
      )
    ) {
      return yield* Effect.fail(denied);
    }
  }
  const [cursor] = yield* sql<{ sequence: typeof NonNegativeInt.Type }>`
    SELECT coalesce(max(sequence), 0) AS sequence FROM orchestration_events
    WHERE aggregate_kind = 'exodus_observation'
  `;
  const next: ObservationRule = {
    ...rule,
    status: input.paused ? "paused" : "active",
    resumeAfterSequence: input.paused
      ? rule.resumeAfterSequence
      : (cursor?.sequence ?? NonNegativeInt.make(0)),
    version: EntityVersion.make(rule.version + 1),
    updatedAt: now,
  };
  yield* sql`
    UPDATE exodus_observation_rules SET status = ${next.status}, version = ${next.version},
      resume_after_sequence = ${next.resumeAfterSequence}, updated_at = ${now}
    WHERE rule_id = ${rule.ruleId} AND version = ${rule.version}
  `;
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "rule", value: next } },
    now,
    envelope.requestId,
  ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }));
  return { value: { ruleId: rule.ruleId, version: next.version }, changes: [], effects: [] };
});

const putOrRevokeGrantInTx = Effect.fn("AutomationGrants.putOrRevokeGrant")(function* (
  envelope: CommandEnvelope<typeof AutomationPutGrantCommand | typeof AutomationRevokeGrantCommand>,
  command: GrantWriteCommand,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const { input, revoke } = command;
  const grants = yield* listAutomationGrantsInTx(input.botId, input.projectId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  const existing = grants.find((grant) => grant.grantId === input.grantId);
  if (
    (existing?.revision ?? null) !== envelope.expectedVersion ||
    existing?.revokedAt != null ||
    (revoke && existing === undefined)
  ) {
    return yield* Effect.fail(invalidated);
  }
  // Read the authoritative ceiling inside the write transaction when revocation omits one.
  const ceiling = revoke ? existing!.ceiling : input.ceiling;
  const grant: AutomationGrant = {
    grantId: input.grantId,
    botId: input.botId,
    projectId: input.projectId,
    ceiling,
    revision: Revision.make((existing?.revision ?? 0) + 1),
    revokedAt: revoke ? now : null,
    commandRequestId: envelope.requestId,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  const json = yield* encodeCeiling(grant.ceiling).pipe(Effect.mapError(() => invalidated));
  const rows = yield* sql`
    INSERT INTO exodus_automation_grants (grant_id, bot_id, project_id, ceiling_json,
      revision, revoked_at, command_request_id, created_at, updated_at)
    VALUES (${grant.grantId}, ${grant.botId}, ${grant.projectId}, ${json}, ${grant.revision},
      ${grant.revokedAt}, ${grant.commandRequestId}, ${grant.createdAt}, ${grant.updatedAt})
    ON CONFLICT(grant_id) DO UPDATE SET ceiling_json = excluded.ceiling_json,
      revision = excluded.revision, revoked_at = excluded.revoked_at,
      command_request_id = excluded.command_request_id, updated_at = excluded.updated_at
    WHERE bot_id = excluded.bot_id AND project_id IS excluded.project_id
      AND revision = ${existing?.revision ?? 0} AND revoked_at IS NULL
    RETURNING grant_id
  `;
  if (rows.length !== 1) return yield* Effect.fail(invalidated);
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "automation_grant", value: grant } },
    now,
    envelope.requestId,
  ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }));
  return { value: { grantId: grant.grantId, revision: grant.revision }, changes: [], effects: [] };
});

const make = Effect.gen(function* () {
  const admission = yield* CommandAdmission;
  const dispatchCommandImpl = Effect.fn("AutomationGrants.dispatchCommand")(function* (
    envelope: CommandEnvelope<AutomationGrantCommandTag>,
  ): Effect.fn.Return<CommandReceipt<AutomationGrantCommandTag>, CommandError> {
    switch (envelope.command) {
      case AutomationSetPausedCommand: {
        const input = yield* decodeSetPausedPayload(envelope.payload).pipe(
          Effect.mapError(() => unavailable),
        );
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            return yield* setRulePausedInTx(envelope, input, now);
          }),
        );
        if (receipt.outcome.kind === "success") yield* notifyObservationCommitted;
        return receipt;
      }
      case AutomationConfirmProposalCommand: {
        const input = yield* decodeConfirmProposalPayload(envelope.payload).pipe(
          Effect.mapError(() => unavailable),
        );
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            return yield* confirmProposalInTx(envelope, input, now);
          }),
        );
        if (receipt.outcome.kind === "success") yield* notifyObservationCommitted;
        return receipt;
      }
      case AutomationRejectProposalCommand: {
        const input = yield* decodeRejectProposalPayload(envelope.payload).pipe(
          Effect.mapError(() => unavailable),
        );
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            return yield* rejectProposalInTx(envelope, input, envelope.expectedVersion, now);
          }),
        );
        if (receipt.outcome.kind === "success") yield* notifyObservationCommitted;
        return receipt;
      }
      case AutomationPutGrantCommand: {
        const input = yield* decodePutGrantPayload(envelope.payload).pipe(
          Effect.mapError(() => unavailable),
        );
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            return yield* putOrRevokeGrantInTx(envelope, { revoke: false, input }, now);
          }),
        );
        if (receipt.outcome.kind === "success") yield* notifyObservationCommitted;
        return receipt;
      }
      case AutomationRevokeGrantCommand: {
        const input = yield* decodeRevokeGrantPayload(envelope.payload).pipe(
          Effect.mapError(() => unavailable),
        );
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            return yield* putOrRevokeGrantInTx(envelope, { revoke: true, input }, now);
          }),
        );
        if (receipt.outcome.kind === "success") yield* notifyObservationCommitted;
        return receipt;
      }
    }
  });
  function dispatchCommand<K extends AutomationGrantCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatchCommand(envelope: CommandEnvelope<AutomationGrantCommandTag>) {
    return dispatchCommandImpl(envelope);
  }
  return { dispatchCommand };
});

export class AutomationGrants extends Context.Service<
  AutomationGrants,
  Effect.Success<typeof make>
>()("@exodus/server/exodus/observation/automationGrants") {}

export const layerAutomationGrants = Layer.effect(AutomationGrants, make);
