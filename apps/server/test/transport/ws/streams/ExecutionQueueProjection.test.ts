import { expect, it } from "@effect/vitest";
import { BindingId, EventId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { withExecutionQueueProjection } from "../../../../src/protocol/projection/ExecutionQueueProjection.ts";
import * as Journal from "../../../../src/platform/sqlite/DomainEvents.ts";
import {
  OrchestrationEventStore,
  layer,
} from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { layerSqliteMigrator } from "../../../../src/composition/startup/migrations/Migrations.ts";
import { makeProjectionSubscription } from "../../../../src/transport/ws/streams/ProjectionStream.ts";
import { layerReaderDatabase } from "../../../testkit/sqlite/SqliteRouting.ts";

const testLayer = layer.pipe(
  Layer.provideMerge(layerReaderDatabase.pipe(Layer.provide(layerSqliteMigrator))),
);
const now = "2026-12-20T00:00:00.000Z";
const run = (threadId: string, status = "queued") => ({
  id: `run:${threadId}`,
  threadId,
  status,
  ordinal: 1,
  providerThreadId: null,
  userMessageId: `message:${threadId}`,
  activeAttemptId: null,
  requestedAt: now,
  startedAt: null,
  executionLocation: { host: "private", cwd: "/private" },
  outputSchema: { description: "private schema" },
});
const appendRun = Effect.fn("QueueProjectionTest.appendRun")(function* (
  threadId: string,
  status = "queued",
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* Journal.insert(sql, [
    {
      eventId: `${threadId}:${status}`,
      aggregateKind: "thread",
      streamId: threadId,
      eventType: status === "queued" ? "run.created" : "run.updated",
      occurredAt: now,
      actorKind: "server",
      payloadJson: JSON.stringify(run(threadId, status)),
    },
  ]);
});
const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_bots
    (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
    VALUES ('bot', 'Bot', 'blue', 'active', 1, ${now}, ${now})`;
  yield* sql`INSERT INTO exodus_conversations
    (conversation_id, kind, bot_id, version, created_at, updated_at)
    VALUES ('main', 'main', 'bot', 1, ${now}, ${now})`;
  yield* sql`INSERT INTO exodus_execution_bindings
    (binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at)
    VALUES ('binding', 'main', 'bot', 'bot_main', 1, '/scratch', 'main', 'valid', 1, ${now}, ${now})`;
  yield* sql`INSERT INTO exodus_current_bindings
    (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
    VALUES ('binding', 'main', 'bot', 'bot_main', 1, ${now})`;
  yield* sql`INSERT INTO exodus_runs
    (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
    VALUES ('run:main', 'main', 1, 'pi', 'queued', ${now}, ${JSON.stringify(run("main"))})`;
});

it.effect(
  "pages visible queues on one log cursor, redacts payloads and replays terminal removals",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const events = yield* OrchestrationEventStore;
      const [created] = yield* appendRun("main");
      yield* appendRun("private-child");
      yield* events.appendExodusEvents([
        {
          eventId: EventId.make("matter-change"),
          requestId: null,
          occurredAt: now,
          change: { kind: "invalidate", scope: "matters" },
        },
      ]);
      const [ended] = yield* appendRun("main", "completed");
      const head = yield* events.latestExodusSequence;
      expect(head).toBe(ended!.sequence);
      const first = yield* events.readExodusEventsPage({
        afterSequence: 0,
        throughSequence: head,
        limit: 1,
      });
      expect(first).toHaveLength(1);
      expect(first[0]?.sequence).toBe(created!.sequence);
      expect(first[0]?.event.change).toMatchObject({
        kind: "upsert",
        entity: { entity: "execution_run", value: { run: { outputSchema: true } } },
      });
      expect(JSON.stringify(first)).not.toContain("private");
      const second = yield* events.readExodusEventsPage({
        afterSequence: first[0]!.sequence,
        throughSequence: head,
        limit: 1,
      });
      expect(second[0]?.event.change).toEqual({ kind: "invalidate", scope: "matters" });
      const third = yield* events.readExodusEventsPage({
        afterSequence: second[0]!.sequence,
        throughSequence: head,
        limit: 1,
      });
      expect(third[0]?.sequence).toBe(ended!.sequence);
      expect(third[0]?.event.change).toEqual({
        kind: "remove",
        key: { entity: "execution_run", runId: "run:main" },
        version: ended!.sequence,
      });
    }).pipe(withExecutionQueueProjection, Effect.provide(testLayer)),
);

it.effect(
  "snapshots canonical queues and resets them when their binding is revoked after synchronization",
  () =>
    Effect.gen(function* () {
      yield* seed;
      yield* appendRun("main");
      const events = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const subscribe = yield* makeProjectionSubscription();
      const snapshots = yield* subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "snapshot" && item.last),
        Stream.runCollect,
      );
      expect(
        snapshots.flatMap((item) =>
          item.kind === "snapshot" ? (item.snapshot.executionRuns ?? []) : [],
        ),
      ).toHaveLength(1);
      expect(JSON.stringify(snapshots)).not.toContain("private");
      const last = snapshots.at(-1);
      if (last?.kind !== "snapshot") return yield* Effect.die("Expected snapshot");
      const revoked = yield* subscribe({ after: last.snapshot.cursor }).pipe(
        Stream.tap((item) =>
          item.kind !== "synchronized"
            ? Effect.void
            : sql
                .withTransaction(
                  Effect.gen(function* () {
                    yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'grant_revoked' WHERE binding_id = 'binding'`;
                    yield* events.appendExodusEvents([
                      {
                        eventId: EventId.make("revoke"),
                        requestId: null,
                        occurredAt: now,
                        change: {
                          kind: "remove",
                          key: { entity: "binding", bindingId: BindingId.make("binding") },
                          version: 2,
                        },
                      },
                    ]);
                  }),
                )
                .pipe(Effect.andThen(events.notifyExodusCommitted)),
        ),
        Stream.filter((item) => item.kind !== "synchronized"),
        Stream.take(1),
        Stream.runCollect,
        Effect.timeout("5 seconds"),
      );
      expect(revoked).toEqual([{ kind: "snapshot_required", reason: "gap" }]);
      const reconnected = yield* subscribe({ after: last.snapshot.cursor }).pipe(
        Stream.take(1),
        Stream.runCollect,
      );
      expect(reconnected).toEqual(revoked);
      const fresh = yield* subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "snapshot" && item.last),
        Stream.runCollect,
      );
      expect(
        fresh.flatMap((item) =>
          item.kind === "snapshot" ? (item.snapshot.executionRuns ?? []) : [],
        ),
      ).toEqual([]);
    }).pipe(withExecutionQueueProjection, Effect.provide(testLayer)),
);

it.effect("projects only the active Room member's effective scope in snapshots and replay", () =>
  Effect.gen(function* () {
    yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const events = yield* OrchestrationEventStore;
    yield* sql`INSERT INTO exodus_bots
      (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES ('coordinator', 'Coordinator', 'blue', 'active', 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_conversations
      (conversation_id, kind, room_id, version, created_at, updated_at)
      VALUES ('conversation', 'room', 'room', 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_rooms
      (room_id, conversation_id, name, coordinator_bot_id, project_id, revision, created_at, updated_at)
      VALUES ('room', 'conversation', 'Room', 'coordinator', 'project', 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_room_members
      (room_id, bot_id, status, revision, joined_at, updated_at)
      VALUES ('room', 'bot', 'active', 1, ${now}, ${now}),
             ('room', 'coordinator', 'active', 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_bot_project_grants
      (bot_id, project_id, status, revision, created_at, updated_at)
      VALUES ('bot', 'project', 'active', 1, ${now}, ${now})`;
    for (const id of ["scoped", "unscoped", "worker"]) {
      const project = id === "scoped" ? "project" : null;
      const kind = id === "worker" ? "ephemeral_worker" : "room_member";
      yield* sql`INSERT INTO exodus_execution_bindings
        (binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
         status, version, created_at, updated_at)
        VALUES (${id}, ${id === "worker" ? null : "conversation"}, 'bot', ${kind},
                ${id === "scoped" ? 2 : 1}, ${project}, '/scratch', ${id}, 'valid', 1, ${now}, ${now})`;
      if (kind === "room_member") {
        yield* sql`INSERT INTO exodus_current_bindings
          (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
          VALUES (${id}, 'conversation', 'bot', ${kind}, ${project}, 1, ${now})`;
      }
      yield* sql`INSERT INTO exodus_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES (${run(id).id}, ${id}, 1, 'pi', 'queued', ${now}, ${JSON.stringify(run(id))})`;
      yield* appendRun(id);
    }
    const subscribe = yield* makeProjectionSubscription();
    const check = Effect.fn("QueueProjectionTest.checkVisibility")(function* (expected: string[]) {
      const pages = yield* subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "snapshot" && item.last),
        Stream.runCollect,
      );
      const ids = pages.flatMap((item) =>
        item.kind === "snapshot"
          ? (item.snapshot.executionRuns ?? []).map(({ run }) => run.threadId)
          : [],
      );
      expect(ids).toEqual(["main", ...expected]);
      const replay = yield* events.readExodusEventsPage({
        afterSequence: 0,
        throughSequence: yield* events.latestExodusSequence,
        limit: 10,
      });
      expect(
        replay.map(({ event: { change } }) =>
          change.kind === "upsert" && change.entity.entity === "execution_run"
            ? change.entity.value.run.threadId
            : null,
        ),
      ).toEqual(expected);
    });
    yield* check(["scoped"]);
    yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked', revision = 2`;
    yield* check(["unscoped"]);
    yield* sql`UPDATE exodus_room_members SET status = 'removed', removed_at = ${now}, revision = 2
               WHERE bot_id = 'bot'`;
    yield* check([]);
  }).pipe(withExecutionQueueProjection, Effect.provide(testLayer)),
);
