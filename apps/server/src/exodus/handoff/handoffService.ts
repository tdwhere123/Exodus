import { type MessageId, type ProjectId, type RunId, type ThreadId } from "@exodus/contracts";
import {
  type BotId,
  type CompactionId,
  type ExecutionCallerContext,
  type ExecutionSnapshot,
  type HandoffExcludedSource,
  type SourceRef,
  type SourceRevisionRef,
  SourceId,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import {
  readCompactionRecordByIdInTx,
  readCompactionRecordsByBinding,
} from "../chapters/chapterStore.ts";
import type { ContextReferenceMaterial } from "../context/contextMaterial.ts";
import { authorizePinnedSource, authorizeSummaryOriginBinding } from "../context/dynamicContext.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";
import { mainMessageDigest, mainMessageSourceId } from "../sources/mainMessageSources.ts";
import { readHandoffIntents, type PreparedHandoff } from "./handoffEvidence.ts";
import {
  MAX_HANDOFF_EXCHANGES,
  pinSource,
  selectHandoffExchanges,
  type HandoffReference,
  type HandoffSelection,
} from "./handoffSelection.ts";

type Authorization = SourceAuthorization["Service"];

interface Exchange {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly completedAt: string;
}

const recentExchanges = Effect.fn("SegmentHandoff.recentExchanges")(function* (input: {
  readonly caller: ExecutionCallerContext;
  readonly source: ExecutionCallerContext;
  readonly after?: string;
  readonly covered?: {
    readonly bindingId: ExecutionCallerContext["bindingId"];
    readonly through: number;
  };
}) {
  const { caller, source, after, covered } = input;
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<Exchange>`
    SELECT r.run_id AS runId, m.message_id AS messageId, b.thread_id AS threadId, b.project_id AS projectId,
      m.role, json_extract(m.payload_json, '$.text') AS text, m.updated_at AS completedAt
    FROM orchestration_v2_projection_messages AS m
    JOIN exodus_execution_bindings AS b ON b.thread_id = m.thread_id
    JOIN orchestration_v2_projection_runs AS r ON r.run_id = m.run_id AND r.thread_id = m.thread_id
    WHERE b.conversation_id = ${caller.conversationId} AND b.bot_id = ${caller.botId}
      AND b.kind = 'bot_main' AND b.status = 'valid'
      AND ${
        after === undefined
          ? sql`b.binding_id = ${source.bindingId}`
          : sql`b.binding_id <> ${caller.bindingId} AND m.updated_at > ${after}`
      }
      AND ${
        covered === undefined
          ? sql`1 = 1`
          : sql`(b.binding_id <> ${covered.bindingId} OR r.ordinal > ${covered.through})`
      }
      AND r.status = 'completed' AND m.streaming = 0 AND m.role IN ('user', 'assistant')
      AND json_type(m.payload_json, '$.text') = 'text'
      AND length(json_extract(m.payload_json, '$.text')) BETWEEN 1 AND 12000
    ORDER BY m.updated_at DESC, m.message_id DESC
    LIMIT ${MAX_HANDOFF_EXCHANGES * 4}
  `;
});

const exchangeSource = Effect.fn("SegmentHandoff.exchangeSource")(function* (
  botId: BotId,
  exchange: Exchange,
) {
  if (exchange.role === "user") return mainMessageSourceId(exchange.messageId);
  const sql = yield* SqlClient.SqlClient;
  const sourceId = SourceId.make(`main-reply:${exchange.messageId}`);
  const existing = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present FROM exodus_source_refs WHERE source_id = ${sourceId} LIMIT 1
  `;
  if (existing.length > 0) return sourceId;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
      author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      ${sourceId}, ${exchange.projectId === null ? "bot_private" : "project"},
      ${exchange.projectId ?? botId}, 'thread_message', ${exchange.threadId}, ${exchange.messageId},
      'bot', ${botId}, 1, ${mainMessageDigest(exchange.text)}, 'committed', ${exchange.completedAt}
    )
  `;
  return sourceId;
});

const readVerifiedBody = Effect.fn("SegmentHandoff.readBody")(function* (source: SourceRef) {
  if (source.locator.kind !== "thread_message" || source.publicationStatus !== "committed") {
    return undefined;
  }
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly text: string;
    readonly role: string;
    readonly status: string | null;
  }>`
    SELECT json_extract(m.payload_json, '$.text') AS text, m.role, b.status
    FROM orchestration_v2_projection_messages AS m
    LEFT JOIN exodus_execution_bindings AS b ON b.thread_id = m.thread_id
    WHERE m.thread_id = ${source.locator.threadId} AND m.message_id = ${source.locator.messageId}
      AND m.streaming = 0 AND json_type(m.payload_json, '$.text') = 'text'
      AND length(json_extract(m.payload_json, '$.text')) BETWEEN 1 AND 12000
  `;
  if (row === undefined || (row.role === "assistant" && row.status !== "valid")) return undefined;
  return source.digest === mainMessageDigest(row.text) ? row.text : undefined;
});

// Authorization records project dependencies. Previewing candidates must not make them replay dependencies.
const previewSource = Effect.fn("SegmentHandoff.previewSource")(function* (
  caller: ExecutionCallerContext,
  authorization: Authorization,
  source: SourceRevisionRef,
  derivedFromBot = false,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      authorizePinnedSource(caller, authorization, source, true, derivedFromBot).pipe(
        Effect.flatMap((preview) => Effect.fail({ _tag: "preview_rollback", preview } as const)),
      ),
    )
    .pipe(Effect.catchTags({ preview_rollback: ({ preview }) => Effect.succeed(preview) }));
});

const previewOriginBinding = Effect.fn("SegmentHandoff.previewOriginBinding")(function* (
  caller: ExecutionCallerContext,
  authorization: Authorization,
  bindingId: ExecutionCallerContext["bindingId"],
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      authorizeSummaryOriginBinding(caller, authorization, bindingId).pipe(
        Effect.flatMap((preview) => Effect.fail({ _tag: "preview_rollback", preview } as const)),
      ),
    )
    .pipe(Effect.catchTags({ preview_rollback: ({ preview }) => Effect.succeed(preview) }));
});

export const selectSegmentHandoffInTx = Effect.fn("SegmentHandoff.select")(function* (input: {
  readonly caller: ExecutionCallerContext;
  readonly source: ExecutionCallerContext;
  readonly authorization: Authorization;
  readonly after?: string;
  readonly includeRecent: boolean;
  readonly compactionId?: CompactionId | null;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
}) {
  const { caller, source, authorization } = input;
  const sql = yield* SqlClient.SqlClient;
  const excluded: HandoffExcludedSource[] = [];
  const records =
    input.compactionId === null
      ? []
      : yield* readCompactionRecordsByBinding(
          sql,
          caller.conversationId,
          input.after === undefined ? source.bindingId : undefined,
        );
  let summaryDroppedReason: string | null = null;
  let compaction: HandoffSelection["compaction"] = null;
  let constituentSources: HandoffSelection["plan"]["constituentSources"] = [];
  for (const record of records) {
    if (input.compactionId !== undefined && input.compactionId !== record.compactionId) continue;
    if (
      input.after !== undefined &&
      (record.bindingId === caller.bindingId || record.createdAt <= input.after)
    )
      continue;
    if (record.constituentSources.length === 0 || record.summaryText.trim() === "") {
      summaryDroppedReason ??= "unverified_handoff_source";
      continue;
    }
    const originStatus = yield* previewOriginBinding(caller, authorization, record.bindingId);
    if (originStatus !== "ok") {
      summaryDroppedReason ??= originStatus;
      continue;
    }
    const pinned = [];
    for (const source of record.constituentSources) {
      const live = yield* previewSource(caller, authorization, source, true);
      if (typeof live === "string") {
        excluded.push({ source, reason: live });
        summaryDroppedReason ??= live;
      } else {
        pinned.push(pinSource(live));
      }
    }
    if (pinned.length !== record.constituentSources.length) continue;
    compaction = record;
    constituentSources = pinned;
    break;
  }
  const exchanges = input.includeRecent
    ? yield* recentExchanges({
        caller,
        source,
        ...(input.after === undefined ? {} : { after: input.after }),
        ...(compaction !== null
          ? {
              covered: { bindingId: compaction.bindingId, through: compaction.coveredRunOrdinalTo },
            }
          : {}),
      })
    : [];
  const authorizedExchanges = [];
  for (const exchange of exchanges) {
    const sourceId = yield* exchangeSource(caller.botId, exchange);
    const candidate = yield* lookupFormalSource(sourceId);
    if (candidate === undefined || candidate.digest !== mainMessageDigest(exchange.text)) continue;
    const live = yield* previewSource(caller, authorization, candidate);
    if (typeof live === "string") {
      excluded.push({ source: { sourceId, revision: candidate.revision }, reason: live });
    } else {
      authorizedExchanges.push({ ...exchange, source: live });
    }
  }
  const recent = selectHandoffExchanges(authorizedExchanges);
  const references: HandoffReference[] = recent.map(({ source }) => ({
    ...pinSource(source),
    category: "handoff_exchange",
  }));
  for (const source of input.explicitSources ?? []) {
    const live = yield* previewSource(caller, authorization, source);
    if (typeof live === "string" || (yield* readVerifiedBody(live)) === undefined) {
      excluded.push({ source, reason: typeof live === "string" ? live : "source_unavailable" });
    } else {
      references.push({ ...pinSource(live), category: "explicit_reference" });
    }
  }
  const selection: HandoffSelection = {
    compaction,
    plan: { constituentSources, references },
    excluded,
    summaryDroppedReason,
  };
  return { ...selection, recentTurnCount: new Set(recent.map(({ runId }) => runId)).size };
});

export const prepareSegmentHandoffDelivery = Effect.fn("SegmentHandoff.prepareDelivery")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  admission: Pick<ExecutionSnapshot, "snapshotId" | "createdAt">,
) {
  const sql = yield* SqlClient.SqlClient;
  const references: ContextReferenceMaterial[] = [];
  const handoffs: PreparedHandoff[] = [];
  for (const { record, plan } of yield* readHandoffIntents(caller.bindingId, runId, admission)) {
    const { handoffId } = record;
    const excluded = [...(plan?.initialExclusions ?? record.excludedSources)];
    let summaryDroppedReason =
      plan?.initialSummaryDroppedReason ??
      (plan === undefined ? record.summaryDroppedReason : null);
    if (record.compactionId !== null) {
      const compaction = yield* readCompactionRecordByIdInTx(sql, record.compactionId);
      if (
        compaction !== undefined &&
        compaction.conversationId === caller.conversationId &&
        plan !== undefined &&
        compaction.constituentSources.length === plan.constituentSources.length &&
        compaction.constituentSources.every(
          (source, index) =>
            source.sourceId === plan.constituentSources[index]?.sourceId &&
            source.revision === plan.constituentSources[index]?.revision,
        )
      ) {
        references.push({
          handoffId,
          category: "handoff_summary",
          author: { kind: "system" },
          text: compaction.summaryText,
          constituentSources: plan.constituentSources,
          summaryOriginBindingId: compaction.bindingId,
        });
      } else {
        summaryDroppedReason = "unverified_handoff_source";
      }
    }
    for (const planned of plan?.references ?? []) {
      const source = yield* lookupFormalSource(planned.sourceId);
      const reason =
        source === undefined
          ? "source_unavailable"
          : source.deletedAt !== null
            ? "deleted"
            : source.revision !== planned.revision
              ? "revision_mismatch"
              : source.digest !== planned.digest
                ? "digest_mismatch"
                : undefined;
      const text =
        source === undefined || reason !== undefined ? undefined : yield* readVerifiedBody(source);
      if (source === undefined || text === undefined) {
        excluded.push({
          source: { sourceId: planned.sourceId, revision: planned.revision },
          reason: reason ?? "source_unavailable",
        });
      } else {
        references.push({ handoffId, category: planned.category, text, source });
      }
    }
    handoffs.push({ record, plan, excluded, summaryDroppedReason });
  }
  return { references, handoffs };
});
