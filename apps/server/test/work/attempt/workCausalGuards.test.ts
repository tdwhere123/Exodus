import { expect, it } from "@effect/vitest";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  ConversationId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  checkWorkerWakeBudget,
  MAX_COMPLETION_WAKES_PER_CAUSAL_ROOT,
  MAX_WORKER_CAUSAL_DEPTH,
  MAX_WORKER_CAUSAL_FAN_OUT,
  readParentWorkerCausality,
  readWorkerFanOut,
} from "../../../src/execution/binding/workerCausality.ts";
import { invalidateWorkerBindingInTx } from "../../../src/work/attempt/workAdmission.ts";
import { reserveWorkerCausalityInTx } from "../../../src/work/attempt/workCausalGuards.ts";
import {
  appendRetryAttemptInTx,
  attachAttemptRunIdInTx,
  cancelWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import {
  insertBinding,
  insertBot,
  insertConversation,
} from "../../access/session/Authorization.testkit.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const now = "2026-11-25T00:00:00.000Z";
const botId = BotId.make("test-causal-bot");
const conversationId = ConversationId.make("test-causal-conversation");
const bindingId = BindingId.make("test-causal-main");
const threadId = ThreadId.make("test-causal-thread");
const root = RunId.make("test-causal-root");
const origin = {
  conversationId,
  bindingId,
  messageId: null,
  initiator: { kind: "bot", botId },
  audience: { kind: "bot_private", botId },
} as const;

const setup = Effect.fn("WorkerCausalityTest.setup")(function* () {
  yield* runMigrations();
  yield* insertBot(botId);
  yield* insertConversation(conversationId, "main", botId, null);
  yield* insertBinding({
    bindingId,
    conversationId,
    botId,
    kind: "bot_main",
    projectId: null,
    threadId,
  });
});

const seedAttempt = Effect.fn("WorkerCausalityTest.seedAttempt")(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  const childBinding = BindingId.make(`binding-${id}`);
  const childThreadId = ThreadId.make(`thread-${id}`);
  const snapshotId = ExecutionSnapshotId.make(`snapshot-${id}`);
  yield* insertBinding({
    bindingId: childBinding,
    conversationId,
    botId,
    kind: "ephemeral_worker",
    projectId: null,
    threadId: childThreadId,
  });
  yield* sql`
    INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
    VALUES (${snapshotId}, json_object(
      'snapshotId', ${snapshotId}, 'bindingId', ${childBinding}, 'bindingGeneration', 1,
      't3ThreadId', ${childThreadId}))
  `;
  return {
    bindingId: childBinding,
    childThreadId,
    executionSnapshotId: snapshotId,
    attemptId: WorkAttemptId.make(`attempt-${id}`),
    delegatedTaskId: null,
    now,
  };
});

const create = Effect.fn("WorkerCausalityTest.create")(function* (id: string, parentRunId = root) {
  const sql = yield* SqlClient.SqlClient;
  const attempt = yield* seedAttempt(id);
  return yield* sql.withTransaction(
    createWorkItemWithInitialAttemptInTx({
      workItemId: WorkItemId.make(`work-${id}`),
      title: null,
      goal: "Do work",
      completionCondition: "Report",
      origin,
      responsibleBotId: botId,
      projectId: null,
      ...attempt,
      launchMode: "parent_run_delegation",
      parentRunId,
    }),
  );
});

it.effect("inherits root and depth from the actual parent wake and stops at the depth bound", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* setup();
    const first = yield* create("first");
    expect(
      (yield* reserveWorkerCausalityInTx(first.workItem, first.attempt, now)).value,
    ).toBeUndefined();
    const wakeRun = RunId.make("parent-wake");
    yield* sql`
      UPDATE exodus_execution_snapshots
      SET snapshot_json = json_set(snapshot_json,
        '$.workerCausality.depth', ${MAX_WORKER_CAUSAL_DEPTH},
        '$.workerCausality.roots[0].depth', ${MAX_WORKER_CAUSAL_DEPTH})
      WHERE snapshot_id = ${first.attempt.executionSnapshotId}
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
      VALUES ('first-worker', ${threadId}, ${root}, 'root', 'pi', ${first.attempt.childThreadId},
        'app_owned', 'completed', ${now}, '{"completionWake":"always"}')
    `;
    yield* sql`
      INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
      VALUES ('wake-snapshot', json_object('snapshotId', 'wake-snapshot', 'bindingId', ${bindingId},
        'bindingGeneration', 1, 't3ThreadId', ${threadId}), ${wakeRun})
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${wakeRun}, ${threadId}, 1, 'pi', 'completed', ${now}, '{"userMessageId":"wake-message"}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('wake-message', ${threadId}, ${wakeRun}, 'user', 0, ${now}, ${now},
        '{"delegatedCompletion":{"taskIds":["first-worker"]}}')
    `;
    expect(yield* readParentWorkerCausality(wakeRun)).toEqual([
      { rootId: root, depth: MAX_WORKER_CAUSAL_DEPTH },
    ]);
    const child = yield* create("recursive", wakeRun);
    expect((yield* reserveWorkerCausalityInTx(child.workItem, child.attempt, now)).value).toContain(
      "depth",
    );
  }).pipe(Effect.provide(sqlite)),
);

it.effect("preserves a Bot Worker's causal reservation across a standalone retry", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* setup();
    const first = yield* create("initial");
    expect(
      (yield* reserveWorkerCausalityInTx(first.workItem, first.attempt, now)).value,
    ).toBeUndefined();
    yield* sql.withTransaction(
      recordAttemptTerminalInTx({
        attemptId: first.attempt.attemptId,
        outcome: "failed",
        result: null,
        now,
      }),
    );
    const prepared = yield* seedAttempt("standalone-retry");
    const retry = yield* sql.withTransaction(
      appendRetryAttemptInTx({
        ...prepared,
        workItemId: first.workItem.workItemId,
        expectedVersion: null,
        launchMode: "idle_standalone",
        parentRunId: null,
      }),
    );
    expect(
      (yield* reserveWorkerCausalityInTx(retry.workItem, retry.attempt, now)).value,
    ).toBeUndefined();
    expect(
      yield* sql`
      SELECT json_extract(snapshot_json, '$.workerCausality.rootId') AS rootId,
        json_extract(snapshot_json, '$.workerCausality.depth') AS depth
      FROM exodus_execution_snapshots WHERE snapshot_id = ${prepared.executionSnapshotId}
    `,
    ).toEqual([{ rootId: root, depth: 1 }]);
    expect(yield* readWorkerFanOut(root)).toBe(1);
  }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "charges a coalesced dispatch to every root and rejects it when a secondary root is full",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* setup();
      const secondary = RunId.make("secondary-root");
      const wakeRun = RunId.make("coalesced-wake");
      const secondaryWorker = yield* create("secondary-only", secondary);
      expect(
        (yield* reserveWorkerCausalityInTx(secondaryWorker.workItem, secondaryWorker.attempt, now))
          .value,
      ).toBeUndefined();
      for (let index = 2; index < MAX_WORKER_CAUSAL_FAN_OUT; index++) {
        const worker = yield* create(`secondary-${index}`, secondary);
        expect(
          (yield* reserveWorkerCausalityInTx(worker.workItem, worker.attempt, now)).value,
        ).toBeUndefined();
      }
      yield* sql`
      INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
      VALUES ('coalesced-snapshot', json_object(
        'snapshotId', 'coalesced-snapshot', 'bindingId', ${bindingId},
        'bindingGeneration', 1, 't3ThreadId', ${threadId},
        'workerWakeRoots', json_array(
          json_object('rootId', ${root}, 'depth', 2),
          json_object('rootId', ${secondary}, 'depth', 1)
        )), ${wakeRun})
    `;
      const child = yield* create("coalesced-child", wakeRun);
      expect(
        (yield* reserveWorkerCausalityInTx(child.workItem, child.attempt, now)).value,
      ).toBeUndefined();
      expect(yield* readWorkerFanOut(root)).toBe(1);
      expect(yield* readWorkerFanOut(secondary)).toBe(MAX_WORKER_CAUSAL_FAN_OUT);
      expect(
        yield* sql`
      SELECT json_extract(snapshot_json, '$.workerCausality.rootId') AS rootId,
        json_array_length(snapshot_json, '$.workerCausality.roots') AS roots
      FROM exodus_execution_snapshots WHERE snapshot_id = ${child.attempt.executionSnapshotId}
    `,
      ).toEqual([{ rootId: root, roots: 2 }]);
      const excess = yield* create("coalesced-excess", wakeRun);
      expect(
        (yield* reserveWorkerCausalityInTx(excess.workItem, excess.attempt, now)).value,
      ).toContain("fan-out");
      yield* sql`
      INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
      VALUES ('secondary-worker', ${threadId}, ${secondary}, 'root', 'pi',
        ${secondaryWorker.attempt.childThreadId}, 'app_owned', 'completed', ${now},
        '{"completionWake":"always"}'),
        ('coalesced-worker', ${threadId}, ${wakeRun}, 'root', 'pi',
        ${child.attempt.childThreadId}, 'app_owned', 'completed', ${now}, '{"completionWake":"always"}')
    `;
      expect(
        yield* checkWorkerWakeBudget(
          threadId,
          "new-coalesced-wake",
          ["coalesced-worker"],
          "completion",
        ),
      ).toEqual({
        allowed: true,
        roots: [
          { rootId: root, depth: 3 },
          { rootId: secondary, depth: 2 },
        ],
      });
      for (let index = 0; index < MAX_COMPLETION_WAKES_PER_CAUSAL_ROOT; index++) {
        yield* sql`
        INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES (${`secondary-wake-${index}`}, ${threadId}, 'user', 0, ${now}, ${now},
          '{"delegatedCompletion":{"taskIds":["secondary-worker"]}}')
      `;
      }
      expect(
        yield* checkWorkerWakeBudget(
          threadId,
          "new-coalesced-wake",
          ["coalesced-worker"],
          "completion",
        ),
      ).toEqual({ allowed: false, reason: "Worker wake exceeded its causal budget." });
    }).pipe(Effect.provide(sqlite)),
);

it.effect("bounds total WorkItems and wake messages within a root", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* setup();
    const first = yield* create("first");
    expect(
      (yield* reserveWorkerCausalityInTx(first.workItem, first.attempt, now)).value,
    ).toBeUndefined();
    for (let index = 1; index < MAX_WORKER_CAUSAL_FAN_OUT; index++) {
      const worker = yield* create(`sibling-${index}`);
      expect(
        (yield* reserveWorkerCausalityInTx(worker.workItem, worker.attempt, now)).value,
      ).toBeUndefined();
    }
    const extra = yield* create("over-budget");
    expect((yield* reserveWorkerCausalityInTx(extra.workItem, extra.attempt, now)).value).toContain(
      "fan-out",
    );
    yield* sql`
      INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
      VALUES ('first-worker', ${threadId}, ${root}, 'root', 'pi', ${first.attempt.childThreadId},
        'app_owned', 'completed', ${now}, '{"completionWake":"always"}')
    `;
    for (let index = 0; index < MAX_COMPLETION_WAKES_PER_CAUSAL_ROOT; index++) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES (${`wake-${index}`}, ${threadId}, 'user', 0, ${now}, ${now},
          '{"delegatedCompletion":{"taskIds":["first-worker"]}}')
      `;
    }
    expect(
      yield* checkWorkerWakeBudget(threadId, "wake-0", ["first-worker"], "completion"),
    ).toEqual({
      allowed: true,
      roots: [{ rootId: root, depth: 1 }],
    });
    expect(
      yield* checkWorkerWakeBudget(threadId, "new-wake", ["first-worker"], "completion"),
    ).toMatchObject({
      reason: "Worker wake exceeded its causal budget.",
    });
  }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "admits only the current native status-only cancellation to its origin completion wake",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* setup();
      const worker = yield* create("cancelled-native");
      yield* reserveWorkerCausalityInTx(worker.workItem, worker.attempt, now);
      const { attempt } = worker;
      const workItemId = worker.workItem.workItemId;
      const taskId = NodeId.make("cancelled-native-task");
      const childRunId = RunId.make("cancelled-child-run");
      yield* sql.withTransaction(
        attachAttemptRunIdInTx({
          attemptId: attempt.attemptId,
          runId: childRunId,
          delegatedTaskId: taskId,
          now,
        }),
      );
      yield* sql`
      UPDATE exodus_execution_snapshots
      SET run_id = ${childRunId}
      WHERE snapshot_id = ${attempt.executionSnapshotId}
    `;
      yield* sql`
      INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider,
          child_thread_id, origin, status, updated_at, payload_json)
      VALUES (${taskId}, ${threadId}, ${root}, 'root', 'pi',
        ${attempt.childThreadId}, 'app_owned', 'running', ${now}, '{"completionWake":"always"}')
    `;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* cancelWorkItemInTx({ workItemId, expectedVersion: null, now });
          yield* invalidateWorkerBindingInTx(attempt.bindingId);
        }),
      );
      const check = (kind: "question" | "completion", terminalCancellationTaskId?: string) =>
        checkWorkerWakeBudget(
          threadId,
          "native-completion",
          [taskId],
          kind,
          terminalCancellationTaskId,
        );
      const allowed = { allowed: true, roots: [{ rootId: root, depth: 1 }] };
      const denied = { allowed: false };

      // A cancellation notice does not mean that the native child has stopped.
      expect(yield* check("completion")).toMatchObject(denied);
      // The coalescing planner has just derived terminal status but has not projected it yet.
      expect(yield* check("completion", taskId)).toEqual(allowed);
      expect(yield* check("question", taskId)).toMatchObject(denied);

      yield* sql`
      UPDATE orchestration_v2_projection_subagents SET status = 'interrupted'
      WHERE subagent_id = ${taskId}
    `;
      expect(yield* check("completion")).toEqual(allowed);
      expect(yield* check("question")).toMatchObject(denied);
      expect(
        yield* checkWorkerWakeBudget(
          ThreadId.make("other-origin"),
          "native-completion",
          [taskId],
          "completion",
        ),
      ).toMatchObject(denied);

      yield* sql`
      UPDATE orchestration_v2_projection_subagents SET completion_delivery_state = 'disposed'
      WHERE subagent_id = ${taskId}
    `;
      expect(yield* check("completion")).toMatchObject(denied);
      yield* sql`
      UPDATE orchestration_v2_projection_subagents SET completion_delivery_state = 'claimed'
      WHERE subagent_id = ${taskId}
    `;
      yield* sql`
      UPDATE exodus_work_items SET current_attempt_id = NULL WHERE work_item_id = ${workItemId}
    `;
      expect(yield* check("completion")).toMatchObject(denied);
      yield* sql`
      UPDATE exodus_work_items SET current_attempt_id = ${attempt.attemptId}
      WHERE work_item_id = ${workItemId}
    `;
      yield* sql`
      UPDATE exodus_execution_bindings SET invalidation_reason = 'project_grant_revoked'
      WHERE binding_id = ${attempt.bindingId}
    `;
      expect(yield* check("completion")).toMatchObject(denied);
      yield* sql`
      UPDATE exodus_execution_bindings SET invalidation_reason = 'cancelled'
      WHERE binding_id = ${attempt.bindingId}
    `;
      const projectId = ProjectId.make("test-causal-project");
      yield* sql`UPDATE exodus_work_items SET project_id = ${projectId} WHERE work_item_id = ${workItemId}`;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = ${projectId} WHERE binding_id = ${attempt.bindingId}`;
      expect(yield* check("completion")).toMatchObject(denied);
      yield* sql`
      INSERT INTO exodus_bot_project_grants
        (bot_id, project_id, status, revision, created_at, updated_at)
      VALUES (${botId}, ${projectId}, 'active', 1, ${now}, ${now})
    `;
      expect(yield* check("completion")).toEqual(allowed);
      yield* sql`
      DELETE FROM exodus_work_deliveries WHERE attempt_id = ${attempt.attemptId}
        AND kind = 'cancelled_notice'
    `;
      expect(yield* check("completion")).toMatchObject(denied);
    }).pipe(Effect.provide(sqlite)),
);
