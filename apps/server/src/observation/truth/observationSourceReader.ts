import type { SourceRef } from "@exodus/contracts/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceReadPrincipal } from "../../access/disclosure/SourceAuthorization.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";
import { openSourceReader } from "../../source/reader/SourceReader.ts";
import { observationPayloadDigest } from "./observationStore.ts";

// Body adapter for openSourceReader, which authorizes the source before and after this read.
export const readObservationEventBody = Effect.fn("ObservationSourceReader.readBody")(function* (
  source: SourceRef,
  { offset, limit }: { readonly offset: number; readonly limit: number },
) {
  const sql = yield* SqlClient.SqlClient;
  if (source.locator.kind === "environment_event") {
    const [row] = yield* sql<{ payload: string; revision: number }>`
      SELECT payload_json AS payload, source_revision AS revision FROM exodus_observation_events
      WHERE source_id = ${source.sourceId} AND subscription_id = ${source.locator.subscriptionId}
        AND event_id = ${source.locator.eventId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.tapError((cause) => Effect.logError("Observation body read failed", cause)),
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    if (row === undefined) return { kind: "not_found" } as const;
    if (row.revision !== source.revision || observationPayloadDigest(row.payload) !== source.digest) {
      return { kind: "revision_mismatch" } as const;
    }
    return {
      kind: "page",
      text: row.payload.slice(offset, offset + limit),
      hasMore: offset + limit < row.payload.length,
    } as const;
  }
  if (source.locator.kind === "automation_report") {
    if (source.publicationStatus !== "committed") return { kind: "not_found" } as const;
    const [row] = yield* sql<{ bodyMarkdown: string; revision: number }>`
      SELECT body_markdown AS bodyMarkdown, source_revision AS revision
      FROM exodus_automation_reports
      WHERE source_id = ${source.sourceId}
        AND rule_id = ${source.locator.ruleId}
        AND report_id = ${source.locator.reportId}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.tapError((cause) => Effect.logError("Automation report body read failed", cause)),
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    if (row === undefined) return { kind: "not_found" } as const;
    if (row.revision !== source.revision || mainMessageDigest(row.bodyMarkdown) !== source.digest) {
      return { kind: "revision_mismatch" } as const;
    }
    return {
      kind: "page",
      text: row.bodyMarkdown.slice(offset, offset + limit),
      hasMore: offset + limit < row.bodyMarkdown.length,
    } as const;
  }
  return { kind: "not_found" } as const;
});

export const openObservationSourceReader = Effect.fn("ObservationSourceReader.open")(function* (
  caller: SourceReadPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* openSourceReader({
    caller,
    readBodyPage: (source, range) =>
      readObservationEventBody(source, range).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
  });
});
