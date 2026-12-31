import * as ProviderMcpCredentialsTestkit from "../../testkit/provider/ProviderMcpCredentials.testkit.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  PositiveInt,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RuntimeRequestId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { ChatAttachmentId, ChatFileAttachment } from "@exodus/contracts/content";
import type {
  ExecutionAppThread,
  ExecutionCheckpointScope,
  ExecutionContextHandoff,
  ExecutionDomainEvent,
  ExecutionNode,
  ExecutionProviderThread,
  ExecutionProviderTurn,
  ExecutionRun,
  ExecutionRunAttempt,
  ExecutionStoredEvent,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import { ServerSettingsError } from "@exodus/contracts/host";
import * as SqlClient from "effect/sql/SqlClient";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { SqlError, classifySqliteError } from "effect/sql/SqlError";

import { toPersistenceSqlError } from "../../../src/platform/sqlite/Errors.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { seedMainBot } from "../../access/session/Authorization.testkit.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as GitTurnCheckpointService from "../../../src/workspace/source-control/git/GitTurnCheckpointService.ts";
import type { PendingExecutionEffect } from "../../../src/execution/outbox/EffectOutbox.ts";
import * as EventSink from "../../../src/execution/commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import {
  ProviderAdapterEventStreamError,
  ProviderAdapterInterruptError,
  ProviderAdapterTurnStartError,
  ProviderAdapterV2Error,
} from "../../../src/execution/policy/runtime/providerRuntimeErrors.ts";
import type { RuntimeSessionEvent } from "../../../src/execution/policy/runtime/providerRuntimeEvents.ts";
import type {
  ProviderAdapterV2InterruptInput,
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2TurnInput,
} from "../../../src/execution/policy/runtime/providerRuntimeTypes.ts";
import { ProviderMcpCredentialPort } from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import { buildToolTurnItem } from "../../../src/execution/commit/runtimeToolItem.ts";
import { runtimeToolIdentity } from "../../../src/execution/provider/runtimeIdentity.ts";
import * as ProviderEventIngestor from "../../../src/execution/commit/ProviderEventIngestor.ts";
import * as PreviewAgentActivity from "../../../src/workspace/preview/session/PreviewAgentActivity.ts";
import * as RunExecutionService from "../../../src/execution/runs/RunExecutionService.ts";
import * as RunFinalizationService from "../../../src/execution/runs/RunFinalizationService.ts";
import * as ThreadCommandExecutor from "../../../src/execution/kernel/ThreadCommandExecutor.ts";
import * as TurnItemPositionStore from "../../../src/execution/kernel/TurnItemPositionStore.ts";

import {
  requestedProviderTurn,
  submitNativeProviderTurn,
} from "../../../src/execution/runs/turn-start/providerTurnSubmission.ts";

const startFixtureRun = (
  service: RunExecutionService.RunExecutionServiceV2["Service"],
  input: Omit<RunExecutionService.RunExecutionServiceV2StartRootRunInput, "session"> & {
    readonly session: ProviderAdapterV2SessionRuntime;
  },
) =>
  service.startRootRun(input, (turn) =>
    submitNativeProviderTurn(input.session, turn, requestedProviderTurn(turn)),
  );

const mockEventSink = (implementation: Partial<EventSink.EventSinkV2["Service"]>) =>
  Layer.mock(EventSink.EventSinkV2)(implementation);

const driver = ProviderDriverKind.make("codex");
const rootAppThread = (id: ThreadId) =>
  ({
    id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  }) as ExecutionAppThread;

const layerTurnItemPositionsTest = Layer.mock(TurnItemPositionStore.TimelinePositions)({
  allocate: () => Effect.succeed(1),
});

const layerRunExecutionTest = RunExecutionService.layer.pipe(
  Layer.provide(ProviderMcpCredentialsTestkit.layer),
  Layer.provide(
    Layer.mergeAll(
      PreviewAgentActivity.layer,
      Layer.mock(GitTurnCheckpointService.GitTurnCheckpointService)({
        captureBaseline: () => Effect.void,
      }),
      layerTurnItemPositionsTest,
      mockEventSink({}),
      IdAllocator.layer,
      ThreadCommandExecutor.layer,
      Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
        ingestNormalized: () => Effect.succeed([]),
      }),
      ServerSettings.layerTest(),
    ),
  ),
);

it.effect("routes shared-runtime events only to their owning root run", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const first: RunExecutionService.ProviderEventRouteIdentity = {
      rootNodeId: NodeId.make("node:shared-runtime:first"),
      threadId: ThreadId.make("thread:shared-runtime:first"),
      runId: RunId.make("run:shared-runtime:first"),
      attemptId: RunAttemptId.make("attempt:shared-runtime:first"),
      providerThreadId: ProviderThreadId.make("provider-thread:shared-runtime:first"),
    };
    const second: RunExecutionService.ProviderEventRouteIdentity = {
      rootNodeId: NodeId.make("node:shared-runtime:second"),
      threadId: ThreadId.make("thread:shared-runtime:second"),
      runId: RunId.make("run:shared-runtime:second"),
      attemptId: RunAttemptId.make("attempt:shared-runtime:second"),
      providerThreadId: ProviderThreadId.make("provider-thread:shared-runtime:second"),
    };
    const firstTurnId = ProviderTurnId.make("provider-turn:shared-runtime:first");
    const turnEvent: RuntimeSessionEvent = {
      type: "turn.admitted",
      driver,
      threadId: first.threadId,
      runId: first.runId,
      rootNodeId: NodeId.make("node:shared-runtime:first"),
      attemptId: first.attemptId,
      providerTurnId: firstTurnId,
      turnId: firstTurnId,
      providerThreadId: first.providerThreadId,
      providerTurnOrdinal: 1,
      startedAt: now,
      timestamp: now,
    };
    const messageEvent: RuntimeSessionEvent = {
      type: "content.updated",
      phase: "completed",
      driver,
      threadId: first.threadId,
      runId: first.runId,
      rootNodeId: NodeId.make("node:shared-runtime:first"),
      providerThreadId: first.providerThreadId,
      providerTurnId: firstTurnId,
      turnId: firstTurnId,
      contentIndex: 0,
      ordinal: PositiveInt.make(1),
      kind: "text",
      text: "first only",
      startedAt: now,
      timestamp: now,
    };
    const terminalEvent: RuntimeSessionEvent = {
      type: "turn.settled",
      origin: "host" as const,
      driver,
      providerThreadId: first.providerThreadId,
      providerTurnId: firstTurnId,
      runOrdinal: 1,
      outcome: "completed",
      failure: null,
      threadDisposition: "reusable",
    };

    const firstInitial = RunExecutionService.makeProviderEventRoutingState({
      identity: first,
      providerTurnId: null,
    });
    const secondInitial = RunExecutionService.makeProviderEventRoutingState({
      identity: second,
      providerTurnId: null,
    });
    const [firstTurnAccepted, firstAfterTurn] = RunExecutionService.routeProviderEvent(
      turnEvent,
      first,
      firstInitial,
    );
    const [secondTurnAccepted, secondAfterTurn] = RunExecutionService.routeProviderEvent(
      turnEvent,
      second,
      secondInitial,
    );

    assert.isTrue(firstTurnAccepted);
    assert.isFalse(secondTurnAccepted);
    assert.isFalse(
      RunExecutionService.routeProviderEvent(
        { ...turnEvent, attemptId: second.attemptId },
        first,
        firstAfterTurn,
      )[0],
    );
    assert.isFalse(
      RunExecutionService.routeProviderEvent(
        { ...turnEvent, providerThreadId: second.providerThreadId },
        first,
        firstAfterTurn,
      )[0],
    );
    const ended = RunExecutionService.routeProviderEvent(terminalEvent, first, firstAfterTurn)[1];
    assert.isFalse(RunExecutionService.routeProviderEvent(turnEvent, first, ended)[0]);
    assert.isTrue(RunExecutionService.routeProviderEvent(messageEvent, first, firstAfterTurn)[0]);
    const compaction = {
      type: "compaction.updated",
      phase: "started",
      driver,
      threadId: first.threadId,
      runId: first.runId,
      rootNodeId: first.rootNodeId,
      providerThreadId: first.providerThreadId,
      providerTurnId: firstTurnId,
      ordinal: 2,
      reason: "manual",
      timestamp: now,
      startedAt: now,
    } satisfies RuntimeSessionEvent;
    // Idle session maintenance has no turn. It must never enter a live run.
    assert.isFalse(RunExecutionService.routeProviderEvent(compaction, first, firstAfterTurn)[0]);
    assert.isTrue(
      RunExecutionService.routeProviderEvent(
        { ...compaction, turnId: firstTurnId },
        first,
        firstAfterTurn,
      )[0],
    );
    assert.isFalse(
      RunExecutionService.routeProviderEvent(messageEvent, second, secondAfterTurn)[0],
    );
    const settled = RunExecutionService.routeProviderEvent(terminalEvent, first, firstAfterTurn)[1];
    for (const state of [firstInitial, settled])
      assert.isFalse(RunExecutionService.routeProviderEvent(messageEvent, first, state)[0]);
    for (const stale of [
      { ...messageEvent, providerTurnId: ProviderTurnId.make("other-attempt") },
      { ...messageEvent, providerThreadId: second.providerThreadId },
    ])
      assert.isFalse(RunExecutionService.routeProviderEvent(stale, first, firstAfterTurn)[0]);
    assert.isFalse(RunExecutionService.routeProviderEvent(terminalEvent, first, settled)[0]);
    assert.isFalse(
      RunExecutionService.routeProviderEvent(
        { ...terminalEvent, providerThreadId: second.providerThreadId },
        first,
        firstAfterTurn,
      )[0],
    );
    assert.isTrue(RunExecutionService.routeProviderEvent(terminalEvent, first, firstAfterTurn)[0]);
    assert.isFalse(
      RunExecutionService.routeProviderEvent(terminalEvent, second, secondAfterTurn)[0],
    );
  }),
);

it("does not route a superseded attempt through a reused provider thread", () => {
  const threadId = ThreadId.make("thread:shared-runtime:restart");
  const providerThreadId = ProviderThreadId.make("provider-thread:shared-runtime:restart");
  const oldAttempt: RunExecutionService.ProviderEventRouteIdentity = {
    rootNodeId: NodeId.make("node:shared-runtime:restart:old"),
    threadId,
    runId: RunId.make("run:shared-runtime:restart"),
    attemptId: RunAttemptId.make("attempt:shared-runtime:restart:old"),
    providerThreadId,
  };
  const newAttempt: RunExecutionService.ProviderEventRouteIdentity = {
    ...oldAttempt,
    attemptId: RunAttemptId.make("attempt:shared-runtime:restart:new"),
  };
  const oldTurnEvent: RuntimeSessionEvent = {
    type: "turn.admitted",
    driver,
    threadId,
    runId: oldAttempt.runId,
    rootNodeId: NodeId.make("node:shared-runtime:restart:old"),
    attemptId: oldAttempt.attemptId,
    providerThreadId,
    providerTurnId: ProviderTurnId.make("provider-turn:shared-runtime:restart:old"),
    turnId: "provider-turn:shared-runtime:restart:old",
    providerTurnOrdinal: 1,
    startedAt: DateTime.makeUnsafe(0),
    timestamp: DateTime.makeUnsafe(0),
  };

  const newState = RunExecutionService.makeProviderEventRoutingState({
    identity: newAttempt,
    providerTurnId: null,
  });
  assert.isFalse(RunExecutionService.routeProviderEvent(oldTurnEvent, newAttempt, newState)[0]);
  const currentTurn = ProviderTurnId.make("provider-turn:shared-runtime:restart:new");
  const active = { ...newState, rootProviderTurnId: currentTurn };
  for (const status of ["running", "completed"] as const) {
    const tool = {
      ...backgroundTurnItemEvent(backgroundScenarioIds("restart"), "command_execution", status, 1),
      threadId,
      runId: newAttempt.runId,
      rootNodeId: newAttempt.rootNodeId,
      providerThreadId,
      turnId: currentTurn,
      providerTurnId: currentTurn,
    };
    assert.isTrue(RunExecutionService.routeProviderEvent(tool, newAttempt, active)[0]);
    for (const stale of [
      { ...tool, turnId: oldTurnEvent.turnId, providerTurnId: oldTurnEvent.providerTurnId },
      { ...tool, turnId: oldTurnEvent.turnId },
      { ...tool, rootNodeId: NodeId.make("another-root") },
      { ...tool, providerThreadId: ProviderThreadId.make("another-provider-thread") },
    ])
      assert.isFalse(RunExecutionService.routeProviderEvent(stale, newAttempt, active)[0]);
  }
});

it("routes only exact same-thread background items inherited from settled runs", () => {
  const threadId = ThreadId.make("thread:inherited-background-routing");
  const otherThreadId = ThreadId.make("thread:inherited-background-routing:other");
  const priorRunId = RunId.make("run:inherited-background-routing:prior");
  const currentRunId = RunId.make("run:inherited-background-routing:current");
  const ids = backgroundScenarioIds("inherited-background-routing");
  const identity: RunExecutionService.ProviderEventRouteIdentity = {
    rootNodeId: NodeId.make("node:inherited-background-routing:current"),
    threadId,
    runId: currentRunId,
    attemptId: RunAttemptId.make("attempt:inherited-background-routing:current"),
    providerThreadId: ProviderThreadId.make("provider-thread:inherited-background-routing:current"),
  };
  const initial = RunExecutionService.makeProviderEventRoutingState({
    identity,
    inheritedBackgroundTurnItems: [{ id: ids.itemId, runId: priorRunId }],
    providerTurnId: null,
  });
  const inheritedRunning = {
    ...backgroundTurnItemEvent(ids, "command_execution", "running", 1),
    threadId,
    runId: priorRunId,
  };
  const inheritedTerminal: RuntimeSessionEvent = {
    ...inheritedRunning,
    type: "tool.completed",
    isError: false,
  };
  for (const event of [inheritedRunning, inheritedTerminal]) {
    const otherTurn = ProviderTurnId.make("another-provider-turn");
    assert.isFalse(
      RunExecutionService.routeProviderEvent(
        { ...event, turnId: otherTurn, providerTurnId: otherTurn },
        identity,
        initial,
      )[0],
    );
    assert.isFalse(
      RunExecutionService.routeProviderEvent(
        { ...event, runId: RunId.make("run:inherited-background-routing:unrelated") },
        identity,
        initial,
      )[0],
    );
    assert.isFalse(
      RunExecutionService.routeProviderEvent(
        { ...event, toolCallId: "unrelated" },
        identity,
        initial,
      )[0],
    );
    assert.isFalse(
      RunExecutionService.routeProviderEvent(
        { ...event, threadId: otherThreadId },
        identity,
        initial,
      )[0],
    );
  }
  const [runningAccepted, afterRunning] = RunExecutionService.routeProviderEvent(
    inheritedRunning,
    identity,
    initial,
  );
  assert.isTrue(runningAccepted);
  const [terminalAccepted, afterTerminal] = RunExecutionService.routeProviderEvent(
    inheritedTerminal,
    identity,
    afterRunning,
  );
  assert.isTrue(terminalAccepted);
  assert.isFalse(
    RunExecutionService.routeProviderEvent(inheritedRunning, identity, afterTerminal)[0],
    "a nonterminal replay must not resurrect an inherited terminal",
  );
  assert.isFalse(
    RunExecutionService.routeProviderEvent(inheritedTerminal, identity, afterTerminal)[0],
    "a terminal replay must not re-enter an inherited item",
  );
});

it("selects only live background items from non-completed settled prior runs", () => {
  const threadId = ThreadId.make("thread:inherited-background-selection");
  const otherThreadId = ThreadId.make("thread:inherited-background-selection:other");
  const currentProviderThreadId = ProviderThreadId.make(
    "provider-thread:inherited-background-selection:current",
  );
  const foreignProviderThreadId = ProviderThreadId.make(
    "provider-thread:inherited-background-selection:foreign-session",
  );
  const interruptedRunId = RunId.make("run:inherited-background-selection:interrupted");
  const failedRunId = RunId.make("run:inherited-background-selection:failed");
  const cancelledRunId = RunId.make("run:inherited-background-selection:cancelled");
  const completedRunId = RunId.make("run:inherited-background-selection:completed");
  const rolledBackRunId = RunId.make("run:inherited-background-selection:rolled-back");
  const currentRunId = RunId.make("run:inherited-background-selection:current");
  const inheritedItemId = TurnItemId.make("turn-item:inherited-background-selection:live");
  const failedItemId = TurnItemId.make("turn-item:inherited-background-selection:failed");
  const cancelledItemId = TurnItemId.make("turn-item:inherited-background-selection:cancelled");
  const makeRun = (
    id: RunId,
    ordinal: number,
    status: ExecutionRun["status"],
    runThreadId = threadId,
  ) =>
    ({
      id,
      threadId: runThreadId,
      ordinal,
      status,
    }) as ExecutionRun;
  const makeItem = (
    id: TurnItemId,
    runId: RunId,
    status: ExecutionTurnItem["status"],
    type: ExecutionTurnItem["type"] = "dynamic_tool",
    itemThreadId = threadId,
    providerThreadId = currentProviderThreadId,
  ) =>
    ({
      id,
      threadId: itemThreadId,
      runId,
      providerThreadId,
      type,
      status,
    }) as ExecutionTurnItem;

  const selected = RunExecutionService.selectInheritedBackgroundTurnItems({
    threadId,
    currentProviderThreadId,
    currentRunOrdinal: 6,
    runs: [
      makeRun(interruptedRunId, 1, "interrupted"),
      makeRun(failedRunId, 2, "failed"),
      makeRun(cancelledRunId, 3, "cancelled"),
      makeRun(completedRunId, 4, "completed"),
      makeRun(rolledBackRunId, 5, "rolled_back"),
      makeRun(currentRunId, 6, "running"),
      makeRun(
        RunId.make("run:inherited-background-selection:other"),
        1,
        "interrupted",
        otherThreadId,
      ),
    ],
    turnItems: [
      makeItem(inheritedItemId, interruptedRunId, "running"),
      makeItem(TurnItemId.make("turn-item:app-owned"), interruptedRunId, "running", "subagent"),
      makeItem(failedItemId, failedRunId, "running"),
      makeItem(cancelledItemId, cancelledRunId, "running"),
      makeItem(
        TurnItemId.make("turn-item:inherited-background-selection:completed-run"),
        completedRunId,
        "running",
      ),
      makeItem(
        TurnItemId.make("turn-item:inherited-background-selection:terminal"),
        interruptedRunId,
        "completed",
      ),
      makeItem(
        TurnItemId.make("turn-item:inherited-background-selection:ordinary"),
        interruptedRunId,
        "running",
        "reasoning",
      ),
      makeItem(
        TurnItemId.make("turn-item:inherited-background-selection:rolled-back"),
        rolledBackRunId,
        "running",
      ),
      makeItem(
        TurnItemId.make("turn-item:inherited-background-selection:other-thread"),
        interruptedRunId,
        "running",
        "dynamic_tool",
        otherThreadId,
      ),
      makeItem(
        TurnItemId.make("turn-item:inherited-background-selection:foreign-provider"),
        interruptedRunId,
        "running",
        "dynamic_tool",
        threadId,
        foreignProviderThreadId,
      ),
    ],
  });

  assert.deepEqual(selected, [
    { id: inheritedItemId, runId: interruptedRunId },
    { id: failedItemId, runId: failedRunId },
    { id: cancelledItemId, runId: cancelledRunId },
  ]);
});

it.effect("rechecks run ownership immediately before calling the provider", () =>
  Effect.gen(function* () {
    const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
    const guardCalls = yield* Ref.make(0);
    const providerStarts = yield* Ref.make(0);
    const threadId = ThreadId.make("thread:run-execution-start-guard");
    const runId = RunId.make("run:run-execution-start-guard");
    const attemptId = RunAttemptId.make("attempt:run-execution-start-guard");
    const providerThreadId = ProviderThreadId.make("provider-thread:run-execution-start-guard");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const providerSessionId = ProviderSessionId.make("session:run-execution-start-guard");
    const rootNodeId = NodeId.make("node:run-execution-start-guard");
    const run = {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId,
    } as ExecutionRun;
    const rootNode = { id: rootNodeId } as ExecutionNode;
    const providerThread = {
      id: providerThreadId,
      driver,
    } as ExecutionProviderThread;
    const attempt = {
      id: attemptId,
      providerTurnId: null,
    } as ExecutionRunAttempt;
    const session = {
      events: Stream.never,
      startTurn: () => Ref.update(providerStarts, (count) => count + 1),
    } as unknown as ProviderAdapterV2SessionRuntime;

    yield* startFixtureRun(runExecution, {
      commandId: CommandId.make("command:run-execution-start-guard"),
      appThread: rootAppThread(threadId),
      providerSessionId,
      session,
      run,
      rootNode,
      checkpointScope: {
        id: CheckpointScopeId.make("checkpoint-scope:run-execution-start-guard"),
      } as ExecutionCheckpointScope,
      providerThread,
      attempt,
      providerTurnOrdinal: 1,
      shouldStartProviderTurn: () =>
        Ref.modify(guardCalls, (calls) => [calls === 0, calls + 1] as const),
      message: {
        messageId: MessageId.make("message:run-execution-start-guard"),
        text: "Do not start after ownership changes.",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
      runtimePolicy: {
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "readOnly",
          access: { type: "fullAccess" },
          networkAccess: false,
        },
      },
    });

    assert.equal(yield* Ref.get(guardCalls), 2);
    assert.equal(yield* Ref.get(providerStarts), 0);
  }).pipe(Effect.provide(layerRunExecutionTest)),
);

it.effect("fails the run when its ownership check cannot be read before calling the provider", () =>
  Effect.gen(function* () {
    const guardCalls = yield* Ref.make(0);
    const providerStarts = yield* Ref.make(0);
    const writes = yield* Ref.make<ReadonlyArray<ExecutionDomainEvent>>([]);
    const threadId = ThreadId.make("thread:run-execution-start-guard-read");
    const runId = RunId.make("run:run-execution-start-guard-read");
    const attemptId = RunAttemptId.make("attempt:run-execution-start-guard-read");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(ProviderMcpCredentialsTestkit.layer),
      Layer.provide(
        Layer.mergeAll(
          PreviewAgentActivity.layer,
          Layer.mock(GitTurnCheckpointService.GitTurnCheckpointService)({
            captureBaseline: () => Effect.void,
          }),
          layerTurnItemPositionsTest,
          mockEventSink({
            writeIfRunCurrent: (input) =>
              Ref.update(writes, (current) => [...current, ...input.events]).pipe(
                Effect.as({ committed: true, storedEvents: [] }),
              ),
          }),
          IdAllocator.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: () => Effect.succeed([]),
          }),
          ServerSettings.layerTest(),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      yield* startFixtureRun(runExecution, {
        commandId: CommandId.make("command:run-execution-start-guard-read"),
        appThread: rootAppThread(threadId),
        providerSessionId: ProviderSessionId.make("session:run-execution-start-guard-read"),
        session: {
          events: Stream.never,
          startTurn: () => Ref.update(providerStarts, (count) => count + 1),
        } as unknown as ProviderAdapterV2SessionRuntime,
        run: { id: runId, threadId, ordinal: 1, providerInstanceId } as ExecutionRun,
        rootNode: {
          id: NodeId.make("node:run-execution-start-guard-read"),
        } as ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make("checkpoint-scope:run-execution-start-guard-read"),
        } as ExecutionCheckpointScope,
        providerThread: {
          id: ProviderThreadId.make("provider-thread:run-execution-start-guard-read"),
          driver,
        } as ExecutionProviderThread,
        attempt: { id: attemptId, providerTurnId: null } as ExecutionRunAttempt,
        providerTurnOrdinal: 1,
        shouldStartProviderTurn: () =>
          Ref.getAndUpdate(guardCalls, (calls) => calls + 1).pipe(
            Effect.flatMap((calls) =>
              calls === 0
                ? Effect.succeed(true)
                : Effect.fail(
                    new ProjectionStore.ProjectionStoreReadError({
                      threadId,
                      cause: "database unavailable",
                    }),
                  ),
            ),
          ),
        shouldFinalizeRun: () =>
          Effect.fail(
            new ProjectionStore.ProjectionStoreReadError({
              threadId,
              cause: "database unavailable",
            }),
          ),
        message: {
          messageId: MessageId.make("message:run-execution-start-guard-read"),
          text: "Start while the store is down.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
    }).pipe(Effect.provide(layerTest));

    assert.equal(yield* Ref.get(guardCalls), 2);
    assert.equal(yield* Ref.get(providerStarts), 0);
    const runUpdate = (yield* Ref.get(writes)).find((event) => event.type === "run.updated");
    assert.equal(
      runUpdate?.type === "run.updated" ? runUpdate.payload.status : undefined,
      "failed",
    );
  }),
);

it.effect("submits compact commands and attached prompts through the same turn admission", () =>
  Effect.gen(function* () {
    const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
    const calls: Array<{ readonly text: string; readonly attachments: ReadonlyArray<unknown> }> =
      [];
    const attachment = ChatFileAttachment.make({
      type: "file",
      id: ChatAttachmentId.make("compact-file-12345678-1234-1234-1234-123456789abc"),
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
    });
    const cases = [
      { text: " /compact ", attachments: [] },
      { text: "  /COMPACT keep details", attachments: [] },
      { text: "/compacted", attachments: [] },
      { text: "/compact", attachments: [attachment] },
      { text: "Continue the work", attachments: [] },
    ];
    for (const [index, testCase] of cases.entries()) {
      const threadId = ThreadId.make(`thread:compact-routing:${index}`);
      const attemptId = RunAttemptId.make(`attempt:compact-routing:${index}`);
      yield* startFixtureRun(runExecution, {
        commandId: CommandId.make(`command:compact-routing:${index}`),
        appThread: rootAppThread(threadId),
        providerSessionId: ProviderSessionId.make(`session:compact-routing:${index}`),
        session: {
          events: Stream.never,
          driver: ProviderDriverKind.make("pi"),
          startTurn: (turn: ProviderAdapterV2TurnInput) =>
            Effect.sync(() => {
              calls.push({ text: turn.message.text, attachments: turn.message.attachments });
            }),
        } as unknown as ProviderAdapterV2SessionRuntime,
        run: {
          id: RunId.make(`run:compact-routing:${index}`),
          threadId,
          ordinal: 1,
          providerInstanceId: ProviderInstanceId.make("codex"),
        } as ExecutionRun,
        rootNode: {
          id: NodeId.make(`node:compact-routing:${index}`),
        } as ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint:compact-routing:${index}`),
        } as ExecutionCheckpointScope,
        providerThread: {
          id: ProviderThreadId.make(`provider-thread:compact-routing:${index}`),
          driver,
        } as ExecutionProviderThread,
        attempt: { id: attemptId, providerTurnId: null } as ExecutionRunAttempt,
        providerTurnOrdinal: 1,
        message: {
          messageId: MessageId.make(`message:compact-routing:${index}`),
          text: testCase.text,
          attachments: testCase.attachments,
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
    }
    assert.deepEqual(
      calls,
      cases.map(({ text, attachments }) => ({ text, attachments })),
    );
  }).pipe(Effect.provide(layerRunExecutionTest)),
);

it.effect("starts the provider when checkpoint baseline capture fails", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:run-execution-baseline-failure");
    const runId = RunId.make("run:run-execution-baseline-failure");
    const attemptId = RunAttemptId.make("attempt:run-execution-baseline-failure");
    const providerThreadId = ProviderThreadId.make(
      "provider-thread:run-execution-baseline-failure",
    );
    const providerInstanceId = ProviderInstanceId.make("codex");
    const providerSessionId = ProviderSessionId.make("session:run-execution-baseline-failure");
    const rootNodeId = NodeId.make("node:run-execution-baseline-failure");
    const checkpointScope = {
      id: CheckpointScopeId.make("checkpoint-scope:run-execution-baseline-failure"),
    } as ExecutionCheckpointScope;
    const providerStarts = yield* Ref.make(0);
    const writes = yield* Ref.make<
      ReadonlyArray<{
        events: ReadonlyArray<ExecutionDomainEvent>;
        effects: ReadonlyArray<PendingExecutionEffect>;
      }>
    >([]);
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(ProviderMcpCredentialsTestkit.layer),
      Layer.provide(
        Layer.mergeAll(
          PreviewAgentActivity.layer,
          Layer.mock(GitTurnCheckpointService.GitTurnCheckpointService)({
            captureBaseline: () =>
              Effect.fail(
                new GitTurnCheckpointService.CheckpointBaselineCaptureError({
                  scopeId: checkpointScope.id,
                  ordinalWithinScope: 0,
                  cause: new Error("VCS process timed out"),
                }),
              ),
          }),
          layerTurnItemPositionsTest,
          mockEventSink({
            writeIfRunCurrent: (input) =>
              Ref.update(writes, (current) => [
                ...current,
                { events: input.events, effects: input.effects ?? [] },
              ]).pipe(Effect.as({ committed: true, storedEvents: [] })),
          }),
          IdAllocator.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: () => Effect.succeed([]),
          }),
          ServerSettings.layerTest(),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      yield* startFixtureRun(runExecution, {
        commandId: CommandId.make("command:run-execution-baseline-failure"),
        appThread: rootAppThread(threadId),
        providerSessionId,
        session: {
          events: Stream.never,
          startTurn: () => Ref.update(providerStarts, (count) => count + 1),
        } as unknown as ProviderAdapterV2SessionRuntime,
        run: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
        } as ExecutionRun,
        rootNode: { id: rootNodeId } as ExecutionNode,
        checkpointScope,
        providerThread: {
          id: providerThreadId,
          driver,
        } as ExecutionProviderThread,
        attempt: {
          id: attemptId,
          providerTurnId: null,
        } as ExecutionRunAttempt,
        providerTurnOrdinal: 1,
        message: {
          messageId: MessageId.make("message:run-execution-baseline-failure"),
          text: "Start the provider without a baseline.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
    }).pipe(Effect.provide(layerTest));

    assert.equal(yield* Ref.get(providerStarts), 1);

    const events = (yield* Ref.get(writes)).flatMap((write) => [...write.events]);
    const failedEvent = events.find(
      (event) =>
        (event.type === "run.updated" ||
          event.type === "run-attempt.updated" ||
          event.type === "node.updated") &&
        event.payload.status === "failed",
    );
    assert.isUndefined(failedEvent);
    const errorItem = events.find(
      (event) => event.type === "turn-item.updated" && event.payload.type === "error",
    );
    assert.isUndefined(errorItem);
  }),
);

it.effect("prompts the provider only after a forked baseline capture finishes", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:run-execution-forked-baseline");
    const runId = RunId.make("run:run-execution-forked-baseline");
    const attemptId = RunAttemptId.make("attempt:run-execution-forked-baseline");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const checkpointScope = {
      id: CheckpointScopeId.make("checkpoint-scope:run-execution-forked-baseline"),
    } as ExecutionCheckpointScope;
    const run = { id: runId, threadId, ordinal: 1, providerInstanceId } as ExecutionRun;
    const order = yield* Ref.make<ReadonlyArray<string>>([]);
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(ProviderMcpCredentialsTestkit.layer),
      Layer.provide(
        Layer.mergeAll(
          PreviewAgentActivity.layer,
          Layer.mock(GitTurnCheckpointService.GitTurnCheckpointService)({
            captureBaseline: () =>
              Effect.sleep("1 second").pipe(
                Effect.andThen(Ref.update(order, (current) => [...current, "baseline"])),
              ),
          }),
          layerTurnItemPositionsTest,
          mockEventSink({}),
          IdAllocator.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: () => Effect.succeed([]),
          }),
          ServerSettings.layerTest(),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      const baseline = yield* runExecution.forkBaseline({
        appThread: rootAppThread(threadId),
        run,
        checkpointScope,
      });
      const started = yield* startFixtureRun(runExecution, {
        commandId: CommandId.make("command:run-execution-forked-baseline"),
        appThread: rootAppThread(threadId),
        providerSessionId: ProviderSessionId.make("session:run-execution-forked-baseline"),
        session: {
          events: Stream.never,
          startTurn: () => Ref.update(order, (current) => [...current, "prompt"]),
        } as unknown as ProviderAdapterV2SessionRuntime,
        run,
        rootNode: {
          id: NodeId.make("node:run-execution-forked-baseline"),
        } as ExecutionNode,
        checkpointScope,
        providerThread: {
          id: ProviderThreadId.make("provider-thread:run-execution-forked-baseline"),
          driver,
        } as ExecutionProviderThread,
        attempt: { id: attemptId, providerTurnId: null } as ExecutionRunAttempt,
        baseline,
        providerTurnOrdinal: 1,
        message: {
          messageId: MessageId.make("message:run-execution-forked-baseline"),
          text: "Wait for the baseline.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(started);
    }).pipe(Effect.provide(layerTest));

    assert.deepEqual(yield* Ref.get(order), ["baseline", "prompt"]);
  }),
);

it.effect.each(["failure", "interruption", "stale-attempt", "start-guard"] as const)(
  "handles %s before the provider turn starts",
  (scenario) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:run-execution-settings-failure");
      const runId = RunId.make("run:run-execution-settings-failure");
      const attemptId = RunAttemptId.make("attempt:run-execution-settings-failure");
      const providerInstanceId = ProviderInstanceId.make("codex");
      const providerSessionId = ProviderSessionId.make("session:run-execution-settings-failure");
      const providerThreadId = ProviderThreadId.make(
        "provider-thread:run-execution-settings-failure",
      );
      const rootNodeId = NodeId.make("node:run-execution-settings-failure");
      const checkpointScope = {
        id: CheckpointScopeId.make("checkpoint-scope:run-execution-settings-failure"),
      } as ExecutionCheckpointScope;
      const providerStarts = yield* Ref.make(0);
      const refreshes = yield* Ref.make(0);
      const guardedWrites = yield* Ref.make(0);
      const writes = yield* Ref.make<ReadonlyArray<ReadonlyArray<ExecutionDomainEvent>>>([]);
      const layerTest = RunExecutionService.layer.pipe(
        Layer.provide(ProviderMcpCredentialsTestkit.layer),
        Layer.provide(
          Layer.mergeAll(
            PreviewAgentActivity.layer,
            Layer.mock(GitTurnCheckpointService.GitTurnCheckpointService)({
              captureBaseline: () =>
                scenario === "start-guard" ? Effect.void : Effect.die("not reached"),
            }),
            layerTurnItemPositionsTest,
            mockEventSink({
              writeIfRunCurrent: (input) =>
                Effect.gen(function* () {
                  assert.equal(input.threadId, threadId);
                  assert.equal(input.runId, runId);
                  assert.equal(input.activeAttemptId, attemptId);
                  assert.equal(input.expectedStatus, "running");
                  yield* Ref.update(guardedWrites, (count) => count + 1);
                  if (scenario === "stale-attempt") {
                    return { committed: false, storedEvents: [] };
                  }
                  yield* Ref.update(writes, (current) => [...current, input.events]);
                  return { committed: true, storedEvents: [] };
                }),
            }),
            IdAllocator.layer,
            ThreadCommandExecutor.layer,
            Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
              ingestNormalized: () => Effect.succeed([]),
            }),
            scenario === "start-guard"
              ? ServerSettings.layerTest()
              : Layer.mock(ServerSettings.ServerSettingsService)({
                  getSettings:
                    scenario === "interruption"
                      ? Effect.interrupt
                      : Effect.fail(
                          new ServerSettingsError({
                            settingsPath: "<test>",
                            operation: "read-file",
                            cause: new Error("settings read failed"),
                          }),
                        ),
                }),
            Layer.succeed(RunFinalizationService.RunFinalizationObserver, {
              refresh: () => Effect.void,
              refreshRepositories: () => Effect.void,
              refreshAfterTurn: () => Ref.update(refreshes, (count) => count + 1),
            }),
          ),
        ),
      );

      const result = yield* Effect.gen(function* () {
        const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
        yield* startFixtureRun(runExecution, {
          commandId: CommandId.make("command:run-execution-settings-failure"),
          appThread: rootAppThread(threadId),
          providerSessionId,
          session: {
            events: Stream.never,
            startTurn: () => Ref.update(providerStarts, (count) => count + 1),
          } as unknown as ProviderAdapterV2SessionRuntime,
          run: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId,
            status: "running",
          } as ExecutionRun,
          rootNode: { id: rootNodeId, status: "running" } as ExecutionNode,
          checkpointScope,
          providerThread: {
            id: providerThreadId,
            driver,
          } as ExecutionProviderThread,
          attempt: {
            id: attemptId,
            providerTurnId: null,
            status: "running",
          } as ExecutionRunAttempt,
          providerTurnOrdinal: 1,
          ...(scenario === "start-guard"
            ? { shouldStartProviderTurn: () => Effect.succeed(false) }
            : {}),
          message: {
            messageId: MessageId.make("message:run-execution-settings-failure"),
            text: "Start after settings fail.",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: process.cwd(),
            approvalPolicy: "never",
            sandboxPolicy: {
              type: "readOnly",
              access: { type: "fullAccess" },
              networkAccess: false,
            },
          },
        });
      }).pipe(Effect.provide(layerTest), Effect.exit);

      assert.equal(yield* Ref.get(providerStarts), 0);
      const events = (yield* Ref.get(writes)).flat();
      if (scenario === "interruption") {
        assert.isTrue(Exit.isFailure(result));
        if (Exit.isFailure(result)) assert.isTrue(Cause.hasInterruptsOnly(result.cause));
        assert.equal(yield* Ref.get(guardedWrites), 0);
        assert.equal(yield* Ref.get(refreshes), 0);
        assert.isEmpty(events);
        return;
      }
      assert.isTrue(Exit.isSuccess(result));
      if (scenario === "start-guard") {
        assert.equal(yield* Ref.get(guardedWrites), 0);
        assert.equal(yield* Ref.get(refreshes), 0);
        assert.isEmpty(events);
        return;
      }
      assert.equal(yield* Ref.get(guardedWrites), 1);
      if (scenario === "stale-attempt") {
        assert.equal(yield* Ref.get(refreshes), 0);
        assert.isEmpty(events);
        return;
      }
      assert.equal(yield* Ref.get(refreshes), 1);
      assert.deepEqual(
        events
          .filter(
            (event) =>
              event.type === "run.updated" ||
              event.type === "run-attempt.updated" ||
              event.type === "node.updated",
          )
          .map((event) => event.payload.status),
        ["failed", "failed", "failed"],
      );
      const errorItem = events.find(
        (event) => event.type === "turn-item.updated" && event.payload.type === "error",
      );
      assert.isDefined(errorItem);
      if (errorItem?.type === "turn-item.updated" && errorItem.payload.type === "error") {
        assert.equal(errorItem.payload.failure.message, "Run preparation failed.");
      }
    }),
);

it.effect("keeps ingesting a failed root's background item when its work continues", () =>
  Effect.gen(function* () {
    const observed = yield* runBackgroundItemScenario(
      "bg-failed-continues",
      (ids) => [
        backgroundTurnItemEvent(ids, "command_execution", "running", 1),
        rootTerminalEvent(ids, "failed"),
        backgroundTurnItemEvent(ids, "command_execution", "completed", 2),
      ],
      { hasPendingBackgroundWorkForThread: () => Effect.succeed(true) },
    );
    assert.deepEqual(observed, ["turn_item:running", "root-finalized", "turn_item:completed"]);
  }),
);

it.effect.each(["interrupted", "failed"] as const)(
  "does not pin ingestion on background items when the root turn is %s",
  (status) =>
    Effect.gen(function* () {
      const observed = yield* runBackgroundItemScenario(`bg-${status}`, (ids) => [
        backgroundTurnItemEvent(ids, "command_execution", "running", 1),
        rootTerminalEvent(ids, status),
        backgroundTurnItemEvent(ids, "command_execution", "completed", 2),
      ]);
      assert.deepEqual(observed, ["turn_item:running", "root-finalized"]);
    }),
);

it.effect("seeds inherited background items before their next update", () =>
  Effect.gen(function* () {
    const key = "inherited-background-seeded";
    const priorRunId = RunId.make(`run:${key}:prior`);
    const observed = yield* runBackgroundItemScenario(
      key,
      (ids) => [
        rootTerminalEvent(ids, "completed"),
        backgroundTurnItemEventForRun(ids, priorRunId, "command_execution", "completed", 1),
      ],
      {
        loadInheritedBackgroundTurnItems: () =>
          Effect.succeed([{ id: backgroundScenarioIds(key).itemId, runId: priorRunId }]),
      },
    );

    assert.deepEqual(observed, ["root-finalized", "turn_item:completed"]);
  }),
);

it.effect("refreshes inherited background items after event subscription", () =>
  Effect.gen(function* () {
    const key = "inherited-background-subscription-refresh";
    const ids = backgroundScenarioIds(key);
    const priorRunId = RunId.make(`run:${key}:prior`);
    const itemStatus = yield* Ref.make<ExecutionTurnItem["status"]>("running");
    const loadInheritedBackgroundTurnItems = () =>
      Ref.get(itemStatus).pipe(
        Effect.map((status) =>
          RunExecutionService.selectInheritedBackgroundTurnItems({
            threadId: ids.threadId,
            currentProviderThreadId: ids.providerThreadId,
            currentRunOrdinal: 2,
            runs: [
              {
                id: priorRunId,
                threadId: ids.threadId,
                ordinal: 1,
                status: "interrupted",
              } as ExecutionRun,
            ],
            turnItems: [
              {
                id: ids.itemId,
                threadId: ids.threadId,
                runId: priorRunId,
                providerThreadId: ids.providerThreadId,
                type: "command_execution",
                status,
              } as ExecutionTurnItem,
            ],
          }),
        ),
      );

    const observed = yield* runBackgroundItemScenario(
      key,
      (scenarioIds) => [rootTerminalEvent(scenarioIds, "completed")],
      {
        keepEventStreamOpen: true,
        loadInheritedBackgroundTurnItems,
        onSubscribe: Ref.set(itemStatus, "completed"),
      },
    );

    assert.deepEqual(yield* loadInheritedBackgroundTurnItems(), []);
    assert.deepEqual(observed, ["root-finalized"]);
  }),
);

it.effect("completes a workspace handoff and releases event ingestion", () =>
  Effect.gen(function* () {
    const { finalEvents, previewActivityEnded } = yield* captureRootRunTermination({
      key: "workspace-handoff",
      shouldFinalizeRun: () => Effect.succeed(true),
      hasWorkspaceMoved: () => Effect.succeed(true),
      events: (ids) =>
        Stream.make(rootTerminalEvent(ids, "interrupted")).pipe(Stream.concat(Stream.never)),
    });
    const statuses = (type: "run.updated" | "run-attempt.updated") =>
      finalEvents.flatMap((event) =>
        (event.type === "run.updated" || event.type === "run-attempt.updated") &&
        event.type === type
          ? [event.payload.status]
          : [],
      );
    assert.deepEqual(statuses("run.updated"), ["waiting"]);
    assert.deepEqual(statuses("run-attempt.updated"), ["completed"]);
    assert.isFalse(
      finalEvents.some(
        (event) =>
          event.type === "turn-item.updated" && event.payload.type === "run_interrupt_result",
      ),
    );
    assert.isTrue(previewActivityEnded);
  }),
);

it.effect("omits interrupt results for a superseded attempt", () =>
  Effect.gen(function* () {
    const { written, observed } = yield* captureRootRunTermination({
      key: "steer-supersede",
      shouldFinalizeRun: () => Effect.succeed(false),
    });
    assert.deepEqual(
      written.map((item) => item.type),
      [],
    );
    assert.deepEqual(observed, []);
  }),
);

it.effect("emits run_interrupt_result when superseded attempt still has a hard-stop request", () =>
  Effect.gen(function* () {
    const { written, observed } = yield* captureRootRunTermination({
      key: "stop-then-steer-supersede",
      shouldFinalizeRun: () => Effect.succeed(false),
      hasUnpairedRunInterruptRequest: () => Effect.succeed(true),
    });
    assert.deepEqual(
      written.map((item) => item.type),
      ["run_interrupt_result"],
    );
    assert.deepEqual(observed, ["pull-requests-refreshed"]);
    const ids = backgroundScenarioIds("stop-then-steer-supersede");
    const expectedRequestId = yield* Effect.gen(function* () {
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      return idAllocator.derive.runSignalTurnItem({
        runId: ids.runId,
        signal: "interrupt-request",
      });
    }).pipe(Effect.provide(IdAllocator.layer));
    assert.equal(written[0]?.parentItemId, expectedRequestId);
  }),
);

it.effect("keeps a Stop that commits while a workspace handoff completes the run", () =>
  Effect.gen(function* () {
    const stopCommitted = yield* Ref.make(false);
    const { written, finalEvents, committedEffects } = yield* captureRootRunTermination({
      key: "stop-races-workspace-handoff",
      shouldFinalizeRun: () => Effect.succeed(true),
      // Stop commits after the handoff is detected and before the terminal write.
      hasWorkspaceMoved: () => Ref.set(stopCommitted, true).pipe(Effect.as(true)),
      // The sink refuses a guarded write once the Stop request is stored.
      beforeTerminalWrite: (request) =>
        Ref.get(stopCommitted).pipe(
          Effect.map((stopped) => !(stopped && request.unlessInterruptRequested !== undefined)),
        ),
    });
    const statuses = (type: ExecutionDomainEvent["type"]) =>
      finalEvents.flatMap((event) =>
        event.type === type ? [(event.payload as { readonly status: string }).status] : [],
      );
    assert.deepEqual(statuses("run.updated"), ["interrupted"]);
    assert.deepEqual(statuses("run-attempt.updated"), ["interrupted"]);
    assert.deepEqual(
      written.map((item) => item.type),
      ["run_interrupt_result"],
    );
    assert.deepEqual(
      committedEffects.map((effect) => effect.request.type),
      ["checkpoint.capture"],
    );
  }),
);

it.effect("does not overwrite Stop when ownership changes after the finalization read", () =>
  Effect.gen(function* () {
    const { written, observed, submittedEffects, committedEffects } =
      yield* captureRootRunTermination({
        key: "stop-wins-finalization-gap",
        shouldFinalizeRun: () => Effect.succeed(true),
        rejectTerminalWrite: true,
      });
    assert.deepEqual(written, []);
    assert.deepEqual(observed, []);
    assert.deepEqual(
      submittedEffects.map((effect) => effect.request.type),
      ["checkpoint.capture"],
    );
    assert.deepEqual(committedEffects, []);
  }),
);

it.effect.each([
  { providerReason: undefined, requestReason: undefined, expected: "Stopped by the provider" },
  {
    providerReason: "preCompact hook (project): Save a checkpoint.",
    requestReason: undefined,
    expected: "preCompact hook (project): Save a checkpoint.",
  },
  {
    providerReason: "preCompact hook (project): Save a checkpoint.",
    requestReason: "Stopped by the user",
    expected: "Stopped by the user",
  },
])(
  "emits run_interrupt_result with $expected when finalizing the active attempt",
  ({ providerReason, requestReason, expected }) =>
    Effect.gen(function* () {
      const { written, observed, committedEffects } = yield* captureRootRunTermination({
        key: "hard-stop",
        shouldFinalizeRun: () => Effect.succeed(true),
        loadRunInterruptReason: () => Effect.succeed(requestReason),
        events: (ids) =>
          Stream.make({ ...rootTerminalEvent(ids, "interrupted"), reason: providerReason }),
      });
      assert.deepEqual(
        written.map((item) => item.type),
        ["run_interrupt_result"],
      );
      assert.deepEqual(observed, ["run:interrupted", "pull-requests-refreshed"]);
      assert.equal(
        written[0]?.type === "run_interrupt_result" ? written[0].message : undefined,
        expected,
      );
      assert.deepEqual(
        committedEffects.map((effect) => effect.request.type),
        ["checkpoint.capture"],
      );
    }),
);

it.effect("keeps a provider's stop reason on a completed run", () =>
  Effect.gen(function* () {
    const reason = "sessionStart hook (user): Plugin guard blocked this session.";
    const { written } = yield* captureRootRunTermination({
      key: "completed-stop-reason",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (ids) => Stream.make({ ...rootTerminalEvent(ids, "completed"), reason }),
    });
    assert.deepEqual(
      written.map((item) => (item.type === "system_notice" ? item.message : item.type)),
      [reason],
    );
  }),
);

it.effect("records a finished run as failed when its ownership check cannot be read", () =>
  Effect.gen(function* () {
    const { observed } = yield* captureRootRunTermination({
      key: "finalize-guard-read-failure",
      shouldFinalizeRun: () =>
        Effect.fail(
          new ProjectionStore.ProjectionStoreReadError({
            threadId: ThreadId.make("thread:finalize-guard-read-failure"),
            cause: "database unavailable",
          }),
        ),
      events: (ids) => Stream.make(rootTerminalEvent(ids, "completed")),
    });
    assert.include(observed, "run:failed");
  }),
);

it.effect("does not refresh pull requests for auxiliary or stale provider terminals", () =>
  Effect.gen(function* () {
    const { observed } = yield* captureRootRunTermination({
      key: "pull-request-refresh:auxiliary",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (ids) =>
        Stream.fromIterable([
          rootTerminalEvent(
            { ...ids, rootProviderTurnId: ProviderTurnId.make("turn:child") },
            "completed",
          ),
          rootTerminalEvent(
            { ...ids, rootProviderTurnId: ProviderTurnId.make("turn:previous") },
            "interrupted",
          ),
          rootTerminalEvent(ids, "cancelled"),
        ]),
    });
    assert.deepEqual(observed, ["run:cancelled", "pull-requests-refreshed"]);
  }),
);

it.effect("refreshes pull requests after a provider stream exits with an error", () =>
  Effect.gen(function* () {
    const { written, observed } = yield* captureRootRunTermination({
      key: "pull-request-refresh:stream-error",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () =>
        Stream.fail(
          new ProviderAdapterEventStreamError({
            driver,
            providerSessionId: ProviderSessionId.make("session:exited"),
            cause: "provider process exited",
          }),
        ),
    });
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    assert.deepEqual(
      written.map((item) => item.type),
      ["error"],
    );
    const error = written.find((item) => item.type === "error");
    assert.include(error?.failure.message ?? "", "provider event stream closed unexpectedly");
  }),
);

it.effect(
  "keeps credentials live during a provider turn and stops touching them after settlement",
  () =>
    Effect.gen(function* () {
      const key = "credential-liveness";
      const { threadId } = backgroundScenarioIds(key);
      const port = yield* ProviderMcpCredentialPort;
      const registry = yield* McpSessionRegistry;
      const credential = yield* port.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      const token = credential.authorizationHeader.slice("Bearer ".length);
      const finishTurn = yield* Deferred.make<void>();
      yield* TestClock.adjust("25 hours");
      assert.isUndefined(yield* registry.resolve(token));

      yield* captureRootRunTermination({
        key,
        shouldFinalizeRun: () => Effect.succeed(true),
        startTurn: () =>
          registry
            .resolve(token)
            .pipe(Effect.map((scope) => assert.equal(scope?.thread.threadId, threadId))),
        events: (ids) =>
          Stream.unwrap(
            Deferred.await(finishTurn).pipe(
              Effect.as(Stream.make(rootTerminalEvent(ids, "completed"))),
            ),
          ),
        afterStart: () =>
          Effect.gen(function* () {
            yield* TestClock.adjust("25 hours");
            assert.equal((yield* registry.resolve(token))?.thread.threadId, threadId);
          }).pipe(Effect.ensuring(Deferred.succeed(finishTurn, undefined))),
      });

      yield* TestClock.adjust("25 hours");
      assert.isUndefined(yield* registry.resolve(token));
    }).pipe(Effect.provide(ProviderMcpCredentialsTestkit.layer)),
);

it.effect("records a provider's input rejection at turn start in the terminal error", () =>
  Effect.gen(function* () {
    const rejection = "goal objective must be at most 4000 characters";
    const { written, observed } = yield* captureRootRunTermination({
      key: "start-failure:input-rejected",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.never,
      afterStart: (closed) => Deferred.succeed(closed, undefined),
      startTurn: (turnInput) =>
        Effect.fail(
          new ProviderAdapterTurnStartError({
            driver,
            threadId: turnInput.threadId,
            providerThreadId: turnInput.providerThread.id,
            runId: turnInput.runId,
            cause: new Error(rejection),
          }),
        ),
    });
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    const error = written.find((item) => item.type === "error");
    assert.include(error?.failure.message ?? "", "The provider could not start this turn");
  }),
);

it.effect("tells the user why /compact failed on a provider without compaction", () =>
  Effect.gen(function* () {
    const { written } = yield* captureRootRunTermination({
      key: "start-failure:compact-unsupported",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.never,
      afterStart: (closed) => Deferred.succeed(closed, undefined),
      messageText: "/compact",
    });
    const error = written.find((item) => item.type === "error");
    assert.include(error?.failure.message ?? "", "does not support /compact");
  }),
);

it.effect.each(["failure", "defect", "interrupt-failure", "ownership-lost"] as const)(
  "stops the live provider and background work before settling an ingestion %s",
  (failureMode) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const backgroundWorkRunning = yield* Ref.make(true);
      const backgroundWorkAtFinalization = yield* Ref.make<boolean | null>(null);
      const now = yield* DateTime.now;
      const interrupts = yield* Ref.make<ReadonlyArray<ProviderAdapterV2InterruptInput>>([]);
      const ids = backgroundScenarioIds(`ingestion:${failureMode}`);
      const { written, observed, finalEvents } = yield* captureRootRunTermination({
        key: `ingestion:${failureMode}`,
        initialProviderTurnId: null,
        rejectTerminalWrite: failureMode === "ownership-lost",
        shouldFinalizeRun: () => Effect.succeed(true),
        startTurn: () =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(stopped))),
        events: () =>
          Stream.unwrap(
            Deferred.await(started).pipe(
              Effect.as(
                Stream.make(
                  rootAdmissionEvent(ids, now),
                  nativeRootSettlement(ids, now, "completed"),
                ),
              ),
            ),
          ),
        ingestNormalized: ({ event }) => {
          if (event.type === "turn.admitted") return Effect.succeed([]);
          const error = new ProviderEventIngestor.ProviderEventPublishError({
            providerSessionId: ProviderSessionId.make(`session:${failureMode}`),
            eventCount: 1,
            cause: toPersistenceSqlError("OrchestrationEventStore.appendAgentEvents:insert")(
              new SqlError({
                reason: classifySqliteError(
                  Object.assign(new Error("unable to open database file"), { errcode: 14 }),
                ),
              }),
            ),
          });
          return failureMode === "defect" ? Effect.die(error) : Effect.fail(error);
        },
        interruptTurn: (input) =>
          Ref.update(interrupts, (current) => [...current, input]).pipe(
            Effect.andThen(
              input.requestRuntimeRestart === true && failureMode !== "interrupt-failure"
                ? Ref.set(backgroundWorkRunning, false)
                : Effect.void,
            ),
            Effect.andThen(Deferred.succeed(stopped, undefined)),
            Effect.andThen(
              failureMode === "interrupt-failure"
                ? Effect.fail(
                    new ProviderAdapterInterruptError({
                      driver,
                      providerThreadId: input.providerThread.id,
                      providerTurnId: input.providerTurnId,
                      cause: "provider already exited",
                    }),
                  )
                : Effect.void,
            ),
          ),
        beforeTerminalWrite: () =>
          Effect.gen(function* () {
            const calls = yield* Ref.get(interrupts);
            assert.equal(calls.length, 1);
            assert.equal(calls[0]?.providerTurnId, ids.rootProviderTurnId);
            assert.equal(calls[0]?.providerThread.id, ids.providerThreadId);
            yield* Ref.set(backgroundWorkAtFinalization, yield* Ref.get(backgroundWorkRunning));
            return true;
          }),
      });
      if (failureMode === "ownership-lost") {
        assert.deepEqual(finalEvents, []);
        assert.deepEqual(observed, []);
      } else {
        assert.equal(
          yield* Ref.get(backgroundWorkAtFinalization),
          failureMode === "interrupt-failure",
        );
        assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
        const error = written.find((item) => item.type === "error");
        assert.include(error?.failure.message ?? "", "(SQLITE_CANTOPEN)");
        const repaired = finalEvents.find((event) => event.type === "provider-turn.updated");
        if (failureMode === "interrupt-failure") {
          assert.isUndefined(repaired);
        } else {
          assert.equal(repaired?.payload.id, ids.rootProviderTurnId);
          assert.equal(repaired?.payload.status, "interrupted");
          assert.isNotNull(repaired?.payload.completedAt);
        }
      }
    }),
);

it.effect.each(["succeeds", "fails"] as const)(
  "keeps the durable root turn recoverable when settlement ingestion fails and interrupt %s",
  (interrupt) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const key = `terminal-ingest:${interrupt}`;
      const ids = backgroundScenarioIds(key);
      const interrupts = yield* Ref.make<ReadonlyArray<ProviderAdapterV2InterruptInput>>([]);
      const durableTurns = yield* Ref.make<ReadonlyMap<ProviderTurnId, ExecutionProviderTurn>>(
        new Map(),
      );
      const persist = (turn: ExecutionProviderTurn) =>
        Ref.update(durableTurns, (current) => new Map(current).set(turn.id, turn));
      const { observed, finalEvents } = yield* captureRootRunTermination({
        key,
        shouldFinalizeRun: () => Effect.succeed(true),
        events: () =>
          Stream.make(rootAdmissionEvent(ids, now), nativeRootSettlement(ids, now, "completed")),
        ingestNormalized: ({ event }) =>
          event.type === "turn.settled"
            ? Effect.fail(
                new ProviderEventIngestor.ProviderEventPublishError({
                  providerSessionId: ProviderSessionId.make(`session:${key}`),
                  eventCount: 1,
                  cause: new Error("SQLITE_FULL: database or disk is full"),
                }),
              )
            : persist(runningRootTurn(ids, now)).pipe(Effect.as([])),
        interruptTurn: (input) =>
          Ref.update(interrupts, (current) => [...current, input]).pipe(
            Effect.andThen(
              interrupt === "fails"
                ? Effect.fail(
                    new ProviderAdapterInterruptError({
                      driver,
                      providerThreadId: input.providerThread.id,
                      providerTurnId: input.providerTurnId,
                      cause: "provider already exited",
                    }),
                  )
                : Effect.void,
            ),
          ),
        beforeTerminalWrite: (request) =>
          Effect.forEach(request.events, (event) =>
            event.type === "provider-turn.updated" ? persist(event.payload) : Effect.void,
          ).pipe(Effect.as(true)),
      });
      const calls = yield* Ref.get(interrupts);
      assert.equal(calls.length, 1);
      assert.isTrue(calls[0]?.requestRuntimeRestart);
      assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
      assert.isTrue(finalEvents.some((event) => event.type === "run.updated"));
      const durable = (yield* Ref.get(durableTurns)).get(ids.rootProviderTurnId);
      assert.equal(durable?.status, interrupt === "fails" ? "running" : "interrupted");
      if (interrupt === "succeeds") assert.isNotNull(durable?.completedAt);
      else assert.isNull(durable?.completedAt);
    }),
);

it.effect("does not interrupt an ended provider when its terminal write fails", () =>
  Effect.gen(function* () {
    const interrupts = yield* Ref.make(0);
    const writes = yield* Ref.make(0);
    const { observed } = yield* captureRootRunTermination({
      key: "terminal-write-failure",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (ids) => Stream.make(rootTerminalEvent(ids, "completed")),
      interruptTurn: () => Ref.update(interrupts, (count) => count + 1),
      beforeTerminalWrite: () =>
        Effect.gen(function* () {
          if ((yield* Ref.updateAndGet(writes, (count) => count + 1)) === 1) {
            return yield* new EventSink.EventSinkWriteError({ eventCount: 1 });
          }
          return true;
        }),
    });
    assert.equal(yield* Ref.get(interrupts), 0);
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
  }),
);

it.effect("ends a running root command when the provider stream fails mid-turn", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const { written, observed } = yield* captureRootRunTermination({
      key: "stream-error-running-command",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (ids) =>
        Stream.make(
          rootAdmissionEvent(ids, now),
          backgroundTurnItemEvent(ids, "command_execution", "running", 1),
        ).pipe(
          Stream.concat(
            Stream.fail(
              new ProviderAdapterEventStreamError({
                driver,
                providerSessionId: ProviderSessionId.make("session:stream-error-running-command"),
                cause: "provider process exited",
              }),
            ),
          ),
        ),
      // The dead process cannot take the interrupt either.
      interruptTurn: (input) =>
        Effect.fail(
          new ProviderAdapterInterruptError({
            driver,
            providerThreadId: input.providerThread.id,
            providerTurnId: input.providerTurnId,
            cause: "provider already exited",
          }),
        ),
    });
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    const ids = backgroundScenarioIds("stream-error-running-command");
    const endedCommand = written.find(
      (item) => item.id === ids.itemId && item.status !== "running",
    );
    assert.isDefined(endedCommand);
  }),
);

it.effect("fails the run when a released session's interrupt exits interrupted", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const key = "released-session-interrupted-interrupt";
    const { observed, finalEvents } = yield* captureRootRunTermination({
      key,
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (ids) =>
        Stream.make(rootAdmissionEvent(ids, now)).pipe(
          Stream.concat(
            Stream.fail(
              new ProviderAdapterEventStreamError({
                driver,
                providerSessionId: ProviderSessionId.make(`session:${key}`),
                raisedByT3: true,
                cause: "Provider sign-in changed.",
              }),
            ),
          ),
        ),
      // An ACP session whose scope is already closing interrupts the join.
      interruptTurn: () => Effect.interrupt,
    });
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    assert.isTrue(finalEvents.some((event) => event.type === "run.updated"));
  }),
);

it.effect("keeps a running root command open when a write fails under a live provider", () =>
  Effect.gen(function* () {
    const key = "write-error-running-command";
    const ids = backgroundScenarioIds(key);
    const secondCallId = `${ids.toolCallId}:second`;
    const { written, observed } = yield* captureRootRunTermination({
      key,
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () =>
        Stream.make(
          backgroundTurnItemEvent(ids, "command_execution", "running", 1),
          backgroundTurnItemEvent(ids, "command_execution", "running", 2, secondCallId),
        ),
      ingestNormalized: ({ event }) =>
        event.type === "tool.started" && event.toolCallId === secondCallId
          ? Effect.fail(
              new ProviderEventIngestor.ProviderEventPublishError({
                providerSessionId: ProviderSessionId.make(`session:${key}`),
                eventCount: 1,
                cause: new Error("SQLITE_FULL: database or disk is full"),
              }),
            )
          : Effect.succeed(committedToolEvents(event)),
    });
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    assert.isUndefined(written.find((item) => item.id === ids.itemId));
  }),
);

it.effect("restores dropped inline handoffs when ingestion fails before the terminal", () =>
  Effect.gen(function* () {
    const key = "dropped-turn-ingest-error";
    const ids = backgroundScenarioIds(key);
    const handoff = { id: `handoff:${key}` } as unknown as ExecutionContextHandoff;
    const { finalEvents } = yield* captureRootRunTermination({
      key,
      shouldFinalizeRun: () => Effect.succeed(true),
      loadDroppedInlineHandoffs: () => Effect.succeed([handoff]),
      events: () => Stream.make({ ...rootTerminalEvent(ids, "failed"), promptDropped: true }),
      ingestNormalized: ({ event }) =>
        event.type === "turn.settled"
          ? Effect.fail(
              new ProviderEventIngestor.ProviderEventPublishError({
                providerSessionId: ProviderSessionId.make(`session:${key}`),
                eventCount: 1,
                cause: new Error("SQLITE_FULL: database or disk is full"),
              }),
            )
          : Effect.succeed([]),
    });
    assert.deepEqual(
      finalEvents.flatMap((event) =>
        event.type === "context-handoff.updated" ? [event.payload.id] : [],
      ),
      [handoff.id],
    );
  }),
);

it.effect("does not interrupt a provider when ingestion fails before the root turn is known", () =>
  Effect.gen(function* () {
    const interrupts = yield* Ref.make(0);
    const { observed } = yield* captureRootRunTermination({
      key: "unknown-turn-stream-error",
      initialProviderTurnId: null,
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () =>
        Stream.fail(
          new ProviderAdapterEventStreamError({
            driver,
            providerSessionId: ProviderSessionId.make("session:unknown-turn"),
            cause: "provider process exited",
          }),
        ),
      interruptTurn: () => Ref.update(interrupts, (count) => count + 1),
    });
    assert.equal(yield* Ref.get(interrupts), 0);
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
  }),
);

it.effect("interrupts a provider turn that starts after Stop settled its attempt", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const key = "turn-after-stop";
    const ids = backgroundScenarioIds(key);
    let failedOwnershipRead = false;
    const stopped = yield* Ref.make(false);
    const accepted = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<ProviderAdapterV2InterruptInput>();
    yield* captureRootRunTermination({
      key,
      initialProviderTurnId: null,
      shouldFinalizeRun: () => Ref.get(stopped).pipe(Effect.map((value) => !value)),
      shouldStartProviderTurn: () =>
        Effect.gen(function* () {
          const settled = yield* Ref.get(stopped);
          if (settled && !failedOwnershipRead) {
            failedOwnershipRead = true;
            return yield* new ProjectionStore.ProjectionStoreReadError({
              threadId: ids.threadId,
              cause: "ownership temporarily unavailable",
            });
          }
          return !settled;
        }),
      // Stop commits while the provider accepts the prompt.
      startTurn: () =>
        Ref.set(stopped, true).pipe(Effect.andThen(Deferred.succeed(accepted, undefined))),
      events: () =>
        Stream.unwrap(
          Deferred.await(accepted).pipe(
            Effect.as(
              Stream.make(rootAdmissionEvent(ids, now)).pipe(
                Stream.concat(
                  Stream.fromEffect(
                    Deferred.await(interrupted).pipe(
                      Effect.as(rootTerminalEvent(ids, "interrupted")),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      interruptTurn: (input) => Deferred.succeed(interrupted, input).pipe(Effect.asVoid),
    });
    const call = yield* Deferred.await(interrupted);
    assert.isTrue(failedOwnershipRead);
    assert.equal(call.providerTurnId, ids.rootProviderTurnId);
    assert.equal(call.providerThread.id, ids.providerThreadId);
  }),
);

// The server browser keeps an agent's tab focused for exactly this span.
it.effect.each(["completed", "failed"] as const)(
  "reports the thread executing until its %s run's event consumer ends",
  (outcome) =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const { previewActivityEnded } = yield* captureRootRunTermination({
        key: `preview-activity:${outcome}`,
        shouldFinalizeRun: () => Effect.succeed(true),
        events: (ids) =>
          Stream.fromEffect(Deferred.await(gate)).pipe(
            Stream.flatMap(() =>
              outcome === "completed"
                ? Stream.make(rootTerminalEvent(ids, "completed"))
                : Stream.fail(
                    new ProviderAdapterEventStreamError({
                      driver,
                      providerSessionId: ProviderSessionId.make("session:exited"),
                      cause: "provider process exited",
                    }),
                  ),
            ),
          ),
        afterStart: () =>
          Effect.gen(function* () {
            const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
            assert.isTrue(
              yield* activity.active(ThreadId.make(`thread:preview-activity:${outcome}`)),
            );
            yield* Deferred.succeed(gate, undefined);
          }),
      });
      assert.isTrue(previewActivityEnded);
    }),
);

// Background commands keep ingestion alive after the root stops holding preview focus.
it.effect("ends preview activity once the root turn finishes beside background work", () =>
  Effect.gen(function* () {
    const key = "preview-activity:background";
    const consumerWaiting = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    yield* captureRootRunTermination({
      key,
      shouldFinalizeRun: () => Effect.succeed(true),
      hasPendingBackgroundWorkForThread: () => Effect.succeed(true),
      events: (ids) =>
        Stream.concat(
          Stream.make(rootTerminalEvent(ids, "completed")),
          Stream.fromEffect(
            Deferred.succeed(consumerWaiting, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
          ).pipe(Stream.drain),
        ),
      afterStart: (closed) =>
        Effect.gen(function* () {
          yield* Deferred.await(consumerWaiting);
          assert.isFalse(yield* Deferred.isDone(closed));
          const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
          assert.isFalse(yield* activity.active(ThreadId.make(`thread:${key}`)));
          yield* Deferred.succeed(release, undefined);
        }),
    });
  }),
);

it.effect.each([true, false])(
  "finalizes a native settlement only after its snapshot commits (committed=%s)",
  (committed) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const { observed } = yield* captureRootRunTermination({
        key: `native-settled:${committed}`,
        shouldFinalizeRun: () => Effect.succeed(true),
        events: (ids) =>
          Stream.make({
            type: "turn.settled",
            origin: "native",
            outcome: "completed",
            failure: null,
            driver,
            providerThreadId: ids.providerThreadId,
            providerTurnId: ids.rootProviderTurnId,
            runOrdinal: 1,
            failureItemOrdinal: 101,
            threadDisposition: "reusable",
            turnId: ids.rootProviderTurnId,
            timestamp: now,
            providerThread: {
              id: ids.providerThreadId,
              driver,
              providerInstanceId: ProviderInstanceId.make("codex"),
              providerSessionId: ProviderSessionId.make(`session:native-settled:${committed}`),
              appThreadId: ids.threadId,
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
            rootNodeId: ids.rootNodeId,
            attemptId: ids.attemptId,
            providerTurnOrdinal: 1,
            startedAt: now,
          } satisfies RuntimeSessionEvent).pipe(Stream.concat(Stream.failCause(Cause.interrupt()))),
        ingestNormalized: ({ event, threadId, runId, nodeId }) => {
          assert.equal(event.type, "turn.settled");
          if (!committed || event.type !== "turn.settled" || event.origin !== "native")
            return Effect.succeed([]);
          return Effect.succeed([
            {
              sequence: 1,
              commandId: null,
              event: {
                id: EventId.make("native-settled:committed"),
                type: "provider-turn.updated",
                threadId,
                ...(runId === undefined ? {} : { runId }),
                ...(nodeId === undefined ? {} : { nodeId }),
                providerInstanceId: ProviderInstanceId.make("codex"),
                occurredAt: now,
                payload: {
                  ...runningRootTurn(backgroundScenarioIds(`native-settled:${committed}`), now),
                  status: event.outcome,
                  completedAt: now,
                },
              },
            } satisfies ExecutionStoredEvent,
          ]);
        },
      });
      assert.deepEqual(observed, committed ? ["run:waiting", "pull-requests-refreshed"] : []);
    }),
);

it.effect("fails the run when its event stream ends without a root terminal", () =>
  Effect.gen(function* () {
    const { observed, finalEvents } = yield* captureRootRunTermination({
      key: "stream-end-without-terminal",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.empty,
    });
    assert.deepEqual(observed, ["run:failed", "pull-requests-refreshed"]);
    assert.equal(
      finalEvents.find((event) => event.type === "provider-thread.updated")?.payload.status,
      "idle",
    );
  }),
);

it.effect("leaves the run to restart recovery when shutdown interrupts its event stream", () =>
  Effect.gen(function* () {
    const { written, observed } = yield* captureRootRunTermination({
      key: "stream-end:shutdown",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: () => Stream.failCause(Cause.interrupt()),
    });
    assert.deepEqual(written, []);
    assert.deepEqual(observed, []);
  }),
);

it.effect("keeps completed runs completed when pull request refresh fails", () =>
  Effect.gen(function* () {
    const { observed } = yield* captureRootRunTermination({
      key: "pull-request-refresh:refresh-failure",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (ids) => Stream.make(rootTerminalEvent(ids, "completed")),
      refreshAfterTurn: Effect.die("refresh failed"),
    });
    assert.deepEqual(observed, ["run:waiting", "pull-requests-refreshed"]);
  }),
);

it.effect("skips post-turn pull request refresh for projectless managed scratch sessions", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const scratchRoot = `${config.baseDir}/scratch`;
    const scratchProjectId = ProjectId.make("project:scratch-execution");
    const ids = backgroundScenarioIds("scratch-pr-skip");
    yield* sql`
      INSERT INTO exodus_projects (
        project_id, title, workspace_root, has_custom_title, auto_pull,
        scripts_json, tracked_folders_json, created_at, updated_at
      ) VALUES (
        ${scratchProjectId}, 'Scratch', ${scratchRoot}, 0, 0,
        '[]', '[]', '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'
      )
    `;
    yield* seedMainBot();
    yield* sql`
      UPDATE exodus_execution_bindings
      SET thread_id = ${ids.threadId}, project_id = NULL
    `;
    const { observed } = yield* captureRootRunTermination({
      key: "scratch-pr-skip",
      shouldFinalizeRun: () => Effect.succeed(true),
      events: (eventIds) => Stream.make(rootTerminalEvent(eventIds, "completed")),
      refreshAfterTurn: Effect.die("post-turn PR refresh must not run for projectless session"),
    });
    assert.deepEqual(observed, ["run:waiting"]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-run-execution-scratch-" }).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
        ProjectStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
        NodeServices.layer,
        NodeCrypto.layer,
      ),
    ),
  ),
);

function captureRootRunTermination(input: {
  readonly key: string;
  readonly shouldFinalizeRun: () => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
  readonly rejectTerminalWrite?: boolean;
  readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean, never>;
  readonly hasWorkspaceMoved?: () => Effect.Effect<boolean, never>;
  readonly loadRunInterruptReason?: () => Effect.Effect<string | undefined, never>;
  readonly loadDroppedInlineHandoffs?: RunExecutionService.RunExecutionServiceV2StartRootRunInput["loadDroppedInlineHandoffs"];
  readonly hasPendingBackgroundWorkForThread?: ProviderAdapterV2SessionRuntime["hasPendingBackgroundWorkForThread"];
  readonly events?: (
    ids: BackgroundScenarioIds,
  ) => Stream.Stream<RuntimeSessionEvent, ProviderAdapterV2Error>;
  readonly startTurn?: ProviderAdapterV2SessionRuntime["startTurn"];
  readonly interruptTurn?: ProviderAdapterV2SessionRuntime["interruptTurn"];
  readonly messageText?: string;
  readonly initialProviderTurnId?: ProviderTurnId | null;
  readonly onStartFailure?: (
    error: RunExecutionService.RunExecutionServiceV2Error,
  ) => Effect.Effect<void>;
  readonly refreshAfterTurn?: Effect.Effect<void>;
  readonly onSubscriptionClose?: Effect.Effect<void>;
  readonly shouldStartProviderTurn?: RunExecutionService.RunExecutionServiceV2StartRootRunInput["shouldStartProviderTurn"];
  readonly ingestNormalized?: ProviderEventIngestor.ProviderEventIngestorV2["Service"]["ingestNormalized"];
  readonly beforeTerminalWrite?: (
    request: Parameters<EventSink.EventSinkV2["Service"]["writeIfRunCurrent"]>[0],
  ) => Effect.Effect<boolean, EventSink.EventSinkV2Error>;
  readonly afterStart?: (
    closed: Deferred.Deferred<void>,
  ) => Effect.Effect<void, never, PreviewAgentActivity.PreviewAgentActivity>;
}) {
  return Effect.gen(function* () {
    const ids = backgroundScenarioIds(input.key);
    // The rows the provider's events stored, which the run reads back when its runtime is lost.
    const stored = {
      turnItems: new Map<string, ExecutionTurnItem>(),
    };
    const store = (events: ReadonlyArray<ExecutionStoredEvent>) =>
      Effect.sync(() => {
        for (const { event } of events) {
          if (event.type === "turn-item.updated")
            stored.turnItems.set(event.payload.id, event.payload);
        }
      });
    const loadUnsettledWork = (threadId: ThreadId) =>
      Effect.sync(() => ({
        turnItems: [...stored.turnItems.values()].filter((row) => row.threadId === threadId),
      }));
    const providerInstanceId = ProviderInstanceId.make("codex");
    const writtenItems = yield* Ref.make<ReadonlyArray<ExecutionTurnItem>>([]);
    const finalEvents = yield* Ref.make<ReadonlyArray<ExecutionDomainEvent>>([]);
    const observed = yield* Ref.make<ReadonlyArray<string>>([]);
    const submittedEffects = yield* Ref.make<ReadonlyArray<PendingExecutionEffect>>([]);
    const committedEffects = yield* Ref.make<ReadonlyArray<PendingExecutionEffect>>([]);
    const ingestionDone = yield* Deferred.make<void>();
    const captureTurnItem = (payload: ExecutionTurnItem) =>
      Ref.update(writtenItems, (current) => [...current, payload]);
    const captureFinalEvents = (events: ReadonlyArray<ExecutionDomainEvent>) =>
      Effect.gen(function* () {
        yield* Ref.update(finalEvents, (current) => [...current, ...events]);
        for (const event of events) {
          if (event.type === "turn-item.updated") {
            yield* captureTurnItem(event.payload);
          }
          if (event.type === "run.updated") {
            yield* Ref.update(observed, (current) => [...current, `run:${event.payload.status}`]);
          }
        }
      });
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(ProviderMcpCredentialsTestkit.layer),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(GitTurnCheckpointService.GitTurnCheckpointService)({
            captureBaseline: () => Effect.void,
          }),
          layerTurnItemPositionsTest,
          mockEventSink({
            write: (payload) =>
              Effect.gen(function* () {
                for (const event of payload.events) {
                  if (event.type === "turn-item.updated") {
                    yield* captureTurnItem(event.payload);
                  }
                }
                return [];
              }),
            writeWithEffects: (payload) =>
              Effect.gen(function* () {
                yield* Ref.update(submittedEffects, (current) => [...current, ...payload.effects]);
                yield* Ref.update(committedEffects, (current) => [...current, ...payload.effects]);
                yield* captureFinalEvents(payload.events);
                return [];
              }),
            writeIfRunCurrent: (payload) =>
              Effect.gen(function* () {
                const effects = payload.effects ?? [];
                yield* Ref.update(submittedEffects, (current) => [...current, ...effects]);
                if (
                  input.rejectTerminalWrite === true ||
                  (input.beforeTerminalWrite !== undefined &&
                    !(yield* input.beforeTerminalWrite(payload)))
                ) {
                  return { committed: false, storedEvents: [] };
                }
                yield* Ref.update(committedEffects, (current) => [...current, ...effects]);
                yield* captureFinalEvents(payload.events);
                return { committed: true, storedEvents: [] };
              }),
            // Committed only against the row that was read, as the real conditional writes are.
            writeIfTurnItemUnchanged: (payload) =>
              stored.turnItems.get(payload.expected.id) === payload.expected
                ? captureFinalEvents(payload.events).pipe(
                    Effect.as({ committed: true, storedEvents: [] }),
                  )
                : Effect.succeed({ committed: false, storedEvents: [] }),
          }),
          IdAllocator.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: (request) =>
              Effect.gen(function* () {
                const result = yield* (
                  input.ingestNormalized?.(request) ??
                    Effect.succeed(committedToolEvents(request.event))
                );
                yield* store(result);
                if (request.event.type !== "turn.admitted") return result;
                const event = request.event;
                return [
                  {
                    event: {
                      id: EventId.make(`event:${event.providerTurnId}:admitted`),
                      type: "provider-turn.updated",
                      threadId: event.threadId,
                      runId: event.runId,
                      nodeId: event.rootNodeId,
                      occurredAt: event.timestamp,
                      payload: runningRootTurn(ids, event.startedAt),
                    },
                    sequence: 1,
                    commandId: null,
                  },
                ] satisfies ReadonlyArray<ExecutionStoredEvent>;
              }),
          }),
          ServerSettings.layerTest(),
          Layer.succeed(RunFinalizationService.RunFinalizationObserver, {
            refresh: () => Effect.void,
            refreshRepositories: () => Effect.void,
            refreshAfterTurn: () =>
              Ref.update(observed, (current) => [...current, "pull-requests-refreshed"]).pipe(
                Effect.andThen(input.refreshAfterTurn ?? Effect.void),
              ),
          }),
        ),
      ),
      Layer.provideMerge(PreviewAgentActivity.layer),
    );

    const previewActivityEnded = yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      const start = startFixtureRun(runExecution, {
        commandId: CommandId.make(`command:${input.key}`),
        appThread: rootAppThread(ids.threadId),
        providerSessionId: ProviderSessionId.make(`session:${input.key}`),
        session: {
          driver,
          events: Stream.empty,
          subscribeEvents: Effect.succeed({
            events:
              input.events?.(ids) ??
              Stream.fromIterable([
                rootTerminalEvent(ids, "interrupted"),
              ] satisfies ReadonlyArray<RuntimeSessionEvent>),
            close: Deferred.succeed(ingestionDone, undefined).pipe(
              Effect.andThen(input.onSubscriptionClose ?? Effect.void),
            ),
          }),
          startTurn: input.startTurn ?? (() => Effect.void),
          interruptTurn: input.interruptTurn ?? (() => Effect.void),
          hasPendingBackgroundWorkForThread: input.hasPendingBackgroundWorkForThread,
        } as unknown as ProviderAdapterV2SessionRuntime,
        run: {
          id: ids.runId,
          threadId: ids.threadId,
          ordinal: 1,
          providerInstanceId,
        } as ExecutionRun,
        rootNode: {
          id: ids.rootNodeId,
          providerTurnId: ids.rootProviderTurnId,
        } as ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint-scope:${input.key}`),
        } as ExecutionCheckpointScope,
        providerThread: {
          id: ids.providerThreadId,
          driver,
        } as ExecutionProviderThread,
        attempt: {
          id: ids.attemptId,
          providerTurnId:
            input.initialProviderTurnId === undefined
              ? ids.rootProviderTurnId
              : input.initialProviderTurnId,
        } as ExecutionRunAttempt,
        providerTurnOrdinal: 1,
        shouldFinalizeRun: input.shouldFinalizeRun,
        loadUnsettledWork,
        ...(input.loadRunInterruptReason === undefined
          ? {}
          : { loadRunInterruptReason: input.loadRunInterruptReason }),
        ...(input.shouldStartProviderTurn === undefined
          ? {}
          : { shouldStartProviderTurn: input.shouldStartProviderTurn }),
        ...(input.hasUnpairedRunInterruptRequest === undefined
          ? {}
          : {
              hasUnpairedRunInterruptRequest: input.hasUnpairedRunInterruptRequest,
            }),
        ...(input.hasWorkspaceMoved === undefined
          ? {}
          : { hasWorkspaceMoved: input.hasWorkspaceMoved }),
        ...(input.loadDroppedInlineHandoffs === undefined
          ? {}
          : { loadDroppedInlineHandoffs: input.loadDroppedInlineHandoffs }),
        message: {
          messageId: MessageId.make(`message:${input.key}`),
          text: input.messageText ?? "interrupt projection",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
      yield* start.pipe(
        Effect.catch((error) => input.onStartFailure?.(error) ?? Effect.fail(error)),
      );
      yield* input.afterStart?.(ingestionDone) ?? Effect.void;
      yield* Deferred.await(ingestionDone);
      const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
      return !(yield* activity.active(ids.threadId));
    }).pipe(Effect.provide(layerTest));

    return {
      previewActivityEnded,
      written: yield* Ref.get(writtenItems),
      finalEvents: yield* Ref.get(finalEvents),
      observed: yield* Ref.get(observed),
      submittedEffects: yield* Ref.get(submittedEffects),
      committedEffects: yield* Ref.get(committedEffects),
    };
  });
}

interface BackgroundScenarioIds {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly providerThreadId: ProviderThreadId;
  readonly rootProviderTurnId: ProviderTurnId;
  readonly rootNodeId: NodeId;
  readonly itemId: TurnItemId;
  readonly toolCallId: string;
}

function backgroundScenarioIds(key: string): BackgroundScenarioIds {
  const rootProviderTurnId = ProviderTurnId.make(`provider-turn:${key}`);
  return {
    threadId: ThreadId.make(`thread:${key}`),
    runId: RunId.make(`run:${key}`),
    attemptId: RunAttemptId.make(`attempt:${key}`),
    providerThreadId: ProviderThreadId.make(`provider-thread:${key}`),
    rootProviderTurnId,
    rootNodeId: NodeId.make(`node:${key}`),
    toolCallId: key,
    itemId: runtimeToolIdentity({
      driver: ProviderDriverKind.make("pi"),
      providerTurnId: rootProviderTurnId,
      toolCallId: key,
    }).itemId,
  };
}

function backgroundTurnItemEvent(
  ids: BackgroundScenarioIds,
  type: "command_execution" | "dynamic_tool",
  status: "running" | "completed",
  ordinal: number,
  toolCallId = ids.toolCallId,
): Extract<RuntimeSessionEvent, { type: "tool.started" | "tool.completed" }> {
  const now = DateTime.makeUnsafe("2026-07-21T12:00:00.000Z");
  const owner = {
    driver: ProviderDriverKind.make("pi"),
    threadId: ids.threadId,
    runId: ids.runId,
    rootNodeId: ids.rootNodeId,
    providerThreadId: ids.providerThreadId,
    providerTurnId: ids.rootProviderTurnId,
    turnId: ids.rootProviderTurnId,
    ordinal: PositiveInt.make(ordinal),
    toolCallId,
    toolName: type === "command_execution" ? "bash" : "read",
    args: type === "command_execution" ? { command: "sleep 300" } : { path: "README.md" },
    startedAt: now,
    timestamp: now,
    interrupted: false,
  };
  return status === "running"
    ? { ...owner, type: "tool.started" }
    : { ...owner, type: "tool.completed", isError: false };
}

function committedToolEvents(
  event: ProviderEventIngestor.ProviderEventIngestInput["event"],
): ReadonlyArray<ExecutionStoredEvent> {
  if (event.type !== "tool.started" && event.type !== "tool.completed") return [];
  const identity = runtimeToolIdentity(event);
  const completed = event.type === "tool.completed";
  const status = completed
    ? event.isError
      ? event.interrupted
        ? "interrupted"
        : "failed"
      : "completed"
    : "running";
  return [
    {
      event: {
        id: EventId.make(`event:${identity.itemId}:${event.type}:${event.ordinal}`),
        type: "turn-item.updated",
        threadId: event.threadId,
        runId: event.runId,
        nodeId: identity.nodeId,
        occurredAt: event.timestamp,
        payload: buildToolTurnItem({
          ...event,
          ...identity,
          status,
          completedAt: completed ? event.timestamp : null,
          updatedAt: event.timestamp,
        }),
      },
      sequence: event.ordinal,
      commandId: null,
    },
  ];
}

function backgroundTurnItemEventForRun(
  ids: BackgroundScenarioIds,
  runId: RunId,
  type: "command_execution" | "dynamic_tool",
  status: "running" | "completed",
  ordinal: number,
): RuntimeSessionEvent {
  return { ...backgroundTurnItemEvent(ids, type, status, ordinal), runId };
}

function rootAdmissionEvent(ids: BackgroundScenarioIds, now: DateTime.Utc) {
  return {
    type: "turn.admitted" as const,
    driver,
    threadId: ids.threadId,
    runId: ids.runId,
    rootNodeId: ids.rootNodeId,
    attemptId: ids.attemptId,
    providerThreadId: ids.providerThreadId,
    providerTurnId: ids.rootProviderTurnId,
    providerTurnOrdinal: 1,
    startedAt: now,
    timestamp: now,
    turnId: ids.rootProviderTurnId,
  };
}

function runningRootTurn(ids: BackgroundScenarioIds, now: DateTime.Utc): ExecutionProviderTurn {
  return {
    id: ids.rootProviderTurnId,
    providerThreadId: ids.providerThreadId,
    nodeId: ids.rootNodeId,
    runAttemptId: ids.attemptId,
    nativeTurnRef: null,
    ordinal: 1,
    status: "running" as const,
    startedAt: now,
    completedAt: null,
  };
}

function nativeRootSettlement(ids: BackgroundScenarioIds, now: DateTime.Utc, outcome: "completed") {
  return {
    ...rootTerminalEvent(ids, outcome),
    outcome,
    failure: null,
    origin: "native" as const,
    turnId: ids.rootProviderTurnId,
    timestamp: now,
    failureItemOrdinal: 2,
    providerThread: {
      id: ids.providerThreadId,
      driver,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerSessionId: null,
      appThreadId: ids.threadId,
      ownerNodeId: ids.rootNodeId,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle" as const,
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    },
    rootNodeId: ids.rootNodeId,
    attemptId: ids.attemptId,
    providerTurnOrdinal: 1,
    startedAt: now,
  };
}

function rootTerminalEvent(
  ids: BackgroundScenarioIds,
  status: "completed" | "interrupted" | "cancelled" | "failed",
): Extract<RuntimeSessionEvent, { type: "turn.settled" }> {
  const common = {
    type: "turn.settled" as const,
    origin: "host" as const,
    driver,
    providerThreadId: ids.providerThreadId,
    providerTurnId: ids.rootProviderTurnId,
    runOrdinal: 1,
    threadDisposition: "reusable" as const,
  };
  return status === "failed"
    ? {
        ...common,
        outcome: status,
        failureItemOrdinal: 101,
        failure: {
          class: "provider_error",
          message: "Provider failed",
          code: null,
          retryable: null,
        },
      }
    : { ...common, outcome: status, failure: null };
}

function runBackgroundItemScenario(
  key: string,
  makeEvents: (
    ids: BackgroundScenarioIds,
  ) => ReadonlyArray<RuntimeSessionEvent> | Stream.Stream<RuntimeSessionEvent>,
  options?: {
    readonly onIngest?: (
      event: ProviderEventIngestor.ProviderEventIngestInput["event"],
    ) => Effect.Effect<void>;
    readonly responseStreamingMode?: "paragraph" | "turn";
    readonly onReserve?: (itemId: TurnItemId) => Effect.Effect<void>;
    readonly keepEventStreamOpen?: boolean;
    readonly hasPendingBackgroundWorkForThread?: (
      providerThread: ExecutionProviderThread,
    ) => Effect.Effect<boolean>;
    readonly loadInheritedBackgroundTurnItems?: () => Effect.Effect<
      ReadonlyArray<{ readonly id: TurnItemId; readonly runId: RunId }>
    >;
    readonly onSubscribe?: Effect.Effect<void>;
    readonly onFinalized?: (events: ReadonlyArray<ExecutionDomainEvent>) => Effect.Effect<void>;
  },
) {
  return Effect.gen(function* () {
    const ids = backgroundScenarioIds(key);
    const providerInstanceId = ProviderInstanceId.make("codex");
    const observed = yield* Ref.make<ReadonlyArray<string>>([]);
    const ingestionDone = yield* Deferred.make<void>();
    const previewActivity = yield* PreviewAgentActivity.PreviewAgentActivity.pipe(
      Effect.provide(PreviewAgentActivity.layer),
    );
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(ProviderMcpCredentialsTestkit.layer),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(PreviewAgentActivity.PreviewAgentActivity, previewActivity),
          Layer.mock(GitTurnCheckpointService.GitTurnCheckpointService)({
            captureBaseline: () => Effect.void,
          }),
          Layer.mock(TurnItemPositionStore.TimelinePositions)({
            allocate: (input) =>
              (options?.onReserve?.(input.turnItemId) ?? Effect.void).pipe(Effect.as(1)),
          }),
          mockEventSink({
            write: () => Effect.succeed([]),
            writeIfRunCurrent: (input) =>
              Effect.gen(function* () {
                if (
                  input.events.some(
                    (event) => event.type === "run.updated" && event.runId === ids.runId,
                  )
                ) {
                  yield* Ref.update(observed, (current) => [...current, "root-finalized"]);
                  yield* options?.onFinalized?.(input.events) ?? Effect.void;
                }
                return { committed: true, storedEvents: [] };
              }),
          }),
          IdAllocator.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: (input) =>
              Effect.gen(function* () {
                yield* options?.onIngest?.(input.event) ?? Effect.void;
                const committed = committedToolEvents(input.event);
                for (const { event } of committed) {
                  if (event.type === "turn-item.updated") {
                    yield* Ref.update(observed, (current) => [
                      ...current,
                      `turn_item:${event.payload.status}`,
                    ]);
                  }
                }
                return committed;
              }),
          }),
          ServerSettings.layerTest(
            options?.responseStreamingMode
              ? { responseStreamingMode: options.responseStreamingMode }
              : {},
          ),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      yield* startFixtureRun(runExecution, {
        commandId: CommandId.make(`command:${key}`),
        appThread: rootAppThread(ids.threadId),
        providerSessionId: ProviderSessionId.make(`session:${key}`),
        session: {
          events: Stream.empty,
          ...(options?.hasPendingBackgroundWorkForThread === undefined
            ? {}
            : { hasPendingBackgroundWorkForThread: options.hasPendingBackgroundWorkForThread }),
          subscribeEvents: Effect.gen(function* () {
            yield* options?.onSubscribe ?? Effect.void;
            const source = makeEvents(ids);
            const events = Stream.isStream(source) ? source : Stream.fromIterable(source);
            return {
              events:
                options?.keepEventStreamOpen === true
                  ? events.pipe(Stream.concat(Stream.never))
                  : events,
              close: Deferred.succeed(ingestionDone, undefined),
            };
          }),
          startTurn: () => Effect.void,
        } as unknown as ProviderAdapterV2SessionRuntime,
        run: {
          id: ids.runId,
          threadId: ids.threadId,
          ordinal: 1,
          providerInstanceId,
        } as ExecutionRun,
        rootNode: { id: ids.rootNodeId } as ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint-scope:${key}`),
        } as ExecutionCheckpointScope,
        providerThread: {
          id: ids.providerThreadId,
          driver,
        } as ExecutionProviderThread,
        attempt: {
          id: ids.attemptId,
          providerTurnId: ids.rootProviderTurnId,
        } as ExecutionRunAttempt,
        ...(options?.loadInheritedBackgroundTurnItems === undefined
          ? {}
          : {
              loadInheritedBackgroundTurnItems: options.loadInheritedBackgroundTurnItems,
            }),
        providerTurnOrdinal: 1,
        message: {
          messageId: MessageId.make(`message:${key}:user`),
          text: "Start a background item and finish.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
    }).pipe(Effect.provide(layerTest));

    // No timeout: tests advance the TestClock, which would fire it early.
    yield* Deferred.await(ingestionDone);

    return yield* Ref.get(observed);
  });
}

it.effect.each([
  { name: "on time", wakesEarly: false },
  // Timers run on the monotonic clock, so one can fire while the wall clock still reads a
  // millisecond before its deadline.
  { name: "before the wall clock reaches the deadline", wakesEarly: true },
])("delivers held text while an open-prompt provider idles, waking $name", ({ wakesEarly }) =>
  Effect.gen(function* () {
    const key = `idle-paragraph-${wakesEarly}`;
    const ids = backgroundScenarioIds(key);
    const now = yield* DateTime.now;
    const providerEvents = yield* Queue.unbounded<RuntimeSessionEvent>();
    const delivered = yield* Ref.make<ReadonlyArray<string>>([]);
    const paragraphDelivered = yield* Deferred.make<void>();
    const nextParagraphDelivered = yield* Deferred.make<void>();
    const clock = yield* Clock.Clock;
    let previousText = "";
    const assistantText = (
      text: string,
      streaming: boolean,
    ): ReadonlyArray<RuntimeSessionEvent> => {
      const owner = {
        driver,
        threadId: ids.threadId,
        runId: ids.runId,
        rootNodeId: ids.rootNodeId,
        providerThreadId: ids.providerThreadId,
        providerTurnId: ids.rootProviderTurnId,
        turnId: ids.rootProviderTurnId,
        contentIndex: 0,
        ordinal: PositiveInt.make(1),
        kind: "text" as const,
        timestamp: now,
        startedAt: now,
      };
      const delta = text.slice(previousText.length);
      previousText = text;
      return [
        streaming
          ? { ...owner, type: "content.updated", phase: "delta", delta, text }
          : { ...owner, type: "content.updated", phase: "completed", text },
      ];
    };

    const blockerStarted = yield* Deferred.make<void>();
    const releaseBlocker = yield* Deferred.make<void>();
    const blocker = backgroundTurnItemEvent(ids, "command_execution", "completed", 2);
    const scenario = yield* runBackgroundItemScenario(key, () => Stream.fromQueue(providerEvents), {
      responseStreamingMode: "paragraph",
      onIngest: (event) =>
        event.type === "tool.completed"
          ? Deferred.succeed(blockerStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseBlocker)),
            )
          : "publishedText" in event
            ? Effect.gen(function* () {
                yield* Ref.update(delivered, (current) => [
                  ...current,
                  `${event.type}.${event.phase}:${JSON.stringify(event.publishedText)}`,
                ]);
                yield* Deferred.succeed(paragraphDelivered, undefined);
                if (event.publishedText === "First.\n\nWaiting on the build.\n\n")
                  yield* Deferred.succeed(nextParagraphDelivered, undefined);
              })
            : Effect.void,
    }).pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        sleep: (duration) =>
          clock.sleep(wakesEarly ? Duration.subtract(duration, Duration.millis(1)) : duration),
      }),
      Effect.forkChild,
    );
    // Waking a sleep runs ingestion until it suspends, so an idle write has landed by now.
    const lastShown = Ref.get(delivered).pipe(Effect.map((shown) => shown.at(-1)));

    yield* Queue.offerAll(providerEvents, assistantText("First.\n\nWaiting on the build", true));
    yield* Deferred.await(paragraphDelivered);
    // The provider keeps its prompt open while a backgrounded command runs.
    yield* TestClock.adjust("2 seconds");
    assert.strictEqual(
      yield* lastShown,
      'content.updated.delta:"First.\\n\\nWaiting on the build"',
    );
    // The next paragraph's tail still flushes on a later pause.
    yield* Queue.offerAll(
      providerEvents,
      assistantText("First.\n\nWaiting on the build.\n\nRunning", true),
    );
    yield* Deferred.await(nextParagraphDelivered);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(
      yield* lastShown,
      'content.updated.delta:"First.\\n\\nWaiting on the build.\\n\\nRunning"',
    );
    yield* Queue.offerAll(providerEvents, [
      ...assistantText("First.\n\nWaiting on the build.\n\nRunning tests", true),
      blocker,
      ...assistantText("First.\n\nWaiting on the build.\n\nRunning tests passed.", false),
    ]);
    yield* Deferred.await(blockerStarted);
    // The appended text comes due while completion waits behind the blocked tool write.
    yield* TestClock.adjust("1 second");
    yield* Deferred.succeed(releaseBlocker, undefined);
    yield* Queue.offer(providerEvents, rootTerminalEvent(ids, "completed"));
    yield* Fiber.join(scenario);

    // Raw deltas are ordering barriers: they must all reach the Run accumulator.
    // The final completion clears the idle tail even if its wake is already queued.
    assert.deepEqual(yield* Ref.get(delivered), [
      'content.updated.delta:"First.\\n\\n"',
      'content.updated.delta:"First.\\n\\nWaiting on the build"',
      'content.updated.delta:"First.\\n\\nWaiting on the build.\\n\\n"',
      'content.updated.delta:"First.\\n\\nWaiting on the build.\\n\\nRunning"',
      'content.updated.completed:"First.\\n\\nWaiting on the build.\\n\\nRunning tests passed."',
    ]);
  }),
);

it.effect(
  "reserves held native content before later tools and rejects content from another run",
  () =>
    Effect.gen(function* () {
      const order: string[] = [];
      const now = yield* DateTime.now;
      yield* runBackgroundItemScenario(
        "native-content-order",
        (ids) => {
          const content = {
            driver,
            threadId: ids.threadId,
            runId: ids.runId,
            rootNodeId: ids.rootNodeId,
            providerThreadId: ids.providerThreadId,
            providerTurnId: ids.rootProviderTurnId,
            turnId: ids.rootProviderTurnId,
            contentIndex: 0,
            ordinal: PositiveInt.make(1),
            kind: "text" as const,
            timestamp: now,
            startedAt: now,
          };
          return [
            {
              ...content,
              type: "content.updated",
              phase: "delta",
              runId: RunId.make("unowned"),
              delta: "Rejected",
              text: "Rejected",
            },
            {
              ...content,
              type: "content.updated",
              phase: "completed",
              rootNodeId: NodeId.make("previous-root"),
              text: "Wrong root",
            },
            {
              ...content,
              type: "content.updated",
              phase: "delta",
              providerTurnId: ProviderTurnId.make("previous-turn"),
              delta: "Previous attempt",
              text: "Previous attempt",
            },
            {
              ...content,
              type: "content.updated",
              phase: "completed",
              turnId: "previous-turn",
              text: "Wrong native turn",
            },
            { ...content, type: "content.updated", phase: "delta", delta: "Held", text: "Held" },
            {
              ...content,
              type: "content.updated",
              phase: "delta",
              delta: " text",
              text: "Held text",
            },
            backgroundTurnItemEvent(ids, "command_execution", "completed", 2),
            { ...content, type: "content.updated", phase: "completed", text: "Held text" },
            rootTerminalEvent(ids, "completed"),
          ];
        },
        {
          responseStreamingMode: "paragraph",
          onReserve: () =>
            Effect.sync(() => {
              order.push("reserve");
            }),
          onIngest: (event) =>
            Effect.sync(() => {
              if (event.type === "tool.completed") order.push("tool");
              if ("publishedText" in event) order.push(event.publishedText);
            }),
        },
      );
      assert.deepEqual(order, ["reserve", "tool", "Held text"]);
    }),
);

function piTextAt(ids: BackgroundScenarioIds, now: DateTime.Utc) {
  return (
    text: string,
    previous = "",
  ): Extract<RuntimeSessionEvent, { type: "content.updated" }> => ({
    driver,
    threadId: ids.threadId,
    runId: ids.runId,
    rootNodeId: ids.rootNodeId,
    providerThreadId: ids.providerThreadId,
    turnId: ids.rootProviderTurnId,
    providerTurnId: ids.rootProviderTurnId,
    contentIndex: 0,
    ordinal: 1,
    kind: "text",
    startedAt: now,
    timestamp: now,
    type: "content.updated",
    phase: "delta",
    delta: text.slice(previous.length),
    text,
  });
}

it.effect.each(["completed", "interrupted", "failed", "cancelled"] as const)(
  "does not let a tool, approval or %s settlement overtake earlier assistant content",
  (outcome) =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const at = yield* DateTime.now;
      yield* runBackgroundItemScenario(
        `continuous-order-${outcome}`,
        (ids) => {
          const text = piTextAt(ids, at);
          const approval = {
            ...rootAdmissionEvent(ids, at),
            type: "interaction.requested" as const,
            ordinal: 3,
            runtimeRequestId: RuntimeRequestId.make("approval"),
            providerSessionId: ProviderSessionId.make("pi-session"),
            request: {
              type: "interaction.requested" as const,
              requestId: "approval",
              kind: "confirm" as const,
              title: "Allow?",
              message: "Confirm",
              requiresResponse: true as const,
              timestamp: at,
            },
          };
          return [
            text("先"),
            text("先读", "先"),
            // Another attempt can neither publish content nor cause this attempt's tail to flush.
            { ...approval, providerTurnId: ProviderTurnId.make("stale-turn") },
            text("先读表", "先读"),
            backgroundTurnItemEvent(ids, "dynamic_tool", "running", 2),
            text("先读表。", "先读表"),
            approval,
            text("先读表。好", "先读表。"),
            backgroundTurnItemEvent(ids, "dynamic_tool", "completed", 2),
            text("先读表。好了", "先读表。好"),
            rootTerminalEvent(ids, outcome),
          ];
        },
        {
          onIngest: (event) =>
            Effect.sync(() => {
              seen.push("publishedText" in event ? event.publishedText : event.type);
            }),
        },
      );
      assert.deepEqual(seen, [
        "先",
        "先读表",
        "tool.started",
        "先读表。",
        "interaction.requested",
        "先读表。好",
        "tool.completed",
        "先读表。好了",
        "turn.settled",
      ]);
    }),
);

it.effect.each(["eof", "disconnect"] as const)(
  "retains an admitted tail before %s recovery",
  (how) =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const at = yield* DateTime.now;
      const { observed } = yield* captureRootRunTermination({
        key: `continuous-${how}`,
        shouldFinalizeRun: () => Effect.succeed(true),
        events: (ids) => {
          const text = piTextAt(ids, at);
          const received = Stream.make(text("一"), text("一二", "一"));
          return how === "eof"
            ? received
            : received.pipe(
                Stream.concat(
                  Stream.fail(
                    new ProviderAdapterEventStreamError({
                      driver,
                      providerSessionId: ProviderSessionId.make("pi-session"),
                      cause: "Disconnected",
                    }),
                  ),
                ),
              );
        },
        ingestNormalized: ({ event, writeIfRunCurrent }) =>
          Effect.sync(() => {
            if ("publishedText" in event) {
              assert.equal(
                writeIfRunCurrent?.activeAttemptId,
                backgroundScenarioIds(`continuous-${how}`).attemptId,
              );
              seen.push(event.publishedText + (event.endedBy ? ":" + event.endedBy : ""));
            }
            return [];
          }),
        beforeTerminalWrite: () =>
          Effect.sync(() => {
            seen.push("settled");
            return true;
          }),
      });
      assert.include(observed, "run:failed");
      assert.deepEqual(seen, ["一", "一二:failed", "settled"]);
    }),
);

it.effect("wakes on the first window's deadline even when Pi keeps sending unbroken Chinese", () =>
  Effect.gen(function* () {
    const key = "continuous-cadence";
    const ids = backgroundScenarioIds(key);
    const source = yield* Queue.unbounded<RuntimeSessionEvent>();
    const first = yield* Deferred.make<void>();
    const seen: Array<[string, number]> = [];
    const start = DateTime.toEpochMillis(yield* DateTime.now);
    const text = piTextAt(ids, DateTime.makeUnsafe(start));
    const scenario = yield* runBackgroundItemScenario(key, () => Stream.fromQueue(source), {
      onIngest: (event) =>
        Effect.gen(function* () {
          if (!("publishedText" in event)) return;
          seen.push([event.publishedText, DateTime.toEpochMillis(yield* DateTime.now) - start]);
          yield* Deferred.succeed(first, undefined);
        }),
    }).pipe(Effect.forkChild);
    yield* Queue.offer(source, text("甲"));
    yield* Deferred.await(first);
    yield* TestClock.adjust("8 millis");
    yield* Queue.offer(source, text("甲乙", "甲"));
    yield* TestClock.adjust("20 millis");
    yield* Queue.offer(source, text("甲乙丙", "甲乙"));
    yield* TestClock.adjust("19 millis");
    assert.deepEqual(seen, [["甲", 0]]);
    yield* TestClock.adjust("1 millis");
    assert.deepEqual(seen, [
      ["甲", 0],
      ["甲乙丙", 48],
    ]);
    yield* Queue.offer(source, rootTerminalEvent(ids, "completed"));
    yield* Fiber.join(scenario);
  }),
);
