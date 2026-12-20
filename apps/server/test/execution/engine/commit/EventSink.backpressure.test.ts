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
  OrchestrationV2Run,
} from "@exodus/contracts/execution";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import { makeEventSinkLive } from "../../../../src/execution/engine/commit/EventSinkLive.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import { isTerminalRunStatus } from "../../../../src/protocol/command/rpcCommandPolicy.ts";
import {
  LIVE_STREAM_MAX_ITEMS,
  LiveStreamBufferError,
} from "../../../../src/platform/sqlite/Errors.ts";

const layer = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provide(Sqlite.layerMemory),
);
const layerWithSql = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provideMerge(Sqlite.layerMemory),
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

const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
};

function threadCreatedEvent(input: {
  readonly id: string;
  readonly thread: OrchestrationV2AppThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(input.id),
    type: "thread.created",
    threadId: input.thread.id,
    providerInstanceId,
    occurredAt: input.now,
    payload: input.thread,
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
      if (query.includes("FROM exodus_domain_events") && query.includes("MAX(sequence)")) {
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
      yield* sink
        .stream({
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

it.layer(layerWithSql)("EventSink live and catch-up streams", (it) => {
  it.effect.each(["high-water", "replay"] as const)(
    "bounds live events while the V2 %s query is blocked",
    (phase) =>
      Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const thread = makeThread(ThreadId.make(`thread:blocked-${phase}`), now);
        const [created] = yield* sink.write({
          events: [threadCreatedEvent({ id: `event:blocked-${phase}:created`, thread, now })],
        });
        const readStarted = yield* Deferred.make<void>();
        const readClosed = yield* Deferred.make<void>();
        const blockRead: Statement.Transformer = (statement) => {
          const [query] = statement.compile();
          if (
            query.includes("FROM exodus_domain_events") &&
            query.includes("MAX(sequence)") === (phase === "high-water")
          ) {
            return Deferred.succeed(readStarted, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(Deferred.succeed(readClosed, undefined)),
              Effect.as(statement),
            );
          }
          return Effect.succeed(statement);
        };
        const reader = yield* sink
          .stream({ threadId: thread.id, afterSequence: created!.sequence, bounded: true })
          .pipe(
            Stream.provideService(Statement.CurrentTransformer, blockRead),
            Stream.runDrain,
            Effect.result,
            Effect.forkScoped,
          );
        yield* Deferred.await(readStarted);
        yield* sink.write({
          events: Array.from({ length: LIVE_STREAM_MAX_ITEMS + 1 }, (_, index) => ({
            id: EventId.make(`event:blocked-${phase}:${index}`),
            type: "thread.metadata-updated" as const,
            threadId: thread.id,
            occurredAt: now,
            payload: { ...thread, title: `Updated ${index}` },
          })),
        });
        yield* Deferred.await(readClosed);
        const result = yield* Fiber.join(reader);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.equal(result.failure._tag, "EventSinkStreamError");
          assert.isTrue(isLiveStreamBufferError(result.failure.cause));
        }
      }),
  );

  it.effect(
    "keeps internal streams subscribed while replay is blocked beyond the RPC buffer cap",
    () =>
      Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const thread = makeThread(ThreadId.make("thread:internal-stream-burst"), now);
        const [created] = yield* sink.write({
          events: [threadCreatedEvent({ id: "event:internal-stream-burst:created", thread, now })],
        });
        const readStarted = yield* Deferred.make<void>();
        const releaseRead = yield* Deferred.make<void>();
        const blockHighWater: Statement.Transformer = (statement) => {
          const [query] = statement.compile();
          return query.includes("MAX(sequence)") && query.includes("FROM exodus_domain_events")
            ? Deferred.succeed(readStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseRead)),
                Effect.as(statement),
              )
            : Effect.succeed(statement);
        };
        const eventCount = LIVE_STREAM_MAX_ITEMS + 1;
        const reader = yield* sink
          .stream({ threadId: thread.id, afterSequence: created!.sequence })
          .pipe(
            Stream.provideService(Statement.CurrentTransformer, blockHighWater),
            Stream.take(eventCount),
            Stream.runCollect,
            Effect.forkScoped,
          );
        yield* Deferred.await(readStarted);
        const written = yield* sink.write({
          events: Array.from({ length: eventCount }, (_, index) => ({
            id: EventId.make(`event:internal-stream-burst:${index}`),
            type: "thread.metadata-updated" as const,
            threadId: thread.id,
            occurredAt: now,
            payload: { ...thread, title: `Updated ${index}` },
          })),
        });
        yield* Deferred.succeed(releaseRead, undefined);
        assert.deepEqual(
          (yield* Fiber.join(reader)).map((event) => event.sequence),
          written.map((event) => event.sequence),
        );
      }),
  );

  it.effect("filters worker replay and live queues without losing matching events", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:filtered-worker"), now);
      const other = makeThread(ThreadId.make("thread:filtered-worker-other"), now);
      const run: OrchestrationV2Run = {
        id: RunId.make("run:filtered-worker"),
        threadId: thread.id,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message:filtered-worker"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        queuePosition: null,
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: null,
      };
      const runEvent = (id: string, payload: OrchestrationV2Run): OrchestrationV2DomainEvent => ({
        id: EventId.make(id),
        type: "run.updated",
        threadId: payload.threadId,
        runId: payload.id,
        occurredAt: now,
        payload,
      });
      const history = yield* sink.write({
        events: [
          threadCreatedEvent({ id: "event:filtered-worker:created", thread, now }),
          threadCreatedEvent({ id: "event:filtered-worker:other", thread: other, now }),
          runEvent("event:filtered-worker:history", run),
          runEvent("event:filtered-worker:other-history", {
            ...run,
            id: RunId.make("run:filtered-worker-other"),
            threadId: other.id,
          }),
        ],
      });
      const original = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM exodus_domain_events
          WHERE sequence = ${history[0]!.sequence}
        `;
      yield* Effect.acquireRelease(
        sql`
            UPDATE exodus_domain_events SET payload_json = 'unreadable unrelated payload'
            WHERE sequence = ${history[0]!.sequence}
          `,
        () =>
          sql`
              UPDATE exodus_domain_events SET payload_json = ${original[0]!.payload_json}
              WHERE sequence = ${history[0]!.sequence}
            `.pipe(Effect.orDie),
      );
      const pull = yield* Stream.toPull(
        sink.stream({ threadId: thread.id, eventType: "run.updated" }),
      );
      assert.deepEqual(
        (yield* pull).map((stored) => stored.sequence),
        [history[2]!.sequence],
      );
      yield* sink.write({
        events: Array.from({ length: LIVE_STREAM_MAX_ITEMS + 1 }, (_, index) => ({
          id: EventId.make(`event:filtered-worker:output:${index}`),
          type: "thread.metadata-updated" as const,
          threadId: thread.id,
          occurredAt: now,
          payload: { ...thread, title: `Output ${index}` },
        })),
      });
      const live = yield* sink.write({
        events: [
          runEvent("event:filtered-worker:live:1", { ...run, status: "interrupted" }),
          runEvent("event:filtered-worker:live:2", { ...run, status: "failed" }),
        ],
      });
      const received = (yield* pull).map((stored) => stored.sequence);
      while (received.length < live.length) {
        received.push(...(yield* pull).map((stored) => stored.sequence));
      }
      assert.deepEqual(
        received,
        live.map((stored) => stored.sequence),
      );
    }),
  );

  it.effect("paginates catch-up beyond the event-store read limit", () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:foundation-large-catch-up");
      const thread = makeThread(threadId, now);
      const eventCount = 1_005;
      const events: Array<OrchestrationV2DomainEvent> = [
        threadCreatedEvent({ id: "event:foundation-catch-up:0", thread, now }),
        ...Array.from({ length: eventCount - 1 }, (_, index) => ({
          id: EventId.make(`event:foundation-catch-up:${index + 1}`),
          type: "thread.metadata-updated" as const,
          threadId,
          providerInstanceId,
          occurredAt: now,
          payload: {
            ...thread,
            title: `Catch-up update ${index + 1}`,
          },
        })),
      ];

      yield* eventSink.write({ events });
      const replayed = yield* eventSink.stream({ afterSequence: 0 }).pipe(
        Stream.take(eventCount),
        Stream.runCollect,
        Effect.map((events) => Array.from(events)),
      );

      assert.lengthOf(replayed, eventCount);
      assert.deepEqual(
        replayed.map((stored) => stored.sequence),
        Array.from({ length: eventCount }, (_, index) => index + 1),
      );
    }),
  );

  it.effect("does not lose or duplicate events while transitioning from catch-up to live", () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:foundation-stream-race");
      const thread = makeThread(threadId, now);
      const created = yield* eventSink.write({
        events: [threadCreatedEvent({ id: "event:foundation-stream-race:0", thread, now })],
      });

      let afterSequence = created[0]!.sequence;
      // oxlint-disable-next-line exodus/no-polling-loop-in-tests -- Fixed-count writes exercise the catch-up/live handoff; each iteration awaits its event rather than polling.
      for (let index = 1; index <= 32; index += 1) {
        const nextEvent = {
          id: EventId.make(`event:foundation-stream-race:${index}`),
          type: "thread.metadata-updated" as const,
          threadId,
          providerInstanceId,
          occurredAt: now,
          payload: { ...thread, title: `Race update ${index}` },
        } satisfies OrchestrationV2DomainEvent;
        const reader = yield* eventSink
          .stream({ threadId, afterSequence })
          .pipe(Stream.runHead, Effect.forkChild);
        yield* Effect.yieldNow;
        const written = yield* eventSink.write({ events: [nextEvent] });
        const received = yield* Fiber.join(reader);
        if (Option.isNone(received)) {
          return yield* Effect.die("The event stream ended before delivering the live event.");
        }
        assert.equal(received.value.sequence, written[0]?.sequence);
        assert.equal(received.value.event.id, nextEvent.id);
        afterSequence = received.value.sequence;
      }
    }),
  );
});

it.effect("releases priority when the last viewer leaves even with an internal subscriber", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const live = yield* makeEventSinkLive({
      eventStore: yield* EventStore.OrchestrationEventStore,
    });
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:viewer-priority");
    yield* sink.write({
      events: [threadCreatedEvent({ id: "event:viewer", thread: makeThread(threadId, now), now })],
    });
    const subscribe = (viewer: boolean) =>
      Effect.gen(function* () {
        const pull = yield* Stream.toPull(live.stream({ threadId, bounded: true, viewer }));
        assert.strictEqual((yield* pull.pipe(Effect.orDie))[0].event.threadId, threadId);
      });
    yield* subscribe(false);
    assert.isFalse(live.isViewed(threadId));
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* subscribe(true);
        assert.isTrue(live.isViewed(threadId));
        yield* Effect.scoped(subscribe(true));
        assert.isTrue(live.isViewed(threadId));
      }),
    );
    assert.isFalse(live.isViewed(threadId));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
