import {
  IsoDateTime,
  MessageId,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import {
  ChapterAnchor,
  ChapterAnchorKind,
  ChapterAnchorMetadata,
  CompactionId,
  CompactionRecord,
  HandoffEvidence,
  HandoffExcludedSource,
  HandoffId,
  HandoffReason,
} from "@exodus/contracts/conversation";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  readVisibleThreadTurnItemsInTx,
  type VisibleThreadTurnEntry,
} from "../../execution/projection/timeline/timelineIndex.ts";

const CHAPTER_ANCHOR_COLUMNS = `
  anchor_id,
  conversation_id,
  binding_id,
  thread_id,
  turn_item_id,
  kind,
  title,
  project_id,
  display_order,
  anchored_at,
  metadata_json,
  deleted_at,
  version,
  created_at,
  updated_at
`;

const COMPACTION_RECORD_COLUMNS = `
  compaction_id,
  conversation_id,
  binding_id,
  thread_id,
  settled_run_id,
  provider_thread_id,
  session_file,
  pi_entry_id,
  first_kept_entry_id,
  summary_text,
  covered_run_ordinal_from,
  covered_run_ordinal_to,
  constituent_sources_json,
  before_token_count,
  after_token_count,
  created_at
`;

const COMPACTION_RECORD_JOIN_COLUMNS = `
  c.compaction_id,
  c.conversation_id,
  c.binding_id,
  c.thread_id,
  c.settled_run_id,
  c.provider_thread_id,
  c.session_file,
  c.pi_entry_id,
  c.first_kept_entry_id,
  c.summary_text,
  c.covered_run_ordinal_from,
  c.covered_run_ordinal_to,
  c.constituent_sources_json,
  c.before_token_count,
  c.after_token_count,
  c.created_at
`;

const HANDOFF_EVIDENCE_COLUMNS = `
  handoff_id,
  conversation_id,
  source_binding_id,
  target_binding_id,
  target_run_id,
  reason,
  compaction_id,
  included_sources_json,
  excluded_sources_json,
  dropped_mixed_summary,
  summary_dropped_reason,
  created_at,
  delivered_at
`;

interface ChapterAnchorRow {
  readonly anchor_id: string;
  readonly conversation_id: string;
  readonly binding_id: string;
  readonly thread_id: string;
  readonly turn_item_id: string | null;
  readonly kind: string;
  readonly title: string;
  readonly project_id: string | null;
  readonly display_order: number;
  readonly anchored_at: string;
  readonly metadata_json: string;
  readonly deleted_at: string | null;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CompactionRecordRow {
  readonly compaction_id: string;
  readonly conversation_id: string;
  readonly binding_id: string;
  readonly thread_id: string;
  readonly settled_run_id: string | null;
  readonly provider_thread_id: string;
  readonly session_file: string | null;
  readonly pi_entry_id: string;
  readonly first_kept_entry_id: string | null;
  readonly summary_text: string;
  readonly covered_run_ordinal_from: number;
  readonly covered_run_ordinal_to: number;
  readonly constituent_sources_json: string;
  readonly before_token_count: number | null;
  readonly after_token_count: number | null;
  readonly created_at: string;
}

interface HandoffEvidenceRow {
  readonly handoff_id: string;
  readonly conversation_id: string;
  readonly source_binding_id: string | null;
  readonly target_binding_id: string;
  readonly target_run_id: string | null;
  readonly reason: string;
  readonly compaction_id: string | null;
  readonly included_sources_json: string;
  readonly excluded_sources_json: string;
  readonly dropped_mixed_summary: number;
  readonly summary_dropped_reason: string | null;
  readonly created_at: string;
  readonly delivered_at: string | null;
}

export interface ConversationMetaRow {
  readonly conversationId: ConversationId;
  readonly kind: "main" | "fork" | "room";
  readonly version: EntityVersion;
}

export interface ConversationBindingMeta {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly kind: "bot_main" | "bot_fork" | "ephemeral_worker" | "room_member";
  readonly generation: typeof PositiveInt.Type;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId;
  readonly status: "valid" | "invalidated";
  readonly createdAt: string;
  readonly createdAtMs: number;
}

export interface ConversationTimelineEntry {
  readonly displayOrder: number;
  readonly effectiveTimeMs: number;
  readonly conversationId: ConversationId;
  readonly bindingId: BindingId;
  readonly bindingGeneration: typeof PositiveInt.Type;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly turnItemId: TurnItemId;
  readonly runId: RunId | null;
  readonly messageId: MessageId | null;
  readonly itemType: ExecutionTurnItem["type"];
  readonly itemStatus: ExecutionTurnItem["status"];
  readonly messageStreaming: boolean;
  readonly ordinal: number;
  readonly updatedAt: string;
  readonly createdAt: string;
}

export interface ConversationTimelineEntriesResult {
  readonly conversation: ConversationMetaRow;
  readonly bindings: ReadonlyArray<ConversationBindingMeta>;
  readonly entries: ReadonlyArray<ConversationTimelineEntry>;
}

const decodeMetadataJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ChapterAnchorMetadata));
const encodeMetadataJson = Schema.encodeEffect(Schema.fromJsonString(ChapterAnchorMetadata));
const decodeAnchor = Schema.decodeUnknownEffect(ChapterAnchor);
const decodeSourcesJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(SourceRevisionRef)),
);
const encodeSourcesJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(SourceRevisionRef)),
);
const decodeExcludedSourcesJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(HandoffExcludedSource)),
);
const encodeExcludedSourcesJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(HandoffExcludedSource)),
);
const decodeCompaction = Schema.decodeUnknownEffect(CompactionRecord);
const decodeHandoff = Schema.decodeUnknownEffect(HandoffEvidence);
const decodeAnchorKind = Schema.decodeUnknownEffect(ChapterAnchorKind);
const decodeHandoffReason = Schema.decodeUnknownEffect(HandoffReason);

const toChapterAnchor = Effect.fn("ExodusChapterStore.toChapterAnchor")(function* (
  row: ChapterAnchorRow,
) {
  const metadata = yield* decodeMetadataJson(row.metadata_json);
  const kind = yield* decodeAnchorKind(row.kind);
  return yield* decodeAnchor({
    anchorId: row.anchor_id,
    conversationId: row.conversation_id,
    bindingId: row.binding_id,
    threadId: row.thread_id,
    turnItemId: row.turn_item_id,
    kind,
    title: row.title,
    projectId: row.project_id,
    displayOrder: row.display_order,
    anchoredAt: row.anchored_at,
    metadata,
    deletedAt: row.deleted_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
});

const toCompactionRecord = Effect.fn("ExodusChapterStore.toCompactionRecord")(function* (
  row: CompactionRecordRow,
) {
  const constituentSources = yield* decodeSourcesJson(row.constituent_sources_json);
  return yield* decodeCompaction({
    compactionId: row.compaction_id,
    conversationId: row.conversation_id,
    bindingId: row.binding_id,
    threadId: row.thread_id,
    settledRunId: row.settled_run_id,
    providerThreadId: row.provider_thread_id,
    sessionFile: row.session_file,
    piEntryId: row.pi_entry_id,
    firstKeptEntryId: row.first_kept_entry_id,
    summaryText: row.summary_text,
    coveredRunOrdinalFrom: row.covered_run_ordinal_from,
    coveredRunOrdinalTo: row.covered_run_ordinal_to,
    constituentSources,
    beforeTokenCount: row.before_token_count,
    afterTokenCount: row.after_token_count,
    createdAt: row.created_at,
  });
});

const toHandoffEvidence = Effect.fn("ExodusChapterStore.toHandoffEvidence")(function* (
  row: HandoffEvidenceRow,
) {
  const includedSources = yield* decodeSourcesJson(row.included_sources_json);
  const excludedSources = yield* decodeExcludedSourcesJson(row.excluded_sources_json);
  const reason = yield* decodeHandoffReason(row.reason);
  return yield* decodeHandoff({
    handoffId: row.handoff_id,
    conversationId: row.conversation_id,
    sourceBindingId: row.source_binding_id,
    targetBindingId: row.target_binding_id,
    targetRunId: row.target_run_id,
    reason,
    compactionId: row.compaction_id,
    includedSources,
    excludedSources,
    droppedMixedSummary: row.dropped_mixed_summary === 1,
    summaryDroppedReason: row.summary_dropped_reason,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at,
  });
});

function parseTimestampMs(value: string, fallback = 0): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function compareLex(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function eligibleBindingKindForConversation(
  kind: ConversationMetaRow["kind"],
): ConversationBindingMeta["kind"] | null {
  switch (kind) {
    case "main":
      return "bot_main";
    case "fork":
      return "bot_fork";
    case "room":
      return "room_member";
  }
}

export const readConversationMetaInTx = Effect.fn("ExodusChapterStore.readConversationMeta")(
  function* (sql: SqlClient.SqlClient, conversationId: ConversationId) {
    const [row] = yield* sql<{
      readonly conversation_id: string;
      readonly kind: "main" | "fork" | "room";
      readonly version: number;
    }>`
      SELECT c.conversation_id, c.kind, c.version
      FROM exodus_conversations AS c
      LEFT JOIN exodus_bots AS b ON b.bot_id = c.bot_id
      WHERE c.conversation_id = ${conversationId}
        AND (c.kind = 'room' OR (
          b.deletion_barrier_at IS NULL AND b.lifecycle NOT IN ('deleting', 'deleted')
        ))
    `;
    if (row === undefined) return undefined;
    return {
      conversationId: ConversationId.make(row.conversation_id),
      kind: row.kind,
      version: EntityVersion.make(row.version),
    } satisfies ConversationMetaRow;
  },
);

export const readBindingMetaInTx = Effect.fn("ExodusChapterStore.readBindingMeta")(function* (
  sql: SqlClient.SqlClient,
  bindingId: BindingId,
) {
  const [row] = yield* sql<{
    readonly binding_id: string;
    readonly conversation_id: string;
    readonly bot_id: string;
    readonly kind: ConversationBindingMeta["kind"];
    readonly generation: number;
    readonly project_id: string | null;
    readonly thread_id: string;
    readonly status: "valid" | "invalidated";
    readonly created_at: string;
  }>`
    SELECT binding_id, conversation_id, bot_id, kind, generation, project_id, thread_id, status, created_at
    FROM exodus_execution_bindings
    WHERE binding_id = ${bindingId}
  `;
  if (row === undefined) return undefined;
  return {
    bindingId: BindingId.make(row.binding_id),
    conversationId: ConversationId.make(row.conversation_id),
    botId: BotId.make(row.bot_id),
    kind: row.kind,
    generation: PositiveInt.make(row.generation),
    projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
    threadId: ThreadId.make(row.thread_id),
    status: row.status,
    createdAt: row.created_at,
    createdAtMs: parseTimestampMs(row.created_at),
  } satisfies ConversationBindingMeta;
});

const readConversationBindingsInTx = Effect.fn("ExodusChapterStore.readBindings")(function* (
  sql: SqlClient.SqlClient,
  conversationId: ConversationId,
  bindingKind: ConversationBindingMeta["kind"],
) {
  const rows = yield* sql<{
    readonly binding_id: string;
    readonly conversation_id: string;
    readonly bot_id: string;
    readonly kind: ConversationBindingMeta["kind"];
    readonly generation: number;
    readonly project_id: string | null;
    readonly thread_id: string;
    readonly status: "valid" | "invalidated";
    readonly created_at: string;
  }>`
    SELECT binding_id, conversation_id, bot_id, kind, generation, project_id, thread_id, status, created_at
    FROM exodus_execution_bindings
    WHERE conversation_id = ${conversationId} AND kind = ${bindingKind}
    ORDER BY created_at ASC, generation ASC, binding_id ASC
  `;
  return rows.map((row): ConversationBindingMeta => ({
    bindingId: BindingId.make(row.binding_id),
    conversationId: ConversationId.make(row.conversation_id),
    botId: BotId.make(row.bot_id),
    kind: row.kind,
    generation: PositiveInt.make(row.generation),
    projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
    threadId: ThreadId.make(row.thread_id),
    status: row.status,
    createdAt: row.created_at,
    createdAtMs: parseTimestampMs(row.created_at),
  }));
});

export function buildCrossBindingTimelineEntries(
  conversationId: ConversationId,
  bindings: ReadonlyArray<ConversationBindingMeta>,
  visibleRows: ReadonlyArray<VisibleThreadTurnEntry>,
): ReadonlyArray<ConversationTimelineEntry> {
  const bindingByThread = new Map<string, ConversationBindingMeta>();
  for (const binding of bindings) {
    bindingByThread.set(String(binding.threadId), binding);
  }
  const rowsByBinding = new Map<string, Array<VisibleThreadTurnEntry>>();
  for (const row of visibleRows) {
    const binding = bindingByThread.get(String(row.threadId));
    if (binding === undefined) continue;
    const key = String(binding.bindingId);
    const list = rowsByBinding.get(key);
    if (list === undefined) rowsByBinding.set(key, [row]);
    else list.push(row);
  }

  type AnnotatedEntry = Omit<ConversationTimelineEntry, "displayOrder"> & {
    readonly bindingCreatedAtMs: number;
  };
  const combined: Array<AnnotatedEntry> = [];
  for (const binding of bindings) {
    const list = rowsByBinding.get(String(binding.bindingId)) ?? [];
    // Keep intra-binding ordinal order monotonic even if streaming timestamps drift backward.
    let prevEffectiveMs = binding.createdAtMs;
    for (const entry of list) {
      const fallbackMs = parseTimestampMs(entry.updatedAt, prevEffectiveMs);
      const rawMs = parseTimestampMs(entry.rawTimestamp, fallbackMs);
      const effectiveTimeMs = Math.max(prevEffectiveMs, rawMs);
      prevEffectiveMs = effectiveTimeMs;
      combined.push({
        effectiveTimeMs,
        bindingCreatedAtMs: binding.createdAtMs,
        conversationId,
        bindingId: binding.bindingId,
        bindingGeneration: binding.generation,
        threadId: binding.threadId,
        projectId: binding.projectId,
        turnItemId: entry.turnItemId,
        runId: entry.runId,
        messageId: entry.messageId,
        itemType: entry.itemType,
        itemStatus: entry.itemStatus,
        messageStreaming: entry.messageStreaming,
        ordinal: entry.ordinal,
        updatedAt: entry.updatedAt,
        createdAt: IsoDateTime.make(entry.rawTimestamp),
      });
    }
  }

  combined.sort(
    (left, right) =>
      left.effectiveTimeMs - right.effectiveTimeMs ||
      left.bindingCreatedAtMs - right.bindingCreatedAtMs ||
      left.bindingGeneration - right.bindingGeneration ||
      left.ordinal - right.ordinal ||
      compareLex(left.turnItemId, right.turnItemId),
  );
  return combined.map((entry, displayOrder) => ({
    displayOrder,
    effectiveTimeMs: entry.effectiveTimeMs,
    conversationId: entry.conversationId,
    bindingId: entry.bindingId,
    bindingGeneration: entry.bindingGeneration,
    threadId: entry.threadId,
    projectId: entry.projectId,
    turnItemId: entry.turnItemId,
    runId: entry.runId,
    messageId: entry.messageId,
    itemType: entry.itemType,
    itemStatus: entry.itemStatus,
    messageStreaming: entry.messageStreaming,
    ordinal: entry.ordinal,
    updatedAt: entry.updatedAt,
    createdAt: entry.createdAt,
  }));
}

export const readConversationTimelineEntriesInTx = Effect.fn(
  "ExodusChapterStore.readConversationTimelineEntries",
)(function* (sql: SqlClient.SqlClient, conversationId: ConversationId) {
  const conversation = yield* readConversationMetaInTx(sql, conversationId);
  if (conversation === undefined) return undefined;
  const bindingKind = eligibleBindingKindForConversation(conversation.kind);
  const bindings =
    bindingKind === null
      ? []
      : yield* readConversationBindingsInTx(sql, conversationId, bindingKind);
  const visibleRows = yield* readVisibleThreadTurnItemsInTx(
    sql,
    bindings.map((binding) => binding.threadId),
  );
  return {
    conversation,
    bindings,
    entries: buildCrossBindingTimelineEntries(conversationId, bindings, visibleRows),
  } satisfies ConversationTimelineEntriesResult;
});

export const readChapterAnchorByIdInTx = Effect.fn("ExodusChapterStore.readAnchorById")(function* (
  sql: SqlClient.SqlClient,
  anchorId: AnchorId,
) {
  const [row] = yield* sql<ChapterAnchorRow>`
    SELECT ${sql.unsafe(CHAPTER_ANCHOR_COLUMNS)}
    FROM exodus_chapter_anchors
    WHERE anchor_id = ${anchorId}
  `;
  return row === undefined ? undefined : yield* toChapterAnchor(row);
});

export const readConversationAnchorsInTx = Effect.fn("ExodusChapterStore.readConversationAnchors")(
  function* (sql: SqlClient.SqlClient, conversationId: ConversationId) {
    const rows = yield* sql<ChapterAnchorRow>`
      SELECT ${sql.unsafe(CHAPTER_ANCHOR_COLUMNS)}
      FROM exodus_chapter_anchors
      WHERE conversation_id = ${conversationId} AND deleted_at IS NULL
      ORDER BY display_order ASC, anchored_at ASC, anchor_id ASC
    `;
    return yield* Effect.forEach(rows, toChapterAnchor);
  },
);

export const readConversationAnchors = Effect.fn("ExodusChapterStore.listConversationAnchors")(
  function* (sql: SqlClient.SqlClient, conversationId: ConversationId) {
    return yield* readConversationAnchorsInTx(sql, conversationId).pipe(NodeSqliteClient.readOnly);
  },
);

export const readActiveDateBoundaryInTx = Effect.fn("ExodusChapterStore.readActiveDateBoundary")(
  function* (sql: SqlClient.SqlClient, conversationId: ConversationId, dateKey: string) {
    const [row] = yield* sql<ChapterAnchorRow>`
      SELECT ${sql.unsafe(CHAPTER_ANCHOR_COLUMNS)}
      FROM exodus_chapter_anchors
      WHERE conversation_id = ${conversationId}
        AND kind = 'date_boundary'
        AND deleted_at IS NULL
        AND json_extract(metadata_json, '$.dateKey') = ${dateKey}
      LIMIT 1
    `;
    return row === undefined ? undefined : yield* toChapterAnchor(row);
  },
);

export const readActiveCompactionHintInTx = Effect.fn(
  "ExodusChapterStore.readActiveCompactionHint",
)(function* (sql: SqlClient.SqlClient, conversationId: ConversationId, compactionId: CompactionId) {
  const [row] = yield* sql<ChapterAnchorRow>`
    SELECT ${sql.unsafe(CHAPTER_ANCHOR_COLUMNS)}
    FROM exodus_chapter_anchors
    WHERE conversation_id = ${conversationId}
      AND kind = 'compaction_hint'
      AND deleted_at IS NULL
      AND json_extract(metadata_json, '$.compactionId') = ${compactionId}
    LIMIT 1
  `;
  return row === undefined ? undefined : yield* toChapterAnchor(row);
});

export const readActiveProjectSwitchInTx = Effect.fn("ExodusChapterStore.readActiveProjectSwitch")(
  function* (
    sql: SqlClient.SqlClient,
    conversationId: ConversationId,
    bindingId: BindingId,
    projectId: ProjectId | null,
  ) {
    const [row] = yield* sql<ChapterAnchorRow>`
      SELECT ${sql.unsafe(CHAPTER_ANCHOR_COLUMNS)}
      FROM exodus_chapter_anchors
      WHERE conversation_id = ${conversationId}
        AND binding_id = ${bindingId}
        AND kind = 'project_switch'
        AND deleted_at IS NULL
        AND ${projectId === null ? sql`project_id IS NULL` : sql`project_id = ${projectId}`}
      LIMIT 1
    `;
    return row === undefined ? undefined : yield* toChapterAnchor(row);
  },
);

export const insertChapterAnchorInTx = Effect.fn("ExodusChapterStore.insertAnchor")(function* (
  sql: SqlClient.SqlClient,
  anchor: ChapterAnchor,
) {
  const metadataJson = yield* encodeMetadataJson(anchor.metadata);
  yield* sql`
    INSERT INTO exodus_chapter_anchors (
      anchor_id, conversation_id, binding_id, thread_id, turn_item_id,
      kind, title, project_id, display_order, anchored_at, metadata_json,
      deleted_at, version, created_at, updated_at
    ) VALUES (
      ${anchor.anchorId}, ${anchor.conversationId}, ${anchor.bindingId}, ${anchor.threadId},
      ${anchor.turnItemId}, ${anchor.kind}, ${anchor.title}, ${anchor.projectId},
      ${anchor.displayOrder}, ${anchor.anchoredAt}, ${metadataJson}, ${anchor.deletedAt},
      ${anchor.version}, ${anchor.createdAt}, ${anchor.updatedAt}
    )
  `;
  return anchor;
});

export const updateChapterAnchorTitleInTx = Effect.fn("ExodusChapterStore.updateAnchorTitle")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly anchorId: AnchorId;
      readonly title: string;
      readonly expectedVersion: EntityVersion;
      readonly updatedAt: string;
    },
  ) {
    const nextVersion = EntityVersion.make(input.expectedVersion + 1);
    const updatedRows = yield* sql<ChapterAnchorRow>`
      UPDATE exodus_chapter_anchors
      SET title = ${input.title}, updated_at = ${input.updatedAt}, version = ${nextVersion}
      WHERE anchor_id = ${input.anchorId}
        AND deleted_at IS NULL
        AND version = ${input.expectedVersion}
      RETURNING ${sql.unsafe(CHAPTER_ANCHOR_COLUMNS)}
    `;
    const row = updatedRows[0];
    return row === undefined ? undefined : yield* toChapterAnchor(row);
  },
);

export const softDeleteChapterAnchorInTx = Effect.fn("ExodusChapterStore.softDeleteAnchor")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly anchorId: AnchorId;
      readonly expectedVersion: EntityVersion;
      readonly deletedAt: string;
    },
  ) {
    const nextVersion = EntityVersion.make(input.expectedVersion + 1);
    const updatedRows = yield* sql<ChapterAnchorRow>`
      UPDATE exodus_chapter_anchors
      SET deleted_at = ${input.deletedAt}, updated_at = ${input.deletedAt}, version = ${nextVersion}
      WHERE anchor_id = ${input.anchorId}
        AND deleted_at IS NULL
        AND version = ${input.expectedVersion}
      RETURNING ${sql.unsafe(CHAPTER_ANCHOR_COLUMNS)}
    `;
    const row = updatedRows[0];
    return row === undefined ? undefined : yield* toChapterAnchor(row);
  },
);

export const insertCompactionRecordInTx = Effect.fn("ExodusChapterStore.insertCompaction")(
  function* (sql: SqlClient.SqlClient, record: CompactionRecord) {
    const sourcesJson = yield* encodeSourcesJson(record.constituentSources);
    yield* sql`
      INSERT INTO exodus_compaction_records (
        compaction_id, conversation_id, binding_id, thread_id, settled_run_id,
        provider_thread_id, session_file, pi_entry_id, first_kept_entry_id,
        summary_text, covered_run_ordinal_from, covered_run_ordinal_to,
        constituent_sources_json, before_token_count, after_token_count, created_at
      ) VALUES (
        ${record.compactionId}, ${record.conversationId}, ${record.bindingId}, ${record.threadId},
        ${record.settledRunId}, ${record.providerThreadId}, ${record.sessionFile}, ${record.piEntryId},
        ${record.firstKeptEntryId}, ${record.summaryText}, ${record.coveredRunOrdinalFrom},
        ${record.coveredRunOrdinalTo}, ${sourcesJson}, ${record.beforeTokenCount},
        ${record.afterTokenCount}, ${record.createdAt}
      )
    `;
    return record;
  },
);

export const readCompactionRecordByIdInTx = Effect.fn("ExodusChapterStore.readCompactionById")(
  function* (sql: SqlClient.SqlClient, compactionId: CompactionId) {
    const [row] = yield* sql<CompactionRecordRow>`
      SELECT ${sql.unsafe(COMPACTION_RECORD_COLUMNS)}
      FROM exodus_compaction_records
      WHERE compaction_id = ${compactionId}
    `;
    return row === undefined ? undefined : yield* toCompactionRecord(row);
  },
);

export const readCompactionRecordsByBinding = Effect.fn(
  "ExodusChapterStore.readCompactionsByBinding",
)(function* (sql: SqlClient.SqlClient, conversationId: ConversationId, bindingId?: BindingId) {
  const rows = yield* sql<CompactionRecordRow>`
    SELECT ${sql.unsafe(COMPACTION_RECORD_COLUMNS)}
    FROM exodus_compaction_records
    WHERE conversation_id = ${conversationId}
      ${bindingId === undefined ? sql`` : sql`AND binding_id = ${bindingId}`}
    ORDER BY created_at DESC, compaction_id DESC
  `.pipe(NodeSqliteClient.readOnly);
  return yield* Effect.forEach(rows, toCompactionRecord);
});

export const readMainCompactionRecordsForHandoffInTx = Effect.fn(
  "ExodusChapterStore.readMainCompactionsForHandoff",
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly conversationId: ConversationId;
    readonly botId: BotId;
    readonly matterId: string | null;
    readonly bindingId?: BindingId;
    readonly excludeBindingId?: BindingId;
    readonly after?: string;
    readonly compactionId?: CompactionId;
  },
) {
  const rows = yield* sql<CompactionRecordRow>`
    SELECT ${sql.unsafe(COMPACTION_RECORD_JOIN_COLUMNS)}
    FROM exodus_compaction_records AS c
    JOIN exodus_execution_bindings AS b ON b.binding_id = c.binding_id
    WHERE c.conversation_id = ${input.conversationId}
      AND b.conversation_id = ${input.conversationId}
      AND b.bot_id = ${input.botId}
      AND b.kind = 'bot_main'
      AND ${
        input.matterId === null
          ? sql`b.matter_id IS NULL`
          : sql`b.matter_id = ${input.matterId}`
      }
      ${input.bindingId === undefined ? sql`` : sql`AND c.binding_id = ${input.bindingId}`}
      ${
        input.excludeBindingId === undefined
          ? sql``
          : sql`AND c.binding_id <> ${input.excludeBindingId}`
      }
      ${input.after === undefined ? sql`` : sql`AND c.created_at > ${input.after}`}
      ${
        input.compactionId === undefined ? sql`` : sql`AND c.compaction_id = ${input.compactionId}`
      }
    ORDER BY c.created_at DESC, c.compaction_id DESC
  `;
  return yield* Effect.forEach(rows, toCompactionRecord);
});

export const insertHandoffEvidenceInTx = Effect.fn("ExodusChapterStore.insertHandoffEvidence")(
  function* (sql: SqlClient.SqlClient, evidence: HandoffEvidence) {
    const includedJson = yield* encodeSourcesJson(evidence.includedSources);
    const excludedJson = yield* encodeExcludedSourcesJson(evidence.excludedSources);
    yield* sql`
      INSERT INTO exodus_handoff_evidence (
        handoff_id, conversation_id, source_binding_id, target_binding_id, target_run_id,
        reason, compaction_id, included_sources_json, excluded_sources_json,
        dropped_mixed_summary, summary_dropped_reason, created_at, delivered_at
      ) VALUES (
        ${evidence.handoffId}, ${evidence.conversationId}, ${evidence.sourceBindingId},
        ${evidence.targetBindingId}, ${evidence.targetRunId}, ${evidence.reason},
        ${evidence.compactionId}, ${includedJson}, ${excludedJson},
        ${evidence.droppedMixedSummary ? 1 : 0}, ${evidence.summaryDroppedReason},
        ${evidence.createdAt}, ${evidence.deliveredAt}
      )
    `;
    return evidence;
  },
);

export const readHandoffEvidenceByIdInTx = Effect.fn("ExodusChapterStore.readHandoffById")(
  function* (sql: SqlClient.SqlClient, handoffId: HandoffId) {
    const [row] = yield* sql<HandoffEvidenceRow>`
      SELECT ${sql.unsafe(HANDOFF_EVIDENCE_COLUMNS)}
      FROM exodus_handoff_evidence WHERE handoff_id = ${handoffId}
    `.pipe(NodeSqliteClient.readOnly);
    return row === undefined ? undefined : yield* toHandoffEvidence(row);
  },
);

export const readHandoffEvidenceByBinding = Effect.fn("ExodusChapterStore.readHandoffsByBinding")(
  function* (sql: SqlClient.SqlClient, targetBindingId: BindingId) {
    const rows = yield* sql<HandoffEvidenceRow>`
      SELECT ${sql.unsafe(HANDOFF_EVIDENCE_COLUMNS)}
      FROM exodus_handoff_evidence
      WHERE target_binding_id = ${targetBindingId}
      ORDER BY created_at DESC, handoff_id DESC
    `.pipe(NodeSqliteClient.readOnly);
    return yield* Effect.forEach(rows, toHandoffEvidence);
  },
);

export const markHandoffDeliveredInTx = Effect.fn("ExodusChapterStore.markHandoffDelivered")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly handoffId: HandoffId;
      readonly targetRunId: RunId;
      readonly deliveredAt: string;
    },
  ) {
    const rows = yield* sql<HandoffEvidenceRow>`
      UPDATE exodus_handoff_evidence
      SET target_run_id = ${input.targetRunId}, delivered_at = ${input.deliveredAt}
      WHERE handoff_id = ${input.handoffId}
      RETURNING ${sql.unsafe(HANDOFF_EVIDENCE_COLUMNS)}
    `;
    const row = rows[0];
    return row === undefined ? undefined : yield* toHandoffEvidence(row);
  },
);
