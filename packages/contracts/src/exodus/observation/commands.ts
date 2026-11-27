import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "../../identity/baseSchemas.ts";
import {
  AutomationGrantId,
  BotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "../ids.ts";
import { AutomationGrantCeiling, ObservationInstant } from "./grants.ts";

const strictObservationStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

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
] as const;

export const DisclosureHumanCommands = [
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
] as const;

export const ObservationHumanCommands = [
  ...AutomationHumanCommands,
  ...DisclosureHumanCommands,
] as const;

export const PutAutomationGrantPayload = strictObservationStruct({
  grantId: AutomationGrantId,
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  ceiling: AutomationGrantCeiling,
});
export type PutAutomationGrantPayload = typeof PutAutomationGrantPayload.Type;

export const RevokeAutomationGrantPayload = strictObservationStruct({
  grantId: AutomationGrantId,
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  ceiling: Schema.optionalKey(AutomationGrantCeiling),
});
export type RevokeAutomationGrantPayload = typeof RevokeAutomationGrantPayload.Type;

export const ConfirmAutomationProposalPayload = strictObservationStruct({
  subscriptionId: ObservationSubscriptionId,
  ruleId: ObservationRuleId,
  proposalDigest: TrimmedNonEmptyString,
  proposalRequestId: RequestId,
  grantId: AutomationGrantId,
  expectedGrantRevision: Revision,
});
export type ConfirmAutomationProposalPayload = typeof ConfirmAutomationProposalPayload.Type;

export const RejectAutomationProposalPayload = strictObservationStruct({
  subscriptionId: ObservationSubscriptionId,
  ruleId: ObservationRuleId,
  proposalDigest: TrimmedNonEmptyString,
  proposalRequestId: RequestId,
});
export type RejectAutomationProposalPayload = typeof RejectAutomationProposalPayload.Type;

export const GrantSourceDisclosurePayload = strictObservationStruct({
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

export const RevokeSourceDisclosurePayload = strictObservationStruct({
  disclosureId: SourceDisclosureId,
});
export type RevokeSourceDisclosurePayload = typeof RevokeSourceDisclosurePayload.Type;
