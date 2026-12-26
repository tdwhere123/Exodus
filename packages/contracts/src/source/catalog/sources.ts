import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId as NativeMessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import type { InternalFault } from "../../protocol/command/primitives.ts";
import {
  AutomationReportId,
  BotId,
  MessageId,
  ObservationRuleId,
  Revision,
  RoomId,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";

export const SourceOwner = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("bot_private"), botId: BotId }),
  Schema.Struct({ kind: Schema.Literal("room"), roomId: RoomId }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ kind: Schema.Literal("restricted_work"), workItemId: WorkItemId }),
  Schema.Struct({ kind: Schema.Literal("user_private") }),
]);
export type SourceOwner = typeof SourceOwner.Type;

export const SourceLocator = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("thread_message"),
    threadId: ThreadId,
    messageId: NativeMessageId,
  }),
  Schema.Struct({
    kind: Schema.Literal("room_message"),
    roomId: RoomId,
    messageId: MessageId,
    // The original upload is stable across recipients. Managed copies have their own storage id.
    attachmentId: Schema.optionalKey(
      TrimmedNonEmptyString.check(Schema.isMaxLength(128), Schema.isPattern(/^[a-z0-9_-]+$/i)),
    ),
  }),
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
  Schema.Struct({
    kind: Schema.Literal("environment_event"),
    subscriptionId: TrimmedNonEmptyString,
    eventId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("automation_report"),
    ruleId: ObservationRuleId,
    reportId: AutomationReportId,
  }),
]);
export type SourceLocator = typeof SourceLocator.Type;

export const ProjectRelativePath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(1024),
  Schema.makeFilter(
    (path) =>
      !/[:\\]/.test(path) &&
      !path.startsWith("~/") &&
      !path.includes("\0") &&
      path.split("/").every((segment) => segment !== "" && !/[. ]$/.test(segment)),
    { expected: "a project-relative path without traversal" },
  ),
);

export const SourceResourceMetadata = Schema.Struct({
  resourceKind: Schema.Literals([
    "text",
    "image",
    "audio",
    "video",
    "document",
    "table",
    "binary",
    "artifact",
    "event",
  ]),
  mimeType: TrimmedNonEmptyString.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i),
  ),
  byteSize: NonNegativeInt.check(Schema.isLessThanOrEqualTo(1_073_741_824)),
  filename: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
  sha256: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(64), Schema.isPattern(/^[a-f0-9]{64}$/)),
  ),
  parentSourceId: Schema.optionalKey(SourceId),
  width: Schema.optionalKey(
    NonNegativeInt.check(Schema.isBetween({ minimum: 1, maximum: 100_000 })),
  ),
  height: Schema.optionalKey(
    NonNegativeInt.check(Schema.isBetween({ minimum: 1, maximum: 100_000 })),
  ),
  durationMs: Schema.optionalKey(NonNegativeInt.check(Schema.isLessThanOrEqualTo(86_400_000))),
  pageCount: Schema.optionalKey(
    NonNegativeInt.check(Schema.isBetween({ minimum: 1, maximum: 100_000 })),
  ),
  location: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("managed_attachment"),
      attachmentId: TrimmedNonEmptyString.check(
        Schema.isMaxLength(256),
        Schema.isPattern(/^[a-z0-9_:-][a-z0-9_.:-]*$/i),
      ),
    }),
    Schema.Struct({
      kind: Schema.Literal("project_relative"),
      projectId: ProjectId.check(Schema.isMaxLength(256)),
      relativePath: ProjectRelativePath,
    }),
    Schema.Struct({ kind: Schema.Literal("inline_data") }),
  ]),
});
export type SourceResourceMetadata = typeof SourceResourceMetadata.Type;

export const SourceAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("bot"), botId: BotId }),
  Schema.Struct({
    kind: Schema.Literal("worker"),
    attemptId: WorkAttemptId,
    responsibleBotId: BotId,
    dispatchedByBotId: Schema.NullOr(BotId),
  }),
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
  metadata: Schema.optionalKey(SourceResourceMetadata),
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
    metadata: Schema.optionalKey(SourceResourceMetadata),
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
