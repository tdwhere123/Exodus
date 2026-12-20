import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import { vi } from "vite-plus/test";
import { EventSinkV2 } from "../../../../src/execution/engine/commit/EventSink.ts";
import { restartContinuationEffectId } from "../../../../src/execution/outbox/effectRequests.ts";
import type { OrchestrationV2Run } from "@exodus/contracts/execution";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as CommandReceiptStore from "../../../../src/execution/kernel/CommandReceiptStore.ts";
import * as EffectOutbox from "../../../../src/execution/outbox/EffectOutbox.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import { assembleThreadWait } from "../../../../src/execution/engine/threads/management/ThreadCommandWaiter.ts";
import type { ThreadManagementWaitResult } from "../../../../src/execution/engine/threads/management/threadManagementTypes.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as ProviderReplayHarness from "../../../testkit/provider/ProviderReplayHarness.ts";

const database = Sqlite.layerMemory;
const threadManagement = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ProviderReplayHarness.layerWithRegistry(
        { name: "wait-continuation" },
        ProviderAdapterRegistry.layerFromAdapters([]),
        { databaseLayer: database, runEffectWorker: false },
      ),
      CommandReceiptStore.layer,
      ProjectionStore.layer,
      ServerSettings.layerTest(),
    ),
  ),
  Layer.provideMerge(database),
);

const createWaitRun = Effect.fn("test.createWaitRun")(function* (status: "running" | "cancelled") {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sink = yield* EventSinkV2;
  const outbox = yield* EffectOutbox.ExecutionOutbox;
  const service = yield* ThreadManagementService.ThreadManagementService;
  const projectId = ProjectId.make("project:wait-continuation");
  const threadId = ThreadId.make("thread:wait-continuation");
  const runId = RunId.make("run:wait-continuation");
  const commandId = CommandId.make("command:wait-continuation");
  const instanceId = ProviderInstanceId.make("pi");
  const modelSelection = { instanceId, model: "test-model" };
  const now = yield* DateTime.now;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId,
    projectId,
    threadId,
    title: "Waiting for continuation",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const run: OrchestrationV2Run = {
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make("message:wait-continuation"),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: null,
    completedAt: status === "cancelled" ? now : null,
    checkpointId: null,
    contextHandoffId: null,
  };
  yield* sink.write({
    events: [
      {
        id: EventId.make("wait-continuation:run"),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: run,
      },
    ],
  });
  const wait = service.waitForThread({ projectId, threadId, runId, timeoutMs: 60_000 });
  const effectId = restartContinuationEffectId(runId);
  return { run, runId, effectId, threadId, commandId, sink, outbox, wait };
});

it.effect.each(["before", "after"] as const)(
  "wakes without another thread event when a restart requested %s subscription is declined",
  (cut) =>
    Effect.gen(function* () {
      const { run, runId, effectId, threadId, commandId, sink, outbox, wait } =
        yield* createWaitRun("running");
      const now = yield* DateTime.now;
      const interrupt = sink.writeWithEffects({
        events: [
          {
            id: EventId.make("wait-continuation:interrupted"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "cancelled", completedAt: now },
          },
        ],
        effects: [
          {
            id: effectId,
            commandId,
            threadId,
            request: { type: "provider-runtime.continue", sourceRunId: runId },
          },
        ],
      });
      const subscribed = yield* Deferred.make<void>();
      const waiting = yield* Deferred.make<string>();
      const stream = sink.stream;
      const awaitSettled = outbox.awaitSettled;
      vi.spyOn(sink, "stream").mockImplementation((input) => {
        if (input?.eventType === "run.updated") Deferred.doneUnsafe(subscribed, Effect.void);
        return stream(input);
      });
      vi.spyOn(outbox, "awaitSettled").mockImplementation((id) =>
        Deferred.succeed(waiting, id).pipe(Effect.andThen(awaitSettled(id))),
      );
      if (cut === "before") yield* interrupt;
      const waiter = yield* wait.pipe(Effect.forkChild);
      yield* Deferred.await(subscribed);
      if (cut === "after") yield* interrupt;
      expect(yield* Deferred.await(waiting)).toBe(effectId);
      expect(waiter.pollUnsafe()).toBeUndefined();
      const workerId = "declined-continuation";
      expect(yield* outbox.claimNext({ workerId })).toMatchObject({ value: { id: effectId } });
      expect(yield* outbox.succeed({ effectId, workerId })).toBe(true);
      expect(yield* Fiber.join(waiter)).toMatchObject({
        timedOut: false,
        run: { id: runId, status: "cancelled" },
      });
    }).pipe(Effect.provide(threadManagement)),
);

it.effect("reports a wait error when the outbox cannot decode a restart continuation", () =>
  Effect.gen(function* () {
    const { runId, effectId, threadId, commandId, outbox, wait } =
      yield* createWaitRun("cancelled");
    const sql = yield* SqlClient.SqlClient;
    expect(yield* wait).toMatchObject({ timedOut: false, run: { id: runId, status: "cancelled" } });

    yield* outbox.enqueue([
      { id: effectId, commandId, threadId, request: { type: "terminal.cleanup" } },
    ]);
    yield* sql`
      UPDATE exodus_effect_outbox SET payload_json = 'unreadable'
      WHERE effect_id = ${effectId}
    `;

    const error = yield* wait.pipe(Effect.flip);
    expect(error).toMatchObject({
      _tag: "ThreadManagementProjectionLoadError",
      threadId,
      cause: { _tag: "EffectOutboxError", effectId },
    });
  }).pipe(Effect.provide(threadManagement)),
);

it.effect("assembles wait wake and output for an app-owned child", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:wait-assemble");
    const parentThreadId = ThreadId.make("thread:wait-assemble-parent");
    const threadId = ThreadId.make("thread:wait-assemble-child");
    const taskId = NodeId.make("node:wait-assemble-task");
    const run = {
      id: RunId.make("run:wait-assemble"),
      status: "completed",
      delegatedTaskId: taskId,
      output: { value: "done" },
    };
    const parent = {
      subagents: [
        {
          id: taskId,
          origin: "app_owned",
          threadId: parentThreadId,
          childThreadId: threadId,
          completionWake: "always",
          completionDelivery: { state: "pending" },
          result: null,
        },
      ],
    };
    const child = {
      thread: { forkedFrom: { type: "node", nodeId: taskId } },
      runtimeRequests: [] as Array<{
        status: string;
        responseCapability: { type: string };
      }>,
    };
    const deps = {
      getProjectThreadRecords: () => Effect.succeed(child),
      orchestrator: {
        getThreadRecords: (id: ThreadId) => Effect.succeed(id === parentThreadId ? parent : child),
      },
    } as never;
    const input = { projectId, threadId, timeoutMs: 1, parentThreadId };
    const result = { threadId, run, timedOut: true } as ThreadManagementWaitResult;
    expect(yield* assembleThreadWait(deps, input, result)).toMatchObject({
      wakesCaller: true,
      output: "done",
    });
    child.runtimeRequests = [{ status: "pending", responseCapability: { type: "live" } }];
    expect(yield* assembleThreadWait(deps, input, result)).not.toMatchObject({ wakesCaller: true });
  }),
);
