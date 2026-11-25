import type { ExecutionCallerContext, SourceId } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";

const denied = { _tag: "permission_denied" as const };
const fault = { _tag: "internal_fault" as const };

const authorizeCallerReadFallback = Effect.fn("ExodusBotBatch.authorizeSourceFallback")(function* (
  caller: ExecutionCallerContext,
  source: NonNullable<Effect.Success<ReturnType<typeof lookupFormalSource>>>,
) {
  const sql = yield* SqlClient.SqlClient;
  switch (source.owner.kind) {
    case "bot_private":
      return caller.kind !== "room_member" && caller.botId === source.owner.botId;
    case "project": {
      if (caller.kind !== "bot_main" && caller.projectId !== source.owner.projectId) return false;
      const [grant] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_bot_project_grants
        WHERE bot_id = ${caller.botId} AND project_id = ${source.owner.projectId}
      `;
      return grant?.status === "active";
    }
    case "room": {
      if (caller.kind !== "room_member") return false;
      const [conv] = yield* sql<{ readonly roomId: string | null }>`
        SELECT room_id AS roomId FROM exodus_conversations
        WHERE conversation_id = ${caller.conversationId}
      `;
      return conv?.roomId === source.owner.roomId;
    }
    case "restricted_work":
      return false;
  }
});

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

export const authorizeBatchCreateCaller = Effect.fn("ExodusBotBatch.authorizeCaller")(function* (
  caller: ExecutionCallerContext,
  sourceRef: SourceId | null | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
) {
  yield* requireMainBotBinding(caller);
  if (sourceRef === undefined || sourceRef === null) return yield* Effect.fail(denied);
  const source = yield* lookupFormalSource(sourceRef).pipe(Effect.mapError(() => fault));
  if (
    source === undefined ||
    source.deletedAt !== null ||
    source.author.kind !== "user" ||
    source.publicationStatus !== "committed" ||
    source.locator.kind !== "thread_message"
  ) {
    return yield* Effect.fail(denied);
  }
  const sql = yield* SqlClient.SqlClient;
  const [message] = yield* sql<{ readonly message_id: string }>`
    SELECT message.message_id
    FROM orchestration_v2_projection_messages AS message
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = message.thread_id
    WHERE message.thread_id = ${source.locator.threadId}
      AND message.message_id = ${source.locator.messageId}
      AND message.role = 'user'
      AND json_extract(message.payload_json, '$.createdBy') = 'user'
      AND json_extract(message.payload_json, '$.scheduledTaskId') IS NULL
      AND json_extract(message.payload_json, '$.senderThreadId') IS NULL
      AND json_extract(message.payload_json, '$.linkedSender') IS NULL
      AND thread.deleted_at IS NULL
  `;
  if (message === undefined) return yield* Effect.fail(denied);
  const canRead =
    authorization !== undefined
      ? (yield* authorization.authorizeSourceRead(caller, source)).decision === "allow"
      : yield* authorizeCallerReadFallback(caller, source);
  if (!canRead) return yield* Effect.fail(denied);
});
