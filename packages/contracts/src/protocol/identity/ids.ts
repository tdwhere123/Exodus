import * as Schema from "effect/Schema";

import { PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const BotId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusBotId"));
export type BotId = typeof BotId.Type;
export const ConversationId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusConversationId"));
export type ConversationId = typeof ConversationId.Type;
export const BindingId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusBindingId"));
export type BindingId = typeof BindingId.Type;
export const RoomId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusRoomId"));
export type RoomId = typeof RoomId.Type;
export const MessageId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusMessageId"));
export type MessageId = typeof MessageId.Type;
export const DeliveryId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusDeliveryId"));
export type DeliveryId = typeof DeliveryId.Type;
export const WorkItemId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusWorkItemId"));
export type WorkItemId = typeof WorkItemId.Type;
export const WorkAttemptId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusWorkAttemptId"));
export type WorkAttemptId = typeof WorkAttemptId.Type;
export const SourceId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusSourceId"));
export type SourceId = typeof SourceId.Type;
export const AnchorId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusAnchorId"));
export type AnchorId = typeof AnchorId.Type;
export const RequestId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusRequestId"));
export type RequestId = typeof RequestId.Type;
export const ReceiptId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusReceiptId"));
export type ReceiptId = typeof ReceiptId.Type;
export const ObservationSubscriptionId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationSubscriptionId"),
);
export type ObservationSubscriptionId = typeof ObservationSubscriptionId.Type;
export const ObservationEventId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationEventId"),
);
export type ObservationEventId = typeof ObservationEventId.Type;
export const ObservationRuleId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationRuleId"),
);
export type ObservationRuleId = typeof ObservationRuleId.Type;
export const ObservationDeliveryId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationDeliveryId"),
);
export type ObservationDeliveryId = typeof ObservationDeliveryId.Type;
export const ObservationCorrelationId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusObservationCorrelationId"),
);
export type ObservationCorrelationId = typeof ObservationCorrelationId.Type;
export const AutomationGrantId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusAutomationGrantId"),
);
export type AutomationGrantId = typeof AutomationGrantId.Type;
export const SourceDisclosureId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusSourceDisclosureId"),
);
export type SourceDisclosureId = typeof SourceDisclosureId.Type;
export const ProjectGrantRequestId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusProjectGrantRequestId"),
);
export type ProjectGrantRequestId = typeof ProjectGrantRequestId.Type;
export const AutomationReportId = TrimmedNonEmptyString.pipe(
  Schema.brand("ExodusAutomationReportId"),
);
export type AutomationReportId = typeof AutomationReportId.Type;

export const EntityVersion = PositiveInt.pipe(Schema.brand("ExodusEntityVersion"));
export type EntityVersion = typeof EntityVersion.Type;
export const Revision = PositiveInt.pipe(Schema.brand("ExodusRevision"));
export type Revision = typeof Revision.Type;
