import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import {
  workerDelegationCommandId,
  workerSnapshotId,
} from "../../../src/protocol/command/DispatchEffect.ts";
import { SnapshotPersonaVersions } from "../../../src/execution/binding/executionSnapshots.ts";
import { isWorkerQuestionOrigin } from "../../../src/execution/binding/executionDispatch.ts";
import { noPersonaVersions } from "../../../src/execution/context/stableContext.ts";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  Revision,
  RunId,
  SourceId,
  TurnItemId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  WorkReconciler,
  layer as reconcilerLayer,
} from "../../../src/work/attempt/workReconciler.ts";
import { makeWorkerTaskQuery } from "../../../src/work/item/workerTaskQuery.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  listWorkDeliveriesForItemInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import { workerPromptMessageId } from "../../../src/work/result/workCompletion.ts";
import { makeWorkerTaskStatus } from "../../../src/transport/mcp/services/workerTaskStatus.ts";
import * as Events from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as StartupBarriers from "../../../src/execution/recovery/startupBarriers.ts";
import {
  layer,
  seedMainBot,
  seedMountedRoomMember,
  roomCaller,
  roomId,
  seedWorker,
  mainCaller,
  workerCaller,
  grantProject,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import { mockWorkThreadCommands } from "../../testkit/work/workThreadCommands.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";

const now = "2026-11-20T00:00:00.000Z";
const parentRunId = RunId.make("run:task-query-parent");
const childRunId = RunId.make("run:task-query-child");
const attemptId = WorkAttemptId.make("attempt:task-query");
const workItemId = WorkItemId.make("work:task-query");
const taskId = derive.delegatedTaskNode({
  commandId: workerDelegationCommandId(ExecutionSnapshotId.make(`snapshot:${childRunId}`)),
});
const instanceId = ProviderInstanceId.make("pi");
const modelSelection = { instanceId, model: "local/fixture", effort: "off" as const };
const scope = {
  environmentId: EnvironmentId.make("environment:task-query"),
  requestNamespace: "task-query",
  thread: {
    threadId: mainCaller.threadId,
    providerInstanceId: instanceId,
    providerSessionId: "session:task-query",
    execution: {
      runId: parentRunId,
      bindingId: mainCaller.bindingId,
      bindingGeneration: mainCaller.generation,
    },
  },
  client: undefined,
  capabilities: new Set(["orchestration"] as const),
  issuedAt: 1,
};

const workLayer = reconcilerLayer.pipe(
  Layer.provide(Events.layer),
  Layer.provide(StartupBarriers.layer),
  Layer.provide(mockWorkThreadCommands({ dispatch: () => Effect.succeed({} as never) })),
);

const seedFor = Effect.fn("WorkerTaskQueryTest.seed")(function* (caller: typeof mainCaller) {
  yield* seedMainBot();
  if (caller.kind === "room_member") yield* seedMountedRoomMember();
  yield* seedWorker();
  yield* grantProject("grant-task-query");
  yield* seedExecutionRun({
    caller,
    runId: parentRunId,
    ordinal: 1,
    cwd: "/fixture",
    modelSelection,
  }).pipe(
    Effect.provideService(SnapshotPersonaVersions, {
      resolveVersionRefs: () => Effect.succeed(noPersonaVersions),
    }),
  );
  const snapshot = yield* seedExecutionRun({
    runId: childRunId,
    ordinal: 1,
    cwd: "/fixture",
    modelSelection,
    caller: workerCaller,
  });
  const sql = yield* SqlClient.SqlClient;
  const promptId = workerPromptMessageId(attemptId, "parent_run_delegation", snapshot.snapshotId);
  yield* sql`UPDATE exodus_runs SET payload_json = ${JSON.stringify({
    id: childRunId,
    threadId: workerCaller.threadId,
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: promptId,
    rootNodeId: null,
    activeAttemptId: null,
    status: "running",
    requestedAt: now,
    startedAt: now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  })} WHERE run_id = ${childRunId}`;
  yield* createWorkItemWithInitialAttemptInTx({
    workItemId,
    goal: "Read product Worker",
    completionCondition: "A published result",
    attemptId,
    responsibleBotId: mainCaller.botId,
    projectId: mainCaller.projectId,
    origin: {
      conversationId: caller.conversationId,
      bindingId: caller.bindingId,
      messageId: null,
      initiator: { kind: "bot", botId: mainCaller.botId },
      audience:
        caller.kind === "room_member"
          ? { kind: "room", roomId }
          : { kind: "bot_private", botId: caller.botId },
    },
    bindingId: workerCaller.bindingId,
    childThreadId: workerCaller.threadId,
    launchMode: "parent_run_delegation",
    parentRunId,
    delegatedTaskId: taskId,
    executionSnapshotId: snapshot.snapshotId,
    now,
  });
  return snapshot;
});
const seed = seedFor(mainCaller);

const makeStatus = (
  productWorkers: Effect.Success<typeof makeWorkerTaskQuery>,
  acknowledgements: string[],
) =>
  makeWorkerTaskStatus({
    productWorkers,
    threadManagement: {
      getThreadRecords: () => Effect.die("Product status must not read legacy thread records"),
      loadDelegatedTaskView: () => Effect.die("Product status must not read the legacy task view"),
      dispatch: (command) => {
        assert.equal(command.type, "delegated_task.completion-delivery.acknowledge");
        acknowledgements.push(command.commandId);
        return Effect.succeed({} as never);
      },
    },
    callerContext: {
      requireCapability: () => Effect.void,
      loadThreadRecords: () => Effect.die("No legacy task list"),
      loadCallerRecords: () => Effect.die("Use the authorized observing Run"),
    },
    remoteDelegation: { runStatus: () => Effect.die("Local Worker must not forward") },
    loadTasks: () => Effect.die("No legacy subagent projection"),
    requestKey: () => Effect.succeed(`query-ack-${acknowledgements.length}`),
  });

it.effect("does not answer or acknowledge a Worker failure from a detached Room project", () =>
  Effect.gen(function* () {
    yield* seedFor(roomCaller);
    const sql = yield* SqlClient.SqlClient;
    const question = isWorkerQuestionOrigin(workerCaller.threadId, roomCaller, childRunId);
    assert.isTrue(yield* question);
    yield* sql`UPDATE exodus_rooms SET project_id = NULL, revision = 2 WHERE room_id = ${roomId}`;
    assert.isFalse(yield* question);
    yield* recordAttemptTerminalInTx({
      attemptId,
      outcome: "failed",
      result: null,
      failureReason: "Restricted failure",
      now,
    });
    const thread = {
      ...scope.thread,
      threadId: roomCaller.threadId,
      execution: { ...scope.thread.execution, bindingId: roomCaller.bindingId },
    };
    const deliveries = yield* listWorkDeliveriesForItemInTx(workItemId);
    assert.equal(deliveries[0]?.kind, "waiting_notice");
    yield* Effect.gen(function* () {
      const acknowledgements: string[] = [];
      const status = makeStatus(yield* makeWorkerTaskQuery, acknowledgements);
      const denied = yield* status.taskStatus({ ...scope, thread }, taskId).pipe(Effect.flip);
      assert.equal(denied.code, "task_not_found");
      const reconciler = yield* WorkReconciler;
      assert.isNull(
        yield* reconciler.observe(
          { taskId, resultRunId: null, credential: thread },
          yield* SourceAuthorization,
        ),
      );
      assert.isEmpty(acknowledgements);
      assert.deepEqual(yield* listWorkDeliveriesForItemInTx(workItemId), deliveries);
    }).pipe(Effect.provide(workLayer));
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "reads a published failure without legacy projections, observes once, and denies after revocation",
  () =>
    Effect.gen(function* () {
      yield* seed;
      // A confirmed pre-admission failure has no child Run or legacy subagent.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_execution_snapshots SET run_id = NULL WHERE thread_id = ${workerCaller.threadId}`;
      yield* sql`DELETE FROM exodus_runs WHERE run_id = ${childRunId}`;
      yield* recordAttemptTerminalInTx({
        attemptId,
        outcome: "failed",
        result: null,
        failureReason: "Worker admission rejected",
        now,
      });
      yield* Effect.gen(function* () {
        const query = yield* makeWorkerTaskQuery;
        const acknowledgements: string[] = [];
        const status = makeStatus(query, acknowledgements);
        const first = yield* status.taskStatus(scope, taskId);
        assert.equal(first.status, "failed");
        assert.include(first.summary ?? "", "Worker admission rejected");
        const before = yield* listWorkDeliveriesForItemInTx(workItemId);
        assert.equal(before[0]?.observedByRunId, parentRunId);
        const second = yield* status.taskStatus(scope, taskId);
        assert.equal(second.summary, first.summary);
        assert.deepEqual(yield* listWorkDeliveriesForItemInTx(workItemId), before);
        assert.equal(acknowledgements.length, 2);
        yield* revokeProject("revoke-task-query");
        const denied = yield* status.taskStatus(scope, taskId).pipe(Effect.flip);
        assert.equal(denied.code, "task_not_found");
        assert.equal(acknowledgements.length, 2);
      }).pipe(Effect.provide(workLayer));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "keeps reservations queued and never returns an unpublished assistant message or foreign task",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      yield* Effect.gen(function* () {
        const query = yield* makeWorkerTaskQuery;
        const acknowledgements: string[] = [];
        const status = makeStatus(query, acknowledgements);
        yield* sql`INSERT INTO exodus_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('private-unpublished', ${workerCaller.threadId}, ${childRunId}, 'assistant', 0, ${now}, ${now}, '{"text":"UNPUBLISHED-SECRET"}')`;
        const running = yield* status.taskStatus(scope, taskId);
        assert.equal(running.status, "running");
        assert.isNull(running.summary);
        assert.equal(acknowledgements.length, 0);
        assert.deepEqual(yield* listWorkDeliveriesForItemInTx(workItemId), []);
        const foreign = yield* query.read(taskId, {
          ...scope.thread,
          execution: { ...scope.thread.execution, bindingId: workerCaller.bindingId },
        });
        assert.equal(foreign.kind, "denied");
        assert.equal((yield* query.read(NodeId.make("unknown-task"), scope.thread)).kind, "other");
        yield* sql`UPDATE exodus_execution_snapshots SET run_id = NULL WHERE thread_id = ${workerCaller.threadId}`;
        yield* sql`DELETE FROM exodus_runs WHERE run_id = ${childRunId}`;
        const reserved = yield* status.taskStatus(scope, taskId);
        assert.equal(reserved.status, "queued");
        assert.isNull(reserved.childRunId);
        assert.isNull(reserved.summary);
        assert.equal(acknowledgements.length, 0);
      }).pipe(Effect.provide(workLayer));
    }).pipe(Effect.provide(layer)),
);

it.effect("keeps a finished Run waiting while the Worker still needs a message answer", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_runs SET status = 'completed', completed_at = ${now},
      payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${now})
      WHERE run_id = ${childRunId}`;
    yield* sql`INSERT INTO exodus_runtime_interactions (runtime_request_id, thread_id, node_id, run_id, kind, status, created_at, payload_json)
      VALUES ('question', ${workerCaller.threadId}, 'node', ${childRunId}, 'user_input', 'pending', ${now},
        '{"responseCapability":{"type":"message"}}')`;
    const acknowledgements: string[] = [];
    const query = yield* makeWorkerTaskQuery.pipe(Effect.provide(workLayer));
    const status = yield* makeStatus(query, acknowledgements).taskStatus(scope, taskId);
    assert.equal(status.status, "waiting");
    assert.isTrue(status.hasPendingQuestion);
    assert.isNull(status.latestTerminalStatus);
    assert.isNull(status.summary);
    assert.deepEqual(acknowledgements, []);
  }).pipe(Effect.provide(layer)),
);

const seedPublishedResult = Effect.gen(function* () {
  yield* seed;
  const sql = yield* SqlClient.SqlClient;
  const messageId = MessageId.make("published-worker-message");
  const sourceId = SourceId.make("worker-result:published-worker-message");
  const revision = Revision.make(1);
  const text = "Published Worker result";
  yield* sql`UPDATE exodus_runs SET status = 'completed', completed_at = ${now},
      payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${now})
      WHERE run_id = ${childRunId}`;
  yield* sql`INSERT INTO exodus_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
      VALUES (${messageId}, ${workerCaller.threadId}, ${childRunId}, 'assistant', 0, ${now}, ${now}, ${JSON.stringify({ text })})`;
  yield* createFormalSource({
    sourceId,
    revision,
    digest: mainMessageDigest(text),
    owner: { kind: "restricted_work", workItemId },
    author: {
      kind: "worker",
      attemptId,
      responsibleBotId: mainCaller.botId,
      dispatchedByBotId: mainCaller.botId,
    },
    locator: { kind: "thread_message", threadId: workerCaller.threadId, messageId },
    publicationStatus: "committed",
    createdAt: now,
  });
  yield* recordAttemptTerminalInTx({
    attemptId,
    outcome: "completed",
    result: { sourceId, revision },
    now,
  });
  return { messageId, text };
});

it.effect(
  "observes a published Worker result only with its complete stop notice and live authorization",
  () =>
    Effect.gen(function* () {
      const { messageId } = yield* seedPublishedResult;
      yield* Effect.gen(function* () {
        const query = yield* makeWorkerTaskQuery;
        const credential = scope.thread;
        const empty = yield* query.observeReadPage({
          threadId: workerCaller.threadId,
          messageIds: new Set(),
          itemIds: new Set(),
          credential,
        });
        assert.isTrue(empty.owned);
        assert.deepEqual(empty.acknowledged, []);
        const before = yield* listWorkDeliveriesForItemInTx(workItemId);
        assert.isTrue(before.every((delivery) => delivery.observedByRunId === null));
        const page = {
          threadId: workerCaller.threadId,
          messageIds: new Set([messageId]),
          itemIds: new Set<TurnItemId>(),
          credential,
        };
        const sql = yield* SqlClient.SqlClient;
        const stopId = derive.runSignalTurnItem({ runId: childRunId, signal: "interrupt-result" });
        yield* sql`INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json)
          VALUES (${stopId}, ${workerCaller.threadId}, ${JSON.stringify({
            id: stopId,
            runId: childRunId,
            ordinal: 1,
            type: "run_interrupt_result",
            status: "completed",
            updatedAt: now,
          })})`;
        assert.deepEqual((yield* query.observeReadPage(page)).acknowledged, []);
        assert.deepEqual(yield* listWorkDeliveriesForItemInTx(workItemId), before);
        page.itemIds.add(stopId);
        assert.deepEqual((yield* query.observeReadPage(page)).acknowledged, [taskId]);
        const observed = yield* listWorkDeliveriesForItemInTx(workItemId);
        assert.equal(
          observed.find((delivery) => delivery.kind === "result_published")?.observedByRunId,
          parentRunId,
        );
        yield* query.observeReadPage(page);
        assert.deepEqual(yield* listWorkDeliveriesForItemInTx(workItemId), observed);
        yield* revokeProject("revoke-page-query");
        assert.deepEqual((yield* query.observeReadPage(page)).acknowledged, []);
        assert.deepEqual(yield* listWorkDeliveriesForItemInTx(workItemId), observed);
      }).pipe(Effect.provide(workLayer));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "does not acknowledge a non-waking Worker or reconstruct a missing Attempt from legacy cards",
  () =>
    Effect.gen(function* () {
      yield* seedPublishedResult;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_work_attempts SET completion_wake = 'never' WHERE attempt_id = ${attemptId}`;
      yield* Effect.gen(function* () {
        const query = yield* makeWorkerTaskQuery;
        const acknowledgements: string[] = [];
        const status = makeStatus(query, acknowledgements);
        assert.equal((yield* status.taskStatus(scope, taskId)).status, "completed");
        assert.deepEqual(acknowledgements, []);
        const missing = derive.delegatedTaskNode({
          commandId: workerDelegationCommandId(workerSnapshotId("missing-worker")),
        });
        assert.equal(
          (yield* status.taskStatus(scope, missing).pipe(Effect.flip)).code,
          "task_not_found",
        );
      }).pipe(Effect.provide(workLayer));
    }).pipe(Effect.provide(layer)),
);

it.effect("denies observation after the published Attempt loses current ownership", () =>
  Effect.gen(function* () {
    yield* seedPublishedResult;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_work_items SET current_attempt_id = NULL WHERE work_item_id = ${workItemId}`;
    const before = yield* listWorkDeliveriesForItemInTx(workItemId);
    yield* Effect.gen(function* () {
      const reconciler = yield* WorkReconciler;
      const authorization = yield* SourceAuthorization;
      const observed = yield* reconciler.observe(
        { taskId, resultRunId: childRunId, credential: scope.thread },
        authorization,
      );
      assert.isNull(observed);
      assert.deepEqual(yield* listWorkDeliveriesForItemInTx(workItemId), before);
    }).pipe(Effect.provide(workLayer));
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "reads only the published source for the admitted lineage and rejects a mismatched child delegation",
  () =>
    Effect.gen(function* () {
      const { text } = yield* seedPublishedResult;
      const sql = yield* SqlClient.SqlClient;
      yield* Effect.gen(function* () {
        const query = yield* makeWorkerTaskQuery;
        const acknowledgements: string[] = [];
        const status = makeStatus(query, acknowledgements);
        const published = yield* status.taskStatus(scope, taskId);
        assert.equal(published.status, "completed");
        assert.equal(published.childRunId, childRunId);
        assert.equal(JSON.parse(published.summary!).text, text);
        assert.equal(JSON.parse(published.summary!).author.attemptId, attemptId);
        const before = yield* listWorkDeliveriesForItemInTx(workItemId);
        yield* status.taskStatus(scope, taskId);
        assert.deepEqual(yield* listWorkDeliveriesForItemInTx(workItemId), before);
        yield* sql`UPDATE exodus_runs SET payload_json = json_set(payload_json,
          '$.delegatedTaskId','unrelated-delegation') WHERE run_id = ${childRunId}`;
        assert.equal(
          (yield* status.taskStatus(scope, taskId).pipe(Effect.flip)).code,
          "task_not_found",
        );
        assert.equal(acknowledgements.length, 2);
      }).pipe(Effect.provide(workLayer));
    }).pipe(Effect.provide(layer)),
);
