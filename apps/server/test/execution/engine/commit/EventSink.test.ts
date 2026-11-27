import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId, type OrchestrationV2AppThread } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import { EventSinkTransactionParticipants } from "../../../../src/execution/engine/commit/EventSinkParticipants.ts";
import * as EventStore from "../../../../src/execution/engine/journal/EventStore.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";

const layer = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provide(Sqlite.layerMemory),
);

function makeThread(sourceId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread {
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id: sourceId,
    projectId: ProjectId.make("project"),
    title: "Source",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: sourceId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastVisitedAt: null,
  };
}

it.effect("rejects a planned fork whose source was deleted before it committed", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const sourceId = ThreadId.make("fork-source");
    const targetId = ThreadId.make("fork-target");
    const source = makeThread(sourceId, now);
    yield* sink.write({
      events: [
        {
          id: EventId.make("source-created"),
          type: "thread.created",
          threadId: sourceId,
          occurredAt: now,
          payload: source,
        },
      ],
    });
    const plannedFork = {
      commandId: CommandId.make("fork"),
      commandType: "thread.fork",
      threadId: targetId,
      acceptedAt: now,
      effects: [],
      events: [
        {
          id: EventId.make("fork-created"),
          type: "thread.created" as const,
          threadId: targetId,
          occurredAt: now,
          payload: {
            ...source,
            id: targetId,
            forkedFrom: { type: "run" as const, threadId: sourceId, runId: RunId.make("run") },
          },
        },
      ],
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("source-deleted"),
          type: "thread.deleted",
          threadId: sourceId,
          occurredAt: now,
          payload: { ...source, deletedAt: now },
        },
      ],
    });
    const rejected = yield* sink.commitCommand(plannedFork);
    assert.equal(rejected.receipt.status, "rejected");
    assert.isFalse(rejected.committed);
    const replayed = yield* sink.commitCommand(plannedFork);
    assert.deepEqual(replayed.receipt, rejected.receipt);
    assert.isFalse(replayed.committed);
    const missing = yield* projections.getThread(targetId).pipe(Effect.flip);
    assert.instanceOf(missing, ProjectionStore.ProjectionStoreThreadNotFoundError);
  }).pipe(Effect.provide(layer)),
);

it.effect("rolls back participants, projections, and publication with their SQLite transaction", () => {
  const participants = Layer.succeed(EventSinkTransactionParticipants, {
    onEventApplied: (sql, event) =>
      sql`INSERT INTO participant_writes VALUES (${event.id})`.pipe(Effect.asVoid),
    onCommandExecutionAssociate: (sql, execution) =>
      sql`INSERT INTO participant_writes VALUES (${execution.snapshotId})`.pipe(Effect.as(true)),
    onProjectPromoted: (sql, _thread, commandId) =>
      sql`INSERT INTO participant_writes VALUES (${commandId})`.pipe(
        Effect.andThen(commandId === "reject-promotion" ? Effect.fail("veto") : Effect.succeed([])),
      ),
  });
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE participant_writes (id TEXT PRIMARY KEY)`;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("scratch");
    const command = (key: string) => ({
      commandId: CommandId.make(key),
      threadId,
      commandType: "thread.project.adopt-folder",
      acceptedAt: now,
      execution: { threadId, snapshotId: ExecutionSnapshotId.make("snapshot"), runId: RunId.make("run") },
      events: [{
        id: EventId.make("apply-promotion"),
        threadId,
        type: "thread.created" as const,
        occurredAt: now,
        payload: makeThread(threadId, now),
      }],
      effects: [],
    });
    yield* sink.commitCommand(command("reject-promotion")).pipe(Effect.flip);
    assert.deepEqual(yield* sql`SELECT id FROM participant_writes`, []);
    assert.equal(yield* sink.latestSequence(), 0);
    const result = yield* sink.commitCommand(command("accept-promotion"));
    assert.isTrue(result.committed);
    assert.deepEqual(yield* sql`SELECT id FROM participant_writes ORDER BY id`, [
      { id: "accept-promotion" }, { id: "apply-promotion" }, { id: "snapshot" },
    ]);
  }).pipe(Effect.provide(EventSink.layer.pipe(
    Layer.provide(participants),
    Layer.provide(Layer.merge(EventStore.layer, ProjectionStore.layer)),
    Layer.provideMerge(Sqlite.layerMemory),
  )));
});

it.effect("publishes later commits in sequence after an interrupted batch rolls back", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const event = (key: string) => {
      const threadId = ThreadId.make(key);
      return {
        id: EventId.make(key),
        threadId,
        type: "thread.created" as const,
        occurredAt: now,
        payload: makeThread(threadId, now),
      };
    };
    const stream = yield* sink.stream().pipe(Stream.take(2), Stream.runCollect,
      Effect.forkScoped({ startImmediately: true }));
    const staged = yield* Deferred.make<void>();
    const rollback = yield* sink.withProviderBatch(
      sink.write({ events: [event("rolled-back")] }).pipe(
        Effect.andThen(Deferred.succeed(staged, undefined)),
        Effect.andThen(Effect.never),
      ),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(staged);
    const attempted = yield* Deferred.make<void>();
    const next = yield* Deferred.succeed(attempted, undefined).pipe(
      Effect.andThen(sink.write({ events: [event("first")] })),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Deferred.await(attempted);
    const later = yield* sink.write({ events: [event("second")] }).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    assert.isUndefined(next.pollUnsafe());
    assert.isUndefined(later.pollUnsafe());
    yield* Fiber.interrupt(rollback);
    const committed = [...(yield* Fiber.join(next)), ...(yield* Fiber.join(later))]
      .sort((left, right) => left.sequence - right.sequence);
    const live = yield* Fiber.join(stream);
    assert.deepEqual(live, committed);
  }).pipe(Effect.provide(layer)),
);
