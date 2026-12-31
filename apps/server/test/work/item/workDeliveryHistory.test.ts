import { expect, it } from "@effect/vitest";
import { AuthFilesystemReadScope, AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  BotId,
  DeliveryId,
  EnvironmentId,
  EventId,
  PositiveInt,
  ProjectId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { WorkDeliveryHistoryResponse } from "@exodus/contracts/work";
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
import { readWorkDeliveryHistory } from "../../../src/work/item/history/workDeliveryHistory.ts";
import { layerReaderDatabase, traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";

const t1 = "2026-11-26T00:00:00.000Z";
const t2 = "2026-11-26T00:01:00.000Z";
const t3 = "2026-11-26T00:02:00.000Z";
const owner = BotId.make("delivery-owner");
const archived = BotId.make("delivery-archived");
const deleting = BotId.make("delivery-deleting");
const project = ProjectId.make("project");
const other = ProjectId.make("other");
const host = (id: string) => ({
  getEnvironmentId: Effect.succeed(EnvironmentId.make(id)),
  getDescriptor: Effect.die("Not used by history"),
});
const testLayer = Layer.merge(layer, Layer.succeed(ServerEnvironment, host("delivery-host"))).pipe(
  Layer.provideMerge(layerReaderDatabase.pipe(Layer.provide(layerSqliteMigrator))),
);
const principal = (sessionId = "session") =>
  verifyHumanReadPrincipal({
    sessionId,
    subject: "owner",
    scopes: [AuthOrchestrationReadScope],
  });
const deliveryId = (n: number) =>
  DeliveryId.make("00000000-0000-4000-8000-" + String(n).padStart(12, "0"));
const workId = (n: number) =>
  WorkItemId.make("10000000-0000-4000-8000-" + String(n).padStart(12, "0"));
const pageOf = (value: WorkDeliveryHistoryResponse) => {
  if (value.kind !== "page") throw new Error("Expected delivery page: " + value.kind);
  return value;
};
const ids = (value: WorkDeliveryHistoryResponse) =>
  pageOf(value).items.map((row) => row.deliveryId);

const seed = (legacyDelivery?: DeliveryId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO exodus_bots
    (bot_id,name,identity_color,lifecycle,version,created_at,updated_at,deletion_barrier_at)
  VALUES (${owner},'A','blue','active',1,${t1},${t1},NULL),
    (${archived},'B','blue','archived',1,${t1},${t1},NULL),
    (${deleting},'C','blue','deleting',1,${t1},${t1},${t1})`;
    yield* sql`INSERT INTO exodus_conversations
    (conversation_id,kind,bot_id,version,created_at,updated_at)
  VALUES ('main','main',${owner},1,${t1},${t1})`;
    yield* sql`INSERT INTO exodus_execution_bindings
    (binding_id,conversation_id,bot_id,kind,generation,cwd,thread_id,status,version,created_at,updated_at)
  VALUES ('origin','main',${owner},'bot_main',1,'/scratch','origin-thread','valid',1,${t1},${t1})`;
    for (const [n, bot, status, projectId] of [
      [1, owner, "completed", project],
      [2, archived, "cancelled", other],
      [3, deleting, "completed", project],
      [4, owner, "waiting", project],
    ] as const) {
      const id = workId(n);
      const binding = "worker:" + n;
      const thread = "thread:" + n;
      yield* sql`INSERT INTO exodus_work_items
      (work_item_id,title,goal,completion_condition,origin_conversation_id,origin_binding_id,
       origin_initiator_kind,origin_initiator_bot_id,origin_audience_json,responsible_bot_id,
       project_id,status,waiting_reason,version,created_at,updated_at)
      VALUES (${id}, NULL, ${"goal:" + n},'Done','main','origin','bot',${owner},
        ${JSON.stringify({ kind: "bot_private", botId: owner })},${bot},${projectId},${status},
        ${status === "waiting" ? "user_decision" : null},1,${t1},${t3})`;
      yield* sql`INSERT INTO exodus_execution_bindings
      (binding_id,conversation_id,bot_id,kind,generation,project_id,cwd,thread_id,status,version,created_at,updated_at)
      VALUES (${binding},'main',${owner},'ephemeral_worker',1,${project},'/project',${thread},'valid',1,${t1},${t1})`;
      yield* sql`INSERT INTO exodus_work_attempts
      (attempt_id,work_item_id,attempt_ordinal,binding_id,child_thread_id,launch_mode,phase,terminal_outcome,version,created_at,updated_at)
      VALUES (${"attempt:" + n},${id},1,${binding},${thread},'idle_standalone','result_committed','cancelled',1,${t1},${t2})`;
      yield* sql`UPDATE exodus_work_items SET current_attempt_id=${"attempt:" + n} WHERE work_item_id=${id}`;
    }
    const rows = [
      [deliveryId(1), 1, "result_published", t3],
      [legacyDelivery ?? deliveryId(2), 1, "archived_late_result", t3],
      [deliveryId(3), 1, "waiting_notice", t3],
      [deliveryId(4), 2, "cancelled_notice", t2],
      [deliveryId(5), 3, "cancelled_notice", t3],
      [deliveryId(6), 4, "waiting_notice", t3],
    ] as const;
    for (const [id, n, kind, date] of rows)
      yield* sql`INSERT INTO exodus_work_deliveries
    (delivery_id,work_item_id,attempt_id,kind,target_conversation_id,target_binding_id,published_at,version)
    VALUES (${id},${workId(n)},${"attempt:" + n},${kind},'main','origin',${date},1)`;
  });

it.live(
  "pages every authorized terminal receipt, preserves equal-time identity order and excludes stale waiting notices",
  () =>
    Effect.gen(function* () {
      yield* seed();
      const request = { limit: 1 };
      const trace = traceSqlRouting();
      const first = pageOf(yield* trace.trace(readWorkDeliveryHistory(request, principal())));
      expect(first.items).toEqual([
        {
          deliveryId: deliveryId(1),
          workItemId: workId(1),
          responsibleBotId: owner,
          projectId: project,
          originConversationId: "main",
          targetConversationId: "main",
          title: "goal:1",
          goal: "goal:1",
          kind: "result_published",
          publishedAt: t3,
        },
      ]);
      expect(
        trace.queries.filter(({ query }) => query.includes("COALESCE(w.title,w.goal) AS title")),
      ).toHaveLength(1);
      expect(
        trace.queries.some(
          ({ query }) => query.includes("artifacts_json") || query.includes("result_source_id"),
        ),
      ).toBe(false);
      expect(
        trace.queries
          .filter(
            ({ query }) => query.includes("SELECT") && query.includes("exodus_work_deliveries"),
          )
          .every(({ connection }) => connection === "reader"),
      ).toBe(true);
      expect(first.nextCursor).not.toBeNull();
      const next = { ...request, cursor: first.nextCursor! };
      const second = pageOf(yield* readWorkDeliveryHistory(next, principal()));
      expect(ids(second)).toEqual([deliveryId(2)]);
      expect(second.nextCursor).not.toBeNull();
      const third = pageOf(
        yield* readWorkDeliveryHistory({ ...request, cursor: second.nextCursor! }, principal()),
      );
      expect(ids(third)).toEqual([deliveryId(4)]);
      expect(third.nextCursor).toBeNull();
      expect(
        ids(
          yield* readWorkDeliveryHistory(
            { limit: 50, botId: owner, projectId: project },
            principal(),
          ),
        ),
      ).toEqual([deliveryId(1), deliveryId(2)]);
      expect(
        ids(yield* readWorkDeliveryHistory({ limit: 50, botId: archived }, principal())),
      ).toEqual([deliveryId(4)]);
      expect(yield* readWorkDeliveryHistory(next, undefined)).toEqual({ kind: "denied" });
      expect(
        yield* readWorkDeliveryHistory(
          next,
          verifyHumanReadPrincipal({
            sessionId: "x",
            subject: "owner",
            scopes: [AuthFilesystemReadScope],
          }),
        ),
      ).toEqual({ kind: "denied" });
      expect(yield* readWorkDeliveryHistory(next, principal("another"))).toEqual({
        kind: "invalid_cursor",
      });
      expect(yield* readWorkDeliveryHistory({ ...next, projectId: project }, principal())).toEqual({
        kind: "invalid_cursor",
      });
      expect(
        yield* readWorkDeliveryHistory(next, principal()).pipe(
          Effect.provideService(ServerEnvironment, host("other")),
        ),
      ).toEqual({ kind: "invalid_cursor" });
      const sql = yield* SqlClient.SqlClient;
      const events = yield* OrchestrationEventStore;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_bots SET lifecycle='deleting',deletion_barrier_at=${t3},version=2 WHERE bot_id=${archived}`;
          yield* events.appendExodusEvents([
            {
              eventId: EventId.make("archive-removal"),
              requestId: null,
              occurredAt: t3,
              change: {
                kind: "remove",
                key: { entity: "bot", botId: archived },
                version: PositiveInt.make(2),
              },
            },
          ]);
        }),
      );
      expect(yield* readWorkDeliveryHistory(next, principal())).toEqual({ kind: "stale_cursor" });
      expect(ids(yield* readWorkDeliveryHistory({ limit: 50 }, principal()))).toEqual([
        deliveryId(1),
        deliveryId(2),
      ]);
      const [receipt] = yield* sql<{
        observedAt: string | null;
        userViewedAt: string | null;
      }>`SELECT observed_at AS observedAt,user_viewed_at AS userViewedAt FROM exodus_work_deliveries WHERE delivery_id=${deliveryId(1)}`;
      expect(receipt).toEqual({ observedAt: null, userViewedAt: null });
    }).pipe(Effect.provide(testLayer)),
);

it.live(
  "preserves the existing comparator for legacy delivery identifiers without truncating keys",
  () =>
    Effect.gen(function* () {
      const legacy = DeliveryId.make("older-Z".repeat(400));
      yield* seed(legacy);
      const expected = [deliveryId(1), legacy].toSorted((a, b) => a.localeCompare(b));
      const first = pageOf(yield* readWorkDeliveryHistory({ limit: 1 }, principal()));
      expect(ids(first)).toEqual([expected[0]]);
      expect(first.nextCursor!.length).toBeLessThan(2048);
      const second = pageOf(
        yield* readWorkDeliveryHistory({ limit: 1, cursor: first.nextCursor! }, principal()),
      );
      expect(ids(second)).toEqual([expected[1]]);
      const third = yield* readWorkDeliveryHistory(
        { limit: 1, cursor: second.nextCursor! },
        principal(),
      );
      expect(ids(third)).toEqual([deliveryId(4)]);
    }).pipe(Effect.provide(testLayer)),
);
