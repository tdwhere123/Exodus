import { ThreadRetentionWrites } from "../../../../src/execution/engine/commands/thread/retention/ThreadRetention.ts";
import { ThreadOrganizationWrites } from "../../../../src/execution/engine/commands/thread/threadOrganization.ts";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderDriverKind,
  ProviderSessionId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Command,
  OrchestrationV2Run,
  OrchestrationV2ProviderThread,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { AgentScope } from "@exodus/shared/AgentScope";

import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import * as CommandReceiptStore from "../../../../src/execution/engine/journal/CommandReceiptStore.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import * as EventStore from "../../../../src/execution/engine/journal/EventStore.ts";
import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProviderSessionManager from "../../../../src/execution/engine/sessions/ProviderSessionManager.ts";
import type { ProviderAdapterV2SessionRuntime } from "../../../../src/execution/engine/policy/runtime/providerRuntimeTypes.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import { ProjectionStoreReadError } from "../../../../src/execution/engine/projection/errors.ts";
import * as ThreadCommandExecutor from "../../../../src/execution/engine/commit/ThreadCommandExecutor.ts";
import {
  ThreadWorktreeRestore,
  WorktreeRecreateError,
} from "../../../../src/workspace/files/leases/restoreMissingWorktree.ts";

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    modelSelection: {
      instanceId: ProviderInstanceId.make("pi"),
      model: "openai/gpt-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    // A client cannot claim a linked environment's origin, or a parent there.
    linkOrigin: { sessionId: "forged", label: "Somewhere else" },
    delegatedFrom: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere"),
      title: "Somewhere else",
    },
    // A client's message goes through intake; only the server folds one into the creation.
    initialMessage: {
      messageId: MessageId.make("message:thread-management:forged"),
      text: "Forged",
      attachments: [],
    },
    // Nor a workflow run it is a step of.
    workflowRun: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      runId: "run-1",
      workflow: "fix",
      step: "write",
    },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).not.toHaveProperty("linkOrigin");
  expect(stamped).not.toHaveProperty("delegatedFrom");
  expect(stamped).not.toHaveProperty("initialMessage");
  expect(stamped).not.toHaveProperty("workflowRun");
});

const layerStorageTest = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(CommandReceiptStore.layer, ProjectionStore.layer, EventStore.layer),
  ),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.merge(
    Layer.mergeAll(
      Layer.succeed(ThreadOrganizationWrites, () => Effect.die("Unexpected organization write")),
      Layer.succeed(ThreadRetentionWrites, () => Effect.die("Unexpected retention write")),
    ),
  ),
);

it.effect(
  "uses the injected projection reader instead of the command router for bounded reads",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("projection-reader-thread");
      const childThreadId = ThreadId.make("projection-reader-child");
      const projectId = ProjectId.make("projection-reader-project");
      const reads: Array<unknown> = [];
      const unreadable = ThreadId.make("projection-reader-unknown-thread");
      const fullProjection = {
        thread: { id: threadId, projectId, deletedAt: null },
        runs: [],
      } as unknown as OrchestrationV2ThreadProjection;
      const projections = Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadProjection: (id) =>
          Effect.sync(() => reads.push(["full projection", id])).pipe(
            Effect.andThen(
              id === unreadable
                ? Effect.fail(new ProjectionStoreReadError({ threadId: id }))
                : Effect.succeed(fullProjection),
            ),
          ),
        getThreadRecords: (id, fields, filter) =>
          Effect.sync(() => {
            reads.push(["records", id, fields, filter]);
            return {
              thread: { id, projectId, deletedAt: null },
              runs: [],
            } as unknown as OrchestrationV2ThreadProjection;
          }),
        getThreadShell: (id, options) =>
          Effect.sync(() => {
            reads.push(["shell", id, options]);
            return null;
          }),
        getShellSnapshot: (options) =>
          Effect.sync(() => {
            reads.push(["snapshot", options]);
            return { schemaVersion: 1, snapshotSequence: 73, threads: [], archivedThreads: [] };
          }),
        listActiveShellIndex: () =>
          Effect.sync(() => {
            reads.push(["index"]);
            return [];
          }),
        getRunCount: (id) =>
          Effect.sync(() => {
            reads.push(["run count", id]);
            return 37;
          }),
        listAppOwnedChildThreadIds: (id) =>
          Effect.sync(() => {
            reads.push(["children", id]);
            return [childThreadId];
          }),
        listActiveThreads: (id) =>
          Effect.sync(() => {
            reads.push(["project list", id]);
            return [];
          }),
      });
      const threads = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(
          ThreadManagementService.layer.pipe(
            Layer.provide(projections),
            Layer.provide(layerStorageTest),
            Layer.provide(Layer.mock(Orchestrator.OrchestratorV2)({})),
            Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
            Layer.provide(ServerSettings.layerTest()),
          ),
        ),
      );
      expect(yield* threads.getThreadProjection(threadId)).toBe(fullProjection);
      expect(yield* threads.getThreadProjection(unreadable).pipe(Effect.flip)).toMatchObject({
        _tag: "OrchestratorProjectionError",
        threadId: unreadable,
        cause: { _tag: "ProjectionStoreReadError", threadId: unreadable },
      });
      expect(yield* threads.getRunCount(threadId)).toBe(37);
      expect(yield* threads.listAppOwnedChildThreadIds(threadId)).toEqual([childThreadId]);
      expect(yield* threads.listProjectThreads({ projectId, includeSubagents: false })).toEqual([]);
      expect(
        yield* threads.getProjectThreadRecords({ projectId, threadId }, ["runs"], {
          latestRunLimit: 1,
        }),
      ).toMatchObject({ thread: { id: threadId }, runs: [] });
      expect(
        yield* threads
          .getProjectThreadRecords({ projectId: ProjectId.make("another-project"), threadId }, [
            "runs",
          ])
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "ThreadManagementThreadNotFoundError", threadId });
      expect(yield* threads.getThreadShell(threadId, { includeInheritedItems: false })).toBeNull();
      expect(
        (yield* threads.getShellSnapshot({ projectId, threadIds: [threadId] })).snapshotSequence,
      ).toBe(73);
      expect(yield* threads.listActiveShellIndex()).toEqual([]);
      expect(reads).toEqual([
        ["full projection", threadId],
        ["full projection", unreadable],
        ["run count", threadId],
        ["children", threadId],
        ["project list", projectId],
        ["records", threadId, ["runs"], { latestRunLimit: 1 }],
        ["records", threadId, ["runs"], undefined],
        ["shell", threadId, { includeInheritedItems: false }],
        ["snapshot", { projectId, threadIds: [threadId] }],
        ["index"],
      ]);
    }),
);

const layerDispatchChokepointTest =
  (settingsLayer: ReturnType<typeof ServerSettings.layerTest>) => (dispatched: Array<string>) =>
    ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.mock(Orchestrator.OrchestratorV2)({
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command.type);
                return { sequence: 1, storedEvents: [] } as never;
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadRecords: () =>
              Effect.succeed({
                thread: {
                  id: ThreadId.make("thread:thread-management:chokepoint"),
                  projectId: ProjectId.make("project:thread-management:chokepoint"),
                  deletedAt: null,
                  modelSelection: {
                    instanceId: ProviderInstanceId.make("pi_work"),
                    model: "test",
                  },
                },
              } as unknown as OrchestrationV2ThreadProjection),
          }),
        ),
      ),
      Layer.provide(settingsLayer),
      Layer.provideMerge(layerStorageTest),
    );

it.effect(
  "the dispatch chokepoint refuses a continuation message.dispatch on a project-disabled instance before reaching the orchestrator",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("pi_work");
    const commandId = CommandId.make("command:thread-management:chokepoint-disabled");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "pi", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const error = yield* Effect.flip(
        threads.dispatch({
          type: "message.dispatch",
          commandId,
          threadId,
          messageId: MessageId.make("message:thread-management:chokepoint-disabled"),
          text: "Background task completed.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );

      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect(dispatched).toEqual([]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect(
  "a replay of an already-accepted command id dispatches despite the instance now being disabled",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("pi_work");
    const commandId = CommandId.make("command:thread-management:chokepoint-replay");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "pi", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      yield* receipts.insertIfAbsent({
        commandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });

      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId,
        threadId,
        messageId: MessageId.make("message:thread-management:chokepoint-replay"),
        text: "Background task completed.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });

      expect(dispatched).toEqual(["message.dispatch"]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect.each([
  { label: "fails a send that starts a turn", running: false },
  { label: "still steers a running turn", running: true },
])("sendToThread with a missing worktree that cannot be recreated $label", ({ running }) => {
  const projectId = ProjectId.make("project:thread-management:worktree-gone");
  const threadId = ThreadId.make("thread:thread-management:worktree-gone");
  const dispatched: Array<string> = [];
  const layerTest = ThreadManagementService.layerWithWorktreeRestore.pipe(
    Layer.provide(
      Layer.succeed(ThreadWorktreeRestore, {
        restore: () =>
          Effect.fail(
            new WorktreeRecreateError({
              worktreePath: "/worktrees/gone",
              branch: "t3/gone",
              cause: new Error("branch_checked_out_in_worktree"),
            }),
          ),
      }),
    ),
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.merge(
        Layer.mock(Orchestrator.OrchestratorV2)({
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.type);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId,
                deletedAt: null,
                archivedAt: null,
                worktreePath: "/worktrees/gone",
                branch: "t3/gone",
                modelSelection: { instanceId: ProviderInstanceId.make("pi"), model: "test" },
              },
              runs: running
                ? [
                    {
                      id: RunId.make("run:thread-management:worktree-gone"),
                      status: "running",
                      activeAttemptId: "attempt:thread-management:worktree-gone",
                    },
                  ]
                : [],
              providerTurns: running
                ? [
                    {
                      runAttemptId: "attempt:thread-management:worktree-gone",
                      status: "running",
                    },
                  ]
                : [],
              messages: [],
              turnItems: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provideMerge(layerStorageTest),
  );

  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* Effect.flip(
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make("command:thread-management:worktree-gone"),
        messageId: MessageId.make("message:thread-management:worktree-gone"),
        text: "Reply with ok.",
        attachments: [],
        mode: "auto",
        createdBy: "agent",
        creationSource: "mcp",
      }),
    );
    // The mock records no message, so a dispatched send ends in the projection read.
    expect(error._tag).toBe(
      running
        ? "ThreadManagementDurableRunProjectionError"
        : "ThreadManagementWorktreeRestoreError",
    );
    expect(dispatched).toEqual(running ? ["message.dispatch"] : []);
  }).pipe(Effect.provide(layerTest));
});

it.effect("waitForThread follows a restart continuation instead of the cut run", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-restart");
    const threadId = ThreadId.make("thread:thread-management:wait-restart");
    const runId = RunId.make("run:thread-management:wait-restart");
    const continuationId = RunId.make("run:thread-management:wait-restart:2");
    const subscribed = yield* Deferred.make<void>();
    let observedWatermark = false;
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    let runs: Array<{
      id: RunId;
      status: OrchestrationV2Run["status"];
      restartContinuationOfRunId?: RunId;
    }> = [{ id: runId, status: "cancelled" }];
    let pending = true;
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.merge(
            Layer.mock(Orchestrator.OrchestratorV2)({
              restartContinuationPending: (run) => Effect.succeed(pending && run.id === runId),
              awaitRestartContinuation: () => Effect.never,
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () =>
                Effect.sync(() => {
                  expect(observedWatermark).toBe(true);
                  return {
                    thread: { id: threadId, projectId, deletedAt: null },
                    runs,
                  } as unknown as OrchestrationV2ThreadProjection;
                }),
            }),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: (input) =>
              Effect.sync(() => {
                expect(input).toEqual({ threadId: threadId });
                observedWatermark = true;
                return 0;
              }),
            stream: (input) => {
              expect(input).toMatchObject({ threadId: threadId, afterSequence: 0, bounded: true });
              return input?.eventType === "run.updated"
                ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.fromQueue(events)),
                  )
                : Stream.never;
            },
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    const continuation = { id: continuationId, restartContinuationOfRunId: runId };
    runs = [...runs, { ...continuation, status: "running" }];
    pending = false;
    yield* Queue.offer(
      events,
      stored(1, { type: "run.updated", payload: { ...continuation, status: "running" } }),
    );
    runs = [runs[0]!, { ...continuation, status: "completed" }];
    yield* Queue.offer(
      events,
      stored(2, { type: "run.updated", payload: { ...continuation, status: "completed" } }),
    );
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: continuationId, status: "completed" },
    });
  }),
);

it.effect("waitForDelegatedTask on the production layer returns when a stored event arrives", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-delegated-task");
    const parentThreadId = ThreadId.make("thread:thread-management:wait-delegated-task");
    const taskId = NodeId.make("node:thread-management:wait-delegated-task");
    const subscribed = yield* Deferred.make<void>();
    let observedWatermark = false;
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    let task = {
      id: taskId,
      threadId: parentThreadId,
      origin: "app_owned" as const,
      childThreadId: null as ThreadId | null,
      remoteChild: {
        environmentId: EnvironmentId.make("environment:thread-management:box"),
        threadId: ThreadId.make("thread:thread-management:remote-child"),
        label: "Box",
      },
      status: "running" as "running" | "completed",
      result: null as string | null,
    };
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.merge(
            Layer.mock(Orchestrator.OrchestratorV2)({}),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () =>
                Effect.sync(() => {
                  expect(observedWatermark).toBe(true);
                  return {
                    thread: { id: parentThreadId, projectId, deletedAt: null },
                    subagents: [task],
                  } as unknown as OrchestrationV2ThreadProjection;
                }),
            }),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: (input) =>
              Effect.sync(() => {
                expect(input).toEqual({ threadId: parentThreadId });
                observedWatermark = true;
                return 0;
              }),
            stream: (input) => {
              expect(input).toMatchObject({
                threadId: parentThreadId,
                afterSequence: 0,
                bounded: true,
              });
              return input?.eventType === "subagent.updated" && input.threadId === parentThreadId
                ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.fromQueue(events)),
                  )
                : Stream.never;
            },
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForDelegatedTask({ parentThreadId, taskId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    task = { ...task, status: "completed", result: "done" };
    yield* Queue.offer(events, {
      sequence: 1,
      event: {
        type: "subagent.updated",
        threadId: parentThreadId,
        payload: { id: taskId, status: "completed" },
      },
    } as unknown as OrchestrationV2StoredEvent);
    const result = yield* Fiber.join(fiber);
    expect(result.timedOut).toBe(false);
    expect(result.view?.task.status).toBe("completed");
    expect(result.view?.task.result).toBe("done");
  }),
);

it.effect("waitForThread can wait past an ended run for the thread's delegated work", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-delegated");
    const threadId = ThreadId.make("thread:thread-management:wait-delegated");
    const runId = RunId.make("run:thread-management:wait-delegated");
    const wakeRunId = RunId.make("run:thread-management:wait-delegated:wake");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
    const run = (id: RunId, ordinal: number, status: OrchestrationV2Run["status"], end: number) =>
      ({
        id,
        ordinal,
        status,
        startedAt: at(end - 1),
        completedAt: status === "running" ? null : at(end),
      }) as unknown as OrchestrationV2Run;
    // The run ended, but a task it delegated still runs and will wake the thread.
    let runs = [run(runId, 1, "completed", 1)];
    let subagents = [{ status: "running" }];
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.merge(
            Layer.mock(Orchestrator.OrchestratorV2)({
              restartContinuationPending: () => Effect.succeed(false),
              delegatedTaskResultPending: () => Effect.succeed(false),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () =>
                Effect.sync(
                  () =>
                    ({
                      thread: { id: threadId, projectId, deletedAt: null },
                      runs,
                      messages: [],
                      subagents,
                      providerThreads: [],
                    }) as unknown as OrchestrationV2ThreadProjection,
                ),
            }),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: () => Effect.succeed(0),
            stream: (input) =>
              input?.eventType === "subagent.updated"
                ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.fromQueue(events)),
                  )
                : Stream.never,
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    // Without the option, the ended run is the answer, as before.
    expect(
      yield* service.waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 }),
    ).toMatchObject({ timedOut: false, run: { id: runId } });
    expect(
      yield* service.waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 }),
    ).not.toHaveProperty("resultRun");

    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 60 * 60 * 1_000,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.forkChild);
    // A wait that returns early fails below instead of hanging here.
    yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
    // The task finishes; its delivery wakes the thread, whose next run answers.
    subagents = [{ status: "completed" }];
    runs = [...runs, run(wakeRunId, 2, "completed", 3)];
    yield* Queue.offer(events, stored(1, { type: "subagent.updated", payload: {} }));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "completed" },
      resultRun: { id: wakeRunId, status: "completed" },
    });
  }),
);

it.effect(
  "a turn that ended without its result is waited past, and a later turn answers for it",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:owed");
      const threadId = ThreadId.make("thread:thread-management:owed");
      const runId = RunId.make("run:thread-management:owed");
      const wakeRunId = RunId.make("run:thread-management:owed:wake");
      const subscribed = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      const outputSchema = { type: "object", required: ["head"] };
      const run = (id: RunId, ordinal: number, fields: object) =>
        ({ id, ordinal, ...fields }) as unknown as OrchestrationV2Run;
      // The agent ended its turn to wait for something, without the result it was asked for.
      let runs = [run(runId, 1, { status: "completed", outputSchema })];
      const submitted: Array<unknown> = [];
      const stored = (sequence: number, event: object) =>
        ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.merge(
            Layer.merge(
              Layer.mock(Orchestrator.OrchestratorV2)({
                restartContinuationPending: () => Effect.succeed(false),
                dispatch: (command) =>
                  Effect.sync(() => {
                    submitted.push(command);
                    return { sequence: 1 } as never;
                  }),
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getThreadRecords: () =>
                  Effect.sync(
                    () =>
                      ({
                        thread: { id: threadId, projectId, deletedAt: null },
                        runs,
                      }) as unknown as OrchestrationV2ThreadProjection,
                  ),
              }),
            ),
            Layer.mock(EventSink.EventSinkV2)({
              latestSequence: () => Effect.succeed(0),
              stream: (input) =>
                input?.eventType === "run.output-submitted"
                  ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                      Stream.drain,
                      Stream.concat(Stream.fromQueue(events)),
                    )
                  : Stream.never,
            }),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerStorageTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const wait = { projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 };
      // Without the option the ended turn is the answer, as before.
      expect(yield* service.waitForThread(wait)).toMatchObject({ timedOut: false });
      // A turn asked for nothing owes nothing, so the option does not hold it.
      const plainRunId = RunId.make("run:thread-management:owed:plain");
      runs = [run(plainRunId, 0, { status: "completed" }), ...runs];
      expect(
        yield* Effect.raceFirst(
          service.waitForThread({ ...wait, runId: plainRunId, untilOutput: true }),
          Effect.as(Deferred.await(subscribed), "waited for a result"),
        ),
      ).toMatchObject({ timedOut: false, run: { id: plainRunId } });
      runs = runs.slice(1);

      const fiber = yield* service
        .waitForThread({ ...wait, untilOutput: true })
        .pipe(Effect.forkChild);
      yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
      // Something wakes the thread. The turn it starts was asked for nothing, and submits anyway.
      // A request queued behind it asks for a result of its own, and is not the one owed.
      const queuedRunId = RunId.make("run:thread-management:owed:queued");
      runs = [
        ...runs,
        run(wakeRunId, 2, { status: "running" }),
        run(queuedRunId, 3, { status: "queued", outputSchema }),
      ];
      const accepted = yield* service.submitRunOutput({
        threadId,
        commandId: CommandId.make("command:thread-management:owed"),
        json: '{"head":"abc"}',
      });
      expect(accepted.runId).toBe(runId);
      expect(submitted).toMatchObject([
        { type: "run.output.submit", runId, value: { head: "abc" } },
      ]);
      const output = { value: { head: "abc" }, submittedAt: "2026-01-01T00:00:00.000Z" };
      runs = [run(runId, 1, { status: "completed", outputSchema, output }), runs[1]!, runs[2]!];
      yield* Queue.offer(events, stored(1, { type: "run.output-submitted", payload: {} }));
      expect(yield* Fiber.join(fiber)).toMatchObject({
        timedOut: false,
        run: { id: runId, output },
      });

      // The result is given once: a later plain turn has nothing to submit to.
      const again = yield* service
        .submitRunOutput({
          threadId,
          commandId: CommandId.make("command:thread-management:owed:again"),
          json: '{"head":"def"}',
        })
        .pipe(Effect.flip);
      expect(again.message).toContain("not asked for a result");
    }),
);

it.effect("waitForThread settles delegated work on a thread rolled back past its only run", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-rolled-back");
    const threadId = ThreadId.make("thread:thread-management:wait-rolled-back");
    const runId = RunId.make("run:thread-management:wait-rolled-back");
    const rolledBack = {
      id: runId,
      ordinal: 1,
      status: "rolled_back",
      startedAt: DateTime.makeUnsafe(0),
      completedAt: DateTime.makeUnsafe(1_000),
    } as unknown as OrchestrationV2Run;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.merge(
            Layer.mock(Orchestrator.OrchestratorV2)({
              restartContinuationPending: () => Effect.succeed(false),
              delegatedTaskResultPending: () => Effect.succeed(false),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: [rolledBack],
                  messages: [],
                  subagents: [],
                  providerThreads: [],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: () => Effect.succeed(0),
            stream: () => Stream.never,
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 60_000,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.forkChild);
    // Nothing will ever run there again, so a wait still open runs out here.
    yield* TestClock.adjust(Duration.millis(60_000));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "rolled_back" },
      resultRun: { id: runId, status: "rolled_back" },
    });
  }),
);

it.effect("waitForThread waits for output only from a run that was asked for one", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-output");
    const threadId = ThreadId.make("thread:thread-management:wait-output");
    const askedRunId = RunId.make("run:thread-management:wait-output:asked");
    const plainRunId = RunId.make("run:thread-management:wait-output:plain");
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.merge(
            Layer.mock(Orchestrator.OrchestratorV2)({
              restartContinuationPending: () => Effect.succeed(false),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: [
                    { id: askedRunId, status: "completed", outputSchema: { type: "object" } },
                    { id: plainRunId, status: "completed" },
                  ],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: () => Effect.succeed(0),
            stream: () => Stream.never,
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const wait = (runId: RunId) =>
      service
        .waitForThread({ projectId, threadId, runId, timeoutMs: 60_000, untilOutput: true })
        .pipe(Effect.forkChild);
    const asked = yield* wait(askedRunId);
    const plain = yield* wait(plainRunId);
    yield* TestClock.adjust(Duration.millis(60_000));

    // A later turn may still submit the result the first run owes.
    expect(yield* Fiber.join(asked)).toMatchObject({ timedOut: true, run: { id: askedRunId } });
    // Nothing can submit one for a run that never asked, so its end is the answer.
    expect(yield* Fiber.join(plain)).toMatchObject({
      timedOut: false,
      run: { id: plainRunId, status: "completed" },
    });
  }),
);

it.effect("waitForThread returns the cut run once its continuation is declined", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-declined");
    const threadId = ThreadId.make("thread:thread-management:wait-declined");
    const runId = RunId.make("run:thread-management:wait-declined");
    const subscribed = yield* Deferred.make<void>();
    const declined = yield* Deferred.make<void>();
    let pending = true;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.merge(
            Layer.mock(Orchestrator.OrchestratorV2)({
              restartContinuationPending: () => Effect.succeed(pending),
              awaitRestartContinuation: () => Deferred.await(declined),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: [{ id: runId, status: "cancelled" }],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: () => Effect.succeed(0),
            stream: (input) =>
              input?.eventType === "run.updated"
                ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.never),
                  )
                : Stream.never,
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    pending = false;
    yield* Deferred.succeed(declined, undefined);
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({ timedOut: false, run: { id: runId, status: "cancelled" } });
  }),
);

it.effect.each([
  "live",
  "no-match",
  "no-match-clear",
  "no-session",
  "unsupported-runtime",
] as const)(
  "marks background work awaited on the thread's active provider thread with state %s",
  (state) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:background-wait");
      const providerThreadId = ProviderThreadId.make("provider-thread:background-wait");
      const providerSessionId = ProviderSessionId.make("provider-session:background-wait");
      const driver = ProviderDriverKind.make("pi");
      const now = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId: ProviderInstanceId.make("pi"),
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [{ taskId: "tests", kind: "command" }],
        contextUsage: null,
        nativeMetadata: null,
        createdAt: now,
        updatedAt: now,
      };
      const calls: Array<{ providerThreadId: ProviderThreadId; awaited: boolean }> = [];
      const runtime = {
        driver,
        providerSessionId,
        ...(state === "unsupported-runtime"
          ? {}
          : {
              awaitBackgroundTasks: (input: {
                readonly providerThread: OrchestrationV2ProviderThread;
                readonly taskIds: ReadonlyArray<string>;
                readonly awaited: boolean;
              }) =>
                Effect.sync(() => {
                  calls.push({
                    providerThreadId: input.providerThread.id,
                    awaited: input.awaited,
                  });
                  return { matched: input.taskIds.filter((taskId) => taskId === "tests") };
                }),
            }),
      } as unknown as ProviderAdapterV2SessionRuntime;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.merge(
              Layer.mock(Orchestrator.OrchestratorV2)({}),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getThreadRecords: () =>
                  Effect.succeed({
                    thread: {
                      id: threadId,
                      deletedAt: null,
                      activeProviderThreadId: providerThreadId,
                    },
                    providerThreads: [providerThread],
                  } as unknown as OrchestrationV2ThreadProjection),
              }),
            ),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              get: () =>
                Effect.succeed(state === "no-session" ? Option.none() : Option.some(runtime)),
            }),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerStorageTest),
      );
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service
          .awaitBackgroundTasks({
            threadId,
            taskIds: state.startsWith("no-match") ? ["finished"] : ["tests", "finished"],
            awaited: state !== "no-match-clear",
          })
          .pipe(Effect.result);
      }).pipe(Effect.provide(Layer.merge(layerTest, ThreadCommandExecutor.layer)));

      if (state === "live") {
        expect(result).toMatchObject({
          success: { matched: ["tests"], unmatched: ["finished"] },
        });
        expect(calls).toEqual([{ providerThreadId, awaited: true }]);
      } else if (state === "no-match") {
        expect(result).toMatchObject({
          failure: { _tag: "ThreadManagementBackgroundWaitError", reason: "unmatched" },
        });
        expect(calls).toEqual([{ providerThreadId, awaited: true }]);
      } else if (state === "no-match-clear") {
        expect(result).toMatchObject({ success: { matched: [], unmatched: ["finished"] } });
        expect(calls).toEqual([{ providerThreadId, awaited: false }]);
      } else {
        expect(result).toMatchObject({
          failure: {
            _tag: "ThreadManagementBackgroundWaitError",
            reason: state === "no-session" ? "unavailable" : "unsupported",
          },
        });
        expect(calls).toEqual([]);
      }
    }),
);

it.effect.each([
  { status: "completed" as const, followUp: "none", settles: true },
  { status: "failed" as const, followUp: "none", settles: false },
  { status: "interrupted" as const, followUp: "none", settles: false },
  { status: "completed" as const, followUp: "notification", settles: true },
  { status: "completed" as const, followUp: "replayed-notification", settles: true },
  { status: "completed" as const, followUp: "delegated", settles: true },
  { status: "completed" as const, followUp: "failed-notification", settles: false },
  { status: "completed" as const, followUp: "held-notification", settles: true },
  { status: "completed" as const, followUp: "user", settles: false },
  { status: "completed" as const, followUp: "steered-notification", settles: false },
  // Send now cancels the queued run; its message joins the run that asked to settle.
  { status: "completed" as const, followUp: "promoted-to-steer", settles: true },
  // A delegated-completion wake cancelled unstarted because the turn already took the result.
  { status: "completed" as const, followUp: "cancelled-delegated", settles: true },
  { status: "completed" as const, followUp: "stopped-delegated", settles: false },
])("settleAfterRun handles $status with $followUp follow-up", ({ status, followUp, settles }) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:settle-after-run");
    const threadId = ThreadId.make("thread:thread-management:settle-after-run");
    const runId = RunId.make("run:thread-management:settle-after-run");
    const followUpId = RunId.make(`${runId}:follow-up`);
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const replayRejected = yield* Deferred.make<void>();
    let sequence = 0;
    let sequenceReads = 0;
    let rejectedCommandId: CommandId | undefined;
    const runs = [{ id: runId, ordinal: 1, status, userMessageId: MessageId.make("original") }];
    const nextRun = {
      id: followUpId,
      ordinal: 2,
      status: "running" as OrchestrationV2Run["status"],
      userMessageId: MessageId.make("follow-up"),
      startedAt: followUp === "stopped-delegated" ? "2026-01-01T00:00:00.000Z" : null,
    };
    const dispatched: Array<string> = [];
    // The notification starts after the completed run was observed, before settlement commits.
    let raced = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.merge(
            Layer.mock(Orchestrator.OrchestratorV2)({
              restartContinuationPending: () => Effect.succeed(false),
              dispatch: (command) =>
                Effect.gen(function* () {
                  if (followUp !== "none" && !raced) {
                    raced = true;
                    rejectedCommandId = command.commandId;
                    return yield* new Orchestrator.OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause: "Thread is still running",
                    });
                  }
                  if (
                    followUp === "replayed-notification" &&
                    command.commandId === rejectedCommandId
                  ) {
                    yield* Deferred.succeed(replayRejected, undefined);
                    return yield* new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
                      commandId: command.commandId,
                      commandType: command.type,
                      detail: "Thread is still running",
                    });
                  }
                  dispatched.push(command.type);
                  return { sequence: 1, storedEvents: [] } as never;
                }),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: (_threadId, _fields, filter) =>
                Effect.sync(
                  () =>
                    ({
                      thread: { id: threadId, projectId, deletedAt: null },
                      runs: raced ? [...runs, nextRun] : runs,
                      messages: [
                        { id: MessageId.make("original"), runId, role: "user" as const },
                        {
                          id: nextRun.userMessageId,
                          runId: followUp === "promoted-to-steer" ? runId : followUpId,
                          role: "user" as const,
                          ...(followUp.endsWith("notification") ? { notification: {} } : {}),
                          ...(followUp.endsWith("delegated") ? { delegatedCompletion: {} } : {}),
                        },
                        {
                          id: MessageId.make("reply"),
                          runId: followUpId,
                          role: "assistant" as const,
                        },
                        ...(followUp === "steered-notification"
                          ? [
                              {
                                id: MessageId.make("user-steer"),
                                runId: followUpId,
                                role: "user" as const,
                              },
                            ]
                          : []),
                      ].filter(
                        (message) =>
                          (filter?.messageIds === undefined ||
                            filter.messageIds.includes(message.id)) &&
                          (filter?.messageRunIds === undefined ||
                            filter.messageRunIds.includes(message.runId)) &&
                          (filter?.messageRoles === undefined ||
                            filter.messageRoles.includes(message.role)),
                      ),
                    }) as unknown as OrchestrationV2ThreadProjection,
                ),
            }),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: () =>
              Effect.sync(() => {
                if (followUp === "replayed-notification" && sequenceReads++ === 2) sequence = 1;
                return sequence;
              }),
            stream: () =>
              Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                Stream.drain,
                Stream.concat(Stream.fromQueue(events)),
              ),
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .settleAfterRun({ projectId, threadId, runId })
      .pipe(Effect.forkChild);
    if (followUp !== "none") {
      yield* Deferred.await(subscribed);
      expect(dispatched).toEqual([]);
      nextRun.status =
        followUp === "failed-notification"
          ? "failed"
          : followUp === "held-notification"
            ? "queued"
            : followUp === "promoted-to-steer" || followUp.endsWith("ed-delegated")
              ? "cancelled"
              : "completed";
      yield* Queue.offer(events, {
        sequence: 1,
        event: { type: "run.updated", threadId, payload: nextRun },
      } as unknown as OrchestrationV2StoredEvent);
    }
    if (followUp === "replayed-notification") {
      yield* Deferred.await(replayRejected);
      expect(dispatched).toEqual([]);
      sequence = 2;
      yield* Queue.offer(events, {
        sequence,
        event: { type: "run.updated", threadId, payload: nextRun },
      } as unknown as OrchestrationV2StoredEvent);
    }
    yield* Fiber.join(fiber);
    expect(dispatched).toEqual(settles ? ["thread.settle"] : []);
  }),
);

it.effect.each([
  {
    name: "kills the thread's own agent and ends its turn",
    others: [] as ReadonlyArray<string>,
    killed: true,
    expected: { outcome: "killed", sharedWithThreadIds: [] },
    teardown: ["release"],
  },
  {
    name: "keeps a process another working thread shares and only ends this turn",
    others: ["thread:thread-management:force-stop:other"],
    killed: false,
    expected: {
      outcome: "shared",
      sharedWithThreadIds: ["thread:thread-management:force-stop:other"],
    },
    teardown: ["detach"],
  },
  {
    name: "still settles a finished run's background work in a shared process",
    others: ["thread:thread-management:force-stop:other"],
    killed: false,
    settledRun: true,
    expected: {
      outcome: "shared",
      sharedWithThreadIds: ["thread:thread-management:force-stop:other"],
    },
    teardown: ["detach"],
  },
  {
    name: "detaches when a sibling starts a turn just before the session is released",
    others: [] as ReadonlyArray<string>,
    killed: false,
    siblingBusy: true,
    expected: { outcome: "shared", sharedWithThreadIds: [] },
    teardown: ["release", "detach"],
  },
  {
    name: "reports a teardown that has not finished in time as still releasing",
    others: [] as ReadonlyArray<string>,
    killed: false,
    releaseHangs: true,
    expected: { outcome: "releasing", sharedWithThreadIds: [] },
    teardown: ["release"],
  },
])("Force stop $name", ({ others, killed, expected, teardown, ...row }) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop");
    const providerSessionId = ProviderSessionId.make("provider-session:force-stop");
    const providerThreadId = ProviderThreadId.make("provider-thread:force-stop");
    const runId = RunId.make("run:thread-management:force-stop");
    const dispatched: Array<OrchestrationV2Command | { readonly type: string }> = [];
    const teardowns: Array<string> = [];
    const tornDown = yield* Deferred.make<void>();
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          isLive: () => Effect.succeed(true),
          otherWorkingThreads: () => Effect.succeed(others.map((id) => ThreadId.make(id))),
          releaseUnlessBusy: () =>
            Effect.sync(() => teardowns.push("release")).pipe(
              Effect.andThen(
                "releaseHangs" in row ? Effect.never : Effect.succeed(!("siblingBusy" in row)),
              ),
            ),
          detach: () =>
            Effect.sync(() => teardowns.push("detach")).pipe(
              Effect.andThen(Deferred.succeed(tornDown, undefined)),
              Effect.asVoid,
            ),
        }),
      ),
      Layer.provide(
        Layer.merge(
          Layer.mock(Orchestrator.OrchestratorV2)({
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command);
                return { sequence: 1, storedEvents: [] } as never;
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadRecords: () =>
              Effect.succeed({
                thread: { id: threadId, deletedAt: null },
                runs: [
                  {
                    id: runId,
                    ordinal: 1,
                    status: "settledRun" in row ? "completed" : "running",
                    activeAttemptId: "attempt",
                  },
                  // A queued follow-up neither supersedes the request nor becomes the target.
                  { id: RunId.make("run:queued-follow-up"), ordinal: 2, status: "queued" },
                ],
                providerThreads: [
                  { id: providerThreadId, appThreadId: threadId, providerSessionId },
                ],
                providerTurns: [
                  {
                    id: "provider-turn:force-stop",
                    providerThreadId,
                    runAttemptId: "attempt",
                    status: "settledRun" in row ? "completed" : "running",
                  },
                ],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
        ),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.succeed(killed),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const stopping = yield* service.forceStopThread({ threadId, runId }).pipe(Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(stopping)).toEqual(expected);
      expect(dispatched).toMatchObject([
        {
          type: "thread.background-work.settle",
          providerThreadId,
          reason: "Force stopped by user",
        },
      ]);
      if (teardown.at(-1) === "detach") yield* Deferred.await(tornDown);
      expect(teardowns).toEqual(teardown);
    }).pipe(Effect.provide(layerTest));
  }),
);

it.effect("Force stop refuses once a newer run has started, before killing anything", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop-superseded");
    let killed = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.merge(
          Layer.mock(Orchestrator.OrchestratorV2)({}),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadRecords: () =>
              Effect.succeed({
                thread: { id: threadId, deletedAt: null },
                runs: [
                  { id: RunId.make("run:stopped"), ordinal: 1, status: "running" },
                  { id: RunId.make("run:newer"), ordinal: 2, status: "running" },
                ],
                providerThreads: [],
                providerTurns: [],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
        ),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.sync(() => (killed = true)),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerStorageTest),
    );
    const error = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* Effect.flip(
        service.forceStopThread({ threadId, runId: RunId.make("run:stopped") }),
      );
    }).pipe(Effect.provide(layerTest));
    expect(error.reason).toBe("superseded");
    expect(killed).toBe(false);
  }),
);
