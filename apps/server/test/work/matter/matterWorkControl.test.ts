import { expect, it } from "@effect/vitest";
import { RequestId, RunId } from "@exodus/contracts/protocol/identity";
import { WorkCancelCommand, type WorkAttempt } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import {
  readWorkAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import {
  prepareMatterWorkControl,
  queryMatterWorkControl,
} from "../../../src/work/matter/matterWorkControl.ts";
import {
  admitMain,
  bindRun,
  draft,
  now,
  principal,
  runtime,
  seed,
  send,
  startedWork,
  workerRequest,
} from "./matterWork.testkit.ts";

const bindWorker = Effect.fn("MatterWorkControlTest.bindWorker")(function* (attempt: WorkAttempt) {
  const sql = yield* SqlClient.SqlClient;
  const snapshot = yield* readExecutionSnapshot({ snapshotId: attempt.executionSnapshotId! });
  if (!snapshot) return yield* Effect.die("Expected Worker snapshot");
  const runId = RunId.make("run:matter-control-worker");
  const threadId = attempt.childThreadId;
  yield* sql`INSERT INTO exodus_threads(thread_id,payload_json) VALUES (${threadId},
    json_object('id',${threadId},'projectId',NULL,'title','Worker',
      'runtimeMode','full-access','interactionMode','default','worktreePath',${snapshot.workspaceIdentity.cwd},
      'createdAt',${now},'updatedAt',${now},'archivedAt',NULL,'deletedAt',NULL))
    ON CONFLICT(thread_id) DO NOTHING`;
  yield* sql`INSERT INTO exodus_runs
    (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
    VALUES (${runId},${threadId},1,'pi',${snapshot.modelSelection.instanceId},'running',${now},'{}')`;
  yield* sql`UPDATE exodus_execution_snapshots SET run_id=${runId}
    WHERE snapshot_id=${attempt.executionSnapshotId}`;
  return {
    threadId,
    providerInstanceId: snapshot.modelSelection.instanceId,
    execution: {
      runId,
      bindingId: snapshot.bindingId,
      bindingGeneration: snapshot.bindingGeneration,
    },
  };
});

it.effect.each(["paused", "completed", "private restriction"] as const)(
  "blocks subsequent Worker permissions after %s while retaining cancellation and late outcomes",
  (change) =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const main = yield* admitMain(send("main-control", matter));
      const actor = yield* bindRun(main.result);
      const work = yield* WorkService;
      const admitted = startedWork(
        yield* work.startWorker(workerRequest("worker-control", main.result), actor),
      );
      const credential = yield* bindWorker(admitted.attempt);
      const authorization = yield* SourceAuthorization;
      expect((yield* authorization.authorizeExecution(credential)).decision).toBe("allow");
      expect(yield* authorization.readAuthorizedToolIds(credential)).toBeDefined();
      const initial = yield* queryMatterWorkControl(principal, matter.matterId);
      expect(initial).toMatchObject({ kind: "workControl", items: [{ control: "allowed" }] });
      const preparedBeforeChange = yield* prepareMatterWorkControl(admitted.workItem.workItemId);
      const changed = yield* changeMatter(
        principal,
        change === "private restriction"
          ? {
              action: "edit",
              requestId: RequestId.make("tighten-matter"),
              matterId: matter.matterId,
              expectedVersion: matter.version,
              draft: {
                ...draft,
                text: { ...draft.text, decisions: "Only analyze; do not execute" },
              },
            }
          : {
              action: "status",
              requestId: RequestId.make("pause-matter"),
              matterId: matter.matterId,
              expectedVersion: matter.version,
              status: change,
            },
      );
      expect((yield* authorization.authorizeExecution(credential)).decision).toBe("deny");
      const sql = yield* SqlClient.SqlClient;
      expect(yield* sql.withTransaction(preparedBeforeChange)).toBe(false);
      expect(yield* authorization.readAuthorizedToolIds(credential)).toBeUndefined();
      expect((yield* readWorkAttemptInTx(admitted.attempt.attemptId))?.phase).toBe("accepted");
      const blocked = yield* queryMatterWorkControl(principal, matter.matterId);
      expect(blocked).toMatchObject({
        kind: "workControl",
        items: [
          {
            workItemId: admitted.workItem.workItemId,
            attemptId: admitted.attempt.attemptId,
            phase: "accepted",
            control: "blocked",
            waitingReason: null,
          },
        ],
      });
      expect(JSON.stringify(blocked)).not.toContain(draft.text.goal);
      expect(JSON.stringify(blocked)).not.toContain(admitted.attempt.childThreadId);
      if (change !== "private restriction") {
        yield* changeMatter(principal, {
          action: "status",
          requestId: RequestId.make("reopen-matter"),
          matterId: matter.matterId,
          expectedVersion: changed.version,
          status: "active",
        });
        expect((yield* authorization.authorizeExecution(credential)).decision).toBe("deny");
      }
      if (blocked.kind !== "workControl" || !blocked.items[0])
        return yield* Effect.die("Expected work controls");
      const stop = blocked.items[0].stop;
      expect(stop.command).toBe(WorkCancelCommand);
      const stopped = yield* work.dispatch({
        ...stop,
        requestId: RequestId.make("cancel-blocked-work"),
      });
      expect(stopped.outcome.kind).toBe("success");
      yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: admitted.attempt.attemptId,
          outcome: "failed",
          result: null,
          failureReason: "Late runtime outcome after the matter was paused",
          now,
        }),
      );
      expect((yield* readWorkAttemptInTx(admitted.attempt.attemptId))?.phase).toBe(
        "result_committed",
      );
    }).pipe(Effect.provide(runtime)),
);

it.effect("keeps progress edits and unassigned Workers outside the matter execution barrier", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const main = yield* admitMain(send("main-progress", matter));
    const actor = yield* bindRun(main.result);
    const admitted = startedWork(
      yield* (yield* WorkService).startWorker(workerRequest("worker-progress", main.result), actor),
    );
    const check = yield* prepareMatterWorkControl(admitted.workItem.workItemId);
    yield* changeMatter(principal, {
      action: "edit",
      requestId: RequestId.make("progress-only"),
      matterId: matter.matterId,
      expectedVersion: matter.version,
      draft: { ...draft, text: { ...draft.text, progress: "New progress" } },
    });
    const sql = yield* SqlClient.SqlClient;
    expect(yield* sql.withTransaction(check)).toBe(true);
    const ordinary = yield* admitMain(send("main-ordinary-control"));
    const ordinaryActor = yield* bindRun(ordinary.result);
    const unassigned = startedWork(
      yield* (yield* WorkService).startWorker(
        workerRequest("worker-ordinary-control", ordinary.result),
        ordinaryActor,
      ),
    );
    const ordinaryCheck = yield* prepareMatterWorkControl(unassigned.workItem.workItemId);
    expect(yield* sql.withTransaction(ordinaryCheck)).toBe(true);
    expect(yield* queryMatterWorkControl(undefined, matter.matterId)).toEqual({
      kind: "unavailable",
    });
  }).pipe(Effect.provide(runtime)),
);
