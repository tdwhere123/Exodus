import * as Schema from "effect/Schema";

import { ProjectId } from "../../protocol/identity/baseSchemas.ts";
import {
  humanCommandPolicy,
  TargetInvalidated,
  VersionConflict,
} from "../../protocol/command/errors.ts";
import { defineCommandDescriptor, strictCommandStruct } from "../../protocol/command/primitives.ts";
import {
  AutomationGrantId,
  BotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "../../protocol/identity/ids.ts";
import { ObservationInstant } from "../../observation/truth/sourceKind.ts";
import { AutomationGrantCeiling } from "./grants.ts";

export const AutomationPutGrantCommand = "automation.putGrant";
export const AutomationRevokeGrantCommand = "automation.revokeGrant";

export const GrantSourceDisclosureCommand = "disclosure.grant";
export const RevokeSourceDisclosureCommand = "disclosure.revoke";

export const DisclosureHumanCommands = [
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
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

export const AutomationGrantCommandDescriptors = {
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
