import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  ExecutionDomainEvent,
  ExecutionRun,
  ExecutionSubagent,
} from "@exodus/contracts/execution";
import { assert, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import { getProjectionWithPendingCommandEvents } from "../../../../src/execution/commands/router/context.ts";
import * as ProjectionStore from "../../../../src/execution/projection/ProjectionStore.ts";
import {
  makeSqliteEventApplier,
  recordThreadTouch,
  writeThreadTouches,
} from "../../../../src/execution/projection/apply/sqliteEventApplier.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";

const applierLayer = ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };
const createdAt = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");

const makeCreatedEvent = (
  threadId: ThreadId,
  projectId: ProjectId = ProjectId.make("project:sqlite-applier"),
): Extract<ExecutionDomainEvent, { readonly type: "thread.created" }> => ({
  id: EventId.make(`event:created:${threadId}`),
  type: "thread.created",
  threadId,
  occurredAt: createdAt,
  payload: {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Initial",
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  },
});

it.effect(
  "writes the latest timestamp for each touched thread and preserves a newer stored row",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE exodus_threads (
      thread_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL,
      updated_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.updatedAt')) VIRTUAL
    )`;
      for (const [id, updatedAt] of [
        ["one", "01"],
        ["two", "01"],
        ["three", "09"],
      ] as const) {
        yield* sql`INSERT INTO exodus_threads (thread_id, payload_json)
        VALUES (${id}, json_object(
          'id', ${id}, 'projectId', 'project', 'title', ${id},
          'interactionMode', 'default', 'createdAt', '01', 'updatedAt', ${updatedAt}
        ))`;
      }
      const touches = new Map<ThreadId, string>();
      recordThreadTouch(touches, ThreadId.make("one"), "05");
      recordThreadTouch(touches, ThreadId.make("two"), "07");
      recordThreadTouch(touches, ThreadId.make("one"), "03");
      recordThreadTouch(touches, ThreadId.make("three"), "02");
      expect(touches.size).toBe(3);
      yield* writeThreadTouches(sql, touches);
      expect(
        yield* sql`SELECT updated_at AS stamp, json_extract(payload_json, '$.updatedAt') AS payload
      FROM exodus_threads ORDER BY thread_id`,
      ).toEqual([
        { stamp: "05", payload: "05" },
        { stamp: "09", payload: "09" },
        { stamp: "07", payload: "07" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("preserves recorded run fields and output across subsequent run lifecycle updates", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:sqlite-run-fields");
    const runId = RunId.make("run:recorded-fields");
    const rootNodeId = NodeId.make("node:recorded-fields");
    const baseRun: ExecutionRun = {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("message:user"),
      rootNodeId,
      activeAttemptId: null,
      status: "running",
      requestedAt: createdAt,
      startedAt: createdAt,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    const output = { value: { summary: "done" }, submittedAt: DateTime.formatIso(createdAt) };
    const completedAt = DateTime.add(createdAt, { minutes: 2 });

    for (const event of [
      makeCreatedEvent(threadId),
      {
        id: EventId.make("event:run-created"),
        type: "run.created",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        providerInstanceId,
        occurredAt: createdAt,
        payload: baseRun,
      },
      {
        id: EventId.make("event:run-output"),
        type: "run.output-submitted",
        threadId,
        runId,
        occurredAt: createdAt,
        payload: { runId, output },
      },
      {
        id: EventId.make("event:run-bg-cancelled"),
        type: "run.background-work-cancelled",
        threadId,
        runId,
        occurredAt: createdAt,
        payload: {
          runId,
          restartCancelledBackgroundWork: [{ kind: "task", id: "bg-1", label: "watcher" }],
        },
      },
      {
        id: EventId.make("event:run-completed"),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        providerInstanceId,
        occurredAt: completedAt,
        payload: {
          ...baseRun,
          status: "completed",
          completedAt,
        },
      },
    ] satisfies ReadonlyArray<ExecutionDomainEvent>) {
      yield* projections.apply(event);
    }

    const projection = yield* projections.getThreadProjection(threadId);
    const updated = projection.runs[0]!;
    assert.deepEqual(updated.output, output);
    assert.deepEqual(updated.restartCancelledBackgroundWork, [
      { kind: "task", id: "bg-1", label: "watcher" },
    ]);
  }).pipe(Effect.provide(applierLayer)),
);

it.effect("preserves subagent completionDelivery when lifecycle updates omit it", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:sqlite-subagent-delivery");
    const subagentId = NodeId.make("node:subagent");
    const runId = RunId.make("run:subagent");
    const baseSubagent: ExecutionSubagent = {
      id: subagentId,
      threadId,
      runId,
      parentNodeId: NodeId.make("node:root"),
      status: "completed",
      startedAt: createdAt,
      completedAt: createdAt,
      origin: "app_owned",
      createdBy: "agent",
      driver,
      providerInstanceId,
      providerThreadId: null,
      childThreadId: null,
      prompt: "work",
      title: "worker",
      model: null,
      completionDelivery: { state: "delivered", observedByRunId: null },
      result: null,
      updatedAt: createdAt,
    };

    yield* projections.apply(makeCreatedEvent(threadId));
    yield* projections.apply({
      id: EventId.make("event:subagent-1"),
      type: "subagent.updated",
      threadId,
      runId,
      nodeId: subagentId,
      driver,
      providerInstanceId,
      occurredAt: createdAt,
      payload: baseSubagent,
    });
    yield* projections.apply({
      id: EventId.make("event:subagent-2"),
      type: "subagent.updated",
      threadId,
      runId,
      nodeId: subagentId,
      driver,
      providerInstanceId,
      occurredAt: DateTime.add(createdAt, { minutes: 1 }),
      payload: {
        ...baseSubagent,
        completionDelivery: undefined,
        result: "finished",
      },
    });

    const projection = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(projection.subagents[0]?.completionDelivery, {
      state: "delivered",
      observedByRunId: null,
    });
  }).pipe(Effect.provide(applierLayer)),
);

it.effect("preserves thread timestamps on visit and reorder events", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const later = DateTime.add(createdAt, { minutes: 10 });

    const visitThreadId = ThreadId.make("thread:sqlite-visit");
    const visitCreated = makeCreatedEvent(visitThreadId);
    yield* projections.apply(visitCreated);
    yield* projections.apply({
      id: EventId.make("event:visit"),
      type: "thread.visit-recorded",
      threadId: visitThreadId,
      occurredAt: later,
      payload: { lastVisitedAt: later },
    });
    const visited = yield* projections.getThreadProjection(visitThreadId);
    assert.deepEqual(visited.updatedAt, createdAt);
    assert.deepEqual(visited.thread.lastVisitedAt, later);

    const reorderThreadId = ThreadId.make("thread:sqlite-reorder");
    const reorderCreated = makeCreatedEvent(reorderThreadId);
    yield* projections.apply(reorderCreated);
    yield* projections.apply({
      id: EventId.make("event:reorder"),
      type: "thread.active-reordered",
      threadId: reorderThreadId,
      occurredAt: later,
      payload: { ...reorderCreated.payload, activeOrderKey: "a" },
    });
    const reordered = yield* projections.getThreadProjection(reorderThreadId);
    assert.deepEqual(reordered.updatedAt, createdAt);
  }).pipe(Effect.provide(applierLayer)),
);

it.effect(
  "previews pending command events through SQLite and rolls back cleanly even when planning fails",
  () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const existingThreadId = ThreadId.make("thread:preview-existing");
      const created = makeCreatedEvent(existingThreadId);
      yield* projections.apply(created);

      const runId = RunId.make("run:preview-existing");
      const rootNodeId = NodeId.make("node:preview-existing");
      const later = DateTime.add(createdAt, { minutes: 5 });
      const pending = yield* Ref.make<Array<ExecutionDomainEvent>>([
        {
          id: EventId.make("event:preview-meta"),
          type: "thread.metadata-updated",
          threadId: existingThreadId,
          occurredAt: later,
          payload: { ...created.payload, title: "Speculative Title", updatedAt: later },
        },
        {
          id: EventId.make("event:preview-run"),
          type: "run.created",
          threadId: existingThreadId,
          runId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: later,
          payload: {
            id: runId,
            threadId: existingThreadId,
            ordinal: 1,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make("message:preview-user"),
            rootNodeId,
            activeAttemptId: null,
            status: "running",
            requestedAt: later,
            startedAt: later,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ]);

      // Simulate a composite command that reads pending projection and then aborts mid-plan.
      const aborted = yield* Effect.gen(function* () {
        const preview = yield* getProjectionWithPendingCommandEvents(
          projections,
          existingThreadId,
          pending,
        );
        assert.equal(preview.thread.title, "Speculative Title");
        assert.lengthOf(preview.runs, 1);
        assert.equal(preview.runs[0]?.id, runId);
        return yield* Effect.fail("mid-plan-abort");
      }).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(aborted));

      // Committed SQLite state must contain zero speculative changes.
      const persisted = yield* projections.getThreadProjection(existingThreadId);
      assert.equal(persisted.thread.title, "Initial");
      assert.lengthOf(persisted.runs, 0);

      // Previewing an unpersisted thread starting with thread.created must also roll back cleanly.
      const newThreadId = ThreadId.make("thread:preview-brand-new");
      const newPending = yield* Ref.make<Array<ExecutionDomainEvent>>([
        makeCreatedEvent(newThreadId),
      ]);
      const newPreview = yield* getProjectionWithPendingCommandEvents(
        projections,
        newThreadId,
        newPending,
      );
      assert.equal(newPreview.thread.id, newThreadId);
      assert.equal(newPreview.thread.title, "Initial");
      assert.isNull(yield* projections.findThread(newThreadId));
    }).pipe(Effect.provide(applierLayer)),
);

it.effect("fails closed with ProjectionStoreApplyEventError on unknown event type", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const applier = makeSqliteEventApplier({
      sql,
      getThread: () => Effect.die("should not be called"),
      invalidateThread: () => {},
    });
    const error = yield* Effect.flip(
      applier.apply({
        type: "thread.unknown-future-event",
        threadId: ThreadId.make("thread-unknown"),
        occurredAt: DateTime.makeUnsafe("2026-06-20T00:00:00.000Z"),
        payload: {},
      } as never),
    );
    expect(error._tag).toBe("ProjectionStoreApplyEventError");
    if (error._tag === "ProjectionStoreApplyEventError") {
      expect(error.eventType).toBe("thread.unknown-future-event");
    }
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
