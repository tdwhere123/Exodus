import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, ProjectId, TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import { ScheduledTaskSchedule } from "../../legacy-ade/scheduledTask.ts";
import { humanCommandPolicy, TargetInvalidated, VersionConflict } from "../../protocol/command/errors.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import {
  AutomationGrantId,
  BotId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "../../protocol/identity/ids.ts";
import { AutomationGrantCeiling, ObservationInstant, ObservationSourceKind } from "../truth/grants.ts";
import {
  AutomationExecutorKind,
  AutomationRuleAction,
  ObservationRule,
  ObservationSubscription,
} from "../truth/observation.ts";

export const ObservationSubscriptionCreateCommand = "observation.subscription.create";
export const ObservationSubscriptionUpdateCommand = "observation.subscription.update";
export const ObservationSubscriptionPauseCommand = "observation.subscription.pause";
export const ObservationSubscriptionResumeCommand = "observation.subscription.resume";
export const ObservationSubscriptionDeleteCommand = "observation.subscription.delete";
export const AutomationRuleCreateCommand = "automation.rule.create";
export const AutomationRuleUpdateCommand = "automation.rule.update";
export const AutomationRulePauseCommand = "automation.rule.pause";
export const AutomationRuleResumeCommand = "automation.rule.resume";
export const AutomationRuleRevokeCommand = "automation.rule.revoke";

export const ObservationCrudCommands = [
  ObservationSubscriptionCreateCommand,
  ObservationSubscriptionUpdateCommand,
  ObservationSubscriptionPauseCommand,
  ObservationSubscriptionResumeCommand,
  ObservationSubscriptionDeleteCommand,
  AutomationRuleCreateCommand,
  AutomationRuleUpdateCommand,
  AutomationRulePauseCommand,
  AutomationRuleResumeCommand,
  AutomationRuleRevokeCommand,
] as const;
export type ObservationCrudCommandTag = (typeof ObservationCrudCommands)[number];

export const AutomationPutGrantCommand = "automation.putGrant";
export const AutomationRevokeGrantCommand = "automation.revokeGrant";
export const AutomationConfirmProposalCommand = "automation.confirmProposal";
export const AutomationRejectProposalCommand = "automation.rejectProposal";
export const AutomationSetPausedCommand = "automation.setPaused";

export const GrantSourceDisclosureCommand = "disclosure.grant";
export const RevokeSourceDisclosureCommand = "disclosure.revoke";

export const AutomationHumanCommands = [
  AutomationPutGrantCommand,
  AutomationRevokeGrantCommand,
  AutomationConfirmProposalCommand,
  AutomationRejectProposalCommand,
  AutomationSetPausedCommand,
] as const;

export const DisclosureHumanCommands = [
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
] as const;

export const ObservationHumanCommands = [
  ...ObservationCrudCommands,
  ...AutomationHumanCommands,
  ...DisclosureHumanCommands,
] as const;

export const PutAutomationGrantPayload = strictCommandStruct({
  grantId: AutomationGrantId,
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  ceiling: AutomationGrantCeiling,
});
export type PutAutomationGrantPayload = typeof PutAutomationGrantPayload.Type;

export const RevokeAutomationGrantPayload = strictCommandStruct({
  grantId: AutomationGrantId,
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  ceiling: Schema.optionalKey(AutomationGrantCeiling),
});
export type RevokeAutomationGrantPayload = typeof RevokeAutomationGrantPayload.Type;

export const ConfirmAutomationProposalPayload = strictCommandStruct({
  subscriptionId: ObservationSubscriptionId,
  ruleId: ObservationRuleId,
  proposalDigest: TrimmedNonEmptyString,
  proposalRequestId: RequestId,
  grantId: AutomationGrantId,
  expectedGrantRevision: Revision,
});
export type ConfirmAutomationProposalPayload = typeof ConfirmAutomationProposalPayload.Type;

export const RejectAutomationProposalPayload = strictCommandStruct({
  subscriptionId: ObservationSubscriptionId,
  ruleId: ObservationRuleId,
  proposalDigest: TrimmedNonEmptyString,
  proposalRequestId: RequestId,
});
export type RejectAutomationProposalPayload = typeof RejectAutomationProposalPayload.Type;

export const GrantSourceDisclosurePayload = strictCommandStruct({
  disclosureId: Schema.optionalKey(SourceDisclosureId),
  targetBotId: BotId,
  ruleId: Schema.optionalKey(Schema.NullOr(ObservationRuleId)),
  sourceId: Schema.optionalKey(Schema.NullOr(SourceId)),
  sourceRevision: Schema.optionalKey(Schema.NullOr(Revision)),
  subscriptionId: Schema.optionalKey(Schema.NullOr(ObservationSubscriptionId)),
  expiresAt: Schema.optionalKey(Schema.NullOr(ObservationInstant)),
}).check(
  Schema.makeFilter(
    ({ sourceId, sourceRevision, subscriptionId }) =>
      sourceId !== undefined && sourceId !== null
        ? sourceRevision !== undefined &&
          sourceRevision !== null &&
          (subscriptionId === undefined || subscriptionId === null)
        : (sourceRevision === undefined || sourceRevision === null) &&
          subscriptionId !== undefined &&
          subscriptionId !== null,
    { expected: "exactly one source revision pair or subscription selector" },
  ),
);
export type GrantSourceDisclosurePayload = typeof GrantSourceDisclosurePayload.Type;

export const RevokeSourceDisclosurePayload = strictCommandStruct({
  disclosureId: SourceDisclosureId,
});
export type RevokeSourceDisclosurePayload = typeof RevokeSourceDisclosurePayload.Type;

export const SetAutomationRulePausedPayload = strictCommandStruct({
  subscriptionId: ObservationSubscriptionId,
  ruleId: ObservationRuleId,
  paused: Schema.Boolean,
});
export type SetAutomationRulePausedPayload = typeof SetAutomationRulePausedPayload.Type;

export const PutAutomationGrantResult = Schema.Struct({
  grantId: AutomationGrantId,
  revision: Revision,
});
export type PutAutomationGrantResult = typeof PutAutomationGrantResult.Type;

export const RevokeAutomationGrantResult = Schema.Struct({
  grantId: AutomationGrantId,
  revision: Revision,
});
export type RevokeAutomationGrantResult = typeof RevokeAutomationGrantResult.Type;

export const ConfirmAutomationProposalResult = Schema.Struct({
  ruleId: ObservationRuleId,
  version: EntityVersion,
});
export type ConfirmAutomationProposalResult = typeof ConfirmAutomationProposalResult.Type;

export const RejectAutomationProposalResult = Schema.Struct({
  ruleId: ObservationRuleId,
  version: EntityVersion,
  status: Schema.Literals(["active", "paused", "awaiting_approval", "revoked", "unbound"]),
});
export type RejectAutomationProposalResult = typeof RejectAutomationProposalResult.Type;

export const SetAutomationRulePausedResult = Schema.Struct({
  ruleId: ObservationRuleId,
  version: EntityVersion,
});
export type SetAutomationRulePausedResult = typeof SetAutomationRulePausedResult.Type;

export const GrantSourceDisclosureResult = Schema.Struct({
  disclosureId: SourceDisclosureId,
  revision: Revision,
});
export type GrantSourceDisclosureResult = typeof GrantSourceDisclosureResult.Type;

export const RevokeSourceDisclosureResult = Schema.Struct({
  disclosureId: SourceDisclosureId,
  revision: Revision,
  revokedAt: Schema.NullOr(ObservationInstant),
});
export type RevokeSourceDisclosureResult = typeof RevokeSourceDisclosureResult.Type;

const SubscriptionIdentity = { subscriptionId: ObservationSubscriptionId };
const RuleIdentity = { ...SubscriptionIdentity, ruleId: ObservationRuleId };
const SubscriptionSchedule = {
  schedule: Schema.optionalKey(Schema.NullOr(ScheduledTaskSchedule)),
  nextDueAt: Schema.optionalKey(Schema.NullOr(ObservationInstant)),
};
const RulePolicy = {
  coalesceWindowMs: Schema.optionalKey(NonNegativeInt),
  offlineCatchupEnabled: Schema.optionalKey(Schema.Boolean),
  maxWakesPerWindow: Schema.optionalKey(PositiveInt),
  quotaWindowMs: Schema.optionalKey(ObservationRule.fields.quotaWindowMs),
};

const ObservationSubscriptionCreatePayload = strictCommandStruct({
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  sourceKind: ObservationSourceKind,
  targetKey: TrimmedNonEmptyString,
  credentialScopeKey: TrimmedNonEmptyString,
  filterDigest: TrimmedNonEmptyString,
  ownerKind: ObservationSubscription.fields.ownerKind,
  ownerId: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  exclusiveBotId: Schema.optionalKey(Schema.NullOr(BotId)),
  ...SubscriptionSchedule,
});
const ObservationSubscriptionUpdatePayload = strictCommandStruct({
  ...SubscriptionIdentity,
  targetKey: Schema.optionalKey(TrimmedNonEmptyString),
  credentialScopeKey: Schema.optionalKey(TrimmedNonEmptyString),
  filterDigest: Schema.optionalKey(TrimmedNonEmptyString),
  ...SubscriptionSchedule,
});
const ObservationSubscriptionPausePayload = strictCommandStruct(SubscriptionIdentity);
const ObservationSubscriptionResumePayload = strictCommandStruct({
  ...SubscriptionIdentity,
  nextDueAt: SubscriptionSchedule.nextDueAt,
});
const ObservationSubscriptionDeletePayload = ObservationSubscriptionPausePayload;

const RuleAction = strictCommandStruct(AutomationRuleAction.fields);
const AutomationRuleCreatePayload = strictCommandStruct({
  ruleId: Schema.optionalKey(ObservationRuleId),
  ...SubscriptionIdentity,
  executorKind: AutomationExecutorKind,
  responsibleBotId: Schema.NullOr(BotId),
  targetProjectId: Schema.NullOr(ProjectId),
  workflowName: Schema.NullOr(TrimmedNonEmptyString),
  grantId: Schema.optionalKey(Schema.NullOr(AutomationGrantId)),
  action: RuleAction,
  ...RulePolicy,
});
const AutomationRuleUpdatePayload = strictCommandStruct({
  ...RuleIdentity,
  action: Schema.optionalKey(RuleAction),
  grantId: Schema.optionalKey(Schema.NullOr(AutomationGrantId)),
  ...RulePolicy,
});
const AutomationRulePausePayload = strictCommandStruct(RuleIdentity);
const AutomationRuleResumePayload = AutomationRulePausePayload;
const AutomationRuleRevokePayload = AutomationRulePausePayload;

const SubscriptionCrudResult = Schema.Struct({ subscription: ObservationSubscription });
const SubscriptionUpdateCrudResult = Schema.Struct({
  ...SubscriptionCrudResult.fields,
  baselineReset: Schema.Boolean,
  coverageBoundaryReason: Schema.NullOr(TrimmedNonEmptyString),
});
const SubscriptionDeleteCrudResult = Schema.Struct({
  ...SubscriptionCrudResult.fields,
  invalidatedRuleIds: Schema.Array(ObservationRuleId),
});
const RuleCrudResult = Schema.Struct({ rule: ObservationRule });
const RuleApprovalCrudResult = Schema.Struct({
  ...RuleCrudResult.fields,
  approvalRequired: Schema.Boolean,
});

export const ObservationCommandDescriptors = {
  [ObservationSubscriptionCreateCommand]: defineCommandDescriptor({
    command: ObservationSubscriptionCreateCommand,
    ...humanCommandPolicy(TargetInvalidated),
    precondition: {},
    payload: ObservationSubscriptionCreatePayload,
    result: SubscriptionCrudResult,
  }),
  [ObservationSubscriptionUpdateCommand]: defineCommandDescriptor({
    command: ObservationSubscriptionUpdateCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: ObservationSubscriptionUpdatePayload,
    result: SubscriptionUpdateCrudResult,
  }),
  [ObservationSubscriptionPauseCommand]: defineCommandDescriptor({
    command: ObservationSubscriptionPauseCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: ObservationSubscriptionPausePayload,
    result: SubscriptionCrudResult,
  }),
  [ObservationSubscriptionResumeCommand]: defineCommandDescriptor({
    command: ObservationSubscriptionResumeCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: ObservationSubscriptionResumePayload,
    result: SubscriptionCrudResult,
  }),
  [ObservationSubscriptionDeleteCommand]: defineCommandDescriptor({
    command: ObservationSubscriptionDeleteCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: ObservationSubscriptionDeletePayload,
    result: SubscriptionDeleteCrudResult,
  }),
  [AutomationRuleCreateCommand]: defineCommandDescriptor({
    command: AutomationRuleCreateCommand,
    ...humanCommandPolicy(TargetInvalidated),
    precondition: {},
    payload: AutomationRuleCreatePayload,
    result: RuleApprovalCrudResult,
  }),
  [AutomationRuleUpdateCommand]: defineCommandDescriptor({
    command: AutomationRuleUpdateCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: AutomationRuleUpdatePayload,
    result: RuleApprovalCrudResult,
  }),
  [AutomationRulePauseCommand]: defineCommandDescriptor({
    command: AutomationRulePauseCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: AutomationRulePausePayload,
    result: RuleCrudResult,
  }),
  [AutomationRuleResumeCommand]: defineCommandDescriptor({
    command: AutomationRuleResumeCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: AutomationRuleResumePayload,
    result: RuleCrudResult,
  }),
  [AutomationRuleRevokeCommand]: defineCommandDescriptor({
    command: AutomationRuleRevokeCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: AutomationRuleRevokePayload,
    result: RuleCrudResult,
  }),
  [AutomationPutGrantCommand]: defineCommandDescriptor({
    command: AutomationPutGrantCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: Schema.NullOr(Revision) },
    payload: PutAutomationGrantPayload,
    result: PutAutomationGrantResult,
  }),
  [AutomationRevokeGrantCommand]: defineCommandDescriptor({
    command: AutomationRevokeGrantCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: Revision },
    payload: RevokeAutomationGrantPayload,
    result: RevokeAutomationGrantResult,
  }),
  [AutomationConfirmProposalCommand]: defineCommandDescriptor({
    command: AutomationConfirmProposalCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: ConfirmAutomationProposalPayload,
    result: ConfirmAutomationProposalResult,
  }),
  [AutomationRejectProposalCommand]: defineCommandDescriptor({
    command: AutomationRejectProposalCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: RejectAutomationProposalPayload,
    result: RejectAutomationProposalResult,
  }),
  [AutomationSetPausedCommand]: defineCommandDescriptor({
    command: AutomationSetPausedCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: EntityVersion },
    payload: SetAutomationRulePausedPayload,
    result: SetAutomationRulePausedResult,
  }),
  [GrantSourceDisclosureCommand]: defineCommandDescriptor({
    command: GrantSourceDisclosureCommand,
    ...humanCommandPolicy(TargetInvalidated),
    precondition: {},
    payload: GrantSourceDisclosurePayload,
    result: GrantSourceDisclosureResult,
  }),
  [RevokeSourceDisclosureCommand]: defineCommandDescriptor({
    command: RevokeSourceDisclosureCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: { expectedVersion: Revision },
    payload: RevokeSourceDisclosurePayload,
    result: RevokeSourceDisclosureResult,
  }),
} as const;

export const ObservationCommand = Schema.Union([
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[ObservationSubscriptionCreateCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[ObservationSubscriptionUpdateCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[ObservationSubscriptionPauseCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[ObservationSubscriptionResumeCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[ObservationSubscriptionDeleteCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRuleCreateCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRuleUpdateCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRulePauseCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRuleResumeCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRuleRevokeCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationPutGrantCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRevokeGrantCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationConfirmProposalCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRejectProposalCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationSetPausedCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[GrantSourceDisclosureCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[RevokeSourceDisclosureCommand]),
]);
export type ObservationCommand = typeof ObservationCommand.Type;
