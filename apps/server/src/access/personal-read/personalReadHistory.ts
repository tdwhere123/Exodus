import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { BindingId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerEnvironment } from "../../platform/identity/ServerEnvironmentTag.ts";

export const mayReplayPersonalReadBindingInTx = Effect.fn("PersonalReadHistory.binding")(function* (
  caller: ExecutionCallerContext | undefined,
  origin: BindingId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [dep] =
    yield* sql`SELECT 1 FROM exodus_binding_personal_read_dependencies WHERE binding_id=${origin} LIMIT 1`;
  if (!dep) return true;
  if (
    !caller ||
    caller.kind !== "bot_main" ||
    caller.projectId !== null ||
    caller.bindingId !== origin
  ) {
    return false;
  }
  const env = yield* Effect.serviceOption(ServerEnvironment);
  if (Option.isNone(env)) return false;
  const environmentId = yield* env.value.getEnvironmentId;
  const [live] = yield* sql`SELECT 1 FROM exodus_execution_bindings b
    JOIN exodus_current_bindings c ON c.binding_id=b.binding_id AND c.conversation_id=b.conversation_id
    JOIN exodus_bots bot ON bot.bot_id=b.bot_id
    WHERE b.binding_id=${origin} AND b.bot_id=${caller.botId} AND b.generation=${caller.generation}
      AND b.thread_id=${caller.threadId} AND b.kind='bot_main' AND b.project_id IS NULL
      AND b.environment_id='local' AND b.status='valid'
      AND bot.lifecycle='active' AND bot.deletion_barrier_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM exodus_binding_personal_read_dependencies d
        LEFT JOIN exodus_personal_read_folders p ON p.scope_id=d.scope_id
        WHERE d.binding_id=b.binding_id AND (p.scope_id IS NULL OR p.bot_id<>b.bot_id
          OR p.environment_id<>${environmentId} OR p.status<>'active' OR p.revision<>d.scope_revision)
      )`;
  return !!live;
});

export const mayReplayPersonalReadThreadInTx = Effect.fn("PersonalReadHistory.thread")(function* (
  caller: ExecutionCallerContext,
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const origins = yield* sql<{ bindingId: BindingId }>`
    SELECT DISTINCT b.binding_id AS bindingId FROM exodus_execution_bindings b
    JOIN exodus_binding_personal_read_dependencies d ON d.binding_id=b.binding_id
    WHERE b.thread_id=${threadId}`;
  for (const origin of origins) {
    if (!(yield* mayReplayPersonalReadBindingInTx(caller, origin.bindingId))) return false;
  }
  return true;
});
