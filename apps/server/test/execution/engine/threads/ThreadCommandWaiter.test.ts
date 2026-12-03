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
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as CommandReceiptStore from "../../../../src/execution/engine/journal/CommandReceiptStore.ts";
import * as EffectOutbox from "../../../../src/execution/engine/journal/EffectOutbox.ts";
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

it.effect("reports a wait error when the outbox cannot decode a restart continuation", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const service = yield* ThreadManagementService.ThreadManagementService;
    const sql = yield* SqlClient.SqlClient;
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
    yield* projections.apply({
      id: EventId.make("wait-continuation:run"),
      type: "run.created",
      threadId,
      occurredAt: now,
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message:wait-continuation"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "cancelled",
        requestedAt: now,
        startedAt: null,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
    const wait = service.waitForThread({ projectId, threadId, runId, timeoutMs: 1_000 });
    expect(yield* wait).toMatchObject({ timedOut: false, run: { id: runId, status: "cancelled" } });

    const effectId = `effect:restart-continuation:${runId}`;
    yield* outbox.enqueue([
      { id: effectId, commandId, threadId, request: { type: "terminal.cleanup" } },
    ]);
    yield* sql`
      UPDATE orchestration_v2_effect_outbox SET payload_json = 'unreadable'
      WHERE effect_id = ${effectId}
    `;

    const error = yield* wait.pipe(Effect.flip);
    expect(error).toMatchObject({
      _tag: "ThreadManagementProjectionLoadError",
      threadId,
      cause: {
        _tag: "OrchestratorProjectionError",
        cause: { _tag: "EffectOutboxError", effectId },
      },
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
