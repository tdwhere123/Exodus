// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId, EventId, ProviderSessionId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import type { DomainEvent } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../../../src/execution/engine/commit/EventSink.ts";
import * as EventStore from "../../../src/execution/engine/journal/EventStore.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as DomainEvents from "../../../src/platform/sqlite/DomainEvents.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";

const occurredAt = "2026-12-19T00:00:00.000Z";
const occurredAtUtc = DateTime.makeUnsafe(occurredAt);

const exodusEvent = (id: string): DomainEvent => ({
  eventId: EventId.make(id),
  requestId: null,
  occurredAt,
  change: {
    kind: "remove",
    key: { entity: "bot", botId: BotId.make(`bot:${id}`) },
    version: 1,
  },
});

const detached = (id: string, threadId: ThreadId): OrchestrationV2DomainEvent => ({
  id: EventId.make(id),
  type: "provider-session.detached",
  threadId,
  occurredAt: occurredAtUtc,
  payload: {
    providerSessionId: ProviderSessionId.make(`session:${id}`),
    detachedAt: occurredAtUtc,
  },
});

const versions = (sql: SqlClient.SqlClient, streamId: string) =>
  sql<{ readonly stream_version: number; readonly event_id: string; readonly sequence: number }>`
    SELECT stream_version, event_id, sequence FROM exodus_domain_events
    WHERE stream_id = ${streamId}
    ORDER BY stream_version
  `;

const fileStoreLayer = (dbPath: string) =>
  OrchestrationEventStore.layer.pipe(
    Layer.provideMerge(Sqlite.layerFromPath(dbPath)),
    Layer.provide(NodeServices.layer),
  );

const fileSinkLayer = (dbPath: string) =>
  EventSink.layer.pipe(
    Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
    Layer.provideMerge(Sqlite.layerFromPath(dbPath)),
    Layer.provide(NodeServices.layer),
  );

it.effect(
  "interleaves two writers on the same stream and on different streams with contiguous unique versions",
  () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:journal-interleave");

      yield* sql.withTransaction(DomainEvents.append(sql, [exodusEvent("exodus-a")]));
      yield* sql.withTransaction(
        DomainEvents.appendObservation(sql, [
          {
            eventId: "obs-a",
            requestId: null,
            occurredAt,
            payloadJson:
              '{"kind":"remove","key":{"entity":"subscription","subscriptionId":"sub:a"},"version":1}',
          },
        ]),
      );
      yield* sql.withTransaction(
        store.appendAgentEvents({ events: [detached("thread-a", threadId)] }),
      );
      yield* sql.withTransaction(store.appendExodusEvents([exodusEvent("exodus-b")]));
      yield* sql.withTransaction(
        DomainEvents.appendObservation(sql, [
          {
            eventId: "obs-b",
            requestId: null,
            occurredAt,
            payloadJson:
              '{"kind":"remove","key":{"entity":"subscription","subscriptionId":"sub:b"},"version":1}',
          },
        ]),
      );
      yield* sql.withTransaction(
        store.appendAgentEvents({ events: [detached("thread-b", threadId)] }),
      );

      assert.deepEqual(
        (yield* versions(sql, "exodus")).map((row) => row.stream_version),
        [0, 1],
      );
      assert.deepEqual(
        (yield* versions(sql, DomainEvents.OBSERVATION_STREAM_ID)).map((row) => row.stream_version),
        [0, 1],
      );
      assert.deepEqual(
        (yield* versions(sql, threadId)).map((row) => row.stream_version),
        [0, 1],
      );
      const all = yield* sql<{ readonly sequence: number; readonly event_id: string }>`
        SELECT sequence, event_id FROM exodus_domain_events ORDER BY sequence
      `;
      assert.deepEqual(
        all.map((row) => row.sequence),
        [1, 2, 3, 4, 5, 6],
      );
      assert.deepEqual(new Set(all.map((row) => row.event_id)).size, 6);
    }).pipe(
      Effect.provide(OrchestrationEventStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
    ),
);

it.effect("rolls back a domain row together with its journal event", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const failed = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO orchestration_v2_projection_metadata (
              projection_name, schema_version, last_sequence, updated_at
            ) VALUES ('event-journal-rollback-probe', 1, 1, ${occurredAt})
          `;
          yield* DomainEvents.append(sql, [exodusEvent("exodus-rollback")]);
          return yield* Effect.fail("rollback-journal" as const);
        }),
      )
      .pipe(Effect.flip);
    assert.equal(failed, "rollback-journal");
    assert.deepEqual(
      yield* sql`SELECT projection_name FROM orchestration_v2_projection_metadata
        WHERE projection_name = 'event-journal-rollback-probe'`,
      [],
    );
    assert.deepEqual(
      yield* sql`SELECT event_id FROM exodus_domain_events WHERE event_id = 'exodus-rollback'`,
      [],
    );
  }).pipe(
    Effect.provide(OrchestrationEventStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
  ),
);

it.effect(
  "continues sequencing after reopen and resumes stream readers without gaps or duplicates",
  () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "event-journal-"));
    const dbPath = NodePath.join(tempDir, "state.sqlite");
    const threadId = ThreadId.make("thread:journal-reopen");

    return Effect.gen(function* () {
      const first = yield* Effect.gen(function* () {
        const store = yield* OrchestrationEventStore.OrchestrationEventStore;
        const sql = yield* SqlClient.SqlClient;
        yield* DomainEvents.append(sql, [exodusEvent("exodus-reopen-1")]);
        const [thread] = yield* store.appendAgentEvents({
          events: [detached("thread-reopen-1", threadId)],
        });
        return {
          exodusCursor: yield* DomainEvents.latestSequence(sql),
          threadSequence: thread!.sequence,
        };
      }).pipe(Effect.provide(fileStoreLayer(dbPath)), Effect.scoped);

      const second = yield* Effect.gen(function* () {
        const store = yield* OrchestrationEventStore.OrchestrationEventStore;
        const sql = yield* SqlClient.SqlClient;
        const replayedExodus = yield* DomainEvents.readPage(sql, {
          afterSequence: 0,
          throughSequence: first.exodusCursor,
          limit: 16,
        });
        assert.deepEqual(
          replayedExodus.map(({ event }) => event.eventId),
          ["exodus-reopen-1"],
        );
        yield* DomainEvents.append(sql, [exodusEvent("exodus-reopen-2")]);
        const after = yield* DomainEvents.readPage(sql, {
          afterSequence: 0,
          throughSequence: Number.MAX_SAFE_INTEGER,
          limit: 16,
        });
        assert.deepEqual(
          after.map(({ event }) => event.eventId),
          ["exodus-reopen-1", "exodus-reopen-2"],
        );
        assert.deepEqual(
          (yield* versions(sql, "exodus")).map((row) => row.stream_version),
          [0, 1],
        );
        yield* store.appendAgentEvents({ events: [detached("thread-reopen-2", threadId)] });
        return yield* DomainEvents.latestSequence(sql);
      }).pipe(Effect.provide(fileStoreLayer(dbPath)), Effect.scoped);

      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const replayed = yield* sink
          .stream({ threadId, afterSequence: 0, bounded: true })
          .pipe(Stream.take(2), Stream.runCollect);
        assert.deepEqual(
          Array.from(replayed).map((stored) => stored.event.id),
          ["thread-reopen-1", "thread-reopen-2"],
        );
        const fromCursor = yield* sink
          .stream({ threadId, afterSequence: first.threadSequence, bounded: true })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.deepEqual(
          Array.from(fromCursor).map((stored) => stored.event.id),
          ["thread-reopen-2"],
        );
      }).pipe(Effect.provide(fileSinkLayer(dbPath)), Effect.scoped);

      assert.isAbove(second, first.exodusCursor);
    }).pipe(
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
    );
  },
);
