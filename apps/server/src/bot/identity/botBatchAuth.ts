import { CreateBotsToolName } from "@exodus/contracts/bot";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { SourceId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  readAuthorizedHumanMessage,
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../source/reader/personaAccess.ts";

const denied = { _tag: "permission_denied" as const };
const fault = { _tag: "internal_fault" as const };

export const requireBatchExecutionCaller = Effect.fn("ExodusBotBatch.requireExecutionCaller")(
  function* (authorization: SourceAuthorization["Service"], credential: ToolExecutionCredential) {
    const caller = yield* readToolExecutionCaller(authorization, credential, CreateBotsToolName);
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
