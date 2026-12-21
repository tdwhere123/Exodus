import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ProjectId,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  ExecutionSnapshotId,
  type ExecutionAppThread,
  type ExecutionDomainEvent,
  type ExecutionRun,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as EventSink from "../../../src/execution/commit/EventSink.ts";
import { EventSinkTransactionParticipants } from "../../../src/execution/commit/EventSinkParticipants.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";

const decodeVetoNumber = Schema.decodeUnknownEffect(Schema.Number);

const layer = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provide(Sqlite.layerMemory),
);

function makeThread(sourceId: ThreadId, now: DateTime.Utc): ExecutionAppThread {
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

const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
};

function threadCreatedEvent(input: {
  readonly id: string;
  readonly thread: ExecutionAppThread;
  readonly now: DateTime.Utc;
}): ExecutionDomainEvent {
  return {
    id: EventId.make(input.id),
    type: "thread.created",
    threadId: input.thread.id,
    providerInstanceId,
    occurredAt: input.now,
    payload: input.thread,
  };
}

it.effect("takes a fresh live watermark for every domain subscription without a wire buffer", () =>
  Effect.gen(function* () {
    const now = DateTime.makeUnsafe("2026-10-19T12:00:00.000Z");
    const thread = makeThread(ThreadId.make("tail"), now);
    const event = threadCreatedEvent({ id: "fresh", thread, now });
    let watermark = 11;
    const subscriptions: Array<Parameters<EventSink.EventSinkV2Shape["stream"]>[0]> = [];
    const events = EventSink.liveDomainEvents({
      latestSequence: () => Effect.succeed(watermark),
      stream: (input) => {
        subscriptions.push(input);
        return Stream.make({ sequence: watermark + 1, commandId: null, event });
      },
    });
    watermark = 20;
    assert.deepEqual(yield* Stream.runCollect(events), [event]);
    watermark = 40;
    assert.deepEqual(yield* Stream.runCollect(events), [event]);
    assert.deepEqual(subscriptions, [{ afterSequence: 20 }, { afterSequence: 40 }]);
  }),
);

it.effect("rejects a planned answer and its delivery when native expiry wins the commit", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("approval-race");
    const requestId = RuntimeRequestId.make("approval");
    const commandId = CommandId.make("answer-expired");
    const providerSessionId = ProviderSessionId.make("session");
    const pending = {
      id: requestId,
      nodeId: NodeId.make("approval-node"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "command",
      status: "pending",
      responseCapability: { type: "live", providerSessionId },
      createdAt: now,
      resolvedAt: null,
    } as const;
    const event = {
      type: "runtime-request.updated",
      threadId,
      occurredAt: now,
      nodeId: pending.nodeId,
    } as const;
    yield* sink.write({
      events: [
        threadCreatedEvent({ id: threadId, thread: makeThread(threadId, now), now }),
        { ...event, id: EventId.make("pending"), payload: pending },
      ],
    });
    const answer = {
      commandId,
      threadId,
      commandType: "runtime-request.respond",
      acceptedAt: now,
      events: [
        {
          ...event,
          id: EventId.make("answer"),
          payload: { ...pending, status: "resolved", decision: "accept", resolvedAt: now },
        },
      ],
      effects: [
        {
          id: "deliver-answer",
          commandId,
          threadId,
          request: {
            type: "runtime-request.respond",
            requestId,
            providerSessionId,
            decision: "accept",
          },
        },
      ],
    } as const;
    yield* sink.write({
      runtimeActor: "provider",
      events: [
        {
          ...event,
          id: EventId.make("expired"),
          payload: { ...pending, status: "expired", resolvedAt: now },
        },
      ],
    });
    const last = yield* sink.latestSequence();
    const result = yield* sink.commitCommand(answer);
    assert.equal(result.receipt.status, "rejected");
    assert.isFalse(result.committed);
    assert.deepEqual((yield* sink.commitCommand(answer)).receipt, result.receipt);
    assert.equal(yield* sink.latestSequence(), last);
    assert.equal((yield* projections.getRuntimeRequest(threadId, requestId))?.status, "expired");
    assert.isEmpty(yield* sql`SELECT 1 FROM exodus_effect_outbox WHERE command_id = ${commandId}`);
  }).pipe(
    Effect.provide(
      EventSink.layer.pipe(
        Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);

it.effect("inserts only the final native receipt and keeps its first committed owner", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const commandId = CommandId.make("commit-once");
    const makeCommand = (threadId: ThreadId) => ({
      commandId,
      threadId,
      commandType: "thread.create",
      acceptedAt: now,
      events: [threadCreatedEvent({ id: threadId, thread: makeThread(threadId, now), now })],
      effects: [],
    });
    yield* sql`CREATE TEMP TABLE receipt_writes (operation TEXT, sequence INTEGER)`;
    yield* sql`
      CREATE TEMP TRIGGER receipt_insert AFTER INSERT ON exodus_command_receipts
      WHEN NEW.command_id IS NOT NULL
      BEGIN INSERT INTO receipt_writes VALUES ('insert', NEW.result_sequence); END
    `;
    yield* sql`
      CREATE TEMP TRIGGER receipt_update AFTER UPDATE ON exodus_command_receipts
      WHEN NEW.command_id IS NOT NULL
      BEGIN INSERT INTO receipt_writes VALUES ('update', NEW.result_sequence); END
    `;
    const first = makeCommand(ThreadId.make("first-owner"));
    const accepted = yield* sink.commitCommand(first);
    assert.isTrue(accepted.committed);
    const receiptSequence = accepted.storedEvents[0]!.sequence;
    assert.isAbove(receiptSequence, 0);
    assert.equal(accepted.receipt.resultSequence, receiptSequence);
    const duplicate = yield* sink.commitCommand(makeCommand(ThreadId.make("other-thread")));
    assert.isFalse(duplicate.committed);
    assert.deepEqual(duplicate.receipt, accepted.receipt);
    assert.deepEqual(duplicate.storedEvents, accepted.storedEvents);
    assert.deepEqual(yield* sql`SELECT operation, sequence FROM receipt_writes`, [
      { operation: "insert", sequence: receiptSequence },
    ]);

    const projectId = ProjectId.make("project-owner");
    const projectCommandId = CommandId.make("commit-project-once");
    const occurredAt = DateTime.formatIso(now);
    const createProject = {
      commandId: projectCommandId,
      projectId,
      commandType: "project.create",
      acceptedAt: now,
      event: {
        eventId: EventId.make("project-owner-created"),
        type: "project.created",
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt,
        commandId: projectCommandId,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Local Project",
          workspaceRoot: "/fixture-project",
          defaultModelSelection: null,
          scripts: [],
          createdAt: occurredAt,
          updatedAt: occurredAt,
        },
      },
    } as const;
    const project = yield* sink.commitProjectCommand(createProject);
    assert.isTrue(project.committed);
    assert.deepEqual(yield* sink.commitProjectCommand(createProject), {
      receipt: { ...project.receipt, resultProof: null },
      committed: false,
    });
    yield* Effect.flip(sink.commitProjectCommand({ ...createProject, commandId }));
    const wrongAggregate = yield* Effect.exit(
      sink.commitCommand({
        ...first,
        commandId: projectCommandId,
      }),
    );
    assert.isTrue(Exit.isFailure(wrongAggregate));

    // Simulate an unexpected same-transaction receipt between lookup and final
    // insert. Any staged event, projection, and competing receipt must roll back.
    const otherId = CommandId.make("conflict-before-final-receipt");
    yield* sql`
      CREATE TEMP TRIGGER inject_collision AFTER INSERT ON exodus_domain_events
      WHEN NEW.command_id = 'conflict-before-final-receipt'
      BEGIN
        INSERT INTO exodus_command_receipts
          (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type)
        VALUES (NEW.command_id, 'project', 'foreign', NEW.occurred_at, NEW.sequence, 'accepted', 'project.create');
      END
    `;
    const failed = yield* Effect.flip(
      sink.commitCommand({
        ...makeCommand(ThreadId.make("must-not-exist")),
        commandId: otherId,
      }),
    );
    assert.instanceOf(failed, EventSink.EventSinkWriteError);
    assert.equal(yield* sink.latestSequence(), receiptSequence);
    assert.deepEqual(yield* sql`SELECT 1 FROM exodus_threads WHERE thread_id='must-not-exist'`, []);
    assert.deepEqual(
      yield* sql`SELECT 1 FROM exodus_command_receipts WHERE command_id=${otherId}`,
      [],
    );
    assert.deepEqual(yield* sql`SELECT operation, sequence FROM receipt_writes ORDER BY rowid`, [
      { operation: "insert", sequence: receiptSequence },
      { operation: "insert", sequence: project.receipt.resultSequence },
    ]);
  }).pipe(
    Effect.provide(
      EventSink.layer.pipe(
        Layer.provide(Layer.merge(EventStore.layer, ProjectionStore.layer)),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);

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

it.effect(
  "rolls back participants, projections, and publication with their SQLite transaction",
  () => {
    const participants = Layer.succeed(EventSinkTransactionParticipants, {
      onEventApplied: (sql, event) =>
        sql`INSERT INTO participant_writes VALUES (${event.id})`.pipe(Effect.asVoid),
      onCommandExecutionAssociate: (sql, execution) =>
        sql`INSERT INTO participant_writes VALUES (${execution.snapshotId})`.pipe(Effect.as(true)),
      onProjectPromoted: (sql, _thread, commandId) =>
        sql`INSERT INTO participant_writes VALUES (${commandId})`.pipe(
          Effect.andThen(
            commandId === "reject-promotion"
              ? decodeVetoNumber("veto").pipe(Effect.as([]))
              : Effect.succeed([]),
          ),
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
        execution: {
          threadId,
          snapshotId: ExecutionSnapshotId.make("snapshot"),
          runId: RunId.make("run"),
        },
        events: [
          {
            id: EventId.make("apply-promotion"),
            threadId,
            type: "thread.created" as const,
            occurredAt: now,
            payload: makeThread(threadId, now),
          },
        ],
        effects: [],
      });
      yield* sink.commitCommand(command("reject-promotion")).pipe(Effect.flip);
      assert.deepEqual(yield* sql`SELECT id FROM participant_writes`, []);
      assert.equal(yield* sink.latestSequence(), 0);
      const result = yield* sink.commitCommand(command("accept-promotion"));
      assert.isTrue(result.committed);
      assert.deepEqual(yield* sql`SELECT id FROM participant_writes ORDER BY id`, [
        { id: "accept-promotion" },
        { id: "apply-promotion" },
        { id: "snapshot" },
      ]);
    }).pipe(
      Effect.provide(
        EventSink.layer.pipe(
          Layer.provide(participants),
          Layer.provide(Layer.merge(EventStore.layer, ProjectionStore.layer)),
          Layer.provideMerge(Sqlite.layerMemory),
        ),
      ),
    );
  },
);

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
    const stream = yield* sink
      .stream()
      .pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
    const staged = yield* Deferred.make<void>();
    const rollback = yield* sink
      .withProviderBatch(
        sink
          .write({ events: [event("rolled-back")] })
          .pipe(Effect.andThen(Deferred.succeed(staged, undefined)), Effect.andThen(Effect.never)),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(staged);
    const attempted = yield* Deferred.make<void>();
    const next = yield* Deferred.succeed(attempted, undefined).pipe(
      Effect.andThen(sink.write({ events: [event("first")] })),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Deferred.await(attempted);
    const later = yield* sink
      .write({ events: [event("second")] })
      .pipe(Effect.forkScoped({ startImmediately: true }));
    assert.isUndefined(next.pollUnsafe());
    assert.isUndefined(later.pollUnsafe());
    yield* Fiber.interrupt(rollback);
    const committed = [...(yield* Fiber.join(next)), ...(yield* Fiber.join(later))].sort(
      (left, right) => left.sequence - right.sequence,
    );
    const live = yield* Fiber.join(stream);
    assert.deepEqual(live, committed);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a run-current write once an unpaired interrupt request is stored", () =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:foundation-interrupt-guard");
    const runId = RunId.make("run:foundation-interrupt-guard");
    const attemptId = RunAttemptId.make("run-attempt:foundation-interrupt-guard");
    const requestId = TurnItemId.make("turn-item:foundation-interrupt-guard:request");
    const resultId = TurnItemId.make("turn-item:foundation-interrupt-guard:result");
    const run: ExecutionRun = {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("message:foundation-interrupt-guard"),
      rootNodeId: null,
      activeAttemptId: attemptId,
      status: "running",
      queuePosition: null,
      requestedAt: now,
      startedAt: now,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    yield* eventSink.write({
      events: [
        threadCreatedEvent({
          id: "event:foundation-interrupt-guard:thread",
          thread: makeThread(threadId, now),
          now,
        }),
        {
          id: EventId.make("event:foundation-interrupt-guard:run"),
          type: "run.created",
          threadId,
          runId,
          providerInstanceId,
          occurredAt: now,
          payload: run,
        },
      ],
    });
    const signalItem = (id: TurnItemId, type: "run_interrupt_request" | "run_interrupt_result") =>
      ({
        id: EventId.make(`event:${id}`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id,
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: "Interrupt",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type,
          message: "Stopped",
        },
      }) as ExecutionDomainEvent;
    const completeRun = (suffix: string) =>
      eventSink.writeIfRunCurrent({
        threadId,
        runId,
        activeAttemptId: attemptId,
        expectedStatus: "running",
        unlessInterruptRequested: { requestId, resultId },
        events: [
          {
            id: EventId.make(`event:foundation-interrupt-guard:waiting:${suffix}`),
            type: "run.updated",
            threadId,
            runId,
            providerInstanceId,
            occurredAt: now,
            payload: { ...run, status: "waiting" },
          },
        ],
      });

    yield* eventSink.write({ events: [signalItem(requestId, "run_interrupt_request")] });
    const refused = yield* completeRun("refused");
    assert.isFalse(refused.committed);
    assert.deepEqual(refused.storedEvents, []);

    yield* eventSink.write({ events: [signalItem(resultId, "run_interrupt_result")] });
    assert.isTrue((yield* completeRun("paired")).committed);
  }).pipe(Effect.provide(layer)),
);
