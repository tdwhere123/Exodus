import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { ExecutionRuntimeCeiling, ToolId } from "../../execution/binding/execution.ts";
import {
  AutomationGrantId,
  BotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  RoomId,
  SourceDisclosureId,
  SourceId,
} from "../../protocol/identity/ids.ts";

// Canonical UTC timestamps also sort chronologically as SQLite text keys.
export const ObservationInstant = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
  Schema.makeFilter((value) => {
    const time = DateTime.make(value);
    return Option.isSome(time) && DateTime.formatIso(time.value) === value;
  }),
);
export type ObservationInstant = typeof ObservationInstant.Type;

export const LEGACY_OBSERVATION_SOURCE_KINDS = [
  "schedule",
  "webhook",
  "pull_request",
  "issue",
  "workflow",
  "host_perception",
] as const;

export const ObservationSourceKind = Schema.Union([
  Schema.Literals(LEGACY_OBSERVATION_SOURCE_KINDS),
  Schema.String.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-z](?:[a-z0-9-]*[a-z0-9])?\.[a-z](?:[a-z0-9-]*[a-z0-9])?$/),
  ),
]);
export type ObservationSourceKind = typeof ObservationSourceKind.Type;

export const AutomationAudience = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user_private") }),
  Schema.Struct({ kind: Schema.Literal("bot_private"), botId: BotId }),
  Schema.Struct({ kind: Schema.Literal("room"), roomId: RoomId }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ kind: Schema.Literal("restricted_work") }),
]);
export type AutomationAudience = typeof AutomationAudience.Type;

export const AutomationSourceSelector = Schema.Union([
  Schema.Struct({
    ownerKind: Schema.Literal("user_private"),
    sourceKind: Schema.optionalKey(ObservationSourceKind),
  }),
  Schema.Struct({
    ownerKind: Schema.Literal("project"),
    projectId: ProjectId,
    sourceKind: Schema.optionalKey(ObservationSourceKind),
  }),
  Schema.Struct({
    ownerKind: Schema.Literal("room"),
    roomId: RoomId,
    sourceKind: Schema.optionalKey(ObservationSourceKind),
  }),
  Schema.Struct({
    ownerKind: Schema.Literal("bot_private"),
    botId: BotId,
    sourceKind: Schema.optionalKey(ObservationSourceKind),
  }),
]);
export type AutomationSourceSelector = typeof AutomationSourceSelector.Type;

export const AutomationAllowedAction = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    executorKind: Schema.Literal("bot_worker"),
    toolIds: Schema.Array(ToolId),
    audience: AutomationAudience,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    executorKind: Schema.Literal("deterministic_workflow"),
    workflowName: TrimmedNonEmptyString,
    workflowVersion: Schema.optionalKey(PositiveInt),
    audience: AutomationAudience,
  }),
]);
export type AutomationAllowedAction = typeof AutomationAllowedAction.Type;

export const AutomationGrantCeiling = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  sourceSelectors: Schema.Array(AutomationSourceSelector),
  triggers: Schema.Array(ObservationSourceKind),
  allowedActions: Schema.Array(AutomationAllowedAction),
  allowedToolIds: Schema.Array(ToolId),
  runtimeCeiling: ExecutionRuntimeCeiling,
  allowedAudiences: Schema.Array(AutomationAudience),
  minIntervalMs: NonNegativeInt,
  quotaWindowMs: PositiveInt.check(Schema.isGreaterThanOrEqualTo(1_000)),
  maxRunsPerWindow: PositiveInt,
  maxCostUnitsPerWindow: Schema.NullOr(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  maxConcurrency: PositiveInt,
  maxDepth: NonNegativeInt,
  maxFanOut: PositiveInt,
  allowWebhook: Schema.Boolean,
  allowOfflineCatchup: Schema.Boolean,
});
export type AutomationGrantCeiling = typeof AutomationGrantCeiling.Type;

export const AutomationGrant = Schema.Struct({
  grantId: AutomationGrantId,
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  ceiling: AutomationGrantCeiling,
  revision: Revision,
  revokedAt: Schema.NullOr(ObservationInstant),
  commandRequestId: RequestId,
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
});
export type AutomationGrant = typeof AutomationGrant.Type;

export const SourceDisclosureGrant = Schema.Struct({
  disclosureId: SourceDisclosureId,
  targetBotId: BotId,
  ruleId: Schema.NullOr(ObservationRuleId),
  sourceId: Schema.NullOr(SourceId),
  sourceRevision: Schema.NullOr(Revision),
  subscriptionId: Schema.NullOr(ObservationSubscriptionId),
  expiresAt: Schema.NullOr(ObservationInstant),
  revokedAt: Schema.NullOr(ObservationInstant),
  revision: Revision,
  commandRequestId: RequestId,
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    ({ sourceId, sourceRevision, subscriptionId }) =>
      (sourceId !== null) === (sourceRevision !== null) &&
      (sourceId !== null) !== (subscriptionId !== null),
    { expected: "exactly one source revision pair or subscription selector" },
  ),
);
export type SourceDisclosureGrant = typeof SourceDisclosureGrant.Type;
