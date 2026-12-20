import {
  DelegatedTaskRequests,
  InternalCommandWrites,
} from "../../../../src/execution/engine/commands/router/commandWrites.ts";
import { liveCommittedEvents } from "../../../testkit/execution/liveDomainEventFixture.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  isLiveSubagentShell,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import { ORCHESTRATOR_MCP_RUNNING_TASK_NEXT } from "@exodus/contracts/protocol/mcp";
import type { ServerProvider } from "@exodus/contracts/host";
import { checkpointWorkspace } from "@exodus/provider-testing/replayWorkspace";
import { formatThreadLink, hostedThreadLink } from "@exodus/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as CommandReceiptStore from "../../../../src/execution/kernel/CommandReceiptStore.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import * as EffectWorker from "../../../../src/execution/engine/effects/EffectWorker.ts";
import * as ProviderReplayHarness from "../../../testkit/provider/ProviderReplayHarness.ts";
import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import {
  OrchestratorDispatchError,
  OrchestratorProjectionError,
} from "../../../../src/execution/kernel/commandErrors.ts";
import * as ProviderAdapterRegistry from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as TestProviderAdapterRegistry from "../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import { makeThreadListPage } from "../../../../src/execution/engine/threads/management/ThreadQueryService.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ProjectService from "../../../../src/workspace/project/store/ProjectService.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as RemoteDelegation from "../../../../src/host/connection/peer/RemoteDelegation.ts";
import type { McpInvocationScope } from "../../../../src/protocol/command/McpInvocationContext.ts";
import {
  idleThreadProjection,
  liveThreadShell,
  withThreadOwnerQueries,
} from "../access/McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../../../../src/transport/mcp/services/OrchestratorMcpService.ts";
import { resolveRuntimeMode } from "../../../../src/protocol/command/delegatedTaskModes.ts";
import type { RuntimeSessionEvent } from "../../../../src/execution/engine/policy/runtime/providerRuntimeEvents.ts";
import type { ProviderRuntimeEntry } from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";

const layerOrchestratorService = OrchestratorMcpService.layer;

describe("OrchestratorMcpService", () => {
  it.effect("retries terminal acknowledgement with a fresh command id", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-ack-parent");
      const childThreadId = ThreadId.make("thread:mcp-ack-child");
      const childRunId = RunId.make("run:mcp-ack-child");
      const taskId = NodeId.make("node:mcp-ack-task");
      const resultTransferId = ContextTransferId.make("transfer:mcp-ack-result");
      const acknowledgementCommandIds = yield* Ref.make<ReadonlyArray<string>>([]);
      const acknowledgementAttempts = yield* Ref.make(0);
      const parentProjection = {
        thread: { id: parentThreadId },
        runs: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            title: "Merge",
            driver: "pi",
            model: "gpt-5.6-terra",
            result: "terminal result",
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId, title: "Child" },
        runs: [
          {
            id: childRunId,
            ordinal: 1,
            status: "completed",
            startedAt: DateTime.makeUnsafe("2026-10-03T10:00:00Z"),
            completedAt: DateTime.makeUnsafe("2026-10-03T10:10:00Z"),
          },
          {
            id: RunId.make("run:mcp-ack-continuation"),
            ordinal: 2,
            status: "failed",
            startedAt: DateTime.makeUnsafe("2026-10-03T10:02:00Z"),
            completedAt: DateTime.makeUnsafe("2026-10-03T10:05:00Z"),
          },
        ],
        contextTransfers: [
          {
            id: resultTransferId,
            type: "subagent_result",
            sourceThreadId: childThreadId,
            targetThreadId: parentThreadId,
            sourcePoint: { runId: childRunId },
          },
        ],
        messages: [
          {
            id: MessageId.make("message:mcp-ack-result"),
            runId: childRunId,
            role: "assistant",
            text: "terminal result",
            createdAt: DateTime.makeUnsafe("2026-10-03T10:10:00Z"),
            updatedAt: DateTime.makeUnsafe("2026-10-03T10:10:00Z"),
          },
        ],
        turnItems: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
      } as unknown as OrchestrationV2ThreadProjection;
      let hasNestedWork = true;
      let settleAfterTaskRead = false;
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)(
          withThreadOwnerQueries({
            getThreadRecords: (threadId) =>
              Effect.sync(() => {
                if (threadId !== parentThreadId) {
                  return hasNestedWork
                    ? {
                        ...childProjection,
                        contextTransfers: [],
                        subagents: [
                          { ...parentProjection.subagents[0]!, status: "running" as const },
                        ],
                      }
                    : childProjection;
                }
                const snapshot = hasNestedWork
                  ? {
                      ...parentProjection,
                      subagents: parentProjection.subagents.map((task) => ({
                        ...task,
                        result: null,
                        status: "running" as const,
                      })),
                    }
                  : parentProjection;
                if (settleAfterTaskRead) {
                  settleAfterTaskRead = false;
                  hasNestedWork = false;
                }
                return snapshot;
              }),
            delegatedTaskResultPending: () => Effect.succeed(false),
            dispatch: (command) =>
              Ref.update(acknowledgementCommandIds, (commandIds) => [
                ...commandIds,
                String(command.commandId),
              ]).pipe(
                Effect.andThen(Ref.updateAndGet(acknowledgementAttempts, (count) => count + 1)),
                Effect.flatMap((attempt) =>
                  attempt === 1
                    ? Effect.fail(new Error("simulated acknowledgement failure") as never)
                    : Effect.succeed({} as never),
                ),
              ),
          }),
        ),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-ack"),
        requestNamespace: "provider-session:mcp-ack",
        thread: {
          threadId: parentThreadId,
          providerSessionId: "provider-session:mcp-ack",
          providerInstanceId: ProviderInstanceId.make("pi"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const pending = yield* service.taskStatus(scope, taskId);
        assert.equal(pending.status, "running");
        assert.equal(pending.workState, "waiting_for_children");
        assert.isNull(pending.summary);
        assert.isNull(pending.resultContextTransferId);
        assert.equal(yield* Ref.get(acknowledgementAttempts), 0);
        hasNestedWork = false;
        const error = yield* service.taskStatus(scope, taskId).pipe(Effect.flip);
        assert.equal(error.code, "orchestration_error");

        // Completion lands after task selection, before the remaining parent/child reads.
        hasNestedWork = true;
        settleAfterTaskRead = true;
        const result = yield* service.taskStatus(scope, taskId);
        assert.equal(result.status, "completed");
        assert.equal(result.summary, "terminal result");
        assert.equal(result.latestTerminalRunId, childRunId);
        assert.equal(result.latestTerminalStatus, "completed");
        assert.equal(result.resultContextTransferId, resultTransferId);
        const commandIds = yield* Ref.get(acknowledgementCommandIds);
        assert.equal(commandIds.length, 2);
        assert.notEqual(commandIds[0], commandIds[1]);

        const missing = yield* service
          .taskStatus(scope, NodeId.make("node:mcp-ack-missing"))
          .pipe(Effect.flip);
        assert.equal(missing.code, "task_not_found");
        assert.include(missing.message, "No delegated task with id node:mcp-ack-missing");
        assert.include(missing.message, `${taskId} (Merge)`);
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
    }),
  );

  it.effect("reports a restart-cut child as working until its continuation settles", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-restart-parent");
      const childThreadId = ThreadId.make("thread:mcp-restart-child");
      const taskId = NodeId.make("node:mcp-restart-task");
      const cutRunId = RunId.make("run:mcp-restart-child");
      const continuationRunId = RunId.make("run:mcp-restart-continuation");
      const dispatched = yield* Ref.make(0);
      let awaitsRestart = true;
      let readFails = true;
      const parentProjection = {
        thread: { id: parentThreadId },
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "pi",
            model: "gpt-5.6-terra",
            status: "running",
            result: null,
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId, title: "Child" },
        runs: [
          {
            id: cutRunId,
            ordinal: 1,
            status: "cancelled",
            delegatedTaskId: taskId,
            startedAt: DateTime.makeUnsafe("2026-10-03T10:00:00Z"),
            completedAt: DateTime.makeUnsafe("2026-10-03T10:05:00Z"),
          },
          { id: RunId.make("run:mcp-restart-later"), ordinal: 2, status: "running" },
        ],
        contextTransfers: [],
        messages: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        turnItems: [],
      } as unknown as OrchestrationV2ThreadProjection;
      let childRuns = childProjection.runs;
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)(
          withThreadOwnerQueries({
            getThreadRecords: (threadId) =>
              Effect.succeed(
                threadId === parentThreadId
                  ? parentProjection
                  : { ...childProjection, runs: childRuns },
              ),
            delegatedTaskResultPending: () =>
              readFails
                ? Effect.fail(new OrchestratorProjectionError({ threadId: childThreadId }))
                : Effect.succeed(awaitsRestart),
            dispatch: () =>
              Ref.update(dispatched, (count) => count + 1).pipe(Effect.as({} as never)),
          }),
        ),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-restart"),
        requestNamespace: "provider-session:mcp-restart",
        thread: {
          threadId: parentThreadId,
          providerSessionId: "provider-session:mcp-restart",
          providerInstanceId: ProviderInstanceId.make("pi"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const failed = yield* service.taskStatus(scope, taskId).pipe(Effect.flip);
        assert.equal(failed.code, "orchestration_error");
        assert.equal(yield* Ref.get(dispatched), 0);
        readFails = false;
        const held = yield* service.taskStatus(scope, taskId);
        assert.equal(held.status, "running");
        assert.equal(held.workState, "working");
        assert.isNull(held.summary);
        assert.isNull(held.latestTerminalRunId);
        assert.isNull(held.latestTerminalStatus);
        assert.equal(yield* Ref.get(dispatched), 0);

        const continuationRun = {
          id: continuationRunId,
          ordinal: 3,
          status: "running",
          delegatedTaskId: taskId,
          startedAt: DateTime.makeUnsafe("2026-10-03T10:06:00Z"),
          restartContinuationOfRunId: cutRunId,
        } as unknown as (typeof childRuns)[number];
        childRuns = [...childProjection.runs, continuationRun];
        const continuing = yield* service.taskStatus(scope, taskId);
        assert.equal(continuing.status, "running");
        assert.isNull(continuing.latestTerminalRunId);
        assert.isNull(continuing.latestTerminalStatus);

        // A second restart cut the continuation, and its own continuation declined.
        childRuns = [
          ...childProjection.runs,
          {
            ...continuationRun,
            status: "cancelled",
            completedAt: DateTime.makeUnsafe("2026-10-03T10:10:00Z"),
          },
        ];
        awaitsRestart = false;
        const settled = yield* service.taskStatus(scope, taskId);
        assert.equal(settled.status, "cancelled");
        assert.equal(settled.latestTerminalRunId, continuationRunId);
        assert.equal(settled.latestTerminalStatus, "cancelled");
        assert.equal(yield* Ref.get(dispatched), 1);

        // A continuation cancelled before it started leaves the cut run as the result.
        childRuns = [
          ...childProjection.runs,
          { ...continuationRun, status: "cancelled", startedAt: null },
        ];
        const unstarted = yield* service.taskStatus(scope, taskId);
        assert.equal(unstarted.latestTerminalRunId, cutRunId);
        assert.equal(unstarted.latestTerminalStatus, "cancelled");

        // That unstarted continuation was itself continued, so the whole chain is still live.
        childRuns = [
          ...childProjection.runs,
          { ...continuationRun, status: "cancelled", startedAt: null },
          {
            ...continuationRun,
            id: RunId.make("run:mcp-restart-continuation-2"),
            ordinal: 4,
            restartContinuationOfRunId: continuationRunId,
          },
        ];
        const chained = yield* service.taskStatus(scope, taskId);
        assert.isNull(chained.latestTerminalRunId);
        assert.isNull(chained.latestTerminalStatus);
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
    }),
  );

  it.effect("reports a child run the provider has not started yet as starting", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-starting-parent");
      const childThreadId = ThreadId.make("thread:mcp-starting-child");
      const childRunId = RunId.make("run:mcp-starting-child");
      const taskId = NodeId.make("node:mcp-starting-task");
      const parentProjection = {
        thread: { id: parentThreadId },
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "pi",
            model: "gpt-5.6-terra",
            status: "running",
            result: null,
            completionDelivery: null,
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      let providerStarted = false;
      const childProjection = () =>
        ({
          thread: { id: childThreadId, title: "Child task" },
          runs: [
            {
              id: childRunId,
              ordinal: 1,
              status: providerStarted ? "running" : "starting",
              startedAt: providerStarted ? DateTime.makeUnsafe("2026-10-24T10:00:00Z") : null,
              delegatedTaskId: taskId,
            },
          ],
          contextTransfers: [],
          messages: [],
          subagents: [],
          providerThreads: [{ status: "not_loaded", pendingBackgroundTasks: [] }],
          providerTurns: [],
          runtimeRequests: [],
          turnItems: [],
        }) as unknown as OrchestrationV2ThreadProjection;
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)(
          withThreadOwnerQueries({
            getThreadRecords: (threadId) =>
              Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection()),
          }),
        ),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-starting"),
        requestNamespace: "provider-session:mcp-starting",
        thread: {
          threadId: parentThreadId,
          providerSessionId: "provider-session:mcp-starting",
          providerInstanceId: ProviderInstanceId.make("pi"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const waiting = yield* service.taskStatus(scope, taskId);
        assert.equal(waiting.status, "starting");
        assert.equal(waiting.workState, "working");
        assert.equal(waiting.childRunId, childRunId);
        providerStarted = true;
        const started = yield* service.taskStatus(scope, taskId);
        assert.equal(started.status, "running");
        assert.equal(started.workState, "working");
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
    }),
  );

  it.effect("takes a silent run's report only from the same task's earlier runs", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-report-parent");
      const childThreadId = ThreadId.make("thread:mcp-report-child");
      const taskA = NodeId.make("node:mcp-report-task-a");
      const taskB = NodeId.make("node:mcp-report-task-b");
      const silent = "Child task completed without an assistant result.";
      const parentProjection = {
        thread: { id: parentThreadId },
        runs: [],
        contextTransfers: [],
        subagents: [taskA, taskB].map((id) => ({
          id,
          threadId: parentThreadId,
          origin: "app_owned",
          childThreadId,
          driver: "pi",
          model: "gpt-5.6-terra",
          status: "running",
          result: null,
          completionDelivery: null,
        })),
      } as unknown as OrchestrationV2ThreadProjection;
      const run = (ordinal: number, delegatedTaskId: NodeId) => ({
        id: RunId.make(`run:mcp-report-${ordinal}`),
        ordinal,
        status: "completed",
        delegatedTaskId,
        startedAt: DateTime.makeUnsafe(`2026-10-24T10:0${ordinal}:00Z`),
        completedAt: DateTime.makeUnsafe(`2026-10-24T10:0${ordinal}:30Z`),
      });
      const runs = [run(1, taskA), run(2, taskA), run(3, taskB)];
      let reports: ReadonlyArray<readonly [number, string]> = [];
      // The mock ignores run filters, so every report is loaded whichever runs are asked for.
      const childProjection = () =>
        ({
          thread: { id: childThreadId, title: "Child task" },
          runs,
          contextTransfers: [],
          messages: reports.map(([ordinal, text]) => ({
            id: MessageId.make(`message:mcp-report-${ordinal}`),
            runId: runs[ordinal - 1]!.id,
            role: "assistant",
            text,
            createdAt: runs[ordinal - 1]!.completedAt,
            updatedAt: runs[ordinal - 1]!.completedAt,
          })),
          subagents: [],
          providerThreads: [],
          providerTurns: [],
          runtimeRequests: [],
          turnItems: [],
        }) as unknown as OrchestrationV2ThreadProjection;
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)(
          withThreadOwnerQueries({
            getThreadRecords: (threadId) =>
              Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection()),
            delegatedTaskResultPending: () => Effect.succeed(false),
            dispatch: () => Effect.succeed({} as never),
          }),
        ),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-report"),
        requestNamespace: "provider-session:mcp-report",
        thread: {
          threadId: parentThreadId,
          providerSessionId: "provider-session:mcp-report",
          providerInstanceId: ProviderInstanceId.make("pi"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        // Task A reported, then a run queued behind the report ended without text.
        reports = [[1, "REPORT-A"]];
        const reported = yield* service.taskStatus(scope, taskA);
        assert.equal(reported.status, "completed");
        assert.equal(reported.summary, "REPORT-A");
        assert.equal(reported.latestTerminalRunId, runs[2]!.id);
        assert.equal(reported.latestTerminalSummary, silent);
        assert.equal((yield* service.taskStatus(scope, taskB)).summary, silent);

        // A later task's report is not the result of a task that said nothing.
        reports = [[3, "REPORT-B"]];
        const quiet = yield* service.taskStatus(scope, taskA);
        assert.equal(quiet.summary, silent);
        assert.equal(quiet.latestTerminalSummary, "REPORT-B");
        assert.equal((yield* service.taskStatus(scope, taskB)).summary, "REPORT-B");
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
    }),
  );

  it.effect("tells the parent to end its turn only while its task still runs", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-next-parent");
      const childThreadId = ThreadId.make("thread:mcp-next-child");
      const taskId = NodeId.make("node:mcp-next-task");
      let finished = false;
      let firstRun = false;
      let pendingRequest: "live" | "message" | null = null;
      const parentProjection = () =>
        ({
          thread: { id: parentThreadId },
          runs: [],
          contextTransfers: [],
          subagents: [
            {
              id: taskId,
              threadId: parentThreadId,
              origin: "app_owned",
              childThreadId,
              driver: "pi",
              model: "gpt-5.6-terra",
              status: finished ? "completed" : "running",
              result: finished ? "done" : null,
              completionDelivery: { state: "pending" },
            },
          ],
        }) as unknown as OrchestrationV2ThreadProjection;
      const childRun = () => ({
        id: RunId.make("run:mcp-next-child"),
        ordinal: 1,
        status: finished && !firstRun ? ("completed" as const) : ("running" as const),
        // A task's first run is untagged; the child's fork node names the task.
        ...(firstRun ? {} : { delegatedTaskId: taskId }),
      });
      const childProjection = () =>
        ({
          thread: {
            id: childThreadId,
            title: "Child task",
            forkedFrom: { type: "node", nodeId: taskId },
          },
          runs: [childRun()],
          contextTransfers: [],
          messages: [],
          subagents: [],
          providerThreads: [],
          providerTurns: [],
          runtimeRequests:
            pendingRequest === null
              ? []
              : [
                  {
                    kind: "user_input",
                    status: "pending",
                    responseCapability: { type: pendingRequest },
                  },
                ],
          nodes: [],
          turnItems: [],
        }) as unknown as OrchestrationV2ThreadProjection;
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)(
          withThreadOwnerQueries({
            getThreadRecords: (threadId) =>
              Effect.succeed(threadId === parentThreadId ? parentProjection() : childProjection()),
            getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
            getProjectThreadRecords: () => Effect.succeed(childProjection()),
            waitForThread: () =>
              Effect.succeed({
                threadId: childThreadId,
                run: childRun() as unknown as OrchestrationV2ThreadProjection["runs"][number],
                timedOut: !finished || firstRun,
                ...(!finished && pendingRequest !== "live" ? { wakesCaller: true } : {}),
              }),
            dispatch: () => Effect.succeed({} as never),
          }),
        ),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-next"),
        requestNamespace: "provider-session:mcp-next",
        thread: {
          threadId: parentThreadId,
          providerSessionId: "provider-session:mcp-next",
          providerInstanceId: ProviderInstanceId.make("pi"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const running = yield* service.taskStatus(scope, taskId);
        assert.equal(running.status, "running");
        assert.equal(running.next, ORCHESTRATOR_MCP_RUNNING_TASK_NEXT);
        const waiting = yield* service.waitForThread(scope, { threadId: childThreadId });
        assert.isTrue(waiting.timedOut);
        assert.equal(waiting.next, ORCHESTRATOR_MCP_RUNNING_TASK_NEXT);

        // A child waiting on a question or approval needs an answer, not a wake.
        pendingRequest = "live";
        const asking = yield* service.waitForThread(scope, { threadId: childThreadId });
        assert.isTrue(asking.timedOut);
        assert.notProperty(asking, "next");

        // A question answered by message does not stop the child.
        pendingRequest = "message";
        const working = yield* service.waitForThread(scope, { threadId: childThreadId });
        assert.equal(working.next, ORCHESTRATOR_MCP_RUNNING_TASK_NEXT);
        pendingRequest = null;

        firstRun = true;
        const first = yield* service.waitForThread(scope, { threadId: childThreadId });
        assert.equal(first.next, ORCHESTRATOR_MCP_RUNNING_TASK_NEXT);

        // An untagged run after the task has its result is no longer that task.
        finished = true;
        const followUp = yield* service.waitForThread(scope, { threadId: childThreadId });
        assert.isTrue(followUp.timedOut);
        assert.notProperty(followUp, "next");
        firstRun = false;

        const completed = yield* service.taskStatus(scope, taskId);
        assert.equal(completed.status, "completed");
        assert.notProperty(completed, "next");
        const waited = yield* service.waitForThread(scope, { threadId: childThreadId });
        assert.equal(waited.status, "completed");
        assert.notProperty(waited, "next");
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
    }),
  );
});

describe("OrchestratorMcpService provider resolution", () => {
  const parentThreadId = ThreadId.make("thread:mcp-providers-parent");
  const parentRunId = RunId.make("run:mcp-providers-parent");
  const parentNodeId = NodeId.make("node:mcp-providers-root");
  const projectId = ProjectId.make("project:mcp-providers");
  const piInstanceId = ProviderInstanceId.make("pi");

  const scope: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:mcp-providers"),
    requestNamespace: "provider-session:mcp-providers",
    thread: {
      threadId: parentThreadId,
      providerSessionId: "provider-session:mcp-providers",
      providerInstanceId: piInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };

  const parentProjection = (
    subagents: ReadonlyArray<unknown>,
    modelSelection: {
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
      readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }>;
    } = { instanceId: piInstanceId, model: "gpt-5.4" },
  ): OrchestrationV2ThreadProjection =>
    ({
      thread: {
        id: parentThreadId,
        projectId,
        title: "MCP parent",
        createdBy: "user",
        creationSource: "web",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      runs: [
        {
          id: parentRunId,
          ordinal: 1,
          status: "running",
          rootNodeId: parentNodeId,
          providerInstanceId: piInstanceId,
          modelSelection,
        },
      ],
      contextTransfers: [],
      subagents,
    }) as unknown as OrchestrationV2ThreadProjection;

  it.effect(
    "reports the dispatch cause instead of the generic wrapper when interrupting fails",
    () =>
      Effect.gen(function* () {
        const layerDependencies = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)(
            withThreadOwnerQueries({
              getThreadRecords: () => Effect.succeed(parentProjection([])),
              interruptThread: (input) =>
                Effect.fail(
                  new OrchestratorDispatchError({
                    commandId: input.commandId,
                    commandType: "thread.interrupt",
                    cause: new Error("refused by the orchestrator"),
                  }) as never,
                ),
            }),
          ),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([]),
          }),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        );
        const error = yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          return yield* service
            .interruptThread(scope, {
              threadId: parentThreadId,
              clientRequestId: "interrupt-dispatch-cause",
            })
            .pipe(Effect.flip);
        }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
        assert.equal(error.code, "orchestration_error");
        assert.equal(
          error.message,
          `Unable to interrupt thread ${parentThreadId}: refused by the orchestrator`,
        );
      }),
  );

  describe("resolveRuntimeMode", () => {
    const muse = {
      modelSelection: { instanceId: ProviderInstanceId.make("muse"), model: "muse-model" },
      supportedRuntimeModes: ["approval-required", "full-access"] as const,
    };

    it.effect("refuses an explicit mode the target provider does not offer", () =>
      Effect.gen(function* () {
        const error = yield* resolveRuntimeMode("full-access", "auto-accept-edits", muse).pipe(
          Effect.flip,
        );
        assert.equal(error.code, "invalid_request");
        assert.include(error.message, "approval-required, full-access");
      }),
    );

    it.effect("steps an inherited mode down to the broadest one the provider offers", () =>
      Effect.gen(function* () {
        assert.equal(yield* resolveRuntimeMode("full-access", "inherit", muse), "full-access");
        assert.equal(yield* resolveRuntimeMode("auto", undefined, muse), "approval-required");
      }),
    );
  });
});

describe("OrchestratorMcpService thread lookup", () => {
  const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
  const launched = liveThreadShell(ThreadId.make(`mcp:${bareId}`));
  const deletedLaunched = { ...launched, deletedAt: DateTime.makeUnsafe("2026-10-05T00:00:00Z") };
  const client: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:thread-lookup"),
    requestNamespace: "client:thread-lookup",
    thread: undefined,
    client: { sessionId: "thread-lookup", label: "MCP client", access: "full-access" },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
    linkedEnvironments: false,
  };
  const service = (
    shells: ReadonlyArray<OrchestrationV2ThreadShell>,
    sent: Ref.Ref<number>,
    overrides: Partial<ThreadManagementService.ThreadManagementService["Service"]> = {},
  ) =>
    layerOrchestratorService.pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)(
            withThreadOwnerQueries({
              getThreadShell: (threadId) =>
                Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
              getProjectThreadRecords: () => Effect.succeed({} as never),
              sendToThread: () =>
                Ref.update(sent, (count) => count + 1).pipe(Effect.as({} as never)),
              ...overrides,
            }),
          ),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([]),
          }),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        ),
      ),
    );
  const failuresFor = (shells: ReadonlyArray<OrchestrationV2ThreadShell>) =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);
      return yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const read = yield* mcp.readThread(client, { threadId: bareId }).pipe(Effect.flip);
        const send = yield* mcp
          .sendToThread(client, { threadId: bareId, message: "hello" })
          .pipe(Effect.flip);
        const wait = yield* mcp.waitForThread(client, { threadId: bareId }).pipe(Effect.flip);
        return { read, send, wait, sends: yield* Ref.get(sent) };
      }).pipe(Effect.provide(service(shells, sent)));
    });

  it.effect("points a bare uuid at the mcp: thread it belongs to", () =>
    Effect.gen(function* () {
      const { read, send, wait, sends } = yield* failuresFor([launched]);
      for (const error of [read, send, wait]) {
        assert.equal(error.code, "thread_not_found");
        assert.include(error.message, `mcp:${bareId}`);
      }
      assert.equal(sends, 0);
    }),
  );

  it.effect("points a pasted thread link at the thread it names", () =>
    Effect.gen(function* () {
      const delegated = liveThreadShell(ThreadId.make("thread:delegated-task:command%3Amcp%3Aabc"));
      const ref = { environmentId: client.environmentId, threadId: delegated.id };
      const sent = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        for (const link of [
          `t3-thread://v2/${ref.environmentId}/${ref.threadId}`,
          formatThreadLink(ref, "Delegated task"),
          hostedThreadLink(ref, "https://app.t3.codes"),
        ]) {
          const read = yield* mcp
            .readThread(client, { threadId: ThreadId.make(link) })
            .pipe(Effect.flip);
          assert.equal(read.code, "thread_not_found");
          assert.include(read.message, `\`${delegated.id}\``);
          assert.include(read.message, "is a thread link");
          assert.notInclude(read.message, "no longer available");
        }
      }).pipe(Effect.provide(service([delegated], sent)));
    }),
  );

  it.effect("keeps the plain message for an id that matches nothing", () =>
    Effect.gen(function* () {
      const { read, send, wait } = yield* failuresFor([]);
      assert.equal(read.code, "thread_not_found");
      assert.equal(read.message, `Thread ${bareId} is no longer available.`);
      assert.equal(send.code, "thread_not_found");
      assert.equal(send.message, `Thread ${bareId} was not found.`);
      assert.equal(wait.code, "thread_not_found");
      assert.equal(wait.message, send.message);
    }),
  );

  it.effect("does not name an mcp: thread that was deleted", () =>
    Effect.gen(function* () {
      const { read, send, wait } = yield* failuresFor([deletedLaunched]);
      assert.equal(read.message, `Thread ${bareId} is no longer available.`);
      assert.equal(send.message, `Thread ${bareId} was not found.`);
      assert.equal(wait.message, send.message);
    }),
  );

  it.effect("tells an agent steering a finished thread to start a new turn instead", () =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);
      return yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        for (const mode of ["steer", "restart"] as const) {
          const error = yield* mcp
            .sendToThread(client, { threadId: launched.id, message: "hello", mode })
            .pipe(Effect.flip);
          assert.equal(error.code, "thread_not_sendable");
          assert.include(error.message, 'mode: "auto"');
          assert.include(error.message, '"queue"');
        }
      }).pipe(
        Effect.provide(
          service([launched], sent, {
            getProjectThreadRecords: () => Effect.succeed(idleThreadProjection(launched)),
            sendToThread: (input) =>
              Effect.fail(
                new ThreadManagementService.ThreadManagementNoSteerableRunError({
                  threadId: input.threadId,
                  mode: input.mode === "restart" ? "restart" : "steer",
                }),
              ),
          }),
        ),
      );
    }),
  );

  it.effect("records the linked environment's thread that sent a message", () =>
    Effect.gen(function* () {
      const target = liveThreadShell(ThreadId.make("thread:target"));
      const sender = {
        environmentId: EnvironmentId.make("environment:a"),
        threadId: ThreadId.make("thread:orc"),
        title: "orc lead",
      };
      const linked = (senderThread?: typeof sender): McpInvocationScope => ({
        ...client,
        client: {
          sessionId: "link-a",
          label: "A",
          access: "full-access",
          linked: true,
          ...(senderThread === undefined ? {} : { senderThread }),
        },
      });
      const sendAs = (scope: McpInvocationScope) =>
        Effect.gen(function* () {
          const inputs: Array<ThreadManagementService.ThreadManagementSendInput> = [];
          const sent = yield* Ref.make(0);
          yield* Effect.gen(function* () {
            const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
            yield* mcp.sendToThread(scope, { threadId: target.id, message: "hello" });
          }).pipe(
            Effect.provide(
              service([target], sent, {
                getProjectThreadRecords: () => Effect.succeed(idleThreadProjection(target)),
                sendToThread: (input) => {
                  inputs.push(input);
                  return Effect.succeed({
                    run: { id: RunId.make("run:sent"), status: "running" },
                    delivery: "started",
                  } as never);
                },
              }),
            ),
          );
          return inputs[0];
        });

      const fromLink = yield* sendAs(linked(sender));
      assert.deepStrictEqual(fromLink?.linkedSender, sender);
      assert.isUndefined(fromLink?.senderThreadId);
      assert.isUndefined((yield* sendAs(linked()))?.linkedSender);
    }),
  );

  it.effect("rechecks the caller shell on each cross-thread send when no run was projected", () =>
    Effect.gen(function* () {
      const target = liveThreadShell(ThreadId.make("thread:target"));
      const caller = yield* Ref.make(launched);
      const sent = yield* Ref.make(0);
      const scope: McpInvocationScope = {
        ...client,
        client: undefined,
        thread: {
          threadId: launched.id,
          providerSessionId: "provider-session:send-to-other-thread",
          providerInstanceId: launched.providerInstanceId,
        },
      };
      const input = { threadId: target.id, message: "hello" };

      yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const result = yield* mcp.sendToThread(scope, input);
        assert.equal(result.delivery, "started");

        yield* Ref.update(caller, (shell) => ({ ...shell, activeRunId: null }));
        const error = yield* mcp.sendToThread(scope, input).pipe(Effect.flip);
        assert.equal(error.code, "parent_not_active");
        assert.equal(yield* Ref.get(sent), 1);
      }).pipe(
        Effect.provide(
          service([target], sent, {
            getThreadRecords: () => Effect.succeed(idleThreadProjection(launched)),
            getThreadShell: (threadId) =>
              threadId === launched.id ? Ref.get(caller) : Effect.succeed(target),
            getProjectThreadRecords: () => Effect.succeed(idleThreadProjection(target)),
            sendToThread: () =>
              Ref.update(sent, (count) => count + 1).pipe(
                Effect.as({
                  run: { id: RunId.make("run:sent"), status: "running" },
                  delivery: "started",
                } as never),
              ),
          }),
        ),
      );
    }),
  );

  it.effect("refuses waiting without orchestration capability before reading the target", () =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);
      return yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const error = yield* mcp
          .waitForThread({ ...client, capabilities: new Set() }, { threadId: bareId })
          .pipe(Effect.flip);
        assert.equal(error.code, "capability_denied");
      }).pipe(
        Effect.provide(
          service([], sent, {
            getThreadShell: () => Effect.die("Unauthorized target access"),
          }),
        ),
      );
    }),
  );

  it.effect("waits on the caller's own thread without a separate shell lookup", () =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);
      return yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const result = yield* mcp.waitForThread(
          {
            ...client,
            thread: {
              threadId: launched.id,
              providerSessionId: "provider-session:wait-self",
              providerInstanceId: ProviderInstanceId.make("pi"),
            },
          },
          { threadId: launched.id },
        );
        assert.deepEqual(result, {
          threadId: launched.id,
          runId: null,
          status: "idle",
          timedOut: false,
        });
      }).pipe(
        Effect.provide(
          service([], sent, {
            getThreadShell: () => Effect.die("Unexpected shell lookup for the caller"),
            getThreadRecords: () => Effect.succeed(idleThreadProjection(launched)),
            waitForThread: () =>
              Effect.succeed({ threadId: launched.id, run: null, timedOut: false }),
          }),
        ),
      );
    }),
  );
});

describe("OrchestratorMcpService thread list", () => {
  const client: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:thread-list"),
    requestNamespace: "client:thread-list",
    thread: undefined,
    client: { sessionId: "thread-list", label: "MCP client", access: "full-access" },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };
  const shell = (
    id: string,
    projectId: string,
    snoozed: boolean,
    waiting = false,
    pinned = false,
  ) => ({
    ...liveThreadShell(ThreadId.make(id)),
    projectId: ProjectId.make(projectId),
    status: "completed" as const,
    snoozedUntil: snoozed ? DateTime.makeUnsafe("2099-01-01T00:00:00Z") : null,
    pinnedAt: pinned ? DateTime.makeUnsafe("2026-01-01T00:00:00Z") : null,
    blockedOnThreadWait: waiting,
    pendingBackgroundTasks: waiting
      ? [
          {
            taskId: "task-subagent",
            kind: "subagent" as const,
            description: "Review the diff",
            parentTaskId: "task-parent",
            providerInstanceId: ProviderInstanceId.make("pi"),
            childThreadId: ThreadId.make("thread:b-child"),
          },
          { taskId: "task-tests", kind: "command" as const, awaited: true as const },
        ]
      : [],
  });
  const shells = [
    shell("thread:a-snoozed", "project:a", true),
    shell("thread:a-awake", "project:a", false),
    shell("thread:b-snoozed", "project:b", true, true, true),
    {
      ...shell("thread:a-awaiting-command", "project:a", false),
      activityRunStatus: null,
      pendingBackgroundTasks: [
        { taskId: "sleep-600", kind: "command" as const, awaited: true as const },
      ],
    },
    {
      ...shell("thread:c-settled", "project:c", false),
      settledOverride: "settled" as const,
      settledAt: DateTime.makeUnsafe("2026-01-02T00:00:00Z"),
    },
    {
      ...shell("thread:c-awaiting-command", "project:c", false),
      activityRunStatus: null,
      pendingBackgroundTasks: [
        { taskId: "sleep-600", kind: "command" as const, awaited: true as const },
      ],
    },
  ];
  const shellRequests: Array<ReadonlyArray<ThreadId>> = [];
  const service = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)(
          (() => {
            const listProjectThreads = (input: {
              readonly projectId?: ProjectId | undefined;
              readonly includeSubagents: boolean;
            }) =>
              Effect.succeed(
                shells.filter(
                  (thread) => input.projectId === undefined || thread.projectId === input.projectId,
                ),
              );
            const listActiveShellIndex = () =>
              Effect.succeed(
                shells.map((thread) => ({
                  ...thread,
                  mayBeLive: isLiveSubagentShell(thread),
                  hasRemoteTasks: false,
                })),
              );
            const getShellSnapshot = (options?: {
              readonly threadIds?: ReadonlyArray<ThreadId>;
            }) => {
              const threadIds = options?.threadIds ?? shells.map((thread) => thread.id);
              shellRequests.push(threadIds);
              return Effect.succeed({
                threads: shells.filter((thread) => threadIds.includes(thread.id)),
              } as never);
            };
            return {
              listProjectThreads,
              listActiveShellIndex,
              getShellSnapshot,
              listProjectThreadPage: makeThreadListPage({
                listProjectThreads,
                listActiveShellIndex,
                getShellSnapshot,
              }).listProjectThreadPage,
            };
          })(),
        ),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: (id) =>
            shells.some((thread) => thread.projectId === id)
              ? Effect.succeedSome({
                  id,
                  title: id,
                  workspaceRoot: `/projects/${id}`,
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: "2026-10-18T00:00:00.000Z",
                  updatedAt: "2026-10-18T00:00:00.000Z",
                  deletedAt: null,
                })
              : Effect.succeedNone,
        }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      ),
    ),
  );

  it.effect("lists snoozed threads across every project with allProjects", () =>
    Effect.gen(function* () {
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      const listed = yield* mcp.listThreads(client, {
        allProjects: true,
        projectId: ProjectId.make("project:a"),
        snoozed: true,
      });
      assert.equal(listed.projectId, null);
      assert.deepStrictEqual(
        listed.threads.map((thread) => [thread.threadId, thread.projectId]),
        [
          ["thread:a-snoozed", "project:a"],
          ["thread:b-snoozed", "project:b"],
        ],
      );
      assert.deepStrictEqual(
        listed.threads.map((thread) => thread.pinned),
        [false, true],
      );
      assert.deepStrictEqual(
        listed.threads.map((thread) => [thread.blockedOnThreadWait, thread.pendingBackgroundTasks]),
        [
          [false, []],
          [
            true,
            [
              {
                taskId: "task-subagent",
                kind: "subagent",
                description: "Review the diff",
                childThreadId: ThreadId.make("thread:b-child"),
              },
              { taskId: "task-tests", kind: "command", awaited: true },
            ],
          ],
        ],
      );
    }).pipe(Effect.provide(service)),
  );

  it.effect("refuses a projectId that names no project", () =>
    Effect.gen(function* () {
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      const listed = yield* mcp
        .listThreads(client, { projectId: ProjectId.make("project:missing") })
        .pipe(Effect.result);
      if (Result.isSuccess(listed)) {
        assert.fail(`listed threads for a missing project: ${JSON.stringify(listed.success)}`);
      }
      assert.equal(listed.failure.code, "invalid_request");
      assert.include(listed.failure.message, "not found");
    }).pipe(Effect.provide(service)),
  );

  it.effect("counts a thread holding awaited background work as live in the status filter", () =>
    Effect.gen(function* () {
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      const listed = yield* mcp.listThreads(client, {
        projectId: ProjectId.make("project:a"),
        statuses: ["preparing", "queued", "starting", "running", "waiting"],
      });
      assert.deepStrictEqual(
        listed.threads.map((thread) => thread.threadId),
        ["thread:a-awaiting-command"],
      );
    }).pipe(Effect.provide(service)),
  );

  it.effect("skips building shells for settled threads when every status filter is live", () =>
    Effect.gen(function* () {
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      shellRequests.length = 0;
      const listed = yield* mcp.listThreads(client, {
        projectId: ProjectId.make("project:c"),
        statuses: ["preparing", "queued", "starting", "running", "waiting"],
      });
      assert.deepStrictEqual(
        listed.threads.map((thread) => thread.threadId),
        ["thread:c-awaiting-command"],
      );
      assert.notInclude(shellRequests.flat(), ThreadId.make("thread:c-settled"));
    }).pipe(Effect.provide(service)),
  );

  it.effect("builds shells only for the threads on the page", () =>
    Effect.gen(function* () {
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      shellRequests.length = 0;
      const listed = yield* mcp.listThreads(client, {
        projectId: ProjectId.make("project:a"),
        limit: 1,
      });
      assert.deepStrictEqual(
        [listed.threads.map((thread) => thread.threadId), listed.total, listed.nextCursor],
        [["thread:a-snoozed"], 3, 1],
      );
      assert.deepStrictEqual(shellRequests, [[ThreadId.make("thread:a-snoozed")]]);
    }).pipe(Effect.provide(service)),
  );

  it.effect("points a caller outside any thread at allProjects when it omits projectId", () =>
    Effect.gen(function* () {
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      const error = yield* mcp.listThreads(client, {}).pipe(Effect.flip);
      assert.equal(error.code, "target_required");
      assert.include(error.message, "allProjects");
    }).pipe(Effect.provide(service)),
  );
});

describe("OrchestratorMcpService thread stop", () => {
  const driver = ProviderDriverKind.make("pi");
  const instanceId = ProviderInstanceId.make("pi");
  const modelSelection = { instanceId, model: "gpt-5.4" };
  const threadId = ThreadId.make("thread:mcp-stop");
  const client: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:mcp-stop"),
    requestNamespace: "client:mcp-stop",
    thread: undefined,
    client: { sessionId: "mcp-stop", label: "MCP client", access: "full-access" },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };

  // A provider whose turns run until they are interrupted.
  const liveAdapter = (cwd: string): ProviderRuntimeEntry => ({
    instanceId,
    driver,
    continuationKey: `test:instance:${instanceId}`,
    enabled: true,
    getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const events = yield* Queue.unbounded<RuntimeSessionEvent>();
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: modelSelection.model,
            capabilities: PiProviderCapabilitiesV2,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId: appThreadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${appThreadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: `native:${appThreadId}`, strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) => {
            const providerTurnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
            return Queue.offer(events, {
              type: "turn.admitted",
              driver,
              threadId: turn.threadId,
              runId: turn.runId,
              rootNodeId: turn.rootNodeId,
              attemptId: turn.attemptId,
              providerThreadId: turn.providerThread.id,
              providerTurnId,
              turnId: providerTurnId,
              providerTurnOrdinal: turn.providerTurnOrdinal,
              startedAt: now,
              timestamp: now,
              ...(turn.providerThread.nativeThreadRef
                ? { nativeThreadRef: turn.providerThread.nativeThreadRef }
                : {}),
            }).pipe(Effect.asVoid);
          },
          steerTurn: () => Effect.die("unused"),
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  });

  it.effect.each([
    {
      name: "a running turn",
      queued: false,
      stop: { reason: undefined, message: "Stopped by an agent" },
    },
    {
      name: "a running turn with a queued message",
      queued: true,
      stop: { reason: "Make room", message: "Stopped by an agent: Make room" },
    },
  ])("exodus_thread_interrupt stop reports the run it interrupted on $name", ({ queued, stop }) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("mcp-thread-stop");
      const layerAdapters = TestProviderAdapterRegistry.layerFromAdapters([liveAdapter(cwd)]);
      const layerDatabase = SqlitePersistence.layerMemory;
      const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
        { name: "mcp-thread-stop" },
        layerAdapters,
        { databaseLayer: layerDatabase, runEffectWorker: false },
      );
      const layerThreads = ThreadManagementService.layer.pipe(
        Layer.provideMerge(layerOrchestrator),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
      );
      const layerTest = layerOrchestratorService.pipe(
        Layer.provide(ProjectionStore.layer.pipe(Layer.provide(layerDatabase))),
        Layer.provideMerge(layerThreads),
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            layerAdapters,
            ServerSettings.layerTest(),
            Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
            Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
            Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* InternalCommandWrites;
        const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const send = (text: string, type: "start_immediately" | "queue_after_active") =>
          orchestrator({
            type: "message.dispatch",
            commandId: CommandId.make(`send:${text}`),
            threadId,
            messageId: MessageId.make(`message:${text}`),
            text,
            attachments: [],
            dispatchMode: { type },
            createdBy: "user",
            creationSource: "web",
          });
        yield* orchestrator({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:mcp-stop"),
          title: "Stop",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const running = yield* liveCommittedEvents.pipe(
          Stream.filter(
            (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* send("work", "start_immediately");
        yield* worker.drain();
        yield* Fiber.join(running);
        if (queued) yield* send("later", "queue_after_active");
        const before = yield* projectionReads.getThreadProjection(threadId);
        const runningRun = before.runs.find((run) => run.status === "running")!;
        assert.equal(before.runs.filter((run) => run.status === "queued").length, queued ? 1 : 0);
        // A task the thread delegated, running when the thread is stopped.
        const childRunning = yield* liveCommittedEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "provider-turn.updated" &&
              event.threadId !== threadId &&
              event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* (yield* DelegatedTaskRequests)({
          type: "delegated_task.request",
          commandId: CommandId.make("delegate"),
          parentThreadId: threadId,
          parentRunId: runningRun.id,
          parentNodeId: runningRun.rootNodeId!,
          task: "child work",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          completionWake: "always",
          createdBy: "agent",
          creationSource: "mcp",
        });
        yield* worker.drain();
        yield* Fiber.join(childRunning);
        const childThreadId = (yield* projectionReads.getThreadProjection(threadId)).subagents[0]!
          .childThreadId!;

        const stopped = yield* service.interruptThread(client, {
          threadId,
          stop: true,
          clientRequestId: "stop",
          ...(stop.reason === undefined ? {} : { reason: stop.reason }),
        });
        assert.deepEqual(stopped, {
          threadId,
          runId: runningRun.id,
          status: "interrupt_requested",
        });
        // An agent's Stop must not read as the user's, on its thread or a task it delegated.
        const interruptMessages = (id: ThreadId) =>
          projectionReads
            .getThreadProjection(id)
            .pipe(
              Effect.map(({ turnItems }) =>
                turnItems.flatMap((item) =>
                  item.type === "run_interrupt_request" ? [item.message] : [],
                ),
              ),
            );
        assert.deepEqual(yield* interruptMessages(threadId), [stop.message]);
        assert.deepEqual(yield* interruptMessages(childThreadId), [stop.message]);
      }).pipe(Effect.provide(layerTest));
    }),
  );

  it.effect(
    "keeps non-waking children status-only across taskStatus, delegateTask wait, waitForThread, and readThread without upgrading wake or acknowledging deliveries",
    () =>
      Effect.gen(function* () {
        const pId = ProjectId.make("project_mcp_never_unit");
        const instId = ProviderInstanceId.make("pi_mcp_never_unit");
        const dr = ProviderDriverKind.make("pi");
        const pThreadId = ThreadId.make("thread_mcp_never_parent");
        const cThreadId = ThreadId.make("thread_mcp_never_child");
        const wTaskId = NodeId.make("node_mcp_never_task");
        const cRunId = RunId.make("run_mcp_never_child");
        const pRunId = RunId.make("run_mcp_never_parent");
        const reqSessionId = ProviderSessionId.make("session_mcp_never");
        const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");

        const scope: McpInvocationScope = {
          environmentId: EnvironmentId.make("env_mcp_never_unit"),
          requestNamespace: "provider_mcp_never",
          thread: {
            threadId: pThreadId,
            providerSessionId: "provider_mcp_never",
            providerInstanceId: instId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        };

        let taskRecord = {
          id: wTaskId,
          threadId: pThreadId,
          runId: pRunId,
          parentNodeId: NodeId.make("node_parent_root"),
          origin: "app_owned" as const,
          createdBy: "agent" as const,
          driver: dr,
          providerInstanceId: instId,
          providerThreadId: null,
          childThreadId: cThreadId,
          prompt: "Inspect repo",
          title: "Worker",
          model: "gpt-5.4",
          modelSelection: { instanceId: instId, model: "gpt-5.4" },
          completionWake: "never" as const,
          status: "running" as "running" | "completed",
          result: null as string | null,
          startedAt: now,
          completedAt: null as DateTime.DateTime | null,
          updatedAt: now,
        };

        let childRunStatus: "running" | "completed" = "running";
        let childRequests: Array<{
          id: RuntimeRequestId;
          kind: "user_input" | "command";
          nodeId: NodeId;
        }> = [];
        const subscribed = yield* Deferred.make<void>();
        const dispatched: Array<OrchestrationV2ServerCommand> = [];

        const makeParentProj = () =>
          ({
            thread: {
              id: pThreadId,
              projectId: pId,
              title: "Parent",
              createdBy: "user",
              creationSource: "web",
              providerInstanceId: instId,
              modelSelection: { instanceId: instId, model: "gpt-5.4" },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              pullRequests: [],
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: pThreadId,
              },
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              snoozedUntil: null,
              snoozedAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
            runs: [
              {
                id: pRunId,
                threadId: pThreadId,
                ordinal: 1,
                providerInstanceId: instId,
                rootNodeId: NodeId.make("node_parent_root"),
                activeAttemptId: null,
                latestAttemptId: null,
                userMessageId: MessageId.make("msg_parent_u"),
                assistantMessageId: null,
                modelSelection: { instanceId: instId, model: "gpt-5.4" },
                runtimeMode: "full-access",
                interactionMode: "default",
                status: "running",
                failureReason: null,
                requestedAt: now,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
              },
            ],
            subagents: [taskRecord],
            messages: [],
            turnItems: [],
            contextTransfers: [],
            runtimeRequests: [],
            nodes: [],
            providerThreads: [],
            providerTurns: [],
          }) as unknown as OrchestrationV2ThreadProjection;

        const makeChildProj = () =>
          ({
            thread: {
              ...makeParentProj().thread,
              id: cThreadId,
              title: "Worker",
              createdBy: "agent",
              creationSource: "server",
              lineage: {
                parentThreadId: pThreadId,
                relationshipToParent: "subagent",
                rootThreadId: pThreadId,
              },
              forkedFrom: { type: "node", nodeId: wTaskId },
            },
            runs: [
              {
                id: cRunId,
                threadId: cThreadId,
                ordinal: 1,
                rootNodeId: NodeId.make("node_child_root"),
                activeAttemptId: null,
                latestAttemptId: null,
                userMessageId: MessageId.make("msg_child_u"),
                assistantMessageId: MessageId.make("msg_child_a"),
                modelSelection: { instanceId: instId, model: "gpt-5.4" },
                runtimeMode: "full-access",
                interactionMode: "default",
                delegatedTaskId: wTaskId,
                status: childRunStatus,
                failureReason: null,
                requestedAt: now,
                startedAt: now,
                completedAt: childRunStatus === "completed" ? now : null,
                updatedAt: now,
              },
            ],
            subagents: [],
            messages:
              childRunStatus === "completed"
                ? [
                    {
                      id: MessageId.make("msg_child_a"),
                      threadId: cThreadId,
                      runId: cRunId,
                      nodeId: NodeId.make("node_child_root"),
                      role: "assistant",
                      text: "Finished worker result",
                      attachments: [],
                      streaming: false,
                      createdBy: "agent",
                      creationSource: "provider",
                      createdAt: now,
                      updatedAt: now,
                    },
                  ]
                : [],
            turnItems: [],
            contextTransfers: [],
            runtimeRequests: childRequests.map((entry) => ({
              id: entry.id,
              nodeId: entry.nodeId,
              providerTurnId: ProviderTurnId.make("turn_child"),
              nativeRequestRef: null,
              kind: entry.kind,
              status: "pending",
              responseCapability: {
                type: "live",
                providerSessionId: reqSessionId,
                supportsFeedback: false,
              },
              createdAt: now,
              resolvedAt: null,
            })),
            nodes: childRequests.map((entry) => ({
              id: entry.nodeId,
              runId: cRunId,
              providerThreadId: ProviderThreadId.make("pt_child"),
              providerTurnId: ProviderTurnId.make("turn_child"),
              parentNodeId: null,
              nodeKind: "runtime_request",
              status: "running",
              createdAt: now,
              completedAt: null,
            })),
            providerThreads: [],
            providerTurns: [],
          }) as unknown as OrchestrationV2ThreadProjection;

        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)(
          withThreadOwnerQueries(
            {
              getThreadShell: (id) =>
                Effect.succeed(
                  (id === pThreadId ? makeParentProj() : makeChildProj()).thread as never,
                ),
              getProjectThreadRecords: ({ threadId: id }) =>
                Effect.succeed((id === pThreadId ? makeParentProj() : makeChildProj()) as never),
              getThreadRecords: (id) =>
                Effect.succeed((id === pThreadId ? makeParentProj() : makeChildProj()) as never),
              delegatedTaskResultPending: () => Effect.succeed(false),
              hasReceipt: () => Effect.succeed(false),
              getRunCount: () => Effect.succeed(1),
              waitForThread: () =>
                Effect.succeed({ timedOut: true, run: makeChildProj().runs[0] } as never),
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatched.push(command);
                  return { sequence: dispatched.length, storedEvents: [] };
                }),
            },
            {
              latestSequence: () => Effect.succeed(1),
              stream: () =>
                Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.flatMap(() => Stream.never),
                ),
            },
          ),
        );

        const providerEntry = {
          provider: dr,
          driver: dr,
          instanceId: instId,
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "2026-08-01T12:00:00.000Z",
          models: [{ slug: "gpt-5.4", name: "GPT-5.4", supportsReasoning: false }],
        } as never;

        const layerTest = layerOrchestratorService.pipe(
          Layer.provideMerge(layerThreads),
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getTimelinePage: () =>
                  Effect.succeed({
                    items:
                      childRunStatus === "completed"
                        ? [
                            {
                              position: 0,
                              visibility: "visible",
                              sourceThreadId: cThreadId,
                              item: {
                                id: MessageId.make("msg_child_a"),
                                threadId: cThreadId,
                                runId: cRunId,
                                nodeId: NodeId.make("node_child_root"),
                                providerThreadId: null,
                                providerTurnId: null,
                                nativeItemRef: null,
                                parentItemId: null,
                                ordinal: 1,
                                status: "completed",
                                title: null,
                                startedAt: now,
                                completedAt: now,
                                updatedAt: now,
                                type: "assistant_message",
                                messageId: MessageId.make("msg_child_a"),
                                text: "Finished worker result",
                                attachments: [],
                                streaming: false,
                                createdBy: "agent",
                                creationSource: "provider",
                              },
                            },
                          ]
                        : [],
                    totalItems: childRunStatus === "completed" ? 1 : 0,
                  } as never),
                findThreadLineage: (id) =>
                  Effect.succeed({ id, projectId: pId, fork: null } as never),
              }),
              NodeServices.layer,
              NodeCrypto.layer,
              TestProviderAdapterRegistry.layerFromAdapters([
                {
                  instanceId: instId,
                  driver: dr,
                  continuationKey: `test:instance:${instId}`,
                  enabled: true,
                  getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
                } as never,
              ]),
              ServerSettings.layerTest(),
              Layer.mock(ProviderRegistry.ProviderRegistry)({
                getProviders: Effect.succeed([providerEntry]),
                refreshInstance: () => Effect.succeed([providerEntry]),
                refreshWorkspaceSnapshot: () => Effect.succeed([providerEntry]),
              }),
              Layer.mock(ProjectService.ProjectService)({
                getById: () => Effect.succeedNone,
                workspaceScanDirectory: (cwd: string) => Effect.succeed(cwd),
              }),
              Layer.mock(RemoteDelegation.RemoteDelegation)({}),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;

          // 1. Running worker taskStatus omits `next`.
          const runningStatus = yield* service.taskStatus(scope, wTaskId);
          assert.equal(runningStatus.status, "running");
          assert.isUndefined(runningStatus.next);
          assert.isFalse(runningStatus.hasPendingQuestion);
          assert.isNull(runningStatus.pendingApproval);

          // 2. Pending human approval ends wait cleanly with status only (pendingApproval: null, no `next`, no wake-policy upgrade).
          childRequests = [
            {
              id: RuntimeRequestId.make("req_cmd"),
              kind: "command",
              nodeId: NodeId.make("node_req_cmd"),
            },
          ];
          const approvalStatus = yield* service.taskStatus(scope, wTaskId);
          assert.isNull(approvalStatus.pendingApproval);
          assert.isUndefined(approvalStatus.next);

          // 3. Pending human question sets hasPendingQuestion: true without leaking answer body or `next`.
          childRequests = [
            {
              id: RuntimeRequestId.make("req_q"),
              kind: "user_input",
              nodeId: NodeId.make("node_req_q"),
            },
          ];
          const questionStatus = yield* service.taskStatus(scope, wTaskId);
          assert.isTrue(questionStatus.hasPendingQuestion);
          assert.isNull(questionStatus.pendingApproval);
          assert.isUndefined(questionStatus.next);

          const threadWaitResult = yield* service.waitForThread(scope, {
            threadId: cThreadId,
            timeoutMs: 20,
          });
          assert.isTrue(threadWaitResult.timedOut);
          assert.isUndefined(threadWaitResult.next);

          // 5. Terminal taskStatus & readThread never dispatch completion-delivery.acknowledge (no observedByRunId: null).
          childRunStatus = "completed";
          taskRecord = {
            ...taskRecord,
            status: "completed",
            result: "Finished worker result",
            completedAt: now,
          };
          const terminalStatus = yield* service.taskStatus(scope, wTaskId);
          assert.equal(terminalStatus.status, "completed");
          assert.equal(terminalStatus.summary, "Finished worker result");
          yield* service.readThread(scope, { threadId: cThreadId });

          assert.notInclude(
            dispatched.map((cmd) => cmd.type),
            "delegated_task.wake-policy",
          );
          assert.notInclude(
            dispatched.map((cmd) => cmd.type),
            "delegated_task.completion-delivery.acknowledge",
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );

  it.effect(
    "redacts Worker request details in MCP activity and item reads while preserving cancellation",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("mcp-never-real");
        const layerAdapters = TestProviderAdapterRegistry.layerFromAdapters([liveAdapter(cwd)]);
        const layerDatabase = SqlitePersistence.layerMemory;
        const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
          { name: "mcp-never-real" },
          layerAdapters,
          { databaseLayer: layerDatabase, runEffectWorker: false },
        );
        const layerThreads = ThreadManagementService.layer.pipe(
          Layer.provideMerge(layerOrchestrator),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
        );
        const layerTest = layerOrchestratorService.pipe(
          Layer.provide(ProjectionStore.layer.pipe(Layer.provide(layerDatabase))),
          Layer.provideMerge(layerThreads),
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              layerAdapters,
              ServerSettings.layerTest(),
              Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
              Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
              Layer.mock(RemoteDelegation.RemoteDelegation)({}),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* InternalCommandWrites;
          const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const pId = ProjectId.make("project_mcp_never_real");
          const realThreadId = ThreadId.make("thread_mcp_never_real");
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("env_mcp_never_real"),
            requestNamespace: `provider_session_${realThreadId}`,
            thread: {
              threadId: realThreadId,
              providerSessionId: `provider_session_${realThreadId}`,
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 0,
          };

          yield* orchestrator({
            type: "thread.create",
            commandId: CommandId.make("never-real:create"),
            threadId: realThreadId,
            projectId: pId,
            title: "Never Real Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator({
            type: "message.dispatch",
            commandId: CommandId.make("never-real:start"),
            threadId: realThreadId,
            messageId: MessageId.make("never-real:msg"),
            text: "Start",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          const parentBefore = yield* projectionReads.getThreadProjection(realThreadId);
          const runningRun = parentBefore.runs[0]!;
          yield* (yield* DelegatedTaskRequests)({
            type: "delegated_task.request",
            commandId: CommandId.make("never-real:delegate"),
            parentThreadId: realThreadId,
            parentRunId: runningRun.id,
            parentNodeId: runningRun.rootNodeId!,
            task: "worker task",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "settled_only",
            createdBy: "agent",
            creationSource: "mcp",
          });
          yield* worker.drain();
          const parentMid = yield* projectionReads.getThreadProjection(realThreadId);
          const task = { ...parentMid.subagents[0]!, completionWake: "never" as const };
          const sink = yield* EventSink.EventSinkV2;
          const childThreadId = task.childThreadId!;
          const child = yield* projectionReads.getThreadProjection(childThreadId);
          const childRun = child.runs[0]!;
          const now = yield* DateTime.now;
          const requestItem = {
            threadId: childThreadId,
            runId: childRun.id,
            nodeId: null,
            providerThreadId: childRun.providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: child.turnItems.length + 1,
            status: "pending" as const,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
          };
          const questionId = TurnItemId.make("worker-question-item");
          const approvalId = TurnItemId.make("worker-approval-item");
          yield* sink.write({
            events: [
              {
                id: EventId.make("fixture-non-waking-task"),
                type: "subagent.updated",
                threadId: realThreadId,
                occurredAt: now,
                payload: task,
              },
              {
                id: EventId.make("fixture-worker-question"),
                type: "turn-item.updated",
                threadId: childThreadId,
                occurredAt: now,
                payload: {
                  ...requestItem,
                  id: questionId,
                  type: "user_input_request",
                  requestId: RuntimeRequestId.make("hidden-question-request"),
                  title: "Private question title",
                  questions: [
                    {
                      id: "private-question",
                      question: "Private question prompt",
                      header: "Private header",
                      multiSelect: false,
                      required: true,
                      options: [{ label: "Private choice", description: "Private detail" }],
                    },
                  ],
                },
              },
              {
                id: EventId.make("fixture-worker-approval"),
                type: "turn-item.updated",
                threadId: childThreadId,
                occurredAt: now,
                payload: {
                  ...requestItem,
                  id: approvalId,
                  ordinal: requestItem.ordinal + 1,
                  type: "approval_request",
                  requestId: RuntimeRequestId.make("hidden-approval-request"),
                  title: "Private approval title",
                  requestKind: "command",
                  prompt: "Private approval prompt",
                  reason: "Private approval reason",
                },
              },
            ],
          });
          for (const reader of [scope, { ...scope, thread: undefined }]) {
            const activity = yield* service.readThread(reader, {
              threadId: childThreadId,
              view: "activity",
            });
            for (const itemId of [questionId, approvalId]) {
              const item = activity.items.find((candidate) => candidate.itemId === itemId);
              assert.include(item, { status: "pending", title: null, text: null });
              const specific = yield* service.readThread(reader, {
                threadId: childThreadId,
                view: "activity",
                itemId,
              });
              assert.lengthOf(specific.items, 1);
              assert.include(specific.items[0], {
                itemId,
                status: "pending",
                title: null,
                text: null,
              });
              assert.notInclude(JSON.stringify(specific.items), "Private");
              assert.notInclude(JSON.stringify(specific.items), "hidden-");
            }
            assert.notInclude(JSON.stringify(activity.items), "Private");
          }

          const statusBeforeRead = yield* service.taskStatus(scope, task.id);
          assert.isUndefined(statusBeforeRead.next);
          assert.isNull(statusBeforeRead.pendingApproval);

          const terminalStatus = yield* service.taskStatus(scope, task.id);
          assert.equal(terminalStatus.taskId, task.id);
          yield* service.readThread(scope, { threadId: task.childThreadId! });

          const parentAfter = yield* projectionReads.getThreadProjection(realThreadId);
          const updatedTask = parentAfter.subagents[0]!;
          assert.equal(updatedTask.completionWake, "never");
          assert.notEqual(updatedTask.completionDelivery?.state, "acknowledged");
          assert.equal(parentAfter.messages.length, 1);
        }).pipe(Effect.provide(layerTest));
      }),
  );

  it.effect(
    "requireAdvertisedModel validates provider models and emits targeted failure hints",
    () =>
      Effect.gen(function* () {
        const baseProvider: ServerProvider = {
          instanceId: ProviderInstanceId.make("pi-test"),
          driver: ProviderDriverKind.make("pi"),
          displayName: "Pi",
          enabled: true,
          installed: true,
          installedVersion: "1.0.0",
          version: "1.0.0",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-09-13T00:00:00.000Z",
          models: [
            { slug: "gpt-5.4", name: "GPT 5.4", isCustom: false, capabilities: null },
            { slug: "custom/sonnet-4", name: "Sonnet 4", isCustom: true, capabilities: null },
          ],
          updateRequiredModels: [{ slug: "gpt-5.9", minVersion: "2.0.0", name: "GPT 5.9" }],
          slashCommands: [],
          skills: [],
        };

        yield* OrchestratorMcpService.requireAdvertisedModel(baseProvider, "gpt-5.4");
        yield* OrchestratorMcpService.requireAdvertisedModel(
          { ...baseProvider, models: [] },
          "any-model-when-unlisted",
        );

        const unknownResult = yield* Effect.result(
          OrchestratorMcpService.requireAdvertisedModel(baseProvider, "org/sonnet-4"),
        );
        assert.equal(unknownResult._tag, "Failure");
        if (unknownResult._tag === "Failure") {
          assert.equal(unknownResult.failure.code, "model_unavailable");
          assert.include(unknownResult.failure.message, "Did you mean custom/sonnet-4?");
        }

        const outdatedResult = yield* Effect.result(
          OrchestratorMcpService.requireAdvertisedModel(baseProvider, "gpt-5.9"),
        );
        assert.equal(outdatedResult._tag, "Failure");
        if (outdatedResult._tag === "Failure") {
          assert.equal(outdatedResult.failure.code, "model_unavailable");
          assert.include(outdatedResult.failure.message, "v2.0.0 or newer");
          assert.include(outdatedResult.failure.message, "v1.0.0");
        }
      }),
  );
});
