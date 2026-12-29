import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import { ScheduledTaskSchedule } from "./scheduleTrigger.ts";
import {
  humanCommandPolicy,
  TargetInvalidated,
  VersionConflict,
} from "../../protocol/command/errors.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import {
  BotId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
} from "../../protocol/identity/ids.ts";
import { ObservationSubscription } from "../truth/observation.ts";
import { ExternalAccountBeginAuthorizationResponse } from "../externalAccount.ts";
import { ObservationInstant, ObservationSourceKind } from "../truth/sourceKind.ts";

export const ObservationSubscriptionCreateCommand = "observation.subscription.create";
export const ObservationSubscriptionUpdateCommand = "observation.subscription.update";
export const ObservationSubscriptionPauseCommand = "observation.subscription.pause";
export const ObservationSubscriptionResumeCommand = "observation.subscription.resume";
export const ObservationSubscriptionDeleteCommand = "observation.subscription.delete";

export const ObservationSubscriptionCrudCommands = [
  ObservationSubscriptionCreateCommand,
  ObservationSubscriptionUpdateCommand,
  ObservationSubscriptionPauseCommand,
  ObservationSubscriptionResumeCommand,
  ObservationSubscriptionDeleteCommand,
] as const;

const SubscriptionIdentity = { subscriptionId: ObservationSubscriptionId };
const SubscriptionSchedule = {
  schedule: Schema.optionalKey(Schema.NullOr(ScheduledTaskSchedule)),
  nextDueAt: Schema.optionalKey(Schema.NullOr(ObservationInstant)),
};

const ObservationSubscriptionCreatePayload = strictCommandStruct({
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  expectedGmailGrantRevision:
    ExternalAccountBeginAuthorizationResponse.fields.expectedGmailGrantRevision,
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

export const ObservationSubscriptionCommandDescriptors = {
  [ObservationSubscriptionCreateCommand]: defineCommandDescriptor({
    command: ObservationSubscriptionCreateCommand,
    ...humanCommandPolicy(TargetInvalidated),
    precondition: {},
    payload: ObservationSubscriptionCreatePayload,
    result: Schema.Struct({
      ...SubscriptionCrudResult.fields,
      // Only set when reusing a differently encoded record. The subscription stays verbatim.
      canonicalForgeTargetKey: Schema.optionalKey(TrimmedNonEmptyString),
    }),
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
} as const;

export const ObservationSubscriptionCommand = Schema.Union([
  makeCommandEnvelopeSchema(
    ObservationSubscriptionCommandDescriptors[ObservationSubscriptionCreateCommand],
  ),
  makeCommandEnvelopeSchema(
    ObservationSubscriptionCommandDescriptors[ObservationSubscriptionUpdateCommand],
  ),
  makeCommandEnvelopeSchema(
    ObservationSubscriptionCommandDescriptors[ObservationSubscriptionPauseCommand],
  ),
  makeCommandEnvelopeSchema(
    ObservationSubscriptionCommandDescriptors[ObservationSubscriptionResumeCommand],
  ),
  makeCommandEnvelopeSchema(
    ObservationSubscriptionCommandDescriptors[ObservationSubscriptionDeleteCommand],
  ),
]);
export type ObservationSubscriptionCommand = typeof ObservationSubscriptionCommand.Type;
