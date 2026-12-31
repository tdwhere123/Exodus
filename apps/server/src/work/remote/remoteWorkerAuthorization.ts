import type { BotId } from "@exodus/contracts/protocol/identity";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  LOCAL_TARGET_ENVIRONMENT,
  hostGrantAllows,
  type WorkAttempt,
  type WorkOrigin,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { readWorkerOrigin } from "../attempt/workAdmission.ts";
import { staleRoomWorkOrigin } from "../../access/disclosure/roomSourceAuthorization.ts";
import {
  environmentIsRegistered,
  readGrants,
} from "../../access/project-grants/remoteHostGrantLookup.ts";

export {
  environmentIsRegistered,
  readGrants,
} from "../../access/project-grants/remoteHostGrantLookup.ts";

export const readRemoteWorkerOrigin = Effect.fn("RemoteWorker.readOrigin")(function* (
  origin: WorkOrigin,
) {
  const binding = yield* readWorkerOrigin(origin).pipe(
    Effect.catchTags({
      target_invalidated: () => Effect.undefined,
      permission_denied: () => Effect.undefined,
    }),
  );
  if (origin.initiator.kind === "bot" && binding?.botId !== origin.initiator.botId) return;
  return binding;
});

export const isRemoteWorkerQuestionOrigin = Effect.fn("RemoteWorker.isQuestionOrigin")(function* (
  attempt: WorkAttempt,
  caller: ExecutionCallerContext,
) {
  if (!attempt.targetEnvironmentId || attempt.targetEnvironmentId === LOCAL_TARGET_ENVIRONMENT)
    return false;
  const sql = yield* SqlClient.SqlClient;
  const [authorized] = yield* sql<{ responsibleBotId: BotId }>`
    SELECT work.responsible_bot_id AS responsibleBotId
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.current_attempt_id = attempt.attempt_id
      AND work.work_item_id = attempt.work_item_id
    JOIN exodus_execution_bindings worker ON worker.binding_id = attempt.binding_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    JOIN exodus_bots bot ON bot.bot_id = origin.bot_id
    JOIN exodus_bots responsible ON responsible.bot_id = worker.bot_id
    JOIN exodus_threads parent ON parent.thread_id = origin.thread_id
    WHERE attempt.attempt_id = ${attempt.attemptId}
      AND attempt.version = ${attempt.version}
      AND attempt.child_thread_id = ${attempt.childThreadId}
      AND worker.thread_id = attempt.child_thread_id
      AND worker.kind = 'ephemeral_worker' AND worker.status = 'valid'
      AND worker.bot_id = work.responsible_bot_id
      AND worker.environment_id = attempt.target_environment_id
      AND worker.project_id IS attempt.remote_project_id
      AND work.origin_initiator_kind = 'bot' AND work.origin_initiator_bot_id = ${caller.botId}
      AND work.status IN ('open', 'running', 'waiting') AND attempt.phase <> 'result_committed'
      AND origin.bot_id = ${caller.botId} AND origin.thread_id = ${caller.threadId}
      AND origin.binding_id = ${caller.bindingId} AND origin.generation = ${caller.generation}
      AND origin.conversation_id = ${caller.conversationId} AND origin.project_id IS ${caller.projectId}
      AND origin.kind = ${caller.kind} AND origin.kind <> 'ephemeral_worker' AND origin.status = 'valid'
      AND NOT EXISTS (${staleRoomWorkOrigin(sql, sql`origin.binding_id`)})
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
      AND responsible.lifecycle = 'active' AND responsible.deletion_barrier_at IS NULL
      AND parent.archived_at IS NULL AND parent.deleted_at IS NULL
  `;
  if (!authorized) return false;
  const grants = yield* readRemoteWorkerGrants(
    attempt,
    authorized.responsibleBotId,
    attempt.targetEnvironmentId,
    "dispatch",
  );
  return grants.length > 0;
});

export const readRemoteWorkerGrants = Effect.fn("RemoteWorker.readGrantsForAttempt")(function* (
  attempt: WorkAttempt,
  botId: BotId,
  environmentId: string,
  capability: "read" | "dispatch",
) {
  if (!(yield* environmentIsRegistered(environmentId))) return [];
  const grants = yield* readGrants(botId);
  return grants.filter((grant) =>
    hostGrantAllows([grant], botId, environmentId, attempt.remoteProjectId ?? null, capability),
  );
});

// Reissuing a grant cannot authorize an earlier response, deferred notice or diff.
export const hasFrozenRemoteWorkerGrant = Effect.fn("RemoteWorker.hasFrozenGrant")(function* (
  attempt: WorkAttempt,
  botId: BotId,
  environmentId: string,
  capability: "read" | "dispatch",
  frozen: readonly { readonly projectId: string | null; readonly revision: number }[],
) {
  const sql = yield* SqlClient.SqlClient;
  const [worker] = yield* sql`
    SELECT 1 FROM exodus_execution_bindings
    WHERE binding_id = ${attempt.bindingId} AND bot_id = ${botId}
      AND environment_id = ${environmentId} AND project_id IS ${attempt.remoteProjectId ?? null}
      AND kind = 'ephemeral_worker' AND status = 'valid'
  `;
  if (!worker) return false;
  const current = yield* readRemoteWorkerGrants(attempt, botId, environmentId, capability);
  return current.some((grant) =>
    frozen.some(
      (prior) => prior.projectId === grant.projectId && prior.revision === grant.revision,
    ),
  );
});
