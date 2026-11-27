import {
  SourceId,
  type MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import type {
  CompactionId,
  CompactionRecord,
  HandoffExcludedSource,
} from "@exodus/contracts/conversation";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ExecutionSnapshot } from "@exodus/contracts/execution";
import type { SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  readCompactionRecordByIdInTx,
  readCompactionRecordsByBinding,
} from "../chapter/chapterStore.ts";
import type { ContextReferenceMaterial } from "../../execution/context/contextMaterial.ts";
import { authorizePinnedSource, authorizeSummaryOriginBinding } from "../../execution/context/dynamicContext.ts";
import { readObservationEventBody } from "../../observation/truth/observationSourceReader.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { mainMessageDigest, mainMessageSourceId } from "../../source/reader/mainMessageSources.ts";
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

const MAX_VERIFIED_REFERENCE_CHARS = 12_000;

type VerifiedBodyPage =
  | { readonly kind: "page"; readonly text: string; readonly hasMore: boolean }
  | { readonly kind: "not_found" }
  | { readonly kind: "source_unreadable" }
  | { readonly kind: "revision_mismatch" }
  | { readonly kind: "digest_mismatch" }
  | { readonly kind: "internal_fault" };

const readThreadMessageBodyPage = Effect.fn("SegmentHandoff.readThreadMessagePage")(function* (
  sql: SqlClient.SqlClient,
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
): Effect.fn.Return<VerifiedBodyPage> {
  if (source.locator.kind !== "thread_message" || source.publicationStatus !== "committed") {
    return { kind: "not_found" } as const;
  }
  const rows = yield* Effect.result(sql<{
    readonly text: string | null;
    readonly textType: string;
    readonly streaming: number;
  }>`
    SELECT json_extract(m.payload_json, '$.text') AS text,
           json_type(m.payload_json, '$.text') AS textType,
           m.streaming AS streaming
    FROM orchestration_v2_projection_messages AS m
    JOIN exodus_execution_bindings AS b ON b.thread_id = m.thread_id AND b.status = 'valid'
    WHERE m.thread_id = ${source.locator.threadId} AND m.message_id = ${source.locator.messageId}
  `);
  if (Result.isFailure(rows)) return { kind: "internal_fault" } as const;
  const row = rows.success[0];
  if (row === undefined) {
    return { kind: "not_found" } as const;
  }
  if (
    row.streaming !== 0 ||
    row.textType !== "text" ||
    row.text === null ||
    row.text.length === 0 ||
    row.text.length > MAX_VERIFIED_REFERENCE_CHARS
  ) {
    return { kind: "source_unreadable" } as const;
  }
  if (source.digest !== mainMessageDigest(row.text)) {
    return { kind: "digest_mismatch" } as const;
  }
  return {
    kind: "page",
    text: row.text.slice(range.offset, range.offset + range.limit),
    hasMore: range.offset + range.limit < row.text.length,
  } as const;
});

const readRoomMessageBodyPage = Effect.fn("SegmentHandoff.readRoomMessagePage")(function* (
  sql: SqlClient.SqlClient,
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
): Effect.fn.Return<VerifiedBodyPage> {
  if (source.locator.kind !== "room_message" || source.publicationStatus !== "committed") {
    return { kind: "not_found" } as const;
  }
  const rows = yield* Effect.result(sql<{
    readonly bodyText: string;
    readonly revision: number;
    readonly publicationStatus: string;
  }>`
    SELECT body_text AS bodyText, revision, publication_status AS publicationStatus
    FROM exodus_room_messages
    WHERE room_id = ${source.locator.roomId}
      AND message_id = ${source.locator.messageId}
    LIMIT 1
  `);
  if (Result.isFailure(rows)) return { kind: "internal_fault" } as const;
  const row = rows.success[0];
  if (row === undefined) return { kind: "not_found" } as const;
  if (
    row.publicationStatus !== "committed" ||
    row.bodyText.length === 0 ||
    row.bodyText.length > MAX_VERIFIED_REFERENCE_CHARS
  ) {
    return { kind: "source_unreadable" } as const;
  }
  if (row.revision !== source.revision) {
    return { kind: "revision_mismatch" } as const;
  }
  if (mainMessageDigest(row.bodyText) !== source.digest) {
    return { kind: "digest_mismatch" } as const;
  }
  return {
    kind: "page",
    text: row.bodyText.slice(range.offset, range.offset + range.limit),
    hasMore: range.offset + range.limit < row.bodyText.length,
  } as const;
});

const readProjectFileBodyPage = Effect.fn("SegmentHandoff.readProjectFilePage")(function* (
  sql: SqlClient.SqlClient,
  fsOpt: Option.Option<FileSystem.FileSystem>,
  pathOpt: Option.Option<Path.Path>,
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
): Effect.fn.Return<VerifiedBodyPage> {
  if (source.locator.kind !== "project_file" || source.publicationStatus !== "committed") {
    return { kind: "not_found" } as const;
  }
  if (Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
    return { kind: "source_unreadable" } as const;
  }
  const projects = yield* Effect.result(sql<{ readonly workspaceRoot: string }>`
    SELECT workspace_root AS workspaceRoot
    FROM projection_projects
    WHERE project_id = ${source.locator.projectId}
    LIMIT 1
  `);
  if (Result.isFailure(projects)) return { kind: "internal_fault" } as const;
  const project = projects.success[0];
  if (project === undefined) return { kind: "not_found" } as const;
  const path = pathOpt.value;
  const fs = fsOpt.value;
  const root = path.resolve(project.workspaceRoot);
  const candidate = path.resolve(root, source.locator.path);
  const relative = path.relative(root, candidate);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    return { kind: "not_found" } as const;
  }
  const readResult = yield* Effect.result(fs.readFileString(candidate));
  if (Result.isFailure(readResult)) {
    const error = readResult.failure as { readonly reason?: { readonly _tag?: string } };
    return error.reason?._tag === "NotFound"
      ? ({ kind: "not_found" } as const)
      : ({ kind: "source_unreadable" } as const);
  }
  const text = readResult.success;
  if (text.length === 0 || text.length > MAX_VERIFIED_REFERENCE_CHARS) {
    return { kind: "source_unreadable" } as const;
  }
  if (mainMessageDigest(text) !== source.digest) {
    return { kind: "digest_mismatch" } as const;
  }
  return {
    kind: "page",
    text: text.slice(range.offset, range.offset + range.limit),
    hasMore: range.offset + range.limit < text.length,
  } as const;
});

const readFormalSourceBodyPage = Effect.fn("SegmentHandoff.readFormalBodyPage")(function* (
  sql: SqlClient.SqlClient,
  fsOpt: Option.Option<FileSystem.FileSystem>,
  pathOpt: Option.Option<Path.Path>,
  source: SourceRef,
  range: { readonly offset: number; readonly limit: number },
): Effect.fn.Return<VerifiedBodyPage> {
  if (source.publicationStatus !== "committed") return { kind: "not_found" } as const;
  switch (source.locator.kind) {
    case "thread_message":
      return yield* readThreadMessageBodyPage(sql, source, range);
    case "room_message":
      return yield* readRoomMessageBodyPage(sql, source, range);
    case "project_file":
      return yield* readProjectFileBodyPage(sql, fsOpt, pathOpt, source, range);
    case "environment_event": {
      const eventPage = yield* Effect.result(
        readObservationEventBody(source, range).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        ),
      );
      if (Result.isFailure(eventPage)) return { kind: "internal_fault" } as const;
      return eventPage.success;
    }
    case "work_artifact":
      return { kind: "not_found" } as const;
    case "automation_report": {
      if (source.publicationStatus !== "committed") return { kind: "not_found" } as const;
      const rows = yield* Effect.result(sql<{
        readonly bodyMarkdown: string;
        readonly sourceRevision: number;
      }>`
        SELECT body_markdown AS bodyMarkdown, source_revision AS sourceRevision
        FROM exodus_automation_reports
        WHERE source_id = ${source.sourceId}
          AND rule_id = ${source.locator.ruleId}
          AND report_id = ${source.locator.reportId}
        LIMIT 1
      `);
      if (Result.isFailure(rows)) return { kind: "internal_fault" } as const;
      const row = rows.success[0];
      if (row === undefined) return { kind: "not_found" } as const;
      if (row.bodyMarkdown.length === 0 || row.bodyMarkdown.length > MAX_VERIFIED_REFERENCE_CHARS) {
        return { kind: "source_unreadable" } as const;
      }
      if (row.sourceRevision !== source.revision) return { kind: "revision_mismatch" } as const;
      if (mainMessageDigest(row.bodyMarkdown) !== source.digest) {
        return { kind: "digest_mismatch" } as const;
      }
      return {
        kind: "page",
        text: row.bodyMarkdown.slice(range.offset, range.offset + range.limit),
        hasMore: range.offset + range.limit < row.bodyMarkdown.length,
      } as const;
    }
  }
});

const readVerifiedBody = Effect.fn("SegmentHandoff.readBody")(function* (source: SourceRef) {
  const sql = yield* SqlClient.SqlClient;
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const page = yield* readFormalSourceBodyPage(sql, fsOpt, pathOpt, source, {
    offset: 0,
    limit: MAX_VERIFIED_REFERENCE_CHARS,
  });
  if (page.kind === "page" && !page.hasMore) {
    return { ok: true as const, text: page.text };
  }
  return {
    ok: false as const,
    reason:
      page.kind === "page" || page.kind === "source_unreadable"
        ? ("source_unreadable" as const)
        : page.kind === "not_found"
          ? ("source_unavailable" as const)
          : page.kind,
  };
});

// Authorization records project dependencies. Previewing candidates must not make them replay dependencies.
const previewSource = Effect.fn("SegmentHandoff.previewSource")(function* (
  caller: ExecutionCallerContext,
  authorization: Authorization,
  source: SourceRevisionRef,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      authorizePinnedSource(caller, authorization, source, true).pipe(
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
      const live = yield* previewSource(caller, authorization, source);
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
    if (typeof live === "string") {
      excluded.push({ source, reason: live });
    } else {
      const body = yield* readVerifiedBody(live);
      if (!body.ok) {
        excluded.push({ source, reason: body.reason });
      } else {
        references.push({ ...pinSource(live), category: "explicit_reference" });
      }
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

const readAuthorizedFormalSource = Effect.fn("SegmentHandoff.readAuthorizedFormalSource")(
  function* (
    sql: SqlClient.SqlClient,
    caller: ExecutionCallerContext,
    authorization: Authorization,
    fsOpt: Option.Option<FileSystem.FileSystem>,
    pathOpt: Option.Option<Path.Path>,
    planned: SourceRevisionRef & { readonly digest?: string },
  ) {
    const lookupResult = yield* Effect.result(
      lookupFormalSource(planned.sourceId).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    );
    if (Result.isFailure(lookupResult)) {
      return { ok: false as const, reason: "internal_fault" as const };
    }
    const live = lookupResult.success;
    if (live === undefined) {
      return { ok: false as const, reason: "source_unavailable" as const };
    }
    if (live.deletedAt !== null) {
      return { ok: false as const, reason: "deleted" as const, live };
    }
    if (live.revision !== planned.revision) {
      return { ok: false as const, reason: "revision_mismatch" as const, live };
    }
    if (planned.digest !== undefined && live.digest !== planned.digest) {
      return { ok: false as const, reason: "digest_mismatch" as const, live };
    }

    type PreviewResult =
      | { readonly ok: true; readonly text: string; readonly source: SourceRef }
      | {
          readonly ok: false;
          readonly reason: string;
          readonly authDenied?: true;
          readonly live: SourceRef;
        };

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const authorized = yield* authorizePinnedSource(
            caller,
            authorization,
            planned,
            true,
          ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          if (typeof authorized === "string") {
            const preview: PreviewResult = {
              ok: false,
              reason: authorized,
              authDenied: true,
              live,
            };
            return yield* Effect.fail({ _tag: "preview_rollback", preview } as const);
          }
          const page = yield* readFormalSourceBodyPage(sql, fsOpt, pathOpt, authorized, {
            offset: 0,
            limit: MAX_VERIFIED_REFERENCE_CHARS,
          });
          const preview: PreviewResult =
            page.kind === "page" && !page.hasMore
              ? { ok: true, text: page.text, source: authorized }
              : {
                  ok: false,
                  reason:
                    page.kind === "page" || page.kind === "source_unreadable"
                      ? "source_unreadable"
                      : page.kind === "not_found"
                        ? "source_unavailable"
                        : page.kind,
                  live: authorized,
                };
          return yield* Effect.fail({ _tag: "preview_rollback", preview } as const);
        }),
      )
      .pipe(
        Effect.catchTags({
          preview_rollback: ({ preview }) => Effect.succeed(preview),
        }),
        Effect.catch((cause) =>
          Effect.logWarning("SegmentHandoff authorized formal source read failed", {
            sourceId: planned.sourceId,
            revision: planned.revision,
            cause,
          }).pipe(
            Effect.as({
              ok: false as const,
              reason: "internal_fault" as const,
              live,
            }),
          ),
        ),
      );
  },
);

const verifyForkCrossConversationCompaction = Effect.fn("SegmentHandoff.verifyForkCompaction")(
  function* (
    sql: SqlClient.SqlClient,
    caller: ExecutionCallerContext,
    authorization: Authorization,
    record: PreparedHandoff["record"],
    plan: NonNullable<PreparedHandoff["plan"]>,
    compaction: CompactionRecord,
  ) {
    if (
      caller.kind !== "bot_fork" ||
      record.reason !== "fork_summary_continuation" ||
      record.sourceBindingId !== compaction.bindingId ||
      compaction.constituentSources.length === 0 ||
      compaction.summaryText.trim() === ""
    ) {
      return false;
    }
    const [forkRow] = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present
    FROM exodus_forks
    WHERE fork_conversation_id = ${caller.conversationId}
      AND origin_conversation_id = ${compaction.conversationId}
      AND binding_id = ${caller.bindingId}
      AND bot_id = ${caller.botId}
      AND project_id IS ${caller.projectId}
      AND mode = 'summary_continuation'
      AND status = 'active'
      AND handoff_id = ${record.handoffId}
    LIMIT 1
  `;
    if (forkRow === undefined) return false;

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          let allowed = true;
          if (caller.projectId !== null) {
            const targetDecision = yield* authorization.authorizeProjectAccess(
              caller,
              caller.projectId,
            );
            if (targetDecision.decision !== "allow") allowed = false;
          }
          if (allowed) {
            const originStatus = yield* authorizeSummaryOriginBinding(
              caller,
              authorization,
              compaction.bindingId,
            ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
            if (originStatus !== "ok") allowed = false;
          }
          if (allowed) {
            for (const source of plan.constituentSources) {
              const live = yield* authorizePinnedSource(caller, authorization, source, true).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
              );
              if (typeof live === "string") {
                allowed = false;
                break;
              }
            }
          }
          return yield* Effect.fail({ _tag: "preview_rollback", allowed } as const);
        }),
      )
      .pipe(
        Effect.catchTags({
          preview_rollback: ({ allowed }) => Effect.succeed(allowed),
        }),
        Effect.orElseSucceed(() => false),
      );
  },
);

export const prepareSegmentHandoffDelivery = Effect.fn("SegmentHandoff.prepareDelivery")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  admission: Pick<ExecutionSnapshot, "snapshotId" | "createdAt"> & {
    readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const authorization = yield* SourceAuthorization;
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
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
      const constituentMatch =
        compaction !== undefined &&
        plan !== undefined &&
        compaction.constituentSources.length === plan.constituentSources.length &&
        compaction.constituentSources.every(
          (source, index) =>
            source.sourceId === plan.constituentSources[index]?.sourceId &&
            source.revision === plan.constituentSources[index]?.revision,
        );
      const authorizedCompaction =
        compaction !== undefined &&
        plan !== undefined &&
        constituentMatch &&
        (compaction.conversationId === caller.conversationId ||
          (yield* verifyForkCrossConversationCompaction(
            sql,
            caller,
            authorization,
            record,
            plan,
            compaction,
          )));
      if (authorizedCompaction) {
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
      const readResult = yield* readAuthorizedFormalSource(
        sql,
        caller,
        authorization,
        fsOpt,
        pathOpt,
        planned,
      );
      if (readResult.ok) {
        references.push({
          handoffId,
          category: planned.category,
          text: readResult.text,
          source: readResult.source,
        });
      } else {
        excluded.push({
          source: { sourceId: planned.sourceId, revision: planned.revision },
          reason: readResult.reason,
        });
      }
    }
    handoffs.push({ record, plan, excluded, summaryDroppedReason });
  }
  for (const explicit of admission.explicitSources ?? []) {
    const readResult = yield* readAuthorizedFormalSource(
      sql,
      caller,
      authorization,
      fsOpt,
      pathOpt,
      explicit,
    );
    if (readResult.ok) {
      references.push({
        category: "explicit_reference",
        text: readResult.text,
        source: readResult.source,
      });
    } else if (
      "live" in readResult &&
      (readResult.reason === "deleted" ||
        readResult.reason === "revision_mismatch" ||
        ("authDenied" in readResult && readResult.authDenied === true))
    ) {
      references.push({
        category: "explicit_reference",
        text: "",
        source: { ...readResult.live, revision: explicit.revision },
      });
    }
  }
  return { references, handoffs };
});
