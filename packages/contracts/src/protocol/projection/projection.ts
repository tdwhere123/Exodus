import * as Schema from "effect/Schema";
import { ExecutionRunJson } from "../../execution/events/domainEvents.ts";

import {
  EventId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  TrimmedNonEmptyString,
} from "../identity/baseSchemas.ts";
import { BotModelReadiness, BotSkillConfig, ManagedSkillPackage } from "../../bot/identity/bots.ts";
import {
  Bot,
  BotProjectGrant,
  Conversation,
  CurrentBindingScope,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "../identity/domain.ts";
import { SkillId } from "../../execution/binding/execution.ts";
import { ForkProjection } from "../../conversation/fork/fork.ts";
import { ProjectGrantRequest } from "../../access/project-grants/projectGrantRequest.ts";
import { AutomationReportProjection } from "../../automation/delivery/reports.ts";
import {
  AnchorId,
  AutomationReportId,
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  MessageId,
  ProjectGrantRequestId,
  RequestId,
  RoomId,
  WorkAttemptId,
  WorkItemId,
} from "../identity/ids.ts";
import { RecipientDelivery, Room, RoomMember, RoomMessage } from "../../conversation/room/room.ts";
import { ConversationReadState } from "../../conversation/read-cursor/readCursor.ts";
import { ChapterAnchorProjection } from "../../conversation/timeline/timeline.ts";
import {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "../../work/item/work.ts";

export const ProjectionCursor = Schema.Struct({
  // An opaque token identifying this server's replay stream.
  streamId: TrimmedNonEmptyString,
  sequence: NonNegativeInt,
}).pipe(Schema.brand("ExodusProjectionCursor"));
export type ProjectionCursor = typeof ProjectionCursor.Type;

export const ExecutionRunProjection = Schema.Struct({
  run: ExecutionRunJson.mapFields((fields) => ({
    id: fields.id,
    threadId: fields.threadId,
    ordinal: fields.ordinal,
    providerThreadId: fields.providerThreadId,
    userMessageId: fields.userMessageId,
    activeAttemptId: fields.activeAttemptId,
    status: fields.status,
    queueRevision: fields.queueRevision,
    queueHeld: fields.queueHeld,
    requestedAt: fields.requestedAt,
    startedAt: fields.startedAt,
    freshContext: fields.freshContext,
    // Queue controls need presence, never the user-supplied result schema.
    outputSchema: Schema.optional(Schema.Literal(true)),
  })),
  version: PositiveInt,
});
export type ExecutionRunProjection = typeof ExecutionRunProjection.Type;
export const MAIN_QUEUE_DELTA_MAX_RUNS = 128;
export function isActiveExecutionQueueStatus(status: ExecutionRunProjection["run"]["status"]) {
  return (
    status === "queued" ||
    status === "preparing" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

export const DomainProjectionSnapshot = Schema.Struct({
  cursor: ProjectionCursor,
  bots: Schema.Array(Bot),
  grants: Schema.Array(BotProjectGrant),
  conversations: Schema.Array(Conversation),
  bindings: Schema.Array(ExecutionBindingProjection),
  currentBindings: Schema.Array(CurrentExecutionBinding),
  skillConfigs: Schema.optionalKey(Schema.Array(BotSkillConfig)),
  managedSkills: Schema.optionalKey(Schema.Array(ManagedSkillPackage)),
  botReadiness: Schema.optionalKey(Schema.Array(BotModelReadiness)),
  rooms: Schema.optionalKey(Schema.Array(Room)),
  roomMembers: Schema.optionalKey(Schema.Array(RoomMember)),
  roomMessages: Schema.optionalKey(Schema.Array(RoomMessage)),
  recipientDeliveries: Schema.optionalKey(Schema.Array(RecipientDelivery)),
  workItems: Schema.optionalKey(Schema.Array(WorkItemProjection)),
  workAttempts: Schema.optionalKey(Schema.Array(WorkAttemptProjection)),
  workDeliveries: Schema.optionalKey(Schema.Array(WorkDeliveryProjection)),
  chapterAnchors: Schema.optionalKey(Schema.Array(ChapterAnchorProjection)),
  forks: Schema.optionalKey(Schema.Array(ForkProjection)),
  conversationReadStates: Schema.optionalKey(Schema.Array(ConversationReadState)),
  projectGrantRequests: Schema.optionalKey(Schema.Array(ProjectGrantRequest)),
  automationReports: Schema.optionalKey(Schema.Array(AutomationReportProjection)),
  executionRuns: Schema.optionalKey(Schema.Array(ExecutionRunProjection)),
});
export type DomainProjectionSnapshot = typeof DomainProjectionSnapshot.Type;

export const DomainProjectionKey = Schema.Union([
  Schema.Struct({ entity: Schema.Literal("execution_run"), runId: RunId }),
  Schema.Struct({ entity: Schema.Literal("bot"), botId: BotId }),
  Schema.Struct({ entity: Schema.Literal("bot_readiness"), botId: BotId }),
  Schema.Struct({ entity: Schema.Literal("grant"), botId: BotId, projectId: ProjectId }),
  Schema.Struct({ entity: Schema.Literal("conversation"), conversationId: ConversationId }),
  Schema.Struct({ entity: Schema.Literal("binding"), bindingId: BindingId }),
  Schema.Struct({ entity: Schema.Literal("current_binding"), scope: CurrentBindingScope }),
  Schema.Struct({ entity: Schema.Literal("managed_skill"), skillId: SkillId }),
  Schema.Struct({ entity: Schema.Literal("skill_config"), botId: BotId, skillId: SkillId }),
  Schema.Struct({ entity: Schema.Literal("room"), roomId: RoomId }),
  Schema.Struct({ entity: Schema.Literal("room_member"), roomId: RoomId, botId: BotId }),
  Schema.Struct({ entity: Schema.Literal("room_message"), messageId: MessageId }),
  Schema.Struct({ entity: Schema.Literal("recipient_delivery"), deliveryId: DeliveryId }),
  Schema.Struct({ entity: Schema.Literal("work_item"), workItemId: WorkItemId }),
  Schema.Struct({ entity: Schema.Literal("work_attempt"), attemptId: WorkAttemptId }),
  Schema.Struct({ entity: Schema.Literal("work_delivery"), deliveryId: DeliveryId }),
  Schema.Struct({ entity: Schema.Literal("chapter_anchor"), anchorId: AnchorId }),
  Schema.Struct({ entity: Schema.Literal("fork"), forkConversationId: ConversationId }),
  Schema.Struct({
    entity: Schema.Literal("conversation_read_state"),
    conversationId: ConversationId,
  }),
  Schema.Struct({
    entity: Schema.Literal("project_grant_request"),
    requestId: ProjectGrantRequestId,
  }),
  Schema.Struct({
    entity: Schema.Literal("automation_report"),
    reportId: AutomationReportId,
  }),
]);
export type DomainProjectionKey = typeof DomainProjectionKey.Type;

export const DomainProjectionEntity = Schema.Union([
  Schema.Struct({ entity: Schema.Literal("execution_run"), value: ExecutionRunProjection }),
  Schema.Struct({ entity: Schema.Literal("bot"), value: Bot }),
  Schema.Struct({
    entity: Schema.Literal("bot_readiness"),
    value: BotModelReadiness,
    version: PositiveInt,
  }),
  Schema.Struct({ entity: Schema.Literal("grant"), value: BotProjectGrant }),
  Schema.Struct({ entity: Schema.Literal("conversation"), value: Conversation }),
  Schema.Struct({ entity: Schema.Literal("binding"), value: ExecutionBindingProjection }),
  Schema.Struct({ entity: Schema.Literal("current_binding"), value: CurrentExecutionBinding }),
  Schema.Struct({ entity: Schema.Literal("managed_skill"), value: ManagedSkillPackage }),
  Schema.Struct({ entity: Schema.Literal("skill_config"), value: BotSkillConfig }),
  Schema.Struct({ entity: Schema.Literal("room"), value: Room }),
  Schema.Struct({ entity: Schema.Literal("room_member"), value: RoomMember }),
  Schema.Struct({ entity: Schema.Literal("room_message"), value: RoomMessage }),
  Schema.Struct({ entity: Schema.Literal("recipient_delivery"), value: RecipientDelivery }),
  Schema.Struct({ entity: Schema.Literal("work_item"), value: WorkItemProjection }),
  Schema.Struct({ entity: Schema.Literal("work_attempt"), value: WorkAttemptProjection }),
  Schema.Struct({ entity: Schema.Literal("work_delivery"), value: WorkDeliveryProjection }),
  Schema.Struct({ entity: Schema.Literal("chapter_anchor"), value: ChapterAnchorProjection }),
  Schema.Struct({ entity: Schema.Literal("fork"), value: ForkProjection }),
  Schema.Struct({
    entity: Schema.Literal("conversation_read_state"),
    value: ConversationReadState,
  }),
  Schema.Struct({
    entity: Schema.Literal("project_grant_request"),
    value: ProjectGrantRequest,
  }),
  Schema.Struct({
    entity: Schema.Literal("automation_report"),
    value: AutomationReportProjection,
  }),
]);
export type DomainProjectionEntity = typeof DomainProjectionEntity.Type;

export const DomainProjectionChange = Schema.Union([
  // Invalidations never disclose the underlying records. Cold Work readers
  // and Matter readers use the same durable projection cursor.
  Schema.Struct({
    kind: Schema.Literal("invalidate"),
    scope: Schema.Literals(["matters", "work"]),
  }),
  // Upserts carry the entity's version (revision for a grant). A removal carries its tombstone version.
  Schema.Struct({ kind: Schema.Literal("upsert"), entity: DomainProjectionEntity }),
  Schema.Struct({
    kind: Schema.Literal("remove"),
    key: DomainProjectionKey,
    version: PositiveInt,
  }),
]);
export type DomainProjectionChange = typeof DomainProjectionChange.Type;

export const DomainEvent = Schema.Struct({
  eventId: EventId,
  requestId: Schema.NullOr(RequestId),
  occurredAt: IsoDateTime,
  change: DomainProjectionChange,
});
export type DomainEvent = typeof DomainEvent.Type;

export const DomainProjectionDelta = Schema.Struct({
  cursor: ProjectionCursor,
  event: DomainEvent,
});
export type DomainProjectionDelta = typeof DomainProjectionDelta.Type;

export const DomainProjectionSubscribeRequest = Schema.Struct({
  // Null requests a fresh snapshot. Shared log sequence numbers may skip unrelated events.
  after: Schema.NullOr(ProjectionCursor),
});
export type DomainProjectionSubscribeRequest = typeof DomainProjectionSubscribeRequest.Type;

export const DomainProjectionStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    page: NonNegativeInt,
    last: Schema.Boolean,
    snapshot: DomainProjectionSnapshot,
  }),
  Schema.Struct({ kind: Schema.Literal("delta"), delta: DomainProjectionDelta }),
  // Distinct wire shape: a pointer update is only safe with its authoritative queue.
  // An older decoder must not silently discard the additional facts.
  Schema.Struct({
    kind: Schema.Literal("main_queue_delta"),
    delta: DomainProjectionDelta,
    binding: ExecutionBindingProjection,
    executionRuns: Schema.Array(ExecutionRunProjection).check(
      Schema.isMaxLength(MAIN_QUEUE_DELTA_MAX_RUNS),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("synchronized"), cursor: ProjectionCursor }),
  Schema.Struct({
    kind: Schema.Literal("snapshot_required"),
    reason: Schema.Literals(["cursor_expired", "stream_changed", "gap"]),
  }),
]);
export type DomainProjectionStreamItem = typeof DomainProjectionStreamItem.Type;
