import {
  BindingId,
  BotId,
  ConversationId,
  Revision,
  SourceId,
  type IsoDateTime,
  type MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { CompactionId, CompactionRecord, type ChapterAnchor } from "@exodus/contracts/conversation";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  IdleCompactionSink,
  type IdleCompactionRecord,
} from "../../execution/engine/sessions/IdleCompactionMaintenance.ts";
import * as OrchestrationEventStore from "../../platform/sqlite/OrchestrationEventStore.ts";
import { ChapterService } from "../chapter/chapterService.ts";
import {
  insertCompactionRecordInTx,
  readConversationTimelineEntriesInTx,
} from "../chapter/chapterStore.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";

export type CompactionPersistResult =
  | {
      readonly persisted: false;
      readonly reason: "unbound_thread" | "duplicate_entry";
    }
  | {
      readonly persisted: true;
      readonly compaction: CompactionRecord;
      readonly anchor: ChapterAnchor;
    };

const decodeEvidenceDetails = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      selectedSources: Schema.Array(
        Schema.Struct({
          sourceId: SourceId,
          revision: Revision,
        }),
      ),
    }),
  ),
);

const readEvidenceSourcesInTx = Effect.fn("CompactionSink.readEvidenceSources")(function* (
  sql: SqlClient.SqlClient,
  runIds: ReadonlyArray<RunId>,
) {
  const rows = yield* sql<{ readonly evidence_json: string }>`
    SELECT evidence_json
    FROM exodus_context_evidence
    WHERE run_id IN ${sql.in(runIds)}
      AND status <> 'rejected'
    ORDER BY rowid ASC
  `;
  const candidates: Array<SourceRevisionRef> = [];
  for (const row of rows) {
    const decoded = decodeEvidenceDetails(row.evidence_json);
    if (Option.isNone(decoded)) continue;
    for (const source of decoded.value.selectedSources) {
      candidates.push({ sourceId: source.sourceId, revision: source.revision });
    }
  }
  if (candidates.length === 0) return [];
  const sourceIds = [...new Set(candidates.map((candidate) => candidate.sourceId))];
  const existingRows = yield* sql<{ readonly source_id: SourceId }>`
    SELECT source_id
    FROM exodus_source_refs
    WHERE source_id IN ${sql.in(sourceIds)}
  `;
  const existing = new Set(existingRows.map((row) => row.source_id));
  return candidates.filter((candidate) => existing.has(candidate.sourceId));
});

const collectConstituentSourcesInTx = Effect.fn("CompactionSink.collectConstituentSources")(
  function* (
    sql: SqlClient.SqlClient,
    binding: {
      readonly botId: BotId;
      readonly projectId: ProjectId | null;
      readonly threadId: ThreadId;
    },
    ordinalFrom: number,
    ordinalTo: number,
  ): Effect.fn.Return<ReadonlyArray<SourceRevisionRef>, SqlError> {
    if (ordinalTo < 1 || ordinalTo < ordinalFrom) return [];
    const runRows = yield* sql<{ readonly run_id: RunId }>`
      SELECT run_id
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ${binding.threadId}
        AND status <> 'rolled_back'
        AND ordinal >= ${ordinalFrom}
        AND ordinal <= ${ordinalTo}
      ORDER BY ordinal ASC, run_id ASC
    `;
    const runIds = runRows.map((row) => row.run_id);
    if (runIds.length === 0) return [];

    const collected = new Map<SourceId, SourceRevisionRef>();
    for (const source of yield* readEvidenceSourcesInTx(sql, runIds)) {
      if (!collected.has(source.sourceId)) {
        collected.set(source.sourceId, source);
      }
    }
    // Ensure completed assistant replies covered by compaction have formal source rows so
    // tombstoning or mutating a summarized reply drops the mixed compaction summary.
    const assistantRows = yield* sql<{
      readonly message_id: MessageId;
      readonly text: string;
      readonly updated_at: string;
    }>`
      SELECT
        m.message_id,
        json_extract(m.payload_json, '$.text') AS text,
        m.updated_at
      FROM orchestration_v2_projection_messages AS m
      WHERE m.thread_id = ${binding.threadId}
        AND m.run_id IN ${sql.in(runIds)}
        AND m.role = 'assistant'
        AND m.streaming = 0
        AND json_type(m.payload_json, '$.text') = 'text'
        AND length(json_extract(m.payload_json, '$.text')) BETWEEN 1 AND 12000
      ORDER BY m.created_at ASC, m.message_id ASC
    `;
    for (const row of assistantRows) {
      const sourceId = SourceId.make(`main-reply:${row.message_id}`);
      const existing = yield* sql<{ readonly present: number }>`
        SELECT 1 AS present FROM exodus_source_refs WHERE source_id = ${sourceId} LIMIT 1
      `;
      if (existing.length === 0) {
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
            author_bot_id, revision, digest, publication_status, created_at
          ) VALUES (
            ${sourceId}, ${binding.projectId === null ? "bot_private" : "project"},
            ${binding.projectId ?? binding.botId}, 'thread_message', ${binding.threadId}, ${row.message_id},
            'bot', ${binding.botId}, 1, ${mainMessageDigest(row.text)}, 'committed', ${row.updated_at}
          )
        `;
      }
    }
    const messageRows = yield* sql<{ readonly source_id: SourceId; readonly revision: Revision }>`
      SELECT s.source_id, s.revision
      FROM orchestration_v2_projection_messages AS m
      INNER JOIN exodus_source_refs AS s
        ON s.native_kind = 'thread_message'
        AND s.native_scope_id = m.thread_id
        AND s.native_id = m.message_id
      WHERE m.thread_id = ${binding.threadId}
        AND m.run_id IN ${sql.in(runIds)}
        AND m.streaming = 0
      ORDER BY m.created_at ASC, m.message_id ASC, s.source_id ASC
    `;
    for (const row of messageRows) {
      if (!collected.has(row.source_id)) {
        collected.set(row.source_id, { sourceId: row.source_id, revision: row.revision });
      }
    }
    return [...collected.values()];
  },
);

const resolveSettledTurnItemIdInTx = Effect.fn("CompactionSink.resolveSettledTurnItemId")(
  function* (
    sql: SqlClient.SqlClient,
    conversationId: ConversationId,
    bindingId: BindingId,
    settledRunId: RunId,
  ): Effect.fn.Return<TurnItemId | null, SqlError | Schema.SchemaError> {
    const timeline = yield* readConversationTimelineEntriesInTx(sql, conversationId);
    if (timeline === undefined) return null;
    const settledMatch = timeline.entries.findLast(
      (entry) => entry.bindingId === bindingId && entry.runId === settledRunId,
    );
    if (settledMatch !== undefined) return settledMatch.turnItemId;
    const bindingMatch = timeline.entries.findLast((entry) => entry.bindingId === bindingId);
    return bindingMatch?.turnItemId ?? null;
  },
);

function normalizeOrdinals(record: IdleCompactionRecord) {
  if (record.coveredRunOrdinalFrom === null || record.coveredRunOrdinalTo === null) {
    return { ordinalFrom: 0, ordinalTo: 0 };
  }
  return {
    ordinalFrom: Math.min(record.coveredRunOrdinalFrom, record.coveredRunOrdinalTo),
    ordinalTo: Math.max(record.coveredRunOrdinalFrom, record.coveredRunOrdinalTo),
  };
}

function buildCompactionRecord(input: {
  readonly record: IdleCompactionRecord;
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly ordinalFrom: number;
  readonly ordinalTo: number;
  readonly constituentSources: ReadonlyArray<SourceRevisionRef>;
  readonly createdAt: IsoDateTime;
}): CompactionRecord {
  const { record } = input;
  return {
    compactionId: CompactionId.make(`compaction-${uuidV4Unsafe()}`),
    conversationId: input.conversationId,
    bindingId: input.bindingId,
    threadId: record.threadId,
    settledRunId: record.settledRunId,
    providerThreadId: record.providerThreadId,
    sessionFile: record.sessionFile,
    piEntryId: record.entryId,
    firstKeptEntryId: record.firstKeptEntryId,
    summaryText: record.summaryText,
    coveredRunOrdinalFrom: input.ordinalFrom,
    coveredRunOrdinalTo: input.ordinalTo,
    constituentSources: input.constituentSources,
    beforeTokenCount: record.beforeTokenCount,
    afterTokenCount: record.afterTokenCount,
    createdAt: input.createdAt,
  };
}

export const persistCompactionRecord = Effect.fn("CompactionSink.persistRecord")(function* (
  record: IdleCompactionRecord,
) {
  const sql = yield* SqlClient.SqlClient;
  const chapters = yield* ChapterService;
  const events = Option.getOrUndefined(
    yield* Effect.serviceOption(OrchestrationEventStore.OrchestrationEventStore),
  );

  const txResult = yield* sql.withTransaction(
    Effect.gen(function* () {
      const [binding] = yield* sql<{
        readonly binding_id: string;
        readonly conversation_id: string;
        readonly bot_id: string;
        readonly project_id: ProjectId | null;
      }>`
        SELECT binding_id, conversation_id, bot_id, project_id
        FROM exodus_execution_bindings
        WHERE thread_id = ${record.threadId}
        LIMIT 1
      `;
      if (binding === undefined) {
        return {
          outcome: { persisted: false, reason: "unbound_thread" } as const,
          changes: [] as ReadonlyArray<DomainProjectionChange>,
        };
      }
      const bindingId = BindingId.make(binding.binding_id);
      const conversationId = ConversationId.make(binding.conversation_id);
      const botId = BotId.make(binding.bot_id);
      const [existing] = yield* sql<{ readonly compaction_id: string }>`
        SELECT compaction_id
        FROM exodus_compaction_records
        WHERE binding_id = ${bindingId} AND pi_entry_id = ${record.entryId}
        LIMIT 1
      `;
      if (existing !== undefined) {
        return {
          outcome: { persisted: false, reason: "duplicate_entry" } as const,
          changes: [] as ReadonlyArray<DomainProjectionChange>,
        };
      }

      const { ordinalFrom, ordinalTo } = normalizeOrdinals(record);
      const constituentSources =
        record.coveredRunOrdinalFrom === null || record.coveredRunOrdinalTo === null
          ? []
          : yield* collectConstituentSourcesInTx(
              sql,
              { botId, projectId: binding.project_id, threadId: record.threadId },
              ordinalFrom,
              ordinalTo,
            );
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const compaction = yield* insertCompactionRecordInTx(
        sql,
        buildCompactionRecord({
          record,
          bindingId,
          conversationId,
          ordinalFrom,
          ordinalTo,
          constituentSources,
          createdAt,
        }),
      );
      const turnItemId = yield* resolveSettledTurnItemIdInTx(
        sql,
        conversationId,
        bindingId,
        record.settledRunId,
      );
      const hintResult = yield* chapters.recordCompactionHint({
        conversationId,
        compactionId: compaction.compactionId,
        ...(turnItemId === null ? {} : { turnItemId }),
        anchoredAt: createdAt,
      });
      return {
        outcome: { persisted: true, compaction, anchor: hintResult.anchor } as const,
        changes: hintResult.changes,
      };
    }),
  );

  if (txResult.changes.length > 0 && events !== undefined) {
    yield* events.notifyExodusCommitted;
  }
  return txResult.outcome;
});

export const layer = Layer.effect(
  IdleCompactionSink,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const chapters = yield* ChapterService;
    const events = Option.getOrUndefined(
      yield* Effect.serviceOption(OrchestrationEventStore.OrchestrationEventStore),
    );
    return IdleCompactionSink.of({
      persistCompleted: Effect.fn("IdleCompactionSink.persistCompleted")(function* (record) {
        const effect = persistCompactionRecord(record).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(ChapterService, chapters),
        );
        const withEvents =
          events === undefined
            ? effect
            : effect.pipe(
                Effect.provideService(OrchestrationEventStore.OrchestrationEventStore, events),
              );
        yield* withEvents.pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed to persist idle compaction record", {
              threadId: record.threadId,
              settledRunId: record.settledRunId,
              entryId: record.entryId,
              cause,
            }),
          ),
          Effect.ignore,
        );
      }),
    });
  }),
);
