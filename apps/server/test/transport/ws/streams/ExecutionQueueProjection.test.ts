import { expect, it } from "@effect/vitest";
import {
  BindingId,
  BotId,
  ConversationId,
  EventId,
  PositiveInt,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  DomainProjectionChange,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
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
import {
  insertMainBindingInTx,
  invalidateMainReplayInTx,
  readCurrentMainBindingInTx,
  readMainSegmentInTx,
  switchMainPointerInTx,
} from "../../../../src/conversation/main/mainStore.ts";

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

const mainId = ConversationId.make("main");
const ownerId = BotId.make("bot");
const appendChanges = Effect.fn("QueueProjectionTest.appendChanges")(function* (
  changes: readonly DomainProjectionChange[],
  at: string,
  prefix: string,
) {
  const events = yield* OrchestrationEventStore;
  yield* events.appendExodusEvents(
    changes.map((change, index) => ({
      eventId: EventId.make(`${prefix}:${index}`),
      requestId: null,
      occurredAt: at,
      change,
    })),
  );
});

const switchTo = Effect.fn("QueueProjectionTest.switchTo")(function* (id: BindingId, at: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const target = yield* readMainSegmentInTx(mainId, ownerId, { bindingId: id });
      if (!target) return yield* Effect.die("Missing tested Main target");
      const old = yield* readCurrentMainBindingInTx(mainId);
      const switched = yield* switchMainPointerInTx(target, old, at);
      yield* appendChanges(switched.changes, at, `switch:${switched.version}`);
    }),
  );
  yield* (yield* OrchestrationEventStore).notifyExodusCommitted;
});

const collectProjection = Effect.fn("QueueProjectionTest.collectProjection")(function* (
  subscribe: Effect.Success<ReturnType<typeof makeProjectionSubscription>>,
  after: ProjectionCursor | null,
) {
  return yield* subscribe({ after }).pipe(
    Stream.takeUntil((item) => item.kind === "synchronized" || item.kind === "snapshot_required"),
    Stream.runCollect,
    Effect.timeout("5 seconds"),
  );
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

it.effect(
  "switches a Main queue atomically on its precise journal cursor and retains safe fallback",
  () =>
    Effect.gen(function* () {
      yield* seed;
      yield* appendRun("main");
      const sql = yield* SqlClient.SqlClient;
      const nextId = BindingId.make("binding:second");
      const nextThread = ThreadId.make("second");
      yield* insertMainBindingInTx({
        bindingId: nextId,
        threadId: nextThread,
        conversationId: mainId,
        botId: ownerId,
        generation: PositiveInt.make(2),
        cwd: "/scratch/second",
        projectId: null,
        now,
      });
      // A previous, inactive segment has live work that was absent from the original subscriber.
      yield* sql`INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${run(nextThread).id}, ${nextThread}, 1, 'pi', 'queued', ${now}, ${JSON.stringify(run(nextThread))})`;
      yield* appendRun(nextThread);
      // Real historical identities make a whole projection reload expensive, independent of the queue.
      yield* sql`WITH RECURSIVE history(n) AS (VALUES (3) UNION ALL SELECT n+1 FROM history WHERE n<302)
      INSERT INTO exodus_execution_bindings (binding_id, conversation_id, bot_id,kind,generation,cwd,thread_id,status,version,created_at,updated_at)
      SELECT 'historical-'||n,'main','bot','bot_main',n,'/scratch','historical-thread-'||n,'valid',1,${now},${now} FROM history`;
      const subscribe = yield* makeProjectionSubscription();
      const before = yield* collectProjection(subscribe, null);
      const initial = before.at(-1);
      if (initial?.kind !== "synchronized") return yield* Effect.die("Expected original cursor");
      const at = "2026-12-20T00:00:01.000Z";
      const live = yield* subscribe({ after: initial.cursor }).pipe(
        Stream.tap((item) => (item.kind === "synchronized" ? switchTo(nextId, at) : Effect.void)),
        Stream.take(2),
        Stream.runCollect,
        Effect.timeout("5 seconds"),
      );
      expect(live.map((item) => item.kind)).toEqual(["synchronized", "main_queue_delta"]);
      const replacement = live[1];
      if (replacement?.kind !== "main_queue_delta") return yield* Effect.die("Missing queue swap");
      expect(replacement.delta.cursor.sequence).toBe(initial.cursor.sequence + 1);
      expect(replacement.executionRuns.map(({ run }) => run.threadId)).toEqual([nextThread]);
      expect(JSON.stringify(replacement)).not.toContain("private");
      expect(replacement.executionRuns[0]?.run.outputSchema).toBe(true);
      const replay = yield* collectProjection(subscribe, initial.cursor);
      expect(replay[0]).toEqual(replacement);
      const fresh = yield* collectProjection(subscribe, null);
      const snapshots = fresh.flatMap((item) => (item.kind === "snapshot" ? [item.snapshot] : []));
      expect(snapshots.flatMap((page) => page.executionRuns ?? [])).toEqual(
        replacement.executionRuns,
      );
      const bindings = snapshots.flatMap((page) => page.bindings);
      expect(bindings.find((row) => row.bindingId === nextId)).toEqual(replacement.binding);
      expect(bindings.find((row) => row.bindingId === "binding")?.updatedAt).toBe(at);
      expect(bindings).toHaveLength(302);
      const deltaBytes = Buffer.byteLength(JSON.stringify(replay));
      const snapshotBytes = Buffer.byteLength(JSON.stringify(fresh));
      expect(deltaBytes).toBeLessThan(snapshotBytes / 20);

      // A later queue mutation cannot be substituted at the earlier pointer cursor.
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_runs SET status='running',payload_json=${JSON.stringify(run(nextThread, "running"))} WHERE thread_id=${nextThread}`;
          yield* appendRun(nextThread, "running");
        }),
      );
      expect(yield* collectProjection(subscribe, initial.cursor)).toEqual([
        { kind: "snapshot_required", reason: "gap" },
      ]);
      const latest = (yield* collectProjection(subscribe, null)).at(-1);
      if (latest?.kind !== "synchronized") return yield* Effect.die("Expected current cursor");
      yield* switchTo(BindingId.make("binding"), "2026-12-20T00:00:02.000Z");
      const restored = yield* collectProjection(subscribe, latest.cursor);
      expect(restored.map((item) => item.kind)).toEqual(["main_queue_delta", "synchronized"]);
      expect(restored[0]).toMatchObject({ executionRuns: [{ run: { threadId: "main" } }] });
      expect(yield* collectProjection(subscribe, initial.cursor)).toEqual([
        { kind: "snapshot_required", reason: "gap" },
      ]);

      const end = restored.at(-1);
      if (end?.kind !== "synchronized") return yield* Effect.die("Expected restored cursor");
      const createdAt = "2026-12-20T00:00:03.000Z";
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const created = yield* insertMainBindingInTx({
            bindingId: BindingId.make("binding:third"),
            threadId: ThreadId.make("third"),
            conversationId: mainId,
            botId: ownerId,
            generation: PositiveInt.make(303),
            cwd: "/scratch/third",
            projectId: null,
            now: createdAt,
          });
          const pointer = yield* switchMainPointerInTx(
            created.binding,
            yield* readCurrentMainBindingInTx(mainId),
            createdAt,
          );
          yield* appendChanges([...created.changes, ...pointer.changes], createdAt, "new-main");
        }),
      );
      const created = yield* collectProjection(subscribe, end.cursor);
      expect(created.map((item) => item.kind)).toEqual([
        "delta",
        "main_queue_delta",
        "synchronized",
      ]);
      expect(created[1]).toMatchObject({
        executionRuns: [],
        binding: { bindingId: "binding:third" },
      });
    }).pipe(withExecutionQueueProjection, Effect.provide(testLayer)),
);

it.effect(
  "falls back for large or no-longer-authorized Main queues rather than sending partial state",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const project = ProjectId.make("fixture-project");
      const target = BindingId.make("scoped-main");
      const thread = ThreadId.make("scoped-main-thread");
      yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES(${project},'Fixture Project','/fixture/project','[]',${now},${now})`;
      yield* sql`INSERT INTO exodus_bot_project_grants(bot_id,project_id,status,revision,created_at,updated_at)
      VALUES('bot',${project},'active',1,${now},${now})`;
      yield* insertMainBindingInTx({
        bindingId: target,
        threadId: thread,
        conversationId: mainId,
        botId: ownerId,
        generation: PositiveInt.make(2),
        cwd: "/fixture/project",
        projectId: project,
        now,
      });
      for (let ordinal = 1; ordinal <= 129; ordinal++) {
        const payload = { ...run(thread), id: `fixture-run-${ordinal}`, ordinal };
        yield* sql`INSERT INTO exodus_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
        VALUES(${payload.id},${thread},${ordinal},'pi','queued',${now},${JSON.stringify(payload)})`;
      }
      const subscribe = yield* makeProjectionSubscription();
      const initial = (yield* collectProjection(subscribe, null)).at(-1);
      if (initial?.kind !== "synchronized") return yield* Effect.die("Expected initial cursor");
      yield* switchTo(target, "2026-12-20T00:00:01.000Z");
      expect(yield* collectProjection(subscribe, initial.cursor)).toEqual([
        { kind: "snapshot_required", reason: "gap" },
      ]);
      // Independent authorization change: even with a now-small queue, do not reuse this old pointer receipt.
      yield* sql`DELETE FROM exodus_runs WHERE thread_id=${thread} AND ordinal > 1`;
      yield* sql`UPDATE exodus_bot_project_grants SET status='revoked',revision=2 WHERE bot_id='bot' AND project_id=${project}`;
      expect(yield* collectProjection(subscribe, initial.cursor)).toEqual([
        { kind: "snapshot_required", reason: "gap" },
      ]);
      // Explicit invalidation following the pointer keeps the barrier even when the
      // target is again readable and there are no later target Run events.
      yield* sql`UPDATE exodus_bot_project_grants SET status='active',revision=3 WHERE bot_id='bot' AND project_id=${project}`;
      const old = yield* readMainSegmentInTx(mainId, ownerId, {
        bindingId: BindingId.make("binding"),
      });
      if (!old) return yield* Effect.die("Expected departed Main");
      const at = "2026-12-20T00:00:02.000Z";
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* appendChanges(
            [yield* invalidateMainReplayInTx(old, at)],
            at,
            "invalidate-departed",
          );
        }),
      );
      expect(yield* collectProjection(subscribe, initial.cursor)).toEqual([
        { kind: "snapshot_required", reason: "gap" },
      ]);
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
