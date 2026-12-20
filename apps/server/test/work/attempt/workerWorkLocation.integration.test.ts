import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  BindingId,
  EntityVersion,
  NodeId,
  PositiveInt,
  RequestId,
  RunId,
  ThreadId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeWorkLocationCommands } from "../../../src/conversation/location/workLocationCommands.ts";
import {
  insertMainBindingInTx,
  switchMainPointerInTx,
} from "../../../src/conversation/main/mainStore.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { reserveWorkerCausalityInTx } from "../../../src/work/attempt/workCausalGuards.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  readWorkItemInTx,
  readWorkAttemptInTx,
} from "../../../src/work/item/workStore.ts";
import {
  checkWorkerWorkLocationInTx,
  verifyWorkerWorkLocationInTx,
} from "../../../src/workspace/location/workLocationPolicy.ts";
import {
  botId,
  insertBot,
  insertConversation,
  mainCaller,
  operatorPrincipal,
  projectA,
  projectB,
} from "../../access/session/Authorization.testkit.ts";
import { admissionLayer, databaseLayer } from "../../execution/binding/Admission.testkit.ts";

const conversationId = mainCaller.conversationId;
const runId = RunId.make("run:approved-worker");
const now = "2026-12-20T00:00:00.000Z";

const fixture = Effect.fn("WorkerLocationTest.fixture")(function* (root: string) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  yield* insertBot(botId);
  yield* insertConversation(conversationId, "main", botId, null);
  for (const [id, folder] of [
    [projectA, "locked"],
    [projectB, "approved"],
  ] as const) {
    yield* fs.makeDirectory(`${root}/${folder}`);
    yield* sql`INSERT INTO exodus_projects
      (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES (${id},${id},${`${root}/${folder}`},'[]',${now},${now})`;
    yield* sql`INSERT INTO exodus_bot_project_grants
      (bot_id,project_id,status,access,revision,created_at,updated_at)
      VALUES (${botId},${id},'active','work',1,${now},${now})`;
  }
  const { binding } = yield* insertMainBindingInTx({
    bindingId: mainCaller.bindingId,
    conversationId,
    botId,
    projectId: projectA,
    threadId: mainCaller.threadId,
    generation: PositiveInt.make(1),
    cwd: `${root}/locked`,
    now,
  });
  yield* sql.withTransaction(switchMainPointerInTx(binding, undefined, now));
  yield* sql`INSERT INTO exodus_runs (run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
    VALUES (${runId},${binding.threadId},1,'pi','running',${now},'{"rootNodeId":"root"}')`;
  const commands = yield* makeWorkLocationCommands();
  const locked = yield* commands(
    {
      action: "set_lock",
      requestId: RequestId.make("lock"),
      conversationId,
      expectedVersion: 1,
      bindingId: binding.bindingId,
      bindingVersion: binding.version,
      locked: true,
    },
    operatorPrincipal,
  );
  assert("outcome" in locked && locked.outcome.kind === "success");
  const payload: StartWorkerPayload = {
    origin: {
      conversationId,
      bindingId: binding.bindingId,
      messageId: null,
      initiator: { kind: "bot", botId },
      audience: { kind: "bot_private", botId },
    },
    responsibleBotId: botId,
    projectId: projectB,
    parentRunId: runId,
    goal: "Prepare report",
    completionCondition: "Report ready",
    prompt: "Prepare the approved report.",
  };
  const request = {
    action: "confirm",
    requestId: RequestId.make("confirm-worker"),
    conversationId,
    expectedVersion: EntityVersion.make(2),
    target: {
      action: "worker",
      bindingId: binding.bindingId,
      bindingVersion: binding.version,
      environmentId: "local",
      cwd: `${root}/approved`,
      runId,
      payload,
    },
  } as const;
  const admission = yield* CommandAdmission;
  // Exercise the same transaction owner as production Worker admission, with real WorkAttempt rows.
  const admit = (id: string, fail = false) =>
    admission.admitInternal(
      {
        requestId: RequestId.make(id),
        command: "worker-location-test",
        payload,
        encodeValue: Schema.encodeEffect(Schema.Json),
      },
      Effect.gen(function* () {
        const attemptId = WorkAttemptId.make(`attempt:${id}`);
        const cwd = `${root}/approved`;
        yield* checkWorkerWorkLocationInTx(conversationId, runId, payload, { attemptId, cwd });
        const { binding: child } = yield* insertMainBindingInTx({
          bindingId: BindingId.make(`binding:${id}`),
          conversationId,
          botId,
          projectId: projectB,
          threadId: ThreadId.make(`thread:${id}`),
          generation: PositiveInt.make(2),
          cwd,
          now,
        });
        yield* sql`UPDATE exodus_execution_bindings SET kind = 'ephemeral_worker' WHERE binding_id = ${child.bindingId}`;
        const snapshotId = ExecutionSnapshotId.make(`snapshot:${id}`);
        yield* sql`INSERT INTO exodus_execution_snapshots (snapshot_id,snapshot_json)
      VALUES (${snapshotId}, json_object('snapshotId', ${snapshotId},
        'bindingId', ${child.bindingId}, 'bindingGeneration', 2, 't3ThreadId', ${child.threadId}))`;
        const accepted = yield* createWorkItemWithInitialAttemptInTx({
          goal: payload.goal,
          completionCondition: payload.completionCondition,
          title: null,
          origin: payload.origin,
          responsibleBotId: botId,
          projectId: projectB,
          attemptId,
          bindingId: child.bindingId,
          childThreadId: child.threadId,
          launchMode: "parent_run_delegation",
          parentRunId: runId,
          delegatedTaskId: NodeId.make(`task:${id}`),
          executionSnapshotId: snapshotId,
          now,
        });
        if (fail) return yield* Effect.fail({ _tag: "permission_denied" } as const);
        return {
          value: { workItemId: accepted.workItem.workItemId, attemptId },
          changes: accepted.changes,
          effects: [],
          attemptId,
        };
      }).pipe(
        Effect.catchTags({
          SchemaError: () => Effect.fail({ _tag: "permission_denied" } as const),
        }),
      ),
    );
  return { commands, request, payload, admit };
});

it.effect(
  "consumes human consent with the attempt transaction, replays its receipt and rechecks dispatch authority",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { commands, request, payload, admit } = yield* fixture(root);
        assert(
          Result.isFailure(
            yield* Effect.result(checkWorkerWorkLocationInTx(conversationId, runId, payload)),
          ),
        );
        assert(Result.isFailure(yield* Effect.result(commands(request, undefined))));
        const approved = yield* commands(request, operatorPrincipal);
        assert("outcome" in approved && approved.outcome.kind === "success");
        assert.deepEqual(yield* commands(request, operatorPrincipal), approved);
        const badTarget = yield* commands(
          {
            ...request,
            requestId: RequestId.make("wrong-target"),
            target: { ...request.target, cwd: `${root}/locked` },
          },
          operatorPrincipal,
        );
        assert("outcome" in badTarget && badTarget.outcome.kind === "error");
        for (const changed of [
          { ...payload, prompt: "Do something else" },
          { ...payload, projectId: projectA },
          { ...payload, goal: "Different goal" },
          { ...payload, allowedToolIds: [] },
        ]) {
          assert(
            Result.isFailure(
              yield* Effect.result(checkWorkerWorkLocationInTx(conversationId, runId, changed)),
            ),
          );
        }
        assert(
          Result.isFailure(
            yield* Effect.result(
              checkWorkerWorkLocationInTx(conversationId, RunId.make("other-run"), payload),
            ),
          ),
        );
        assert(
          Result.isFailure(
            yield* Effect.result(
              checkWorkerWorkLocationInTx(conversationId, runId, payload, {
                attemptId: WorkAttemptId.make("wrong-cwd"),
                cwd: `${root}/locked`,
              }),
            ),
          ),
        );
        yield* Effect.result(
          sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked', revision = revision + 1 WHERE project_id = ${projectB}`;
              assert(
                Result.isFailure(
                  yield* Effect.result(checkWorkerWorkLocationInTx(conversationId, runId, payload)),
                ),
              );
              return yield* Effect.fail("restore fixture grant");
            }),
          ),
        );
        const rolledBack = yield* admit("rollback", true);
        assert(rolledBack.outcome.kind === "error");
        assert.deepEqual(yield* sql`SELECT consumed_at FROM exodus_work_location_confirmations`, [
          { consumed_at: null },
        ]);
        assert.equal((yield* sql`SELECT attempt_id FROM exodus_work_attempts`).length, 0);
        const accepted = yield* admit("accepted");
        assert(accepted.outcome.kind === "success");
        assert.deepEqual(yield* admit("accepted"), accepted);
        assert((yield* admit("replay-other-request")).outcome.kind === "error");
        assert.equal((yield* sql`SELECT attempt_id FROM exodus_work_attempts`).length, 1);
        const [row] = yield* sql<{
          id: WorkAttemptId;
        }>`SELECT attempt_id AS id FROM exodus_work_attempts`;
        assert(row);
        const attempt = yield* readWorkAttemptInTx(row.id);
        assert(attempt);
        const work = yield* readWorkItemInTx(attempt.workItemId);
        assert(work);
        // Dispatch may resume from the outbox after a normal parent completion.
        yield* sql`UPDATE exodus_runs SET status = 'completed' WHERE run_id = ${runId}`;
        yield* verifyWorkerWorkLocationInTx(work, attempt);
        assert(
          Result.isFailure(
            yield* Effect.result(checkWorkerWorkLocationInTx(conversationId, runId, payload)),
          ),
        );
        for (const status of ["cancelled", "failed"]) {
          yield* sql`UPDATE exodus_runs SET status = ${status} WHERE run_id = ${runId}`;
          assert(
            Result.isFailure(yield* Effect.result(verifyWorkerWorkLocationInTx(work, attempt))),
          );
        }
        yield* sql`UPDATE exodus_runs SET status = 'completed' WHERE run_id = ${runId}`;
        assert.equal(
          (yield* sql.withTransaction(reserveWorkerCausalityInTx(work, attempt, now))).value,
          undefined,
        );
        yield* Effect.result(
          sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE exodus_work_location_policies SET version = version + 1 WHERE conversation_id = ${conversationId}`;
              assert(
                Result.isFailure(yield* Effect.result(verifyWorkerWorkLocationInTx(work, attempt))),
              );
              return yield* Effect.fail("restore fixture lock");
            }),
          ),
        );
        yield* verifyWorkerWorkLocationInTx(work, attempt);
        yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked', revision = revision + 1 WHERE project_id = ${projectB}`;
        assert(Result.isFailure(yield* Effect.result(verifyWorkerWorkLocationInTx(work, attempt))));
        yield* sql`UPDATE exodus_bot_project_grants SET status = 'active', revision = revision + 1 WHERE project_id = ${projectB}`;
        assert(Result.isFailure(yield* Effect.result(verifyWorkerWorkLocationInTx(work, attempt))));
      }).pipe(
        Effect.provide(
          admissionLayer.pipe(Layer.provideMerge(databaseLayer(`${root}/state.sqlite`))),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);
