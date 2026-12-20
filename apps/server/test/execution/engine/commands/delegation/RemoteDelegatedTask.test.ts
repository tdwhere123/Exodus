import {
  InternalCommandWrites,
  RemoteTaskWrites,
} from "../../../../../src/execution/kernel/writeAuthority.ts";
import { ThreadRetentionWrites } from "../../../../../src/execution/engine/commands/thread/retention/ThreadRetention.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { CodexProviderCapabilitiesV2 } from "../../../../testkit/execution/testProviderCapabilities.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as EventSink from "../../../../../src/execution/engine/commit/EventSink.ts";
import type { ProviderRuntimeEntry } from "../../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ProjectionStore from "../../../../../src/execution/engine/projection/ProjectionStore.ts";
import { makeDelegationRecords } from "../../../../../src/execution/engine/commands/delegation/delegationRecords.ts";
import { makeCompletionWakePlan } from "../../../../../src/execution/engine/commands/delegation/completionWakePlan.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as TestProviderAdapterRegistry from "../../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as ProviderReplayHarness from "../../../../testkit/provider/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../../../../src/platform/sqlite/Sqlite.ts";

// A delegated task whose child runs in a linked environment is recorded on
// its parent without a child thread here, and completing it wakes the parent
// the way a local child's result does.

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const adapter = {
  instanceId,
  driver,
  continuationKey: `test:instance:${instanceId}`,
  enabled: true,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for delegated task records"),
} as ProviderRuntimeEntry;

/** Every parent wake the orchestrator offers, for the tests to read. */
class Offers extends Context.Service<
  Offers,
  Ref.Ref<ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>>
>()("@exodus/server/test/execution/engine/commands/delegation/RemoteDelegatedTask.test/Offers") {}
const layerOffers = Layer.effect(
  Offers,
  Ref.make<ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>>([]),
);
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  IdAllocator.layer,
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "remote-delegated-task" },
    TestProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
).pipe(
  Layer.provide(
    Layer.effect(
      ProviderContinuationRequests.ProviderContinuationRequests,
      Offers.pipe(
        Effect.map((offers) => ({
          offer: (request: ProviderContinuationRequests.ProviderContinuationRequest) =>
            Ref.update(offers, (seen) => [...seen, request]),
        })),
      ),
    ),
  ),
  Layer.provideMerge(layerOffers),
);

/** A parent thread whose run is live, as when its agent calls delegate_task. */
const seedLiveParent = (name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make(`thread:${name}`);
    const runId = RunId.make(`run:${name}`);
    const rootNodeId = NodeId.make(`node:${name}:root`);
    const providerThreadId = ProviderThreadId.make(`provider-thread:${name}`);
    yield* orchestrator({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:create:${name}`),
      threadId,
      projectId: ProjectId.make("project:remote-delegated-task"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* sink.write({
      commandId: CommandId.make(`command:seed:${name}`),
      events: [
        {
          id: EventId.make(`event:seed-provider-thread:${name}`),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: rootNodeId,
            nativeThreadRef: { driver, nativeId: `native:${name}`, strength: "strong" },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make(`event:seed-node:${name}`),
          type: "node.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: rootNodeId,
            threadId,
            runId,
            parentNodeId: null,
            rootNodeId,
            kind: "root_turn",
            status: "running",
            countsForRun: true,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        {
          id: EventId.make(`event:seed-run:${name}`),
          type: "run.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`message:seed-user:${name}`),
            rootNodeId,
            activeAttemptId: null,
            status: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
    return { threadId, runId, rootNodeId };
  });

const remoteChild = {
  environmentId: EnvironmentId.make("environment:box"),
  threadId: ThreadId.make("thread:on-the-box"),
  label: "Box",
};

it.layer(layerTest)("a delegated task in a linked environment", (it) => {
  it.effect(
    "reads only the owning run and current delivery contributors after remote completion",
    () =>
      Effect.gen(function* () {
        const parent = yield* seedLiveParent("completion-records");
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const write = yield* RemoteTaskWrites;
        const taskIds: Array<NodeId> = [];
        for (const key of ["first", "second"]) {
          const requested = yield* write({
            type: "delegated_task.remote.request",
            commandId: CommandId.make(`command:completion-records:${key}`),
            parentThreadId: parent.threadId,
            parentRunId: parent.runId,
            parentNodeId: parent.rootNodeId,
            task: key,
            driver: ProviderDriverKind.make("remote"),
            modelSelection,
            remoteChild: { ...remoteChild, threadId: ThreadId.make(`thread:remote:${key}`) },
            completionWake: "always",
          });
          const task = requested.storedEvents.flatMap(({ event }) =>
            event.type === "subagent.updated" ? [event.payload] : [],
          )[0]!;
          taskIds.push(task.id);
          yield* write({
            type: "delegated_task.remote.complete",
            commandId: CommandId.make(`command:completion-records:result:${key}`),
            parentThreadId: parent.threadId,
            taskId: task.id,
            status: "completed",
            result: `Result ${key}`,
            stoppedThere: "ran-out",
          });
        }
        const task = (yield* projections.getThreadRecords(parent.threadId, ["subagents"], {
          subagentIds: [taskIds[1]!],
        })).subagents[0]!;
        let reads = 0;
        const records = makeDelegationRecords({
          ...projections,
          getThreadRecords: (threadId, fields, filter) => {
            reads++;
            if (fields.some((field) => field === "runs")) assert.isDefined(filter?.runIds);
            if (fields.some((field) => field === "messages")) assert.isDefined(filter?.messageIds);
            if (fields.some((field) => field === "subagents"))
              assert.isDefined(filter?.subagentIds);
            assert.isFalse(fields.some((field) => field === "providerTurns"));
            assert.isFalse(fields.some((field) => field === "attempts"));
            return projections.getThreadRecords(threadId, fields, filter);
          },
        });
        const read = yield* records.readDelegatedCompletionPlanRecords(parent.threadId, task);
        assert.equal(read.parentRun?.id, parent.runId);
        assert.sameMembers([...read.parentRun!.delegatedCompletion!.delivery!.taskIds], taskIds);
        assert.sameMembers(
          read.subagents.map((row) => row.id),
          taskIds,
        );
        assert.lengthOf(read.messages, 0);
        assert.equal(reads, 3);

        const delivery = read.parentRun!.delegatedCompletion!.delivery!;
        yield* (yield* InternalCommandWrites)({
          type: "message.dispatch",
          commandId: CommandId.make("command:completion-records:wake"),
          threadId: parent.threadId,
          messageId: delivery.messageId,
          text: "Completed tasks",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
          delegatedCompletion: {
            parentRunId: parent.runId,
            generation: delivery.generation,
            taskIds,
          },
        });
        const queued = yield* records.readDelegatedCompletionPlanRecords(parent.threadId, task);
        assert.lengthOf(queued.messages, 1);
        assert.equal(queued.runs[0]?.userMessageId, delivery.messageId);
        // A shared FIFO wake is itself durable evidence of contributors from other cohorts.
        const otherTaskId = NodeId.make("task:another-completion-cohort");
        const message = queued.messages[0]!;
        const plan = yield* makeCompletionWakePlan(
          yield* IdAllocator.IdAllocatorV2,
          projections,
        )({
          parentProjection: {
            ...queued,
            messages: [
              {
                ...message,
                delegatedCompletion: {
                  ...message.delegatedCompletion!,
                  taskIds: [...taskIds, otherTaskId],
                },
              },
            ],
          },
          parentRun: queued.parentRun,
          task,
          updatedTask: task,
          now: yield* DateTime.now,
        });
        assert.sameMembers(
          [...plan.message!.delegatedCompletion!.taskIds],
          [...taskIds, otherTaskId],
        );
      }),
  );

  it.effect("is recorded on its parent without a child thread here, once", () =>
    Effect.gen(function* () {
      const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
      const parent = yield* seedLiveParent("records");
      const request = {
        type: "delegated_task.remote.request" as const,
        commandId: CommandId.make("command:remote-delegate:records"),
        parentThreadId: parent.threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "Run the suite there.",
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        remoteChild,
        completionWake: "always" as const,
      };
      yield* (yield* RemoteTaskWrites)(request);
      yield* (yield* RemoteTaskWrites)(request);
      const projection = yield* projectionReads.getThreadProjection(parent.threadId);
      assert.equal(projection.subagents.length, 1);
      const [task] = projection.subagents;
      assert.equal(task?.childThreadId, null);
      assert.deepEqual(task?.remoteChild, remoteChild);
      assert.deepEqual(task?.modelSelection, modelSelection);
      assert.equal(task?.status, "running");
      const item = projection.turnItems.find((candidate) => candidate.type === "subagent");
      assert.deepEqual(item?.type === "subagent" ? item.remoteChild : undefined, remoteChild);
      // No thread was created here for the child.
      assert.equal(yield* projectionReads.getThreadShell(remoteChild.threadId), null);
      const other = yield* seedLiveParent("records-no-task");
      const index = yield* (yield* ProjectionStore.ProjectionStoreV2).listActiveShellIndex();
      assert.isTrue(index.find((entry) => entry.id === parent.threadId)?.hasRemoteTasks);
      assert.isFalse(index.find((entry) => entry.id === other.threadId)?.hasRemoteTasks);
      // Nothing here can cancel the task there, so it must not block archiving.
      yield* (yield* ThreadRetentionWrites)({
        type: "thread.archive",
        commandId: CommandId.make("command:archive:records"),
        threadId: parent.threadId,
      });
      assert.isNotNull((yield* projectionReads.getThreadShell(parent.threadId))?.archivedAt);
    }),
  );

  it.effect("keeps a newer stop recoverable after an older acknowledgement", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const parent = yield* seedLiveParent("stop-generation");
      yield* (yield* RemoteTaskWrites)({
        type: "delegated_task.remote.request",
        commandId: CommandId.make("command:remote-delegate:stop-generation"),
        parentThreadId: parent.threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "Run a check.",
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        remoteChild,
      });
      const task = (yield* projections.getThreadProjection(parent.threadId)).subagents[0]!;
      const openFor = projections.getOpenRemoteDelegatedTasks.pipe(
        Effect.map((open) => open.filter((entry) => entry.parentThreadId === parent.threadId)),
      );
      const complete = {
        type: "delegated_task.remote.complete" as const,
        parentThreadId: parent.threadId,
        taskId: task.id,
        status: "completed" as const,
        result: "Original result.",
      };
      yield* (yield* RemoteTaskWrites)({
        ...complete,
        commandId: CommandId.make("command:result:stop-generation"),
        stoppedThere: "ran-out",
      });
      for (const count of [1, 2]) {
        yield* (yield* RemoteTaskWrites)({
          type: "delegated_task.remote.stop",
          parentThreadId: parent.threadId,
          taskId: task.id,
          commandId: CommandId.make(`command:stop-generation:${count}`),
        });
      }
      // Reports from before generation tracking cannot clear a later numbered Stop either.
      for (const stopCount of [undefined, 1]) {
        const rejected = yield* (yield* RemoteTaskWrites)({
          ...complete,
          commandId: CommandId.make(`command:stale-stop:${stopCount}`),
          stoppedThere: "stopped",
          ...(stopCount === undefined ? {} : { stopCount }),
        }).pipe(Effect.flip);
        assert.equal(rejected._tag, "OrchestratorDispatchError");
        assert.deepEqual(yield* openFor, [{ parentThreadId: parent.threadId, taskId: task.id }]);
      }
      yield* (yield* RemoteTaskWrites)({
        ...complete,
        commandId: CommandId.make("command:current-stop:2"),
        stoppedThere: "stopped",
        stopCount: 2,
      });
      const settled = (yield* projections.getThreadProjection(parent.threadId)).subagents[0]!;
      assert.equal(settled.result, "Original result.");
      assert.equal(settled.status, "completed");
      assert.equal(settled.remoteChild?.stoppedThere, true);
      assert.deepEqual(yield* openFor, []);
    }),
  );

  it.effect("owes a stop there for a Stop here that loses the race to its result", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const parent = yield* seedLiveParent("stop-after-result");
      yield* (yield* RemoteTaskWrites)({
        type: "delegated_task.remote.request",
        commandId: CommandId.make("command:remote-delegate:stop-after-result"),
        parentThreadId: parent.threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "Run a check.",
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        remoteChild,
      });
      const task = (yield* projections.getThreadProjection(parent.threadId)).subagents[0]!;
      const complete = {
        type: "delegated_task.remote.complete" as const,
        parentThreadId: parent.threadId,
        taskId: task.id,
      };
      yield* (yield* RemoteTaskWrites)({
        ...complete,
        commandId: CommandId.make("command:result:stop-after-result"),
        status: "completed",
        result: "Done there.",
        stoppedThere: "ran-out",
      });
      // The parent's Stop read the task before its result landed.
      yield* (yield* RemoteTaskWrites)({
        ...complete,
        commandId: CommandId.make("command:parent-stop:stop-after-result"),
        status: "interrupted",
        result: "Stopped with its parent.",
      });

      const stopped = (yield* projections.getThreadProjection(parent.threadId)).subagents[0]!;
      assert.equal(stopped.status, "completed");
      assert.equal(stopped.result, "Done there.");
      assert.equal(stopped.remoteChild?.stoppedThere, false);
      assert.equal(stopped.remoteChild?.stopCount, 1);
      const open = yield* projections.getOpenRemoteDelegatedTasks;
      assert.deepEqual(
        open.filter((entry) => entry.parentThreadId === parent.threadId),
        [{ parentThreadId: parent.threadId, taskId: task.id }],
      );
    }),
  );

  it.effect("wakes its parent with the result when it completes there", () =>
    Effect.gen(function* () {
      const parent = yield* seedLiveParent("completes");
      const recorded = yield* (yield* RemoteTaskWrites)({
        type: "delegated_task.remote.request",
        commandId: CommandId.make("command:remote-delegate:completes"),
        parentThreadId: parent.threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "Run the suite there.",
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        remoteChild,
        completionWake: "always",
      });
      const taskEvent = recorded.storedEvents.find(
        (stored) => stored.event.type === "subagent.updated",
      );
      const taskId =
        taskEvent?.event.type === "subagent.updated" ? taskEvent.event.payload.id : undefined;
      assert.isDefined(taskId);
      // Until it completes, it is open, and a restarted follower picks it up.
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const openFor = projections.getOpenRemoteDelegatedTasks.pipe(
        Effect.map((open) => open.filter((task) => task.parentThreadId === parent.threadId)),
      );
      assert.deepEqual(yield* openFor, [{ parentThreadId: parent.threadId, taskId: taskId! }]);
      const offers = yield* Offers;
      yield* Ref.set(offers, []);
      const writeRemoteTask = yield* RemoteTaskWrites;
      const complete = (result: string) =>
        writeRemoteTask({
          type: "delegated_task.remote.complete",
          commandId: CommandId.make(`command:remote-complete:${result}`),
          parentThreadId: parent.threadId,
          taskId: taskId!,
          status: "completed",
          result,
          stoppedThere: "ran-out",
        });
      const committed = yield* complete("All 412 tests pass on the box.");
      assert.deepEqual(
        committed.storedEvents.flatMap(({ event }) =>
          event.nodeId === taskId ? [event.type] : [],
        ),
        ["subagent.updated"],
      );
      // A second report is refused, so the first result stands.
      const late = yield* complete("A late, different answer.").pipe(Effect.flip);
      assert.equal(late._tag, "OrchestratorDispatchError");

      const projection = yield* projections.getThreadProjection(parent.threadId);
      const task = projection.subagents.find((candidate) => candidate.id === taskId);
      assert.equal(task?.status, "completed");
      assert.equal(task?.result, "All 412 tests pass on the box.");
      assert.equal(projection.nodes.find((node) => node.id === taskId)?.status, "completed");
      // The live parent run claimed it, so task_status acknowledges it as for a local child.
      assert.equal(task?.completionDelivery?.state, "claimed");
      // Nothing is left for the follower to pick up after a restart.
      assert.deepEqual(yield* openFor, []);
      const item = projection.turnItems.find(
        (candidate) => candidate.type === "subagent" && candidate.subagentId === taskId,
      );
      assert.equal(item?.status, "completed");
      // The parent's live run is offered the delivery, as for a local child.
      const delivery = projection.runs.find((run) => run.id === parent.runId)?.delegatedCompletion
        ?.delivery;
      assert.deepEqual(delivery?.taskIds, [taskId]);
      const offered = yield* Ref.get(offers);
      assert.equal(offered.length, 1);
      assert.equal(offered[0]?.threadId, parent.threadId);
    }),
  );

  it.effect(
    "rejects non-waking completionWake: never on initial and follow-up remote delegation requests",
    () =>
      Effect.gen(function* () {
        const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
        const sink = yield* EventSink.EventSinkV2;
        const parent = yield* seedLiveParent("remote-never-reject");
        const environmentId = EnvironmentId.make("env:remote-never");
        const remoteThreadId = ThreadId.make("thread:remote-never-box");
        const initialSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
          threadId: parent.threadId,
        });

        const rejectedInitial = yield* Effect.exit(
          (yield* RemoteTaskWrites)({
            type: "delegated_task.remote.request",
            commandId: CommandId.make("command:remote-never-initial"),
            parentThreadId: parent.threadId,
            parentRunId: parent.runId,
            parentNodeId: parent.rootNodeId,
            task: "Non-waking worker on remote peer",
            driver,
            modelSelection,
            remoteChild: { environmentId, threadId: remoteThreadId, label: "Box" },
            completionWake: "never",
          }),
        );
        assert.isTrue(Exit.isFailure(rejectedInitial));
        assert.equal(
          yield* (yield* EventSink.EventSinkV2).latestSequence({ threadId: parent.threadId }),
          initialSequence,
        );
        const afterInitial = yield* projectionReads.getThreadProjection(parent.threadId);
        assert.equal(afterInitial.subagents.length, 0);

        const now = yield* DateTime.now;
        const workerTaskId = NodeId.make("node:seeded-remote-never");
        yield* sink.write({
          commandId: CommandId.make("command:seed-remote-never-follow-check"),
          events: [
            {
              id: EventId.make("evt:seed-remote-never"),
              threadId: parent.threadId,
              runId: parent.runId,
              nodeId: workerTaskId,
              driver,
              providerInstanceId: instanceId,
              occurredAt: now,
              type: "subagent.updated",
              payload: {
                id: workerTaskId,
                threadId: parent.threadId,
                runId: parent.runId,
                parentNodeId: parent.rootNodeId,
                origin: "app_owned",
                createdBy: "agent",
                driver,
                providerInstanceId: instanceId,
                providerThreadId: null,
                childThreadId: null,
                remoteChild: { environmentId, threadId: remoteThreadId, label: "Box" },
                prompt: "Original",
                title: "Worker",
                model: modelSelection.model,
                modelSelection,
                completionWake: "never",
                status: "completed",
                result: "Done.",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });

        const beforeFollowUpSeq = yield* (yield* EventSink.EventSinkV2).latestSequence({
          threadId: parent.threadId,
        });
        const rejectedFollowUp = yield* Effect.exit(
          (yield* RemoteTaskWrites)({
            type: "delegated_task.remote.request",
            commandId: CommandId.make("command:remote-never-followup"),
            parentThreadId: parent.threadId,
            parentRunId: parent.runId,
            parentNodeId: parent.rootNodeId,
            task: "Follow up should also reject",
            driver,
            modelSelection,
            remoteChild: { environmentId, threadId: remoteThreadId, label: "Box" },
            completionWake: "always",
          }),
        );
        assert.isTrue(Exit.isFailure(rejectedFollowUp));
        assert.equal(
          yield* (yield* EventSink.EventSinkV2).latestSequence({ threadId: parent.threadId }),
          beforeFollowUpSeq,
        );
        const afterFollowUp = yield* projectionReads.getThreadProjection(parent.threadId);
        assert.equal(afterFollowUp.subagents.length, 1);
      }),
  );
});
