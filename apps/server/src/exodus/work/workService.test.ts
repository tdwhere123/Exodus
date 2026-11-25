import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { RunId, RuntimeRequestId, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  RequestId,
  Revision,
  SourceId,
  WorkAnswerRuntimeRequestCommand,
  type CommandEnvelope,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import {
  insertBinding,
  insertSource,
  layer,
  layerNoScratchProjects,
  mainCaller,
  seedMainBot,
  seedWorker,
  workerCaller,
} from "../authorization/Authorization.testkit.ts";
import { RuntimePolicyV2 } from "../../orchestration-v2/projects/RuntimePolicy.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/projects/ProjectStore.ts";
import { ThreadManagementService } from "../../orchestration-v2/threads/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/registry/ProviderRegistry.ts";
import { WorkService, layer as workLayer } from "./workService.ts";
import {
  appendRetryAttemptInTx,
  attachAttemptRunIdInTx,
  cancelWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  listWorkDeliveriesForItemInTx,
  markAttemptDispatchUnknownInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
} from "./workStore.ts";

it.effect.each(["completed", "failed"] as const)(
  "archives a superseded native result after an uncertain dispatch and a %s retry",
  (outcome) =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedWorker();
      const sql = yield* SqlClient.SqlClient;
      const retry = {
        ...workerCaller,
        bindingId: BindingId.make("retry-binding"),
        threadId: ThreadId.make("retry-thread"),
      };
      yield* insertBinding(retry);
      const first = yield* createWorkItemWithInitialAttemptInTx({
        goal: "Produce a file",
        completionCondition: "Report the result",
        origin: {
          conversationId: mainCaller.conversationId,
          bindingId: mainCaller.bindingId,
          initiator: { kind: "user" },
          audience: { kind: "bot_private", botId: mainCaller.botId },
          messageId: null,
        },
        responsibleBotId: workerCaller.botId,
        projectId: workerCaller.projectId,
        bindingId: workerCaller.bindingId,
        childThreadId: workerCaller.threadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
      });
      const workItemId = first.workItem.workItemId;
      yield* sql.withTransaction(
        markAttemptDispatchUnknownInTx({ attemptId: first.attempt.attemptId, wait: true }),
      );
      const waiting = (yield* readWorkItemInTx(workItemId))!;
      expect(waiting).toMatchObject({ status: "waiting", waitingReason: "unknown_outcome" });
      const second = yield* sql.withTransaction(
        appendRetryAttemptInTx({
          workItemId,
          expectedVersion: waiting.version,
          bindingId: retry.bindingId,
          childThreadId: retry.threadId,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
        }),
      );
      expect(second.attempt.attemptOrdinal).toBe(2);

      if (outcome === "failed") {
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* attachAttemptRunIdInTx({
              attemptId: first.attempt.attemptId,
              runId: RunId.make("late-first-run"),
            });
            yield* attachAttemptRunIdInTx({
              attemptId: second.attempt.attemptId,
              runId: RunId.make("retry-run"),
            });
            const failed = yield* recordAttemptTerminalInTx({
              attemptId: second.attempt.attemptId,
              outcome,
              result: null,
              failureReason: "Retry failed",
            });
            expect(failed.workItem.status).toBe("running");
            const archived = yield* recordAttemptTerminalInTx({
              attemptId: first.attempt.attemptId,
              outcome,
              result: null,
              failureReason: "Original failed",
            });
            expect(archived.delivery?.kind).toBe("archived_late_result");
            expect(yield* readWorkItemInTx(workItemId)).toMatchObject({
              status: "waiting",
              waitingReason: "failed",
              currentAttemptId: second.attempt.attemptId,
              result: null,
            });
            expect(yield* readWorkAttemptInTx(second.attempt.attemptId)).toEqual(failed.attempt);
          }),
        );
        return;
      }

      const settle = Effect.fn("WorkerTest.settle")(function* (attempt: typeof first.attempt) {
        const sourceId = SourceId.make(`result:${attempt.attemptId}`);
        yield* insertSource({
          sourceId,
          ownerKind: "restricted_work",
          ownerId: workItemId,
          nativeKind: "thread_message",
          scopeId: attempt.childThreadId,
          nativeId: sourceId,
        });
        yield* attachAttemptRunIdInTx({
          attemptId: attempt.attemptId,
          runId: RunId.make(`run:${attempt.attemptId}`),
        });
        return yield* recordAttemptTerminalInTx({
          attemptId: attempt.attemptId,
          outcome: "completed",
          result: { sourceId, revision: Revision.make(1) },
        });
      });
      const completed = yield* sql.withTransaction(settle(second.attempt));
      const late = yield* sql.withTransaction(settle(first.attempt));
      expect(late.attempt.isArchivedLateResult).toBe(true);
      expect(late.delivery?.kind).toBe("archived_late_result");
      expect(yield* readWorkItemInTx(workItemId)).toEqual(completed.workItem);
      expect(
        (yield* listWorkDeliveriesForItemInTx(workItemId)).map(({ kind }) => kind).sort(),
      ).toEqual(["archived_late_result", "result_published"]);
    }).pipe(Effect.provide(layer)),
);

const createUnstartedWorker = Effect.fn("WorkerTest.createUnstartedWorker")(function* () {
  yield* seedMainBot();
  yield* seedWorker();
  return yield* createWorkItemWithInitialAttemptInTx({
    goal: "Produce a file",
    completionCondition: "Report the result",
    origin: {
      conversationId: mainCaller.conversationId,
      bindingId: mainCaller.bindingId,
      initiator: { kind: "user" },
      audience: { kind: "bot_private", botId: mainCaller.botId },
      messageId: null,
    },
    responsibleBotId: workerCaller.botId,
    projectId: workerCaller.projectId,
    bindingId: workerCaller.bindingId,
    childThreadId: workerCaller.threadId,
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
  });
});

it.effect("settles unstarted work cancellation one time", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { workItem, attempt } = yield* createUnstartedWorker();
    yield* sql.withTransaction(
      cancelWorkItemInTx({ workItemId: workItem.workItemId, expectedVersion: workItem.version }),
    );
    expect(yield* readWorkAttemptInTx(attempt.attemptId)).toMatchObject({
      runId: null,
      phase: "result_committed",
      terminalOutcome: "cancelled",
    });
    expect(yield* readWorkItemInTx(workItem.workItemId)).toMatchObject({ status: "cancelled" });
  }).pipe(Effect.provide(layer)),
);

it.effect("reserves a Worker answer key and commits a single native outbox effect", () =>
  Effect.gen(function* () {
    const { workItem, attempt } = yield* createUnstartedWorker();
    const sql = yield* SqlClient.SqlClient;
    const service = yield* WorkService;
    const runtimeRequestId = RuntimeRequestId.make("worker-unanswered-question");
    const requestId = RequestId.make("worker-answer-key");
    const time = "2026-11-26T00:00:00.000Z";
    yield* sql`
      INSERT INTO orchestration_v2_projection_runtime_requests (
        runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json
      ) VALUES (
        ${runtimeRequestId}, ${attempt.childThreadId}, 'question', 'user_input', 'pending', ${time}, '{}'
      )
    `;
    const answer = (choice: string): CommandEnvelope => ({
      command: WorkAnswerRuntimeRequestCommand,
      requestId,
      expectedVersion: null,
      payload: {
        workItemId: workItem.workItemId,
        attemptId: attempt.attemptId,
        childThreadId: attempt.childThreadId,
        runtimeRequestId,
        actor: "user",
        response: { kind: "user_input", answers: { choice } },
      },
    });
    const inputs = [answer("one"), answer("two")];
    const results = yield* Effect.forEach(
      inputs,
      (input) => Effect.result(service.dispatch(input)),
      {
        concurrency: "unbounded",
      },
    );
    expect(results.filter(Result.isSuccess)).toHaveLength(1);
    expect(results.find(Result.isFailure)?.failure).toEqual({
      _tag: "request_conflict",
      requestId,
    });
    const winner = results.findIndex(Result.isSuccess);
    const receipt = results.find(Result.isSuccess)?.success;
    const duplicates = yield* Effect.all(
      [service.dispatch(inputs[winner]!), service.dispatch(inputs[winner]!)],
      {
        concurrency: "unbounded",
      },
    );
    expect(duplicates).toEqual([receipt, receipt]);
    expect(
      yield* sql`
      SELECT status, json_extract(payload_json, '$.response.answers.choice') AS choice
      FROM orchestration_v2_effect_outbox WHERE effect_type = 'exodus.worker.answer'
    `,
    ).toEqual([{ status: "pending", choice: ["one", "two"][winner] }]);
  }).pipe(
    Effect.provide(
      workLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadManagementService)({}),
            Layer.mock(RuntimePolicyV2)({}),
            Layer.mock(ProjectStoreV2)({}),
            Layer.mock(ProviderInstanceRegistry)({}),
            Layer.mock(ProviderRegistry)({}),
            layerNoScratchProjects,
            NodeServices.layer,
          ),
        ),
        Layer.provideMerge(layer),
      ),
    ),
  ),
);
