import type { ProjectId } from "@exodus/contracts";
import {
  AutomationConfirmProposalCommand,
  AutomationPutGrantCommand,
  AutomationRejectProposalCommand,
  AutomationRevokeGrantCommand,
  AutomationSetPausedCommand,
  ConfirmAutomationProposalPayload,
  GrantSourceDisclosureCommand,
  GrantSourceDisclosurePayload,
  PutAutomationGrantPayload,
  RejectAutomationProposalPayload,
  RevokeAutomationGrantPayload,
  RevokeSourceDisclosureCommand,
  RevokeSourceDisclosurePayload,
  SetAutomationRulePausedPayload,
  type AutomationGrantCeiling,
  type AutomationGrantId,
  type BotId,
  type CommandEnvelope,
  type EntityVersion,
  type ObservationInstant,
  type ObservationRuleId,
  type ObservationSubscriptionId,
  type RequestId,
  type Revision,
  type SourceDisclosureId,
  type SourceId,
} from "@exodus/contracts/exodus";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../command.ts";

const decodePutGrantPayload = Schema.decodeUnknownSync(PutAutomationGrantPayload, {
  onExcessProperty: "error",
});
const decodeRevokeGrantPayload = Schema.decodeUnknownSync(RevokeAutomationGrantPayload, {
  onExcessProperty: "error",
});
const decodeConfirmProposalPayload = Schema.decodeUnknownSync(ConfirmAutomationProposalPayload, {
  onExcessProperty: "error",
});
const decodeRejectProposalPayload = Schema.decodeUnknownSync(RejectAutomationProposalPayload, {
  onExcessProperty: "error",
});
const decodeGrantDisclosurePayload = Schema.decodeUnknownSync(GrantSourceDisclosurePayload, {
  onExcessProperty: "error",
});
const decodeRevokeDisclosurePayload = Schema.decodeUnknownSync(RevokeSourceDisclosurePayload, {
  onExcessProperty: "error",
});

const encodePutGrantPayload = Schema.encodeSync(PutAutomationGrantPayload);
const encodeRevokeGrantPayload = Schema.encodeSync(RevokeAutomationGrantPayload);
const encodeConfirmProposalPayload = Schema.encodeSync(ConfirmAutomationProposalPayload);
const encodeRejectProposalPayload = Schema.encodeSync(RejectAutomationProposalPayload);
const encodeGrantDisclosurePayload = Schema.encodeSync(GrantSourceDisclosurePayload);
const encodeRevokeDisclosurePayload = Schema.encodeSync(RevokeSourceDisclosurePayload);
const encodeSetPausedPayload = Schema.encodeSync(SetAutomationRulePausedPayload);

export const makeSetAutomationRulePausedEnvelope = ({
  requestId, expectedVersion, subscriptionId, ruleId, paused,
}: SetAutomationRulePausedPayload & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof AutomationSetPausedCommand>({
    requestId,
    expectedVersion,
    command: AutomationSetPausedCommand,
    payload: encodeSetPausedPayload({ subscriptionId, ruleId, paused }),
  });

export const makePutAutomationGrantEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: Revision | null;
  readonly grantId: AutomationGrantId;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly ceiling: AutomationGrantCeiling;
}): CommandEnvelope<typeof AutomationPutGrantCommand> => {
  const decoded = decodePutGrantPayload({
    grantId: input.grantId,
    botId: input.botId,
    projectId: input.projectId,
    ceiling: input.ceiling,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: AutomationPutGrantCommand,
    payload: encodePutGrantPayload(decoded),
  });
};

export const makeRevokeAutomationGrantEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: Revision;
  readonly grantId: AutomationGrantId;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly ceiling?: AutomationGrantCeiling;
}): CommandEnvelope<typeof AutomationRevokeGrantCommand> => {
  const decoded = decodeRevokeGrantPayload({
    grantId: input.grantId,
    botId: input.botId,
    projectId: input.projectId,
    ...(input.ceiling === undefined ? {} : { ceiling: input.ceiling }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: AutomationRevokeGrantCommand,
    payload: encodeRevokeGrantPayload(decoded),
  });
};

export const makeConfirmAutomationProposalEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: EntityVersion;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly ruleId: ObservationRuleId;
  readonly proposalDigest: string;
  readonly proposalRequestId: RequestId;
  readonly grantId: AutomationGrantId;
  readonly expectedGrantRevision: Revision;
}): CommandEnvelope<typeof AutomationConfirmProposalCommand> => {
  const decoded = decodeConfirmProposalPayload({
    subscriptionId: input.subscriptionId,
    ruleId: input.ruleId,
    proposalDigest: input.proposalDigest,
    proposalRequestId: input.proposalRequestId,
    grantId: input.grantId,
    expectedGrantRevision: input.expectedGrantRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: AutomationConfirmProposalCommand,
    payload: encodeConfirmProposalPayload(decoded),
  });
};

export const makeRejectAutomationProposalEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion: EntityVersion;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly ruleId: ObservationRuleId;
  readonly proposalDigest: string;
  readonly proposalRequestId: RequestId;
}): CommandEnvelope<typeof AutomationRejectProposalCommand> => {
  const decoded = decodeRejectProposalPayload({
    subscriptionId: input.subscriptionId,
    ruleId: input.ruleId,
    proposalDigest: input.proposalDigest,
    proposalRequestId: input.proposalRequestId,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: AutomationRejectProposalCommand,
    payload: encodeRejectProposalPayload(decoded),
  });
};

export const makeGrantSourceDisclosureEnvelope = (input: {
  readonly requestId: string;
  readonly disclosureId?: SourceDisclosureId;
  readonly targetBotId: BotId;
  readonly ruleId?: ObservationRuleId | null;
  readonly sourceId?: SourceId | null;
  readonly sourceRevision?: Revision | null;
  readonly subscriptionId?: ObservationSubscriptionId | null;
  readonly expiresAt?: ObservationInstant | null;
}): CommandEnvelope<typeof GrantSourceDisclosureCommand> => {
  const decoded = decodeGrantDisclosurePayload({
    ...(input.disclosureId === undefined ? {} : { disclosureId: input.disclosureId }),
    targetBotId: input.targetBotId,
    ...(input.ruleId === undefined ? {} : { ruleId: input.ruleId }),
    ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
    ...(input.sourceRevision === undefined ? {} : { sourceRevision: input.sourceRevision }),
    ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: GrantSourceDisclosureCommand,
    payload: encodeGrantDisclosurePayload(decoded),
  });
};

export const makeRevokeSourceDisclosureEnvelope = (input: {
  readonly requestId: string;
  readonly expectedVersion?: Revision | null;
  readonly disclosureId: SourceDisclosureId;
}): CommandEnvelope<typeof RevokeSourceDisclosureCommand> => {
  const decoded = decodeRevokeDisclosurePayload({
    disclosureId: input.disclosureId,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: RevokeSourceDisclosureCommand,
    payload: encodeRevokeDisclosurePayload(decoded),
  });
};
