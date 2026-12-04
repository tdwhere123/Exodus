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

function locatorIds(locator: (typeof SourceRef.Encoded)["locator"]) {
  switch (locator.kind) {
    case "thread_message":
      return [locator.threadId, locator.messageId] as const;
    case "room_message":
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
  }),
);
const encodeTombstone = Schema.encodeEffect(
  Schema.Struct({ ...SourceRevisionRef.fields, deletedAt: SourceRef.fields.createdAt }),
);

/** Call in the same transaction as the body or resource publication. */
export const createFormalSource = Effect.fn("ExodusSourceStore.create")(function* (
  source: Omit<SourceRef, "deletedAt">,
) {
  const sql = yield* SqlClient.SqlClient;
  const row = yield* encodeSource({ ...source, deletedAt: null });
  const [scopeId, nativeId] = locatorIds(row.locator);
  // Worker Authors reference the immutable Attempt and WorkItem instead of copying Bot identity.
  const metadata = row.author.kind === "worker"
    ? { ...row.metadata, workerAttemptId: row.author.attemptId }
    : row.metadata;
  const metadataJson = metadata === undefined ? null : yield* encodeMetadataJson(metadata);
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, metadata_json
    ) VALUES (
      ${row.sourceId}, ${row.owner.kind}, ${ownerId(row.owner)}, ${row.locator.kind},
      ${scopeId}, ${nativeId}, ${row.author.kind === "worker" ? "system" : row.author.kind},
      ${row.author.kind === "bot" ? row.author.botId : null},
      ${row.revision}, ${row.digest}, ${row.publicationStatus}, ${row.createdAt},
      ${metadataJson}
    )
  `;
});

/** Replace the revision content, including metadata, only if the expected live revision still exists. */
export const reviseFormalSource = Effect.fn("ExodusSourceStore.revise")(function* (
  source: Pick<SourceRef, "sourceId" | "revision" | "digest" | "publicationStatus" | "metadata">,
) {
  const sql = yield* SqlClient.SqlClient;
  const row = yield* encodeRevision(source);
  const metadataJson = row.metadata === undefined ? null : yield* encodeMetadataJson(row.metadata);
  const [next] = yield* sql`
    UPDATE exodus_source_refs
    SET revision = revision + 1, digest = ${row.digest}, publication_status = ${row.publicationStatus},
        metadata_json = CASE WHEN json_extract(metadata_json, '$.workerAttemptId') IS NOT NULL
          THEN json_set(COALESCE(${metadataJson}, '{}'), '$.workerAttemptId',
            json_extract(metadata_json, '$.workerAttemptId'))
          ELSE ${metadataJson} END
    WHERE source_id = ${row.sourceId} AND revision = ${row.revision} AND deleted_at IS NULL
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
    UPDATE exodus_source_refs SET deleted_at = ${row.deletedAt}
    WHERE source_id = ${row.sourceId} AND revision = ${row.revision} AND deleted_at IS NULL
    RETURNING source_id
  `;
  return updated !== undefined;
});
