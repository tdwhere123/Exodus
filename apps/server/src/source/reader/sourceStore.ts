import { Revision, SourceId } from "@exodus/contracts/protocol/identity";
import { SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

function ownerId(owner: (typeof SourceRef.Encoded)["owner"]) {
  switch (owner.kind) {
    case "bot_private":
      return owner.botId;
    case "room":
      return owner.roomId;
    case "project":
      return owner.projectId;
    case "restricted_work":
      return owner.workItemId;
    case "user_private":
      return "user";
  }
}

export const roomAttachmentKey = (messageId: string, attachmentId: string) =>
  `room-attachment:${attachmentId}:${messageId}`;

function locatorIds(locator: (typeof SourceRef.Encoded)["locator"]) {
  switch (locator.kind) {
    case "thread_message":
      return [locator.threadId, locator.messageId] as const;
    case "room_message":
      if (locator.attachmentId !== undefined) {
        return [
          locator.roomId,
          roomAttachmentKey(locator.messageId, locator.attachmentId),
        ] as const;
      }
      return [locator.roomId, locator.messageId] as const;
    case "project_file":
      return [locator.projectId, locator.path] as const;
    case "work_artifact":
      return [locator.workItemId, locator.artifactId] as const;
    case "environment_event":
      return [locator.subscriptionId, locator.eventId] as const;
    case "automation_report":
      return [locator.ruleId, locator.reportId] as const;
  }
}

const encodeSource = Schema.encodeEffect(SourceRef);
const encodeMetadataJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeRevision = Schema.encodeEffect(
  Schema.Struct({
    ...SourceRevisionRef.fields,
    digest: SourceRef.fields.digest,
    publicationStatus: SourceRef.fields.publicationStatus,
    metadata: SourceRef.fields.metadata,
    updatedAt: Schema.optional(SourceRef.fields.createdAt),
  }),
);
const encodeTombstone = Schema.encodeEffect(
  Schema.Struct({ ...SourceRevisionRef.fields, deletedAt: SourceRef.fields.createdAt }),
);

/** Call in the same transaction as the body or resource publication. Verified, explicitly
 * delivered Work artifact text can be committed in this same source row; other sources remain references. */
export const createFormalSource = Effect.fn("ExodusSourceStore.create")(function* (
  source: Omit<SourceRef, "deletedAt">,
  retainedText?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const row = yield* encodeSource({ ...source, deletedAt: null });
  const [scopeId, nativeId] = locatorIds(row.locator);
  // Worker Authors reference the immutable Attempt and WorkItem instead of copying Bot identity.
  const metadata =
    row.author.kind === "worker"
      ? { ...row.metadata, workerAttemptId: row.author.attemptId }
      : row.metadata;
  const metadataJson = metadata === undefined ? null : yield* encodeMetadataJson(metadata);
  // Ordinary references also exist in historical migrations before retained text.
  // Omit that optional column for references; actual retained delivery stays atomic.
  yield* sql`INSERT INTO exodus_source_refs ${sql.insert({
    source_id: row.sourceId,
    owner_kind: row.owner.kind,
    owner_id: ownerId(row.owner),
    native_kind: row.locator.kind,
    native_scope_id: scopeId,
    native_id: nativeId,
    author_kind: row.author.kind === "worker" ? "system" : row.author.kind,
    author_bot_id: row.author.kind === "bot" ? row.author.botId : null,
    revision: row.revision,
    digest: row.digest,
    publication_status: row.publicationStatus,
    created_at: row.createdAt,
    metadata_json: metadataJson,
    ...(retainedText === undefined ? {} : { retained_text: retainedText }),
  })}`;
});

/** Replace mutable sources only if the expected live revision exists. Retained deliveries are immutable. */
export const reviseFormalSource = Effect.fn("ExodusSourceStore.revise")(function* (
  source: Pick<SourceRef, "sourceId" | "revision" | "digest" | "publicationStatus" | "metadata"> & {
    readonly updatedAt?: string;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const row = yield* encodeRevision(source);
  const metadataJson = row.metadata === undefined ? null : yield* encodeMetadataJson(row.metadata);
  const [next] = yield* sql`
    UPDATE exodus_source_refs
    SET revision = revision + 1, digest = ${row.digest}, publication_status = ${row.publicationStatus},
        updated_at = COALESCE(${row.updatedAt ?? null}, updated_at),
        metadata_json = CASE WHEN json_extract(metadata_json, '$.workerAttemptId') IS NOT NULL
          THEN json_set(COALESCE(${metadataJson}, '{}'), '$.workerAttemptId',
            json_extract(metadata_json, '$.workerAttemptId'))
          ELSE ${metadataJson} END
    WHERE source_id = ${row.sourceId} AND revision = ${row.revision} AND deleted_at IS NULL
      AND retained_text IS NULL
    RETURNING revision
  `;
  return next !== undefined;
});

export const tombstoneFormalSource = Effect.fn("ExodusSourceStore.tombstone")(function* (
  source: SourceRevisionRef & { readonly deletedAt: string },
) {
  const sql = yield* SqlClient.SqlClient;
  const row = yield* encodeTombstone(source);
  const [updated] = yield* sql`
    UPDATE exodus_source_refs
    SET deleted_at = ${row.deletedAt}, updated_at = ${row.deletedAt}, retained_text = NULL
    WHERE source_id = ${row.sourceId} AND revision = ${row.revision} AND deleted_at IS NULL
    RETURNING source_id
  `;
  return updated !== undefined;
});

export interface FormalSourceTombstoneScope {
  readonly deletedAt: string;
  readonly ownerKind?: string;
  readonly ownerId?: string;
  readonly nativeKind?: string;
  readonly nativeScopeId?: string;
  readonly attachmentId?: string;
}

/** Tombstone every live row in one owner, locator, or attachment scope. */
export const tombstoneLiveFormalSources = Effect.fn("ExodusSourceStore.tombstoneMatching")(
  function* (scope: FormalSourceTombstoneScope) {
    if (
      scope.ownerKind === undefined &&
      scope.nativeKind === undefined &&
      scope.attachmentId === undefined
    ) {
      return yield* Effect.die("A source tombstone needs an owner, locator, or attachment scope");
    }
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly sourceId: string; readonly revision: number }>`
      SELECT source_id AS sourceId, revision
      FROM exodus_source_refs
      WHERE deleted_at IS NULL
        AND (${scope.ownerKind === undefined ? 1 : 0} = 1 OR (
          owner_kind = ${scope.ownerKind ?? ""}
          AND (${scope.ownerId === undefined ? 1 : 0} = 1 OR owner_id = ${scope.ownerId ?? ""})
        ))
        AND (${scope.nativeKind === undefined ? 1 : 0} = 1 OR (
          native_kind = ${scope.nativeKind ?? ""}
          AND (${scope.nativeScopeId === undefined ? 1 : 0} = 1 OR native_scope_id = ${scope.nativeScopeId ?? ""})
        ))
        AND (${scope.attachmentId === undefined ? 1 : 0} = 1
          OR json_extract(metadata_json, '$.location.attachmentId') = ${scope.attachmentId ?? ""})
    `;
    let tombstoned = 0;
    for (const row of rows) {
      const deleted = yield* tombstoneFormalSource({
        sourceId: SourceId.make(row.sourceId),
        revision: Revision.make(row.revision),
        deletedAt: scope.deletedAt,
      });
      if (deleted) tombstoned += 1;
    }
    return tombstoned;
  },
);
