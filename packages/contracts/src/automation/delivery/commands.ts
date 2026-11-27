import * as Schema from "effect/Schema";

import {
  ObservationSubscriptionCommandDescriptors,
  ObservationSubscriptionCreateCommand,
  ObservationSubscriptionCrudCommands,
  ObservationSubscriptionDeleteCommand,
  ObservationSubscriptionPauseCommand,
  ObservationSubscriptionResumeCommand,
  ObservationSubscriptionUpdateCommand,
} from "../../observation/subscription/commands.ts";
import { makeCommandEnvelopeSchema } from "../../protocol/command/primitives.ts";
import {
  AutomationGrantCommandDescriptors,
  AutomationPutGrantCommand,
  AutomationRevokeGrantCommand,
  DisclosureHumanCommands,
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
} from "../grant/commands.ts";
import {
  AutomationConfirmProposalCommand,
  AutomationHumanCommands,
  AutomationRejectProposalCommand,
  AutomationRuleCommandDescriptors,
  AutomationRuleCreateCommand,
  AutomationRuleCrudCommands,
  AutomationRulePauseCommand,
  AutomationRuleResumeCommand,
  AutomationRuleRevokeCommand,
  AutomationRuleUpdateCommand,
  AutomationSetPausedCommand,
} from "../rule/commands.ts";

export const ObservationCrudCommands = [
  ...ObservationSubscriptionCrudCommands,
  ...AutomationRuleCrudCommands,
] as const;
export type ObservationCrudCommandTag = (typeof ObservationCrudCommands)[number];

export const ObservationHumanCommands = [
  ...ObservationCrudCommands,
  ...AutomationHumanCommands,
  ...DisclosureHumanCommands,
] as const;

export const ObservationCommandDescriptors = {
  ...ObservationSubscriptionCommandDescriptors,
  ...AutomationRuleCommandDescriptors,
  ...AutomationGrantCommandDescriptors,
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
