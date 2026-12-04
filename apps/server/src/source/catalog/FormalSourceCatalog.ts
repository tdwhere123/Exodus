import {
  FormalSourceCatalogEntry,
  type FormalSourceCatalogPage,
  type FormalSourceCatalogPort,
  type FormalSourceCatalogScope,
} from "@exodus/contracts/source";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { sourceAuthor, sourceLocator, sourceResourceMetadata } from "../reader/SourceReader.ts";

export class FormalSourceCatalog extends Context.Service<
  FormalSourceCatalog,
  FormalSourceCatalogPort
>()("@exodus/server/source/catalog/FormalSourceCatalog") {}

function catalogOwnerId(scope: FormalSourceCatalogScope) {
  switch (scope.kind) {
    case "bot_private":
      return scope.botId;
    case "room":
      return scope.roomId;
    case "project":
      return scope.projectId;
    case "restricted_work":
      return scope.workItemId;
    case "user_private":
      return "user";
  }
}

const decodeEntry = Schema.decodeUnknownEffect(FormalSourceCatalogEntry);
const decodeMetadataJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const page = Effect.fn("FormalSourceCatalog.page")(
    function* (
      scope: FormalSourceCatalogScope,
      after: { readonly scope: FormalSourceCatalogScope; readonly afterChangeSeq: number } | null,
      limit: number,
    ) {
      const ownerId = catalogOwnerId(scope);
      const afterChangeSeq = after?.afterChangeSeq ?? 0;
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        !Number.isSafeInteger(afterChangeSeq) ||
        afterChangeSeq < 0 ||
        (after !== null &&
          (after.scope.kind !== scope.kind || catalogOwnerId(after.scope) !== ownerId))
      ) {
        return yield* Effect.fail({ _tag: "internal_fault" } as const);
      }

      const rows = yield* sql<{
        sourceId: string;
        revision: number;
        nativeKind: string;
        nativeScopeId: string;
        nativeId: string;
        authorKind: string;
        authorBotId: string | null;
        digest: string;
        publicationStatus: string;
        updatedAt: string;
        deletedAt: string | null;
        metadataJson: string | null;
        changeSeq: number;
        workerAttemptId: string | null;
        responsibleBotId: string | null;
        dispatchedByBotId: string | null;
      }>`
        SELECT s.source_id AS sourceId, s.revision, s.native_kind AS nativeKind,
               s.native_scope_id AS nativeScopeId, s.native_id AS nativeId,
               s.author_kind AS authorKind, s.author_bot_id AS authorBotId,
               s.digest, s.publication_status AS publicationStatus,
               s.updated_at AS updatedAt, s.deleted_at AS deletedAt,
               s.metadata_json AS metadataJson, s.change_seq AS changeSeq,
               (
                 SELECT attempt.attempt_id
                 FROM exodus_work_items AS work
                 JOIN exodus_work_attempts AS attempt ON attempt.work_item_id = work.work_item_id
                 WHERE s.owner_kind = 'restricted_work' AND work.work_item_id = s.owner_id
                   AND (
                     attempt.attempt_id = json_extract(s.metadata_json, '$.workerAttemptId')
                     OR (
                       s.author_kind = 'bot' AND s.native_kind = 'thread_message'
                       AND s.source_id = 'worker-result:' || s.native_id
                       AND s.native_scope_id = attempt.child_thread_id
                     )
                   )
                 LIMIT 1
               ) AS workerAttemptId,
               (
                 SELECT work.responsible_bot_id FROM exodus_work_items AS work
                 WHERE s.owner_kind = 'restricted_work' AND work.work_item_id = s.owner_id
               ) AS responsibleBotId,
               (
                 SELECT work.origin_initiator_bot_id FROM exodus_work_items AS work
                 WHERE s.owner_kind = 'restricted_work' AND work.work_item_id = s.owner_id
               ) AS dispatchedByBotId
        FROM exodus_source_refs AS s
        WHERE s.owner_kind = ${scope.kind} AND s.owner_id = ${ownerId}
          AND s.change_seq > ${afterChangeSeq}
        ORDER BY s.change_seq
        LIMIT ${limit + 1}
      `;
      const entries = yield* Effect.forEach(rows.slice(0, limit), (row) =>
        Effect.gen(function* () {
          const metadata =
            row.metadataJson === null ? undefined : yield* decodeMetadataJson(row.metadataJson);
          const resource = sourceResourceMetadata(metadata);
          const author =
            row.workerAttemptId !== null && row.responsibleBotId !== null
              ? {
                  kind: "worker" as const,
                  attemptId: row.workerAttemptId,
                  responsibleBotId: row.responsibleBotId,
                  dispatchedByBotId: row.dispatchedByBotId,
                }
              : sourceAuthor(row.authorKind, row.authorBotId);
          return yield* decodeEntry({
            sourceId: row.sourceId,
            revision: row.revision,
            nativeKind: row.nativeKind,
            ownerKind: scope.kind,
            ownerId,
            digest: row.digest,
            publicationStatus: row.publicationStatus,
            author,
            locator: sourceLocator(row.nativeKind, row.nativeScopeId, row.nativeId),
            ...(resource === undefined ? {} : { metadata: resource }),
            updatedAt: row.updatedAt,
            deletedAt: row.deletedAt,
            changeSeq: row.changeSeq,
            kind: row.deletedAt === null ? "upsert" : "tombstone",
          });
        }),
      );
      const last = entries.at(-1);
      const nextCursor = last === undefined ? after : { scope, afterChangeSeq: last.changeSeq };
      return {
        entries,
        nextCursor,
        hasMore: rows.length > limit,
      } satisfies FormalSourceCatalogPage;
    },
    Effect.catchTags({
      SqlError: () => Effect.fail({ _tag: "internal_fault" } as const),
      SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const),
    }),
  );

  return FormalSourceCatalog.of({ page });
});

export const layer = Layer.effect(FormalSourceCatalog, make);
