import { assert, it } from "@effect/vitest";
import { runtimeToolIdentity } from "../../../src/execution/provider/runtimeIdentity.ts";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderSessionId,
  PositiveInt,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  ModelSelection,
  ExecutionAppThread,
  ExecutionDomainEvent,
  ExecutionNode,
  ExecutionRuntimeRequest,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import { toolOutputImages } from "@exodus/shared/toolOutput";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import * as EventSink from "../../../src/execution/commit/EventSink.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import * as ProviderEventIngestor from "../../../src/execution/commit/ProviderEventIngestor.ts";
import * as ProviderInstanceRegistry from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";

import type { RuntimeRunEvent } from "../../../src/execution/policy/runtime/providerRuntimeEvents.ts";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import type { ServerProvider } from "@exodus/contracts/host";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import {
  makeProviderEventRoutingState,
  routeProviderEvent,
} from "../../../src/execution/runs/RunExecutionService.ts";

function nativeSettlement(input: {
  threadId: ThreadId;
  providerSessionId: ProviderSessionId;
  providerThreadId: ProviderThreadId;
  providerTurnId: ProviderTurnId;
  nodeId: NodeId;
  now: DateTime.Utc;
}) {
  return {
    type: "turn.settled" as const,
    origin: "native" as const,
    driver: CODEX_DRIVER,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
    turnId: input.providerTurnId,
    timestamp: input.now,
    runOrdinal: 1,
    outcome: "completed" as const,
    failure: null,
    threadDisposition: "reusable" as const,
    failureItemOrdinal: 2,
    providerThread: {
      id: input.providerThreadId,
      driver: CODEX_DRIVER,
      providerInstanceId: modelSelection.instanceId,
      providerSessionId: input.providerSessionId,
      appThreadId: input.threadId,
      ownerNodeId: input.nodeId,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle" as const,
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
    },
    rootNodeId: input.nodeId,
    attemptId: RunAttemptId.make("native-attempt"),
    providerTurnOrdinal: 1,
    startedAt: input.now,
  };
}

const layerTestDatabase = SqlitePersistence.layerMemory;
const layerTestStores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provide(layerTestDatabase),
);

const layerTestEventSink = EventSink.layer.pipe(
  Layer.provide(Layer.mergeAll(layerTestStores, layerTestDatabase)),
);

const layerEmptyInstances = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
  getInstance: () => Effect.undefined,
});
const makeLayerTest = <E>(
  ingestorEventSink: Layer.Layer<EventSink.EventSinkV2, E>,
  instances = layerEmptyInstances,
) =>
  Layer.mergeAll(
    instances,
    layerTestDatabase,
    layerTestStores,
    layerTestEventSink,
    IdAllocator.layer,
    ProviderEventIngestor.layer.pipe(
      Layer.provide(
        Layer.mergeAll(instances, layerTestStores, ingestorEventSink, IdAllocator.layer),
      ),
    ),
  );
const layerTest = makeLayerTest(layerTestEventSink);

// EventSink reports a lock that outlasted busy_timeout at BEGIN IMMEDIATE this way.
const lockTimeout = new EventSink.EventSinkWriteError({
  eventCount: 1,
  cause: new SqlError.SqlError({ reason: new SqlError.LockTimeoutError({ cause: null }) }),
});
const constraintFailure = new EventSink.EventSinkWriteError({
  eventCount: 1,
  cause: new SqlError.SqlError({ reason: new SqlError.ConstraintError({ cause: null }) }),
});

/** The ingestor's next sink writes of `events` fail with `errors`, in order; the rest go through. */
const layerFailingWrites = (
  errors: ReadonlyArray<EventSink.EventSinkWriteError>,
  matches: (events: ReadonlyArray<ExecutionDomainEvent>) => boolean = () => true,
) =>
  makeLayerTest(
    Layer.effect(
      EventSink.EventSinkV2,
      Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const pending = [...errors];
        const failNext = <A, R>(
          events: ReadonlyArray<ExecutionDomainEvent>,
          write: Effect.Effect<A, EventSink.EventSinkV2Error, R>,
        ) => Effect.suspend(() => (matches(events) ? (pending.shift() ?? write) : write));
        return EventSink.EventSinkV2.of({
          ...eventSink,
          write: (input) => failNext(input.events, eventSink.write(input)),
          writeIfRunCurrent: (input) => failNext(input.events, eventSink.writeIfRunCurrent(input)),
        });
      }),
    ).pipe(Layer.provide(layerTestEventSink)),
  );

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const CODEX_DRIVER = ProviderDriverKind.make("codex");

function threadCreatedEvent(
  now: DateTime.Utc,
): Effect.Effect<ExecutionDomainEvent, IdAllocator.IdAllocatorV2Error, IdAllocator.IdAllocatorV2> {
  return Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const projectId = yield* idAllocator.allocate.project({
      fixtureName: "provider-event-ingestor",
    });
    const threadId = yield* idAllocator.allocate.thread({
      fixtureName: "provider-event-ingestor",
      projectId,
    });
    const providerThreadId = idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId: "native-thread",
    });
    const thread: ExecutionAppThread = {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId,
      title: "Provider event ingestor",
      providerInstanceId: modelSelection.instanceId,
      modelSelection: modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      branchPullRequest: null,
      activeOrderKey: null,
      activeProviderThreadId: providerThreadId,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };

    return {
      id: yield* idAllocator.allocate.event({ threadId }),
      type: "thread.created",
      threadId,
      occurredAt: now,
      payload: thread,
    };
  });
}

const layer = it.layer(layerTest);

it.effect("refreshes the usage snapshot for a usage_limit failure", () =>
  Effect.gen(function* () {
    const refreshed = yield* Deferred.make<void>();
    const instance: ProviderInstance = {
      instanceId: ProviderInstanceId.make("cursor-work"),
      driverKind: ProviderDriverKind.make("cursor"),
      continuationIdentity: {
        driverKind: ProviderDriverKind.make("cursor"),
        continuationKey: "work",
      },
      enabled: true,
      displayName: undefined,
      runtimeDriver: {} as ProviderInstance["runtimeDriver"],
      textGeneration: {
        generateBranchName: () => Effect.die("unused"),
        generateCommitMessage: () => Effect.die("unused"),
        generatePrContent: () => Effect.die("unused"),
        generateThreadTitle: () => Effect.die("unused"),
        generateReviewGuide: () => Effect.die("unused"),
        generateTranscriptionPostProcessing: () => Effect.die("unused"),
      },
      snapshot: {
        refreshUsage: Deferred.succeed(refreshed, undefined).pipe(Effect.asVoid),
        getSnapshot: Effect.succeed({
          auth: { status: "authenticated" },
        } as ServerProvider),
        refresh: Effect.die("unused"),
        resolveMaintenance: () => Effect.die("unused"),
        applyUsageLimits: () => Effect.die("unused"),
        streamChanges: Stream.empty,
      },
    };
    const lookups: ProviderInstanceId[] = [];
    const instances = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
      getInstance: (id) =>
        Effect.sync(() => {
          lookups.push(id);
          return id === instance.instanceId ? instance : undefined;
        }),
    });
    yield* Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      yield* eventSink.write({ events: [threadEvent] });
      const input = {
        providerSessionId: yield* idAllocator.allocate.providerSession({
          providerInstanceId: instance.instanceId,
          threadId: threadEvent.threadId,
        }),
        providerInstanceId: instance.instanceId,
        threadId: threadEvent.threadId,
      };
      for (const failureClass of ["validation_error", "usage_limit"] as const) {
        const stored = yield* ingestor.ingestNormalized({
          ...input,
          event: {
            type: "turn.settled",
            origin: "host" as const,
            driver: instance.driverKind,
            providerThreadId: idAllocator.derive.providerThread({
              driver: instance.driverKind,
              nativeThreadId: "limited",
            }),
            providerTurnId: idAllocator.derive.providerTurn({
              driver: instance.driverKind,
              nativeTurnId: failureClass,
            }),
            runOrdinal: 1,
            failureItemOrdinal: 1,
            outcome: "failed",
            failure: makeProviderFailure({
              class: failureClass,
              message: "Provider rejected turn.",
            }),
            threadDisposition: "reusable",
          },
        });
        assert.equal(stored.length, 1);
        if (failureClass === "validation_error") assert.deepEqual(lookups, []);
        else {
          const event = stored[0]?.event;
          assert.equal(
            event?.type === "turn-item.updated" && event.payload.type === "error"
              ? event.payload.failure.resetAt
              : undefined,
            undefined,
          );
        }
      }
      assert.deepEqual(lookups, [instance.instanceId]);
      const sql = yield* SqlClient.SqlClient;
      const actors = yield* sql<{ actor_kind: string }>`
        SELECT DISTINCT actor_kind FROM exodus_domain_events WHERE stream_id = ${threadEvent.threadId}
      `;
      assert.deepEqual(
        actors.map((row) => row.actor_kind),
        ["server"],
      );
      yield* Deferred.await(refreshed);
    }).pipe(Effect.provide(makeLayerTest(layerTestEventSink, instances)));
  }),
);

it.effect("records accepted billed turn usage once without billing the context window", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const eventSink = yield* EventSink.EventSinkV2;
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const threadEvent = yield* threadCreatedEvent(now);
    yield* eventSink.write({ events: [threadEvent] });
    const providerSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId: modelSelection.instanceId,
      threadId: threadEvent.threadId,
    });
    const providerThreadId = idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId: "billing-thread",
    });
    const providerTurnId = idAllocator.derive.providerTurn({
      driver: CODEX_DRIVER,
      nativeTurnId: "billing-turn",
    });
    const input = {
      providerSessionId,
      providerInstanceId: modelSelection.instanceId,
      threadId: threadEvent.threadId,
      event: {
        ...nativeSettlement({
          threadId: threadEvent.threadId,
          providerSessionId,
          providerThreadId,
          providerTurnId,
          nodeId: NodeId.make("node:billing-turn"),
          now,
        }),
        tokenUsage: {
          usageStatus: "complete" as const,
          usageScope: "main_agent" as const,
          hasSubagents: false,
          inputTokens: 40,
          cachedInputTokens: 30,
          outputTokens: 10,
        },
        contextUsage: { usedTokens: 4100 },
      },
    };
    yield* ingestor.ingestNormalized(input);
    yield* ingestor.ingestNormalized(input);
    const ignored = yield* ingestor.ingestNormalized({
      ...input,
      event: {
        ...input.event,
        ...nativeSettlement({
          threadId: threadEvent.threadId,
          providerSessionId,
          providerThreadId,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "stale-billing-turn",
          }),
          nodeId: NodeId.make("node:stale-billing-turn"),
          now,
        }),
      },
      writeIfRunCurrent: {
        runId: RunId.make("missing-run"),
        activeAttemptId: RunAttemptId.make("stale-attempt"),
        expectedStatus: "running",
      },
    });
    assert.isEmpty(ignored);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "reports invalid provider questions as typed errors and still ingests valid questions",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const threadId = threadEvent.threadId;
      yield* eventSink.write({ events: [threadEvent] });
      const providerInstanceId = ProviderInstanceId.make("pi");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId,
        threadId,
      });
      const question = { id: "input", header: "Enter a value", question: "", options: [] };
      const event = {
        type: "interaction.requested",
        driver: ProviderDriverKind.make("pi"),
        threadId,
        runId: RunId.make("question-run"),
        rootNodeId: NodeId.make("question-root"),
        providerThreadId: ProviderThreadId.make("question-thread"),
        providerTurnId: ProviderTurnId.make("question-turn"),
        providerSessionId,
        runtimeRequestId: RuntimeRequestId.make(`${threadId}:question`),
        ordinal: PositiveInt.make(1),
        timestamp: now,
        request: {
          type: "interaction.requested",
          requestId: "question",
          kind: "ask_user",
          title: "Enter a value",
          timestamp: now,
          requiresResponse: true,
          askUserQuestions: [question],
        },
      } satisfies RuntimeRunEvent;
      const input = { providerSessionId, providerInstanceId, threadId, event };

      const error = yield* ingestor.ingestNormalized(input).pipe(Effect.flip);
      assert.instanceOf(error, ProviderEventIngestor.ProviderEventNormalizeError);
      assert.equal(
        error.message,
        `Failed to normalize provider event interaction.requested for thread ${threadId}.`,
      );
      assert.instanceOf(error.cause, Schema.SchemaError);
      assert.equal(yield* eventStore.latestAgentSequence(threadId), 1);
      const rejected = yield* projectionStore.getThreadProjection(threadId);
      assert.isEmpty(rejected.runtimeRequests);
      assert.isEmpty(rejected.nodes);
      assert.isEmpty(rejected.turnItems);

      const validEvent = {
        ...event,
        request: {
          ...event.request,
          askUserQuestions: [{ ...question, question: "Enter a value" }],
        },
      };
      const stored = yield* ingestor.ingestNormalized({ ...input, event: validEvent });
      assert.deepEqual(
        stored.map(({ event }) => event.type),
        ["runtime-request.updated", "node.updated", "turn-item.updated"],
      );
      const sql = yield* SqlClient.SqlClient;
      const actors = yield* sql<{ actor_kind: string }>`
        SELECT actor_kind FROM exodus_domain_events
        WHERE stream_id = ${threadId} ORDER BY sequence
      `;
      assert.deepEqual(
        actors.map((row) => row.actor_kind),
        ["server", "provider", "provider", "provider"],
      );
      const projection = yield* projectionStore.getThreadProjection(threadId);
      assert.lengthOf(projection.turnItems, 1);
      assert.deepInclude(projection.turnItems[0], {
        id: idAllocator.derive.approvalTurnItem({ requestId: event.runtimeRequestId }),
        type: "user_input_request",
        questions: validEvent.request.askUserQuestions,
      });
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "commits admitted turn ownership once and rejects a stale attempt without reopening a stopped run",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const threadId = threadEvent.threadId;
      const runId = RunId.make("run:admission");
      const attemptId = RunAttemptId.make("attempt:admission");
      const nodeId = NodeId.make("node:admission");
      const providerThreadId = ProviderThreadId.make("provider-thread:admission");
      const providerTurnId = ProviderTurnId.make("provider-turn:admission");
      const run: ExecutionRun = {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make("message:admission"),
        rootNodeId: nodeId,
        activeAttemptId: attemptId,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      yield* eventSink.write({
        events: [
          threadEvent,
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: run,
          },
        ],
      });
      const event = {
        type: "turn.admitted",
        driver: CODEX_DRIVER,
        threadId,
        runId,
        rootNodeId: nodeId,
        attemptId,
        providerThreadId,
        providerTurnId,
        turnId: providerTurnId,
        providerTurnOrdinal: 3,
        startedAt: now,
        timestamp: now,
        nativeThreadRef: { driver: CODEX_DRIVER, nativeId: "native-session", strength: "strong" },
      } satisfies RuntimeRunEvent;
      const input = {
        providerSessionId: ProviderSessionId.make("session:admission"),
        providerInstanceId: modelSelection.instanceId,
        threadId,
        runId,
        nodeId,
        event,
        writeIfRunCurrent: {
          runId,
          activeAttemptId: attemptId,
          expectedStatus: "running" as const,
        },
      };
      const stored = yield* ingestor.ingestNormalized(input);
      assert.lengthOf(stored, 1);
      assert.equal(stored[0]!.event.type, "provider-turn.updated");
      const turn = (yield* projections.getThreadProjection(threadId)).providerTurns[0]!;
      assert.equal(turn.id, providerTurnId);
      assert.equal(turn.runAttemptId, attemptId);
      assert.equal(turn.ordinal, 3);
      assert.deepEqual(turn.nativeThreadRef, event.nativeThreadRef);
      assert.equal(turn.status, "running");
      assert.deepEqual(turn.startedAt, now);
      const staleAttempt = RunAttemptId.make("attempt:stale");
      assert.isEmpty(
        yield* ingestor.ingestNormalized({
          ...input,
          event: { ...event, attemptId: staleAttempt },
          writeIfRunCurrent: { ...input.writeIfRunCurrent, activeAttemptId: staleAttempt },
        }),
      );
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "interrupted", completedAt: now },
          },
        ],
      });
      assert.isEmpty(yield* ingestor.ingestNormalized(input));
      const replayed = yield* eventStore.readAgentEvents({ threadId }).pipe(Stream.runCollect);
      assert.deepEqual(
        replayed.flatMap(({ event }) =>
          event.type === "provider-turn.updated" ? [event.payload] : [],
        ),
        [turn],
      );
    }).pipe(Effect.provide(layerTest)),
);

layer("ProviderEventIngestorV2", (it) => {
  it.effect("normalizes provider events through the real event log and projection store", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const providerThread: ExecutionProviderThread = {
        id: idAllocator.derive.providerThread({
          driver: CODEX_DRIVER,
          nativeThreadId: "native-thread",
        }),
        driver: CODEX_DRIVER,
        providerInstanceId: modelSelection.instanceId,
        providerSessionId,
        appThreadId: threadEvent.threadId,
        ownerNodeId: null,
        nativeThreadRef: {
          driver: CODEX_DRIVER,
          nativeId: "native-thread",
          strength: "strong",
        },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };

      yield* eventSink.write({ events: [threadEvent] });
      const storedEvents = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
        event: {
          ...nativeSettlement({
            threadId: threadEvent.threadId,
            providerSessionId,
            providerThreadId: providerThread.id,
            providerTurnId: ProviderTurnId.make("native-turn"),
            nodeId: NodeId.make("native-node"),
            now,
          }),
          providerThread,
        },
      });

      const projection = yield* projectionStore.getThreadProjection(threadEvent.threadId);
      const storedDomainEvents = yield* eventStore.readAgentEvents({}).pipe(Stream.runCollect);
      const afterFirstEvent = yield* eventStore
        .readAgentEvents({ afterSequence: 1, threadId: threadEvent.threadId })
        .pipe(Stream.runCollect);
      const latestThreadSequence = yield* eventStore.latestAgentSequence(threadEvent.threadId);

      assert.equal(storedEvents.length, 2);
      assert.equal(storedEvents[0]?.event.type, "provider-thread.updated");
      assert.deepEqual(
        projection.providerThreads.map((thread) => thread.id),
        [providerThread.id],
      );
      assert.deepEqual(
        Array.from(storedDomainEvents).map((stored) => stored.event.type),
        ["thread.created", "provider-thread.updated", "provider-turn.updated"],
      );
      assert.deepEqual(
        Array.from(storedDomainEvents).map((stored) => stored.sequence),
        [1, 2, 3],
      );
      assert.deepEqual(
        Array.from(afterFirstEvent).map((stored) => stored.event.type),
        ["provider-thread.updated", "provider-turn.updated"],
      );
      assert.equal(latestThreadSequence, 3);
    }),
  );

  it.effect("skips a content node update only when it matches the stored node", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const threadId = threadEvent.threadId;
      yield* eventSink.write({ events: [threadEvent] });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const input = {
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId,
        event: {
          type: "content.updated" as const,
          phase: "delta" as const,
          driver: ProviderDriverKind.make("pi"),
          threadId,
          runId: RunId.make("content-node-run"),
          rootNodeId: NodeId.make("content-node-root"),
          providerThreadId: ProviderThreadId.make("content-node-thread"),
          turnId: "content-node-turn",
          providerTurnId: ProviderTurnId.make("content-node-turn"),
          contentIndex: 0,
          ordinal: PositiveInt.make(1),
          kind: "text" as const,
          publishedText: "Partial",
          startedAt: now,
          timestamp: now,
        },
      };
      yield* eventSink.withProviderBatch(
        Effect.gen(function* () {
          assert.lengthOf(yield* ingestor.ingestNormalized(input), 3);
          assert.lengthOf(yield* ingestor.ingestNormalized(input), 2);
        }),
      );
      const first = yield* projectionStore.getThreadProjection(threadId);
      const node = first.nodes[0]!;
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "node.updated",
            threadId,
            occurredAt: now,
            payload: { ...node, status: "completed", completedAt: now },
          },
        ],
      });
      assert.lengthOf(yield* ingestor.ingestNormalized(input), 3);
      const projection = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(projection.nodes.find((entry) => entry.id === node.id)?.status, "running");
      const longText = "长回复 + Markdown `code`\n".repeat(1024);
      const long = yield* ingestor.ingestNormalized({
        ...input,
        event: { ...input.event, publishedText: longText },
      });
      const messageEvent = long.find((stored) => stored.event.type === "message.updated")!;
      const itemEvent = long.find((stored) => stored.event.type === "turn-item.updated")!;
      const raw = yield* sql<{
        readonly text: string;
        readonly anchor: number | null;
        readonly bytes: number;
      }>`SELECT json_extract(payload_json, '$.text') AS text,
          json_extract(payload_json, '$.messageTextSequence') AS anchor,
          octet_length(payload_json) AS bytes FROM exodus_domain_events
          WHERE sequence IN (${messageEvent.sequence}, ${itemEvent.sequence}) ORDER BY sequence`;
      assert.equal(raw[0]?.text, longText);
      assert.equal(raw[1]?.text, "");
      assert.equal(raw[1]?.anchor, messageEvent.sequence);
      assert.isBelow(raw[1]!.bytes, 2_000);
      assert.equal(
        itemEvent.event.type === "turn-item.updated" &&
          itemEvent.event.payload.type === "assistant_message"
          ? itemEvent.event.payload.text
          : null,
        longText,
      );
      // A replay may start between the message and its paired item; it must read the exact historical body.
      const replayFromItem = yield* eventStore
        .readAgentEvents({
          threadId,
          afterSequence: messageEvent.sequence,
          throughSequence: itemEvent.sequence,
        })
        .pipe(Stream.runCollect);
      assert.deepEqual(replayFromItem, [itemEvent]);
      // A disconnect has no native completed frame: seal the real text/status in all
      // three durable projections so a reconnect cannot resurrect a streaming row.
      yield* ingestor.ingestNormalized({
        ...input,
        event: { ...input.event, endedBy: "failed", publishedText: "Partial tail" },
      });
      const closed = yield* projectionStore.getThreadProjection(threadId);
      assert.deepInclude(closed.messages[0], { text: "Partial tail", streaming: false });
      assert.deepInclude(closed.turnItems[0], {
        text: "Partial tail",
        streaming: false,
        status: "failed",
      });
      assert.equal(closed.nodes[0]?.status, "failed");
      // A new store instance over the same SQLite state has no in-memory hint for this body.
      const historical = yield* Effect.gen(function* () {
        const fresh = yield* EventStore.OrchestrationEventStore;
        return yield* fresh
          .readAgentEvents({
            threadId,
            afterSequence: messageEvent.sequence,
            throughSequence: itemEvent.sequence,
          })
          .pipe(Stream.runCollect);
      }).pipe(Effect.provide(Layer.fresh(EventStore.layer)));
      assert.deepEqual(historical, [itemEvent]);
      // A separately committed or mismatching item is not deduplicated against an older record.
      if (
        itemEvent.event.type === "turn-item.updated" &&
        itemEvent.event.payload.type === "assistant_message"
      ) {
        const [separate] = yield* eventStore.appendAgentEvents({
          actorKind: "provider",
          events: [{ ...itemEvent.event, id: yield* idAllocator.allocate.event({ threadId }) }],
        });
        const [body] = yield* sql<{
          readonly text: string;
          readonly anchor: number | null;
        }>`SELECT json_extract(payload_json, '$.text') AS text, json_extract(payload_json, '$.messageTextSequence') AS anchor FROM exodus_domain_events WHERE sequence = ${separate!.sequence}`;
        assert.equal(body?.text, longText);
        assert.isNull(body?.anchor);
        if (messageEvent.event.type === "message.updated") {
          const full = yield* eventStore.appendAgentEvents({
            actorKind: "provider",
            events: [
              { ...messageEvent.event, id: yield* idAllocator.allocate.event({ threadId }) },
              {
                ...itemEvent.event,
                id: yield* idAllocator.allocate.event({ threadId }),
                payload: { ...itemEvent.event.payload, text: "A different timeline body" },
              },
            ],
          });
          const [different] = yield* sql<{
            readonly text: string;
            readonly anchor: number | null;
          }>`SELECT json_extract(payload_json, '$.text') AS text, json_extract(payload_json, '$.messageTextSequence') AS anchor FROM exodus_domain_events WHERE sequence = ${full[1]!.sequence}`;
          assert.equal(different?.text, "A different timeline body");
          assert.isNull(different?.anchor);
        }
      }
      // If persisted evidence is damaged, never present its blank storage placeholder as a real answer.
      yield* sql`UPDATE exodus_domain_events SET payload_json = json_set(payload_json, '$.messageTextSequence', 0) WHERE sequence = ${itemEvent.sequence}`;
      const damaged = yield* eventStore
        .readAgentEvents({
          threadId,
          afterSequence: messageEvent.sequence,
          throughSequence: itemEvent.sequence,
        })
        .pipe(Stream.runCollect, Effect.flip);
      assert.equal(damaged._tag, "PersistenceDecodeError");
    }),
  );

  it.effect("rolls back runs a provider rewound off its active branch", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const threadId = threadEvent.threadId;
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const rewoundThreadId = idAllocator.derive.providerThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "rewound-thread",
      });
      const otherThreadId = idAllocator.derive.providerThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "other-thread",
      });
      const scopeId = CheckpointScopeId.make("checkpoint-scope:rewound");
      const seedRun = Effect.fnUntraced(function* (input: {
        readonly ordinal: number;
        readonly providerThreadId: ProviderThreadId;
        readonly status: "completed" | "interrupted" | "running";
        readonly nativeTurnId: string | null;
      }) {
        const runId = RunId.make(`run:rewound:${input.ordinal}`);
        const attemptId = RunAttemptId.make(`attempt:rewound:${input.ordinal}`);
        const nodeId = NodeId.make(`node:rewound:${input.ordinal}`);
        const providerTurnId = ProviderTurnId.make(`provider-turn:rewound:${input.ordinal}`);
        const completedAt = input.status === "running" ? null : now;
        const eventId = () => idAllocator.allocate.event({ threadId });
        const events: Array<ExecutionDomainEvent> = [
          {
            id: yield* eventId(),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: {
              id: runId,
              threadId,
              ordinal: input.ordinal,
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              providerThreadId: input.providerThreadId,
              userMessageId: MessageId.make(`message:rewound:${input.ordinal}`),
              rootNodeId: nodeId,
              activeAttemptId: attemptId,
              status: input.status,
              requestedAt: now,
              startedAt: now,
              completedAt,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: yield* eventId(),
            type: "run-attempt.created",
            threadId,
            occurredAt: now,
            payload: {
              id: attemptId,
              runId,
              attemptOrdinal: 1,
              rootNodeId: nodeId,
              providerInstanceId: modelSelection.instanceId,
              providerThreadId: input.providerThreadId,
              providerTurnId,
              reason: "initial",
              status: input.status,
              startedAt: now,
              completedAt,
            },
          },
          {
            id: yield* eventId(),
            type: "provider-turn.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: providerTurnId,
              providerThreadId: input.providerThreadId,
              nodeId,
              runAttemptId: attemptId,
              nativeTurnRef:
                input.nativeTurnId === null
                  ? {
                      driver: CODEX_DRIVER,
                      nativeId: `synthetic:${input.ordinal}`,
                      strength: "weak",
                    }
                  : { driver: CODEX_DRIVER, nativeId: input.nativeTurnId, strength: "strong" },
              ordinal: input.ordinal,
              status: input.status,
              startedAt: now,
              completedAt,
            },
          },
          {
            id: yield* eventId(),
            type: "node.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: nodeId,
              threadId,
              runId,
              parentNodeId: null,
              rootNodeId: nodeId,
              kind: "root_turn",
              status: input.status,
              countsForRun: true,
              providerThreadId: input.providerThreadId,
              providerTurnId,
              nativeItemRef: null,
              runtimeRequestId: null,
              checkpointScopeId: scopeId,
              startedAt: now,
              completedAt,
            },
          },
          ...(input.status === "completed"
            ? [
                {
                  id: yield* eventId(),
                  type: "checkpoint.captured" as const,
                  threadId,
                  occurredAt: now,
                  payload: {
                    id: CheckpointId.make(`checkpoint:rewound:${input.ordinal}`),
                    threadId,
                    scopeId,
                    runId,
                    nodeId,
                    parentCheckpointId: null,
                    ordinalWithinScope: input.ordinal,
                    appRunOrdinal: input.ordinal,
                    ref: CheckpointRef.make(`refs/t3/checkpoints/rewound/${input.ordinal}`),
                    status: "ready" as const,
                    files: [],
                    capturedAt: now,
                  },
                },
              ]
            : []),
        ];
        yield* eventSink.write({ events });
        return runId;
      });

      yield* eventSink.write({ events: [threadEvent] });
      const otherProviderRun = yield* seedRun({
        ordinal: 1,
        providerThreadId: otherThreadId,
        status: "completed",
        nativeTurnId: "other-turn",
      });
      const keptRun = yield* seedRun({
        ordinal: 2,
        providerThreadId: rewoundThreadId,
        status: "completed",
        nativeTurnId: "kept-turn",
      });
      const abandonedRun = yield* seedRun({
        ordinal: 3,
        providerThreadId: rewoundThreadId,
        status: "completed",
        nativeTurnId: "abandoned-turn",
      });
      const unlocatedRun = yield* seedRun({
        ordinal: 4,
        providerThreadId: rewoundThreadId,
        status: "interrupted",
        nativeTurnId: null,
      });
      const rewindingRun = yield* seedRun({
        ordinal: 5,
        providerThreadId: rewoundThreadId,
        status: "running",
        nativeTurnId: null,
      });

      yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId,
        runId: rewindingRun,
        event: {
          ...nativeSettlement({
            threadId,
            providerSessionId,
            providerThreadId: rewoundThreadId,
            providerTurnId: ProviderTurnId.make("provider-turn:rewound:5"),
            nodeId: NodeId.make("node:rewound:5"),
            now,
          }),
          providerThread: {
            id: rewoundThreadId,
            driver: CODEX_DRIVER,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: {
              driver: CODEX_DRIVER,
              nativeId: "rewound-thread",
              strength: "strong",
            },
            nativeConversationHeadRef: {
              driver: CODEX_DRIVER,
              nativeId: "kept-turn-reply",
              strength: "strong",
            },
            status: "idle",
            firstRunOrdinal: 2,
            lastRunOrdinal: 5,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
          retainedEntryIds: ["turn-started-outside-t3", "kept-turn"],
        },
      });

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const runIds = [otherProviderRun, keptRun, abandonedRun, unlocatedRun, rewindingRun];
      assert.deepEqual(
        runIds.map((runId) => projection.runs.find((run) => run.id === runId)?.status),
        ["completed", "completed", "rolled_back", "rolled_back", "running"],
      );
      assert.deepEqual(
        runIds.map((runId) => projection.nodes.find((node) => node.runId === runId)?.status),
        ["completed", "completed", "rolled_back", "rolled_back", "running"],
      );
      assert.deepEqual(
        [otherProviderRun, keptRun, abandonedRun].map(
          (runId) =>
            projection.checkpoints.find((checkpoint) => checkpoint.runId === runId)?.status,
        ),
        ["ready", "ready", "stale"],
      );
      assert.equal(
        projection.providerThreads.find((thread) => thread.id === rewoundThreadId)?.lastRunOrdinal,
        5,
      );
    }),
  );

  it.effect(
    "treats successful provider terminal markers as non-persisted orchestration control signals",
    () =>
      Effect.gen(function* () {
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-event-terminal",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-event-terminal",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const stored = yield* ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId,
          event: {
            type: "turn.settled",
            origin: "host" as const,
            driver: CODEX_DRIVER,
            providerThreadId: idAllocator.derive.providerThread({
              driver: CODEX_DRIVER,
              nativeThreadId: "native-thread",
            }),
            providerTurnId: idAllocator.derive.providerTurn({
              driver: CODEX_DRIVER,
              nativeTurnId: "native-turn",
            }),
            runOrdinal: 1,
            outcome: "completed",
            failure: null,
            threadDisposition: "reusable",
          },
        });

        assert.deepEqual(stored, []);
      }),
  );

  it.effect.each(["interrupted", "control"] as const)(
    "dismisses only native questions when a provider turn ends with %s",
    (terminal) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const eventSink = yield* EventSink.EventSinkV2;
        const eventStore = yield* EventStore.OrchestrationEventStore;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const threadEvent = yield* threadCreatedEvent(now);
        const threadId = threadEvent.threadId;
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const providerThreadId = idAllocator.derive.providerThread({
          driver: CODEX_DRIVER,
          nativeThreadId: `${threadId}:questions`,
        });
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: `${threadId}:questions`,
        });
        const otherTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: `${threadId}:other-turn`,
        });
        const specs = [
          { key: "native", responseCapability: { type: "live", providerSessionId } },
          {
            key: "unavailable",
            responseCapability: { type: "not_resumable", reason: "Turn ended" },
          },
          { key: "message", responseCapability: { type: "message" } },
          { key: "answered", responseCapability: { type: "live", providerSessionId } },
          { key: "other-turn", responseCapability: { type: "live", providerSessionId } },
          { key: "approval", responseCapability: { type: "live", providerSessionId } },
          { key: "retained", responseCapability: { type: "live", providerSessionId } },
        ] as const;
        const fixtures = specs.map((spec, ordinal) => {
          const nodeId = NodeId.make(`${threadId}:${spec.key}`);
          const resolved = spec.key === "answered";
          const request: ExecutionRuntimeRequest = {
            id: RuntimeRequestId.make(`${threadId}:${spec.key}`),
            nodeId,
            providerTurnId: spec.key === "other-turn" ? otherTurnId : providerTurnId,
            nativeRequestRef: null,
            kind: spec.key === "approval" ? "command" : "user_input",
            status: resolved ? "resolved" : "pending",
            responseCapability: spec.responseCapability,
            createdAt: now,
            resolvedAt: resolved ? now : null,
          };
          const node: ExecutionNode = {
            id: nodeId,
            threadId,
            runId: null,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: spec.key === "approval" ? "approval_request" : "user_input_request",
            status: resolved ? "completed" : "waiting",
            countsForRun: false,
            providerThreadId,
            providerTurnId: request.providerTurnId,
            nativeItemRef: null,
            runtimeRequestId: request.id,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: resolved ? now : null,
          };
          const item: ExecutionTurnItem = {
            id: TurnItemId.make(`${threadId}:${spec.key}`),
            threadId,
            runId: null,
            nodeId,
            providerThreadId,
            providerTurnId: request.providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal,
            status: resolved ? "completed" : "waiting",
            title: "Which option?",
            startedAt: now,
            completedAt: resolved ? now : null,
            updatedAt: now,
            ...(spec.key === "approval"
              ? { type: "approval_request", requestId: request.id, requestKind: "command" }
              : {
                  type: "user_input_request",
                  requestId: request.id,
                  questions: [],
                  ...(spec.key === "message" ? { responseMode: "message" as const } : {}),
                }),
          };
          return { key: spec.key, request, node, item };
        });
        const seedEvents: Array<ExecutionDomainEvent> = [threadEvent];
        for (const fixture of fixtures) {
          for (const payload of [
            { type: "runtime-request.updated" as const, payload: fixture.request },
            { type: "node.updated" as const, payload: fixture.node },
            { type: "turn-item.updated" as const, payload: fixture.item },
          ]) {
            seedEvents.push({
              id: yield* idAllocator.allocate.event({ threadId }),
              threadId,
              occurredAt: now,
              ...payload,
            });
          }
        }
        yield* eventSink.write({ events: seedEvents });
        const retainedRuntimeRequestIds = [RuntimeRequestId.make(`${threadId}:retained`)];
        const input = {
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId,
          event:
            terminal === "control"
              ? {
                  type: "turn.settled" as const,
                  origin: "host" as const,
                  driver: CODEX_DRIVER,
                  providerThreadId,
                  providerTurnId,
                  runOrdinal: 1,
                  outcome: "completed" as const,
                  failure: null,
                  threadDisposition: "reusable" as const,
                  retainedRuntimeRequestIds,
                }
              : {
                  ...nativeSettlement({
                    threadId,
                    providerSessionId,
                    providerThreadId,
                    providerTurnId,
                    nodeId: NodeId.make(`${threadId}:root`),
                    now,
                  }),
                  outcome: terminal,
                  retainedRuntimeRequestIds,
                },
        };
        const stored = yield* ingestor.ingestNormalized(input);
        const projection = yield* projectionStore.getThreadProjection(threadId);
        for (const fixture of fixtures) {
          const closed = fixture.key === "native" || fixture.key === "unavailable";
          const request = projection.runtimeRequests.find(
            (item) => item.id === fixture.request.id,
          )!;
          const node = projection.nodes.find((item) => item.id === fixture.node.id)!;
          const item = projection.turnItems.find((item) => item.id === fixture.item.id)!;
          if (closed) {
            assert.equal(request.status, "cancelled");
            assert.isNotNull(request.resolvedAt);
            assert.equal(node.status, "cancelled");
            assert.isNotNull(node.completedAt);
            assert.equal(item.status, "cancelled");
            assert.isNotNull(item.completedAt);
          } else {
            assert.equal(request.status, fixture.request.status);
            assert.equal(node.status, fixture.node.status);
            assert.equal(item.status, fixture.item.status);
          }
        }
        assert.equal(
          stored.filter((entry) => entry.event.type === "runtime-request.updated").length,
          2,
        );
        assert.deepEqual(
          (yield* projectionStore.getPendingNativeUserInputs(
            threadId,
            providerTurnId,
          )).runtimeRequests.map((request) => request.id),
          retainedRuntimeRequestIds,
        );
        const replayed = yield* eventStore.readAgentEvents({ threadId }).pipe(Stream.runCollect);
        assert.equal(
          replayed.filter(
            (entry) =>
              entry.event.type === "runtime-request.updated" &&
              entry.event.payload.status === "cancelled",
          ).length,
          2,
        );
        const repeated = yield* ingestor.ingestNormalized(input);
        assert.isFalse(repeated.some((entry) => entry.event.type === "runtime-request.updated"));
      }),
  );

  it.effect(
    "preserves an answer committed after terminal normalization reads a pending question",
    () =>
      Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const eventStore = yield* EventStore.OrchestrationEventStore;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const now = yield* DateTime.now;
        const threadEvent = yield* threadCreatedEvent(now);
        const threadId = threadEvent.threadId;
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const providerThreadId = idAllocator.derive.providerThread({
          driver: CODEX_DRIVER,
          nativeThreadId: `${threadId}:race`,
        });
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: `${threadId}:race`,
        });
        const nodeId = NodeId.make(`${threadId}:question`);
        const request: ExecutionRuntimeRequest = {
          id: RuntimeRequestId.make(`${threadId}:question`),
          nodeId,
          providerTurnId,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "live", providerSessionId },
          createdAt: now,
          resolvedAt: null,
        };
        const node: ExecutionNode = {
          id: nodeId,
          threadId,
          runId: null,
          parentNodeId: null,
          rootNodeId: nodeId,
          kind: "user_input_request",
          status: "waiting",
          countsForRun: false,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          runtimeRequestId: request.id,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        };
        const item: ExecutionTurnItem = {
          id: TurnItemId.make(`${threadId}:question`),
          threadId,
          runId: null,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: "Which option?",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId: request.id,
          questions: [],
        };
        const seedEvents: Array<ExecutionDomainEvent> = [threadEvent];
        for (const payload of [
          { type: "runtime-request.updated" as const, payload: request },
          { type: "node.updated" as const, payload: node },
          { type: "turn-item.updated" as const, payload: item },
        ])
          seedEvents.push({
            id: yield* idAllocator.allocate.event({ threadId }),
            threadId,
            occurredAt: now,
            ...payload,
          });
        yield* eventSink.write({ events: seedEvents });
        const normalized = yield* Deferred.make<void>();
        const releaseTerminalWrite = yield* Deferred.make<void>();
        const gatedSink = EventSink.EventSinkV2.of({
          ...eventSink,
          write: (input) =>
            Deferred.succeed(normalized, undefined).pipe(
              Effect.andThen(Deferred.await(releaseTerminalWrite)),
              Effect.andThen(eventSink.write(input)),
            ),
        });
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2.pipe(
          Effect.provide(Layer.fresh(ProviderEventIngestor.layer)),
          Effect.provideService(EventSink.EventSinkV2, gatedSink),
        );
        const terminal = yield* ingestor
          .ingestNormalized({
            providerSessionId,
            providerInstanceId: modelSelection.instanceId,
            threadId,
            event: {
              ...nativeSettlement({
                threadId,
                providerSessionId,
                providerThreadId,
                providerTurnId,
                nodeId,
                now,
              }),
            },
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(normalized);
        const answers = { decision: "Use the existing workspace" };
        const responseEvents: Array<ExecutionDomainEvent> = [];
        for (const payload of [
          {
            type: "runtime-request.updated" as const,
            payload: { ...request, status: "resolved" as const, answers, resolvedAt: now },
          },
          {
            type: "node.updated" as const,
            payload: { ...node, status: "completed" as const, completedAt: now },
          },
          {
            type: "turn-item.updated" as const,
            payload: { ...item, status: "completed" as const, completedAt: now },
          },
        ])
          responseEvents.push({
            id: yield* idAllocator.allocate.event({ threadId }),
            threadId,
            occurredAt: now,
            ...payload,
          });
        yield* eventSink.write({ events: responseEvents });
        yield* Deferred.succeed(releaseTerminalWrite, undefined);
        const committedTerminal = yield* Fiber.join(terminal);
        assert.deepEqual(
          committedTerminal.map((stored) => stored.event.type),
          ["provider-thread.updated", "provider-turn.updated"],
        );
        const projection = yield* projections.getThreadProjection(threadId);
        const answered = projection.runtimeRequests.find((entry) => entry.id === request.id)!;
        assert.equal(answered.status, "resolved");
        assert.deepEqual(answered.answers, answers);
        assert.equal(projection.nodes.find((entry) => entry.id === nodeId)!.status, "completed");
        assert.equal(
          projection.turnItems.find((entry) => entry.id === item.id)!.status,
          "completed",
        );
        const history = yield* eventStore.readAgentEvents({ threadId }).pipe(Stream.runCollect);
        assert.isFalse(
          history.some(
            (stored) =>
              stored.event.type === "runtime-request.updated" &&
              stored.event.payload.status === "cancelled",
          ),
        );
      }),
  );

  it.effect("persists a failed provider terminal as one expected error item", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const retryStartedAt = DateTime.makeUnsafe(DateTime.toEpochMillis(now) - 5_000);
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const providerThreadId = idAllocator.derive.providerThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "native-thread-failed",
      });
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: CODEX_DRIVER,
        nativeTurnId: "native-turn-failed",
      });

      yield* eventSink.write({ events: [threadEvent] });
      const stored = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
        event: {
          type: "turn.settled",
          origin: "host" as const,
          driver: CODEX_DRIVER,
          providerThreadId,
          providerTurnId,
          runOrdinal: 1,
          failureItemOrdinal: 102,
          outcome: "failed",
          failure: makeProviderFailure({
            message: "Invalid reasoning effort.",
            code: "invalid_request",
            class: "validation_error",
          }),
          retry: {
            attempt: 3,
            maxAttempts: 3,
            retryDelayMs: 2_000,
          },
          retryStartedAt,
          threadDisposition: "reusable",
        },
      });

      const projection = yield* projectionStore.getThreadProjection(threadEvent.threadId);
      const errorItems = projection.visibleTurnItems.filter(
        (candidate) => candidate.item.type === "error",
      );

      assert.equal(stored.length, 1);
      assert.equal(stored[0]?.event.type, "turn-item.updated");
      assert.equal(errorItems.length, 1);
      const errorItem = errorItems[0]?.item;
      assert.equal(errorItem?.type, "error");
      if (errorItem?.type !== "error") return;
      assert.equal(errorItem.failure.message, "Invalid reasoning effort.");
      assert.equal(errorItem.failure.code, "invalid_request");
      assert.deepEqual(errorItem.retry, {
        attempt: 3,
        maxAttempts: 3,
        retryDelayMs: 2_000,
      });
      const errorStartedAt = errorItem.startedAt;
      assert.ok(errorStartedAt);
      assert.equal(DateTime.toEpochMillis(errorStartedAt), DateTime.toEpochMillis(retryStartedAt));
      assert.equal(errorItem.providerThreadId, providerThreadId);
      assert.equal(errorItem.providerTurnId, providerTurnId);
    }),
  );

  it.effect("commits a native failed turn once and reads its compatible error projection", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const providerThreadId = ProviderThreadId.make("native-failed-thread");
      const providerTurnId = ProviderTurnId.make("native-failed-turn");
      const native = {
        type: "turn.settled" as const,
        origin: "native" as const,
        threadDisposition: "reusable" as const,
        failure: makeProviderFailure({
          message: "Provider disconnected. token=private-value",
          class: "provider_error",
        }),
        outcome: "failed" as const,
        turnId: providerTurnId,
        timestamp: now,
        errorMessage: "Provider disconnected. token=private-value",
        driver: CODEX_DRIVER,
        providerThreadId,
        providerTurnId,
        providerThread: {
          id: providerThreadId,
          driver: CODEX_DRIVER,
          providerInstanceId: modelSelection.instanceId,
          providerSessionId,
          appThreadId: threadEvent.threadId,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "idle" as const,
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        },
        rootNodeId: NodeId.make("native-failed-node"),
        attemptId: RunAttemptId.make("native-failed-attempt"),
        providerTurnOrdinal: 1,
        startedAt: now,
        runOrdinal: 1,
        failureItemOrdinal: 2,
      };
      const identity = {
        rootNodeId: native.rootNodeId,
        threadId: threadEvent.threadId,
        runId: RunId.make("native-failed-run"),
        attemptId: RunAttemptId.make("native-failed-attempt"),
        providerThreadId,
      };
      const routing = makeProviderEventRoutingState({ identity, providerTurnId });
      assert.isTrue(routeProviderEvent(native, identity, routing)[0]);
      for (const stale of [
        { ...native, attemptId: RunAttemptId.make("earlier-attempt") },
        { ...native, rootNodeId: NodeId.make("other-root") },
        { ...native, turnId: "other-native-turn" },
        {
          ...native,
          providerThread: { ...native.providerThread, appThreadId: ThreadId.make("other-thread") },
        },
        {
          ...native,
          providerThread: {
            ...native.providerThread,
            id: ProviderThreadId.make("other-provider-thread"),
          },
        },
      ]) {
        assert.deepEqual(routeProviderEvent(stale, identity, routing), [false, routing]);
      }
      assert.isFalse(
        routeProviderEvent(
          { ...native, providerTurnId: ProviderTurnId.make("stale") },
          identity,
          routing,
        )[0],
      );
      yield* eventSink.write({ events: [threadEvent] });
      const stored = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
        event: native,
      });
      assert.deepEqual(
        stored.map(({ event }) => event.type),
        ["provider-thread.updated", "provider-turn.updated", "turn-item.updated"],
      );
      const projection = yield* projectionStore.getThreadProjection(threadEvent.threadId);
      const errors = projection.visibleTurnItems.filter(({ item }) => item.type === "error");
      assert.equal(errors.length, 1);
      const error = errors[0]?.item;
      assert.equal(error?.type, "error");
      if (error?.type !== "error") return;
      assert.equal(error.failure.class, "provider_error");
      assert.equal(error.failure.message, "Provider disconnected. token=[REDACTED]");
      assert.equal(error.providerTurnId, providerTurnId);
      const rejected = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
        runId: identity.runId,
        event: native,
        writeIfRunCurrent: {
          runId: identity.runId,
          activeAttemptId: identity.attemptId,
          expectedStatus: "running",
        },
      });
      assert.equal(rejected.length, 0);
      const journal = yield* eventStore
        .readAgentEvents({ threadId: threadEvent.threadId })
        .pipe(Stream.runCollect);
      assert.equal(journal.filter(({ event }) => event.type === "turn-item.updated").length, 1);
      // The same native settlement commits successful recovery references and usage together.
      const completed = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
        event: {
          ...native,
          outcome: "completed",
          failure: null,
          nativeSessionId: "recovered-native-session",
          nativeEntryId: "recovered-native-entry",
          contextUsage: { usedTokens: 4100, maxTokens: 10000 },
          tokenUsage: {
            usageStatus: "partial",
            usageScope: "main_agent",
            outputTokens: 7,
            hasSubagents: false,
          },
        },
      });
      assert.deepEqual(
        completed.map(({ event }) => event.type),
        ["provider-thread.updated", "provider-turn.updated"],
      );
      const recoveredThread = completed[0]?.event;
      assert.equal(recoveredThread?.type, "provider-thread.updated");
      if (recoveredThread?.type !== "provider-thread.updated") return;
      assert.equal(recoveredThread.payload.nativeThreadRef?.nativeId, "recovered-native-session");
      assert.equal(
        recoveredThread.payload.nativeConversationHeadRef?.nativeId,
        "recovered-native-entry",
      );
      const recoveredTurn = completed[1]?.event;
      assert.equal(recoveredTurn?.type, "provider-turn.updated");
      if (recoveredTurn?.type !== "provider-turn.updated") return;
      assert.equal(recoveredTurn.payload.status, "completed");
      assert.equal(recoveredTurn.payload.tokenUsage?.usedTokens, 4100);
      assert.isUndefined(recoveredTurn.payload.tokenUsage?.inputTokens);
      assert.equal(recoveredTurn.payload.turnTokenUsage?.usageStatus, "partial");
    }),
  );

  it.effect("stores tool image bytes only where a tool-output-image asset serves them", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const readBase64 = Buffer.alloc(30_000, 7).toString("base64");
      const screenshotBase64 = Buffer.alloc(20_000, 9).toString("base64");
      const toolItem = (
        toolCallId: string,
        ordinal: number,
        toolName: string,
        structuredOutput: unknown,
      ): Extract<RuntimeRunEvent, { type: "tool.completed" }> => ({
        type: "tool.completed",
        driver: ProviderDriverKind.make("pi"),
        threadId: threadEvent.threadId,
        runId: RunId.make("image-tool-run"),
        rootNodeId: NodeId.make("image-tool-root"),
        providerThreadId: ProviderThreadId.make("image-tool-thread"),
        providerTurnId: ProviderTurnId.make("image-tool-turn"),
        turnId: "image-tool-turn",
        ordinal: PositiveInt.make(ordinal),
        toolCallId,
        toolName,
        args: {},
        structuredOutput,
        startedAt: now,
        timestamp: now,
        interrupted: false,
        isError: false,
      });
      const read = toolItem("turn-item:read-image", 1, "read", {
        type: "image",
        file: { base64: readBase64, type: "image/png", originalSize: 30_000 },
      });
      const screenshot = toolItem("turn-item:screenshot", 2, "mcp__exodus__device_screenshot", {
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: screenshotBase64 },
          },
        ],
      });

      yield* eventSink.write({ events: [threadEvent] });
      for (const event of [read, screenshot]) {
        yield* ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: threadEvent.threadId,
          event,
        });
      }

      const storedEvents = yield* eventStore
        .readAgentEvents({ threadId: threadEvent.threadId, eventType: "turn-item.updated" })
        .pipe(Stream.runCollect);
      const storedJson = JSON.stringify(Array.from(storedEvents, (stored) => stored.event));
      const projectedRead = yield* projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: runtimeToolIdentity(read).itemId,
      });
      const projectedScreenshot = yield* projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: runtimeToolIdentity(screenshot).itemId,
      });

      assert.equal(storedJson.includes(readBase64), false);
      assert.equal(storedJson.includes(screenshotBase64), true);
      assert.deepEqual(projectedRead?.type === "dynamic_tool" ? projectedRead.output : null, {
        type: "image",
        file: { type: "image/png", originalSize: 30_000, sizeBytes: 30_000 },
      });
      assert.deepEqual(
        toolOutputImages(
          projectedScreenshot?.type === "dynamic_tool" ? projectedScreenshot.output : null,
        ),
        [{ mimeType: "image/png", data: screenshotBase64 }],
      );
    }),
  );

  it.effect("keeps a steered message pending until the provider reports it read", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const runId = RunId.make("run:steer-read");
      const messageId = MessageId.make("message:steer-read");
      const providerTurnId = ProviderTurnId.make("turn:steer-read");
      const steer: ExecutionTurnItem = {
        id: idAllocator.derive.userTurnItem({ messageId }),
        threadId: threadEvent.threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "pending",
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        messageId,
        inputIntent: "steer",
        text: "Steer behind a command",
        attachments: [],
      };
      yield* eventSink.write({ events: [threadEvent] });
      const projected = projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: steer.id,
      });
      const steerUpdated = (status: "queued" | "consumed" | "unknown", target = providerTurnId) =>
        ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: threadEvent.threadId,
          event: {
            type: "steer.updated",
            driver: CODEX_DRIVER,
            threadId: threadEvent.threadId,
            providerTurnId: target,
            messageId,
            status,
          },
        });

      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId: threadEvent.threadId }),
            type: "turn-item.updated",
            threadId: threadEvent.threadId,
            runId,
            occurredAt: now,
            payload: steer,
          },
        ],
      });
      yield* steerUpdated("queued");
      yield* steerUpdated("consumed", ProviderTurnId.make("wrong-turn"));
      assert.deepInclude(yield* projected, {
        status: "pending",
        steerReceipt: "queued",
        completedAt: null,
      });
      yield* steerUpdated("consumed");
      assert.isEmpty(yield* steerUpdated("queued"));
      assert.isEmpty(yield* steerUpdated("unknown"));
      assert.isEmpty(yield* steerUpdated("consumed"));
      assert.deepInclude(yield* projected, { status: "completed", steerReceipt: "consumed" });
    }),
  );

  it.effect("stores a bounded copy of a large file-change diff in both SQLite tables", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const largeDiff = `@@ -0,0 +1 @@\n${"+generated line\n".repeat(150_000)}`;
      const fileChange = (
        toolCallId: string,
        ordinal: number,
        diffStr: string,
      ): Extract<RuntimeRunEvent, { type: "tool.completed" }> => ({
        type: "tool.completed",
        driver: ProviderDriverKind.make("pi"),
        threadId: threadEvent.threadId,
        runId: RunId.make("file-tool-run"),
        rootNodeId: NodeId.make("file-tool-root"),
        providerThreadId: ProviderThreadId.make("file-tool-thread"),
        providerTurnId: ProviderTurnId.make("file-tool-turn"),
        turnId: "file-tool-turn",
        ordinal: PositiveInt.make(ordinal),
        toolCallId,
        toolName: "edit",
        args: { path: "src/generated.ts" },
        details: { patch: diffStr },
        startedAt: now,
        timestamp: now,
        interrupted: false,
        isError: false,
      });
      const large = fileChange("turn-item:large-diff", 1, largeDiff);
      const small = fileChange("turn-item:small-diff", 2, "@@ -1 +1 @@\n-old\n+new\n");

      yield* eventSink.write({ events: [threadEvent] });
      for (const event of [large, small]) {
        yield* ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: threadEvent.threadId,
          event,
        });
      }

      const sql = yield* SqlClient.SqlClient;
      const storedBytes = yield* sql<{ readonly events: number; readonly projection: number }>`
        SELECT
          (SELECT SUM(LENGTH(payload_json)) FROM exodus_domain_events
            WHERE stream_id = ${threadEvent.threadId} AND event_type = 'turn-item.updated') AS events,
          (SELECT SUM(LENGTH(payload_json)) FROM exodus_timeline_items
            WHERE thread_id = ${threadEvent.threadId}) AS projection
      `;
      const projectedLarge = yield* projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: runtimeToolIdentity(large).itemId,
      });
      const projectedSmall = yield* projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: runtimeToolIdentity(small).itemId,
      });

      assert.isAbove(largeDiff.length, 2_000_000);
      assert.isBelow(storedBytes[0]!.events, 100_000);
      assert.isBelow(storedBytes[0]!.projection, 100_000);
      assert.isTrue(projectedLarge?.type === "file_change");
      if (projectedLarge?.type !== "file_change") return;
      assert.equal(projectedLarge.fileName, "src/generated.ts");
      assert.isBelow(projectedLarge.diffStr?.length ?? 0, 40_000);
      assert.isTrue(largeDiff.startsWith(projectedLarge.diffStr?.split("\n…")[0] ?? "-"));
      assert.deepInclude(projectedSmall, {
        id: runtimeToolIdentity(small).itemId,
        type: "file_change",
        fileName: "src/generated.ts",
        diffStr: "@@ -1 +1 @@\n-old\n+new\n",
        status: "completed",
      });
    }),
  );

  it.effect("routes messages to their child app thread", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const rootEvent = yield* threadCreatedEvent(now);
      if (rootEvent.type !== "thread.created") {
        throw new Error("Expected a thread.created fixture event");
      }
      const childThreadId = yield* idAllocator.allocate.thread({
        fixtureName: "message-child",
        projectId: rootEvent.payload.projectId!,
      });
      const childRootNodeId = NodeId.make("node:subagent-root");
      const childThread: ExecutionAppThread = {
        ...rootEvent.payload,
        id: childThreadId,
        title: "inspect package",
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: rootEvent.threadId,
          relationshipToParent: "subagent",
          rootThreadId: rootEvent.threadId,
        },
        forkedFrom: {
          type: "node",
          nodeId: NodeId.make("node:parent-subagent"),
        },
      };
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: rootEvent.threadId,
      });

      const eventSink = yield* EventSink.EventSinkV2;
      yield* eventSink.write({
        events: [
          rootEvent,
          {
            ...rootEvent,
            id: yield* idAllocator.allocate.event({ threadId: childThreadId }),
            threadId: childThreadId,
            payload: childThread,
          },
        ],
      });
      const messageEvents = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: rootEvent.threadId,
        event: {
          type: "content.updated",
          phase: "completed",
          driver: ProviderDriverKind.make("pi"),
          threadId: childThreadId,
          runId: RunId.make("child-content-run"),
          rootNodeId: childRootNodeId,
          providerThreadId: ProviderThreadId.make("child-content-thread"),
          turnId: "child-content-turn",
          providerTurnId: ProviderTurnId.make("child-content-turn"),
          contentIndex: 0,
          ordinal: PositiveInt.make(1),
          kind: "text",
          publishedText: "Subagent result",
          startedAt: now,
          timestamp: now,
        },
      });

      assert.deepEqual(
        messageEvents.map(({ event }) => event.type),
        ["node.updated", "message.updated", "turn-item.updated"],
      );
      assert.isTrue(messageEvents.every(({ event }) => event.threadId === childThreadId));
    }),
  );
});

const ingestAdmittedProviderTurn = (
  guard: Pick<
    Parameters<ProviderEventIngestor.ProviderEventIngestorV2Shape["ingestNormalized"]>[0],
    "writeIfRunCurrent"
  >,
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const eventSink = yield* EventSink.EventSinkV2;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const threadEvent = yield* threadCreatedEvent(now);
    yield* eventSink.write({ events: [threadEvent] });
    const providerTurnId = ProviderTurnId.make("provider-turn:locked");
    const exit = yield* ingestor
      .ingestNormalized({
        providerSessionId: yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: threadEvent.threadId,
        }),
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
        event: {
          type: "turn.admitted",
          driver: CODEX_DRIVER,
          threadId: threadEvent.threadId,
          runId: RunId.make("run:locked-turn"),
          rootNodeId: NodeId.make("node:locked-turn"),
          attemptId: RunAttemptId.make("attempt:locked-turn"),
          providerThreadId: ProviderThreadId.make("provider-thread:locked"),
          providerTurnId,
          turnId: providerTurnId,
          providerTurnOrdinal: 1,
          startedAt: now,
          timestamp: now,
        },
        ...guard,
      })
      .pipe(Effect.exit);
    const projection = yield* projectionStore.getThreadProjection(threadEvent.threadId);
    return { exit, providerTurnId, persisted: projection.providerTurns.map((turn) => turn.id) };
  });

// The guard matches no stored run, so a guarded write correctly commits nothing.
const runId = RunId.make("run:locked");
const activeAttemptId = RunAttemptId.make("attempt:locked");
it.effect.each([
  { route: "write", guard: {} },
  {
    route: "writeIfRunCurrent",
    guard: { writeIfRunCurrent: { runId, activeAttemptId, expectedStatus: "running" } },
  },
] as const)("a provider event $route outlasts a brief database lock", ({ route, guard }) =>
  Effect.gen(function* () {
    const { exit, providerTurnId, persisted } = yield* ingestAdmittedProviderTurn(guard);
    assert.isTrue(Exit.isSuccess(exit));
    assert.deepEqual(persisted, route === "write" ? [providerTurnId] : []);
  }).pipe(Effect.provide(layerFailingWrites([lockTimeout, lockTimeout]))),
);

// The write after the queued errors would succeed, so failing proves the retries stopped.
it.effect.each([
  { failure: "stays locked", errors: [lockTimeout, lockTimeout, lockTimeout] },
  { failure: "fails for another reason", errors: [constraintFailure] },
])("fails a provider event write that $failure", ({ errors }) =>
  Effect.gen(function* () {
    const { exit, persisted } = yield* ingestAdmittedProviderTurn({});
    assert.instanceOf(
      Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined,
      ProviderEventIngestor.ProviderEventPublishError,
    );
    assert.isEmpty(persisted);
  }).pipe(Effect.provide(layerFailingWrites(errors))),
);

it.effect(
  "materializes native content together, preserves identities and exposes no rows after a failed write",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const thread = yield* threadCreatedEvent(now);
      yield* sink.write({ events: [thread] });
      const owner = {
        driver: ProviderDriverKind.make("pi"),
        threadId: thread.threadId,
        runId: RunId.make("native-content-run"),
        rootNodeId: NodeId.make("native-content-root"),
        providerThreadId: ProviderThreadId.make("native-content-thread"),
        turnId: "native-content-turn",
        providerTurnId: ProviderTurnId.make("native-content-turn"),
        contentIndex: 0,
        ordinal: PositiveInt.make(1),
        kind: "text" as const,
        timestamp: now,
        startedAt: now,
      };
      const input = {
        providerSessionId: ProviderSessionId.make("native-content-session"),
        providerInstanceId: modelSelection.instanceId,
        threadId: thread.threadId,
        event: {
          ...owner,
          type: "content.updated" as const,
          phase: "delta" as const,
          publishedText: "Partial",
        },
      };
      const failed = yield* Effect.exit(ingestor.ingestNormalized(input));
      assert.isTrue(Exit.isFailure(failed));
      const absent = yield* projections.getThreadProjection(thread.threadId);
      assert.isEmpty(absent.messages);
      assert.isEmpty(absent.turnItems);
      assert.isEmpty(absent.nodes);
      const written = yield* ingestor.ingestNormalized(input);
      assert.deepEqual(
        written.map((stored) => stored.event.type),
        ["node.updated", "message.updated", "turn-item.updated"],
      );
      const first = yield* projections.getThreadProjection(thread.threadId);
      yield* ingestor.ingestNormalized({
        ...input,
        event: {
          ...input.event,
          type: "content.updated",
          phase: "completed",
          publishedText: "Final",
        },
      });
      yield* ingestor.ingestNormalized({
        ...input,
        event: {
          ...input.event,
          kind: "reasoning",
          contentIndex: 1,
          ordinal: PositiveInt.make(2),
          type: "content.updated",
          phase: "completed",
          publishedText: "Thought",
        },
      });
      const restored = yield* projections.getThreadProjection(thread.threadId);
      assert.lengthOf(restored.messages, 1);
      assert.strictEqual(restored.messages[0]!.id, first.messages[0]!.id);
      assert.strictEqual(restored.messages[0]!.text, "Final");
      assert.isFalse(restored.messages[0]!.streaming);
      assert.deepEqual(
        restored.turnItems.map((item) => [item.type, item.status]),
        [
          ["assistant_message", "completed"],
          ["reasoning", "completed"],
        ],
      );
      assert.strictEqual(restored.turnItems[0]!.id, first.turnItems[0]!.id);
      assert.isTrue(restored.nodes.every((node) => node.status === "completed"));
    }).pipe(
      Effect.provide(
        layerFailingWrites([constraintFailure], (events) =>
          events.some((event) => event.type === "message.updated"),
        ),
      ),
    ),
);

it.effect(
  "commits native tools atomically and preserves input and lineage across takeover and denial",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const thread = yield* threadCreatedEvent(now);
      yield* sink.write({ events: [thread] });
      const driver = ProviderDriverKind.make("pi");
      const owner = {
        driver,
        threadId: thread.threadId,
        runId: RunId.make("native-tool-prior"),
        rootNodeId: NodeId.make("native-tool-root"),
        providerThreadId: ProviderThreadId.make("native-tool-thread"),
        providerTurnId: ProviderTurnId.make("native-tool-turn"),
        turnId: "native-tool-turn",
        parentToolCallId: "parent-tool",
        ordinal: PositiveInt.make(2),
        toolCallId: "native-command",
        toolName: "bash",
        args: { command: "echo hi" },
        timestamp: now,
        startedAt: now,
        interrupted: false,
      };
      const input = {
        providerSessionId: ProviderSessionId.make("native-tool-session"),
        providerInstanceId: modelSelection.instanceId,
        threadId: thread.threadId,
        event: { ...owner, type: "tool.started" as const },
      };
      assert.isTrue(Exit.isFailure(yield* Effect.exit(ingestor.ingestNormalized(input))));
      const absent = yield* projections.getThreadProjection(thread.threadId);
      assert.isEmpty(absent.nodes);
      assert.isEmpty(absent.turnItems);
      const stored = yield* ingestor.ingestNormalized(input);
      assert.deepEqual(
        stored.map(({ event }) => event.type),
        ["node.updated", "turn-item.updated"],
      );
      const identity = {
        rootNodeId: NodeId.make("native-tool-successor-root"),
        threadId: thread.threadId,
        runId: RunId.make("native-tool-successor"),
        attemptId: RunAttemptId.make("native-tool-successor-attempt"),
        providerThreadId: owner.providerThreadId,
      };
      const terminal = {
        ...owner,
        type: "tool.completed" as const,
        isError: true,
        outputText: "Denied",
      };
      const unrelated = makeProviderEventRoutingState({ identity, providerTurnId: null });
      assert.isFalse(routeProviderEvent(terminal, identity, unrelated)[0]);
      const inherited = makeProviderEventRoutingState({
        identity,
        providerTurnId: null,
        inheritedBackgroundTurnItems: [
          { id: runtimeToolIdentity(owner).itemId, runId: owner.runId },
        ],
      });
      const child = { ...terminal, threadId: ThreadId.make("native-tool-child") };
      assert.isFalse(routeProviderEvent(child, identity, inherited)[0]);
      assert.isFalse(routeProviderEvent(child, identity, unrelated)[0]);
      const [accepted, settled] = routeProviderEvent(terminal, identity, inherited);
      assert.isTrue(accepted);
      assert.isFalse(routeProviderEvent(terminal, identity, settled)[0]);
      yield* ingestor.ingestNormalized({ ...input, runId: identity.runId, event: terminal });
      const restored = yield* projections.getThreadProjection(thread.threadId);
      assert.lengthOf(restored.nodes, 1);
      assert.lengthOf(restored.turnItems, 1);
      assert.deepInclude(restored.turnItems[0], {
        id: runtimeToolIdentity(owner).itemId,
        runId: owner.runId,
        parentItemId: runtimeToolIdentity(owner).parentItemId,
        type: "command_execution",
        status: "failed",
        input: "echo hi",
        output: "Denied",
      });
      assert.deepInclude(restored.nodes[0], {
        parentNodeId: runtimeToolIdentity({ ...owner, toolCallId: "parent-tool" }).nodeId,
        status: "failed",
      });
      yield* ingestor.ingestNormalized({ ...input, event: { ...terminal, interrupted: true } });
      const interrupted = yield* projections.getThreadProjection(thread.threadId);
      assert.strictEqual(interrupted.turnItems[0]?.status, "interrupted");
      // A replacement Pi turn may reuse both the parent and child native call IDs.
      const successor = {
        ...terminal,
        ...identity,
        providerTurnId: ProviderTurnId.make("native-tool-successor-turn"),
        turnId: "native-tool-successor-turn",
        isError: false,
        outputText: "second",
      };
      yield* ingestor.ingestNormalized({ ...input, event: successor });
      const both = yield* projections.getThreadProjection(thread.threadId);
      assert.lengthOf(both.turnItems, 2);
      assert.lengthOf(both.nodes, 2);
      const original = both.turnItems.find((item) => item.runId === owner.runId);
      const next = both.turnItems.find((item) => item.runId === successor.runId);
      assert.deepInclude(original, { status: "interrupted", output: "Denied" });
      assert.deepInclude(next, { status: "completed", output: "second" });
      assert.notEqual(original?.parentItemId, next?.parentItemId);
      assert.notEqual(both.nodes[0]?.parentNodeId, both.nodes[1]?.parentNodeId);
      for (const fixture of [
        {
          toolName: "bash",
          args: { command: "echo hi" },
          expected: { type: "command_execution", input: "echo hi", output: "hi" },
        },
        {
          toolName: "write",
          args: { path: "result.ts" },
          expected: { type: "file_change", fileName: "result.ts" },
        },
        {
          toolName: "edit",
          args: { path: "result.ts" },
          expected: { type: "file_change", fileName: "result.ts" },
        },
        {
          toolName: "read",
          args: { path: "image.png" },
          expected: { type: "dynamic_tool", viewedImagePath: "image.png" },
        },
        {
          toolName: "custom_tool",
          args: { query: "hi" },
          expected: { type: "dynamic_tool", output: { value: "hi" } },
        },
      ] as const) {
        const nativeItemId = `success:${fixture.toolName}`;
        const event = {
          ...terminal,
          toolName: fixture.toolName,
          args: fixture.args,
          toolCallId: nativeItemId,
          ordinal: PositiveInt.make(3),
          isError: false,
          outputText: "hi",
          ...(fixture.toolName === "custom_tool" ? { structuredOutput: { value: "hi" } } : {}),
        };
        yield* ingestor.ingestNormalized({ ...input, event });
        const current = yield* projections.getThreadProjection(thread.threadId);
        assert.deepInclude(
          current.turnItems.find((item) => item.id === runtimeToolIdentity(event).itemId),
          {
            ...fixture.expected,
            status: "completed",
            runId: owner.runId,
          },
        );
      }
    }).pipe(
      Effect.provide(
        layerFailingWrites([constraintFailure], (events) =>
          events.some((event) => event.type === "turn-item.updated"),
        ),
      ),
    ),
);

it.effect.each(["accept", "decline"] as const)(
  "derives interaction identity at commit and preserves host %s against late resolution and expiry",
  (decision) =>
    Effect.gen(function* () {
      const timestamp = yield* DateTime.now;
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const thread = yield* threadCreatedEvent(timestamp);
      yield* sink.write({ events: [thread] });
      const runtimeRequestId = RuntimeRequestId.make("native-interaction");
      const requested = {
        type: "interaction.requested" as const,
        driver: ProviderDriverKind.make("pi"),
        threadId: thread.threadId,
        runId: RunId.make("native-interaction-run"),
        rootNodeId: NodeId.make("native-interaction-root"),
        providerThreadId: ProviderThreadId.make("native-interaction-thread"),
        providerTurnId: ProviderTurnId.make("native-interaction-turn"),
        providerSessionId: ProviderSessionId.make("native-interaction-session"),
        runtimeRequestId,
        ordinal: PositiveInt.make(2),
        timestamp,
        request: {
          type: "interaction.requested" as const,
          requestId: "native-confirm",
          kind: "confirm" as const,
          approvalKind: "file-change" as const,
          title: "Allow edit?",
          message: "Edit result.ts",
          timestamp,
          requiresResponse: true,
        },
      };
      const input = {
        providerSessionId: requested.providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: thread.threadId,
        event: requested,
      };
      assert.isTrue(Exit.isFailure(yield* Effect.exit(ingestor.ingestNormalized(input))));
      const absent = yield* projections.getThreadProjection(thread.threadId);
      assert.isEmpty(absent.runtimeRequests);
      assert.isEmpty(absent.nodes);
      assert.isEmpty(absent.turnItems);
      const stored = yield* ingestor.ingestNormalized(input);
      assert.deepEqual(
        stored.map(({ event }) => event.type),
        ["runtime-request.updated", "node.updated", "turn-item.updated"],
      );
      assert.deepInclude((yield* projections.getThreadProjection(thread.threadId)).turnItems[0], {
        type: "approval_request",
        requestKind: "file-change",
        prompt: "Edit result.ts",
        // The journal assigns the first durable position, independent of the adapter sequence.
        ordinal: 1,
      });
      const pending = yield* projections.getThreadProjection(thread.threadId);
      const request = pending.runtimeRequests[0]!;
      const node = pending.nodes[0]!;
      const item = pending.turnItems[0]!;
      assert.strictEqual(node.id, ids.derive.approvalNode({ requestId: runtimeRequestId }));
      assert.strictEqual(item.id, ids.derive.approvalTurnItem({ requestId: runtimeRequestId }));
      assert.strictEqual(request.nodeId, node.id);
      assert.strictEqual(item.nodeId, node.id);
      assert.strictEqual(node.parentNodeId, requested.rootNodeId);
      assert.strictEqual(node.rootNodeId, requested.rootNodeId);
      const responseStatus = decision === "decline" ? "cancelled" : "completed";
      const reply: ExecutionDomainEvent[] = [];
      for (const update of [
        {
          type: "runtime-request.updated" as const,
          payload: {
            ...request,
            status: "resolved" as const,
            decision,
            resolvedAt: timestamp,
          },
        },
        {
          type: "node.updated" as const,
          payload: { ...node, status: responseStatus, completedAt: timestamp },
        },
        {
          type: "turn-item.updated" as const,
          payload: { ...item, status: responseStatus, completedAt: timestamp },
        },
      ] as const)
        reply.push({
          id: yield* ids.allocate.event({ threadId: thread.threadId }),
          threadId: thread.threadId,
          occurredAt: timestamp,
          ...update,
        });
      yield* sink.write({ events: reply });
      assert.isEmpty(yield* ingestor.ingestNormalized(input));
      assert.isEmpty(
        yield* ingestor.ingestNormalized({
          ...input,
          event: {
            ...requested,
            type: "interaction.resolved",
            origin: "runtime",
            status: "responded",
          },
        }),
      );
      assert.isEmpty(
        yield* ingestor.ingestNormalized({
          ...input,
          event: {
            ...requested,
            type: "interaction.resolved",
            origin: "response",
            status: "responded",
          },
        }),
      );
      for (const status of ["cancelled", "expired"] as const) {
        assert.isEmpty(
          yield* ingestor.ingestNormalized({
            ...input,
            event: { ...requested, type: "interaction.resolved", origin: "runtime", status },
          }),
        );
        const id = RuntimeRequestId.make("pending-" + status);
        const liveNodeId = ids.derive.approvalNode({ requestId: id });
        const liveItemId = ids.derive.approvalTurnItem({ requestId: id });
        const live = {
          ...requested,
          runtimeRequestId: id,
          request: { ...requested.request, requestId: String(id) },
        };
        yield* ingestor.ingestNormalized({ ...input, event: live });
        yield* ingestor.ingestNormalized({
          ...input,
          event: { ...live, type: "interaction.resolved", origin: "runtime", status },
        });
        const restored = yield* projections.getThreadProjection(thread.threadId);
        assert.strictEqual(restored.runtimeRequests.find((row) => row.id === id)?.status, status);
        assert.strictEqual(
          restored.nodes.find((row) => row.id === liveNodeId)?.status,
          "cancelled",
        );
        assert.strictEqual(
          restored.turnItems.find((row) => row.id === liveItemId)?.status,
          "cancelled",
        );
        assert.strictEqual(
          restored.runtimeRequests.find((row) => row.id === runtimeRequestId)?.decision,
          decision,
        );
        assert.strictEqual(
          restored.nodes.find((row) => row.id === node.id)?.status,
          responseStatus,
        );
        assert.deepInclude(
          restored.turnItems.find((row) => row.id === item.id),
          { status: responseStatus, ordinal: 1 },
        );
      }
      const replayed = yield* eventStore
        .readAgentEvents({ threadId: thread.threadId })
        .pipe(Stream.runCollect);
      assert.deepEqual(
        replayed.flatMap(({ event }) =>
          event.type === "runtime-request.updated" ? [event.payload.status] : [],
        ),
        ["pending", "resolved", "pending", "cancelled", "pending", "expired"],
      );
      const identity = {
        rootNodeId: requested.rootNodeId,
        threadId: thread.threadId,
        runId: requested.runId,
        attemptId: RunAttemptId.make("native-interaction-attempt"),
        providerThreadId: requested.providerThreadId,
      };
      const state = makeProviderEventRoutingState({
        identity,
        providerTurnId: requested.providerTurnId,
      });
      assert.isTrue(routeProviderEvent(requested, identity, state)[0]);
      const previousTurn = { ...requested, providerTurnId: ProviderTurnId.make("old-turn") };
      assert.isFalse(routeProviderEvent(previousTurn, identity, state)[0]);
      assert.isFalse(
        routeProviderEvent(
          {
            ...previousTurn,
            type: "interaction.resolved",
            origin: "runtime",
            status: "expired",
          },
          identity,
          state,
        )[0],
      );
      assert.isFalse(
        routeProviderEvent({ ...requested, runId: RunId.make("stale-run") }, identity, state)[0],
      );
      const sessionRequest = {
        ...requested,
        runtimeRequestId: RuntimeRequestId.make("session-interaction"),
        rootNodeId: null,
        runId: null,
        providerTurnId: null,
        providerThreadId: null,
      };
      const sessionRecords = yield* ingestor.ingestNormalized({ ...input, event: sessionRequest });
      assert.deepEqual(
        sessionRecords.map(({ event }) => event.type),
        ["runtime-request.updated", "node.updated"],
      );
      const sessionNodeId = ids.derive.approvalNode({ requestId: sessionRequest.runtimeRequestId });
      const sessionNode = (yield* projections.getThreadProjection(thread.threadId)).nodes.find(
        (row) => row.id === sessionNodeId,
      );
      assert.deepInclude(sessionNode, {
        runId: null,
        parentNodeId: null,
        rootNodeId: sessionNodeId,
        providerThreadId: null,
        providerTurnId: null,
      });
      assert.isTrue(sessionRecords.every(({ event }) => event.nodeId === sessionNodeId));
      const sessionClosed = yield* ingestor.ingestNormalized({
        ...input,
        event: {
          ...sessionRequest,
          type: "interaction.resolved",
          origin: "runtime",
          status: "expired",
        },
      });
      assert.deepEqual(
        sessionClosed.map(({ event }) => event.type),
        ["runtime-request.updated", "node.updated"],
      );
      const closedProjection = yield* projections.getThreadProjection(thread.threadId);
      assert.deepInclude(
        closedProjection.nodes.find((row) => row.id === sessionNodeId),
        {
          status: "cancelled",
          rootNodeId: sessionNodeId,
        },
      );
      assert.isFalse(closedProjection.turnItems.some((row) => row.nodeId === sessionNodeId));
    }).pipe(
      Effect.provide(
        layerFailingWrites([constraintFailure], (events) =>
          events.some((event) => event.type === "runtime-request.updated"),
        ),
      ),
    ),
);

it.effect(
  "keeps native compaction identity, terminal time and context usage through storage replay",
  () =>
    Effect.gen(function* () {
      const timestamp = yield* DateTime.now;
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const eventStore = yield* EventStore.OrchestrationEventStore;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const thread = yield* threadCreatedEvent(timestamp);
      yield* sink.write({ events: [thread] });
      const driver = ProviderDriverKind.make("pi");
      const nativeId = "native-compaction-turn:compact:3";
      const started = {
        type: "compaction.updated" as const,
        phase: "started" as const,
        driver,
        threadId: thread.threadId,
        runId: RunId.make("native-compaction-run"),
        rootNodeId: NodeId.make("native-compaction-root"),
        providerThreadId: ProviderThreadId.make("native-compaction-thread"),
        providerTurnId: ProviderTurnId.make("native-compaction-turn"),
        ordinal: PositiveInt.make(3),
        startedAt: timestamp,
        timestamp,
        reason: "manual" as const,
      };
      const input = {
        providerSessionId: ProviderSessionId.make("native-compaction-session"),
        providerInstanceId: modelSelection.instanceId,
        threadId: thread.threadId,
        event: started,
      };
      assert.isTrue(Exit.isFailure(yield* Effect.exit(ingestor.ingestNormalized(input))));
      const absent = yield* projections.getThreadProjection(thread.threadId);
      assert.isEmpty(absent.nodes);
      assert.isEmpty(absent.turnItems);
      const compacting = yield* ingestor.ingestNormalized(input);
      assert.deepEqual(
        compacting.map(({ event }) => event.type),
        ["node.updated", "turn-item.updated"],
      );
      const completed = {
        ...started,
        type: "compaction.updated" as const,
        phase: "completed" as const,
        aborted: false,
        willRetry: false,
        summary: "Kept decisions",
        tokensBefore: 100,
      };
      yield* ingestor.ingestNormalized({ ...input, event: completed });
      const beforeUsage = yield* projections.getThreadProjection(thread.threadId);
      const beforeItem = beforeUsage.turnItems[0];
      assert.isTrue(beforeItem?.type === "compaction");
      if (beforeItem?.type === "compaction") assert.isUndefined(beforeItem.afterTokenCount);
      const usageAt = DateTime.add(timestamp, { seconds: 1 });
      const enriched = yield* ingestor.ingestNormalized({
        ...input,
        event: { ...completed, contextUsage: { usedTokens: 27, timestamp: usageAt } },
      });
      assert.deepEqual(
        enriched.map(({ event }) => event.type),
        ["turn-item.updated"],
      );
      const restored = yield* projections.getThreadProjection(thread.threadId);
      assert.lengthOf(restored.turnItems, 1);
      assert.deepInclude(restored.turnItems[0], {
        id: ids.derive.turnItemFromProviderItem({ driver, nativeItemId: nativeId }),
        ordinal: 1,
        status: "completed",
        beforeTokenCount: 100,
        afterTokenCount: 27,
      });
      assert.deepEqual(restored.turnItems[0]?.completedAt, timestamp);
      assert.deepEqual(restored.turnItems[0]?.updatedAt, usageAt);
      assert.deepEqual(restored.nodes[0]?.completedAt, timestamp);
      const replayed = yield* eventStore
        .readAgentEvents({ threadId: thread.threadId })
        .pipe(Stream.runCollect);
      assert.deepEqual(
        replayed.flatMap(({ event }) =>
          event.type === "turn-item.updated" ? [[event.payload.status, event.payload.ordinal]] : [],
        ),
        [
          ["running", 1],
          ["completed", 1],
          ["completed", 1],
        ],
      );
      for (const terminal of [
        { ...completed, aborted: true, expected: "cancelled" },
        { ...completed, errorMessage: "Compaction failed", expected: "failed" },
      ]) {
        yield* ingestor.ingestNormalized({ ...input, event: terminal });
        assert.strictEqual(
          (yield* projections.getThreadProjection(thread.threadId)).turnItems[0]?.status,
          terminal.expected,
        );
      }
    }).pipe(
      Effect.provide(
        layerFailingWrites([constraintFailure], (events) =>
          events.some((event) => event.type === "turn-item.updated"),
        ),
      ),
    ),
);
