import { expect, it } from "@effect/vitest";
import { AuthFilesystemReadScope, AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  AutomationReportId,
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  EntityVersion,
  EventId,
  PositiveInt,
  ProjectId,
  ThreadId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { WorkHistoryRequest, WorkHistoryResponse, WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import { ServerEnvironment } from "../../../src/platform/identity/ServerEnvironmentTag.ts";
import {
  OrchestrationEventStore,
  layer,
} from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { readWorkBatch } from "../../../src/work/item/history/workBatch.ts";
import { readWorkHistory } from "../../../src/work/item/history/workHistory.ts";
import { readWorkDetail } from "../../../src/work/item/history/workDetail.ts";
import {
  readWorkItemInTx,
  readWorkItemPageInTx,
  readWorkAttemptProjectionPageInTx,
  readHotWorkDeliveryPageInTx,
} from "../../../src/work/item/workReads.ts";
import { workItemChange } from "../../../src/work/item/workStore.ts";
import {
  createProjectionWorkScope,
  needsWorkSnapshotInTx,
} from "../../../src/transport/ws/streams/projectionWorkScope.ts";
import { layerReaderDatabase, traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";

const t1 = "2026-11-26T00:00:00.000Z";
const t2 = "2026-11-26T00:01:00.000Z";
const t3 = "2026-11-26T00:02:00.000Z";
const t4 = "2026-11-26T00:03:00.000Z";
const owner = BotId.make("history-a");
const archived = BotId.make("history-b");
const deleting = BotId.make("history-c");
const project = ProjectId.make("project");
const otherProject = ProjectId.make("another-project");
const main = ConversationId.make("history-main");
const host = (id: string) => ({
  getEnvironmentId: Effect.succeed(EnvironmentId.make(id)),
  getDescriptor: Effect.die("Not used by Work history"),
});
const testLayer = Layer.merge(layer, Layer.succeed(ServerEnvironment, host("history-host"))).pipe(
  Layer.provideMerge(layerReaderDatabase.pipe(Layer.provide(layerSqliteMigrator))),
);
const principal = (sessionId = "session") =>
  verifyHumanReadPrincipal({
    sessionId,
    subject: "owner",
    scopes: [AuthOrchestrationReadScope],
  });
const request: WorkHistoryRequest = { dispatcher: "all", order: "created_asc", limit: 2 };
const workId = (n: number) =>
  WorkItemId.make("00000000-0000-4000-8000-" + String(n).padStart(12, "0"));

const seedIdentity = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_bots
    (bot_id, name, identity_color, lifecycle, version, created_at, updated_at, deletion_barrier_at)
    VALUES
      (${owner}, 'A', 'blue', 'active', 1, ${t1}, ${t1}, NULL),
      (${archived}, 'B', 'blue', 'archived', 1, ${t1}, ${t1}, NULL),
      (${deleting}, 'C', 'blue', 'deleting', 1, ${t1}, ${t1}, ${t1})`;
  yield* sql`INSERT INTO exodus_conversations
    (conversation_id, kind, bot_id, version, created_at, updated_at)
    VALUES (${main}, 'main', ${owner}, 1, ${t1}, ${t1})`;
  yield* sql`INSERT INTO exodus_execution_bindings
    (binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at)
    VALUES ('history-binding', ${main}, ${owner}, 'bot_main', 1, '/scratch', 'history-thread', 'valid', 1, ${t1}, ${t1})`;
});

const appendChange = Effect.fn("HistoryTest.append")(function* (
  id: string,
  change: DomainProjectionChange,
) {
  const events = yield* OrchestrationEventStore;
  yield* events.appendExodusEvents([
    { eventId: EventId.make(id), requestId: null, occurredAt: t4, change },
  ]);
});
const appendItem = Effect.fn("HistoryTest.appendItem")(function* (id: WorkItemId, eventId: string) {
  const item = yield* readWorkItemInTx(id);
  if (!item) return yield* Effect.die("Missing test Work");
  yield* appendChange(eventId, workItemChange(item));
});
const seedItem = Effect.fn("HistoryTest.seedItem")(function* (
  id: WorkItemId,
  status: WorkItem["status"],
  bot = owner,
  createdAt = t1,
  updatedAt = t3,
  projectId = project,
  scope = { conversationId: main, bindingId: BindingId.make("history-binding"), botId: owner },
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`INSERT INTO exodus_work_items
      (work_item_id,title,goal,completion_condition,origin_conversation_id,origin_binding_id,
       origin_initiator_kind,origin_initiator_bot_id,origin_audience_json,responsible_bot_id,
       project_id,status,waiting_reason,version,created_at,updated_at)
      VALUES (${id}, 'Historical Work', ${"goal:" + id}, 'Done', ${scope.conversationId}, ${scope.bindingId},
       'bot', ${scope.botId}, ${JSON.stringify({ kind: "bot_private", botId: scope.botId })}, ${bot},
       ${projectId}, ${status}, ${status === "waiting" ? "user_decision" : null}, 1, ${createdAt}, ${updatedAt})`;
      yield* appendItem(id, "seed:" + id);
    }),
  );
});
const seedCanonical = Effect.gen(function* () {
  yield* seedIdentity;
  yield* seedItem(workId(1), "completed");
  yield* seedItem(workId(2), "cancelled", owner, t1, t4);
  yield* seedItem(workId(3), "completed", archived, t2, t4);
  yield* seedItem(workId(4), "open");
  yield* seedItem(workId(5), "waiting");
  yield* seedItem(workId(6), "rejected", archived);
  yield* seedItem(workId(7), "completed", deleting);
  yield* seedItem(workId(8), "completed", owner, t3, t3, otherProject);
});

const pageOf = (value: WorkHistoryResponse) => {
  if (value.kind !== "page") throw new Error("Expected Work history page: " + value.kind);
  return value;
};
const idsOf = (value: WorkHistoryResponse) =>
  pageOf(value).items.map((item) => item.workItem.workItemId);
const cursorOf = (value: WorkHistoryResponse) => {
  const cursor = pageOf(value).nextCursor;
  if (cursor === null) throw new Error("Expected next page");
  return cursor;
};

it.live(
  "reads a bounded completed/cancelled page and exact all-status counts from the same authorized SQLite snapshot",
  () =>
    Effect.gen(function* () {
      yield* seedCanonical;
      const trace = traceSqlRouting();
      const first = yield* trace.trace(readWorkHistory(request, principal()));
      expect(idsOf(first)).toEqual([workId(1), workId(2)]);
      expect(first).toMatchObject({
        kind: "page",
        totalCount: 7,
        filteredCount: 7,
        completedCount: 4,
        responsibleBotIds: [owner, archived],
      });
      const bodies = trace.queries.filter(({ query }) =>
        query.includes("artifacts_json AS artifactsJson"),
      );
      expect(bodies).toHaveLength(1);
      expect(bodies[0]?.query).toContain("WHERE work_item_id IN");
      expect(bodies[0]?.connection).toBe("reader");
      expect(pageOf(first).items[0]).toEqual(
        yield* readWorkDetail({ workItemId: workId(1) }, principal()),
      );
      const second = yield* readWorkHistory({ ...request, cursor: cursorOf(first) }, principal());
      expect(idsOf(second)).toEqual([workId(3), workId(8)]);
      expect(pageOf(second).nextCursor).toBeNull();
      expect(pageOf(second).asOfSequence).toBe(pageOf(first).asOfSequence);

      const compact = { ...request, order: "updated_desc" } as const;
      const newest = yield* readWorkHistory(compact, principal());
      expect(idsOf(newest)).toEqual([workId(2), workId(3)]);
      expect(
        idsOf(yield* readWorkHistory({ ...compact, cursor: cursorOf(newest) }, principal())),
      ).toEqual([workId(1), workId(8)]);
      const filtered = yield* readWorkHistory(
        { ...request, filter: { projectId: project }, responsibleBotId: owner },
        principal(),
      );
      expect(idsOf(filtered)).toEqual([workId(1), workId(2)]);
      expect(filtered).toMatchObject({
        totalCount: 7,
        filteredCount: 4,
        completedCount: 2,
        responsibleBotIds: [owner, archived],
        nextCursor: null,
      });
      expect(
        yield* readWorkHistory(
          { ...request, filter: { responsibleBotId: archived }, responsibleBotId: owner },
          principal(),
        ),
      ).toMatchObject({
        kind: "page",
        items: [],
        totalCount: 7,
        filteredCount: 0,
        completedCount: 0,
      });
      expect(
        yield* readWorkHistory({ ...request, filter: { status: "waiting" } }, principal()),
      ).toMatchObject({ kind: "page", items: [], filteredCount: 1, completedCount: 0 });
      expect(
        yield* readWorkHistory({ ...request, dispatcher: "automation" }, principal()),
      ).toMatchObject({ kind: "page", items: [], filteredCount: 0, completedCount: 0 });
      expect(
        yield* readWorkHistory(
          { ...request, filter: { originConversationId: main, workItemId: workId(3) } },
          principal(),
        ),
      ).toMatchObject({
        kind: "page",
        items: [{ workItem: { workItemId: workId(3) } }],
        filteredCount: 1,
        completedCount: 1,
      });
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "binds each cursor to the verified session, Host, filter and consistent Work revision",
  () =>
    Effect.gen(function* () {
      yield* seedCanonical;
      const sql = yield* SqlClient.SqlClient;
      const first = yield* readWorkHistory(request, principal());
      const next = { ...request, cursor: cursorOf(first) };
      expect(yield* readWorkHistory(next, undefined)).toEqual({ kind: "denied" });
      expect(
        yield* readWorkHistory(
          next,
          verifyHumanReadPrincipal({
            sessionId: "fs",
            subject: "owner",
            scopes: [AuthFilesystemReadScope],
          }),
        ),
      ).toEqual({ kind: "denied" });
      expect(yield* readWorkHistory(next, principal("different"))).toEqual({
        kind: "invalid_cursor",
      });
      expect(
        yield* readWorkHistory(next, principal()).pipe(
          Effect.provideService(ServerEnvironment, host("other-host")),
        ),
      ).toEqual({ kind: "invalid_cursor" });
      expect(yield* readWorkHistory({ ...next, limit: 1 }, principal())).toEqual({
        kind: "invalid_cursor",
      });
      expect(
        yield* readWorkHistory({ ...next, filter: { projectId: project } }, principal()),
      ).toEqual({ kind: "invalid_cursor" });
      // An unrelated event advances the journal without invalidating this page chain.
      yield* sql.withTransaction(
        appendChange("report", {
          kind: "remove",
          key: { entity: "automation_report", reportId: AutomationReportId.make("r") },
          version: PositiveInt.make(2),
        }),
      );
      const second = yield* readWorkHistory(next, principal());
      expect(idsOf(second)).toEqual([workId(3), workId(8)]);
      expect(pageOf(second).asOfSequence).toBeGreaterThan(pageOf(first).asOfSequence);
      // The next real committed Work change invalidates the old boundary.
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_work_items SET status='cancelled', version=2, updated_at=${t4} WHERE work_item_id=${workId(4)}`;
          yield* appendItem(workId(4), "completed-change");
        }),
      );
      expect(yield* readWorkHistory(next, principal())).toEqual({ kind: "stale_cursor" });
      const restarted = yield* readWorkHistory(request, principal());
      expect(restarted).toMatchObject({ kind: "page", completedCount: 5 });
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_bots SET lifecycle='deleting', deletion_barrier_at=${t4}, version=2 WHERE bot_id=${archived}`;
          yield* appendChange("bot-removal", {
            kind: "remove",
            key: { entity: "bot", botId: archived },
            version: PositiveInt.make(2),
          });
        }),
      );
      expect(
        yield* readWorkHistory({ ...request, cursor: cursorOf(restarted) }, principal()),
      ).toEqual({ kind: "stale_cursor" });
      expect(yield* readWorkHistory(request, principal())).toMatchObject({
        totalCount: 5,
        completedCount: 4,
        responsibleBotIds: [owner],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "keeps the former locale comparator for legacy metadata and only hydrates page rows, including long IDs",
  () =>
    Effect.gen(function* () {
      yield* seedIdentity;
      const rows = [
        { workItemId: WorkItemId.make("legacy-Z"), createdAt: t1, updatedAt: t3 },
        { workItemId: WorkItemId.make("legacy-a"), createdAt: t1, updatedAt: t3 },
        { workItemId: WorkItemId.make("legacy-文字"), createdAt: t1, updatedAt: t4 },
        { workItemId: WorkItemId.make("legacy-é"), createdAt: t1, updatedAt: t3 },
        { workItemId: WorkItemId.make("legacy-é"), createdAt: t1, updatedAt: t3 },
        { workItemId: WorkItemId.make("legacy-" + "x".repeat(3000)), createdAt: t1, updatedAt: t4 },
        { workItemId: workId(1), createdAt: t2, updatedAt: t4 },
        {
          workItemId: WorkItemId.make("legacy-offset"),
          createdAt: t2,
          updatedAt: "2026-11-26T01:00:00+02:00",
        },
        { workItemId: WorkItemId.make("legacy-unknown"), createdAt: t2, updatedAt: "not-recorded" },
      ];
      for (const row of rows)
        yield* seedItem(row.workItemId, "completed", owner, row.createdAt, row.updatedAt);
      const original = rows
        .toSorted((a, b) => Buffer.compare(Buffer.from(a.workItemId), Buffer.from(b.workItemId)))
        .toSorted(
          (a, b) =>
            a.createdAt.localeCompare(b.createdAt) || a.workItemId.localeCompare(b.workItemId),
        );
      for (const order of ["created_asc", "updated_desc", "updated_time_desc"] as const) {
        const expected =
          order === "created_asc"
            ? original
            : order === "updated_desc"
              ? original.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              : original.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        const base: WorkHistoryRequest = { ...request, order, limit: 1 };
        let input = base;
        const seen: WorkItemId[] = [];
        for (let i = 0; i < rows.length; i++) {
          const trace = traceSqlRouting();
          const page = pageOf(yield* trace.trace(readWorkHistory(input, principal())));
          expect(page).toMatchObject({
            totalCount: rows.length,
            filteredCount: rows.length,
            completedCount: rows.length,
          });
          expect(page.items).toHaveLength(1);
          seen.push(...idsOf(page));
          expect(
            trace.queries.filter(({ query }) => query.includes("artifacts_json AS artifactsJson")),
          ).toHaveLength(1);
          if (i === rows.length - 1) expect(page.nextCursor).toBeNull();
          else {
            const cursor = cursorOf(page);
            expect(cursor.length).toBeLessThan(2048);
            input = { ...base, cursor };
          }
        }
        expect(seen).toEqual(expected.map((row) => row.workItemId));
      }
    }).pipe(Effect.provide(testLayer)),
);

it.live("uses the same legacy latest-receipt selection for a history row and exact detail", () =>
  Effect.gen(function* () {
    yield* seedIdentity;
    const id = WorkItemId.make("legacy-work");
    yield* seedItem(id, "cancelled");
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT INTO exodus_execution_bindings
        (binding_id,conversation_id,bot_id,kind,generation,project_id,cwd,thread_id,status,version,created_at,updated_at)
        VALUES ('worker',${main},${owner},'ephemeral_worker',1,${project},'/project','worker-thread','valid',1,${t1},${t1})`;
        yield* sql`INSERT INTO exodus_work_attempts
        (attempt_id,work_item_id,attempt_ordinal,binding_id,child_thread_id,launch_mode,phase,terminal_outcome,version,created_at,updated_at)
        VALUES ('attempt',${id},1,'worker','worker-thread','idle_standalone','result_committed','cancelled',1,${t1},${t2})`;
        yield* sql`UPDATE exodus_work_items SET current_attempt_id='attempt' WHERE work_item_id=${id}`;
        yield* sql`INSERT INTO exodus_work_deliveries
        (delivery_id,work_item_id,attempt_id,kind,target_conversation_id,target_binding_id,published_at,version)
        VALUES ('delivery-é',${id},'attempt','cancelled_notice',${main},'history-binding',${t2},1),
               ('delivery-é',${id},'attempt','waiting_notice',${main},'history-binding',${t2},1)`;
        yield* appendItem(id, "legacy-receipt");
      }),
    );
    const page = pageOf(yield* readWorkHistory(request, principal()));
    expect(page.items[0]).toEqual(yield* readWorkDetail({ workItemId: id }, principal()));
    expect(page.items[0]).toMatchObject({
      currentAttempt: { attemptId: "attempt" },
      workerBinding: { bindingId: "worker" },
      latestDelivery: {
        deliveryId: ["delivery-é", "delivery-é"]
          .toSorted((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
          .toSorted((a, b) => a.localeCompare(b))
          .at(-1),
      },
    });
  }).pipe(Effect.provide(testLayer)),
);

it.live(
  "reads only requested visible anchor rows in exact origin scope and rejects a changed multi-batch boundary",
  () =>
    Effect.gen(function* () {
      yield* seedCanonical;
      const sql = yield* SqlClient.SqlClient;
      const anotherBinding = BindingId.make("history-other-binding");
      const anotherConversation = ConversationId.make("history-other-main");
      const otherConversationBinding = BindingId.make("history-other-main-binding");
      yield* sql`INSERT INTO exodus_conversations
      (conversation_id,kind,bot_id,version,created_at,updated_at)
      VALUES (${anotherConversation},'main',${archived},1,${t1},${t1})`;
      yield* sql`INSERT INTO exodus_execution_bindings
      (binding_id,conversation_id,bot_id,kind,generation,cwd,thread_id,status,version,created_at,updated_at)
      VALUES (${anotherBinding},${main},${owner},'bot_main',2,'/another','history-other-thread','valid',1,${t1},${t1}),
        (${otherConversationBinding},${anotherConversation},${archived},'bot_main',1,'/scratch','other-main-thread','valid',1,${t1},${t1})`;
      yield* seedItem(workId(9), "completed", owner, t1, t3, project, {
        conversationId: main,
        bindingId: anotherBinding,
        botId: owner,
      });
      yield* seedItem(workId(10), "completed", archived, t1, t3, project, {
        conversationId: anotherConversation,
        bindingId: otherConversationBinding,
        botId: archived,
      });
      const input = {
        conversationId: main,
        bindingId: BindingId.make("history-binding"),
        workItemIds: [workId(4), workId(10), workId(1), workId(7), workId(9), workId(99)],
      };
      expect(yield* readWorkBatch(input, undefined)).toEqual({ kind: "denied" });
      const trace = traceSqlRouting();
      const result = yield* trace.trace(readWorkBatch(input, principal()));
      if (result.kind !== "rows") return yield* Effect.die("Expected exact Work batch");
      expect(result.items.map(({ workItem }) => workItem.workItemId)).toEqual([
        workId(4),
        workId(1),
      ]);
      expect(result.items[1]).toEqual(
        yield* readWorkDetail({ workItemId: workId(1) }, principal()),
      );
      expect(
        trace.queries.filter(({ query }) => query.includes("artifacts_json AS artifactsJson")),
      ).toHaveLength(1);
      const second = {
        ...input,
        workItemIds: [workId(2), workId(3)],
        asOfSequence: result.asOfSequence,
      };
      yield* sql.withTransaction(
        appendChange("batch-unrelated", {
          kind: "remove",
          key: { entity: "automation_report", reportId: AutomationReportId.make("batch-report") },
          version: PositiveInt.make(2),
        }),
      );
      expect(yield* readWorkBatch(second, principal())).toMatchObject({
        kind: "rows",
        items: [{ workItem: { workItemId: workId(2) } }, { workItem: { workItemId: workId(3) } }],
      });
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_work_items SET status='cancelled',version=2,updated_at=${t4} WHERE work_item_id=${workId(4)}`;
          yield* appendItem(workId(4), "batch-change");
        }),
      );
      expect(yield* readWorkBatch(second, principal())).toEqual({ kind: "stale" });
      expect(
        yield* readWorkBatch(
          { ...input, workItemIds: [workId(9)], bindingId: anotherBinding },
          principal(),
        ),
      ).toMatchObject({ kind: "rows", items: [{ workItem: { workItemId: workId(9) } }] });
      const fresh = yield* readWorkBatch(input, principal());
      if (fresh.kind !== "rows") return yield* Effect.die("Expected restarted batch");
      yield* sql.withTransaction(
        appendChange("explicit-work-refresh", { kind: "invalidate", scope: "work" }),
      );
      expect(
        yield* readWorkBatch({ ...second, asOfSequence: fresh.asOfSequence }, principal()),
      ).toEqual({ kind: "stale" });
    }).pipe(Effect.provide(testLayer)),
);

const seedProjectThread = Effect.fn("HistoryTest.projectThread")(function* (
  thread: ThreadId,
  projectId: ProjectId,
  deletedAt: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = {
    id: thread,
    projectId,
    title: thread,
    interactionMode: "default",
    runtimeMode: "full-access",
    worktreePath: "/worktrees/" + thread,
    createdAt: t1,
    updatedAt: t2,
    deletedAt,
  };
  yield* sql`INSERT INTO exodus_threads(thread_id,payload_json) VALUES(${thread},${JSON.stringify(payload)})`;
});
const seedProjectAttempt = Effect.fn("HistoryTest.projectAttempt")(function* (
  id: WorkItemId,
  thread: ThreadId,
  bot: BotId,
  projectId: ProjectId,
  ordinal: number,
  terminalOutcome: "completed" | "unknown" = "completed",
) {
  const sql = yield* SqlClient.SqlClient;
  const bindingId = "binding:" + thread;
  const attemptId = "attempt:" + thread;
  yield* sql`INSERT INTO exodus_execution_bindings
    (binding_id,bot_id,kind,generation,project_id,cwd,thread_id,status,version,created_at,updated_at)
    VALUES(${bindingId},${bot},'ephemeral_worker',1,${projectId},${"/worktrees/" + thread},${thread},'valid',1,${t1},${t2})`;
  yield* sql`INSERT INTO exodus_work_attempts
    (attempt_id,work_item_id,attempt_ordinal,binding_id,child_thread_id,launch_mode,phase,terminal_outcome,version,created_at,updated_at)
    VALUES(${attemptId},${id},${ordinal},${bindingId},${thread}, 'idle_standalone', 'result_committed', ${terminalOutcome},1,${t1},${t2})`;
  yield* sql`UPDATE exodus_work_items SET current_attempt_id=${attemptId} WHERE work_item_id=${id}`;
  yield* appendItem(id, "attempt:" + thread);
});
it.live(
  "classifies only exact current local project Worktrees and positively known non-Workers, never missing threads",
  () =>
    Effect.gen(function* () {
      yield* seedIdentity;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES(${project},'Repository','/project','[]',${t1},${t1}),(${otherProject},'Other','/other','[]',${t1},${t1})`;
      const current = ThreadId.make("current-worker");
      const prior = ThreadId.make("old-worker");
      const removedBot = ThreadId.make("deleting-worker");
      const foreign = ThreadId.make("other-worker");
      const remote = ThreadId.make("remote-placeholder");
      const manual = ThreadId.make("manual-copy");
      const manualActive = ThreadId.make("active-manual-copy");
      const removed = ThreadId.make("removed-copy");
      const unknown = ThreadId.make("unknown-copy");
      for (const thread of [current, prior, removedBot, remote, manual, manualActive])
        yield* seedProjectThread(thread, project);
      yield* seedProjectThread(foreign, otherProject);
      yield* seedProjectThread(removed, project, t4);
      yield* seedItem(workId(1), "completed");
      yield* seedItem(workId(2), "completed", deleting);
      yield* seedItem(workId(3), "completed", owner, t1, t3, otherProject);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* seedProjectAttempt(workId(1), prior, owner, project, 1);
          yield* seedProjectAttempt(workId(1), current, owner, project, 2);
          yield* seedProjectAttempt(workId(2), removedBot, deleting, project, 1);
          yield* seedProjectAttempt(workId(3), foreign, owner, otherProject, 1);
          yield* sql`INSERT INTO exodus_execution_bindings
        (binding_id,bot_id,kind,generation,project_id,cwd,thread_id,status,version,created_at,updated_at,environment_id)
        VALUES('remote-worker',${owner},'ephemeral_worker',1,${project},'remote://placeholder',${remote},'valid',1,${t1},${t2},'linked-peer')`;
          const runId = "manual-active-run";
          yield* sql`INSERT INTO exodus_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
        VALUES(${runId},${manualActive},1,'pi','queued',${t2},${JSON.stringify({ id: runId, threadId: manualActive, status: "queued", ordinal: 1, providerThreadId: null, userMessageId: "message", activeAttemptId: null, requestedAt: t2, startedAt: null })})`;
        }),
      );
      const input = {
        projectId: project,
        childThreadIds: [
          current,
          prior,
          removedBot,
          foreign,
          remote,
          manual,
          manualActive,
          removed,
          unknown,
        ],
      };
      expect(yield* readWorkBatch(input, undefined)).toEqual({ kind: "denied" });
      expect(
        yield* readWorkBatch(
          input,
          verifyHumanReadPrincipal({
            sessionId: "fs",
            subject: "owner",
            scopes: [AuthFilesystemReadScope],
          }),
        ),
      ).toEqual({ kind: "denied" });
      const trace = traceSqlRouting();
      const result = yield* trace.trace(readWorkBatch(input, principal()));
      if (result.kind !== "worktree_rows")
        return yield* Effect.die("Expected exact project worktree metadata");
      expect(result.items).toEqual([yield* readWorkDetail({ workItemId: workId(1) }, principal())]);
      expect(result.nonWorkerThreadIds).toEqual([manual]);
      expect(
        trace.queries.filter(({ query }) => query.includes("artifacts_json AS artifactsJson")),
      ).toHaveLength(1);
      expect(
        yield* readWorkBatch({ ...input, projectId: otherProject }, principal()),
      ).toMatchObject({
        kind: "worktree_rows",
        items: [{ workItem: { workItemId: workId(3) } }],
        nonWorkerThreadIds: [],
      });
      yield* sql.withTransaction(
        appendChange("git-refresh", { kind: "invalidate", scope: "work" }),
      );
      expect(
        yield* readWorkBatch({ ...input, asOfSequence: result.asOfSequence }, principal()),
      ).toEqual({ kind: "stale" });
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "filters whole settled viewed Work groups from a real large SQLite snapshot without deleting history",
  () =>
    Effect.gen(function* () {
      yield* seedIdentity;
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (let i = 1; i <= 303; i++) {
            const id = workId(i);
            const thread = ThreadId.make("thread:hot-test:" + i);
            const attempt = "attempt:" + thread;
            yield* seedItem(id, i === 302 ? "waiting" : i === 303 ? "cancelled" : "completed");
            yield* seedProjectAttempt(
              id,
              thread,
              owner,
              project,
              1,
              i === 303 ? "unknown" : "completed",
            );
            yield* sql`INSERT INTO exodus_work_deliveries
           (delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
            kind, published_at, ui_delivered_at, user_viewed_at, version)
           VALUES (${"receipt:" + i},${id},${attempt},${main},'history-binding',
            ${i === 303 ? "cancelled_notice" : "result_published"},${t2},${t2},${i === 301 ? null : t3},1)`;
            if (i === 1)
              yield* sql`INSERT INTO exodus_work_deliveries
           (delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id, kind, published_at, version)
           VALUES ('archived-late:1',${id},${attempt},${main},'history-binding','archived_late_result',${t4},1)`;
          }
        }),
      );
      const [all, hot, hotAttempts, hotReceipts] = yield* sql.withTransaction(
        Effect.all([
          readWorkItemPageInTx(sql, undefined, 500),
          readWorkItemPageInTx(sql, undefined, 500, true),
          readWorkAttemptProjectionPageInTx(sql, undefined, 500, true),
          readHotWorkDeliveryPageInTx(sql, undefined, 500),
        ]),
      );
      expect(all).toHaveLength(303);
      const expected = [workId(301), workId(302), workId(303)];
      expect(hot.map((work) => work.workItemId)).toEqual(expected);
      expect(hotAttempts.map((attempt) => attempt.workItemId).sort()).toEqual(expected);
      expect(hotReceipts.map((receipt) => receipt.workItemId).sort()).toEqual(expected);
      const hotBytes = Buffer.byteLength(JSON.stringify(hot));
      const fullBytes = Buffer.byteLength(JSON.stringify(all));
      expect(hotBytes).toBeLessThan(fullBytes / 50);
      const exact = yield* readWorkItemInTx(workId(1));
      expect(exact?.status).toBe("completed");
      const [count] = yield* sql<{
        readonly total: number;
      }>`SELECT count(*) AS total FROM exodus_work_deliveries`;
      expect(count?.total).toBe(304);
      const history = pageOf(yield* readWorkHistory(request, principal()));
      expect(history.completedCount).toBe(302);
      expect(history.items.some((row) => row.workItem.workItemId === workId(1))).toBe(true);
      // Durable terminal and still-unread records remain in SQLite after a
      // Bot deletion barrier, but must no longer be projected or read as visible.
      yield* sql`UPDATE exodus_bots SET lifecycle='deleting', deletion_barrier_at=${t4},
        version=2 WHERE bot_id=${owner}`;
      expect(yield* readWorkItemPageInTx(sql, undefined, 500, true)).toEqual([]);
      expect(yield* readWorkAttemptProjectionPageInTx(sql, undefined, 500, true)).toEqual([]);
      expect(yield* readHotWorkDeliveryPageInTx(sql, undefined, 500)).toEqual([]);
      expect((yield* readWorkItemPageInTx(sql, undefined, 500)).length).toBe(303);
      expect((yield* readWorkItemInTx(workId(1)))?.status).toBe("completed");
      expect(pageOf(yield* readWorkHistory(request, principal())).completedCount).toBe(0);
      expect(
        yield* needsWorkSnapshotInTx(sql, createProjectionWorkScope(), {
          kind: "remove",
          key: { entity: "bot", botId: owner },
          version: EntityVersion.make(2),
        }),
      ).toBe(true);
    }).pipe(Effect.provide(testLayer)),
);
