import {
  FormalSourceCatalogCursor,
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

export class FormalSourceCatalog extends Context.Service<
  FormalSourceCatalog,
  FormalSourceCatalogPort
>()("@exodus/server/exodus/experience/FormalSourceCatalog") {}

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
const encodeCapture = Schema.encodeEffect(
  Schema.fromJsonString(FormalSourceCatalogCursor.fields.captured),
);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const page = Effect.fn("FormalSourceCatalog.page")(
    function* (
      scope: FormalSourceCatalogScope,
      after: FormalSourceCatalogCursor | null,
      limit: number,
    ) {
      const ownerId = catalogOwnerId(scope);
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        (after !== null &&
          (after.scope.kind !== scope.kind || catalogOwnerId(after.scope) !== ownerId))
      ) {
        return yield* Effect.fail({ _tag: "internal_fault" } as const);
      }

      // The table retains one mutable row per source, with no revision timestamp or change log.
      // Compare each source with its own checkpoint so even earlier-sorted sources can advance.
      const captured = yield* encodeCapture(after?.captured ?? {});
      const rows = yield* sql<{
        sourceId: string;
        revision: number;
        nativeKind: string;
        updatedAt: string | null;
        deletedAt: string | null;
      }>`
      WITH captured AS MATERIALIZED (
        SELECT key AS source_id, value ->> '$.revision' AS revision,
               value ->> '$.tombstoned' AS tombstoned
        FROM json_each(${captured})
      )
      SELECT s.source_id AS sourceId, s.revision, s.native_kind AS nativeKind,
             COALESCE(s.deleted_at, CASE WHEN s.revision = 1 THEN s.created_at END) AS updatedAt,
             s.deleted_at AS deletedAt
      FROM exodus_source_refs AS s
      LEFT JOIN captured AS c ON c.source_id = s.source_id
      WHERE s.owner_kind = ${scope.kind} AND s.owner_id = ${ownerId}
        AND (c.source_id IS NULL OR s.revision > c.revision
          OR (s.deleted_at IS NOT NULL AND c.tombstoned = 0))
      ORDER BY s.source_id
      LIMIT ${limit + 1}
    `;
      const entries = yield* Effect.forEach(rows.slice(0, limit), (row) =>
        decodeEntry({
          ...row,
          ownerKind: scope.kind,
          ownerId,
          kind: row.deletedAt === null ? "upsert" : "tombstone",
          entryCursor: { revision: row.revision, tombstoned: row.deletedAt !== null },
        }),
      );
      const nextCursor =
        entries.length === 0
          ? after
          : {
              scope,
              captured: {
                ...after?.captured,
                ...Object.fromEntries(entries.map((entry) => [entry.sourceId, entry.entryCursor])),
              },
            };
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
