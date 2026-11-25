import { expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@exodus/contracts";
import { BindingId, Revision, SourceId } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  insertBinding,
  insertSource,
  layer,
  mainCaller,
  seedMainBot,
  seedWorker,
  workerCaller,
} from "../authorization/Authorization.testkit.ts";
import {
  appendRetryAttemptInTx,
  attachAttemptRunIdInTx,
  createWorkItemWithInitialAttemptInTx,
  listWorkDeliveriesForItemInTx,
  markAttemptDispatchUnknownInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
} from "./workStore.ts";

it.effect(
  "archives a superseded native result after an uncertain dispatch and a successful retry",
  () =>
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
