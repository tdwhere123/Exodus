import { CreateBotsToolName, ListBotModelsToolName } from "@exodus/contracts/bot";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  type BindingId,
  type BotId,
  type ConversationId,
  type MessageId,
  PositiveInt,
  type ProjectId,
  type RequestId,
  type ThreadId,
  type SourceId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { authorizeProjectScopeReadOnlyInTx } from "../../access/disclosure/historySourceAuthorization.ts";
import { mainMessageSourceId } from "../../source/reader/mainMessageSources.ts";
import {
  readAuthorizedHumanMessage,
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../source/reader/personaAccess.ts";

const denied = { _tag: "permission_denied" as const };
const fault = { _tag: "internal_fault" as const };

export const encodeBatchIdList = Schema.encodeOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

export const requireBatchExecutionCaller = Effect.fn("ExodusBotBatch.requireExecutionCaller")(
  function* (
    authorization: SourceAuthorization["Service"],
    credential: ToolExecutionCredential,
    toolName: typeof CreateBotsToolName | typeof ListBotModelsToolName = CreateBotsToolName,
  ) {
    const caller = yield* readToolExecutionCaller(authorization, credential, toolName);
    if (caller === undefined) return yield* Effect.fail(denied);
    return caller;
  },
);

const requireMainBotBinding = Effect.fn("ExodusBotBatch.requireMainBinding")(function* (
  caller: ExecutionCallerContext,
) {
  if (caller.kind === "ephemeral_worker") return yield* Effect.fail(denied);
  const sql = yield* SqlClient.SqlClient;
  const [live] = yield* sql<{
    readonly bindingId: string;
    readonly conversationId: string;
    readonly botId: string;
    readonly kind: string;
    readonly generation: number;
    readonly projectId: string | null;
    readonly threadId: string;
    readonly status: string;
    readonly lifecycle: string;
    readonly isMain: number;
    readonly deletionBarrierAt: string | null;
  }>`
    SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
           b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
           b.status, bot.lifecycle, bot.is_main AS isMain, bot.deletion_barrier_at AS deletionBarrierAt
    FROM exodus_execution_bindings AS b
    JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
    WHERE b.binding_id = ${caller.bindingId}
  `;
  const valid =
    live !== undefined &&
    live.status === "valid" &&
    live.kind !== "ephemeral_worker" &&
    live.kind === caller.kind &&
    live.generation === caller.generation &&
    live.botId === caller.botId &&
    live.conversationId === caller.conversationId &&
    live.projectId === caller.projectId &&
    live.threadId === caller.threadId &&
    live.lifecycle === "active" &&
    live.deletionBarrierAt === null &&
    live.isMain === 1;
  if (!valid) return yield* Effect.fail(denied);
});

export const authorizeBotModelCatalog = Effect.fn("ExodusBotBatch.authorizeModelCatalog")(
  function* (authorization: SourceAuthorization["Service"], credential: ToolExecutionCredential) {
    const caller = yield* requireBatchExecutionCaller(
      authorization,
      credential,
      ListBotModelsToolName,
    );
    if (caller.kind !== "bot_main") return yield* Effect.fail(denied);
    yield* requireMainBotBinding(caller);
  },
);

export const authorizeBatchCreateCaller = Effect.fn("ExodusBotBatch.authorizeCaller")(function* (
  caller: ExecutionCallerContext,
  sourceRef: SourceId | null | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
) {
  if (authorization === undefined || sourceRef == null) {
    return yield* Effect.fail(denied);
  }
  yield* requireMainBotBinding(caller);
  const source = yield* readAuthorizedHumanMessage(authorization, caller, sourceRef).pipe(
    Effect.mapError(() => fault),
  );
  if (source === undefined) return yield* Effect.fail(denied);
});

export const MAX_BATCH_RESULTS_PER_WINDOW = 16;
export const MAX_ITEMS_PER_BATCH_RESULT = 64;

type BotBatchResultScope =
  | { readonly conversationId: ConversationId; readonly messageIds: readonly MessageId[] }
  | { readonly batchRequestId: RequestId };

interface EligibleBatchRow {
  readonly batchRequestId: RequestId;
  readonly bindingId: BindingId;
  readonly botId: BotId;
  readonly conversationId: ConversationId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly generation: number;
  readonly environmentId: string;
  readonly sourceId: SourceId;
  readonly messageId: MessageId;
  readonly batchCreatedAt: string;
  readonly sourceUpdatedAt: string;
}

export const readEligibleBotBatchResultsInTx = Effect.fn("ExodusBotBatch.eligibleResults")(
  function* (scope: BotBatchResultScope) {
    if ("messageIds" in scope && scope.messageIds.length === 0) return [];
    const sql = yield* SqlClient.SqlClient;
    let target;
    if ("batchRequestId" in scope) {
      target = sql`batch.batch_request_id = ${scope.batchRequestId}`;
    } else {
      const ids = Option.getOrUndefined(encodeBatchIdList(scope.messageIds));
      if (ids === undefined) return [];
      target = sql`binding.conversation_id = ${scope.conversationId}
         AND source.native_id IN (SELECT value FROM json_each(${ids}))`;
    }
    const candidates = yield* sql<EligibleBatchRow>`
      SELECT batch.batch_request_id AS batchRequestId, batch.created_at AS batchCreatedAt,
             binding.binding_id AS bindingId, binding.bot_id AS botId,
             binding.conversation_id AS conversationId, binding.thread_id AS threadId,
             binding.project_id AS projectId, binding.generation AS generation,
             binding.environment_id AS environmentId, source.source_id AS sourceId,
             message.message_id AS messageId, source.updated_at AS sourceUpdatedAt
      FROM exodus_bot_batches AS batch
      JOIN exodus_execution_bindings AS binding ON binding.binding_id = batch.initiator_binding_id
      JOIN exodus_current_bindings AS current ON current.binding_id = binding.binding_id
        AND current.conversation_id = binding.conversation_id AND current.bot_id = binding.bot_id
        AND current.binding_kind = 'bot_main'
      JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
        AND bot.lifecycle = 'active' AND bot.is_main = 1 AND bot.deletion_barrier_at IS NULL
      JOIN exodus_source_refs AS source ON source.source_id = batch.source_ref
        AND (
          (binding.project_id IS NULL AND source.owner_kind = 'bot_private' AND source.owner_id = binding.bot_id)
          OR (binding.project_id IS NOT NULL AND source.owner_kind = 'project' AND source.owner_id = binding.project_id)
        )
        AND source.author_kind = 'user' AND source.publication_status = 'committed'
        AND source.deleted_at IS NULL AND source.native_kind = 'thread_message'
        AND julianday(source.updated_at) < julianday(batch.created_at)
        AND source.native_scope_id = binding.thread_id
        AND json_extract(source.metadata_json, '$.location') IS NULL
      JOIN orchestration_v2_projection_messages AS message ON message.message_id = source.native_id
        AND message.thread_id = binding.thread_id AND message.role = 'user' AND message.streaming = 0
        AND json_extract(message.payload_json, '$.createdBy') = 'user'
        AND json_extract(message.payload_json, '$.scheduledTaskId') IS NULL
        AND json_extract(message.payload_json, '$.senderThreadId') IS NULL
        AND json_extract(message.payload_json, '$.linkedSender') IS NULL
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = binding.thread_id
        AND thread.deleted_at IS NULL
      WHERE batch.initiator_kind = 'bot' AND batch.initiator_bot_id = binding.bot_id
        AND binding.kind = 'bot_main' AND binding.status = 'valid' AND ${target}
      ORDER BY batch.created_at DESC, batch.batch_request_id
      LIMIT ${MAX_BATCH_RESULTS_PER_WINDOW}
    `;

    // A native timeline read can only have one active bot_main binding.
    const projectAccessByBinding = new Map<BindingId, boolean>();
    const authorized: EligibleBatchRow[] = [];
    for (const candidate of candidates) {
      if (
        candidate.generation < 1 ||
        candidate.sourceId !== mainMessageSourceId(candidate.messageId) ||
        !(Date.parse(candidate.sourceUpdatedAt) < Date.parse(candidate.batchCreatedAt))
      )
        continue;
      if (candidate.projectId === null) {
        if (candidate.environmentId !== "local") continue;
      } else {
        let allowed = projectAccessByBinding.get(candidate.bindingId);
        if (allowed === undefined) {
          const caller: ExecutionCallerContext = {
            botId: candidate.botId,
            conversationId: candidate.conversationId,
            bindingId: candidate.bindingId,
            threadId: candidate.threadId,
            projectId: candidate.projectId,
            generation: PositiveInt.make(candidate.generation),
            kind: "bot_main",
          };
          allowed =
            (yield* authorizeProjectScopeReadOnlyInTx(caller, candidate.projectId)).decision ===
            "allow";
          projectAccessByBinding.set(candidate.bindingId, allowed);
        }
        if (!allowed) continue;
      }
      authorized.push(candidate);
    }
    return authorized;
  },
);
