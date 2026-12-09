import {
  SourceId,
  type MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
  type BindingId,
  type ConversationId,
} from "@exodus/contracts/protocol/identity";
import type { CompactionRecord } from "@exodus/contracts/conversation";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { readCompactionRecordsByBinding } from "../chapter/chapterStore.ts";
import {
  authorizePinnedSource,
  authorizeSummaryOriginBinding,
} from "../../execution/context/dynamicContext.ts";
import {
  MAX_HANDOFF_EXCHANGES,
  pinSource,
  selectHandoffExchanges,
  type HandoffReference,
  type HandoffSelection,
} from "../handoff/handoffSelection.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { mainMessageDigest, mainMessageSourceId } from "../../source/reader/mainMessageSources.ts";
import type { ForkBindingRow } from "./forkStore.ts";

interface ExchangeRow {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly completedAt: string;
}

const previewPinnedSource = Effect.fn("ExodusForkHandoff.previewPinnedSource")(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
  authorization: SourceAuthorization["Service"],
  source: SourceRevisionRef,
) {
  return yield* sql
    .withTransaction(
      authorizePinnedSource(caller, authorization, source, true).pipe(
        Effect.flatMap((preview) => Effect.fail({ _tag: "preview_rollback", preview } as const)),
      ),
    )
    .pipe(Effect.catchTags({ preview_rollback: ({ preview }) => Effect.succeed(preview) }));
});

const readVerifiedMessageBody = Effect.fn("ExodusForkHandoff.readVerifiedMessageBody")(function* (
  sql: SqlClient.SqlClient,
  source: SourceRef,
) {
  if (source.locator.kind !== "thread_message" || source.publicationStatus !== "committed") {
    return undefined;
  }
  const [row] = yield* sql<{
    readonly text: string;
  }>`
    SELECT json_extract(m.payload_json, '$.text') AS text
    FROM orchestration_v2_projection_messages AS m
    JOIN exodus_execution_bindings AS b ON b.thread_id = m.thread_id AND b.status = 'valid'
    WHERE m.thread_id = ${source.locator.threadId} AND m.message_id = ${source.locator.messageId}
      AND m.streaming = 0 AND json_type(m.payload_json, '$.text') = 'text'
      AND length(json_extract(m.payload_json, '$.text')) BETWEEN 1 AND 12000
  `;
  if (row === undefined) return undefined;
  return source.digest === mainMessageDigest(row.text) ? row.text : undefined;
});

const previewOriginBinding = Effect.fn("ExodusForkHandoff.previewOriginBinding")(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
  authorization: SourceAuthorization["Service"],
  bindingId: BindingId,
) {
  return yield* sql
    .withTransaction(
      authorizeSummaryOriginBinding(caller, authorization, bindingId).pipe(
        Effect.flatMap((preview) => Effect.fail({ _tag: "preview_rollback", preview } as const)),
      ),
    )
    .pipe(Effect.catchTags({ preview_rollback: ({ preview }) => Effect.succeed(preview) }));
});

const evaluateOriginCompactions = Effect.fn("ExodusForkHandoff.evaluateCompactions")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly originConversationId: ConversationId;
    readonly originBindingId: BindingId;
    readonly targetCaller: ExecutionCallerContext;
    readonly authorization: SourceAuthorization["Service"];
    readonly confirmedCompactionId?: string | null | undefined;
  },
) {
  const excluded: Array<HandoffSelection["excluded"][number]> = [];
  if (input.confirmedCompactionId === null) {
    return {
      compaction: null as CompactionRecord | null,
      constituentSources: [],
      excluded,
      summaryDroppedReason: null as string | null,
    };
  }
  const records = yield* readCompactionRecordsByBinding(
    sql,
    input.originConversationId,
    input.originBindingId,
  );
  let summaryDroppedReason: string | null = null;
  for (const record of records) {
    if (
      input.confirmedCompactionId !== undefined &&
      record.compactionId !== input.confirmedCompactionId
    ) {
      continue;
    }
    if (record.constituentSources.length === 0 || record.summaryText.trim() === "") {
      summaryDroppedReason ??= "unverified_handoff_source";
      continue;
    }
    let blocked = false;
    const originStatus = yield* previewOriginBinding(
      sql,
      input.targetCaller,
      input.authorization,
      record.bindingId,
    );
    if (originStatus !== "ok") {
      summaryDroppedReason ??= originStatus;
      blocked = true;
    }
    const pinned = [];
    for (const source of record.constituentSources) {
      const live = yield* previewPinnedSource(sql, input.targetCaller, input.authorization, source);
      if (typeof live === "string") {
        excluded.push({ source, reason: live });
        summaryDroppedReason ??= live;
        blocked = true;
      } else {
        pinned.push(pinSource(live));
      }
    }
    if (!blocked) {
      return {
        compaction: record,
        constituentSources: pinned,
        excluded,
        summaryDroppedReason: null,
      };
    }
  }
  return { compaction: null, constituentSources: [], excluded, summaryDroppedReason };
});

const selectContinuationExchanges = Effect.fn("ExodusForkHandoff.selectExchanges")(function* (
  sql: SqlClient.SqlClient,
  targetCaller: ExecutionCallerContext,
  origin: ForkBindingRow,
  authorization: SourceAuthorization["Service"],
  coveredThrough: number | undefined,
  excluded: Array<HandoffSelection["excluded"][number]>,
) {
  const exchanges = yield* sql<ExchangeRow>`
    SELECT r.run_id AS runId, m.message_id AS messageId, b.thread_id AS threadId,
           b.project_id AS projectId, m.role, json_extract(m.payload_json, '$.text') AS text,
           m.updated_at AS completedAt
    FROM orchestration_v2_projection_messages AS m
    JOIN exodus_execution_bindings AS b ON b.thread_id = m.thread_id
    JOIN orchestration_v2_projection_runs AS r ON r.run_id = m.run_id AND r.thread_id = m.thread_id
    WHERE b.conversation_id = ${origin.conversationId} AND b.binding_id = ${origin.bindingId}
      AND b.kind IN ('bot_main', 'bot_fork') AND b.status = 'valid'
      AND ${coveredThrough === undefined ? sql`1 = 1` : sql`r.ordinal > ${coveredThrough}`}
      AND r.status = 'completed' AND m.streaming = 0 AND m.role IN ('user', 'assistant')
      AND json_type(m.payload_json, '$.text') = 'text'
      AND length(json_extract(m.payload_json, '$.text')) BETWEEN 1 AND 12000
    ORDER BY m.updated_at DESC, m.message_id DESC
    LIMIT ${MAX_HANDOFF_EXCHANGES * 4}
  `;
  const authorized = [];
  for (const exchange of exchanges) {
    const sourceId =
      exchange.role === "user"
        ? mainMessageSourceId(exchange.messageId)
        : SourceId.make(`main-reply:${exchange.messageId}`);
    if (exchange.role === "assistant") {
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
          author_bot_id, revision, digest, publication_status, created_at
        ) SELECT
          ${sourceId}, ${exchange.projectId === null ? "bot_private" : "project"},
          ${exchange.projectId ?? targetCaller.botId}, 'thread_message', ${exchange.threadId}, ${exchange.messageId},
          'bot', ${targetCaller.botId}, 1, ${mainMessageDigest(exchange.text)}, 'committed', ${exchange.completedAt}
        WHERE NOT EXISTS (
          SELECT 1 FROM exodus_source_refs
          WHERE source_id = ${sourceId}
            OR (native_kind = 'thread_message' AND native_scope_id = ${exchange.threadId}
                AND native_id = ${exchange.messageId})
        )
      `;
    }
    const candidate = yield* lookupFormalSource(sourceId);
    if (candidate === undefined || candidate.digest !== mainMessageDigest(exchange.text)) continue;
    const live = yield* previewPinnedSource(sql, targetCaller, authorization, candidate);
    if (typeof live === "string") {
      excluded.push({ source: { sourceId, revision: candidate.revision }, reason: live });
    } else {
      authorized.push({ ...exchange, source: live });
    }
  }
  return selectHandoffExchanges(authorized).map(({ source }): HandoffReference => ({
    ...pinSource(source),
    category: "handoff_exchange",
  }));
});

export const selectForkSummaryContinuationInTx = Effect.fn(
  "ExodusForkHandoff.selectSummaryContinuation",
)(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly targetCaller: ExecutionCallerContext;
  readonly origin: ForkBindingRow;
  readonly authorization: SourceAuthorization["Service"];
  readonly confirmedCompactionId?: string | null | undefined;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef> | undefined;
}) {
  const compactionResult = yield* evaluateOriginCompactions(input.sql, {
    originConversationId: input.origin.conversationId,
    originBindingId: input.origin.bindingId,
    targetCaller: input.targetCaller,
    authorization: input.authorization,
    confirmedCompactionId: input.confirmedCompactionId,
  });
  const references = yield* selectContinuationExchanges(
    input.sql,
    input.targetCaller,
    input.origin,
    input.authorization,
    compactionResult.compaction?.coveredRunOrdinalTo,
    compactionResult.excluded,
  );
  for (const source of input.explicitSources ?? []) {
    const live = yield* previewPinnedSource(
      input.sql,
      input.targetCaller,
      input.authorization,
      source,
    );
    if (
      typeof live === "string" ||
      (live.locator.kind === "thread_message" &&
        (yield* readVerifiedMessageBody(input.sql, live)) === undefined)
    ) {
      compactionResult.excluded.push({
        source,
        reason: typeof live === "string" ? live : "source_unavailable",
      });
    } else {
      references.push({ ...pinSource(live), category: "explicit_reference" });
    }
  }
  return {
    compaction: compactionResult.compaction,
    plan: { constituentSources: compactionResult.constituentSources, references },
    excluded: compactionResult.excluded,
    summaryDroppedReason: compactionResult.summaryDroppedReason,
  } satisfies HandoffSelection;
});
