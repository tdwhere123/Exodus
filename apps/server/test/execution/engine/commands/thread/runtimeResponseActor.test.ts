import { assert, it } from "@effect/vitest";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2RuntimeRequest,
} from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  PositiveInt,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  RuntimeRequestActor,
  RuntimeRequestBotActor,
} from "../../../../../src/execution/binding/executionDispatch.ts";
import { resolveRuntimeResponseActor } from "../../../../../src/execution/engine/commands/thread/runtimeResponseActor.ts";
import * as SqlitePersistence from "../../../../../src/platform/sqlite/Sqlite.ts";

const threadId = ThreadId.make("worker-thread");
const runId = RunId.make("worker-run");
const caller: ExecutionCallerContext = {
  kind: "bot_main",
  botId: BotId.make("bot"),
  bindingId: BindingId.make("origin"),
  conversationId: ConversationId.make("conversation"),
  projectId: null,
  threadId: ThreadId.make("parent-thread"),
  generation: PositiveInt.make(1),
};
const command = {
  type: "runtime-request.respond" as const,
  commandId: CommandId.make("answer"),
  threadId,
  requestId: RuntimeRequestId.make("question"),
  answers: { q: "answer" },
};
// Product authority must not read parent subagents or require projected child lineage.
const thread = { id: threadId, lineage: { parentThreadId: null } } as OrchestrationV2AppThread;
const request = {
  kind: "user_input",
  responseCapability: { type: "live" },
} as OrchestrationV2RuntimeRequest;

it.effect(
  "answers from the current frozen Worker run and denies stale, revoked and unrelated actors without a subagent projection",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO exodus_bots
      (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES ('bot', 'Bot', 'green', 'active', 1, 'now', 'now')`;
      yield* sql`INSERT INTO exodus_conversations
      (conversation_id, kind, bot_id, version, created_at, updated_at)
      VALUES ('conversation', 'main', 'bot', 1, 'now', 'now')`;
      yield* sql`INSERT INTO exodus_execution_bindings
      (binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at)
      VALUES ('origin', 'conversation', 'bot', 'bot_main', 1, '/tmp', 'parent-thread', 'valid', 1, 'now', 'now'),
        ('worker', 'conversation', 'bot', 'ephemeral_worker', 1, '/tmp', ${threadId}, 'valid', 1, 'now', 'now')`;
      yield* sql`INSERT INTO exodus_threads (thread_id, payload_json)
      VALUES ('parent-thread', json_object(
        'id', 'parent-thread', 'projectId', 'project', 'title', 'Parent',
        'runtimeMode', 'full-access', 'interactionMode', 'default',
        'createdAt', '2026-11-01T00:00:00.000Z', 'updatedAt', '2026-11-01T00:00:00.000Z'
      )), (${threadId}, json_object(
        'id', ${threadId}, 'projectId', 'project', 'title', 'Worker',
        'runtimeMode', 'full-access', 'interactionMode', 'default',
        'createdAt', '2026-11-01T00:00:00.000Z', 'updatedAt', '2026-11-01T00:00:00.000Z'
      ))`;
      yield* sql`INSERT INTO exodus_work_items
      (work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
        origin_initiator_kind, origin_initiator_bot_id, origin_audience_json, responsible_bot_id,
        status, version, created_at, updated_at)
      VALUES ('work', 'goal', 'done', 'conversation', 'origin', 'bot', 'bot', '{}', 'bot', 'running', 1, 'now', 'now')`;
      yield* sql`INSERT INTO exodus_work_attempts
      (attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
        run_id, execution_snapshot_id, phase, version, created_at, updated_at)
      VALUES ('attempt', 'work', 1, 'worker', ${threadId}, 'idle_standalone', NULL, 'frozen', 'accepted', 1, 'now', 'now')`;
      yield* sql`UPDATE exodus_work_items SET current_attempt_id = 'attempt' WHERE work_item_id = 'work'`;
      yield* sql`INSERT INTO exodus_execution_snapshots (snapshot_id, run_id, snapshot_json)
      VALUES ('frozen', ${runId}, '{"snapshotId":"frozen","bindingId":"worker","bindingGeneration":1,"t3ThreadId":"worker-thread","projectId":null}')`;
      yield* sql`INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${runId}, ${threadId}, 1, 'pi', 'waiting', 'now', '{}')`;

      yield* sql`UPDATE exodus_work_attempts SET run_id = ${runId} WHERE attempt_id = 'attempt'`;
      const resolve = (sourceRun: RunId | undefined = runId, bot = caller) =>
        resolveRuntimeResponseActor({} as never, thread, sourceRun, command, request).pipe(
          Effect.provideService(RuntimeRequestActor, "agent"),
          Effect.provideService(RuntimeRequestBotActor, bot),
        );
      const denied = (effect: ReturnType<typeof resolve>) =>
        effect.pipe(
          Effect.exit,
          Effect.map((exit) => assert.isTrue(Exit.isFailure(exit))),
        );
      assert.deepEqual(yield* resolve(), { kind: "bot", botId: caller.botId });
      yield* denied(
        resolveRuntimeResponseActor({} as never, thread, undefined, command, request).pipe(
          Effect.provideService(RuntimeRequestActor, "agent"),
          Effect.provideService(RuntimeRequestBotActor, caller),
        ),
      );
      yield* denied(resolve(RunId.make("unrelated")));
      yield* denied(resolve(runId, { ...caller, generation: PositiveInt.make(2) }));
      yield* denied(resolve(runId, { ...caller, bindingId: BindingId.make("other") }));
      yield* sql`UPDATE exodus_work_items SET current_attempt_id = NULL WHERE work_item_id = 'work'`;
      yield* denied(resolve());
      yield* sql`UPDATE exodus_work_items SET current_attempt_id = 'attempt' WHERE work_item_id = 'work'`;
      yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'revoked' WHERE binding_id = 'worker'`;
      yield* denied(resolve());
      yield* sql`UPDATE exodus_execution_bindings SET status = 'valid', invalidation_reason = NULL, generation = 2 WHERE binding_id = 'worker'`;
      yield* denied(resolve());
      yield* sql`UPDATE exodus_execution_bindings SET generation = 1 WHERE binding_id = 'worker'`;
      yield* sql`UPDATE exodus_execution_snapshots SET snapshot_json = json_set(snapshot_json, '$.bindingGeneration', 2) WHERE snapshot_id = 'frozen'`;
      yield* denied(resolve());
      yield* sql`UPDATE exodus_execution_snapshots SET snapshot_json = json_set(snapshot_json, '$.bindingGeneration', 1) WHERE snapshot_id = 'frozen'`;
      yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'revoked' WHERE binding_id = 'origin'`;
      yield* denied(resolve());
      yield* sql`UPDATE exodus_execution_bindings SET status = 'valid', invalidation_reason = NULL WHERE binding_id = 'origin'`;
      yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = 'bot'`;
      yield* denied(resolve());
      yield* sql`UPDATE exodus_bots SET lifecycle = 'active' WHERE bot_id = 'bot'`;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = 'target' WHERE binding_id = 'worker'`;
      yield* sql`UPDATE exodus_work_items SET project_id = 'target' WHERE work_item_id = 'work'`;
      yield* sql`UPDATE exodus_execution_snapshots SET snapshot_json = json_set(snapshot_json, '$.projectId', 'target') WHERE snapshot_id = 'frozen'`;
      yield* denied(resolve());
      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, revision, created_at, updated_at)
      VALUES ('bot', 'target', 'active', 1, 'now', 'now')`;
      assert.deepEqual(yield* resolve(), { kind: "bot", botId: caller.botId });
      yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked' WHERE bot_id = 'bot' AND project_id = 'target'`;
      yield* denied(resolve());
      yield* sql`UPDATE exodus_bot_project_grants SET status = 'active' WHERE bot_id = 'bot' AND project_id = 'target'`;

      yield* sql`INSERT INTO exodus_execution_snapshots (snapshot_id, run_id, snapshot_json)
      SELECT 'worker-response:frozen:answer', 'continuation', json_set(snapshot_json, '$.snapshotId', 'worker-response:frozen:answer')
      FROM exodus_execution_snapshots WHERE snapshot_id = 'frozen'`;
      yield* sql`INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('continuation', ${threadId}, 2, 'pi', 'waiting', 'now', '{"userMessageId":"async-answer:previous"}')`;
      yield* denied(resolve(RunId.make("continuation")));
      yield* sql`INSERT INTO exodus_runtime_interactions (runtime_request_id, thread_id, node_id, run_id, kind, status, created_at, payload_json)
        VALUES ('previous', ${threadId}, 'node', ${runId}, 'user_input', 'resolved', 'now', '{}')`;
      yield* denied(resolve(RunId.make("continuation")));
      yield* sql`INSERT INTO exodus_command_receipts (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
        VALUES ('answer', 'thread', ${threadId}, 'runtime-request.respond', 'now', 0, 'accepted', NULL)`;
      assert.deepEqual(yield* resolve(RunId.make("continuation")), {
        kind: "bot",
        botId: caller.botId,
      });
      yield* sql`UPDATE exodus_execution_snapshots SET run_id = 'different-run' WHERE snapshot_id = 'frozen'`;
      yield* denied(resolve());
      yield* sql`UPDATE exodus_execution_snapshots SET run_id = ${runId} WHERE snapshot_id = 'frozen'`;
      yield* sql`UPDATE exodus_work_attempts SET phase = 'result_committed', terminal_outcome = 'completed' WHERE attempt_id = 'attempt'`;
      yield* denied(resolve());

      // Revocation keeps the human-only policy; it cannot turn a Worker into an ordinary delegate.
      assert.deepEqual(
        yield* resolveRuntimeResponseActor({} as never, thread, runId, command, request),
        { kind: "user" },
      );
      yield* denied(
        resolveRuntimeResponseActor(
          {} as never,
          thread,
          runId,
          { ...command, decision: "accept" },
          { ...request, kind: "command" },
        ).pipe(
          Effect.provideService(RuntimeRequestActor, "agent"),
          Effect.provideService(RuntimeRequestBotActor, caller),
        ),
      );
    }).pipe(Effect.provide(Layer.provide(SqlitePersistence.layerMemory, Layer.empty))),
);

it.effect(
  "preserves provider-native questions and the human-only obligation of legacy non-waking delegates",
  () =>
    Effect.gen(function* () {
      const child = {
        ...thread,
        lineage: { parentThreadId: caller.threadId },
        forkedFrom: null,
      } as OrchestrationV2AppThread;
      const resolve = (
        origin: "app_owned" | "provider_native",
        completionWake: "never" | "always",
      ) =>
        resolveRuntimeResponseActor(
          {
            getThreadRecords: () =>
              Effect.succeed({
                runs: [{ id: runId, delegatedTaskId: "task" }],
                subagents: [{ id: "task", childThreadId: threadId, origin, completionWake }],
              }),
          } as never,
          child,
          runId,
          command,
          request,
        ).pipe(Effect.provideService(RuntimeRequestActor, "agent"));
      assert.isUndefined(yield* resolve("provider_native", "never"));
      assert.isUndefined(yield* resolve("app_owned", "always"));
      assert.isTrue(Exit.isFailure(yield* Effect.exit(resolve("app_owned", "never"))));
    }),
);
