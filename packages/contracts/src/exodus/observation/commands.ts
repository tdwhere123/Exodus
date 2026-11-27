import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "../../identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../commands/primitives.ts";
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
} from "../ids.ts";
import { AutomationGrantCeiling, ObservationInstant } from "./grants.ts";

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

export const ObservationCommandDescriptors = {
  [AutomationPutGrantCommand]: defineCommandDescriptor({
    command: AutomationPutGrantCommand,
    precondition: { expectedVersion: Schema.NullOr(Revision) },
    payload: PutAutomationGrantPayload,
    result: PutAutomationGrantResult,
  }),
  [AutomationRevokeGrantCommand]: defineCommandDescriptor({
    command: AutomationRevokeGrantCommand,
    precondition: { expectedVersion: Revision },
    payload: RevokeAutomationGrantPayload,
    result: RevokeAutomationGrantResult,
  }),
  [AutomationConfirmProposalCommand]: defineCommandDescriptor({
    command: AutomationConfirmProposalCommand,
    precondition: { expectedVersion: EntityVersion },
    payload: ConfirmAutomationProposalPayload,
    result: ConfirmAutomationProposalResult,
  }),
  [AutomationRejectProposalCommand]: defineCommandDescriptor({
    command: AutomationRejectProposalCommand,
    precondition: { expectedVersion: EntityVersion },
    payload: RejectAutomationProposalPayload,
    result: RejectAutomationProposalResult,
  }),
  [AutomationSetPausedCommand]: defineCommandDescriptor({
    command: AutomationSetPausedCommand,
    precondition: { expectedVersion: EntityVersion },
    payload: SetAutomationRulePausedPayload,
    result: SetAutomationRulePausedResult,
  }),
  [GrantSourceDisclosureCommand]: defineCommandDescriptor({
    command: GrantSourceDisclosureCommand,
    precondition: {},
    payload: GrantSourceDisclosurePayload,
    result: GrantSourceDisclosureResult,
  }),
  [RevokeSourceDisclosureCommand]: defineCommandDescriptor({
    command: RevokeSourceDisclosureCommand,
    precondition: { expectedVersion: Schema.NullOr(Revision) },
    payload: RevokeSourceDisclosurePayload,
    result: RevokeSourceDisclosureResult,
  }),
} as const;

export const ObservationCommand = Schema.Union([
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationPutGrantCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRevokeGrantCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationConfirmProposalCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationRejectProposalCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[AutomationSetPausedCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[GrantSourceDisclosureCommand]),
  makeCommandEnvelopeSchema(ObservationCommandDescriptors[RevokeSourceDisclosureCommand]),
]);
export type ObservationCommand = typeof ObservationCommand.Type;
