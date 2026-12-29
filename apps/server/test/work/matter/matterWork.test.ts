import { expect, it } from "@effect/vitest";
import {
  ApproveProjectGrantRequestCommand,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { MessageId as OriginMessageId } from "@exodus/contracts/conversation";
import { EnvironmentId, ProjectId, RequestId, RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { deleteBotSnapshotsInTx } from "../../../src/bot/lifecycle/deletionResources.ts";
import { ExodusRuntimeAdapter } from "../../../src/conversation/main/ExodusRuntimeAdapter.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import {
  admitMain,
  bindRun,
  botId,
  draft,
  now,
  principal,
  readRequests,
  runtime,
  seed,
  send,
  startedWork,
  startOutcome,
  workerRequest,
  workState,
} from "./matterWork.testkit.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

it.effect(
  "associates the first local Worker with the owner's private matter and replays without consuming twice",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const sql = yield* SqlClient.SqlClient;
      const main = yield* ExodusRuntimeAdapter;
      const work = yield* WorkService;
      const envelope = send("main-explicit", matter);
      const accepted = yield* admitMain(envelope);
      expect(yield* main.dispatchMainCommand(envelope, principal)).toEqual(accepted.receipt);
      const pending = yield* readRequests;
      expect(pending).toMatchObject([
        {
          snapshotId: accepted.result.snapshotId,
          matterId: matter.matterId,
          matterVersion: matter.version,
          workItemId: null,
        },
      ]);
      expect(pending).toHaveLength(1);
      expect(yield* decodeJson(pending[0]!.basis)).toBeDefined();
      const snapshot = yield* readExecutionSnapshot({ snapshotId: accepted.result.snapshotId });
      expect(snapshot).toMatchObject({ matterWorkMessageId: accepted.result.messageId });
      for (const text of Object.values(draft.text).flat()) {
        expect(JSON.stringify(snapshot)).not.toContain(text);
        expect(
          JSON.stringify(yield* sql`SELECT payload_json FROM exodus_effect_outbox`),
        ).not.toContain(text);
      }
      expect(yield* sql`SELECT * FROM exodus_matter_shares`).toEqual([]);
      expect(
        yield* queryMatters(principal, { action: "open", matterId: matter.matterId, botId }),
      ).toEqual({ kind: "unavailable" });

      const actor = yield* bindRun(accepted.result);
      const request = workerRequest("first-worker", accepted.result);
      const receipt = yield* work.startWorker(request, actor);
      const admitted = startedWork(receipt);
      expect(admitted.workItem.origin.messageId).toBe(accepted.result.messageId);
      expect(admitted.attempt.parentRunId).toBe(actor.runId);
      expect(yield* readRequests).toEqual([
        { ...pending[0], workItemId: admitted.workItem.workItemId },
      ]);
      expect(yield* sql`SELECT * FROM exodus_matter_shares`).toEqual([]);
      const committed = yield* workState;
      expect(yield* work.startWorker(request, actor)).toEqual(receipt);
      expect(yield* workState).toEqual(committed);
      expect(
        yield* startOutcome(workerRequest("second-worker", accepted.result), actor),
      ).toMatchObject({ kind: "error", error: { _tag: "permission_denied" } });
      expect(yield* workState).toEqual(committed);
    }).pipe(Effect.provide(runtime)),
);

it.effect("admits an ordinary Main Worker without assigning any matter", () =>
  Effect.gen(function* () {
    yield* seed();
    const accepted = yield* admitMain(send("ordinary-main"));
    const snapshot = yield* readExecutionSnapshot({ snapshotId: accepted.result.snapshotId });
    expect(snapshot).not.toHaveProperty("matterWorkMessageId");
    expect(yield* readRequests).toEqual([]);
    const actor = yield* bindRun(accepted.result);
    startedWork(
      yield* (yield* WorkService).startWorker(
        workerRequest("ordinary-work", accepted.result),
        actor,
      ),
    );
    expect(yield* readRequests).toEqual([]);
    expect((yield* workState).work).toHaveLength(1);
  }).pipe(Effect.provide(runtime)),
);

it.effect("does not let an ordinary Main claim a previous message's matter request", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const selected = yield* admitMain(send("selected-main", matter));
    const selectedActor = yield* bindRun(selected.result);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_runs SET status='completed',completed_at=${now}
      WHERE run_id=${selectedActor.runId}`;
    const ordinary = yield* admitMain(send("next-ordinary-main"));
    const ordinaryActor = yield* bindRun(ordinary.result);
    const request = workerRequest("claimed-previous-message", ordinary.result);
    const before = yield* readRequests;
    const receipt = yield* (yield* WorkService).startWorker(
      {
        ...request,
        payload: {
          ...request.payload,
          origin: {
            ...request.payload.origin,
            messageId: OriginMessageId.make(selected.result.messageId),
          },
        },
      },
      ordinaryActor,
    );
    startedWork(receipt);
    expect(yield* readRequests).toEqual(before);
    expect(before).toMatchObject([{ snapshotId: selected.result.snapshotId, workItemId: null }]);
  }).pipe(Effect.provide(runtime)),
);

it.effect("does not carry a one-message delegation through a live answer on the same run", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const { result } = yield* admitMain(send("main-before-question", matter));
    const actor = yield* bindRun(result);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO exodus_runtime_interactions
      (runtime_request_id,thread_id,node_id,run_id,kind,status,created_at,resolved_at,payload_json)
      VALUES ('follow-up',${result.threadId},${`root:${actor.runId}`},${actor.runId},
        'user_input','resolved',${now},${now},'{}')`;
    const before = yield* workState;
    expect(yield* startOutcome(workerRequest("after-answer", result), actor)).toMatchObject({
      kind: "error",
      error: { _tag: "permission_denied" },
    });
    expect(yield* workState).toEqual(before);
    expect(yield* readRequests).toMatchObject([
      { snapshotId: result.snapshotId, workItemId: null },
    ]);
  }).pipe(Effect.provide(runtime)),
);

it.effect("rejects unverified, read-only and internal attempts to attach an owner's matter", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const main = yield* ExodusRuntimeAdapter;
    const before = yield* workState;
    expect(yield* Effect.flip(main.dispatchMainCommand(send("unverified", matter)))).toEqual({
      _tag: "permission_denied",
    });
    const readOnly = verifyHumanReadPrincipal({
      ...principal,
      scopes: [AuthOrchestrationReadScope],
    })!;
    expect(
      yield* Effect.flip(main.dispatchMainCommand(send("read-only", matter), readOnly)),
    ).toEqual({ _tag: "permission_denied" });
    expect(yield* Effect.flip(main.admitMainSend(send("internal", matter)))).toMatchObject({
      commandError: { _tag: "permission_denied" },
    });
    expect(yield* workState).toEqual(before);
  }).pipe(Effect.provide(runtime)),
);

it.effect("rejects an owner's stale matter version before Main admission", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const edited = yield* changeMatter(principal, {
      action: "edit",
      requestId: RequestId.make("edit-before-main"),
      matterId: matter.matterId,
      expectedVersion: matter.version,
      draft: { ...draft, text: { ...draft.text, next: "Changed private next step" } },
    });
    const before = yield* workState;
    const receipt = yield* (yield* ExodusRuntimeAdapter).dispatchMainCommand(
      send("stale-main", matter),
      principal,
    );
    expect(receipt.outcome).toMatchObject({
      kind: "error",
      error: {
        _tag: "version_conflict",
        expectedVersion: matter.version,
        actualVersion: edited.version,
      },
    });
    expect(yield* workState).toEqual(before);
  }).pipe(Effect.provide(runtime)),
);

it.effect("rejects a paused matter and document-only Main sends without creating requests", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const main = yield* ExodusRuntimeAdapter;
    const before = yield* workState;
    const draftSend = yield* main.dispatchMainCommand(
      send("document-only", matter, { documentDraft: true }),
      principal,
    );
    expect(draftSend.outcome).toMatchObject({
      kind: "error",
      error: { _tag: "target_invalidated" },
    });
    const paused = yield* changeMatter(principal, {
      action: "status",
      requestId: RequestId.make("pause-before-main"),
      matterId: matter.matterId,
      expectedVersion: matter.version,
      status: "paused",
    });
    const pausedSend = yield* main.dispatchMainCommand(send("paused-main", paused), principal);
    expect(pausedSend.outcome).toMatchObject({
      kind: "error",
      error: { _tag: "target_invalidated" },
    });
    // Matter mutation owns its own event; the denied sends produce no execution state.
    const after = yield* workState;
    expect(after.requests).toEqual([]);
    expect(after.work).toEqual(before.work);
    expect(after.attempts).toEqual(before.attempts);
    expect(after.bindings).toEqual(before.bindings);
    expect(after.snapshots).toEqual(before.snapshots);
    expect(after.outbox).toEqual(before.outbox);
  }).pipe(Effect.provide(runtime)),
);

it.effect("reopening a completed matter does not reactivate a prior delegation", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const accepted = yield* admitMain(send("before-completion", matter));
    const actor = yield* bindRun(accepted.result);
    let version = matter.version;
    for (const status of ["completed", "active"] as const) {
      const changed = yield* changeMatter(principal, {
        action: "status",
        matterId: matter.matterId,
        expectedVersion: version,
        requestId: RequestId.make(`change-${status}`),
        status,
      });
      version = changed.version;
    }
    expect(
      yield* startOutcome(workerRequest("after-reopening", accepted.result), actor),
    ).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
    expect(yield* readRequests).toMatchObject([{ workItemId: null }]);
  }).pipe(Effect.provide(runtime)),
);

it.effect("deleting Bot snapshots drops unused requests and preserves accepted attribution", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const sql = yield* SqlClient.SqlClient;
    yield* admitMain(send("unused-main", matter));
    const accepted = yield* admitMain(send("used-main", matter));
    const actor = yield* bindRun(accepted.result);
    const started = startedWork(
      yield* (yield* WorkService).startWorker(
        workerRequest("assigned-worker", accepted.result),
        actor,
      ),
    );
    yield* sql.withTransaction(deleteBotSnapshotsInTx(botId));
    expect(yield* sql`SELECT * FROM exodus_execution_snapshots`).toEqual([]);
    expect(yield* readRequests).toMatchObject([
      {
        matterId: matter.matterId,
        workItemId: started.workItem.workItemId,
      },
    ]);
    expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
  }).pipe(Effect.provide(runtime)),
);

it.effect.each(["edit", "pause", "undo"] as const)(
  "rejects a Worker after %s invalidates its frozen matter request",
  (invalidation) =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const accepted = yield* admitMain(send("main-before-change", matter));
      const actor = yield* bindRun(accepted.result);
      const target = {
        matterId: matter.matterId,
        expectedVersion: matter.version,
        requestId: RequestId.make(`invalidate-${invalidation}`),
      };
      yield* changeMatter(
        principal,
        invalidation === "edit"
          ? {
              ...target,
              action: "edit",
              draft: { ...draft, text: { ...draft.text, goal: "Changed private goal" } },
            }
          : invalidation === "pause"
            ? { ...target, action: "status", status: "paused" }
            : { ...target, action: "undo" },
      );
      const before = yield* workState;
      expect(
        yield* startOutcome(workerRequest("worker-after-change", accepted.result), actor),
      ).toMatchObject({
        kind: "error",
        error: { _tag: invalidation === "undo" ? "permission_denied" : "target_invalidated" },
      });
      expect(yield* workState).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "does not accept a different run or user message as proof of the selected Main request",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const accepted = yield* admitMain(send("bound-main", matter));
      const actor = yield* bindRun(accepted.result);
      const sql = yield* SqlClient.SqlClient;
      const snapshotRows = yield* sql`SELECT * FROM exodus_execution_snapshots`;
      const before = yield* readRequests;
      expect(
        yield* startOutcome(workerRequest("wrong-actor-run", accepted.result), {
          ...actor,
          runId: RunId.make("unbound-run"),
        }),
      ).toMatchObject({ kind: "error", error: { _tag: "permission_denied" } });
      yield* sql`UPDATE exodus_runs SET payload_json=json_set(payload_json,'$.userMessageId','different-message')
      WHERE run_id=${actor.runId}`;
      expect(
        yield* startOutcome(workerRequest("wrong-parent-message", accepted.result), actor),
      ).toMatchObject({ kind: "error", error: { _tag: "permission_denied" } });
      expect(yield* readRequests).toEqual(before);
      expect(yield* sql`SELECT * FROM exodus_work_items`).toEqual([]);
      expect(yield* sql`SELECT * FROM exodus_work_attempts`).toEqual([]);
      expect(yield* sql`SELECT * FROM exodus_execution_snapshots`).toEqual(snapshotRows);
    }).pipe(Effect.provide(runtime)),
);

it.effect("rejects remote dispatch without consuming the request for a local Worker", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const accepted = yield* admitMain(send("local-only-main", matter));
    const actor = yield* bindRun(accepted.result);
    const before = yield* workState;
    expect(
      yield* startOutcome(
        workerRequest("remote-worker", accepted.result, {
          targetEnvironmentId: EnvironmentId.make("remote-matter-host"),
          remoteProjectId: ProjectId.make("remote-project"),
        }),
        actor,
      ),
    ).toMatchObject({ kind: "error", error: { _tag: "permission_denied" } });
    expect(yield* workState).toEqual(before);
    startedWork(
      yield* (yield* WorkService).startWorker(
        workerRequest("local-worker", accepted.result),
        actor,
      ),
    );
    expect((yield* readRequests)[0]?.workItemId).toBeTruthy();
  }).pipe(Effect.provide(runtime)),
);

it.effect("rolls back Main request, source, snapshot and outbox if its receipt cannot commit", () =>
  Effect.gen(function* () {
    const matter = yield* seed();
    const sql = yield* SqlClient.SqlClient;
    const before = yield* workState;
    const sources = yield* sql`SELECT * FROM exodus_source_refs`;
    yield* sql`CREATE TRIGGER reject_matter_main_receipt BEFORE INSERT ON exodus_command_receipts
      WHEN NEW.command='main.send' BEGIN SELECT RAISE(ABORT,'Main receipt unavailable'); END`;
    const main = yield* ExodusRuntimeAdapter;
    expect(
      yield* Effect.flip(main.dispatchMainCommand(send("rollback-main", matter), principal)),
    ).toEqual({ _tag: "internal_fault" });
    expect(yield* workState).toEqual(before);
    expect(yield* sql`SELECT * FROM exodus_source_refs`).toEqual(sources);
    yield* sql`DROP TRIGGER reject_matter_main_receipt`;
    yield* admitMain(send("rollback-main", matter));
    expect(yield* readRequests).toHaveLength(1);
  }).pipe(Effect.provide(runtime)),
);

it.effect(
  "rolls back Worker admission and leaves its Main request available after receipt failure",
  () =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const accepted = yield* admitMain(send("rollback-worker-main", matter));
      const actor = yield* bindRun(accepted.result);
      const sql = yield* SqlClient.SqlClient;
      const before = yield* workState;
      yield* sql`CREATE TRIGGER reject_matter_worker_receipt BEFORE INSERT ON exodus_command_receipts
      WHEN NEW.command='internal.work.startWorker' BEGIN SELECT RAISE(ABORT,'Worker receipt unavailable'); END`;
      const request = workerRequest("rollback-worker", accepted.result);
      expect(yield* startOutcome(request, actor)).toMatchObject({
        kind: "error",
        error: { _tag: "internal_fault" },
      });
      expect(yield* workState).toEqual(before);
      yield* sql`DROP TRIGGER reject_matter_worker_receipt`;
      const work = yield* WorkService;
      const receipt = yield* work.startWorker(request, actor);
      const admitted = startedWork(receipt);
      expect(yield* readRequests).toEqual([
        { ...before.requests[0], workItemId: admitted.workItem.workItemId },
      ]);
      expect(yield* work.startWorker(request, actor)).toEqual(receipt);
    }).pipe(Effect.provide(runtime)),
);

it.effect.each(["progress", "decisions"] as const)(
  "rechecks the original assignment after a %s change during project approval",
  (field) =>
    Effect.gen(function* () {
      const matter = yield* seed();
      const accepted = yield* admitMain(send("grant-main", matter));
      const actor = yield* bindRun(accepted.result);
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project:matter-waiting");
      const [binding] = yield* sql<{
        cwd: string;
      }>`SELECT cwd FROM exodus_execution_bindings WHERE binding_id=${accepted.result.bindingId}`;
      yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,default_model_selection_json,
      scripts_json,created_at,updated_at,deleted_at,archived_at)
      VALUES (${projectId},'Waiting project',${binding!.cwd},NULL,'[]',${now},${now},NULL,NULL)`;
      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id,project_id,status,revision,created_at,updated_at)
      VALUES (${botId},${projectId},'revoked',1,${now},${now})`;
      const work = yield* WorkService;
      const request = workerRequest("grant-worker", accepted.result, { projectId });
      const receipt = yield* work.startWorker(request, actor);
      expect(receipt.outcome).toMatchObject({
        kind: "success",
        value: {
          kind: "project_grant_pending",
          workItem: { status: "waiting", waitingReason: "project_grant_approval" },
        },
      });
      if (
        receipt.outcome.kind !== "success" ||
        !("kind" in receipt.outcome.value) ||
        receipt.outcome.value.kind !== "project_grant_pending"
      ) {
        return yield* Effect.die("Expected a waiting WorkItem");
      }
      const workItemId = receipt.outcome.value.workItem.workItemId;
      expect(yield* readRequests).toMatchObject([{ matterId: matter.matterId, workItemId }]);
      expect(yield* sql`SELECT * FROM exodus_work_attempts`).toEqual([]);
      expect(
        yield* sql`SELECT work_item_id AS workItemId FROM exodus_project_grant_requests`,
      ).toEqual([{ workItemId }]);
      const before = yield* workState;
      expect(yield* work.startWorker(request, actor)).toEqual(receipt);
      expect(
        yield* startOutcome(
          workerRequest("second-grant-worker", accepted.result, { projectId }),
          actor,
        ),
      ).toMatchObject({ kind: "error", error: { _tag: "permission_denied" } });
      expect(yield* workState).toEqual(before);
      yield* sql`UPDATE exodus_runs SET status='completed',completed_at=${now} WHERE run_id=${actor.runId}`;
      yield* changeMatter(principal, {
        action: "editText",
        matterId: matter.matterId,
        expectedVersion: matter.version,
        requestId: RequestId.make("change-before-approval"),
        text: { ...draft.text, [field]: "Changed by owner" },
      });
      const dispatch = yield* makeCommandDispatch(principal);
      const approved = yield* dispatch({
        command: ApproveProjectGrantRequestCommand,
        requestId: RequestId.make("approve-assigned-worker"),
        payload: {
          requestId: receipt.outcome.value.request.requestId,
          expectedVersion: receipt.outcome.value.request.version,
          access: "work",
        },
      });
      const allowed = field === "progress";
      expect(approved.outcome).toMatchObject(
        allowed
          ? { kind: "success", value: { resumedWorkItem: { workItemId, status: "running" } } }
          : { kind: "error", error: { _tag: "target_invalidated" } },
      );
      expect(
        yield* sql`SELECT status FROM exodus_bot_project_grants WHERE bot_id=${botId} AND project_id=${projectId}`,
      ).toEqual([{ status: allowed ? "active" : "revoked" }]);
      expect(yield* sql`SELECT work_item_id AS workItemId FROM exodus_work_attempts`).toEqual(
        allowed ? [{ workItemId }] : [],
      );
      expect(yield* readRequests).toEqual(before.requests);
    }).pipe(Effect.provide(runtime)),
);
