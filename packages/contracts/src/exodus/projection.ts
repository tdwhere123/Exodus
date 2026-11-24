import * as Schema from "effect/Schema";

import {
  EventId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../identity/baseSchemas.ts";
import {
  Bot,
  BotProjectGrant,
  Conversation,
  CurrentBindingScope,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "./domain.ts";
import { BindingId, BotId, ConversationId, RequestId } from "./ids.ts";

export const ProjectionCursor = Schema.Struct({
  // An opaque token identifying this server's replay stream.
  streamId: TrimmedNonEmptyString,
  sequence: NonNegativeInt,
}).pipe(Schema.brand("ExodusProjectionCursor"));
export type ProjectionCursor = typeof ProjectionCursor.Type;

export const DomainProjectionSnapshot = Schema.Struct({
  cursor: ProjectionCursor,
  bots: Schema.Array(Bot),
  grants: Schema.Array(BotProjectGrant),
  conversations: Schema.Array(Conversation),
  bindings: Schema.Array(ExecutionBindingProjection),
  currentBindings: Schema.Array(CurrentExecutionBinding),
});
export type DomainProjectionSnapshot = typeof DomainProjectionSnapshot.Type;

export const DomainProjectionKey = Schema.Union([
  Schema.Struct({ entity: Schema.Literal("bot"), botId: BotId }),
  Schema.Struct({ entity: Schema.Literal("grant"), botId: BotId, projectId: ProjectId }),
  Schema.Struct({ entity: Schema.Literal("conversation"), conversationId: ConversationId }),
  Schema.Struct({ entity: Schema.Literal("binding"), bindingId: BindingId }),
  Schema.Struct({ entity: Schema.Literal("current_binding"), scope: CurrentBindingScope }),
]);
export type DomainProjectionKey = typeof DomainProjectionKey.Type;

const DomainProjectionUpsert = Schema.Union([
  Schema.Struct({ entity: Schema.Literal("bot"), value: Bot }),
  Schema.Struct({ entity: Schema.Literal("grant"), value: BotProjectGrant }),
  Schema.Struct({ entity: Schema.Literal("conversation"), value: Conversation }),
  Schema.Struct({ entity: Schema.Literal("binding"), value: ExecutionBindingProjection }),
  Schema.Struct({ entity: Schema.Literal("current_binding"), value: CurrentExecutionBinding }),
]);

export const DomainProjectionChange = Schema.Union([
  // Upserts carry the entity's version (revision for a grant). A removal carries its tombstone version.
  Schema.Struct({ kind: Schema.Literal("upsert"), entity: DomainProjectionUpsert }),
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
  Schema.Struct({ kind: Schema.Literal("synchronized"), cursor: ProjectionCursor }),
  Schema.Struct({
    kind: Schema.Literal("snapshot_required"),
    reason: Schema.Literals(["cursor_expired", "stream_changed", "gap"]),
  }),
]);
export type DomainProjectionStreamItem = typeof DomainProjectionStreamItem.Type;

export type { PersonaBotDocuments as PersonaDocumentsProjection } from "./persona.ts";
export type { PersonaDocumentView as PersonaDocumentProjection } from "./persona.ts";
export type { PersonaHistoryEntry as PersonaHistoryProjection } from "./persona.ts";
