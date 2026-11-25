// @effect-diagnostics-next-line nodeBuiltinImport:off -- Hash passive citation text synchronously at commit.
import * as NodeCrypto from "node:crypto";
import { MessageId, TurnItemId } from "@exodus/contracts";
import {
  BindingId,
  type BotId,
  type CommandEnvelope,
  type CommandError,
  type ExecutionCallerContext,
  ForkBringBackConclusionPayload,
  ForkBringBackConclusionResult,
  type ForkBringBackRecord,
  type ForkProjection,
  SourceId,
  type SourceRef,
  type SourceRevisionRef,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { readBotById } from "../bots/botStore.ts";
import { authorizePinnedSource } from "../context/dynamicContext.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";
import { mainMessageDigest } from "../sources/mainMessageSources.ts";
import {
  type ForkBindingRow,
  readFailedNativeForkTransferInTx,
  readForkAndBindingInTx,
  readOriginBindingInTx,
  readOriginConversationMetaInTx,
} from "./forkStore.ts";

const decodePayload = Schema.decodeUnknownEffect(ForkBringBackConclusionPayload);
const encodeResult = Schema.encodeEffect(ForkBringBackConclusionResult);
const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const targetInvalidated = { _tag: "target_invalidated" } as const;
const permissionDenied = { _tag: "permission_denied" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const internalFault = { _tag: "internal_fault" } as const;

type WritePreconditionError = Extract<
  CommandError,
  {
    readonly _tag:
      | "target_invalidated"
      | "permission_denied"
      | "configuration_unavailable"
      | "internal_fault";
  }
>;

function sha256Hex(text: string): string {
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}

function toCallerContext(binding: ForkBindingRow): ExecutionCallerContext {
  return {
    bindingId: binding.bindingId,
    conversationId: binding.conversationId,
    botId: binding.botId,
    kind: binding.kind,
    generation: binding.generation,
    projectId: binding.projectId,
    threadId: binding.threadId,
  };
}

const previewSourceRead = Effect.fn("ExodusForkBringBack.previewSourceRead")(function* (
  sql: SqlClient.SqlClient,
  caller: ExecutionCallerContext,
  authorization: SourceAuthorization["Service"],
  source: SourceRef,
) {
  return yield* sql
    .withTransaction(
      authorizePinnedSource(caller, authorization, source, true).pipe(
        Effect.flatMap((decision) => Effect.fail({ _tag: "preview_decision", decision } as const)),
      ),
    )
    .pipe(Effect.catchTags({ preview_decision: ({ decision }) => Effect.succeed(decision) }));
});

const resolveTargetOriginBindingInTx = Effect.fn("ExodusForkBringBack.resolveTargetBinding")(
  function* (
    sql: SqlClient.SqlClient,
    fork: ForkProjection,
  ): Effect.fn.Return<ForkBindingRow, WritePreconditionError, SqlClient.SqlClient> {
    const originMeta = yield* readOriginConversationMetaInTx(sql, fork.originConversationId).pipe(
      Effect.mapError(() => internalFault),
    );
    if (originMeta === undefined || originMeta.kind === "room" || originMeta.botId !== fork.botId) {
      return yield* Effect.fail(targetInvalidated);
    }
    const direct = yield* readOriginBindingInTx(
      sql,
      fork.originConversationId,
      fork.originBindingId,
    ).pipe(Effect.mapError(() => internalFault));
    if (direct !== undefined && direct.status === "valid") return direct;

    const [current] = yield* sql<{ readonly bindingId: BindingId }>`
      SELECT b.binding_id AS bindingId
      FROM exodus_current_bindings AS cb
      JOIN exodus_execution_bindings AS b ON b.binding_id = cb.binding_id
      WHERE cb.conversation_id = ${fork.originConversationId}
        AND cb.binding_kind IN ('bot_main', 'bot_fork')
        AND b.status = 'valid'
      LIMIT 1
    `.pipe(Effect.mapError(() => internalFault));
    if (current === undefined) return yield* Effect.fail(targetInvalidated);
    const resolved = yield* readOriginBindingInTx(
      sql,
      fork.originConversationId,
      current.bindingId,
    ).pipe(Effect.mapError(() => internalFault));
    return resolved !== undefined && resolved.status === "valid"
      ? resolved
      : yield* Effect.fail(targetInvalidated);
  },
);

const ensureForkReplySourceInTx = Effect.fn("ExodusForkBringBack.ensureForkReplySource")(
  function* (
    sql: SqlClient.SqlClient,
    forkBinding: ForkBindingRow,
    citedSource: SourceRevisionRef,
  ) {
    const prefix = "main-reply:";
    if (!citedSource.sourceId.startsWith(prefix) || citedSource.revision !== 1) return;
    const messageId = citedSource.sourceId.slice(prefix.length);
    if (messageId.length === 0) return;
    const [reply] = yield* sql<{ readonly text: string; readonly updatedAt: string }>`
      SELECT json_extract(m.payload_json, '$.text') AS text, m.updated_at AS updatedAt
      FROM orchestration_v2_projection_messages AS m
      JOIN orchestration_v2_projection_runs AS r
        ON r.run_id = m.run_id AND r.thread_id = m.thread_id
      WHERE m.thread_id = ${forkBinding.threadId}
        AND m.message_id = ${messageId}
        AND m.role = 'assistant'
        AND m.streaming = 0
        AND r.status = 'completed'
        AND json_type(m.payload_json, '$.text') = 'text'
        AND length(json_extract(m.payload_json, '$.text')) BETWEEN 1 AND 12000
        AND NOT EXISTS (
          SELECT 1 FROM exodus_source_refs AS source
          WHERE source.native_kind = 'thread_message' AND source.native_scope_id = m.thread_id
            AND source.native_id = m.message_id
        )
      LIMIT 1
    `;
    if (reply === undefined) return;
    const ownerKind = forkBinding.projectId === null ? "bot_private" : "project";
    const ownerId = forkBinding.projectId ?? forkBinding.botId;
    yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at
      ) VALUES (
        ${citedSource.sourceId}, ${ownerKind}, ${ownerId}, 'thread_message',
        ${forkBinding.threadId}, ${messageId}, 'bot', ${forkBinding.botId}, 1,
        ${mainMessageDigest(reply.text)}, 'committed', ${reply.updatedAt}
      )
    `;
  },
  Effect.mapError(() => internalFault),
);

const verifyCitedSourceInTx = Effect.fn("ExodusForkBringBack.verifyCitedSource")(function* (
  sql: SqlClient.SqlClient,
  authorization: SourceAuthorization["Service"],
  forkBinding: ForkBindingRow,
  targetBinding: ForkBindingRow,
  citedSource: SourceRevisionRef,
) {
  let formal = yield* lookupFormalSource(citedSource.sourceId).pipe(
    Effect.mapError(() => internalFault),
  );
  if (formal === undefined) {
    yield* ensureForkReplySourceInTx(sql, forkBinding, citedSource);
    formal = yield* lookupFormalSource(citedSource.sourceId).pipe(
      Effect.mapError(() => internalFault),
    );
  }
  if (
    formal === undefined ||
    formal.deletedAt !== null ||
    formal.publicationStatus !== "committed" ||
    formal.revision !== citedSource.revision
  ) {
    return yield* Effect.fail(targetInvalidated);
  }
  if (
    formal.owner.kind === "room" ||
    (formal.locator.kind === "thread_message" && formal.locator.threadId !== forkBinding.threadId)
  ) {
    return yield* Effect.fail(permissionDenied);
  }
  const forkCaller = toCallerContext(forkBinding);
  const forkDecision = yield* previewSourceRead(sql, forkCaller, authorization, formal).pipe(
    Effect.mapError(() => internalFault),
  );
  if (forkDecision === "internal_fault") return yield* Effect.fail(internalFault);
  if (typeof forkDecision === "string") {
    return yield* Effect.fail(permissionDenied);
  }
  const targetCaller = toCallerContext(targetBinding);
  const targetDecision = yield* authorizePinnedSource(targetCaller, authorization, formal, true);
  if (targetDecision === "internal_fault") return yield* Effect.fail(internalFault);
  if (typeof targetDecision === "string") {
    return yield* Effect.fail(permissionDenied);
  }
  return formal;
});

const appendPassiveOriginCitationInTx = Effect.fn(
  "ExodusForkBringBack.appendPassiveOriginCitation",
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly bringBackId: string;
    readonly fork: ForkProjection;
    readonly targetBinding: ForkBindingRow;
    readonly citedSource: SourceRevisionRef;
    readonly createdSourceId: SourceId;
    readonly summaryText: string;
    readonly now: string;
  },
) {
  const noticeMessageId = MessageId.make(`bring-back-msg:${input.bringBackId}`);
  const turnItemId = TurnItemId.make(`bring-back-item:${input.bringBackId}`);
  const ownerKind = input.targetBinding.projectId === null ? "bot_private" : "project";
  const ownerId: BotId | string = input.targetBinding.projectId ?? input.fork.botId;

  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      ${input.createdSourceId}, ${ownerKind}, ${ownerId}, 'thread_message',
      ${input.targetBinding.threadId}, ${noticeMessageId}, 'system', NULL, 1,
      ${sha256Hex(input.summaryText)}, 'committed', ${input.now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_fork_bring_backs (
      bring_back_id, fork_conversation_id, target_conversation_id, target_binding_id,
      cited_source_id, cited_source_revision, summary_text, created_source_id, created_at
    ) VALUES (
      ${input.bringBackId}, ${input.fork.forkConversationId}, ${input.targetBinding.conversationId},
      ${input.targetBinding.bindingId}, ${input.citedSource.sourceId}, ${input.citedSource.revision},
      ${input.summaryText}, ${input.createdSourceId}, ${input.now}
    )
  `;
  const msgPayload = yield* encodeJsonString({
    id: noticeMessageId,
    threadId: input.targetBinding.threadId,
    role: "system",
    text: input.summaryText,
    attachments: [],
    createdAt: input.now,
    updatedAt: input.now,
    citation: {
      forkConversationId: input.fork.forkConversationId,
      citedSource: input.citedSource,
      createdSourceId: input.createdSourceId,
    },
  });
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${noticeMessageId}, ${input.targetBinding.threadId}, NULL, NULL, 'system', 0,
      ${input.now}, ${input.now}, ${msgPayload}
    )
  `;
  const [ordinalRow] = yield* sql<{ readonly nextOrdinal: number }>`
    SELECT COALESCE(MAX(ordinal), 0) + 1 AS nextOrdinal
    FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ${input.targetBinding.threadId}
  `;
  const ordinal = ordinalRow?.nextOrdinal ?? 1;
  const itemPayload = yield* encodeJsonString({
    id: turnItemId,
    threadId: input.targetBinding.threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: input.fork.title,
    startedAt: input.now,
    completedAt: input.now,
    updatedAt: input.now,
    type: "system_notice",
    message: input.summaryText,
    level: "info",
  });
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items (
      turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
      parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
    ) VALUES (
      ${turnItemId}, ${input.targetBinding.threadId}, NULL, NULL, NULL, NULL,
      NULL, ${ordinal}, 'system_notice', 'completed', ${input.now}, ${itemPayload}, 0
    )
  `;
});

export const writeBringBackConclusionInTx = Effect.fn("ExodusForkBringBack.writeConclusionInTx")(
  function* (envelope: CommandEnvelope) {
    const payload = yield* decodePayload(envelope.payload).pipe(
      Effect.mapError(() => targetInvalidated),
    );
    const sql = yield* SqlClient.SqlClient;
    const authorizationOption = yield* Effect.serviceOption(SourceAuthorization);
    if (Option.isNone(authorizationOption)) {
      return yield* Effect.fail(unavailable);
    }
    const authorization = authorizationOption.value;

    const forkContext = yield* readForkAndBindingInTx(sql, payload.forkConversationId).pipe(
      Effect.mapError(() => internalFault),
    );
    if (
      forkContext === undefined ||
      forkContext.fork.status !== "active" ||
      forkContext.binding.status !== "valid" ||
      (forkContext.fork.mode === "native_fork" &&
        (yield* readFailedNativeForkTransferInTx(sql, forkContext.binding.threadId).pipe(
          Effect.mapError(() => internalFault),
        )) !== undefined)
    ) {
      return yield* Effect.fail(targetInvalidated);
    }
    const bot = yield* readBotById(forkContext.fork.botId).pipe(
      Effect.mapError(() => internalFault),
    );
    if (bot === undefined || bot.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
      return yield* Effect.fail(targetInvalidated);
    }
    const targetBinding = yield* resolveTargetOriginBindingInTx(sql, forkContext.fork);
    yield* verifyCitedSourceInTx(
      sql,
      authorization,
      forkContext.binding,
      targetBinding,
      payload.citedSource,
    );

    const now = DateTime.formatIso(yield* DateTime.now);
    const bringBackId = `bring-back-${uuidV4Unsafe()}`;
    const createdSourceId = SourceId.make(`fork-bring-back:${bringBackId}`);
    const summaryText =
      payload.note?.trim() ||
      `Conclusion referenced from fork "${forkContext.fork.title}" (${payload.citedSource.sourceId} rev ${payload.citedSource.revision}).`;

    yield* appendPassiveOriginCitationInTx(sql, {
      bringBackId,
      fork: forkContext.fork,
      targetBinding,
      citedSource: payload.citedSource,
      createdSourceId,
      summaryText,
      now,
    }).pipe(Effect.mapError(() => internalFault));

    const record: ForkBringBackRecord = {
      bringBackId,
      forkConversationId: forkContext.fork.forkConversationId,
      targetConversationId: targetBinding.conversationId,
      targetBindingId: targetBinding.bindingId,
      citedSource: payload.citedSource,
      summaryText,
      createdSourceId,
      createdAt: now,
    };
    const encoded = yield* encodeResult({
      kind: "brought_back",
      record,
      zeroWake: true,
    }).pipe(Effect.mapError(() => internalFault));

    return {
      value: encoded as CommandEnvelope["payload"],
      changes: [],
      effects: [],
    };
  },
);
