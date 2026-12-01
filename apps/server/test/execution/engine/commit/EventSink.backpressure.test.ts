import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@exodus/contracts/execution";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Statement from "effect/sql/Statement";

import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import { makeOrchestratorReadFacade } from "../../../../src/execution/engine/commands/router/readFacade.ts";
import * as EventStore from "../../../../src/execution/engine/journal/EventStore.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import { isTerminalRunStatus } from "../../../../src/execution/engine/threads/management/threadManagementTypes.ts";
import {
  LIVE_STREAM_MAX_ITEMS,
  LiveStreamBufferError,
} from "../../../../src/platform/sqlite/LiveStreamBudget.ts";

const layer = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provide(Sqlite.layerMemory),
);

const isLiveStreamBufferError = Schema.is(LiveStreamBufferError);
/** Burst sized to overflow the current live item cap; not a copied historical sample. */
const OVERFLOW_BURST = LIVE_STREAM_MAX_ITEMS + 8;
const COMMIT_BURST = 48;

function makeThread(threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread {
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id: threadId,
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
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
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

function runUpdatedEvents(
  thread: OrchestrationV2AppThread,
  now: DateTime.Utc,
  runId: RunId,
  count: number,
  prefix: string,
  status: "running" | "cancelled" = "running",
): ReadonlyArray<OrchestrationV2DomainEvent> {
  return Array.from({ length: count }, (_, index) => ({
    id: EventId.make(`${prefix}:${index}`),
    type: "run.updated" as const,
    threadId: thread.id,
    runId,
    occurredAt: now,
    payload: {
      id: runId,
      threadId: thread.id,
      ordinal: 1,
      providerInstanceId: thread.providerInstanceId,
      modelSelection: thread.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`${prefix}:message`),
      rootNodeId: NodeId.make(`${prefix}:node`),
      activeAttemptId: null,
      status,
      requestedAt: now,
      startedAt: status === "cancelled" ? null : now,
      completedAt: status === "cancelled" ? now : null,
      checkpointId: null,
      contextHandoffId: null,
    },
  }));
}

function metadataEvents(
  thread: OrchestrationV2AppThread,
  now: DateTime.Utc,
  count: number,
  prefix: string,
): ReadonlyArray<OrchestrationV2DomainEvent> {
  return Array.from({ length: count }, (_, index) => ({
    id: EventId.make(`${prefix}:${index}`),
    type: "thread.metadata-updated" as const,
    threadId: thread.id,
    occurredAt: now,
    payload: { ...thread, title: `${prefix} ${index}` },
  }));
}

it.effect(
  "resyncs an internal worker from durable sequence after live overflow with zero loss, reorder, or duplicate side effects",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:internal-overflow-resync"), now);
      const [created] = yield* sink.write({
        events: [
          {
            id: EventId.make("event:internal-overflow-resync:created"),
            type: "thread.created",
            threadId: thread.id,
            occurredAt: now,
            payload: thread,
          },
        ],
      });
      const processed: number[] = [];
      const firstSeen = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const completed = yield* Deferred.make<void>();
      const rssBefore = process.memoryUsage().rss;
      yield* sink.stream({ threadId: thread.id, afterSequence: created!.sequence }).pipe(
        Stream.runForEach((stored) =>
          Effect.gen(function* () {
            processed.push(stored.sequence);
            if (processed.length === 1) {
              yield* Deferred.succeed(firstSeen, undefined);
              yield* Deferred.await(releaseFirst);
            }
            if (processed.length === OVERFLOW_BURST + 1) {
              yield* Deferred.succeed(completed, undefined);
            }
          }),
        ),
        Effect.forkScoped,
      );
      const [probe] = yield* sink.write({
        events: metadataEvents(thread, now, 1, "event:internal-overflow-resync:probe"),
      });
      yield* Deferred.await(firstSeen);
      const written = yield* sink.write({
        events: metadataEvents(thread, now, OVERFLOW_BURST, "event:internal-overflow-resync"),
      });
      const latestAfterBurst = yield* sink.latestSequence({ threadId: thread.id });
      const consumerLag = latestAfterBurst - probe!.sequence;
      const writeRss = process.memoryUsage().rss;
      yield* Deferred.succeed(releaseFirst, undefined);
      yield* Deferred.await(completed);
      const rssAfterDrain = process.memoryUsage().rss;
      assert.deepEqual(processed, [probe!.sequence, ...written.map((stored) => stored.sequence)]);
      assert.strictEqual(new Set(processed).size, OVERFLOW_BURST + 1);
      assert.isAtLeast(consumerLag, OVERFLOW_BURST - LIVE_STREAM_MAX_ITEMS);
      assert.isBelow(writeRss, rssBefore + 256 * 1024 * 1024);
      assert.isBelow(rssAfterDrain, rssBefore + 256 * 1024 * 1024);
    }).pipe(Effect.provide(layer)),
);

it.effect("does not block commit when an internal subscriber is slow under pressure", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:slow-consumer-commit"), now);
    const [created] = yield* sink.write({
      events: [
        {
          id: EventId.make("event:slow-consumer-commit:created"),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        },
      ],
    });
    const subscribed = yield* Deferred.make<void>();
    const hold = yield* Deferred.make<void>();
    yield* sink.stream({ threadId: thread.id, afterSequence: created!.sequence }).pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.runForEach(() => Deferred.await(hold)),
      Effect.forkScoped,
    );
    const startedMs = yield* Clock.currentTimeMillis;
    yield* sink.write({
      events: metadataEvents(thread, now, COMMIT_BURST, "event:slow-consumer-commit"),
    });
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedMs;
    yield* Deferred.await(subscribed);
    assert.isBelow(elapsedMs, 2_000);
    yield* Deferred.succeed(hold, undefined);
  }).pipe(Effect.provide(layer)),
);

it.effect("resumes a disconnected internal subscriber from the last durable sequence", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:disconnect-resync"), now);
    const [created] = yield* sink.write({
      events: [
        {
          id: EventId.make("event:disconnect-resync:created"),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        },
      ],
    });
    const firstBatch = yield* sink.write({
      events: metadataEvents(thread, now, 5, "event:disconnect-resync:first"),
    });
    const prefix = yield* sink
      .stream({ threadId: thread.id, afterSequence: created!.sequence })
      .pipe(Stream.take(3), Stream.runCollect);
    const lastReceived = prefix.at(-1)!.sequence;
    const secondBatch = yield* sink.write({
      events: metadataEvents(thread, now, 7, "event:disconnect-resync:second"),
    });
    const resumed = yield* sink
      .stream({ threadId: thread.id, afterSequence: lastReceived })
      .pipe(Stream.take(firstBatch.length - 3 + secondBatch.length), Stream.runCollect);
    const expected = [...firstBatch.slice(3), ...secondBatch].map((stored) => stored.sequence);
    assert.deepEqual(
      [...prefix, ...resumed].map((stored) => stored.sequence),
      [...firstBatch, ...secondBatch].map((stored) => stored.sequence),
    );
    assert.deepEqual(
      resumed.map((stored) => stored.sequence),
      expected,
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("releases live subscriptions when an internal consumer unsubscribes", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:unsubscribe-release"), now);
    const [created] = yield* sink.write({
      events: [
        {
          id: EventId.make("event:unsubscribe-release:created"),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        },
      ],
    });
    const subscribed = yield* Deferred.make<void>();
    const fiber = yield* sink
      .stream({ threadId: thread.id, afterSequence: created!.sequence })
      .pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.runDrain,
        Effect.forkScoped,
      );
    yield* sink.write({
      events: metadataEvents(thread, now, 1, "event:unsubscribe-release:wake"),
    });
    yield* Deferred.await(subscribed);
    yield* Fiber.interrupt(fiber);
    const afterUnsubscribe = yield* sink.write({
      events: metadataEvents(thread, now, COMMIT_BURST, "event:unsubscribe-release:after"),
    });
    assert.strictEqual(afterUnsubscribe.length, COMMIT_BURST);
  }).pipe(Effect.provide(layer)),
);

it.effect("still fails RPC bounded subscribers on overflow so they can resume from sequence", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:rpc-bounded-overflow"), now);
    const [created] = yield* sink.write({
      events: [
        {
          id: EventId.make("event:rpc-bounded-overflow:created"),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        },
      ],
    });
    const readStarted = yield* Deferred.make<void>();
    const readClosed = yield* Deferred.make<void>();
    const blockHighWater: Statement.Transformer = (statement) => {
      const [query] = statement.compile();
      if (query.includes("FROM orchestration_events") && query.includes("MAX(sequence)")) {
        return Deferred.succeed(readStarted, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.ensuring(Deferred.succeed(readClosed, undefined)),
          Effect.as(statement),
        );
      }
      return Effect.succeed(statement);
    };
    const reader = yield* sink
      .stream({
        threadId: thread.id,
        afterSequence: created!.sequence,
        bounded: true,
      })
      .pipe(
        Stream.provideService(Statement.CurrentTransformer, blockHighWater),
        Stream.runDrain,
        Effect.result,
        Effect.forkScoped,
      );
    yield* Deferred.await(readStarted);
    yield* sink.write({
      events: metadataEvents(thread, now, LIVE_STREAM_MAX_ITEMS + 1, "event:rpc-bounded-overflow"),
    });
    yield* Deferred.await(readClosed);
    const result = yield* Fiber.join(reader);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(result.failure._tag, "EventSinkStreamError");
      assert.isTrue(isLiveStreamBufferError(result.failure.cause));
    }
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "continuation run.updated watch still observes a terminal event after live overflow",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const facade = makeOrchestratorReadFacade({
        projectionStore: projections,
        eventSink: sink,
      });
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:continuation-overflow-resync"), now);
      const runId = RunId.make("run:continuation-overflow-resync");
      const [created] = yield* sink.write({
        events: [
          {
            id: EventId.make("event:continuation-overflow-resync:created"),
            type: "thread.created",
            threadId: thread.id,
            occurredAt: now,
            payload: thread,
          },
        ],
      });
      const seen: Array<{
        readonly sequence: number;
        readonly status: string;
        readonly startedAt: DateTime.Utc | null;
      }> = [];
      const firstSeen = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const terminalSeen = yield* Deferred.make<void>();
      yield* facade
        .streamStoredEventsFrom({
          threadId: thread.id,
          afterSequence: created!.sequence,
          eventType: "run.updated",
          bounded: false,
        })
        .pipe(
          Stream.runForEach((stored) =>
            Effect.gen(function* () {
              if (stored.event.type !== "run.updated" || stored.event.payload.id !== runId) return;
              seen.push({
                sequence: stored.sequence,
                status: stored.event.payload.status,
                startedAt: stored.event.payload.startedAt,
              });
              if (seen.length === 1) {
                yield* Deferred.succeed(firstSeen, undefined);
                yield* Deferred.await(releaseFirst);
              }
              if (
                isTerminalRunStatus(stored.event.payload.status) &&
                stored.event.payload.startedAt === null
              ) {
                yield* Deferred.succeed(terminalSeen, undefined);
              }
            }),
          ),
          Effect.forkScoped,
        );
      const [probe] = yield* sink.write({
        events: runUpdatedEvents(thread, now, runId, 1, "event:continuation-overflow-resync:probe"),
      });
      yield* Deferred.await(firstSeen);
      yield* sink.write({
        events: runUpdatedEvents(
          thread,
          now,
          runId,
          OVERFLOW_BURST,
          "event:continuation-overflow-resync:burst",
        ),
      });
      const [terminal] = yield* sink.write({
        events: runUpdatedEvents(
          thread,
          now,
          runId,
          1,
          "event:continuation-overflow-resync:terminal",
          "cancelled",
        ),
      });
      yield* Deferred.succeed(releaseFirst, undefined);
      yield* Deferred.await(terminalSeen);
      assert.strictEqual(probe!.event.type, "run.updated");
      const terminalEvent = terminal!.event;
      assert.strictEqual(terminalEvent.type, "run.updated");
      if (terminalEvent.type !== "run.updated") return;
      assert.strictEqual(terminalEvent.payload.status, "cancelled");
      assert.isNull(terminalEvent.payload.startedAt);
      assert.isTrue(
        seen.some(
          (event) =>
            event.sequence === terminal!.sequence &&
            event.status === "cancelled" &&
            event.startedAt === null,
        ),
      );
    }).pipe(Effect.provide(layer)),
);
