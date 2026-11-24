import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId as NativeMessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../identity/baseSchemas.ts";
import type { InternalFault } from "./command.ts";
import { BotId, MessageId, Revision, RoomId, SourceId, WorkItemId } from "./ids.ts";

export const SourceOwner = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("bot_private"), botId: BotId }),
  Schema.Struct({ kind: Schema.Literal("room"), roomId: RoomId }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ kind: Schema.Literal("restricted_work"), workItemId: WorkItemId }),
]);
export type SourceOwner = typeof SourceOwner.Type;

export const SourceLocator = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("thread_message"),
    threadId: ThreadId,
    messageId: NativeMessageId,
  }),
  Schema.Struct({ kind: Schema.Literal("room_message"), roomId: RoomId, messageId: MessageId }),
  Schema.Struct({
    kind: Schema.Literal("project_file"),
    projectId: ProjectId,
    path: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("work_artifact"),
    workItemId: WorkItemId,
    artifactId: TrimmedNonEmptyString,
  }),
]);
export type SourceLocator = typeof SourceLocator.Type;

export const SourceAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("bot"), botId: BotId }),
  Schema.Struct({ kind: Schema.Literals(["user", "system"]) }),
]);
export type SourceAuthor = typeof SourceAuthor.Type;

export const SourceRevisionRef = Schema.Struct({
  sourceId: SourceId,
  revision: Revision,
});
export type SourceRevisionRef = typeof SourceRevisionRef.Type;

export const FormalSourceStatus = Schema.Literals(["committed", "interrupted"]);
export type FormalSourceStatus = typeof FormalSourceStatus.Type;

export const SourceRef = Schema.Struct({
  ...SourceRevisionRef.fields,
  owner: SourceOwner,
  locator: SourceLocator,
  digest: TrimmedNonEmptyString,
  author: SourceAuthor,
  publicationStatus: FormalSourceStatus,
  createdAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
}).check(
  Schema.makeFilter(
    ({ owner, locator }) =>
      locator.kind !== "room_message" || (owner.kind === "room" && owner.roomId === locator.roomId),
    { expected: "a Room message owned by its Room" },
  ),
);
export type SourceRef = typeof SourceRef.Type;

export const SourcePageCursor = TrimmedNonEmptyString.pipe(Schema.brand("ExodusSourcePageCursor"));
export type SourcePageCursor = typeof SourcePageCursor.Type;

export const SourceReadRequest = Schema.Struct({
  sourceRef: SourceId,
  revision: Revision,
  // Null starts at the first page. A returned cursor is opaque and bound to this source revision.
  cursor: Schema.NullOr(SourcePageCursor),
  // Maximum number of UTF-16 code units returned in text.
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_536 })),
});
export type SourceReadRequest = typeof SourceReadRequest.Type;

export const SourceReadResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("page"),
    source: SourceRevisionRef,
    text: Schema.String,
    nextCursor: Schema.NullOr(SourcePageCursor),
  }),
  Schema.Struct({
    kind: Schema.Literals(["not_found", "revision_mismatch", "deleted", "unauthorized"]),
  }),
]);
export type SourceReadResult = typeof SourceReadResult.Type;

/** The host supplies the trusted reader scope and rechecks authorization for each page. */
export interface SourceReader {
  readonly read: (request: SourceReadRequest) => Effect.Effect<SourceReadResult, InternalFault>;
}
