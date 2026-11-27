import * as Scheduler from "../../../../src/platform/clock/Scheduler.ts";
import * as NodeUtil from "node:util";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it, vi } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  SecretRef,
  ThreadId,
  ObservationRuleId,
} from "@exodus/contracts/protocol/identity";
import { ScheduledTaskError, type ScheduledTaskUpsertInput } from "@exodus/contracts/legacy-ade";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunchService from "../../../../src/execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import { OrchestratorDispatchError } from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as SecretRequests from "../../../../src/access/secrets/SecretRequests.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import {
  botId,
  grantProject,
  layer as authorizationLayer,
  mainCaller,
  projectA,
  seedMainBot,
  threadId as protectedThreadId,
} from "../../../access/session/Authorization.testkit.ts";
import { ObservationExecutionAdmission } from "../../../../src/automation/delivery/observationExecution.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  readCursorInTx,
} from "../../../../src/observation/truth/observationStore.ts";
import { scheduledTaskSubscriptionId } from "../../../../src/automation/delivery/webhookObservation.ts";
import * as ScheduledTaskService from "../../../../src/legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";
import * as ScheduledTasksTestkit from "./ScheduledTaskService.testkit.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);

const threadShell = (
  projectId: ProjectId,
  state: { archivedAt?: string | null; deletedAt?: string | null } = {},
) => ({ projectId, archivedAt: null, deletedAt: null, ...state }) as never;

const insertRow = (
  sql: SqlClient.SqlClient,
  row: {
    id: string | null;
    next: string | null;
    enabled: number;
    status: string;
    scheduleJson?: string;
    prompt?: string;
  },
  now: string,
) =>
  sql`INSERT INTO scheduled_tasks ${sql.insert({
    task_id: row.id,
    title: "task",
    prompt: row.prompt ?? "Run task",
    enabled: row.enabled,
    schedule_json: row.scheduleJson ?? '{"type":"interval","everyMs":60000}',
    project_id: "project:test",
    thread_id: null,
    workspace_strategy_json: '{"type":"root"}',
    model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_by: "user",
    creation_source: "web",
    created_at: now,
    updated_at: now,
    next_run_at: row.next,
    last_run_at: null,
    last_run_status: row.status,
    last_run_error: null,
    run_count: 0,
  })}`;

it.effect("loads only due tasks and skips corrupt due rows without decoding settled tasks", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-09-09T12:00:00.000Z";
    const secret = "PROMPT-SECRET-DO-NOT-LOG";
    const credential = "CREDENTIAL-SECRET-DO-NOT-LOG";
    for (const row of [
      { id: "due-now", next: now, enabled: 1, status: "never" },
      { id: "", next: now, enabled: 1, status: "never" },
      { id: "   ", next: now, enabled: 1, status: "never" },
      { id: null, next: now, enabled: 1, status: "never" },
      {
        id: "due-earlier",
        next: "2026-09-09T11:00:00.000Z",
        enabled: 1,
        status: "failed",
      },
      { id: "due-bad-date", next: "", enabled: 1, status: "never" },
      {
        id: "due-corrupt",
        next: now,
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      {
        id: "due-cred",
        next: now,
        enabled: 1,
        status: "never",
        scheduleJson: `{"type":"interval","everyMs":"${credential}"}`,
      },
      { id: "disabled", next: now, enabled: 0, status: "never", scheduleJson: "broken" },
      {
        id: "future",
        next: "2026-09-09T12:00:00.001Z",
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      {
        id: "unscheduled",
        next: null,
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      { id: "running", next: now, enabled: 1, status: "running", scheduleJson: "broken" },
    ]) {
      yield* insertRow(sql, { ...row, prompt: secret }, now);
    }
    const warnings: unknown[] = [];
    const tasks = yield* ScheduledTaskService.listDueTasks(DateTime.makeUnsafe(now)).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            warnings.push(message);
          }),
        ]),
      ),
    );
    assert.deepEqual(
      tasks.map((task) => task.id),
      ["due-earlier", "due-now"],
    );
    assert.equal(warnings.length, 6);
    const annotations = warnings.map(
      (warning) => (warning as ReadonlyArray<unknown>)[1] as Record<string, unknown>,
    );
    assert.deepEqual(
      annotations.map((annotation) => annotation.taskId),
      ["due-bad-date", null, "", "   ", "due-corrupt", "due-cred"],
    );
    const causes = annotations.map((annotation) => annotation.cause);
    assert.deepEqual(
      causes.map((cause) => (isScheduledTaskError(cause) ? cause.taskId : undefined)),
      [undefined, undefined, undefined, undefined, "due-corrupt", "due-cred"],
    );
    for (const cause of causes) {
      if (cause !== undefined) assert.isTrue(isScheduledTaskError(cause));
    }
    const rendered = NodeUtil.inspect(annotations, { depth: null });
    assert.isFalse(rendered.includes(secret));
    assert.isFalse(rendered.includes(credential));
    const running = yield* sql<{
      last_run_status: string;
    }>`SELECT last_run_status FROM scheduled_tasks WHERE task_id = 'running'`;
    assert.equal(running[0]?.last_run_status, "running");
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "releases interrupted runs on startup and still executes due tasks, skipping corrupt rows",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-09-09T12:00:00.000Z";
      const hugeInterval = '{"type":"interval","everyMs":9000000000000000}';
      for (const row of [
        { id: "stuck-valid", next: now, status: "running" },
        { id: "stuck-corrupt", next: now, status: "running", scheduleJson: "broken" },
        { id: "stuck-huge", next: now, status: "running", scheduleJson: hugeInterval },
        { id: null, next: now, status: "running" },
        { id: "due-bad-date", next: "", status: "never" },
        { id: "due-healthy", next: now, status: "never" },
        { id: "due-huge", next: now, status: "never", scheduleJson: hugeInterval },
        { id: "due-second", next: now, status: "never" },
        { id: "due-third", next: now, status: "never" },
      ]) {
        yield* insertRow(sql, { ...row, enabled: 1 }, now);
      }

      yield* TestClock.setTime(Date.parse(now) + 1_000);
      const dispatched = yield* Ref.make(0);
      const lastDispatched = yield* Deferred.make<void>();
      const releaseLast = yield* Deferred.make<void>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            Layer.provideMerge(
              ScheduledTasksTestkit.layer,
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: () =>
                    Ref.updateAndGet(dispatched, (n) => n + 1).pipe(
                      Effect.andThen((n) =>
                        n === 4
                          ? Deferred.succeed(lastDispatched, undefined).pipe(
                              Effect.andThen(Deferred.await(releaseLast)),
                            )
                          : Effect.void,
                      ),
                      Effect.andThen(Effect.die(new Error("test launch failure"))),
                    ),
                }),
                Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                  namedProjectsRoot: "/projects",
                  isScratchProject: () => Effect.succeed(false),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                Layer.mock(SecretRequests.SecretRequests)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          );
          // The poll delays before its first pass; advance the frozen clock once.
          yield* TestClock.adjust("6 seconds");
          yield* Deferred.await(lastDispatched);
          const inflight = yield* sql<{
            last_run_status: string;
          }>`SELECT last_run_status FROM scheduled_tasks WHERE task_id = 'due-third'`;
          assert.equal(inflight[0]?.last_run_status, "running");
          yield* Deferred.succeed(releaseLast, undefined);
        }),
      );

      const rows = yield* sql<{
        task_id: string | null;
        last_run_status: string;
        last_run_error: string | null;
        next_run_at: string | null;
        run_count: number;
      }>`SELECT task_id, last_run_status, last_run_error, next_run_at, run_count
       FROM scheduled_tasks ORDER BY task_id`;
      const byId = new Map(rows.map((row) => [row.task_id, row]));
      assert.equal(rows.length, 9);
      assert.equal(byId.get("stuck-valid")?.last_run_status, "failed");
      assert.isNotNull(byId.get("stuck-valid")?.next_run_at);
      assert.equal(byId.get("stuck-corrupt")?.last_run_status, "failed");
      assert.equal(byId.get(null)?.last_run_status, "failed");
      const stuckHuge = byId.get("stuck-huge");
      assert.equal(stuckHuge?.last_run_status, "failed");
      assert.isNull(stuckHuge?.next_run_at);
      for (const id of ["stuck-valid", "stuck-corrupt", "stuck-huge", null]) {
        const row = byId.get(id);
        assert.equal(row?.last_run_error, "Run was interrupted by a server restart.");
        assert.equal(row?.run_count, 1);
      }
      for (const id of ["due-healthy", "due-huge", "due-second"]) {
        const row = byId.get(id);
        assert.equal(row?.last_run_status, "failed");
        assert.isTrue(row?.last_run_error?.includes("test launch failure") === true);
        assert.equal(row?.run_count, 1);
      }
      assert.isNull(byId.get("due-huge")?.next_run_at);
      assert.equal(byId.get("due-bad-date")?.last_run_status, "never");
      assert.equal(byId.get("due-bad-date")?.run_count, 0);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "treats a next_run_at corrupted before the dispatch re-read as not due instead of defecting the poll",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-09-09T12:00:00.000Z";
      for (const row of [
        { id: "run-a", next: now, status: "never" },
        { id: "run-b-victim", next: now, status: "never" },
        { id: "run-c", next: now, status: "never" },
        { id: "run-d", next: now, status: "never" },
      ]) {
        yield* insertRow(sql, { ...row, enabled: 1 }, now);
      }
      yield* TestClock.setTime(Date.parse(now) + 1_000);
      const dispatched = yield* Ref.make(0);
      const lastDispatched = yield* Deferred.make<void>();
      const releaseLast = yield* Deferred.make<void>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            Layer.provideMerge(
              ScheduledTasksTestkit.layer,
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: () =>
                    Ref.updateAndGet(dispatched, (n) => n + 1).pipe(
                      Effect.andThen((n) =>
                        n === 1
                          ? sql`UPDATE scheduled_tasks
                                SET next_run_at = ''
                                WHERE task_id = 'run-b-victim'`.pipe(Effect.asVoid, Effect.orDie)
                          : n === 3
                            ? Deferred.succeed(lastDispatched, undefined).pipe(
                                Effect.andThen(Deferred.await(releaseLast)),
                              )
                            : Effect.void,
                      ),
                      Effect.andThen(Effect.die(new Error("test launch failure"))),
                    ),
                }),
                Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                  namedProjectsRoot: "/projects",
                  isScratchProject: () => Effect.succeed(false),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                Layer.mock(SecretRequests.SecretRequests)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          );
          yield* TestClock.adjust("6 seconds");
          yield* Deferred.await(lastDispatched);
          assert.equal(yield* Ref.get(dispatched), 3);
          const rows = yield* sql<{
            task_id: string;
            last_run_status: string;
            next_run_at: string | null;
            run_count: number;
          }>`SELECT task_id, last_run_status, next_run_at, run_count
             FROM scheduled_tasks ORDER BY task_id`;
          const byId = new Map(rows.map((row) => [row.task_id, row]));
          const victim = byId.get("run-b-victim");
          assert.equal(victim?.last_run_status, "never");
          assert.equal(victim?.run_count, 0);
          assert.equal(victim?.next_run_at, "");
          for (const id of ["run-a", "run-c"]) {
            const row = byId.get(id);
            assert.equal(row?.last_run_status, "failed");
            assert.equal(row?.run_count, 1);
          }
          yield* Deferred.succeed(releaseLast, undefined);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("thread cleanup notifies subscribers and a finishing run cannot recreate the task", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const subscribed = yield* Deferred.make<void>();
    const running = yield* Deferred.make<void>();
    const removed = yield* Deferred.make<void>();
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(Effect.die("test dispatch failure")),
              ),
            getThreadShell: () => Effect.succeed(threadShell(ProjectId.make("project:test"))),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const threadId = ThreadId.make("thread:deleted-during-run");
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:deleted-during-run"),
        title: "Check orchestration",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      yield* service.subscribeList().pipe(
        Stream.runForEach(({ tasks }) => {
          const current = tasks.find((candidate) => candidate.id === task.id);
          if (current === undefined) return Deferred.succeed(removed, undefined);
          return current.lastRunStatus === "running"
            ? Deferred.succeed(running, undefined)
            : Deferred.succeed(subscribed, undefined);
        }),
        Effect.forkChild,
      );
      yield* Deferred.await(subscribed);
      const run = yield* service.runNow({ id: task.id }).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Deferred.await(running);
      const refused = yield* service.runNow({ id: task.id }).pipe(Effect.flip);
      assert.equal(refused.message, "Schedule task is already running.");
      yield* service.deleteForThread(threadId);
      yield* Deferred.await(removed);
      yield* Deferred.succeed(release, undefined);
      assert.include(
        (yield* Fiber.join(run).pipe(Effect.flip)).message,
        "authorized schedule task target changed",
      );
      assert.lengthOf((yield* service.list()).tasks, 0);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { status: "failed", error: "Weekly usage limit reached", heldWarning: false },
  { status: "failed", error: "Weekly usage limit reached", heldWarning: true },
  { status: "interrupted", error: "The run was stopped.", heldWarning: false },
  { status: "cancelled", error: "The run was cancelled.", heldWarning: false },
] as const)("a run that ends $status after its message was accepted records it", (outcome) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:test");
    const ended = yield* Deferred.make<void>();
    const sent = yield* Ref.make("");
    const run = { id: "run:2", status: outcome.status, rootNodeId: "node:root" };
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: (input) => Ref.set(sent, input.messageId).pipe(Effect.as({} as never)),
            getThreadShell: () => Effect.succeed(threadShell(projectId)),
            getProjectThreadRecords: () =>
              Effect.map(
                Ref.get(sent),
                (userMessageId) =>
                  ({
                    runs: [
                      { id: "run:1", status: "completed", userMessageId: "message:earlier" },
                      { ...run, userMessageId },
                    ],
                    messages: [{ id: userMessageId, runId: "run:2" }],
                    turnItems: [
                      {
                        type: "error",
                        status: "failed",
                        runId: "run:2",
                        nodeId: "node:root",
                        failure: { message: "Weekly usage limit reached" },
                      },
                    ],
                  }) as never,
              ),
            waitForThread: (input) =>
              Deferred.await(ended).pipe(
                Effect.as({
                  threadId: input.threadId,
                  run: { ...run, id: input.runId, userMessageId: "" },
                  timedOut: false,
                } as never),
              ),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:quota"),
        title: "Quota bookkeeping",
        prompt: "Update the notes",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        threadId: ThreadId.make("thread:quota"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      yield* service.runNow({ id: task.id });
      if (outcome.heldWarning) {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE scheduled_tasks SET last_run_status = 'failed',
          last_run_error = 'A previous occurrence is held in the thread queue. Resume or remove it to run this task again.'
          WHERE task_id = ${task.id}`;
      }
      const failed = yield* service.subscribeList().pipe(
        Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
        Stream.filter((current) => current?.lastRunError === outcome.error),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* Deferred.succeed(ended, undefined);
      const recorded = Option.getOrUndefined(yield* Fiber.join(failed));
      assert.equal(recorded?.lastRunError, outcome.error);
      assert.equal(recorded?.runCount, 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a one-time task is removed once its turn completes", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const projectId = ProjectId.make("project:test");
    const ended = yield* Deferred.make<void>();
    const sent = yield* Ref.make("");
    const run = { id: "run:1", status: "completed", rootNodeId: "node:root" };
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: (input) => Ref.set(sent, input.messageId).pipe(Effect.as({} as never)),
            getThreadShell: () => Effect.succeed(threadShell(projectId)),
            getProjectThreadRecords: () =>
              Effect.map(
                Ref.get(sent),
                (userMessageId) => ({ runs: [{ ...run, userMessageId }] }) as never,
              ),
            waitForThread: (input) =>
              Deferred.await(ended).pipe(
                Effect.as({ threadId: input.threadId, run, timedOut: false } as never),
              ),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:once"),
        title: "Release notes",
        prompt: "Draft the release notes",
        enabled: true,
        schedule: { type: "once", runAt: "2026-11-01T07:01:00.000Z" },
        projectId,
        threadId: ThreadId.make("thread:once"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const dispatched = service.subscribeList().pipe(
        Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
        Stream.filter((current) => current?.lastRunStatus === "succeeded"),
        Stream.runHead,
      );
      const removed = service.subscribeList().pipe(
        Stream.filter(({ tasks }) => tasks.every((candidate) => candidate.id !== task.id)),
        Stream.runHead,
      );
      const recorded = yield* Effect.forkChild(dispatched);
      const gone = yield* Effect.forkChild(removed);
      yield* TestClock.adjust("2 minutes");
      // The dispatch alone keeps it: the turn can still fail.
      assert.isNull(Option.getOrThrow(yield* Fiber.join(recorded))?.nextRunAt);
      yield* Deferred.succeed(ended, undefined);
      yield* Fiber.join(gone);
      assert.lengthOf((yield* service.list()).tasks, 0);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a paused one-time task run by hand before its time is kept", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const projectId = ProjectId.make("project:test");
    const ended = yield* Deferred.make<void>();
    const outcomeRead = yield* Deferred.make<void>();
    const sent = yield* Ref.make("");
    const run = { id: "run:1", status: "completed", rootNodeId: "node:root" };
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: (input) => Ref.set(sent, input.messageId).pipe(Effect.as({} as never)),
            getThreadShell: () => Effect.succeed(threadShell(projectId)),
            getProjectThreadRecords: () =>
              Effect.map(
                Ref.get(sent),
                (userMessageId) => ({ runs: [{ ...run, userMessageId }] }) as never,
              ),
            waitForThread: (input) =>
              Deferred.await(ended).pipe(
                Effect.tap(() => Deferred.succeed(outcomeRead, undefined)),
                Effect.as({ threadId: input.threadId, run, timedOut: false } as never),
              ),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:paused-once"),
        title: "Release notes",
        prompt: "Draft the release notes",
        enabled: true,
        schedule: { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
        projectId,
        threadId: ThreadId.make("thread:once"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      yield* service.setEnabled({ id: task.id, enabled: false });
      yield* service.runNow({ id: task.id });
      yield* Deferred.succeed(ended, undefined);
      yield* Deferred.await(outcomeRead);
      yield* TestClock.adjust("1 second");
      const [kept] = (yield* service.list()).tasks;
      assert.equal(kept?.id, task.id);
      assert.equal(kept?.runCount, 1);
      const resumed = yield* service.setEnabled({ id: task.id, enabled: true });
      assert.equal(resumed.task.nextRunAt, "2026-11-01T08:00:00.000Z");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a reserved bound run refuses to follow its thread into a different project", () =>
  Effect.gen(function* () {
    const scratch = ProjectId.make("project:scratch");
    const promoted = ProjectId.make("project:promoted");
    const sends = yield* Ref.make(0);
    const sql = yield* SqlClient.SqlClient;
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: () =>
              Ref.update(sends, (count) => count + 1).pipe(Effect.as({} as never)),
            getThreadShell: () =>
              Effect.gen(function* () {
                const [running] =
                  yield* sql`SELECT 1 FROM scheduled_tasks WHERE last_run_status = 'running'`.pipe(
                    Effect.orDie,
                  );
                return threadShell(running === undefined ? scratch : promoted);
              }),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const threadId = ThreadId.make("thread:promoted-during-run");
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:promoted-during-run"),
        title: "Check in",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: scratch,
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });

      const result = yield* service.runNow({ id: task.id });

      assert.isNull(result.threadId);
      assert.equal(result.task.lastRunStatus, "failed");
      assert.include(result.task.lastRunError, "different project");
      assert.equal(yield* Ref.get(sends), 0);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a fresh-session task launches one thread, then starts each later run fresh in it", () =>
  Effect.gen(function* () {
    const launches = yield* Ref.make(0);
    const sends = yield* Ref.make<Array<{ threadId: ThreadId; freshContext?: boolean }>>([]);
    const launched = ThreadId.make("thread:fresh-session-task");
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Ref.update(launches, (n) => n + 1).pipe(
                Effect.as({ threadId: launched, resumed: false } as never),
              ),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: () =>
              Effect.succeed({
                deletedAt: null,
                archivedAt: null,
                projectId: ProjectId.make("project:test"),
              } as never),
            sendToThread: (input) =>
              Ref.update(sends, (all) => [
                ...all,
                {
                  threadId: input.threadId,
                  ...(input.freshContext === undefined ? {} : { freshContext: input.freshContext }),
                },
              ]).pipe(Effect.as({} as never)),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const input = {
        id: ScheduledTaskId.make("task:fresh-session"),
        title: "Triage",
        prompt: "Triage new issues",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      } as const;
      yield* service.upsert({ ...input, threadMode: "fresh_session" });

      assert.equal((yield* service.runNow({ id: input.id })).threadId, launched);
      // A form opened before the first run saves no thread; the binding stays.
      const { task } = yield* service.upsert({
        ...input,
        threadId: null,
        threadMode: "fresh_session",
      });
      assert.equal(task.threadId, launched);
      assert.equal(task.threadMode, "fresh_session");
      // A client that predates thread modes sends neither; both stay.
      const legacy = yield* service.upsert({ ...input, threadId: null });
      assert.equal(legacy.task.threadId, launched);
      assert.equal(legacy.task.threadMode, "fresh_session");
      yield* service.runNow({ id: input.id });

      assert.equal(yield* Ref.get(launches), 1);
      assert.deepEqual(yield* Ref.get(sends), [{ threadId: launched, freshContext: true }]);
      // Its thread stays in the old project, so moving the task leaves it for a new one.
      const moved = yield* service.upsert({
        ...input,
        projectId: ProjectId.make("project:moved"),
        threadId: launched,
      });
      assert.equal(moved.task.threadId, null);
      assert.equal(moved.task.threadMode, "fresh_session");
      const unbound = yield* service.upsert({ ...input, threadMode: "new_thread" });
      assert.equal(unbound.task.threadId, null);
      // Clearing the thread keeps the mode, so the next run starts a thread for later runs.
      yield* service.upsert({ ...input, threadId: launched, threadMode: "continue" });
      const cleared = yield* service.upsert({
        ...input,
        threadId: null,
        unbindThread: true,
        threadMode: "continue",
      });
      assert.equal(cleared.task.threadId, null);
      assert.equal(cleared.task.threadMode, "continue");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a refused dispatch records its refusal, and opaque causes stay generic", () =>
  Effect.gen(function* () {
    const refusal = "Thread thread:refused was stopped.";
    const refused = (cause: unknown) =>
      new OrchestratorDispatchError({
        commandId: CommandId.make("command:refused"),
        commandType: "message.dispatch",
        cause,
      });
    const generic = refused(undefined).message;
    const cases = [
      [refusal, refusal],
      ["   ", generic],
      [new Error("private-nested-secret"), generic],
    ] as const;
    const failure = yield* Ref.make<unknown>(undefined);
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: () => Effect.succeed(threadShell(ProjectId.make("project:test"))),
            sendToThread: () =>
              Ref.get(failure).pipe(Effect.flatMap((cause) => Effect.fail(refused(cause)))),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:refused"),
        title: "Refused dispatch",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        threadId: ThreadId.make("thread:refused"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      for (const [cause, expected] of cases) {
        yield* Ref.set(failure, cause);
        const result = yield* service.runNow({ id: task.id });
        assert.equal(result.task.lastRunStatus, "failed");
        assert.equal(result.task.lastRunError, expected);
      }
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a first run whose thread was deleted before it bound removes the task", () =>
  Effect.gen(function* () {
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Effect.succeed({
                threadId: ThreadId.make("thread:deleted"),
                resumed: false,
              } as never),
          }),
          // Deleted before the binding landed, so its cleanup found no task to remove.
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: () =>
              Effect.succeed({ deletedAt: DateTime.makeUnsafe("2026-11-03T00:00:00Z") } as never),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:thread-deleted-mid-launch"),
        title: "Triage",
        prompt: "Triage new issues",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        threadMode: "continue",
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const result = yield* service.runNow({ id: task.id }).pipe(Effect.flip);
      assert.include(result.message, "authorized schedule task target changed");
      assert.deepEqual((yield* service.list()).tasks, []);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const pendingLaunchChanges = [
  "recreated under the same id",
  "moved to another project",
  "moved away and back",
] as const;
it.effect.each(pendingLaunchChanges)(
  "a first run does not bind its thread when the scheduled task was %s",
  (change) =>
    Effect.gen(function* () {
      const launching = yield* Deferred.make<void>();
      const proceed = yield* Deferred.make<void>();
      const layer = ScheduledTasksTestkit.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              launch: () =>
                Deferred.succeed(launching, undefined).pipe(
                  Effect.andThen(Deferred.await(proceed)),
                  Effect.as({
                    threadId: ThreadId.make("thread:old-generation"),
                    resumed: false,
                  } as never),
                ),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            NodeCrypto.layer,
            Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const input = {
          id: ScheduledTaskId.make("task:recreated-mid-launch"),
          title: "Triage",
          prompt: "Triage new issues",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: ProjectId.make("project:test"),
          threadMode: "fresh_session",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        } as const;
        const { task: authorized } = yield* service.upsert(input);
        const run = yield* Effect.forkChild(
          service.runNow({ id: input.id }, authorized).pipe(Effect.flip),
        );
        yield* Deferred.await(launching);
        if (change === "recreated under the same id") {
          yield* service.delete({ id: input.id });
          yield* TestClock.adjust("1 second");
          yield* service.upsert(input);
        } else {
          yield* service.upsert({ ...input, projectId: ProjectId.make("project:moved") });
          if (change === "moved away and back") yield* service.upsert(input);
        }
        const before = (yield* service.list()).tasks;
        yield* Deferred.succeed(proceed, undefined);
        assert.include(
          (yield* Fiber.join(run)).message,
          change === "moved away and back"
            ? "authorized schedule task run changed"
            : "authorized schedule task target changed",
        );
        assert.deepEqual((yield* service.list()).tasks, before);

        const replacement = (yield* service.list()).tasks.find((task) => task.id === input.id);
        assert.equal(replacement?.threadId, null);
        assert.isDefined(replacement);
        if (change === "moved away and back") return;
        for (const refused of [
          service.upsert({ ...input, title: "Stale edit" }, authorized).pipe(Effect.asVoid),
          service.delete({ id: input.id }, authorized).pipe(Effect.asVoid),
          service.runNow({ id: input.id }, authorized).pipe(Effect.asVoid),
        ]) {
          assert.include(
            (yield* refused.pipe(Effect.flip)).message,
            "authorized schedule task target changed",
          );
        }
        const { task: updated } = yield* service.upsert(
          {
            ...input,
            projectId: replacement!.projectId,
            title: "Authorized edit",
          },
          replacement,
        );
        assert.equal(updated.title, "Authorized edit");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const occurrenceTime = "2026-11-01T07:01:00.000Z";
const occurrenceInput = {
  id: ScheduledTaskId.make("task:retarget-occurrence"),
  title: "Triage",
  prompt: "Triage new issues",
  enabled: true,
  schedule: { type: "once", runAt: occurrenceTime },
  projectId: ProjectId.make("project:original"),
  threadMode: "continue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
} satisfies ScheduledTaskUpsertInput;
const occurrenceThread = ThreadId.make("thread:scheduled-occurrence");

const scheduledOccurrenceFixture = Effect.fn("ScheduledTaskServiceTest.scheduledOccurrenceFixture")(
  function* (
    dispatch: Effect.Effect<void>,
    options?: { readonly isScratchProject?: Effect.Effect<boolean> },
  ) {
    const project = yield* Ref.make(occurrenceInput.projectId);
    const launchedProjects = yield* Ref.make<Array<ProjectId | undefined>>([]);
    const poll = yield* Ref.make(Effect.void);
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: (launchInput) =>
              Ref.update(launchedProjects, (list) => [...list, launchInput.projectId]).pipe(
                Effect.andThen(dispatch),
                Effect.as({ threadId: occurrenceThread, resumed: false } as never),
              ),
            isNonGitProject: () => Effect.succeed(false),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: () => dispatch.pipe(Effect.as({} as never)),
            getThreadShell: () => Ref.get(project).pipe(Effect.map((id) => threadShell(id))),
            getThreadRecords: () => Effect.succeed({ runs: [] } as never),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => options?.isScratchProject ?? Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, run: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                if (name !== "scheduled-tasks") return;
                const context = yield* Effect.context<R>();
                yield* Ref.set(poll, run.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
        ),
      ),
    );
    return { layer, project, launchedProjects, poll: Ref.get(poll).pipe(Effect.flatten) };
  },
);

it.effect.each([1, 71])("records the actual cursor coverage for %i due task occurrences", (count) =>
  Effect.gen(function* () {
    const boot = Date.parse(occurrenceTime) - 60_000;
    yield* TestClock.setTime(boot);
    const sql = yield* SqlClient.SqlClient;
    const { layer, poll } = yield* scheduledOccurrenceFixture(
      Effect.die("An observation-only scheduled task must not launch a thread"),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        ...occurrenceInput,
        schedule: { type: "interval", everyMs: 60_000 },
      });
      const subscriptionId = scheduledTaskSubscriptionId(task);
      yield* createSubscriptionInTx({
        subscriptionId,
        sourceKind: "schedule",
        targetKey: task.id,
        credentialScopeKey: subscriptionId,
        filterDigest: "schedule",
        ownerKind: "project",
        ownerId: task.projectId,
        projectId: task.projectId,
        exclusiveBotId: null,
        schedule: { type: "interval", everyMs: 60_000 },
        nextDueAt: null,
        status: "active",
        createdAt: task.createdAt,
        updatedAt: task.createdAt,
      });
      const first = DateTime.formatIso(
        DateTime.makeUnsafe(Date.parse(occurrenceTime) - (count - 1) * 60_000),
      );
      yield* sql`UPDATE scheduled_tasks SET next_run_at = ${first} WHERE task_id = ${task.id}`;
      yield* TestClock.adjust("1 minute");
      yield* poll;
      const cursor = yield* readCursorInTx(subscriptionId);
      assert.equal(cursor?.coveredFromAt, occurrenceTime);
      assert.equal(cursor?.coveredThroughAt, occurrenceTime);
      assert.equal(cursor?.cursorValue, occurrenceTime);
      if (count === 1) {
        assert.equal(cursor?.coverageMode, "full_catchup");
        assert.isNull(cursor?.gapReason);
      } else {
        assert.equal(cursor?.coverageMode, "history_gap");
        assert.include(cursor?.gapReason, `exceeded 64 occurrences from ${first}`);
      }
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("records a due Automation occurrence whose execution grant is missing", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("grant-scheduled-wake");
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-11-26T00:00:00.000Z";
    yield* sql`
      INSERT INTO exodus_current_bindings (
        binding_id, conversation_id, bot_id, binding_kind, version, updated_at
      ) VALUES (${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 1, ${now})
    `;
    yield* TestClock.setTime(Date.parse(now));
    const sends = yield* Ref.make(0);
    const poll = yield* Ref.make(Effect.void);
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.succeed(ObservationExecutionAdmission, {
          work: {
            startWorker: () => Ref.update(sends, (count) => count + 1).pipe(
              Effect.andThen(Effect.die("A grantless rule must never admit a Worker")),
            ),
          },
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Effect.die("An observation-backed scheduled task must not launch a thread"),
            isNonGitProject: () => Effect.succeed(false),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: () => Effect.succeed(threadShell(projectA)),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, run: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                if (name !== "scheduled-tasks") return;
                const context = yield* Effect.context<R>();
                yield* Ref.set(poll, run.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:scheduled-wake"),
        title: "Wake the Bot",
        prompt: "Inspect due work",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: projectA,
        threadMode: "continue",
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const subscriptionId = scheduledTaskSubscriptionId(task);
      const subscription = yield* createSubscriptionInTx({
        subscriptionId,
        sourceKind: "schedule",
        targetKey: task.id,
        credentialScopeKey: subscriptionId,
        filterDigest: "scheduled-task",
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
        exclusiveBotId: botId,
        schedule: { type: "interval", everyMs: 60_000 },
        nextDueAt: null,
        status: "active",
        createdAt: task.createdAt,
        updatedAt: task.createdAt,
      });
      yield* createRuleInTx({
        ruleId: ObservationRuleId.make(subscription.subscriptionId),
        subscriptionId: subscription.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: botId,
        targetProjectId: projectA,
        workflowName: null,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect due work",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 10,
        quotaWindowMs: 3_600_000,
        status: "active",
        createdAt: task.createdAt,
        updatedAt: task.createdAt,
      });
      yield* TestClock.adjust("1 minute");
      yield* Ref.get(poll).pipe(Effect.flatten);
      assert.equal(yield* Ref.get(sends), 0);
      assert.deepEqual(
        yield* sql<{ status: string }>`
          SELECT status FROM exodus_observation_deliveries
          WHERE subscription_id = ${subscriptionId} AND channel = 'worker_execution'
        `,
        [{ status: "denied_auth" }],
      );
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect.each(["due one-time", "early manual", "moved one-time", "moved interval"] as const)(
  "retargets a %s run without dispatching its occurrence twice",
  (scenario) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const proceed = yield* Deferred.make<void>();
      const sends = yield* Ref.make(0);
      const { layer, project, launchedProjects, poll } = yield* scheduledOccurrenceFixture(
        Ref.update(sends, (count) => count + 1).pipe(
          Effect.andThen(Deferred.succeed(started, undefined)),
          Effect.andThen(Deferred.await(proceed)),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const moved = scenario === "moved one-time" || scenario === "moved interval";
        const input = {
          ...occurrenceInput,
          ...(moved ? { threadId: occurrenceThread } : {}),
          ...(scenario === "moved interval"
            ? { schedule: { type: "interval" as const, everyMs: 60_000 } }
            : {}),
        };
        const destination = ProjectId.make("project:retargeted");
        yield* TestClock.setTime(Date.parse(occurrenceTime) - 60_000);
        const { task } = yield* service.upsert(input);
        const manual = scenario === "early manual";
        if (!manual) yield* TestClock.adjust("1 minute");
        const running = yield* Effect.forkChild(
          manual ? service.runNow({ id: task.id }).pipe(Effect.flip, Effect.asVoid) : poll,
        );
        yield* Deferred.await(started);
        // Advance an early manual run past the scheduled one-time runAt before retargeting.
        if (manual) yield* TestClock.adjust("65 seconds");
        if (moved) {
          yield* Ref.set(project, destination);
          yield* service.moveThreadTasks({ threadIds: [occurrenceThread], projectId: destination });
        } else yield* service.upsert({ ...input, projectId: destination });
        yield* Deferred.succeed(proceed, undefined);
        yield* Fiber.join(running);
        const [beforePoll] = (yield* service.list()).tasks;
        assert.equal(yield* Ref.get(sends), 1);
        assert.equal(beforePoll?.projectId, destination);
        assert.equal(beforePoll?.lastRunStatus, "failed");
        assert.equal(beforePoll?.enabled, true);
        assert.equal(
          beforePoll?.nextRunAt,
          manual
            ? occurrenceTime
            : scenario === "moved interval"
              ? "2026-11-01T07:02:00.000Z"
              : null,
        );
        yield* poll;
        if (manual) {
          assert.equal(yield* Ref.get(sends), 2);
          assert.deepEqual(yield* Ref.get(launchedProjects), [
            occurrenceInput.projectId,
            destination,
          ]);
          const [afterManualScheduled] = (yield* service.list()).tasks;
          assert.equal(afterManualScheduled?.nextRunAt, null);
          assert.equal(afterManualScheduled?.lastRunStatus, "succeeded");
          yield* poll;
          assert.equal(yield* Ref.get(sends), 2);
        } else {
          assert.equal(yield* Ref.get(sends), 1);
        }
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps nextRunAt consistent when an enabled one-time save races a pause", () =>
  Effect.gen(function* () {
    const armed = yield* Ref.make(false);
    const savePaused = yield* Deferred.make<void>();
    const releaseSave = yield* Deferred.make<void>();
    const { layer } = yield* scheduledOccurrenceFixture(Effect.void, {
      isScratchProject: Effect.gen(function* () {
        if (!(yield* Ref.get(armed))) return false;
        yield* Deferred.succeed(savePaused, undefined);
        yield* Deferred.await(releaseSave);
        return false;
      }),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const worktreeInput = {
        ...occurrenceInput,
        workspaceStrategy: { type: "worktree" as const, baseRef: "main" },
      };
      yield* TestClock.setTime(Date.parse(occurrenceTime) - 60_000);
      const { task } = yield* service.upsert(worktreeInput);
      yield* Ref.set(armed, true);
      const racingSave = yield* Effect.forkChild(
        service.upsert({ ...worktreeInput, title: "Updated while pausing" }),
      );
      yield* Deferred.await(savePaused);
      yield* service.setEnabled({ id: task.id, enabled: false });
      yield* Deferred.succeed(releaseSave, undefined);
      const { task: saved } = yield* Fiber.join(racingSave);
      assert.equal(saved.enabled, true);
      assert.equal(saved.nextRunAt, occurrenceTime);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "keeps a consumed one-time run from dispatching twice under overlapping retarget saves",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const proceed = yield* Deferred.make<void>();
      const sends = yield* Ref.make(0);
      const armed = yield* Ref.make(false);
      const waiting = yield* Ref.make(0);
      const releaseSaves = yield* Deferred.make<void>();
      const { layer, poll } = yield* scheduledOccurrenceFixture(
        Ref.update(sends, (count) => count + 1).pipe(
          Effect.andThen(Deferred.succeed(started, undefined)),
          Effect.andThen(Deferred.await(proceed)),
        ),
        {
          isScratchProject: Effect.gen(function* () {
            if (!(yield* Ref.get(armed))) return false;
            const arrived = yield* Ref.updateAndGet(waiting, (count) => count + 1);
            if (arrived >= 2) yield* Deferred.succeed(releaseSaves, undefined);
            yield* Deferred.await(releaseSaves);
            return false;
          }),
        },
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const worktreeInput = {
          ...occurrenceInput,
          workspaceStrategy: { type: "worktree" as const, baseRef: "main" },
        };
        const destination = ProjectId.make("project:retargeted");
        yield* TestClock.setTime(Date.parse(occurrenceTime) - 60_000);
        yield* service.upsert(worktreeInput);
        yield* TestClock.adjust("1 minute");
        const running = yield* Effect.forkChild(poll);
        yield* Deferred.await(started);
        yield* Ref.set(armed, true);
        const firstSave = yield* Effect.forkChild(
          service.upsert({ ...worktreeInput, projectId: destination, title: "First retarget" }),
        );
        const secondSave = yield* Effect.forkChild(
          service.upsert({ ...worktreeInput, projectId: destination, title: "Second retarget" }),
        );
        yield* Fiber.join(firstSave);
        yield* Fiber.join(secondSave);
        yield* Deferred.succeed(proceed, undefined);
        yield* Fiber.join(running);
        yield* poll;
        const [retargeted] = (yield* service.list()).tasks;
        assert.equal(yield* Ref.get(sends), 1);
        assert.equal(retargeted?.projectId, destination);
        assert.equal(retargeted?.lastRunStatus, "failed");
        assert.equal(retargeted?.nextRunAt, null);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("releases an automatic run whose completion write fails after binding", () =>
  Effect.gen(function* () {
    const { layer, poll } = yield* scheduledOccurrenceFixture(Effect.void);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TRIGGER refuse_scheduled_completion
      BEFORE UPDATE OF last_run_status ON scheduled_tasks
      WHEN NEW.last_run_status = 'succeeded'
      BEGIN SELECT RAISE(ABORT, 'test completion failure'); END`;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* TestClock.setTime(Date.parse(occurrenceTime) - 60_000);
      yield* service.upsert(occurrenceInput);
      yield* TestClock.adjust("1 minute");
      yield* poll;
      const [task] = (yield* service.list()).tasks;
      assert.equal(task?.threadId, occurrenceThread);
      assert.equal(task?.lastRunStatus, "failed");
      assert.equal(task?.runCount, 1);
      assert.isNull(task?.nextRunAt);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("checks a task's destination thread only when the destination changes", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const project = ProjectId.make("project:test");
    const otherProject = ProjectId.make("project:other");
    const destination = ThreadId.make("thread:destination");
    const archivedAt = "2026-11-05T00:00:00.000Z";
    const shells = yield* Ref.make<ReadonlyMap<ThreadId, never>>(
      new Map([
        [destination, threadShell(project)],
        [protectedThreadId, threadShell(project)],
        [ThreadId.make("thread:archived"), threadShell(project, { archivedAt })],
        [ThreadId.make("thread:deleted"), threadShell(project, { deletedAt: archivedAt })],
        [ThreadId.make("thread:other-project"), threadShell(otherProject)],
      ]),
    );
    const consumed = yield* Ref.make(0);
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (threadId) =>
              Ref.get(shells).pipe(Effect.map((all) => all.get(threadId) ?? null)),
          }),
          Layer.mock(SecretRequests.SecretRequests)({
            consume: () => Ref.update(consumed, (count) => count + 1).pipe(Effect.as("secret")),
          }),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const id = ScheduledTaskId.make("task:destination");
      const save = (
        threadId: ThreadId,
        schedule: ScheduledTaskUpsertInput["schedule"] = { type: "interval", everyMs: 60_000 },
      ) =>
        service.upsert({
          id,
          title: "Follow up",
          prompt: "Check progress",
          enabled: true,
          schedule,
          projectId: project,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });

      for (const [threadId, message] of [
        ["thread:missing", "That thread no longer exists."],
        ["thread:deleted", "That thread no longer exists."],
        ["thread:archived", "That thread is archived. Unarchive it or pick another destination."],
        ["thread:other-project", "That thread belongs to a different project."],
        [protectedThreadId, "This destination requires an Automation execution rule."],
      ] as const) {
        const refused = yield* save(ThreadId.make(threadId)).pipe(Effect.flip);
        assert.equal(refused.message, message);
      }
      assert.lengthOf((yield* service.list()).tasks, 0);

      // A rejected save must not burn a one-shot secret.
      yield* save(ThreadId.make("thread:missing"), {
        type: "webhook",
        signature: {
          header: "x-signature",
          encoding: "hex",
          prefix: "",
          secretRef: SecretRef.make("secret-ref:00000000000000000000000000000001"),
        },
      }).pipe(Effect.flip);
      assert.equal(yield* Ref.get(consumed), 0);

      yield* save(destination);
      // A task whose thread was archived later stays editable.
      yield* Ref.update(shells, (all) =>
        new Map(all).set(destination, threadShell(project, { archivedAt })),
      );
      assert.equal((yield* save(destination)).task.threadId, destination);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a run interrupted right after it reserves the task does not block the next run", () =>
  Effect.gen(function* () {
    const launches = yield* Ref.make(0);
    const layer = ScheduledTasksTestkit.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Ref.update(launches, (n) => n + 1).pipe(
                Effect.as({ threadId: ThreadId.make("thread:launched"), resumed: false } as never),
              ),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:interrupted-reservation"),
        title: "Check in",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });

      // The reservation is the first Set.add of the task id; interrupt the run right there.
      const add = Set.prototype.add;
      let interrupted = false;
      const first = yield* Effect.gen(function* () {
        using _reserve = vi.spyOn(Set.prototype, "add").mockImplementation(function (
          this: Set<unknown>,
          value: unknown,
        ) {
          const result = add.call(this, value);
          if (value === task.id && !interrupted) {
            interrupted = true;
            Fiber.getCurrent()?.interruptUnsafe();
          }
          return result;
        });
        return yield* service
          .runNow({ id: task.id })
          .pipe(Effect.forkChild, Effect.flatMap(Fiber.await));
      });
      assert.isTrue(interrupted);
      assert.isTrue(Exit.hasInterrupts(first));

      const second = yield* service.runNow({ id: task.id });
      assert.equal(second.threadId, ThreadId.make("thread:launched"));
      assert.equal(yield* Ref.get(launches), 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
