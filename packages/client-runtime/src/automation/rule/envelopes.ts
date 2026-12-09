import type {
  AutomationGrantId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import {
  AutomationConfirmProposalCommand,
  AutomationRejectProposalCommand,
  AutomationRuleCreateCommand,
  AutomationRulePauseCommand,
  AutomationRuleResumeCommand,
  AutomationRuleRevokeCommand,
  AutomationRuleUpdateCommand,
  AutomationSetPausedCommand,
  ConfirmAutomationProposalPayload,
  RejectAutomationProposalPayload,
  SetAutomationRulePausedPayload,
} from "@exodus/contracts/automation";
import { ObservationCommandDescriptors } from "@exodus/contracts/observation";
import type { CommandEnvelope, CommandPayloadFor } from "@exodus/contracts/protocol/command";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const decodeConfirmProposalPayload = Schema.decodeUnknownSync(ConfirmAutomationProposalPayload, {
  onExcessProperty: "error",
});
const decodeRejectProposalPayload = Schema.decodeUnknownSync(RejectAutomationProposalPayload, {
  onExcessProperty: "error",
});
const encodeConfirmProposalPayload = Schema.encodeSync(ConfirmAutomationProposalPayload);
const encodeRejectProposalPayload = Schema.encodeSync(RejectAutomationProposalPayload);
const encodeSetPausedPayload = Schema.encodeSync(SetAutomationRulePausedPayload);
const encodeCreateAutomationRule = Schema.encodeSync(
  ObservationCommandDescriptors[AutomationRuleCreateCommand].payload,
  { onExcessProperty: "error" },
);
const encodeUpdateAutomationRule = Schema.encodeSync(
  ObservationCommandDescriptors[AutomationRuleUpdateCommand].payload,
  { onExcessProperty: "error" },
);
const encodePauseAutomationRule = Schema.encodeSync(
  ObservationCommandDescriptors[AutomationRulePauseCommand].payload,
  { onExcessProperty: "error" },
);
const encodeResumeAutomationRule = Schema.encodeSync(
  ObservationCommandDescriptors[AutomationRuleResumeCommand].payload,
  { onExcessProperty: "error" },
);
const encodeRevokeAutomationRule = Schema.encodeSync(
  ObservationCommandDescriptors[AutomationRuleRevokeCommand].payload,
  { onExcessProperty: "error" },
);

export const makeSetAutomationRulePausedEnvelope = ({
  requestId,
  expectedVersion,
  subscriptionId,
  ruleId,
  paused,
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

export const makeCreateAutomationRuleEnvelope = ({
  requestId,
  ...payload
}: CommandPayloadFor<typeof AutomationRuleCreateCommand> & {
  readonly requestId: string;
}) =>
  makeCommandEnvelope<typeof AutomationRuleCreateCommand>({
    requestId,
    command: AutomationRuleCreateCommand,
    payload: encodeCreateAutomationRule(payload),
  });

export const makeUpdateAutomationRuleEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof AutomationRuleUpdateCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof AutomationRuleUpdateCommand>({
    requestId,
    expectedVersion,
    command: AutomationRuleUpdateCommand,
    payload: encodeUpdateAutomationRule(payload),
  });

export const makePauseAutomationRuleEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof AutomationRulePauseCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof AutomationRulePauseCommand>({
    requestId,
    expectedVersion,
    command: AutomationRulePauseCommand,
    payload: encodePauseAutomationRule(payload),
  });

export const makeResumeAutomationRuleEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof AutomationRuleResumeCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof AutomationRuleResumeCommand>({
    requestId,
    expectedVersion,
    command: AutomationRuleResumeCommand,
    payload: encodeResumeAutomationRule(payload),
  });

export const makeRevokeAutomationRuleEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof AutomationRuleRevokeCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof AutomationRuleRevokeCommand>({
    requestId,
    expectedVersion,
    command: AutomationRuleRevokeCommand,
    payload: encodeRevokeAutomationRule(payload),
  });
