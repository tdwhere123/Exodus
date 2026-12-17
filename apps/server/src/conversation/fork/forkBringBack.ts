// @effect-diagnostics-next-line nodeBuiltinImport:off -- Hash passive citation text synchronously at commit.
import * as NodeCrypto from "node:crypto";
import {
  EventId,
  MessageId,
  TurnItemId,
  BindingId,
  SourceId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import type { CommandEnvelope, CommandError } from "@exodus/contracts/protocol/command";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  ForkBringBackConclusionCommand,
  ForkBringBackConclusionPayload,
  type ForkBringBackRecord,
  type ForkProjection,
} from "@exodus/contracts/conversation";
import type { SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import type { TurnItemPositionStoreV2 } from "../../execution/engine/journal/TurnItemPositionStore.ts";
import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { authorizePinnedSource } from "../../execution/context/dynamicContext.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";
import {
  type ForkBindingRow,
  readFailedNativeForkTransferInTx,
  readForkAndBindingInTx,
  readOriginBindingInTx,
  readOriginConversationMetaInTx,
} from "./forkStore.ts";

const decodePayload = Schema.decodeUnknownEffect(ForkBringBackConclusionPayload);

const targetInvalidated = { _tag: "target_invalidated" } as const;
const permissionDenied = { _tag: "permission_denied" } as const;
const internalFault = { _tag: "internal_fault" } as const;

type WritePreconditionError = Extract<
  CommandError,
  {
    readonly _tag: "target_invalidated" | "permission_denied" | "internal_fault";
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
  positions: TurnItemPositionStoreV2["Service"],
  input: {
    readonly bringBackId: string;
    readonly fork: ForkProjection;
    readonly targetBinding: ForkBindingRow;
    readonly citedSource: SourceRevisionRef;
    readonly createdSourceId: SourceId;
    readonly summaryText: string;
    readonly at: DateTime.Utc;
  },
) {
  const noticeMessageId = MessageId.make(`bring-back-msg:${input.bringBackId}`);
  const turnItemId = TurnItemId.make(`bring-back-item:${input.bringBackId}`);
  const ownerKind = input.targetBinding.projectId === null ? "bot_private" : "project";
  const ownerId: BotId | string = input.targetBinding.projectId ?? input.fork.botId;
  const now = DateTime.formatIso(input.at);

  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      ${input.createdSourceId}, ${ownerKind}, ${ownerId}, 'thread_message',
      ${input.targetBinding.threadId}, ${noticeMessageId}, 'system', NULL, 1,
      ${sha256Hex(input.summaryText)}, 'committed', ${now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_fork_bring_backs (
      bring_back_id, fork_conversation_id, target_conversation_id, target_binding_id,
      cited_source_id, cited_source_revision, summary_text, created_source_id, created_at
    ) VALUES (
      ${input.bringBackId}, ${input.fork.forkConversationId}, ${input.targetBinding.conversationId},
      ${input.targetBinding.bindingId}, ${input.citedSource.sourceId}, ${input.citedSource.revision},
      ${input.summaryText}, ${input.createdSourceId}, ${now}
    )
  `;
  const threadId = input.targetBinding.threadId;
  const [head] = yield* sql<{ readonly ordinal: number | null }>`
    SELECT MAX(ordinal) AS ordinal FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
  `;
  // Place the notice after the existing Run items while keeping it independent of any Run.
  const ordinal = yield* positions.allocate({
    threadId,
    turnItemId,
    runId: null,
    ...(head?.ordinal == null ? {} : { runOrdinal: head.ordinal }),
  });
  return [
    {
      id: EventId.make(`fork-citation-message:${input.bringBackId}`),
      threadId,
      occurredAt: input.at,
      type: "message.updated",
      payload: {
        id: noticeMessageId,
        threadId,
        runId: null,
        nodeId: null,
        role: "system",
        createdBy: "system",
        creationSource: "server",
        text: input.summaryText,
        attachments: [],
        streaming: false,
        createdAt: input.at,
        updatedAt: input.at,
      },
    },
    {
      id: EventId.make(`fork-citation-notice:${input.bringBackId}`),
      threadId,
      occurredAt: input.at,
      type: "turn-item.updated",
      payload: {
        id: turnItemId,
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: input.fork.title,
        startedAt: input.at,
        completedAt: input.at,
        updatedAt: input.at,
        type: "system_notice",
        forkConclusion: true,
        message: input.summaryText,
        level: "info",
      },
    },
  ] satisfies ReadonlyArray<OrchestrationV2DomainEvent>;
});

export const writeBringBackConclusionInTx = Effect.fn("ExodusForkBringBack.writeConclusionInTx")(
  function* (
    envelope: CommandEnvelope<typeof ForkBringBackConclusionCommand>,
    authorization: SourceAuthorization["Service"],
    positions: TurnItemPositionStoreV2["Service"],
  ) {
    const payload = yield* decodePayload(envelope.payload).pipe(
      Effect.mapError(() => targetInvalidated),
    );
    const sql = yield* SqlClient.SqlClient;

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

    const at = yield* DateTime.now;
    const bringBackId = `bring-back-${uuidV4Unsafe()}`;
    const createdSourceId = SourceId.make(`fork-bring-back:${bringBackId}`);
    const summaryText =
      payload.note?.trim() ||
      `Conclusion referenced from fork "${forkContext.fork.title}" (${payload.citedSource.sourceId} rev ${payload.citedSource.revision}).`;

    const agentEvents = yield* appendPassiveOriginCitationInTx(sql, positions, {
      bringBackId,
      fork: forkContext.fork,
      targetBinding,
      citedSource: payload.citedSource,
      createdSourceId,
      summaryText,
      at,
    }).pipe(Effect.mapError(() => internalFault));

    const record: ForkBringBackRecord = {
      bringBackId,
      forkConversationId: forkContext.fork.forkConversationId,
      targetConversationId: targetBinding.conversationId,
      targetBindingId: targetBinding.bindingId,
      citedSource: payload.citedSource,
      summaryText,
      createdSourceId,
      createdAt: DateTime.formatIso(at),
    };
    return {
      value: {
        kind: "brought_back" as const,
        record,
        zeroWake: true as const,
      },
      changes: [] as const,
      agentEvents,
      effects: [] as const,
    };
  },
);
