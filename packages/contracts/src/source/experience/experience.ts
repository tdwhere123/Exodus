import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import type { InternalFault } from "../../protocol/command/command.ts";
import { BotId, ConversationId, RoomId } from "../../protocol/identity/ids.ts";
import {
  FormalSourceStatus,
  SourceAuthor,
  SourceLocator,
  SourceOwner,
  SourceResourceMetadata,
  SourceRevisionRef,
} from "../catalog/sources.ts";

export const ExperienceQuery = Schema.Struct({
  botId: BotId,
  conversationId: ConversationId,
  kind: Schema.Literals(["main", "room", "fork"]),
  roomId: Schema.optionalKey(RoomId),
  projectId: Schema.optionalKey(ProjectId),
  query: Schema.String,
  maxFragments: PositiveInt,
  maxChars: NonNegativeInt,
  triggerSourceRefs: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  // Hint for a future recall engine. Context assembly still reauthorizes every returned fragment.
  allowedOwners: Schema.optionalKey(Schema.Array(SourceOwner).check(Schema.isMaxLength(8))),
});
export type ExperienceQuery = typeof ExperienceQuery.Type;

export const ExperienceFragment = Schema.Struct({ source: SourceRevisionRef, text: Schema.String });
export type ExperienceFragment = typeof ExperienceFragment.Type;

export const ExperienceResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("disabled") }),
  Schema.Struct({
    kind: Schema.Literal("retrieved"),
    fragments: Schema.Array(ExperienceFragment),
  }),
]);
export type ExperienceResult = typeof ExperienceResult.Type;

/** Context assembly opens this port with a trusted scope and revalidates the returned sources. */
export interface ExperiencePort {
  readonly retrieve: (query: ExperienceQuery) => Effect.Effect<ExperienceResult, InternalFault>;
}

export const FormalSourceCatalogScope = SourceOwner;
export type FormalSourceCatalogScope = typeof FormalSourceCatalogScope.Type;

/** Owner-scoped checkpoint. The next page is every change after this sequence. */
export const FormalSourceCatalogCursor = Schema.Struct({
  scope: FormalSourceCatalogScope,
  afterChangeSeq: NonNegativeInt,
});
export type FormalSourceCatalogCursor = typeof FormalSourceCatalogCursor.Type;

const catalogEntryFields = {
  ...SourceRevisionRef.fields,
  nativeKind: Schema.Literals([
    "thread_message",
    "room_message",
    "project_file",
    "work_artifact",
    "environment_event",
    "automation_report",
  ]),
  ownerKind: Schema.Literals(["bot_private", "room", "project", "restricted_work", "user_private"]),
  ownerId: TrimmedNonEmptyString,
  digest: TrimmedNonEmptyString,
  publicationStatus: FormalSourceStatus,
  author: SourceAuthor,
  locator: SourceLocator,
  metadata: Schema.optionalKey(SourceResourceMetadata),
  updatedAt: IsoDateTime,
  changeSeq: PositiveInt,
};

export const FormalSourceCatalogEntry = Schema.Union([
  Schema.Struct({ ...catalogEntryFields, kind: Schema.Literal("upsert"), deletedAt: Schema.Null }),
  Schema.Struct({
    ...catalogEntryFields,
    kind: Schema.Literal("tombstone"),
    deletedAt: IsoDateTime,
  }),
]);
export type FormalSourceCatalogEntry = typeof FormalSourceCatalogEntry.Type;

export const FormalSourceCatalogPage = Schema.Struct({
  entries: Schema.Array(FormalSourceCatalogEntry),
  nextCursor: Schema.NullOr(FormalSourceCatalogCursor),
  hasMore: Schema.Boolean,
});
export type FormalSourceCatalogPage = typeof FormalSourceCatalogPage.Type;

/** Current source versions and retained tombstones for a trusted host capture scope. */
export interface FormalSourceCatalogPort {
  readonly page: (
    scope: FormalSourceCatalogScope,
    after: FormalSourceCatalogCursor | null,
    limit: number,
  ) => Effect.Effect<FormalSourceCatalogPage, InternalFault>;
}
