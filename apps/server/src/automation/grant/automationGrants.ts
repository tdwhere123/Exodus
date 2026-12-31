import { PositiveInt, EntityVersion, Revision } from "@exodus/contracts/protocol/identity";
import {
  AutomationConfirmProposalCommand,
  AutomationGrant,
  AutomationGrantCeiling,
  AutomationPutGrantCommand,
  AutomationRejectProposalCommand,
  AutomationRevokeGrantCommand,
  AutomationSetPausedCommand,
  ConfirmAutomationProposalPayload,
  PutAutomationGrantPayload,
  RejectAutomationProposalPayload,
  RevokeAutomationGrantPayload,
  SetAutomationRulePausedPayload,
} from "@exodus/contracts/automation";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import type { ObservationRule } from "@exodus/contracts/observation";
import {
  EnvironmentSourceRegistry,
  BUILTIN_OBSERVATION_SOURCE_KINDS,
} from "@exodus/observation-core/source";
import { getAuthorizedDocumentPackage } from "../../observation/documentRegistry.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import {
  automationProposalDigest,
  checkRuleActivationInTx,
  listAutomationGrantsInTx,
} from "../rule/automationRuleActivation.ts";
import { readRuleForMutation, setRuleStatus, writeRuleInTx } from "../rule/automationRuleCrud.ts";
import {
  appendObservationChangeInTx,
  listObservationRulesInTx,
  notifyObservationCommitted,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";

export {
  automationScopeInTx,
  evaluateAutomationGrant,
  listAutomationGrantsInTx,
} from "../rule/automationRuleActivation.ts";

const encodeCeiling = Schema.encodeEffect(Schema.fromJsonString(AutomationGrantCeiling));
const unavailable = { _tag: "configuration_unavailable" } as const;
const denied = { _tag: "permission_denied" } as const;
const invalidated = { _tag: "target_invalidated" } as const;
const internalFault = { _tag: "internal_fault" } as const;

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

export const confirmProposalInTx = Effect.fn("AutomationGrants.confirmProposal")(function* (
  envelope: CommandEnvelope<typeof AutomationConfirmProposalCommand>,
  input: ConfirmAutomationProposalPayload,
  now: string,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
) {
  const rule = yield* readRuleForMutation({ ...envelope, payload: input }).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  const proposal = rule.pendingProposal;
  if (
    proposal === null ||
    proposal.expectedRuleVersion !== rule.version ||
    (proposal.expectedGrantRevision !== null &&
      proposal.expectedGrantRevision !== input.expectedGrantRevision) ||
    proposal.requestId !== input.proposalRequestId ||
    proposal.proposalDigest !== input.proposalDigest ||
    proposal.proposedAction.executorKind !== rule.executorKind ||
    automationProposalDigest(proposal.proposedAction, proposal.proposedPolicy) !==
      proposal.proposalDigest
  ) {
    return yield* Effect.fail(invalidated);
  }
  const { reportTargetConversationId: _ignoredReportTarget, ...ruleWithoutReportTarget } = rule;
  const proposedReportTarget = proposal.proposedAction.reportTargetConversationId ?? null;
  const candidate: ObservationRule = {
    ...ruleWithoutReportTarget,
    action: proposal.proposedAction,
    ...proposal.proposedPolicy,
    ...(proposedReportTarget === null ? {} : { reportTargetConversationId: proposedReportTarget }),
  };
  const { grant, authorized } = yield* checkRuleActivationInTx(
    candidate,
    input.grantId,
    registry,
  ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }));
  if (grant === undefined || grant.revision !== input.expectedGrantRevision) {
    return yield* Effect.fail(invalidated);
  }
  if (!authorized) return yield* Effect.fail(denied);
  const { reportTargetConversationId: _ignoredCandidateTarget, ...candidateWithoutTarget } =
    candidate;
  const nextRule: ObservationRule = {
    ...candidateWithoutTarget,
    ...(proposedReportTarget === null ? {} : { reportTargetConversationId: proposedReportTarget }),
    grantId: grant.grantId,
    grantRevision: grant.revision,
    pendingProposal: null,
    status: rule.status === "paused" ? "paused" : "active",
    version: EntityVersion.make(rule.version + 1),
    updatedAt: now,
  };
  yield* writeRuleInTx(nextRule, envelope.requestId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }),
  );
  return { value: { ruleId: rule.ruleId, version: nextRule.version }, changes: [], effects: [] };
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

export const putOrRevokeGrantInTx = Effect.fn("AutomationGrants.putOrRevokeGrant")(function* (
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
  if (!revoke && ceiling.summaryTransform) {
    const [source] = ceiling.sourceSelectors;
    if (
      ceiling.sourceSelectors.length !== 1 ||
      source?.ownerKind !== "project" ||
      source.projectId !== input.projectId ||
      !source.subscription ||
      source.sourceKind !== BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles ||
      ceiling.allowOfflineCatchup ||
      ceiling.allowedToolIds.length ||
      ceiling.allowedActions.some(
        (action) =>
          action.executorKind !== "bot_worker" ||
          action.toolIds.length ||
          action.allowedSkillIds?.length ||
          action.externalMcp !== undefined,
      ) ||
      !(yield* getAuthorizedDocumentPackage({
        ...ceiling.summaryTransform,
        botId: input.botId,
        summary: true,
      }).pipe(Effect.catchTags({ DocumentRegistryError: () => Effect.fail(invalidated) })))
    )
      return yield* Effect.fail(invalidated);
  }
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
  const configuredRegistry = Option.getOrUndefined(
    yield* Effect.serviceOption(EnvironmentSourceRegistry),
  );
  const dispatchCommandImpl = Effect.fn("AutomationGrants.dispatchCommand")(function* (
    envelope: CommandEnvelope<AutomationGrantCommandTag>,
  ): Effect.fn.Return<CommandReceipt<AutomationGrantCommandTag>, CommandError> {
    const registry =
      Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry)) ??
      configuredRegistry;
    switch (envelope.command) {
      case AutomationSetPausedCommand: {
        const input = yield* decodeSetPausedPayload(envelope.payload).pipe(
          Effect.mapError(() => unavailable),
        );
        const receipt = yield* admission.admit(
          envelope,
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            const { rule } = yield* setRuleStatus(
              { ...envelope, payload: input },
              now,
              registry,
            ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(invalidated) }));
            return {
              value: { ruleId: rule.ruleId, version: rule.version },
              changes: [],
              effects: [],
            };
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
            return yield* confirmProposalInTx(envelope, input, now, registry);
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
>()("@exodus/server/automation/grant/automationGrants") {}

export const layerAutomationGrants = Layer.effect(AutomationGrants, make);
