import type {
  ProjectId,
  AutomationGrantId,
  BotId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  AutomationConfirmProposalCommand,
  AutomationPutGrantCommand,
  AutomationRejectProposalCommand,
  AutomationRevokeGrantCommand,
  AutomationSetPausedCommand,
  ConfirmAutomationProposalPayload,
  GrantSourceDisclosureCommand,
  GrantSourceDisclosurePayload,
  AutomationRuleCreateCommand,
  AutomationRuleUpdateCommand,
  AutomationRulePauseCommand,
  AutomationRuleResumeCommand,
  AutomationRuleRevokeCommand,
  PutAutomationGrantPayload,
  RejectAutomationProposalPayload,
  RevokeAutomationGrantPayload,
  RevokeSourceDisclosureCommand,
  RevokeSourceDisclosurePayload,
  SetAutomationRulePausedPayload,
  type AutomationGrantCeiling,
} from "@exodus/contracts/automation";
import {
  ObservationCommandDescriptors,
  ObservationSubscriptionCreateCommand,
  ObservationSubscriptionUpdateCommand,
  ObservationSubscriptionPauseCommand,
  ObservationSubscriptionResumeCommand,
  ObservationSubscriptionDeleteCommand,
  type ObservationInstant,
} from "@exodus/contracts/observation";
import type { CommandEnvelope, CommandPayloadFor } from "@exodus/contracts/protocol/command";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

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
  readonly expectedVersion: Revision;
  readonly disclosureId: SourceDisclosureId;
}): CommandEnvelope<typeof RevokeSourceDisclosureCommand> => {
  const decoded = decodeRevokeDisclosurePayload({
    disclosureId: input.disclosureId,
  });
  return makeCommandEnvelope<typeof RevokeSourceDisclosureCommand>({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion,
    command: RevokeSourceDisclosureCommand,
    payload: encodeRevokeDisclosurePayload(decoded),
  });
};

const encodeCreateObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionCreateCommand].payload,
  { onExcessProperty: "error" },
);
const encodeUpdateObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionUpdateCommand].payload,
  { onExcessProperty: "error" },
);
const encodePauseObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionPauseCommand].payload,
  { onExcessProperty: "error" },
);
const encodeResumeObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionResumeCommand].payload,
  { onExcessProperty: "error" },
);
const encodeDeleteObservationSubscription = Schema.encodeSync(
  ObservationCommandDescriptors[ObservationSubscriptionDeleteCommand].payload,
  { onExcessProperty: "error" },
);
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

export const makeCreateObservationSubscriptionEnvelope = ({
  requestId,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionCreateCommand> & {
  readonly requestId: string;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionCreateCommand>({
    requestId,
    command: ObservationSubscriptionCreateCommand,
    payload: encodeCreateObservationSubscription(payload),
  });

export const makeUpdateObservationSubscriptionEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionUpdateCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionUpdateCommand>({
    requestId,
    expectedVersion,
    command: ObservationSubscriptionUpdateCommand,
    payload: encodeUpdateObservationSubscription(payload),
  });

export const makePauseObservationSubscriptionEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionPauseCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionPauseCommand>({
    requestId,
    expectedVersion,
    command: ObservationSubscriptionPauseCommand,
    payload: encodePauseObservationSubscription(payload),
  });

export const makeResumeObservationSubscriptionEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionResumeCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionResumeCommand>({
    requestId,
    expectedVersion,
    command: ObservationSubscriptionResumeCommand,
    payload: encodeResumeObservationSubscription(payload),
  });

export const makeDeleteObservationSubscriptionEnvelope = ({
  requestId,
  expectedVersion,
  ...payload
}: CommandPayloadFor<typeof ObservationSubscriptionDeleteCommand> & {
  readonly requestId: string;
  readonly expectedVersion: number;
}) =>
  makeCommandEnvelope<typeof ObservationSubscriptionDeleteCommand>({
    requestId,
    expectedVersion,
    command: ObservationSubscriptionDeleteCommand,
    payload: encodeDeleteObservationSubscription(payload),
  });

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
