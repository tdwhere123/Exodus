import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import {
  AutomationGrantId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "../../protocol/identity/ids.ts";
import { ObservationInstant } from "../../observation/truth/sourceKind.ts";
import { SourceRevisionRef } from "../../source/catalog/sources.ts";
import { AutomationExecutorKind } from "../rule/rules.ts";

export const ObservationDeliveryChannel = Schema.Literals([
  "notification_view",
  "worker_execution",
  "deterministic_execution",
]);
export type ObservationDeliveryChannel = typeof ObservationDeliveryChannel.Type;

export const ObservationDeliveryStatus = Schema.Literals([
  "pending",
  "delivered",
  "admitted",
  "withheld_rule_paused",
  "suppressed_quota",
  "suppressed_offline",
  "denied_auth",
  "failed",
  "unknown",
  "expired",
  "unsupported_source",
]);
export type ObservationDeliveryStatus = typeof ObservationDeliveryStatus.Type;

export const SealedObservationDisclosure = Schema.Struct({
  revision: Schema.optionalKey(Revision),
  disclosureId: SourceDisclosureId,
  sourceId: Schema.NullOr(SourceId),
  sourceRevision: Schema.NullOr(Revision),
  subscriptionId: Schema.NullOr(ObservationSubscriptionId),
  expiresAt: Schema.NullOr(ObservationInstant),
}).check(
  Schema.makeFilter(
    ({ sourceId, sourceRevision, subscriptionId }) =>
      (sourceId !== null) === (sourceRevision !== null) &&
      (sourceId !== null) !== (subscriptionId !== null),
    { expected: "exactly one sealed disclosure selector" },
  ),
);
export type SealedObservationDisclosure = typeof SealedObservationDisclosure.Type;

export const SealedObservationAction = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  targetKind: AutomationExecutorKind,
  causalRootId: TrimmedNonEmptyString,
  causalParentId: Schema.NullOr(TrimmedNonEmptyString),
  causalDepth: NonNegativeInt,
  disclosures: Schema.Array(SealedObservationDisclosure),
});
export type SealedObservationAction = typeof SealedObservationAction.Type;

export const ObservationDelivery = Schema.Struct({
  deliveryId: ObservationDeliveryId,
  subscriptionId: ObservationSubscriptionId,
  ruleId: Schema.NullOr(ObservationRuleId),
  ruleVersion: Schema.NullOr(EntityVersion),
  channel: ObservationDeliveryChannel,
  grantId: Schema.NullOr(AutomationGrantId),
  grantRevision: Schema.NullOr(Revision),
  coalesceKey: TrimmedNonEmptyString,
  eventIds: Schema.Array(ObservationEventId),
  sourceRefs: Schema.Array(SourceRevisionRef),
  sealedAction: Schema.NullOr(SealedObservationAction),
  timingGeneration: Schema.NullOr(TrimmedNonEmptyString),
  dueMonoMs: Schema.NullOr(NonNegativeInt),
  claimGeneration: Schema.NullOr(TrimmedNonEmptyString),
  claimedMonoMs: Schema.NullOr(NonNegativeInt),
  status: ObservationDeliveryStatus,
  executionRef: Schema.NullOr(TrimmedNonEmptyString),
  reason: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    (delivery) =>
      (delivery.grantId !== null) === (delivery.grantRevision !== null) &&
      (delivery.timingGeneration !== null) === (delivery.dueMonoMs !== null) &&
      (delivery.claimGeneration !== null) === (delivery.claimedMonoMs !== null) &&
      (delivery.channel === "notification_view"
        ? delivery.ruleId === null &&
          delivery.ruleVersion === null &&
          delivery.grantId === null &&
          delivery.sealedAction === null &&
          delivery.timingGeneration === null &&
          delivery.claimGeneration === null &&
          (delivery.status === "pending" ||
            delivery.status === "delivered" ||
            delivery.status === "failed" ||
            delivery.status === "unknown")
        : delivery.ruleId !== null &&
          delivery.ruleVersion !== null &&
          delivery.status !== "delivered") &&
      (delivery.claimGeneration === null ||
        (delivery.sealedAction !== null &&
          (delivery.status === "admitted" ||
            delivery.status === "failed" ||
            delivery.status === "unknown"))),
    { expected: "consistent view-only vs execution-only observation delivery fields" },
  ),
);
export type ObservationDelivery = typeof ObservationDelivery.Type;
