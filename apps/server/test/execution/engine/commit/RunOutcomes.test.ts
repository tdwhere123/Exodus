import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const runSnapshots = (provider: string) =>
  Metric.snapshot.pipe(
    Effect.map((snapshots) =>
      snapshots.filter(
        (snapshot) =>
          snapshot.id.startsWith("exodus_run") && snapshot.attributes?.["provider"] === provider,
      ),
    ),
  );

describe("EventSink run outcomes", () => {
  const parentId = ThreadId.make("thread:metrics:sink:parent");
  const childId = ThreadId.make("thread:metrics:sink:child");
  const provider = ProviderInstanceId.make("p-sink");
  const now = at("2026-10-19T12:00:00.000Z");
  const thread = (id: ThreadId, lineage: OrchestrationV2AppThread["lineage"]) =>
    ({
      type: "thread.created",
      id: EventId.make(`event:${id}:created`),
      threadId: id,
      occurredAt: now,
      payload: {
        createdBy: "user",
        creationSource: "web",
        id,
        projectId: ProjectId.make("project:metrics"),
        title: id,
        providerInstanceId: provider,
        modelSelection: { instanceId: provider, model: "gpt-6.1" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage,
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    }) satisfies OrchestrationV2DomainEvent;
  const runId = RunId.make("run:metrics:sink:child");
  const run = (status: OrchestrationV2Run["status"]): OrchestrationV2Run => ({
    id: runId,
    threadId: childId,
    ordinal: 1,
    providerInstanceId: provider,
    modelSelection: { instanceId: provider, model: "gpt-6.1" },
    providerThreadId: null,
    userMessageId: MessageId.make("message:metrics:sink"),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    queuePosition: null,
    requestedAt: now,
    startedAt: at("2026-10-19T12:00:10.000Z"),
    completedAt: status === "running" ? null : at("2026-10-19T12:01:10.000Z"),
    checkpointId: null,
    contextHandoffId: null,
  });
  const runEvent = (type: "run.created" | "run.updated", status: OrchestrationV2Run["status"]) =>
    ({
      type,
      id: EventId.make(`event:${runId}:${status}`),
      threadId: childId,
      runId,
      occurredAt: now,
      payload: run(status),
    }) satisfies OrchestrationV2DomainEvent;

  it.effect("counts only the committed terminal transition after a failed batch", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          thread(childId, {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: childId,
          }),
          runEvent("run.created", "running"),
        ],
      });
      const finish = sink.write({ events: [runEvent("run.updated", "failed")] });
      const rolledBack = yield* sink
        .withProviderBatch(finish.pipe(Effect.andThen(Effect.fail("abort"))))
        .pipe(Effect.result);
      assert.strictEqual(rolledBack._tag, "Failure");
      const failed = () =>
        runSnapshots(provider).pipe(
          Effect.map((rows) =>
            rows.find(
              (row) => row.id === "exodus_runs_total" && row.attributes?.["outcome"] === "failed",
            ),
          ),
        );
      assert.isUndefined(yield* failed());
      yield* finish;
      const counter = yield* failed();
      assert.strictEqual(counter?.type === "Counter" ? counter.state.count : undefined, 1);
    }).pipe(
      Effect.provide(
        EventSink.layer.pipe(
          Layer.provide(Layer.merge(EventStore.layer, ProjectionStore.layer)),
          Layer.provide(SqlitePersistence.layerMemory),
        ),
      ),
    ),
  );

  it.effect("reads lineage inside the transaction, so a concurrent writer cannot deadlock it", () =>
    Effect.gen(function* () {
      const lookupEntered = yield* Deferred.make<boolean>();
      const releaseLookup = yield* Deferred.make<void>();
      const writerStarted = yield* Deferred.make<void>();
      const pausedLookup = Layer.effect(
        ProjectionStore.ProjectionStoreV2,
        Effect.gen(function* () {
          const store = yield* ProjectionStore.ProjectionStoreV2;
          const sql = yield* SqlClient.SqlClient;
          let paused = false;
          return {
            ...store,
            getThread: (id) =>
              Effect.gen(function* () {
                if (id === childId && !paused) {
                  paused = true;
                  const inTransaction = Option.isSome(
                    yield* Effect.serviceOption(sql.transactionService),
                  );
                  yield* Deferred.succeed(lookupEntered, inTransaction);
                  // Outside the transaction this read would wait on the writer it is racing.
                  if (inTransaction) yield* Deferred.await(releaseLookup);
                }
                return yield* store.getThread(id);
              }),
          };
        }),
      );
      const layer = EventSink.layer.pipe(
        Layer.provideMerge(pausedLookup),
        Layer.provideMerge(
          Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
            Layer.provideMerge(SqlitePersistence.layerMemory),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            thread(parentId, {
              parentThreadId: null,
              relationshipToParent: null,
              rootThreadId: parentId,
            }),
            thread(childId, {
              parentThreadId: parentId,
              relationshipToParent: "subagent",
              rootThreadId: parentId,
            }),
            runEvent("run.created", "running"),
          ],
        });
        const terminal = yield* sink
          .write({ events: [runEvent("run.updated", "completed")] })
          .pipe(Effect.forkScoped);
        assert.isTrue(yield* Deferred.await(lookupEntered), "lineage read outside the transaction");
        const unrelated = yield* Deferred.succeed(writerStarted, undefined).pipe(
          Effect.andThen(
            sink.write({
              events: [
                thread(ThreadId.make("thread:metrics:sink:other"), {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: ThreadId.make("thread:metrics:sink:other"),
                }),
              ],
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(writerStarted);
        yield* Deferred.succeed(releaseLookup, undefined);

        const [terminalEvents, unrelatedEvents] = [
          yield* Fiber.join(terminal),
          yield* Fiber.join(unrelated),
        ];
        assert.strictEqual(terminalEvents.length, 1);
        assert.strictEqual(unrelatedEvents.length, 1);
        yield* sink.write({
          events: [
            { ...runEvent("run.updated", "completed"), id: EventId.make("event:checkpoint") },
            runEvent("run.updated", "rolled_back"),
          ],
        });
        const snapshots = (yield* runSnapshots("p-sink")).filter(
          (snapshot) => snapshot.attributes?.["delegated"] === "true",
        );
        const counter = snapshots.find((snapshot) => snapshot.id === "exodus_runs_total");
        assert.strictEqual(counter?.type === "Counter" ? counter.state.count : undefined, 1);
        assert.strictEqual(counter?.attributes?.["outcome"], "completed");
        const sum = (id: string) => {
          const metric = snapshots.find((snapshot) => snapshot.id === id);
          return metric?.type === "Histogram" ? metric.state.sum : undefined;
        };
        assert.strictEqual(sum("exodus_run_queue_wait"), 10_000);
        assert.strictEqual(sum("exodus_run_duration"), 60_000);
        assert.strictEqual(snapshots.filter((s) => s.id === "exodus_runs_total").length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );
});
