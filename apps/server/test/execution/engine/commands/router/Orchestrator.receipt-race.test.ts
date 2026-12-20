import {
  AccessRequestWrites,
  DelegatedTaskRequests,
  InternalCommandWrites,
  RemoteTaskWrites,
} from "../../../../../src/execution/kernel/writeAuthority.ts";
import { BindingExecution } from "../../../../../src/execution/kernel/BindingExecution.ts";
import { ThreadOrganizationWrites } from "../../../../../src/execution/engine/commands/thread/threadOrganization.ts";
import { vi } from "vite-plus/test";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  RunAttemptId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2HeldQueueDisposition,
} from "@exodus/contracts/execution";
import {
  CodexProviderCapabilitiesV2,
  PiProviderCapabilitiesV2,
} from "../../../../testkit/execution/testProviderCapabilities.ts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../../../../../src/platform/sqlite/Sqlite.ts";

import * as CommandErrors from "../../../../../src/execution/kernel/commandErrors.ts";
import * as EventSink from "../../../../../src/execution/engine/commit/EventSink.ts";
import * as CommandReceiptStore from "../../../../../src/execution/kernel/CommandReceiptStore.ts";
import * as ProjectionStore from "../../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as TestProviderAdapterRegistry from "../../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import * as ProviderReplayHarness from "../../../../testkit/provider/ProviderReplayHarness.ts";
import { traceSqlRouting } from "../../../../testkit/sqlite/SqliteRouting.ts";
import { BindingSend } from "../../../../../src/execution/engine/commands/dispatch/bindingSend.ts";
import * as ThreadCommandExecutor from "../../../../../src/execution/kernel/ThreadCommandExecutor.ts";
import { nativeDispatchCommandId } from "../../../../../src/protocol/command/DispatchEffect.ts";
import type { ProviderRuntimeEntry } from "../../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const secondaryInstanceId = ProviderInstanceId.make("codex-secondary");
const secondaryModelSelection = { instanceId: secondaryInstanceId, model: "gpt-5.1-codex" };
// Holds model-selection planning until both racing commands have read no receipt.
let capabilityGate: Effect.Effect<void> | undefined;
const piSelection = { instanceId: ProviderInstanceId.make("pi"), model: "fixture/pi" };
const makeAdapter = (id: ProviderInstanceId, driverName = "codex") =>
  ({
    instanceId: id,
    driver: ProviderDriverKind.make(driverName),
    continuationKey: `test:instance:${id}`,
    enabled: true,
    getCapabilities: () =>
      (capabilityGate ?? Effect.void).pipe(
        Effect.as(driverName === "pi" ? PiProviderCapabilitiesV2 : CodexProviderCapabilitiesV2),
      ),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("No provider process needed for metadata controls"),
  }) as ProviderRuntimeEntry;
const adapter = makeAdapter(instanceId);
const secondaryAdapter = makeAdapter(secondaryInstanceId);
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "receipt-race" },
    TestProviderAdapterRegistry.layerFromAdapters([
      adapter,
      secondaryAdapter,
      makeAdapter(piSelection.instanceId, "pi"),
    ]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const makeQueueThread = Effect.fn("ReceiptRaceTest.makeQueueThread")(function* (
  initialSelection = modelSelection,
) {
  const orchestrator = yield* InternalCommandWrites;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make("thread:receipt-queue");
  yield* orchestrator({
    type: "thread.create",
    commandId: CommandId.make("create:receipt-queue"),
    threadId,
    projectId: ProjectId.make("project:receipt-race"),
    title: "Queue receipt replay",
    modelSelection: initialSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const send = (
    text: string,
    dispatchMode: "start_immediately" | "queue_after_active",
    selection?: typeof modelSelection,
    heldQueueDisposition?: OrchestrationV2HeldQueueDisposition,
  ) =>
    orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${text}`),
      threadId,
      messageId: MessageId.make(`message:${text}`),
      text,
      attachments: [],
      ...(selection === undefined ? {} : { modelSelection: selection }),
      ...(heldQueueDisposition === undefined ? {} : { heldQueueDisposition }),
      dispatchMode: { type: dispatchMode },
      createdBy: "user",
      creationSource: "web",
    });
  const readRuns = projections
    .getThreadRecords(threadId, ["runs"])
    .pipe(Effect.map(({ runs }) => runs));
  const readRun = (text: string) =>
    readRuns.pipe(
      Effect.map((runs) => {
        const run = runs.find((entry) => entry.userMessageId === MessageId.make(`message:${text}`));
        assert.ok(run);
        return run;
      }),
    );
  // Model persisted terminal state before the run-end reaction can advance the queue.
  const completeRun = Effect.fn("ReceiptRaceTest.completeRun")(function* (run: OrchestrationV2Run) {
    const now = yield* DateTime.now;
    yield* projections.apply({
      id: EventId.make(`complete:${run.id}`),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "completed", completedAt: now },
    });
  });
  return { threadId, orchestrator, projections, send, readRuns, readRun, completeRun };
});

it.effect("direct and queued receipts replay the same ordered run, attempt, root and prompt", () =>
  Effect.gen(function* () {
    const { send, readRun, readRuns } = yield* makeQueueThread(piSelection);
    for (const [mode, ordinal] of [
      ["start_immediately", 1],
      ["queue_after_active", 2],
    ] as const) {
      const receipt = yield* send(mode, mode);
      const run = yield* readRun(mode);
      assert.equal(run.ordinal, ordinal);
      assert.equal(run.queuePosition, mode === "queue_after_active" ? ordinal : null);
      assert.equal(run.queueRevision, mode === "queue_after_active" ? 0 : undefined);
      const events = receipt.storedEvents
        .map(({ event }) => event)
        .filter(
          (event) =>
            event.type === "run.created" ||
            event.type === "run-attempt.created" ||
            event.type === "node.updated" ||
            event.type === "message.updated",
        );
      assert.deepEqual(
        events.map(({ type }) => type),
        ["run.created", "run-attempt.created", "node.updated", "message.updated"],
      );
      assert.deepEqual(
        events.map(({ payload }) => payload.id),
        [run.id, run.activeAttemptId, run.rootNodeId, run.userMessageId],
      );
      for (const event of events) {
        assert.equal(event.runId, run.id);
        assert.equal(event.nodeId, run.rootNodeId);
      }
      assert.deepEqual(yield* send(mode, mode), { ...receipt, replayed: true });
    }
    assert.lengthOf(yield* readRuns, 2);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("record writers reject thread mutations and replay the rejection under the same id", () =>
  Effect.gen(function* () {
    const { threadId, orchestrator, projections } = yield* makeQueueThread();
    const access = yield* AccessRequestWrites;
    const remote = yield* RemoteTaskWrites;
    const writers = [
      ["access", access],
      ["remote", remote],
    ] as const;
    for (const [owner, write] of writers) {
      const rename = {
        type: "thread.metadata.update",
        commandId: CommandId.make(`rename:${owner}`),
        threadId,
        title: "Unauthorized rename",
      } as const;
      // @ts-expect-error Exercise the runtime boundary with a command from another writer.
      const denied = yield* write(rename).pipe(Effect.flip);
      assert.equal(denied._tag, "OrchestratorDispatchError");
      const replay = yield* orchestrator(rename).pipe(Effect.flip);
      assert.equal(replay._tag, "OrchestratorCommandPreviouslyRejectedError");
    }
    assert.equal((yield* projections.getThread(threadId)).title, "Queue receipt replay");
    const authorized = {
      type: "thread.metadata.update",
      commandId: CommandId.make("rename:internal"),
      threadId,
      title: "Authorized rename",
    } as const;
    yield* orchestrator(authorized);
    for (const [, write] of writers) {
      // @ts-expect-error A previously accepted command still belongs to its original writer.
      const rejected = yield* write(authorized).pipe(Effect.flip);
      assert.equal(rejected._tag, "OrchestratorDispatchError");
    }
    assert.isTrue((yield* orchestrator(authorized)).replayed);
    assert.equal((yield* projections.getThread(threadId)).title, "Authorized rename");
  }).pipe(Effect.provide(layerTest)),
);

const makeHeldQueue = Effect.fn("ReceiptRaceTest.makeHeldQueue")(function* () {
  const fixture = yield* makeQueueThread();
  const { threadId, projections, send, readRuns } = fixture;
  for (const text of ["active", "sibling", "selected", "tail"]) {
    yield* send(text, text === "active" ? "start_immediately" : "queue_after_active");
  }
  const runs = yield* readRuns;
  const now = yield* DateTime.now;
  // Set the restart state before any run-end reaction advances the queue.
  for (const run of runs) {
    yield* projections.apply({
      id: EventId.make(`restart:${run.id}`),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload:
        run.userMessageId === MessageId.make("message:active")
          ? { ...run, status: "cancelled", completedAt: now }
          : { ...run, queueHeld: run.userMessageId !== MessageId.make("message:tail") },
    });
  }
  const sibling = runs.find((run) => run.userMessageId === MessageId.make("message:sibling"));
  const selected = runs.find((run) => run.userMessageId === MessageId.make("message:selected"));
  assert.ok(sibling);
  assert.ok(selected);
  return { ...fixture, sibling, selected };
});

const queueStaleQuestionWake = Effect.fn("ReceiptRaceTest.queueStaleQuestionWake")(function* (
  { threadId, projections, send, readRun }: Effect.Success<ReturnType<typeof makeQueueThread>>,
  parent: OrchestrationV2Run,
) {
  assert.ok(parent.rootNodeId);
  yield* (yield* DelegatedTaskRequests)({
    type: "delegated_task.request",
    commandId: CommandId.make("delegate:receipt-queue"),
    parentThreadId: threadId,
    parentRunId: parent.id,
    parentNodeId: parent.rootNodeId,
    task: "Check the queue",
    completionWake: "settled_only",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "agent",
    creationSource: "mcp",
  });
  yield* send("later wake", "queue_after_active");
  const laterWake = yield* readRun("later wake");
  const { messages, subagents } = yield* projections.getThreadRecords(threadId, [
    "messages",
    "subagents",
  ]);
  const message = messages.find((entry) => entry.id === laterWake.userMessageId);
  const task = subagents[0];
  assert.ok(message);
  assert.ok(task?.childThreadId);
  const now = yield* DateTime.now;
  // Restore a buffered question whose task already settled before the reactor saw it.
  yield* projections.apply({
    id: EventId.make("buffered-question"),
    type: "message.updated",
    threadId,
    runId: laterWake.id,
    occurredAt: now,
    payload: {
      ...message,
      notification: {
        source: { kind: "delegated_task", taskIds: [task.id], childThreadId: task.childThreadId },
        outcome: "updated",
        summary: "Delegated task has a question",
      },
    },
  });
  yield* projections.apply({
    id: EventId.make("question-task-completed"),
    type: "subagent.updated",
    threadId,
    occurredAt: now,
    payload: { ...task, status: "completed", completedAt: now },
  });
});

const recordUsageLimit = Effect.fn("ReceiptRaceTest.recordUsageLimit")(function* (
  run: OrchestrationV2Run,
  projectWithoutRunEndReaction = false,
) {
  const now = yield* DateTime.now;
  const events = [
    {
      id: EventId.make("limited-run"),
      type: "run.updated",
      threadId: run.threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "failed", completedAt: now },
    },
    {
      id: EventId.make("limited-run-error"),
      type: "turn-item.updated",
      threadId: run.threadId,
      runId: run.id,
      occurredAt: now,
      payload: {
        id: TurnItemId.make("item:limited-run-error"),
        type: "error",
        threadId: run.threadId,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: run.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: run.ordinal * 100 + 2,
        status: "failed",
        title: "Usage limit reached",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        failure: {
          class: "usage_limit",
          code: "rate_limit",
          message: "Usage limit reached",
          retryable: true,
          resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 15 })),
        },
      },
    },
  ] satisfies ReadonlyArray<OrchestrationV2DomainEvent>;
  if (projectWithoutRunEndReaction) {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* Effect.forEach(events, projections.apply, { discard: true });
  } else {
    const eventSink = yield* EventSink.EventSinkV2;
    yield* eventSink.write({ events });
  }
});

it.effect("a command id reused concurrently for two threads succeeds for only one", () =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadIds = [ThreadId.make("thread:race-a"), ThreadId.make("thread:race-b")];
    for (const threadId of threadIds) {
      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make(`create:${threadId}`),
        threadId,
        projectId: ProjectId.make("project:receipt-race"),
        title: threadId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    }

    const arrived = yield* Ref.make(0);
    const bothArrived = yield* Deferred.make<void>();
    capabilityGate = Effect.gen(function* () {
      if ((yield* Ref.updateAndGet(arrived, (count) => count + 1)) === 2) {
        yield* Deferred.succeed(bothArrived, undefined);
      }
      yield* Deferred.await(bothArrived);
    });
    const setModel = (threadId: ThreadId) =>
      orchestrator({
        type: "thread.model-selection.set",
        commandId: CommandId.make("command:shared"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-6" },
      });
    const exits = yield* Effect.forEach(threadIds, (threadId) => Effect.exit(setModel(threadId)), {
      concurrency: "unbounded",
    }).pipe(Effect.ensuring(Effect.sync(() => (capabilityGate = undefined))));

    const winner = exits.findIndex(Exit.isSuccess);
    const loser = exits.findIndex(Exit.isFailure);
    assert.isAtLeast(winner, 0);
    assert.isAtLeast(loser, 0);
    const winnerExit = exits[winner]!;
    const loserExit = exits[loser]!;
    assert.isTrue(Exit.isSuccess(winnerExit) && Exit.isFailure(loserExit));
    if (Exit.isFailure(loserExit)) {
      const error = Cause.findErrorOption(loserExit.cause);
      assert.isTrue(error._tag === "Some");
      if (error._tag === "Some") {
        assert.equal(error.value._tag, "OrchestratorCommandIdConflictError");
        if (error.value._tag === "OrchestratorCommandIdConflictError") {
          assert.equal(error.value.receiptThreadId, threadIds[winner]);
          assert.equal(error.value.commandThreadId, threadIds[loser]);
        }
      }
    }

    const models = yield* Effect.forEach(threadIds, (threadId) =>
      projections.getThreadShell(threadId).pipe(Effect.map((shell) => shell?.modelSelection.model)),
    );
    assert.equal(models[winner], "gpt-6");
    assert.equal(models[loser], "gpt-5.1-codex");

    const noOpArrived = yield* Ref.make(0);
    const bothNoOpsArrived = yield* Deferred.make<void>();
    const getThreadRecords = projections.getThreadRecords;
    using _records = vi.spyOn(projections, "getThreadRecords").mockImplementation((...args) =>
      Effect.gen(function* () {
        if ((yield* Ref.updateAndGet(noOpArrived, (count) => count + 1)) === 2) {
          yield* Deferred.succeed(bothNoOpsArrived, undefined);
        }
        yield* Deferred.await(bothNoOpsArrived);
        return yield* getThreadRecords(...args);
      }),
    );
    const stopIdle = (threadId: ThreadId) =>
      orchestrator({
        type: "thread.stop",
        commandId: CommandId.make("command:shared-noop"),
        threadId,
      });
    const noOpExits = yield* Effect.forEach(
      threadIds,
      (threadId) => Effect.exit(stopIdle(threadId)),
      {
        concurrency: "unbounded",
      },
    );
    const noOpWinner = noOpExits.findIndex(Exit.isSuccess);
    const noOpLoser = noOpExits.findIndex(Exit.isFailure);
    assert.isAtLeast(noOpWinner, 0);
    assert.isAtLeast(noOpLoser, 0);
    const noOpFailure = noOpExits[noOpLoser]!;
    if (Exit.isFailure(noOpFailure)) {
      const error = Cause.findErrorOption(noOpFailure.cause);
      assert.isTrue(error._tag === "Some");
      if (error._tag === "Some") {
        assert.equal(error.value._tag, "OrchestratorCommandIdConflictError");
      }
    }
    const noOpReplay = yield* stopIdle(threadIds[noOpWinner]!);
    const noOpSuccess = noOpExits[noOpWinner]!;
    if (Exit.isSuccess(noOpSuccess)) {
      assert.equal(noOpReplay.sequence, noOpSuccess.value.sequence);
      assert.deepEqual(noOpReplay.storedEvents, []);
    }

    // The winner's own thread still replays its receipt.
    const replay = yield* setModel(threadIds[winner]!);
    if (Exit.isSuccess(winnerExit)) {
      assert.equal(replay.sequence, winnerExit.value.sequence);
      assert.isAbove(replay.storedEvents.length, 0);
      assert.deepEqual(
        replay.storedEvents.map((stored) => stored.sequence),
        winnerExit.value.storedEvents.map((stored) => stored.sequence),
      );
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["queued-run.start", "queue.resume"] as const)(
  "rejects a same-thread pin receipt submitted as %s without starting a queued run",
  (type) =>
    Effect.gen(function* () {
      const { threadId, orchestrator, projections, readRuns, selected } = yield* makeHeldQueue();
      const commandId = CommandId.make("pin:receipt-queue");
      yield* (yield* ThreadOrganizationWrites)({ type: "thread.pin", commandId, threadId });
      const before = yield* readRuns;
      assert.equal(before.find((run) => run.id === selected.id)?.queueHeld, true);
      assert.isTrue(yield* projections.canStartQueuedRun(threadId));

      const error = yield* orchestrator(
        type === "queued-run.start"
          ? { type, commandId, threadId, runId: selected.id }
          : { type, commandId, threadId },
      ).pipe(Effect.flip);

      assert.instanceOf(error, CommandErrors.OrchestratorDispatchError);
      assert.deepEqual(yield* readRuns, before);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a selected-run receipt only replays for the run selected at acceptance", () =>
  Effect.gen(function* () {
    const {
      threadId,
      orchestrator,
      projections,
      readRuns,
      sibling: selected,
      selected: sibling,
    } = yield* makeHeldQueue();
    const command = {
      type: "queued-run.start",
      commandId: CommandId.make("start:receipt-queue"),
      threadId,
      runId: selected.id,
    } as const;
    const accepted = yield* orchestrator(command);
    const afterStart = yield* readRuns;
    const started = afterStart.find((run) => run.id === selected.id);
    const waiting = afterStart.find((run) => run.id === sibling.id);
    assert.ok(started);
    assert.ok(waiting);
    assert.equal(started.status, "starting");
    assert.equal(waiting.status, "queued");
    assert.equal(waiting.queueHeld, true);
    assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });

    // Model a later stop and hold without a run-end reaction advancing the queue.
    const now = yield* DateTime.now;
    for (const run of [
      { ...started, status: "cancelled" as const, completedAt: now },
      { ...waiting, queueHeld: true },
    ]) {
      yield* projections.apply({
        id: EventId.make(`stop:${run.id}`),
        type: "run.updated",
        threadId,
        runId: run.id,
        occurredAt: now,
        payload: run,
      });
    }
    const beforeReplay = yield* readRuns;
    assert.isTrue(yield* projections.canStartQueuedRun(threadId));
    const error = yield* orchestrator({ ...command, runId: sibling.id }).pipe(Effect.flip);
    assert.instanceOf(error, CommandErrors.OrchestratorDispatchError);
    assert.deepEqual(yield* readRuns, beforeReplay);
    assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });
    assert.deepEqual(yield* readRuns, beforeReplay);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["queued-run.start", "queue.resume"] as const)(
  "replays proofless $commandType history without scheduling from its events",
  (commandType) =>
    Effect.gen(function* () {
      const { threadId, orchestrator, projections, send, readRun, completeRun } =
        yield* makeQueueThread();
      const eventSink = yield* EventSink.EventSinkV2;
      yield* send("before old receipt", "start_immediately");
      yield* send("old receipt target", "queue_after_active");
      yield* completeRun(yield* readRun("before old receipt"));
      const queued = yield* readRun("old receipt target");
      const commandId = CommandId.make("command:proofless-queue-receipt");
      const acceptedAt = yield* DateTime.now;
      // Commit the old receipt envelope atomically, including the former selected-run marker.
      const historical = yield* eventSink.commitCommand({
        commandId,
        commandType,
        threadId,
        acceptedAt,
        events: [
          {
            id: EventId.make("event:proofless-queue-receipt"),
            type: "run.updated",
            threadId,
            runId: queued.id,
            occurredAt: acceptedAt,
            ...(commandType === "queued-run.start" ? { queuedRunStartTarget: true as const } : {}),
            payload: { ...queued, queueHeld: false },
          },
        ],
        effects: [],
      });
      assert.isTrue(historical.committed);
      assert.isTrue(yield* projections.canStartQueuedRun(threadId));
      const sequence = yield* eventSink.latestSequence({ threadId });
      const response = yield* orchestrator(
        commandType === "queued-run.start"
          ? { type: commandType, commandId, threadId, runId: queued.id }
          : { type: commandType, commandId, threadId },
      );
      assert.deepEqual(response, {
        sequence: historical.receipt.resultSequence,
        storedEvents: historical.storedEvents,
        replayed: true,
      });
      assert.equal((yield* readRun("old receipt target")).status, "queued");
      assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("ignores a recovery terminal and advances a later committed terminal only once", () =>
  Effect.gen(function* () {
    const { threadId, send, readRun } = yield* makeQueueThread();
    const eventSink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    yield* send("running before terminal", "start_immediately");
    yield* send("next after terminal", "queue_after_active");
    yield* send("later remains queued", "queue_after_active");
    const run = yield* readRun("running before terminal");
    const next = yield* readRun("next after terminal");
    const now = yield* DateTime.now;
    const terminal = {
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "completed", completedAt: now },
    } as const;
    yield* eventSink.write({
      commandId: CommandId.make("command:runtime-reconcile:fixture"),
      events: [{ ...terminal, id: EventId.make("event:terminal-recovery") }],
    });
    yield* TestClock.adjust("0 seconds");
    assert.equal((yield* readRun("next after terminal")).status, "queued");

    const afterSequence = yield* eventSink.latestSequence();
    yield* eventSink.write({
      events: [
        { ...terminal, id: EventId.make("event:terminal-committed") },
        { ...terminal, id: EventId.make("event:terminal-duplicate") },
      ],
    });
    const started = yield* eventSink
      .stream({ threadId, afterSequence, eventType: "run.updated" })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.updated" &&
            event.payload.id === next.id &&
            event.payload.status === "starting",
        ),
        Stream.runHead,
      );
    assert.isTrue(Option.isSome(started));
    yield* TestClock.adjust("0 seconds");
    const rows = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM exodus_effect_outbox
      WHERE thread_id = ${threadId} AND effect_type = 'provider-turn.start'
        AND json_extract(payload_json, '$.runId') = ${next.id}
    `;
    assert.equal(rows[0]?.count, 1);
    assert.equal((yield* readRun("later remains queued")).status, "queued");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("replaying a completed selected run leaves a later stale question wake queued", () =>
  Effect.gen(function* () {
    const fixture = yield* makeQueueThread();
    const { threadId, orchestrator, projections, send, readRun, completeRun } = fixture;
    const eventSink = yield* EventSink.EventSinkV2;
    yield* send("blocker", "start_immediately");
    yield* send("selected", "queue_after_active");
    yield* completeRun(yield* readRun("blocker"));
    const command = {
      type: "queued-run.start",
      commandId: CommandId.make("start:completed-target"),
      threadId,
      runId: (yield* readRun("selected")).id,
    } as const;
    const accepted = yield* orchestrator(command);
    const selected = yield* readRun("selected");
    assert.equal(selected.status, "starting");
    yield* queueStaleQuestionWake(fixture, selected);
    yield* completeRun(selected);
    assert.isTrue(yield* projections.canStartQueuedRun(threadId));
    const sequence = yield* eventSink.latestSequence({ threadId });

    assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });
    assert.equal((yield* readRun("later wake")).status, "queued");
    assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { type: "queue.resume", limited: true },
  { type: "queued-run.start", limited: true },
  { type: "queue.resume", limited: false },
  { type: "queued-run.start", limited: false },
] as const)(
  "replaying $type leaves a later stale question wake alone (usage limited: $limited)",
  ({ type, limited }) =>
    Effect.gen(function* () {
      const fixture = yield* makeQueueThread();
      const { threadId, orchestrator, projections, send, readRun, readRuns, completeRun } = fixture;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* send("blocker", "start_immediately");
      yield* send("selected", "queue_after_active");
      const blocker = yield* readRun("blocker");
      const target = yield* readRun("selected");
      yield* completeRun(blocker);
      const commandId = CommandId.make("start:restored-target");
      const command =
        type === "queue.resume"
          ? { type, commandId, threadId }
          : { type, commandId, threadId, runId: target.id };
      const accepted = yield* orchestrator(command);
      const started = yield* readRun("selected");
      assert.equal(started.status, "starting");
      yield* queueStaleQuestionWake(fixture, started);

      // Restore the accepted target after a starting run was returned to the queue.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("restore-receipt-target"),
            type: "run.updated",
            threadId,
            runId: target.id,
            occurredAt: yield* DateTime.now,
            payload: { ...target, queueHeld: false },
          },
        ],
      });
      if (limited) yield* recordUsageLimit(blocker);
      assert.isTrue(yield* projections.canStartQueuedRun(threadId));
      const before = yield* readRuns;
      const sequence = yield* eventSink.latestSequence();
      if (limited) {
        const error = yield* orchestrator({
          ...command,
          commandId: CommandId.make("start:limited-target"),
        }).pipe(Effect.flip);
        assert.instanceOf(error, CommandErrors.OrchestratorDispatchError);
        assert.match(String(error.cause), /Continue the limited thread/);
      }

      assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });
      assert.equal((yield* readRun("selected")).status, limited ? "queued" : "starting");
      assert.equal((yield* readRun("later wake")).status, "queued");
      if (limited) {
        assert.deepEqual(yield* readRuns, before);
        assert.equal(yield* eventSink.latestSequence(), sequence);
        yield* TestClock.adjust("0 seconds");
        assert.deepEqual(yield* readRuns, before);
        assert.equal(yield* eventSink.latestSequence(), sequence);
      } else {
        const selected = yield* readRun("selected");
        const staleWake = yield* readRun("later wake");
        const afterSequence = yield* eventSink.latestSequence();
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:completed-selected-receipt-target"),
              type: "run.updated",
              threadId,
              runId: selected.id,
              occurredAt: now,
              payload: { ...selected, status: "completed", completedAt: now },
            },
          ],
        });
        const cancelled = yield* eventSink
          .stream({ threadId, afterSequence, eventType: "run.updated" })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.id === staleWake.id &&
                event.payload.status === "cancelled",
            ),
            Stream.runHead,
          );
        assert.isTrue(Option.isSome(cancelled));
        assert.equal((yield* readRun("later wake")).status, "cancelled");
      }
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([false, true])(
  "an empty resume receipt leaves subsequently queued runs alone (lost commit race: %s)",
  (lostCommitRace) =>
    Effect.gen(function* () {
      const { threadId, orchestrator, projections, send, readRun, completeRun } =
        yield* makeQueueThread();
      const eventSink = yield* EventSink.EventSinkV2;
      const receipts = yield* CommandReceiptStore.CommandReceipts;
      const command = {
        type: "queue.resume",
        commandId: CommandId.make("resume:empty"),
        threadId,
      } as const;
      const accepted = yield* orchestrator(command);
      assert.deepEqual(
        accepted.storedEvents.map(({ event }) => event.type),
        ["thread.metadata-updated"],
      );
      yield* send("blocker", "start_immediately");
      yield* send("later", "queue_after_active");
      yield* completeRun(yield* readRun("blocker"));
      assert.isTrue(yield* projections.canStartQueuedRun(threadId));
      const sequence = yield* eventSink.latestSequence({ threadId });

      if (lostCommitRace) {
        // Simulate the loser's pre-commit read. The reservation and receipt lookup
        // inside commitCommand still use the real SQLite store.
        using _receiptLookup = vi
          .spyOn(receipts, "getByCommandId")
          .mockReturnValueOnce(Effect.succeedNone);
        const commitCommand = eventSink.commitCommand;
        using commit = vi
          .spyOn(eventSink, "commitCommand")
          .mockImplementation((input) =>
            commitCommand(input).pipe(
              Effect.tap((result) => Effect.sync(() => assert.isFalse(result.committed))),
            ),
          );
        assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });
        assert.lengthOf(commit.mock.calls, 1);
      } else {
        assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });
      }
      assert.equal((yield* readRun("later")).status, "queued");
      assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("replaying a resume after its released run completed leaves a new run queued", () =>
  Effect.gen(function* () {
    const { threadId, orchestrator, projections, send, readRun, completeRun } =
      yield* makeQueueThread();
    const eventSink = yield* EventSink.EventSinkV2;
    yield* send("blocker", "start_immediately");
    yield* send("released", "queue_after_active");
    yield* completeRun(yield* readRun("blocker"));
    const command = {
      type: "queue.resume",
      commandId: CommandId.make("resume:released"),
      threadId,
    } as const;
    const accepted = yield* orchestrator(command);
    const released = yield* readRun("released");
    assert.equal(released.status, "starting");
    yield* completeRun(released);
    yield* send("later blocker", "start_immediately");
    yield* send("later", "queue_after_active");
    yield* completeRun(yield* readRun("later blocker"));
    assert.isTrue(yield* projections.canStartQueuedRun(threadId));
    const sequence = yield* eventSink.latestSequence({ threadId });

    assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });
    assert.equal((yield* readRun("later")).status, "queued");
    assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "replaying queue.resume stops when the first accepted stale wake is on a usage-limited provider",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeQueueThread();
      const { threadId, orchestrator, projections, send, readRun, readRuns, completeRun } = fixture;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* send("blocker", "start_immediately");
      yield* send("first wake", "queue_after_active", modelSelection);
      yield* send("next provider", "queue_after_active", secondaryModelSelection);
      const blocker = yield* readRun("blocker");
      const firstWake = yield* readRun("first wake");
      const nextProvider = yield* readRun("next provider");
      assert.equal(nextProvider.providerInstanceId, secondaryInstanceId);
      yield* completeRun(blocker);

      const command = {
        type: "queue.resume",
        commandId: CommandId.make("resume:two-provider-stale-first"),
        threadId,
      } as const;
      const accepted = yield* orchestrator(command);
      const startedFirst = yield* readRun("first wake");
      assert.equal(startedFirst.status, "starting");

      // Queue an unrelated later wake and also mark the first accepted target as a stale question wake.
      yield* queueStaleQuestionWake(fixture, startedFirst);
      const { messages, subagents } = yield* projections.getThreadRecords(threadId, [
        "messages",
        "subagents",
      ]);
      const firstMessage = messages.find((entry) => entry.id === firstWake.userMessageId);
      const task = subagents[0];
      assert.ok(firstMessage);
      assert.ok(task?.childThreadId);
      const now = yield* DateTime.now;
      // Model a persisted limit; a real run-end reaction can independently start the other provider
      // after the first wake is returned to the queue, defeating this receipt-only assertion.
      yield* recordUsageLimit(blocker, true);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("first-wake-notification"),
            type: "message.updated",
            threadId,
            runId: firstWake.id,
            occurredAt: now,
            payload: {
              ...firstMessage,
              notification: {
                source: {
                  kind: "delegated_task",
                  taskIds: [task.id],
                  childThreadId: task.childThreadId,
                },
                outcome: "updated",
                summary: "Delegated task has a question",
              },
            },
          },
          {
            id: EventId.make("restore-first-wake"),
            type: "run.updated",
            threadId,
            runId: firstWake.id,
            occurredAt: now,
            payload: { ...firstWake, queueHeld: false },
          },
        ],
      });
      assert.isTrue(yield* projections.canStartQueuedRun(threadId));
      const before = yield* readRuns;
      assert.equal(before.filter((r) => r.status === "queued").length, 3);
      const sequence = yield* eventSink.latestSequence();

      const freshError = yield* orchestrator({
        ...command,
        commandId: CommandId.make("resume:two-provider-fresh"),
      }).pipe(Effect.flip);
      assert.instanceOf(freshError, CommandErrors.OrchestratorDispatchError);
      assert.match(String(freshError.cause), /Continue the limited thread/);

      assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });
      assert.equal((yield* readRun("first wake")).status, "queued");
      assert.equal((yield* readRun("next provider")).status, "queued");
      assert.equal((yield* readRun("later wake")).status, "queued");
      assert.deepEqual(yield* readRuns, before);
      assert.equal(yield* eventSink.latestSequence(), sequence);
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([0, 2] as const)(
  "persists a user stop with %s retained items across receipt replay",
  (count) =>
    Effect.gen(function* () {
      const { threadId, orchestrator, projections, send, readRun, readRuns } =
        yield* makeQueueThread();
      yield* send("target", "start_immediately");
      for (let index = 0; index < count; index++) {
        yield* send(`retained ${index}`, "queue_after_active");
      }
      const run = yield* readRun("target");
      assert.isNotNull(run.activeAttemptId);
      const stop = {
        type: "run.interrupt" as const,
        commandId: CommandId.make("stop:queue"),
        threadId,
        runId: run.id,
        expectedVersion: run.activeAttemptId,
      };
      const stale = yield* orchestrator({
        ...stop,
        commandId: CommandId.make("stop:stale"),
        expectedVersion: RunAttemptId.make("attempt:stale"),
      }).pipe(Effect.flip);
      assert.match(String(stale.cause), /version conflict/);
      assert.isUndefined((yield* projections.getThread(threadId)).queuePause);
      const accepted = yield* orchestrator(stop);
      const shell = yield* projections.getThreadShell(threadId);
      assert.equal(shell?.pausedQueuedCount, count);
      assert.equal(shell?.queuePause?.hold?.interruptCommandId, stop.commandId);
      const queuedBefore = yield* readRuns;
      yield* send("missing disposition", "start_immediately").pipe(Effect.flip);
      assert.deepEqual(yield* readRuns, queuedBefore);
      assert.deepEqual(yield* orchestrator(stop), { ...accepted, replayed: true });
      assert.deepEqual(yield* projections.getThreadShell(threadId), shell);
      const choice = {
        action: count === 0 ? "clear_and_send" : "resume_then_send",
        expectedPauseVersion: 1,
      } as const;
      const resumed = yield* send("new", "start_immediately", undefined, choice);
      assert.equal((yield* projections.getThread(threadId)).queuePause?.hold, null);
      assert.deepEqual(yield* send("new", "start_immediately", undefined, choice), {
        ...resumed,
        replayed: true,
      });
      assert.equal((yield* readRun("new")).status, count === 0 ? "starting" : "queued");
      if (count > 0) {
        assert.equal((yield* readRun("retained 0")).status, "starting");
        assert.equal((yield* readRun("retained 1")).status, "queued");
      }
    }).pipe(Effect.provide(layerTest)),
);

it.effect("clear and send cancels retained runs in the send receipt", () =>
  Effect.gen(function* () {
    const { threadId, orchestrator, send, readRun } = yield* makeQueueThread();
    yield* send("target", "start_immediately");
    yield* send("retained", "queue_after_active");
    yield* orchestrator({
      type: "run.interrupt",
      threadId,
      commandId: CommandId.make("stop:clear"),
      runId: (yield* readRun("target")).id,
    });
    const receipt = yield* send("replacement", "start_immediately", undefined, {
      action: "clear_and_send",
      expectedPauseVersion: 1,
    });
    assert.equal((yield* readRun("retained")).status, "cancelled");
    assert.equal((yield* readRun("replacement")).status, "starting");
    assert.isTrue(
      receipt.storedEvents.some(({ event }) => event.type === "thread.queue-pause-updated"),
    );
    assert.isTrue(
      receipt.storedEvents.some(
        ({ event }) => event.type === "run.updated" && event.payload.status === "cancelled",
      ),
    );
    assert.isTrue(receipt.storedEvents.some(({ event }) => event.type === "run.created"));
  }).pipe(Effect.provide(layerTest)),
);

const heldBindingSendFixture = Effect.fn("ReceiptRaceTest.heldBindingSendFixture")(function* (
  action: OrchestrationV2HeldQueueDisposition["action"],
) {
  const fixture = yield* makeQueueThread(piSelection);
  const { projections, threadId, send, readRun } = fixture;
  const submit = yield* BindingSend;
  yield* send("active", "start_immediately");
  yield* send("retained", "queue_after_active");
  const active = yield* readRun("active");
  const now = yield* DateTime.now;
  // Restore an already reconciled Stop. Like startup projection replay, this
  // seeds state without publishing a competing fresh run-terminal wake.
  yield* projections.apply({
    id: EventId.make("held-binding-send:previous-stop"),
    type: "run.updated",
    threadId,
    runId: active.id,
    occurredAt: now,
    payload: { ...active, status: "interrupted", completedAt: now },
  });
  yield* projections.apply({
    id: EventId.make("held-binding-send:previous-pause"),
    type: "thread.queue-pause-updated",
    threadId,
    occurredAt: now,
    payload: {
      version: PositiveInt.make(1),
      hold: {
        reason: "user_stop",
        runId: active.id,
        interruptCommandId: CommandId.make("stop:binding-proof"),
        steerClear: { status: "reconciled", messageIds: [] },
      },
    },
  });
  const delivery = {
    id: "held-binding-send",
    threadId,
    request: {
      type: "exodus.native.dispatch",
      create: null,
      message: {
        type: "message.dispatch",
        messageId: MessageId.make("message:replacement"),
        text: "replacement",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        heldQueueDisposition: { action, expectedPauseVersion: PositiveInt.make(1) },
        createdBy: "user",
        creationSource: "web",
      },
    },
  } satisfies Parameters<BindingSend["Service"]>[0];
  const deliver = (choice = delivery.request.message.heldQueueDisposition) =>
    submit({
      ...delivery,
      request: {
        ...delivery.request,
        message: { ...delivery.request.message, heldQueueDisposition: choice },
      },
    });
  return { ...fixture, deliver, commandId: nativeDispatchCommandId(delivery.id) };
});

it.effect(
  "binding delivery and ordinary send share intake, and a concurrent duplicate replays one receipt",
  () =>
    Effect.gen(function* () {
      const { commandId, deliver, send, threadId, readRuns } =
        yield* heldBindingSendFixture("resume_then_send");
      const locks = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const receipts = yield* CommandReceiptStore.CommandReceipts;
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const before = yield* readRuns;
      const holder = yield* locks
        .withMessageLock(
          threadId,
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(undefined),
          ),
          Effect.void,
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(entered);
      const first = yield* deliver().pipe(Effect.forkScoped({ startImmediately: true }));
      const duplicate = yield* deliver().pipe(Effect.forkScoped({ startImmediately: true }));
      const ordinary = yield* send("ordinary", "queue_after_active").pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      assert.deepEqual(yield* readRuns, before);
      assert.isTrue(Option.isNone(yield* receipts.getByCommandId(commandId)));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.joinAll([holder, first, duplicate]);
      yield* Fiber.join(ordinary);
      assert.isTrue(Option.isSome(yield* receipts.getByCommandId(commandId)));
      const runs = yield* readRuns;
      assert.equal(
        runs.filter((run) => run.userMessageId === MessageId.make("message:replacement")).length,
        1,
      );
      assert.equal(
        runs.filter((run) => run.userMessageId === MessageId.make("message:ordinary")).length,
        1,
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["clear_and_send", "resume_then_send"] as const)(
  "commits held BindingSend %s, its pause release and proof atomically",
  (action) =>
    Effect.gen(function* () {
      const { commandId, deliver, projections, threadId, readRuns, readRun } =
        yield* heldBindingSendFixture(action);
      const sql = yield* SqlClient.SqlClient;
      const receipts = yield* CommandReceiptStore.CommandReceipts;
      const eventSink = yield* EventSink.EventSinkV2;
      const before = yield* readRuns;
      const pause = (yield* projections.getThread(threadId)).queuePause;
      const sequence = yield* eventSink.latestSequence({ threadId });
      assert.equal(pause?.version, 1);
      assert.isNotNull(pause?.hold);
      yield* sql`
        CREATE TRIGGER abort_bound_queue_proof
        BEFORE INSERT ON exodus_command_receipts
        WHEN NEW.command_type = 'message.dispatch' AND NEW.result_proof_json IS NOT NULL
        BEGIN SELECT RAISE(ABORT, 'fixture proof write refused'); END
      `;
      const failed = yield* deliver().pipe(
        Effect.ensuring(sql`DROP TRIGGER abort_bound_queue_proof`.pipe(Effect.orDie)),
        Effect.flip,
      );
      assert.instanceOf(failed.cause, EventSink.EventSinkWriteError);
      assert.isTrue(Option.isNone(yield* receipts.getByCommandId(commandId)));
      assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
      assert.deepEqual(yield* readRuns, before);
      assert.deepEqual((yield* projections.getThread(threadId)).queuePause, pause);

      yield* deliver();
      const receipt = Option.getOrUndefined(yield* receipts.getByCommandId(commandId));
      const retained = yield* readRun("retained");
      const replacement = yield* readRun("replacement");
      assert.equal(receipt?.status, "accepted");
      assert.deepEqual(receipt?.resultProof?.target, { kind: "thread", threadId });
      assert.equal(receipt?.resultProof?.pauseVersion, 2);
      assert.deepEqual(
        receipt?.resultProof?.outcome,
        action === "clear_and_send"
          ? { kind: "cleared", cancelledRunIds: [retained.id] }
          : { kind: "resumed", resumedRunIds: [retained.id, replacement.id] },
      );
      assert.deepEqual((yield* projections.getThread(threadId)).queuePause, {
        version: 2,
        hold: null,
      });
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["clear_and_send", "resume_then_send"] as const)(
  "replays the original held BindingSend %s after pruning, never a different choice or a later head",
  (action) =>
    Effect.gen(function* () {
      const { commandId, deliver, threadId, projections, send, readRun, readRuns, completeRun } =
        yield* heldBindingSendFixture(action);
      const sql = yield* SqlClient.SqlClient;
      const eventSink = yield* EventSink.EventSinkV2;
      const commit = eventSink.commitCommand;
      {
        using _lostResult = vi.spyOn(eventSink, "commitCommand").mockImplementation((input) =>
          commit(input).pipe(
            Effect.tap((result) =>
              input.commandId === commandId && result.committed
                ? new EventSink.EventSinkWriteError({
                    commandId,
                    eventCount: result.storedEvents.length,
                    cause: "fixture lost committed result",
                  })
                : Effect.void,
            ),
          ),
        );
        yield* deliver().pipe(Effect.flip);
      }
      // Clearing has no earlier FIFO head, so the admission transaction already
      // starts the replacement. Resuming leaves it behind the accepted retained Run.
      assert.equal(
        (yield* readRun("replacement")).status,
        action === "clear_and_send" ? "starting" : "queued",
      );
      const beforeReplay = yield* readRuns;
      yield* sql`DELETE FROM exodus_domain_events WHERE command_id = ${commandId}`;
      const sequence = yield* eventSink.latestSequence({ threadId });
      for (const choice of [
        { action, expectedPauseVersion: PositiveInt.make(2) },
        {
          action: action === "clear_and_send" ? "resume_then_send" : "clear_and_send",
          expectedPauseVersion: PositiveInt.make(1),
        },
      ] as const) {
        const mismatch = yield* deliver(choice).pipe(Effect.flip);
        assert.include(String(mismatch.cause), "does not match the held queue choice and pause");
        assert.deepEqual(yield* readRuns, beforeReplay);
        assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
      }
      yield* deliver();
      if (action === "resume_then_send") {
        assert.equal((yield* readRun("retained")).status, "starting");
        assert.equal((yield* readRun("replacement")).status, "queued");
        yield* completeRun(yield* readRun("retained"));
        yield* deliver();
      } else {
        assert.equal((yield* readRun("retained")).status, "cancelled");
        assert.deepEqual(yield* readRuns, beforeReplay);
        assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
      }
      assert.equal((yield* readRun("replacement")).status, "starting");
      yield* completeRun(yield* readRun("replacement"));
      yield* send("later blocker", "start_immediately");
      yield* send("later", "queue_after_active");
      yield* completeRun(yield* readRun("later blocker"));
      assert.isTrue(yield* projections.canStartQueuedRun(threadId));
      const afterOriginal = yield* eventSink.latestSequence({ threadId });
      yield* deliver();
      assert.equal((yield* readRun("later")).status, "queued");
      assert.equal(yield* eventSink.latestSequence({ threadId }), afterOriginal);
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["released", "later-hold", "later-release", "without-proof"] as const)(
  "only advances a versioned Resume with proof of its original release (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const binding = yield* BindingExecution;
      const { threadId, projections, readRun, readRuns } =
        yield* heldBindingSendFixture("resume_then_send");
      const sql = yield* SqlClient.SqlClient;
      const eventSink = yield* EventSink.EventSinkV2;
      const receipts = yield* CommandReceiptStore.CommandReceipts;
      const { queuePause: stop } = yield* projections.getThread(threadId);
      assert.ok(stop?.hold);
      const command = {
        type: "queue.resume",
        commandId: CommandId.make("resume:generation-read"),
        threadId,
        expectedPauseVersion: PositiveInt.make(1),
      } as const;

      const commit = eventSink.commitCommand;
      {
        using _lose = vi.spyOn(eventSink, "commitCommand").mockImplementation((input) =>
          commit(input).pipe(
            Effect.tap((result) =>
              input.commandId === command.commandId && result.committed
                ? new EventSink.EventSinkWriteError({
                    commandId: input.commandId,
                    eventCount: result.storedEvents.length,
                    cause: "fixture lost committed result",
                  })
                : Effect.void,
            ),
          ),
        );
        yield* binding.dispatchBindingControl(command).pipe(Effect.flip);
      }
      assert.equal((yield* readRun("retained")).status, "queued");
      const receipt = Option.getOrUndefined(yield* receipts.getByCommandId(command.commandId));
      assert.equal(receipt?.resultProof?.pauseVersion, 2);

      if (scenario === "without-proof") {
        // Model an older receipt with the same accepted release still retained in the journal.
        yield* sql`UPDATE exodus_command_receipts SET result_proof_json = NULL
          WHERE command_id = ${command.commandId}`;
      } else {
        yield* sql`DELETE FROM exodus_domain_events WHERE command_id = ${command.commandId}`;
      }
      if (scenario === "later-hold" || scenario === "later-release") {
        // Restore the newer writer transaction before a postcommit queue claim can run.
        yield* projections.apply({
          id: EventId.make("resume:later-pause-transaction"),
          type: "thread.queue-pause-updated",
          threadId,
          occurredAt: yield* DateTime.now,
          payload: {
            version: PositiveInt.make(scenario === "later-hold" ? 3 : 4),
            hold: scenario === "later-hold" ? stop.hold : null,
          },
        });
      }
      const before = yield* readRuns;
      const sequence = yield* eventSink.latestSequence({ threadId });
      const meter = traceSqlRouting();
      yield* meter.trace(binding.dispatchBindingControl(command));
      const exactThreadReads = meter.queries.filter(
        ({ query }) =>
          query.trim().replace(/\s+/g, " ") ===
          "SELECT payload_json FROM exodus_threads WHERE thread_id = ?",
      ).length;
      if (scenario === "released") {
        assert.equal((yield* readRun("retained")).status, "starting");
        assert.isAbove(yield* eventSink.latestSequence({ threadId }), sequence);
        assert.equal(exactThreadReads, 1);
      } else {
        assert.deepEqual(yield* readRuns, before);
        assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
        assert.equal(exactThreadReads, scenario === "without-proof" ? 0 : 1);
      }
    }).pipe(Effect.provide(layerTest)),
);

it.effect("versioned Resume of an empty hold never asks to start the queue", () =>
  Effect.gen(function* () {
    const binding = yield* BindingExecution;
    const { threadId, projections, readRun, readRuns } =
      yield* heldBindingSendFixture("resume_then_send");
    const receipts = yield* CommandReceiptStore.CommandReceipts;
    const retained = yield* readRun("retained");
    yield* binding.dispatchBindingControl({
      type: "queued-run.cancel",
      commandId: CommandId.make("cancel:only-retained"),
      threadId,
      runId: retained.id,
      expectedRevision: NonNegativeInt.make(retained.queueRevision ?? 0),
    });
    const command = {
      type: "queue.resume",
      commandId: CommandId.make("resume:empty"),
      threadId,
      expectedPauseVersion: PositiveInt.make(1),
    } as const;
    const before = yield* readRuns;
    const meter = traceSqlRouting();
    yield* meter.trace(binding.dispatchBindingControl(command));
    assert.deepEqual((yield* projections.getThread(threadId)).queuePause, {
      version: 2,
      hold: null,
    });
    assert.deepEqual(yield* readRuns, before);
    assert.deepEqual(
      Option.getOrUndefined(yield* receipts.getByCommandId(command.commandId))?.resultProof
        ?.outcome,
      { kind: "resumed", resumedRunIds: [] },
    );
    assert.isFalse(meter.queries.some(({ query }) => query.includes("SELECT 1 AS ready")));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("versioned Resume refuses a stored clear proof without starting the later queue", () =>
  Effect.gen(function* () {
    const binding = yield* BindingExecution;
    const { threadId, send, readRun, completeRun, readRuns } =
      yield* heldBindingSendFixture("resume_then_send");
    const sql = yield* SqlClient.SqlClient;
    const eventSink = yield* EventSink.EventSinkV2;
    const command = {
      type: "queue.resume",
      commandId: CommandId.make("resume:wrong-proof-kind"),
      threadId,
      expectedPauseVersion: PositiveInt.make(1),
    } as const;
    yield* binding.dispatchBindingControl(command);
    assert.equal((yield* readRun("retained")).status, "starting");
    yield* completeRun(yield* readRun("retained"));
    yield* send("later blocker", "start_immediately");
    yield* send("later", "queue_after_active");
    yield* completeRun(yield* readRun("later blocker"));

    // Preserve a well-formed receipt whose outcome contradicts its command.
    const updated = yield* sql`
      UPDATE exodus_command_receipts
      SET result_proof_json = json_set(result_proof_json, '$.outcome',
        json_object('kind', 'cleared', 'cancelledRunIds', json_array()))
      WHERE command_id = ${command.commandId}
      RETURNING command_id
    `;
    assert.lengthOf(updated, 1);
    const before = yield* readRuns;
    const sequence = yield* eventSink.latestSequence({ threadId });
    const mismatch = yield* binding.dispatchBindingControl(command).pipe(Effect.flip);
    assert.include(String(mismatch.cause), "does not identify a resumed queue");
    assert.deepEqual(yield* readRuns, before);
    assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
    assert.equal((yield* readRun("later")).status, "queued");
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["clear_and_send", "resume_then_send"] as const)(
  "rejects a delayed %s without changing the newer pause or its queue",
  (action) =>
    Effect.gen(function* () {
      const { threadId, orchestrator, projections, send, readRun, readRuns } =
        yield* makeQueueThread();
      yield* send("first", "start_immediately");
      yield* orchestrator({
        type: "run.interrupt",
        threadId,
        commandId: CommandId.make("stop:first"),
        runId: (yield* readRun("first")).id,
      });
      const { queuePause: firstPause } = yield* projections.getThread(threadId);
      assert.isDefined(firstPause);
      const expectedPauseVersion = firstPause!.version;
      yield* send("second", "start_immediately", undefined, {
        action: "resume_then_send",
        expectedPauseVersion,
      });
      yield* send("retained", "queue_after_active");
      yield* orchestrator({
        type: "run.interrupt",
        threadId,
        commandId: CommandId.make("stop:second"),
        runId: (yield* readRun("second")).id,
      });
      const { queuePause: secondPause } = yield* projections.getThread(threadId);
      assert.equal(secondPause?.hold?.interruptCommandId, "stop:second");
      assert.isAbove(secondPause!.version, expectedPauseVersion);
      const before = yield* readRuns;
      const stale = yield* send("delayed", "start_immediately", undefined, {
        action,
        expectedPauseVersion,
      }).pipe(Effect.flip);
      assert.match(String(stale.cause), /user-stop pause has changed/);
      assert.deepEqual((yield* projections.getThread(threadId)).queuePause, secondPause);
      assert.deepEqual(yield* readRuns, before);
      assert.equal((yield* readRun("retained")).status, "queued");
    }).pipe(Effect.provide(layerTest)),
);

it.effect("cancel commits its proof with the receipt and replay leaves later work queued", () =>
  Effect.gen(function* () {
    const { threadId, orchestrator, send, readRun } = yield* makeQueueThread();
    const receipts = yield* CommandReceiptStore.CommandReceipts;
    yield* send("active", "start_immediately");
    yield* send("cancelled", "queue_after_active");
    const runId = (yield* readRun("cancelled")).id;
    const command = {
      type: "queued-run.cancel",
      threadId,
      runId,
      expectedRevision: 0,
      commandId: CommandId.make("cancel:once"),
    } as const;
    const accepted = yield* orchestrator(command);
    assert.equal((yield* readRun("cancelled")).status, "cancelled");
    const stored = yield* receipts.getByCommandId(command.commandId);
    assert.equal(stored._tag, "Some");
    if (stored._tag === "None") return;
    assert.equal(stored.value.resultSequence, accepted.sequence);
    assert.equal(stored.value.resultProof?.commandType, command.type);
    assert.deepEqual(stored.value.resultProof?.affectedRunIds, [runId]);
    yield* send("later", "queue_after_active");
    assert.deepEqual(yield* orchestrator(command), { ...accepted, replayed: true });
    assert.deepEqual(yield* receipts.getByCommandId(command.commandId), stored);
    assert.equal((yield* readRun("later")).status, "queued");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("serializes a queued edit and cancel against the claim of the same item", () =>
  Effect.gen(function* () {
    const fullProjectionReads = yield* ProjectionStore.ProjectionStoreV2;
    const { threadId, orchestrator, send, readRun, completeRun } = yield* makeQueueThread();
    yield* send("blocker", "start_immediately");
    yield* send("queued item", "queue_after_active");
    const queued = yield* readRun("queued item");
    const edit = {
      type: "queued-run.edit",
      threadId,
      runId: queued.id,
      expectedRevision: 0,
      commandId: CommandId.make("edit:queue"),
      text: "Edited",
    } as const;
    const accepted = yield* orchestrator(edit);
    assert.equal((yield* readRun("queued item")).queueRevision, 1);
    const staleCancel = yield* orchestrator({
      type: "queued-run.cancel",
      threadId,
      runId: queued.id,
      expectedRevision: 0,
      commandId: CommandId.make("cancel:stale"),
    }).pipe(Effect.flip);
    assert.match(String(staleCancel.cause), /revision or status conflict/);
    yield* completeRun(yield* readRun("blocker"));
    const claim = {
      type: "queued-run.start",
      threadId,
      runId: queued.id,
      commandId: CommandId.make("claim:queue"),
    } as const;
    const [claimed, racedEdit] = yield* Effect.all(
      [
        orchestrator(claim),
        orchestrator({
          ...edit,
          commandId: CommandId.make("edit:race"),
          expectedRevision: 1,
          text: "Raced",
        }).pipe(Effect.result),
      ],
      { concurrency: 2 },
    );
    assert.isAbove(claimed.sequence, accepted.sequence);
    const current = yield* readRun("queued item");
    assert.equal(current.status, "starting");
    assert.isAbove(current.queueRevision ?? 0, 1);
    const projection = yield* fullProjectionReads.getThreadProjection(threadId);
    const text = projection.messages.find((message) => message.id === queued.userMessageId)?.text;
    assert.equal(text, racedEdit._tag === "Success" ? "Raced" : "Edited");
    const cancelClaimed = yield* orchestrator({
      type: "queued-run.cancel",
      threadId,
      runId: queued.id,
      expectedRevision: current.queueRevision ?? 0,
      commandId: CommandId.make("cancel:claimed"),
    }).pipe(Effect.flip);
    assert.match(String(cancelClaimed.cause), /revision or status conflict/);
    assert.deepEqual(yield* orchestrator(edit), { ...accepted, replayed: true });
  }).pipe(Effect.provide(layerTest)),
);
