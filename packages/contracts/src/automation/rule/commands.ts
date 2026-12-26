import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  humanCommandPolicy,
  TargetInvalidated,
  VersionConflict,
} from "../../protocol/command/errors.ts";
import { defineCommandDescriptor, strictCommandStruct } from "../../protocol/command/primitives.ts";
import {
  AutomationGrantId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
} from "../../protocol/identity/ids.ts";
import { AutomationPutGrantCommand, AutomationRevokeGrantCommand } from "../grant/commands.ts";
import { AutomationExecutorKind, AutomationRuleAction, ObservationRule } from "./rules.ts";

export const AutomationRuleCreateCommand = "automation.rule.create";
export const AutomationRuleUpdateCommand = "automation.rule.update";
export const AutomationRulePauseCommand = "automation.rule.pause";
export const AutomationRuleResumeCommand = "automation.rule.resume";
export const AutomationRuleRevokeCommand = "automation.rule.revoke";

export const AutomationRuleCrudCommands = [
  AutomationRuleCreateCommand,
  AutomationRuleUpdateCommand,
  AutomationRulePauseCommand,
  AutomationRuleResumeCommand,
  AutomationRuleRevokeCommand,
] as const;

export const AutomationConfirmProposalCommand = "automation.confirmProposal";
export const AutomationRejectProposalCommand = "automation.rejectProposal";
export const AutomationSetPausedCommand = "automation.setPaused";

export const AutomationHumanCommands = [
  AutomationPutGrantCommand,
  AutomationRevokeGrantCommand,
  AutomationConfirmProposalCommand,
  AutomationRejectProposalCommand,
  AutomationSetPausedCommand,
] as const;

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

export const SetAutomationRulePausedPayload = strictCommandStruct({
  subscriptionId: ObservationSubscriptionId,
  ruleId: ObservationRuleId,
  paused: Schema.Boolean,
});
export type SetAutomationRulePausedPayload = typeof SetAutomationRulePausedPayload.Type;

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

const SubscriptionIdentity = { subscriptionId: ObservationSubscriptionId };
const RuleIdentity = { ...SubscriptionIdentity, ruleId: ObservationRuleId };
const RulePolicy = {
  coalesceWindowMs: Schema.optionalKey(NonNegativeInt),
  offlineCatchupEnabled: Schema.optionalKey(Schema.Boolean),
  maxWakesPerWindow: Schema.optionalKey(PositiveInt),
  quotaWindowMs: Schema.optionalKey(ObservationRule.fields.quotaWindowMs),
};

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
  reportTargetConversationId: Schema.optionalKey(Schema.NullOr(ConversationId)),
  ...RulePolicy,
});
const AutomationRuleUpdatePayload = strictCommandStruct({
  ...RuleIdentity,
  expectedGrantRevision: Schema.optionalKey(Revision),
  action: Schema.optionalKey(RuleAction),
  reportTargetConversationId: Schema.optionalKey(Schema.NullOr(ConversationId)),
  grantId: Schema.optionalKey(Schema.NullOr(AutomationGrantId)),
  ...RulePolicy,
});
const AutomationRulePausePayload = strictCommandStruct(RuleIdentity);
const AutomationRuleResumePayload = AutomationRulePausePayload;
const AutomationRuleRevokePayload = AutomationRulePausePayload;

const RuleCrudResult = Schema.Struct({ rule: ObservationRule });
const RuleApprovalCrudResult = Schema.Struct({
  ...RuleCrudResult.fields,
  approvalRequired: Schema.Boolean,
});

export const AutomationRuleCommandDescriptors = {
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
} as const;
