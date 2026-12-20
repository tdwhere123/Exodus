import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { ThreadRetentionWrites } from "../../../../src/execution/engine/commands/thread/retention/ThreadRetention.ts";
import {
  ProjectionStoreThreadNotFoundError,
  ProjectionStoreV2,
} from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import { assert, it, vi } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  CodexProviderCapabilitiesV2,
  ClaudeProviderCapabilitiesV2,
} from "../../../testkit/execution/testProviderCapabilities.ts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as EffectWorker from "../../../../src/execution/engine/effects/EffectWorker.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import { ExecutionOutbox } from "../../../../src/execution/outbox/EffectOutbox.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import * as ThreadCommandExecutor from "../../../../src/execution/kernel/ThreadCommandExecutor.ts";
import * as TestProviderAdapterRegistry from "../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import * as ProviderReplayHarness from "../../../testkit/provider/ProviderReplayHarness.ts";
import {
  ProviderAdapterCapabilitiesError,
  ProviderAdapterForkThreadError,
  ProviderAdapterOpenSessionError,
} from "../../../../src/execution/engine/policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2TurnInput,
} from "../../../../src/execution/engine/policy/runtime/providerRuntimeTypes.ts";
import type { ProviderRuntimeEntry } from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";

const forkCases = (
  [
    ["codex", "interrupted"],
    ["claudeAgent", "failed"],
  ] as const
).map(([driverName, status]) => {
  const driver = ProviderDriverKind.make(driverName);
  const instanceId = ProviderInstanceId.make(driver);
  const modelSelection = { instanceId, model: "test-model" };
  const adapter: ProviderRuntimeEntry = {
    instanceId,
    driver,
    continuationKey: `test:instance:${instanceId}`,
    enabled: true,
    getCapabilities: () =>
      Effect.succeed(
        driver === "codex" ? CodexProviderCapabilitiesV2 : ClaudeProviderCapabilitiesV2,
      ),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("Execution is paused after dispatch for handoff inspection"),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name: `fork-boundary-${driver}` },
    TestProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  );

  return { driver, status, instanceId, modelSelection, layer };
});

it.effect.each(forkCases)(
  "bounds $driver context when continuing a fork of a $status run",
  ({ driver, status, instanceId, modelSelection, layer }) =>
    Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const projectionReads = yield* ProjectionStoreV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const sourceThreadId = ThreadId.make("fork-boundary-source");
      const targetThreadId = ThreadId.make("fork-boundary-target");
      const providerThreadId = ProviderThreadId.make("fork-boundary-native-thread");
      const sourceRunId = RunId.make("fork-boundary-source-run");
      const attemptId = RunAttemptId.make("interrupted-source-attempt");
      const providerTurnId = ProviderTurnId.make("interrupted-source-turn");
      const rootNodeId = NodeId.make("interrupted-source-root");
      const grandparentThreadId = ThreadId.make("fork-boundary-grandparent");
      const grandparentRunId = RunId.make("fork-boundary-grandparent-run");

      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make("create-grandparent"),
        threadId: grandparentThreadId,
        projectId: ProjectId.make("fork-boundary-project"),
        title: "Fork boundary grandparent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* writeParentRun({
        threadId: grandparentThreadId,
        runId: RunId.make("fork-boundary-grandparent-rolled-back-run"),
        ordinal: 1,
        status: "rolled_back",
        text: "ROLLED_BACK_MARKER",
      });
      yield* writeParentRun({
        threadId: grandparentThreadId,
        runId: grandparentRunId,
        ordinal: 2,
        status: "completed",
        text: "GRANDPARENT_MARKER",
      });
      yield* orchestrator({
        type: "thread.fork",
        commandId: CommandId.make("fork-grandparent"),
        sourceThreadId: grandparentThreadId,
        targetThreadId: sourceThreadId,
        sourcePoint: { type: "run", runId: grandparentRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("source-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: instanceId,
              providerSessionId: null,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-source", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 2,
              lastRunOrdinal: 3,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      if (status === "interrupted") {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("source-attempt"),
              type: "run-attempt.created",
              threadId: sourceThreadId,
              runId: sourceRunId,
              occurredAt: now,
              payload: {
                id: attemptId,
                runId: sourceRunId,
                attemptOrdinal: 1,
                rootNodeId,
                providerInstanceId: instanceId,
                providerThreadId,
                providerTurnId,
                reason: "initial",
                status,
                startedAt: now,
                completedAt: now,
              },
            },
            {
              id: EventId.make("source-provider-turn"),
              type: "provider-turn.updated",
              threadId: sourceThreadId,
              occurredAt: now,
              payload: {
                id: providerTurnId,
                providerThreadId,
                nodeId: rootNodeId,
                runAttemptId: attemptId,
                nativeTurnRef: { driver, nativeId: "turn:synthetic", strength: "weak" },
                ordinal: 1,
                status,
                startedAt: now,
                completedAt: now,
              },
            },
          ],
        });
      }
      yield* writeParentRun({
        threadId: sourceThreadId,
        runId: RunId.make("fork-boundary-source-rolled-back-run"),
        ordinal: 1,
        status: "rolled_back",
        text: "SOURCE_ROLLED_BACK_MARKER",
      });
      for (const ordinal of [2, 3]) {
        const runId = ordinal === 2 ? sourceRunId : RunId.make("later-run");
        const messageId = MessageId.make(`source-message-${ordinal}`);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`run-${ordinal}`),
              type: "run.created",
              threadId: sourceThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId: sourceThreadId,
                ordinal,
                providerInstanceId: instanceId,
                modelSelection,
                providerThreadId,
                userMessageId: messageId,
                rootNodeId: null,
                activeAttemptId: ordinal === 2 && status === "interrupted" ? attemptId : null,
                status: ordinal === 2 ? status : "completed",
                queuePosition: null,
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
            {
              id: EventId.make(`item-${ordinal}`),
              type: "turn-item.updated",
              threadId: sourceThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`item-${ordinal}`),
                threadId: sourceThreadId,
                runId,
                nodeId: null,
                providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "user_message",
                createdBy: "user",
                creationSource: "web",
                inputIntent: "turn_start",
                messageId,
                text: ordinal === 2 ? "INCLUDED_SOURCE_MARKER" : "EXCLUDED_LATER_MARKER",
                attachments: [],
              },
            },
          ],
        });
      }
      yield* orchestrator({
        type: "thread.fork",
        commandId: CommandId.make("fork-source"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator({
        type: "message.dispatch",
        commandId: CommandId.make("continue-fork"),
        threadId: targetThreadId,
        messageId: MessageId.make("continue-fork"),
        text: "Continue from the selected source run",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const target = yield* projectionReads.getThreadProjection(targetThreadId);
      assert.equal(target.contextTransfers[0]?.resolution?.strategy, "portable_context");
      assert.lengthOf(target.contextHandoffs, 1);
      const handoff = target.contextHandoffs[0]!;
      const history = handoff.history?.messages.map((message) => message.text).join("\n") ?? "";
      assert.include(`${handoff.summaryText}\n${history}`, "GRANDPARENT_MARKER");
      assert.notInclude(`${handoff.summaryText}\n${history}`, "SOURCE_ROLLED_BACK_MARKER");
      assert.notInclude(`${handoff.summaryText}\n${history}`, "ROLLED_BACK_MARKER");
      assert.include(`${handoff.summaryText}\n${history}`, "INCLUDED_SOURCE_MARKER");
      assert.notInclude(`${handoff.summaryText}\n${history}`, "EXCLUDED_LATER_MARKER");
      assert.isNull(target.providerThreads[0]?.forkedFrom);
    }).pipe(Effect.provide(layer)),
);

it.effect.each([
  { execution: "portable_context", rejected: true },
  { execution: "native_fork", rejected: false },
] as const)(
  "a $execution fork's first /compact is rejected only when no history reaches it: $rejected",
  ({ execution, rejected }) => {
    const opened: Array<ProviderInstanceId> = [];
    const adapter = (driverName: "claudeAgent" | "codex") => {
      const driver = ProviderDriverKind.make(driverName);
      const instanceId = ProviderInstanceId.make(driverName);
      return {
        instanceId,
        driver,
        continuationKey: `test:instance:${instanceId}`,
        enabled: true,
        getCapabilities: () =>
          Effect.succeed(
            driver === "codex" ? CodexProviderCapabilitiesV2 : ClaudeProviderCapabilitiesV2,
          ),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: (input) =>
          Effect.sync(() => opened.push(instanceId)).pipe(
            Effect.andThen(
              new ProviderAdapterOpenSessionError({
                driver,
                providerSessionId: input.providerSessionId,
              }),
            ),
          ),
      } satisfies ProviderRuntimeEntry;
    };
    const claude = adapter("claudeAgent");
    const target = execution === "portable_context" ? adapter("codex") : claude;
    return Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const projectionReads = yield* ProjectionStoreV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const now = yield* DateTime.now;
      const sourceThreadId = ThreadId.make("fork-compact-source");
      const targetThreadId = ThreadId.make("fork-compact-target");
      const providerThreadId = ProviderThreadId.make("fork-compact-native-thread");
      const sourceRunId = RunId.make("fork-compact-source-run");
      const userMessageId = MessageId.make("fork-compact-source-message");
      const sourceSelection = { instanceId: claude.instanceId, model: "test-model" };

      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make("fork-compact-create-source"),
        threadId: sourceThreadId,
        projectId: ProjectId.make("fork-compact-project"),
        title: "Fork compact source",
        modelSelection: sourceSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const item = {
        threadId: sourceThreadId,
        runId: sourceRunId,
        nodeId: null,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      } as const;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("fork-compact-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver: claude.driver,
              providerInstanceId: claude.instanceId,
              providerSessionId: null,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver: claude.driver,
                nativeId: "native-fork-compact-source",
                strength: "strong",
              },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("fork-compact-source-run"),
            type: "run.created",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              id: sourceRunId,
              threadId: sourceThreadId,
              ordinal: 1,
              providerInstanceId: claude.instanceId,
              modelSelection: sourceSelection,
              providerThreadId,
              userMessageId,
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              queuePosition: null,
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          // Each message alone exceeds the default 16k handoff budget, so a
          // portable handoff omits both whole items.
          {
            id: EventId.make("fork-compact-user-item"),
            type: "turn-item.updated",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              ...item,
              id: TurnItemId.make("fork-compact-user-item"),
              ordinal: 1,
              type: "user_message",
              createdBy: "user",
              creationSource: "web",
              inputIntent: "turn_start",
              messageId: userMessageId,
              text: "u".repeat(17_000),
              attachments: [],
            },
          },
          {
            id: EventId.make("fork-compact-assistant-item"),
            type: "turn-item.updated",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              ...item,
              id: TurnItemId.make("fork-compact-assistant-item"),
              ordinal: 2,
              type: "assistant_message",
              messageId: MessageId.make("fork-compact-assistant-message"),
              text: "a".repeat(17_000),
              streaming: false,
            },
          },
        ],
      });
      yield* orchestrator({
        type: "thread.fork",
        commandId: CommandId.make("fork-compact-fork"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator({
        type: "message.dispatch",
        commandId: CommandId.make("fork-compact-compact"),
        threadId: targetThreadId,
        messageId: MessageId.make("fork-compact-compact"),
        text: "/compact",
        attachments: [],
        modelSelection: { instanceId: target.instanceId, model: "test-model" },
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();

      const projection = yield* projectionReads.getThreadProjection(targetThreadId);
      if (execution === "portable_context") {
        assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
        assert.deepEqual(projection.contextHandoffs[0]?.history?.messages, []);
      } else {
        assert.isEmpty(projection.contextHandoffs);
      }
      const emptyCompaction = projection.turnItems.some(
        (turnItem) =>
          turnItem.type === "error" &&
          turnItem.failure.message === "Start a conversation before compacting this thread.",
      );
      assert.equal(emptyCompaction, rejected);
      assert.deepEqual(opened, rejected ? [] : [target.instanceId]);
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: `fork-compact-${execution}` },
          TestProviderAdapterRegistry.layerFromAdapters(
            target === claude ? [claude] : [claude, target],
          ),
        ),
      ),
    );
  },
);

const writeParentRun = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  /** Preparing, failed, and interrupted runs asked for a new worktree. */
  readonly status:
    | "preparing"
    | "running"
    | "queued"
    | "completed"
    | "rolled_back"
    | "failed"
    | "interrupted";
  readonly text: string;
  /** A checkpointed run on a native provider thread, which `latest_stable` forks start from. */
  readonly stable?: boolean;
}) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const { driver, instanceId, modelSelection } = forkCases[0]!;
    const messageId = MessageId.make(`${input.runId}:message`);
    const providerThreadId = input.stable
      ? ProviderThreadId.make(`${input.runId}:provider-thread`)
      : null;
    const setupUnfinished =
      input.status === "preparing" || input.status === "failed" || input.status === "interrupted";
    yield* eventSink.write({
      events: [
        ...(providerThreadId === null
          ? []
          : [
              {
                id: EventId.make(`${input.runId}:provider-thread`),
                type: "provider-thread.updated" as const,
                threadId: input.threadId,
                occurredAt: now,
                payload: {
                  id: providerThreadId,
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: null,
                  appThreadId: input.threadId,
                  ownerNodeId: null,
                  nativeThreadRef: {
                    driver,
                    nativeId: `${input.runId}:native`,
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef: null,
                  status: "idle" as const,
                  firstRunOrdinal: input.ordinal,
                  lastRunOrdinal: input.ordinal,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                },
              },
            ]),
        {
          id: EventId.make(`${input.runId}:created`),
          type: "run.created",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: input.ordinal,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: messageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: input.status,
            queuePosition: null,
            requestedAt: now,
            startedAt: setupUnfinished ? null : now,
            completedAt:
              input.status === "preparing" ||
              input.status === "running" ||
              input.status === "queued"
                ? null
                : now,
            checkpointId: input.stable ? CheckpointId.make(`${input.runId}:checkpoint`) : null,
            contextHandoffId: null,
            ...(setupUnfinished
              ? { workspacePreparation: { type: "worktree" as const, baseRef: "main" } }
              : {}),
          },
        },
        {
          id: EventId.make(`${input.runId}:item`),
          type: "turn-item.updated",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${input.runId}:item`),
            threadId: input.threadId,
            runId: input.runId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: input.ordinal * 100,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId,
            text: input.text,
            attachments: [],
          },
        },
      ],
    });
  });

const writeRunlessMessage = (threadId: ThreadId, text: string) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${threadId}:runless-item`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${threadId}:runless-item`),
            threadId,
            runId: null,
            nodeId: null,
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
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId: MessageId.make(`${threadId}:runless-message`),
            text,
            attachments: [],
          },
        },
      ],
    });
  });

const createParent = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    yield* orchestrator({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("side-chat-project"),
      title: "Side chat parent",
      modelSelection: forkCases[0]!.modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

const forkSideChat = (commandId: string, sourceThreadId: ThreadId, targetThreadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    return yield* orchestrator({
      type: "thread.fork",
      commandId: CommandId.make(commandId),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    });
  });

const askSideChat = (
  threadId: ThreadId,
  commandId: string,
  modelSelection?: (typeof forkCases)[number]["modelSelection"],
) =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make(commandId),
      threadId,
      messageId: MessageId.make(commandId),
      text: "What is the main thread doing?",
      attachments: [],
      ...(modelSelection === undefined ? {} : { modelSelection }),
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
  });

it.effect("resolves an explicit checkpoint fork to its source run", () =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const parentId = ThreadId.make("checkpoint-fork-parent");
    const childId = ThreadId.make("checkpoint-fork-child");
    const runId = RunId.make("checkpoint-fork-run");
    const checkpointId = CheckpointId.make("checkpoint-fork-checkpoint");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId,
      ordinal: 1,
      status: "completed",
      text: "Work",
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("checkpoint-fork-captured"),
          type: "checkpoint.captured",
          threadId: parentId,
          occurredAt: now,
          payload: {
            id: checkpointId,
            threadId: parentId,
            scopeId: CheckpointScopeId.make("checkpoint-fork-scope"),
            runId,
            nodeId: NodeId.make("checkpoint-fork-node"),
            parentCheckpointId: null,
            ordinalWithinScope: 1,
            appRunOrdinal: 1,
            ref: CheckpointRef.make("refs/t3/checkpoint-fork/1"),
            status: "ready",
            files: [],
            capturedAt: now,
          },
        },
      ],
    });
    yield* orchestrator({
      type: "thread.fork",
      commandId: CommandId.make("checkpoint-fork"),
      sourceThreadId: parentId,
      targetThreadId: childId,
      sourcePoint: { type: "checkpoint", checkpointId },
      createdBy: "user",
      creationSource: "mcp",
    });
    const child = yield* projectionReads.getThreadShell(childId);
    assert.deepEqual(child?.forkedFrom, { type: "run", threadId: parentId, runId });
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a fresh send in a fork that has not run yet starts without the fork's context", () =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const parentId = ThreadId.make("fresh-fork-parent");
    const forkId = ThreadId.make("fresh-fork-child");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("fresh-fork-parent-run"),
      ordinal: 1,
      status: "completed",
      text: "Work",
      stable: true,
    });
    yield* orchestrator({
      type: "thread.fork",
      commandId: CommandId.make("fresh-fork"),
      sourceThreadId: parentId,
      targetThreadId: forkId,
      sourcePoint: { type: "latest_stable" },
      createdBy: "user",
      creationSource: "web",
    });
    const scheduled = yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("fresh-fork-scheduled"),
      threadId: forkId,
      messageId: MessageId.make("fresh-fork-scheduled"),
      scheduledTaskId: ScheduledTaskId.make("fresh-fork-task"),
      text: "Scheduled",
      attachments: [],
      freshContext: true,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.flip);
    assert.include(String(scheduled.cause), "still being applied");
    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("fresh-fork-send"),
      threadId: forkId,
      messageId: MessageId.make("fresh-fork-send"),
      text: "Start over",
      attachments: [],
      freshContext: true,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const fork = yield* projectionReads.getThreadProjection(forkId);
    assert.isTrue(fork.runs.at(-1)?.freshContext === true);
    assert.deepEqual(
      fork.contextTransfers.filter((transfer) => transfer.type === "fork").map((t) => t.status),
      ["superseded"],
    );
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect.each([
  {
    name: "a fresh send queued behind a side chat's failed first run gives later sends no note",
    scheduled: false,
  },
  {
    name: "a scheduled fresh run queued behind a side chat's failed first run keeps the fork",
    scheduled: true,
  },
] as const)("$name", ({ scheduled }) =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const key = scheduled ? "queued-scheduled-side-chat" : "queued-fresh-side-chat";
    const parentId = ThreadId.make(`${key}-parent`);
    const sideChatId = ThreadId.make(`${key}-child`);
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make(`${key}-parent-run`),
      ordinal: 1,
      status: "completed",
      text: "Work",
      stable: true,
    });
    yield* forkSideChat(`${key}-fork`, parentId, sideChatId);
    const send = (name: string, freshContext = false) =>
      orchestrator({
        type: "message.dispatch",
        commandId: CommandId.make(`${key}-${name}`),
        threadId: sideChatId,
        messageId: MessageId.make(`${key}-${name}`),
        text: name,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
        ...(freshContext ? { freshContext } : {}),
        ...(freshContext && scheduled
          ? { scheduledTaskId: ScheduledTaskId.make(`${key}-task`) }
          : {}),
      });
    const settle = (name: string, status: "failed" | "completed") =>
      Effect.gen(function* () {
        const run = (yield* projectionReads.getThreadProjection(sideChatId)).runs.find(
          (candidate) => candidate.userMessageId === MessageId.make(`${key}-${name}`),
        )!;
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${key}-${name}-${status}`),
              type: "run.updated",
              threadId: sideChatId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status, completedAt: now },
            },
          ],
        });
      });
    yield* send("first");
    yield* send("fresh", true);
    // The first run fails before its provider forks the parent's session.
    yield* settle("first", "failed");
    yield* orchestrator({
      type: "queue.resume",
      commandId: CommandId.make(`${key}-resume`),
      threadId: sideChatId,
    });
    assert.equal(
      (yield* projectionReads.getThreadProjection(sideChatId)).runs.find(
        (run) => run.userMessageId === MessageId.make(`${key}-fresh`),
      )?.status,
      "starting",
    );
    yield* settle("fresh", "completed");
    yield* send("next");

    const sideChat = yield* projectionReads.getThreadProjection(sideChatId);
    assert.deepEqual(
      sideChat.contextTransfers.filter((transfer) => transfer.type === "fork").map((t) => t.status),
      [scheduled ? "pending" : "superseded"],
    );
    if (scheduled) return;
    const next = sideChat.runs.find((run) => run.userMessageId === MessageId.make(`${key}-next`));
    // A fork still pending would give the next send a new note, with a digest of the main thread.
    assert.deepEqual(
      sideChat.contextHandoffs.filter((handoff) => handoff.targetRunId === next?.id),
      [],
    );
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a side chat of a busy parent points history recovery at the parent", () =>
  Effect.gen(function* () {
    const projectionReads = yield* ProjectionStoreV2;
    const parentId = ThreadId.make("side-chat-recovery-parent");
    const sideChatId = ThreadId.make("side-chat-recovery-child");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-recovery-stable-run"),
      ordinal: 1,
      status: "completed",
      text: "Earlier parent history",
      stable: true,
    });
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-recovery-busy-run"),
      ordinal: 2,
      status: "running",
      text: "Parent work in progress",
    });
    yield* forkSideChat("side-chat-recovery-fork", parentId, sideChatId);
    yield* askSideChat(sideChatId, "side-chat-recovery-first-message");

    const started = yield* projectionReads.getThreadProjection(sideChatId);
    assert.equal(started.contextTransfers[0]?.resolution?.strategy, "portable_context");
    const handoff = started.contextHandoffs.find((item) => item.strategy === "full_thread_summary");
    const coverage = handoff?.history?.coverage ?? "";
    assert.include(coverage, `exodus_thread_read({threadId:"${parentId}"`);
    assert.notInclude(coverage, `threadId:"${sideChatId}"`);
    assert.isFalse(started.turnItems.some((item) => item.type === "handoff"));
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a side chat of an idle parent still starts with the framing note", () =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const parentId = ThreadId.make("side-chat-idle-parent");
    const sideChatId = ThreadId.make("side-chat-idle-child");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-idle-parent-run"),
      ordinal: 1,
      status: "completed",
      text: "Parent work",
      stable: true,
    });

    const reads: Array<string> = [];
    const recordReads: Statement.Transformer = (statement) => {
      const [query] = statement.compile();
      if (/^\s*SELECT/i.test(query)) reads.push(query);
      return Effect.succeed(statement);
    };
    yield* forkSideChat("side-chat-idle-fork", parentId, sideChatId).pipe(
      Effect.provideService(Statement.CurrentTransformer, recordReads),
    );
    assert.isEmpty(
      reads.filter(
        (query) =>
          query.includes("FROM exodus_checkpoints") ||
          query.includes("FROM exodus_handoff_evidence"),
      ),
    );
    assert.equal(
      (yield* projectionReads.getThreadProjection(sideChatId)).thread.runtimeMode,
      "full-access",
    );
    yield* orchestrator({
      type: "thread.runtime-mode.set",
      commandId: CommandId.make("side-chat-parent-mode-change"),
      threadId: parentId,
      runtimeMode: "approval-required",
    });
    assert.equal(
      (yield* projectionReads.getThreadProjection(sideChatId)).thread.runtimeMode,
      "full-access",
    );
    yield* orchestrator({
      type: "thread.runtime-mode.set",
      commandId: CommandId.make("side-chat-child-mode-change"),
      threadId: sideChatId,
      runtimeMode: "auto",
    });
    yield* askSideChat(sideChatId, "side-chat-idle-first-message", {
      ...forkCases[0]!.modelSelection,
      model: "side-chat-model",
    });

    const started = yield* projectionReads.getThreadProjection(sideChatId);
    assert.equal(started.thread.runtimeMode, "auto");
    assert.equal(
      (yield* projectionReads.getThreadProjection(parentId)).thread.runtimeMode,
      "approval-required",
    );
    assert.isNotNull(started.providerThreads[0]?.forkedFrom);
    // The side chat does not show the parent's run, so it is no baseline.
    assert.isFalse(
      started.turnItems.some((item) => item.type === "user_message" && item.modelSwitch),
    );
    assert.lengthOf(started.contextHandoffs, 1);
    const [handoff] = started.contextHandoffs;
    assert.isTrue(
      handoff!.summaryText.startsWith("You are in a side chat beside the main thread."),
    );
    assert.notInclude(handoff!.summaryText, "Main thread activity");
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a side chat waits for the parent's new worktree, also after its setup ended", () =>
  Effect.gen(function* () {
    for (const status of ["preparing", "failed", "interrupted"] as const) {
      const parentId = ThreadId.make(`side-chat-worktree-parent-${status}`);
      yield* createParent(parentId);
      yield* writeParentRun({
        threadId: parentId,
        runId: RunId.make(`side-chat-worktree-parent-run-${status}`),
        ordinal: 1,
        status,
        text: "Parent work",
      });

      const rejected = yield* forkSideChat(
        `side-chat-worktree-fork-${status}`,
        parentId,
        ThreadId.make(`side-chat-worktree-child-${status}`),
      ).pipe(Effect.flip);
      assert.include(String(rejected.cause), "has no worktree yet", status);
    }
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a side chat opens once a later run has worked in the project checkout", () =>
  Effect.gen(function* () {
    const projectionReads = yield* ProjectionStoreV2;
    const parentId = ThreadId.make("side-chat-worktree-abandoned-parent");
    const sideChatId = ThreadId.make("side-chat-worktree-abandoned-child");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-worktree-abandoned-run-1"),
      ordinal: 1,
      status: "interrupted",
      text: "Stopped during setup",
    });
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-worktree-abandoned-run-2"),
      ordinal: 2,
      status: "completed",
      text: "Worked in the project checkout",
      stable: true,
    });

    yield* forkSideChat("side-chat-worktree-abandoned-fork", parentId, sideChatId);
    assert.isNull((yield* projectionReads.getThreadProjection(sideChatId)).thread.deletedAt);

    // A retried setup that is running again, or failed again, comes after the later run.
    for (const status of ["preparing", "failed"] as const) {
      const retriedParentId = ThreadId.make(`side-chat-worktree-retried-parent-${status}`);
      yield* createParent(retriedParentId);
      yield* writeParentRun({
        threadId: retriedParentId,
        runId: RunId.make(`side-chat-worktree-retried-run-2-${status}`),
        ordinal: 2,
        status: "completed",
        text: "Worked in the project checkout",
        stable: true,
      });
      yield* TestClock.adjust("1 second");
      yield* writeParentRun({
        threadId: retriedParentId,
        runId: RunId.make(`side-chat-worktree-retried-run-1-${status}`),
        ordinal: 1,
        status,
        text: "Retried setup",
      });
      const rejected = yield* forkSideChat(
        `side-chat-worktree-retried-fork-${status}`,
        retriedParentId,
        ThreadId.make(`side-chat-worktree-retried-child-${status}`),
      ).pipe(Effect.flip);
      assert.include(String(rejected.cause), "has no worktree yet", status);
    }
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("closing a side chat deletes it only while unused; a deleted parent takes no more", () =>
  Effect.gen(function* () {
    const projectionReads = yield* ProjectionStoreV2;
    const parentId = ThreadId.make("side-chat-close-parent");
    const unused = ThreadId.make("side-chat-close-unused");
    const used = ThreadId.make("side-chat-close-used");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-close-parent-run"),
      ordinal: 1,
      status: "completed",
      text: "Parent work",
      stable: true,
    });
    yield* forkSideChat("side-chat-close-fork-unused", parentId, unused);
    yield* forkSideChat("side-chat-close-fork-used", parentId, used);
    yield* askSideChat(used, "side-chat-close-used-message");
    const writeRetention = yield* ThreadRetentionWrites;
    const close = (threadId: ThreadId) =>
      writeRetention({
        type: "thread.delete",
        commandId: CommandId.make(`side-chat-close:${threadId}`),
        threadId,
        onlyIfUnused: true,
      });

    yield* close(unused);
    const usedClose = yield* close(used);
    assert.isEmpty(usedClose.storedEvents);
    assert.deepEqual(yield* close(used), { ...usedClose, replayed: true });
    assert.isNotNull((yield* projectionReads.getThreadProjection(unused)).thread.deletedAt);
    assert.isNull((yield* projectionReads.getThreadProjection(used)).thread.deletedAt);

    yield* (yield* ThreadRetentionWrites)({
      type: "thread.delete",
      commandId: CommandId.make("side-chat-close-delete-parent"),
      threadId: parentId,
    });
    assert.isNotNull((yield* projectionReads.getThreadProjection(used)).thread.deletedAt);
    const orphan = yield* forkSideChat(
      "side-chat-close-orphan",
      parentId,
      ThreadId.make("side-chat-close-orphan"),
    ).pipe(Effect.flip);
    assert.include(String(orphan.cause), "was deleted");
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a child deletion planning failure leaves no partial archive or cleanup", () =>
  Effect.gen(function* () {
    const projection = yield* ProjectionStoreV2;
    const outbox = yield* ExecutionOutbox;
    const writeRetention = yield* ThreadRetentionWrites;
    const parentId = ThreadId.make("side-chat-delete-failure-parent");
    const childId = ThreadId.make("side-chat-delete-failure-child");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-delete-failure-parent-run"),
      ordinal: 1,
      status: "completed",
      text: "Parent work",
      stable: true,
    });
    yield* forkSideChat("side-chat-delete-failure-fork", parentId, childId);

    const getAttachmentIds = projection.getThreadAttachmentIds;
    const readAttachments = vi
      .spyOn(projection, "getThreadAttachmentIds")
      .mockImplementation((threadId) =>
        threadId === childId
          ? Effect.fail(new ProjectionStoreThreadNotFoundError({ threadId }))
          : getAttachmentIds(threadId),
      );
    const commandId = CommandId.make("side-chat-delete/failure");
    const command = { type: "thread.delete", commandId, threadId: parentId } as const;
    const rejected = yield* writeRetention(command).pipe(
      Effect.flip,
      Effect.ensuring(
        Effect.sync(() => {
          readAttachments.mockRestore();
        }),
      ),
    );
    assert.equal(rejected._tag, "OrchestratorDispatchError");
    for (const threadId of [parentId, childId]) {
      assert.isNull((yield* projection.getThread(threadId)).deletedAt);
    }
    for (const id of [commandId, CommandId.make(`${commandId}:side-chat:${childId}`)]) {
      assert.isEmpty(yield* outbox.listByCommandId(id));
    }
    const retry = yield* writeRetention(command).pipe(Effect.flip);
    assert.equal(retry._tag, "OrchestratorCommandPreviouslyRejectedError");
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect(
  "archiving a parent stops and archives its side chats; unarchiving brings them back",
  () =>
    Effect.gen(function* () {
      const projectionReads = yield* ProjectionStoreV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const { driver, instanceId } = forkCases[0]!;
      const parentId = ThreadId.make("side-chat-archive-parent");
      const busy = ThreadId.make("side-chat-archive-busy");
      const archivedFirst = ThreadId.make("side-chat-archive-archived-first");
      const delegating = ThreadId.make("side-chat-archive-delegating");
      yield* createParent(parentId);
      yield* writeParentRun({
        threadId: parentId,
        runId: RunId.make("side-chat-archive-parent-run"),
        ordinal: 1,
        status: "completed",
        text: "Parent work",
        stable: true,
      });
      yield* forkSideChat("side-chat-archive-fork-busy", parentId, busy);
      yield* forkSideChat("side-chat-archive-fork-archived-first", parentId, archivedFirst);
      yield* forkSideChat("side-chat-archive-fork-delegating", parentId, delegating);
      const runningRunId = RunId.make("side-chat-archive-busy-running");
      const queuedRunId = RunId.make("side-chat-archive-busy-queued");
      yield* writeParentRun({
        threadId: busy,
        runId: runningRunId,
        ordinal: 1,
        status: "running",
        text: "Run a long command",
      });
      yield* writeParentRun({
        threadId: busy,
        runId: queuedRunId,
        ordinal: 2,
        status: "queued",
        text: "Then this",
      });
      const now = yield* DateTime.now;
      for (const threadId of [parentId, busy]) {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:session`),
              type: "provider-session.attached",
              threadId,
              driver,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                id: ProviderSessionId.make(`${threadId}:session`),
                driver,
                providerInstanceId: instanceId,
                status: "running",
                cwd: "/workspace",
                model: "test-model",
                capabilities: CodexProviderCapabilitiesV2,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
            },
          ],
        });
      }
      const delegatingRunId = RunId.make("side-chat-archive-delegating-run");
      yield* writeParentRun({
        threadId: delegating,
        runId: delegatingRunId,
        ordinal: 1,
        status: "completed",
        text: "Delegate a review",
      });
      const taskId = NodeId.make("side-chat-archive-delegated-task");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${taskId}:running`),
            type: "subagent.updated",
            threadId: delegating,
            occurredAt: now,
            payload: {
              id: taskId,
              threadId: delegating,
              runId: delegatingRunId,
              parentNodeId: NodeId.make("side-chat-archive-delegating-node"),
              origin: "app_owned",
              createdBy: "agent",
              driver,
              providerInstanceId: instanceId,
              providerThreadId: null,
              childThreadId: ThreadId.make("side-chat-archive-delegated-child"),
              prompt: "Review the changes",
              title: null,
              model: null,
              status: "running",
              result: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
        ],
      });
      const writeRetention = yield* ThreadRetentionWrites;
      const archive = (commandId: string, threadId: ThreadId) =>
        writeRetention({
          type: "thread.archive",
          commandId: CommandId.make(commandId),
          threadId,
        });
      const archivedAt = (threadId: ThreadId) =>
        projectionReads
          .getThreadProjection(threadId)
          .pipe(Effect.map(({ thread }) => thread.archivedAt));

      // Archiving a side chat on its own leaves its parent alone.
      yield* archive("side-chat-archive-only-child", archivedFirst);
      const childArchivedAt = yield* archivedAt(archivedFirst);
      assert.isNotNull(childArchivedAt);
      assert.isNull(yield* archivedAt(parentId));
      yield* TestClock.adjust("1 second");

      yield* archive("side-chat-archive-parent", parentId);
      assert.isNotNull(yield* archivedAt(parentId));
      const archivedBusy = yield* projectionReads.getThreadProjection(busy);
      assert.isNotNull(archivedBusy.thread.archivedAt);
      assert.equal(archivedBusy.runs.find((run) => run.id === queuedRunId)?.status, "cancelled");
      assert.isEmpty(archivedBusy.providerSessions);
      assert.deepEqual(yield* archivedAt(archivedFirst), childArchivedAt);
      // Archive refuses a thread still waiting on delegated tasks, so the cascade leaves it active.
      assert.isNull(yield* archivedAt(delegating));

      yield* (yield* ThreadRetentionWrites)({
        type: "thread.unarchive",
        commandId: CommandId.make("side-chat-archive-unarchive-parent"),
        threadId: parentId,
      });
      assert.isNull(yield* archivedAt(parentId));
      assert.isNull(yield* archivedAt(busy));
      assert.deepEqual(yield* archivedAt(archivedFirst), childArchivedAt);
    }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a side chat opened during the parent's first turn starts from a digest", () =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const grandparentId = ThreadId.make("side-chat-busy-grandparent");
    const grandparentRunId = RunId.make("side-chat-busy-grandparent-run");
    const parentId = ThreadId.make("side-chat-busy-parent");
    const sideChatId = ThreadId.make("side-chat-busy-child");
    yield* createParent(grandparentId);
    yield* writeParentRun({
      threadId: grandparentId,
      runId: grandparentRunId,
      ordinal: 1,
      status: "completed",
      text: "GRANDPARENT_MARKER",
      stable: true,
    });
    yield* orchestrator({
      type: "thread.fork",
      commandId: CommandId.make("side-chat-busy-parent-fork"),
      sourceThreadId: grandparentId,
      targetThreadId: parentId,
      sourcePoint: { type: "run", runId: grandparentRunId },
      createdBy: "user",
      creationSource: "web",
    });
    yield* writeRunlessMessage(parentId, "PARENT_RUNLESS_MARKER");
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-rewound-parent-run"),
      ordinal: 1,
      status: "rolled_back",
      text: "PARENT_ROLLED_BACK_MARKER",
    });
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-busy-parent-run"),
      ordinal: 2,
      status: "running",
      text: "PARENT_RUNNING_MARKER",
    });
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-queued-parent-run"),
      ordinal: 3,
      status: "queued",
      text: "PARENT_QUEUED_MARKER",
    });
    const fork = (commandId: string, sourceThreadId: ThreadId, targetThreadId: ThreadId) =>
      orchestrator({
        type: "thread.fork",
        commandId: CommandId.make(commandId),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        createdBy: "user",
        creationSource: "web",
      });

    yield* fork("side-chat-busy-fork", parentId, sideChatId);
    const created = yield* projectionReads.getThreadProjection(sideChatId);
    assert.isTrue(created.thread.lineage.sideChat);
    assert.equal(created.thread.runtimeMode, "full-access");
    assert.isNull(created.thread.forkedFrom);
    assert.deepEqual(created.contextTransfers[0]?.sourcePoint, { threadId: parentId });

    const nested = yield* fork(
      "side-chat-busy-nested",
      sideChatId,
      ThreadId.make("side-chat-busy-nested"),
    ).pipe(Effect.flip);
    assert.equal(nested._tag, "OrchestratorDispatchError");
    // Either would take the side chat's lock before the parent's, against the delete cascade.
    const ontoParent = yield* fork("side-chat-busy-onto-parent", sideChatId, parentId).pipe(
      Effect.flip,
    );
    assert.equal(ontoParent._tag, "OrchestratorThreadAlreadyExistsError");
    const ontoExisting = yield* fork("side-chat-busy-onto-existing", parentId, sideChatId).pipe(
      Effect.flip,
    );
    assert.equal(ontoExisting._tag, "OrchestratorThreadAlreadyExistsError");
    const plainOntoExisting = yield* orchestrator({
      type: "thread.fork",
      commandId: CommandId.make("side-chat-busy-plain-onto-existing"),
      sourceThreadId: parentId,
      targetThreadId: sideChatId,
      sourcePoint: { type: "latest_stable" },
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.flip);
    assert.equal(plainOntoExisting._tag, "OrchestratorThreadAlreadyExistsError");
    const busyMergeBack = yield* orchestrator({
      type: "thread.merge_back",
      commandId: CommandId.make("side-chat-busy-merge-back"),
      sourceThreadId: sideChatId,
      targetThreadId: parentId,
      sourcePoint: { type: "latest_stable" },
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.flip);
    assert.include(String(busyMergeBack.cause), "No stable source run");

    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("side-chat-busy-first-message"),
      threadId: sideChatId,
      messageId: MessageId.make("side-chat-busy-first-message"),
      text: "What is the main thread doing?",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const started = yield* projectionReads.getThreadProjection(sideChatId);
    const [handoff] = started.contextHandoffs;
    assert.lengthOf(started.contextHandoffs, 1);
    assert.deepEqual(started.contextTransfers[0]?.resolution, {
      strategy: "portable_context",
      contextHandoffId: handoff!.id,
    });
    assert.include(handoff!.summaryText, "You are in a side chat beside the main thread.");
    // Inherited rows come first, so the cap truncates them first.
    assert.isAbove(
      handoff!.summaryText.indexOf("- User: PARENT_RUNNING_MARKER"),
      handoff!.summaryText.indexOf("- User: GRANDPARENT_MARKER"),
    );
    assert.include(handoff!.summaryText, "- User: GRANDPARENT_MARKER");
    assert.notInclude(handoff!.summaryText, "PARENT_ROLLED_BACK_MARKER");
    assert.notInclude(handoff!.summaryText, "PARENT_QUEUED_MARKER");
    assert.notInclude(handoff!.summaryText, "PARENT_RUNLESS_MARKER");
    assert.include(handoff!.summaryText, "- User: PARENT_RUNNING_MARKER");
    assert.include(handoff!.summaryText, `exodus_thread_read on thread ${parentId}`);
    assert.equal(
      started.messages.find((message) => message.role === "user")?.text,
      "What is the main thread doing?",
    );

    yield* (yield* ThreadRetentionWrites)({
      type: "thread.delete",
      commandId: CommandId.make("side-chat-busy-delete-parent"),
      threadId: parentId,
    });
    assert.isNotNull((yield* projectionReads.getThreadProjection(sideChatId)).thread.deletedAt);
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("merge-back rejects a second fork's context until the first is consumed", () =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const parentId = ThreadId.make("merge-back-guard-parent");
    const parentRunId = RunId.make("merge-back-guard-parent-run");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: parentRunId,
      ordinal: 1,
      status: "completed",
      text: "Parent work",
    });
    const forkAndRun = (name: string) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(`merge-back-guard-${name}`);
        const runId = RunId.make(`merge-back-guard-${name}-run`);
        yield* orchestrator({
          type: "thread.fork",
          commandId: CommandId.make(`merge-back-guard-fork-${name}`),
          sourceThreadId: parentId,
          targetThreadId: threadId,
          sourcePoint: { type: "run", runId: parentRunId },
          sideChat: true,
          createdBy: "user",
          creationSource: "web",
        });
        yield* writeParentRun({ threadId, runId, ordinal: 1, status: "completed", text: name });
        return { threadId, runId };
      });
    const mergeBack = (commandId: string, fork: { threadId: ThreadId; runId: RunId }) =>
      orchestrator({
        type: "thread.merge_back",
        commandId: CommandId.make(commandId),
        sourceThreadId: fork.threadId,
        targetThreadId: parentId,
        sourcePoint: { type: "run", runId: fork.runId },
        createdBy: "user",
        creationSource: "web",
      });
    const first = yield* forkAndRun("first");
    const second = yield* forkAndRun("second");

    yield* mergeBack("merge-back-guard-first", first);
    const refusedFresh = yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("merge-back-guard-fresh-send"),
      threadId: parentId,
      messageId: MessageId.make("merge-back-guard-fresh-send"),
      text: "Start over",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      freshContext: true,
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.flip);
    assert.include(
      String(refusedFresh.cause),
      "Send a message without /clear to apply the merged context first.",
    );
    const rejected = yield* mergeBack("merge-back-guard-second", second).pipe(Effect.flip);
    assert.include(String(rejected.cause), "pending context from another side chat or fork");
    yield* mergeBack("merge-back-guard-first-again", first);
    // That pending merge-back targets the parent, so it does not block one into `first`.
    const nested = { threadId: ThreadId.make("merge-back-guard-nested") };
    const nestedRunId = RunId.make("merge-back-guard-nested-run");
    yield* orchestrator({
      type: "thread.fork",
      commandId: CommandId.make("merge-back-guard-fork-nested"),
      sourceThreadId: first.threadId,
      targetThreadId: nested.threadId,
      sourcePoint: { type: "run", runId: first.runId },
      createdBy: "user",
      creationSource: "web",
    });
    yield* writeParentRun({
      threadId: nested.threadId,
      runId: nestedRunId,
      ordinal: 1,
      status: "completed",
      text: "nested",
    });
    yield* orchestrator({
      type: "thread.merge_back",
      commandId: CommandId.make("merge-back-guard-nested"),
      sourceThreadId: nested.threadId,
      targetThreadId: first.threadId,
      sourcePoint: { type: "run", runId: nestedRunId },
      createdBy: "user",
      creationSource: "web",
    });

    const parent = yield* projectionReads.getThreadProjection(parentId);
    assert.deepEqual(
      parent.contextTransfers
        .filter((transfer) => transfer.type === "merge_back")
        .map((transfer) => [transfer.sourceThreadId, transfer.status]),
      [
        [first.threadId, "superseded"],
        [first.threadId, "pending"],
      ],
    );
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

// Unrelated retired history must not block releasing a live reservation.
const addUnrelatedHandoff = Effect.fn("ThreadForkTest.addUnrelatedHandoff")(function* (
  parentId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  yield* sql`INSERT INTO exodus_handoff_evidence
        (context_handoff_id, thread_id, target_run_id, status, updated_at, payload_json)
        VALUES ('obsolete-handoff', ${parentId}, 'old-run', 'ready', ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
});
const removeUnrelatedHandoff = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql`DELETE FROM exodus_handoff_evidence WHERE context_handoff_id = 'obsolete-handoff'`,
);

const queuedMergeBackCapture = (
  name: string,
  control: { failCapabilities: boolean } = { failCapabilities: false },
) => {
  const { driver, instanceId, modelSelection } = forkCases[0]!;
  const started = Deferred.makeUnsafe<ProviderAdapterV2TurnInput>();
  const startedRunIds: RunId[] = [];
  const adapter: ProviderRuntimeEntry = {
    instanceId,
    driver,
    continuationKey: `test:instance:${instanceId}`,
    enabled: true,
    getCapabilities: () =>
      control.failCapabilities
        ? Effect.fail(new ProviderAdapterCapabilitiesError({ driver }))
        : Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd: `/tmp/${name}`,
            model: modelSelection.model,
            capabilities: CodexProviderCapabilitiesV2,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.never,
          ensureThread: ({ threadId, existingProviderThread }) =>
            Effect.succeed({
              ...existingProviderThread!,
              appThreadId: threadId,
              nativeThreadRef: { driver, nativeId: `${name}-native`, strength: "strong" },
              status: "idle",
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: Effect.fnUntraced(function* (turn: ProviderAdapterV2TurnInput) {
            startedRunIds.push(turn.runId);
            yield* Deferred.succeed(started, turn);
          }),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        } satisfies ProviderAdapterV2SessionRuntime;
      }),
  };
  return {
    started,
    startedRunIds,
    layer: ProviderReplayHarness.layerWithRegistry(
      { name },
      TestProviderAdapterRegistry.layerFromAdapters([adapter]),
      { runEffectWorker: false },
    ),
  };
};

const seedQueuedMergeBack = (prefix: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const parentId = ThreadId.make(`${prefix}-parent`);
    const parentBaseRunId = RunId.make(`${prefix}-parent-base`);
    const parentBusyRunId = RunId.make(`${prefix}-parent-busy`);
    const forkId = ThreadId.make(`${prefix}-fork`);
    const forkRunId = RunId.make(`${prefix}-fork-run`);
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: parentBaseRunId,
      ordinal: 1,
      status: "completed",
      text: "Parent base",
      stable: true,
    });
    yield* writeParentRun({
      threadId: parentId,
      runId: parentBusyRunId,
      ordinal: 2,
      status: "running",
      text: "Parent still working",
      stable: true,
    });
    yield* orchestrator({
      type: "thread.fork",
      commandId: CommandId.make(`${prefix}-fork`),
      sourceThreadId: parentId,
      targetThreadId: forkId,
      sourcePoint: { type: "run", runId: parentBaseRunId },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    });
    yield* writeParentRun({
      threadId: forkId,
      runId: forkRunId,
      ordinal: 1,
      status: "completed",
      text: "MERGE_BACK_QUEUED_MARKER",
      stable: true,
    });
    yield* orchestrator({
      type: "thread.merge_back",
      commandId: CommandId.make(`${prefix}-transfer`),
      sourceThreadId: forkId,
      targetThreadId: parentId,
      sourcePoint: { type: "run", runId: forkRunId },
      createdBy: "user",
      creationSource: "web",
    });
    return { parentId, parentBusyRunId, forkId, forkRunId };
  });

const finishBusyRunAndWaitForQueueReaction = Effect.fn(
  "ThreadForkTest.finishBusyRunAndWaitForQueueReaction",
)(function* (threadId: ThreadId, busyRunId: RunId, queuedRunId: RunId, allowStartFailure = false) {
  const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
    threadId: threadId,
  });
  yield* completeBusyRun(threadId, busyRunId);
  // The terminal event wakes the queue reactor. Wait for its durable claim, not a second start.
  yield* (yield* EventSink.EventSinkV2)
    .stream({ bounded: true, threadId, afterSequence, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.updated" &&
          event.payload.id === queuedRunId &&
          (event.payload.status === "starting" ||
            (allowStartFailure && event.payload.status === "failed")),
      ),
      Stream.take(1),
      Stream.runDrain,
    );
  return afterSequence;
});

it.effect("queued parent message delivers merge-back after the busy run finishes", () => {
  const { started, layer } = queuedMergeBackCapture("queued-merge-back-delivery");
  return Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const { parentId, parentBusyRunId } = yield* seedQueuedMergeBack("queued-merge-back");
    const pending = yield* projectionReads.getThreadProjection(parentId);
    assert.equal(
      pending.contextTransfers.find((transfer) => transfer.type === "merge_back")?.status,
      "pending",
    );

    const refusedFresh = yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("queued-merge-back-fresh"),
      threadId: parentId,
      messageId: MessageId.make("queued-merge-back-fresh"),
      text: "Start over",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      freshContext: true,
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.flip);
    assert.include(
      String(refusedFresh.cause),
      "Send a message without /clear to apply the merged context first.",
    );

    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("queued-merge-back-consume"),
      threadId: parentId,
      messageId: MessageId.make("queued-merge-back-consume"),
      text: "Apply the merged conclusion next.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const queued = yield* projectionReads.getThreadProjection(parentId);
    const queuedRun = queued.runs.find((run) => run.status === "queued");
    assert.isDefined(queuedRun);
    const reserved = queued.contextTransfers.find((transfer) => transfer.type === "merge_back");
    assert.equal(reserved?.status, "pending");
    assert.equal(reserved?.targetRunId, queuedRun.id);
    assert.isNull(reserved?.resolution);
    assert.isDefined(
      queued.contextHandoffs.find((handoff) => handoff.id === queuedRun.contextHandoffId),
    );
    assert.isNull(queued.runs.find((run) => run.id === parentBusyRunId)?.contextHandoffId ?? null);
    const reservedHandoff = queued.contextHandoffs.find(
      (candidate) => candidate.id === queuedRun.contextHandoffId,
    );
    assert.equal(reservedHandoff?.strategy, "fork_delta_summary");
    assert.include(reservedHandoff?.summaryText ?? "", "MERGE_BACK_QUEUED_MARKER");

    const afterSequence = yield* finishBusyRunAndWaitForQueueReaction(
      parentId,
      parentBusyRunId,
      queuedRun.id,
    );
    for (let attempt = 0; attempt < 5; attempt++) {
      yield* worker.drain();
      yield* TestClock.adjust("1 second");
    }
    yield* (yield* EventSink.EventSinkV2)
      .stream({ bounded: true, threadId: parentId, afterSequence, eventType: "run.updated" })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.updated" &&
            event.threadId === parentId &&
            event.payload.id === queuedRun.id &&
            event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
      );

    const turn = yield* Deferred.await(started);
    const startedProjection = yield* projectionReads.getThreadProjection(parentId);
    const startedRun = startedProjection.runs.find((run) => run.id === queuedRun.id);
    const consumed = startedProjection.contextTransfers.find(
      (transfer) => transfer.type === "merge_back",
    );
    assert.equal(consumed?.status, "consumed");
    assert.equal(consumed?.targetRunId, queuedRun.id);
    const resolution = consumed?.resolution;
    assert.equal(resolution?.strategy, "fork_delta_context");
    if (resolution?.strategy !== "fork_delta_context") return assert.fail("Expected a fork delta.");
    assert.equal(startedRun?.contextHandoffId, resolution.contextHandoffId);
    assert.include(JSON.stringify(turn), "MERGE_BACK_QUEUED_MARKER");
  }).pipe(Effect.provide(layer));
});

it.effect("cancelling a queued parent message releases merge-back for retry", () =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const { parentId } = yield* seedQueuedMergeBack("queued-merge-back-cancel");
    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("queued-merge-back-cancel-queue"),
      threadId: parentId,
      messageId: MessageId.make("queued-merge-back-cancel-queue"),
      text: "Apply the merged conclusion next.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const queued = yield* projectionReads.getThreadProjection(parentId);
    const queuedRun = queued.runs.find((run) => run.status === "queued");
    assert.isDefined(queuedRun);
    assert.equal(
      queued.contextTransfers.find((transfer) => transfer.type === "merge_back")?.status,
      "pending",
    );

    yield* addUnrelatedHandoff(parentId);
    yield* orchestrator({
      type: "queued-run.cancel",
      commandId: CommandId.make("queued-merge-back-cancel"),
      threadId: parentId,
      runId: queuedRun.id,
      expectedRevision: queuedRun.queueRevision ?? 0,
    });
    yield* removeUnrelatedHandoff;
    const cancelled = yield* projectionReads.getThreadProjection(parentId);
    const released = cancelled.contextTransfers.find((transfer) => transfer.type === "merge_back");
    assert.equal(released?.status, "pending");
    assert.isNull(released?.targetRunId);
    assert.isNull(released?.resolution);
    const cancelledHandoff = cancelled.contextHandoffs.find(
      (handoff) => handoff.id === queuedRun.contextHandoffId,
    );
    assert.equal(cancelledHandoff?.status, "superseded");

    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("queued-merge-back-retry"),
      threadId: parentId,
      messageId: MessageId.make("queued-merge-back-retry"),
      text: "Retry the merged conclusion.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const retried = yield* projectionReads.getThreadProjection(parentId);
    const retriedRun = retried.runs.find((run) => run.status === "queued");
    assert.isDefined(retriedRun);
    const reserved = retried.contextTransfers.find((transfer) => transfer.type === "merge_back");
    assert.equal(reserved?.status, "pending");
    assert.equal(reserved?.targetRunId, retriedRun.id);
    assert.notEqual(retriedRun.contextHandoffId, queuedRun.contextHandoffId);
    assert.isDefined(
      retried.contextHandoffs.find((handoff) => handoff.id === retriedRun.contextHandoffId),
    );
  }).pipe(Effect.provide(Layer.merge(forkCases[0]!.layer, SqlitePersistence.layerMemory))),
);

const completeBusyRun = (threadId: ThreadId, runId: RunId) =>
  Effect.gen(function* () {
    const projectionReads = yield* ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const [busy] = (yield* projectionReads.getThreadRecords(threadId, ["runs"], {
      runIds: [runId],
    })).runs;
    assert.isDefined(busy);
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${runId}:complete`),
          type: "run.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: { ...busy, status: "completed", completedAt: now },
        },
      ],
    });
  });

const queueParentMergeBackMessage = (parentId: ThreadId, commandId: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make(commandId),
      threadId: parentId,
      messageId: MessageId.make(commandId),
      text: "Apply the merged conclusion next.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const queued = yield* projectionReads.getThreadProjection(parentId);
    const queuedRun = queued.runs.find((run) => run.status === "queued");
    assert.isDefined(queuedRun);
    return { queued, queuedRun };
  });

it.effect("archiving releases queued merge-back before the restored thread can send", () => {
  const { started, startedRunIds, layer } = queuedMergeBackCapture("queued-merge-back-archive");
  return Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const { parentId, parentBusyRunId } = yield* seedQueuedMergeBack("queued-merge-back-archive");
    const { queued, queuedRun } = yield* queueParentMergeBackMessage(
      parentId,
      "queued-merge-back-archive-queue",
    );
    const handoffId = queuedRun.contextHandoffId;
    const transfer = queued.contextTransfers.find(({ type }) => type === "merge_back");
    assert.isNotNull(handoffId);
    assert.equal(transfer?.targetRunId, queuedRun.id);
    // Queue archive on the real FIFO lock before completion wakes the queue reactor.
    // The terminal write still commits before archive reads the parent.
    const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const held = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const holder = yield* commands
      .withLock(
        parentId,
        Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
      )
      .pipe(Effect.forkScoped());
    yield* Deferred.await(held);
    const archive = yield* (yield* ThreadRetentionWrites)({
      type: "thread.archive",
      commandId: CommandId.make("queued-merge-back-archive"),
      threadId: parentId,
    }).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* completeBusyRun(parentId, parentBusyRunId);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(holder);
    yield* Fiber.join(archive);
    const archived = yield* projectionReads.getThreadProjection(parentId);
    assert.isNotNull(archived.thread.archivedAt);
    assert.equal(archived.runs.find(({ id }) => id === queuedRun.id)?.status, "cancelled");
    assert.include(
      archived.contextTransfers.find(({ id }) => id === transfer?.id),
      {
        status: "pending",
        targetRunId: null,
        resolution: null,
      },
    );
    assert.equal(archived.contextHandoffs.find(({ id }) => id === handoffId)?.status, "superseded");

    yield* (yield* ThreadRetentionWrites)({
      type: "thread.unarchive",
      commandId: CommandId.make("queued-merge-back-archive-restore"),
      threadId: parentId,
    });
    const messageId = MessageId.make("queued-merge-back-archive-retry");
    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("queued-merge-back-archive-retry"),
      threadId: parentId,
      messageId,
      text: "Continue with the fork conclusion.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    const turn = yield* Deferred.await(started);
    const restored = yield* projectionReads.getThreadProjection(parentId);
    const newRun = restored.runs.find(({ userMessageId }) => userMessageId === messageId);
    assert.isNull(restored.thread.archivedAt);
    assert.isDefined(newRun);
    assert.deepEqual(startedRunIds, [newRun.id]);
    assert.isNotNull(newRun.contextHandoffId);
    assert.notEqual(newRun.contextHandoffId, handoffId);
    assert.include(
      restored.contextTransfers.find(({ id }) => id === transfer?.id),
      {
        status: "consumed",
        targetRunId: newRun.id,
      },
    );
    assert.equal(restored.contextHandoffs.find(({ id }) => id === handoffId)?.status, "superseded");
    assert.deepEqual(turn.message.text.match(/MERGE_BACK_QUEUED_MARKER/g), [
      "MERGE_BACK_QUEUED_MARKER",
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("archiving after the queue claim preserves the original merge-back on restore", () => {
  const { started, startedRunIds, layer } = queuedMergeBackCapture("queued-merge-back-claimed");
  return Effect.gen(function* () {
    const projectionReads = yield* ProjectionStoreV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const { parentId, parentBusyRunId } = yield* seedQueuedMergeBack("queued-merge-back-claimed");
    const { queued, queuedRun } = yield* queueParentMergeBackMessage(
      parentId,
      "queued-merge-back-claimed-queue",
    );
    const transfer = queued.contextTransfers.find(({ type }) => type === "merge_back");
    assert.isDefined(transfer);
    assert.isNotNull(queuedRun.contextHandoffId);
    yield* finishBusyRunAndWaitForQueueReaction(parentId, parentBusyRunId, queuedRun.id);
    yield* (yield* ThreadRetentionWrites)({
      type: "thread.archive",
      commandId: CommandId.make("queued-merge-back-claimed-archive"),
      threadId: parentId,
    });
    const archived = yield* projectionReads.getThreadProjection(parentId);
    assert.isNotNull(archived.thread.archivedAt);
    assert.equal(archived.runs.find(({ id }) => id === queuedRun.id)?.status, "starting");
    assert.include(
      archived.contextTransfers.find(({ id }) => id === transfer.id),
      {
        status: "consumed",
        targetRunId: queuedRun.id,
      },
    );
    yield* (yield* ThreadRetentionWrites)({
      type: "thread.unarchive",
      commandId: CommandId.make("queued-merge-back-claimed-restore"),
      threadId: parentId,
    });
    yield* worker.drain();
    const turn = yield* Deferred.await(started);
    const restored = yield* projectionReads.getThreadProjection(parentId);
    assert.isNull(restored.thread.archivedAt);
    assert.deepEqual(startedRunIds, [queuedRun.id]);
    assert.deepEqual(restored.contextTransfers.find(({ id }) => id === transfer.id)?.resolution, {
      strategy: "fork_delta_context",
      contextHandoffId: queuedRun.contextHandoffId,
    });
    assert.deepEqual(turn.message.text.match(/MERGE_BACK_QUEUED_MARKER/g), [
      "MERGE_BACK_QUEUED_MARKER",
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("queue.clear releases a reserved merge-back so a later turn does not inject it", () => {
  const { started, layer } = queuedMergeBackCapture("queued-merge-back-clear");
  return Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const { parentId, parentBusyRunId } = yield* seedQueuedMergeBack("queued-merge-back-clear");
    const { queuedRun } = yield* queueParentMergeBackMessage(
      parentId,
      "queued-merge-back-clear-queue",
    );
    const reservedHandoffId = queuedRun.contextHandoffId;
    assert.isNotNull(reservedHandoffId);

    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("queued-merge-back-clear-pause"),
          type: "thread.queue-pause-updated",
          threadId: parentId,
          occurredAt: now,
          payload: {
            version: 1,
            hold: {
              reason: "user_stop",
              runId: parentBusyRunId,
              interruptCommandId: CommandId.make("queued-merge-back-clear-interrupt"),
              steerClear: { status: "reconciled", messageIds: [] },
            },
          },
        },
      ],
    });
    yield* addUnrelatedHandoff(parentId);
    yield* orchestrator({
      type: "queue.clear",
      commandId: CommandId.make("queued-merge-back-clear"),
      threadId: parentId,
      expectedPauseVersion: 1,
    });
    yield* removeUnrelatedHandoff;
    const cleared = yield* projectionReads.getThreadProjection(parentId);
    const released = cleared.contextTransfers.find((transfer) => transfer.type === "merge_back");
    assert.equal(released?.status, "pending");
    assert.isNull(released?.targetRunId);
    assert.isNull(released?.resolution);
    assert.equal(
      cleared.contextHandoffs.find((handoff) => handoff.id === reservedHandoffId)?.status,
      "superseded",
    );

    yield* completeBusyRun(parentId, parentBusyRunId);
    const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
      threadId: parentId,
    });
    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("queued-merge-back-clear-retry"),
      threadId: parentId,
      messageId: MessageId.make("queued-merge-back-clear-retry"),
      text: "Continue without the cancelled reservation.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    for (let attempt = 0; attempt < 5; attempt++) {
      yield* worker.drain();
      yield* TestClock.adjust("1 second");
    }
    yield* (yield* EventSink.EventSinkV2)
      .stream({ bounded: true, threadId: parentId, afterSequence, eventType: "run.updated" })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.updated" &&
            event.threadId === parentId &&
            event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
      );
    const turn = yield* Deferred.await(started);
    const startedProjection = yield* projectionReads.getThreadProjection(parentId);
    const startedRun = startedProjection.runs.find(
      (run) => run.userMessageId === MessageId.make("queued-merge-back-clear-retry"),
    );
    assert.equal(
      startedProjection.contextHandoffs.find((handoff) => handoff.id === reservedHandoffId)?.status,
      "superseded",
    );
    assert.notEqual(startedRun?.contextHandoffId, reservedHandoffId);
    assert.notInclude(turn.message.text, `handoff ${reservedHandoffId}`);
  }).pipe(Effect.provide(Layer.merge(layer, SqlitePersistence.layerMemory)));
});

it.effect(
  "queued-start failure releases a reserved merge-back so a later turn does not inject it",
  () => {
    const control = { failCapabilities: false };
    const { started, layer } = queuedMergeBackCapture("queued-merge-back-fail", control);
    return Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const projectionReads = yield* ProjectionStoreV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const { parentId, parentBusyRunId } = yield* seedQueuedMergeBack("queued-merge-back-fail");
      const { queuedRun } = yield* queueParentMergeBackMessage(
        parentId,
        "queued-merge-back-fail-queue",
      );
      const reservedHandoffId = queuedRun.contextHandoffId;
      assert.isNotNull(reservedHandoffId);

      yield* addUnrelatedHandoff(parentId);
      control.failCapabilities = true;
      yield* finishBusyRunAndWaitForQueueReaction(parentId, parentBusyRunId, queuedRun.id, true);
      for (let attempt = 0; attempt < 5; attempt++) {
        yield* worker.drain();
        yield* TestClock.adjust("1 second");
      }
      yield* removeUnrelatedHandoff;
      const failed = yield* projectionReads.getThreadProjection(parentId);
      assert.equal(failed.runs.find((run) => run.id === queuedRun.id)?.status, "failed");
      const released = failed.contextTransfers.find((transfer) => transfer.type === "merge_back");
      assert.equal(released?.status, "pending");
      assert.isNull(released?.targetRunId);
      assert.equal(
        failed.contextHandoffs.find((handoff) => handoff.id === reservedHandoffId)?.status,
        "superseded",
      );

      control.failCapabilities = false;
      const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
        threadId: parentId,
      });
      yield* orchestrator({
        type: "message.dispatch",
        commandId: CommandId.make("queued-merge-back-fail-retry"),
        threadId: parentId,
        messageId: MessageId.make("queued-merge-back-fail-retry"),
        text: "Retry after the queued start failed.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      for (let attempt = 0; attempt < 5; attempt++) {
        yield* worker.drain();
        yield* TestClock.adjust("1 second");
      }
      yield* (yield* EventSink.EventSinkV2)
        .stream({ bounded: true, threadId: parentId, afterSequence, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              event.threadId === parentId &&
              event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
        );
      const turn = yield* Deferred.await(started);
      const startedProjection = yield* projectionReads.getThreadProjection(parentId);
      const startedRun = startedProjection.runs.find(
        (run) => run.userMessageId === MessageId.make("queued-merge-back-fail-retry"),
      );
      assert.equal(
        startedProjection.contextHandoffs.find((handoff) => handoff.id === reservedHandoffId)
          ?.status,
        "superseded",
      );
      assert.notEqual(startedRun?.contextHandoffId, reservedHandoffId);
      assert.notInclude(turn.message.text, `handoff ${reservedHandoffId}`);
    }).pipe(Effect.provide(Layer.merge(layer, SqlitePersistence.layerMemory)));
  },
);

it.effect(
  "a later same-fork merge-back rebinds the queued reservation so the turn receives the new delta",
  () => {
    const { started, layer } = queuedMergeBackCapture("queued-merge-back-supersede");
    return Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const projectionReads = yield* ProjectionStoreV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const { parentId, parentBusyRunId, forkId } = yield* seedQueuedMergeBack(
        "queued-merge-back-supersede",
      );
      const { queuedRun } = yield* queueParentMergeBackMessage(
        parentId,
        "queued-merge-back-supersede-queue",
      );
      const reservedHandoffId = queuedRun.contextHandoffId;
      assert.isNotNull(reservedHandoffId);

      const newerForkRunId = RunId.make("queued-merge-back-supersede-fork-newer");
      yield* writeParentRun({
        threadId: forkId,
        runId: newerForkRunId,
        ordinal: 2,
        status: "completed",
        text: "MERGE_BACK_NEWER_MARKER",
        stable: true,
      });
      yield* writeParentRun({
        threadId: forkId,
        runId: RunId.make("queued-merge-back-supersede-fork-later"),
        ordinal: 3,
        status: "completed",
        text: "MERGE_BACK_AFTER_SOURCE_POINT",
        stable: true,
      });
      yield* orchestrator({
        type: "thread.merge_back",
        commandId: CommandId.make("queued-merge-back-supersede-newer"),
        sourceThreadId: forkId,
        targetThreadId: parentId,
        sourcePoint: { type: "run", runId: newerForkRunId },
        createdBy: "user",
        creationSource: "web",
      });
      const rebound = yield* projectionReads.getThreadProjection(parentId);
      const reboundRun = rebound.runs.find((run) => run.id === queuedRun.id);
      assert.equal(
        rebound.contextHandoffs.find((handoff) => handoff.id === reservedHandoffId)?.status,
        "superseded",
      );
      assert.notEqual(reboundRun?.contextHandoffId, reservedHandoffId);
      assert.equal(
        rebound.contextHandoffs.find((handoff) => handoff.id === reboundRun?.contextHandoffId)
          ?.status,
        "ready",
      );
      const pending = rebound.contextTransfers.filter(
        (transfer) => transfer.type === "merge_back" && transfer.status === "pending",
      );
      assert.lengthOf(pending, 1);
      assert.equal(pending[0]?.targetRunId, queuedRun.id);
      assert.include(
        rebound.contextHandoffs.find((handoff) => handoff.id === reboundRun?.contextHandoffId)
          ?.summaryText ?? "",
        "MERGE_BACK_NEWER_MARKER",
      );

      const afterSequence = yield* finishBusyRunAndWaitForQueueReaction(
        parentId,
        parentBusyRunId,
        queuedRun.id,
      );
      for (let attempt = 0; attempt < 5; attempt++) {
        yield* worker.drain();
        yield* TestClock.adjust("1 second");
      }
      yield* (yield* EventSink.EventSinkV2)
        .stream({ bounded: true, threadId: parentId, afterSequence, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              event.threadId === parentId &&
              event.payload.id === queuedRun.id &&
              event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
        );
      const turn = yield* Deferred.await(started);
      const startedProjection = yield* projectionReads.getThreadProjection(parentId);
      assert.equal(
        startedProjection.contextHandoffs.find((handoff) => handoff.id === reservedHandoffId)
          ?.status,
        "superseded",
      );
      assert.include(JSON.stringify(turn), "MERGE_BACK_NEWER_MARKER");
      assert.notInclude(JSON.stringify(turn), "MERGE_BACK_AFTER_SOURCE_POINT");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "a later same-fork merge-back that cannot prepare a handoff leaves the queued reservation",
  () => {
    const { started, layer } = queuedMergeBackCapture("queued-merge-back-unresolvable");
    return Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const projectionReads = yield* ProjectionStoreV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const { parentId, parentBusyRunId, forkId } = yield* seedQueuedMergeBack(
        "queued-merge-back-unresolvable",
      );
      const { queued, queuedRun } = yield* queueParentMergeBackMessage(
        parentId,
        "queued-merge-back-unresolvable-queue",
      );
      const reservedHandoffId = queuedRun.contextHandoffId;
      const originalTransfer = queued.contextTransfers.find(
        (transfer) => transfer.type === "merge_back" && transfer.status === "pending",
      );
      assert.isNotNull(reservedHandoffId);
      assert.isDefined(originalTransfer);
      assert.equal(originalTransfer.targetRunId, queuedRun.id);

      const unresolvableForkRunId = RunId.make("queued-merge-back-unresolvable-fork-newer");
      yield* writeParentRun({
        threadId: forkId,
        runId: unresolvableForkRunId,
        ordinal: 2,
        status: "completed",
        text: "MERGE_BACK_UNRESOLVABLE_MARKER",
      });
      const refused = yield* orchestrator({
        type: "thread.merge_back",
        commandId: CommandId.make("queued-merge-back-unresolvable-newer"),
        sourceThreadId: forkId,
        targetThreadId: parentId,
        sourcePoint: { type: "run", runId: unresolvableForkRunId },
        createdBy: "user",
        creationSource: "web",
      }).pipe(Effect.flip);
      assert.equal(refused._tag, "OrchestratorDispatchError");
      assert.include(String(refused.cause), "no resolvable provider thread");

      const afterRefuse = yield* projectionReads.getThreadProjection(parentId);
      const afterRun = afterRefuse.runs.find((run) => run.id === queuedRun.id);
      assert.equal(
        afterRefuse.contextHandoffs.find((handoff) => handoff.id === reservedHandoffId)?.status,
        "ready",
      );
      assert.equal(afterRun?.contextHandoffId, reservedHandoffId);
      const mergeBacks = afterRefuse.contextTransfers.filter(
        (transfer) => transfer.type === "merge_back",
      );
      assert.lengthOf(mergeBacks, 1);
      assert.equal(mergeBacks[0]?.id, originalTransfer.id);
      assert.equal(mergeBacks[0]?.status, "pending");
      assert.equal(mergeBacks[0]?.targetRunId, queuedRun.id);
      assert.isUndefined(
        afterRefuse.contextTransfers.find(
          (transfer) =>
            transfer.type === "merge_back" && transfer.sourcePoint.runId === unresolvableForkRunId,
        ),
      );

      const afterSequence = yield* finishBusyRunAndWaitForQueueReaction(
        parentId,
        parentBusyRunId,
        queuedRun.id,
      );
      for (let attempt = 0; attempt < 5; attempt++) {
        yield* worker.drain();
        yield* TestClock.adjust("1 second");
      }
      yield* (yield* EventSink.EventSinkV2)
        .stream({ bounded: true, threadId: parentId, afterSequence, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              event.threadId === parentId &&
              event.payload.id === queuedRun.id &&
              event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
        );
      const turn = yield* Deferred.await(started);
      const startedProjection = yield* projectionReads.getThreadProjection(parentId);
      const consumed = startedProjection.contextTransfers.find(
        (transfer) => transfer.type === "merge_back",
      );
      assert.equal(consumed?.id, originalTransfer.id);
      assert.equal(consumed?.status, "consumed");
      assert.include(consumed?.resolution, { contextHandoffId: reservedHandoffId });
      assert.equal(
        startedProjection.runs.find((run) => run.id === queuedRun.id)?.contextHandoffId,
        reservedHandoffId,
      );
      assert.include(JSON.stringify(turn), "MERGE_BACK_QUEUED_MARKER");
      assert.notInclude(JSON.stringify(turn), "MERGE_BACK_UNRESOLVABLE_MARKER");
    }).pipe(Effect.provide(layer));
  },
);

const runForkWithFailingNativeSource = (forkFailures: number) => {
  const driver = ProviderDriverKind.make("claudeAgent");
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const modelSelection = { instanceId, model: "test-model" };
  const started = Deferred.makeUnsafe<ProviderAdapterV2TurnInput>();
  let forkCalls = 0;
  const adapter: ProviderRuntimeEntry = {
    instanceId,
    driver,
    continuationKey: `test:instance:${instanceId}`,
    enabled: true,
    getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd: "/tmp/fork-missing-native-source",
            model: modelSelection.model,
            capabilities: ClaudeProviderCapabilitiesV2,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.never,
          ensureThread: ({ threadId, existingProviderThread }) =>
            Effect.succeed({
              ...existingProviderThread!,
              appThreadId: threadId,
              nativeThreadRef: { driver, nativeId: "native-fresh-fork", strength: "strong" },
              status: "idle",
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) => Deferred.succeed(started, turn).pipe(Effect.asVoid),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          rollbackThread: () => Effect.die("unused"),
          forkThread: ({ sourceProviderThread, targetThreadId }) =>
            ++forkCalls <= forkFailures
              ? Effect.fail(
                  new ProviderAdapterForkThreadError({
                    driver,
                    providerThreadId: sourceProviderThread.id,
                    cause:
                      "Session not found: native-deleted-source; authorization=BearerSyntheticSecret",
                  }),
                )
              : Effect.succeed({
                  ...sourceProviderThread,
                  appThreadId: targetThreadId,
                  nativeThreadRef: { driver, nativeId: "native-forked", strength: "strong" },
                  updatedAt: now,
                }),
        } satisfies ProviderAdapterV2SessionRuntime;
      }),
  };
  return Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const projectionReads = yield* ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const now = yield* DateTime.now;
    const sourceThreadId = ThreadId.make("fork-missing-source");
    const targetThreadId = ThreadId.make("fork-missing-target");
    const providerThreadId = ProviderThreadId.make("fork-missing-native-thread");
    const sourceRunId = RunId.make("fork-missing-source-run");
    const userMessageId = MessageId.make("fork-missing-source-message");

    yield* orchestrator({
      type: "thread.create",
      commandId: CommandId.make("fork-missing-create-source"),
      threadId: sourceThreadId,
      projectId: ProjectId.make("fork-missing-project"),
      title: "Fork missing source",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("fork-missing-provider-thread"),
          type: "provider-thread.updated",
          threadId: sourceThreadId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: sourceThreadId,
            ownerNodeId: null,
            nativeThreadRef: { driver, nativeId: "native-deleted-source", strength: "strong" },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make("fork-missing-source-run"),
          type: "run.created",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: sourceRunId,
            threadId: sourceThreadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
        {
          id: EventId.make("fork-missing-user-item"),
          type: "turn-item.updated",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make("fork-missing-user-item"),
            threadId: sourceThreadId,
            runId: sourceRunId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId: userMessageId,
            text: "FORKED_SOURCE_MARKER",
            attachments: [],
          },
        },
      ],
    });
    yield* orchestrator({
      type: "thread.fork",
      commandId: CommandId.make("fork-missing-fork"),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "run", runId: sourceRunId },
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("fork-missing-continue"),
      threadId: targetThreadId,
      messageId: MessageId.make("fork-missing-continue"),
      text: "Continue the fork",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const afterSequence = yield* (yield* EventSink.EventSinkV2).latestSequence({
      threadId: targetThreadId,
    });
    // Run every start attempt so the last one runs with willRetry false.
    for (let attempt = 0; attempt < 5; attempt++) {
      yield* worker.drain();
      yield* TestClock.adjust("1 second");
    }
    yield* (yield* EventSink.EventSinkV2)
      .stream({ bounded: true, threadId: targetThreadId, afterSequence, eventType: "run.updated" })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.updated" &&
            event.threadId === targetThreadId &&
            event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
      );

    const turn = yield* Deferred.await(started);
    const projection = yield* projectionReads.getThreadProjection(targetThreadId);
    assert.deepEqual(
      projection.turnItems.flatMap((item) => (item.type === "error" ? [item.title] : [])),
      [],
    );
    assert.equal(projection.runs[0]?.status, "running");
    return { projection, turn, forkCalls };
  }).pipe(
    Effect.provide(
      ProviderReplayHarness.layerWithRegistry(
        { name: "fork-missing-native-source" },
        TestProviderAdapterRegistry.layerFromAdapters([adapter]),
        { runEffectWorker: false },
      ),
    ),
  );
};

it.effect("a native fork whose source session is gone starts fresh with the source history", () =>
  Effect.gen(function* () {
    const { projection, turn } = yield* runForkWithFailingNativeSource(Number.POSITIVE_INFINITY);
    // Resolving the fork transfer stops later sends from retrying the native fork.
    assert.equal(projection.contextTransfers[0]?.status, "resolved_portable");
    assert.isNull(projection.providerThreads[0]?.forkedFrom);
    assert.include(JSON.stringify(turn), "FORKED_SOURCE_MARKER");
    const notices = projection.turnItems.flatMap((item) =>
      item.type === "system_notice" ? [item.message] : [],
    );
    assert.lengthOf(notices, 1);
    assert.include(notices[0], "Session not found: native-deleted-source");
    assert.notInclude(notices[0], "BearerSyntheticSecret");
  }),
);

it.effect("a native fork that fails before its last attempt still forks natively", () =>
  Effect.gen(function* () {
    const { projection, forkCalls } = yield* runForkWithFailingNativeSource(1);
    assert.equal(forkCalls, 2);
    assert.equal(projection.contextTransfers[0]?.status, "consumed");
    assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "native_fork");
  }),
);
