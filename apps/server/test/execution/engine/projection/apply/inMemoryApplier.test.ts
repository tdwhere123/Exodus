import { assert, describe, it } from "@effect/vitest";
import {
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
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";

import {
  applyToProjection,
  attributePendingBackgroundTasks,
  emptyProjection,
  upsertProviderTurn,
} from "../../../../../src/execution/engine/projection/apply/inMemoryApplier.ts";

const threadId = ThreadId.make("thread:in-memory-applier");
const projectId = ProjectId.make("project:in-memory-applier");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };
const createdAt = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");

const makeCreatedEvent = () => ({
  id: EventId.make("event:created"),
  type: "thread.created" as const,
  threadId,
  occurredAt: createdAt,
  payload: {
    createdBy: "user" as const,
    creationSource: "web" as const,
    id: threadId,
    projectId,
    title: "Initial",
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  },
});

describe("inMemoryApplier", () => {
  it("preserves recorded run fields and output across subsequent run lifecycle updates", () => {
    const runId = RunId.make("run:recorded-fields");
    const rootNodeId = NodeId.make("node:recorded-fields");
    const baseRun: OrchestrationV2Run = {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("message:user"),
      rootNodeId,
      activeAttemptId: null,
      status: "running",
      requestedAt: createdAt,
      startedAt: createdAt,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };

    let projection = emptyProjection(makeCreatedEvent());
    projection = applyToProjection(projection, {
      id: EventId.make("event:run-created"),
      type: "run.created",
      threadId,
      runId,
      nodeId: rootNodeId,
      driver,
      providerInstanceId,
      occurredAt: createdAt,
      payload: baseRun,
    });
    const output = { value: { summary: "done" }, submittedAt: DateTime.formatIso(createdAt) };
    projection = applyToProjection(projection, {
      id: EventId.make("event:run-output"),
      type: "run.output-submitted",
      threadId,
      runId,
      occurredAt: createdAt,
      payload: { runId, output },
    });
    projection = applyToProjection(projection, {
      id: EventId.make("event:run-bg-cancelled"),
      type: "run.background-work-cancelled",
      threadId,
      runId,
      occurredAt: createdAt,
      payload: {
        runId,
        restartCancelledBackgroundWork: [{ kind: "task", id: "bg-1", label: "watcher" }],
      },
    });
    const completedAt = DateTime.add(createdAt, { minutes: 2 });
    projection = applyToProjection(projection, {
      id: EventId.make("event:run-completed"),
      type: "run.updated",
      threadId,
      runId,
      nodeId: rootNodeId,
      driver,
      providerInstanceId,
      occurredAt: completedAt,
      payload: {
        ...baseRun,
        status: "completed",
        completedAt,
      },
    });

    const updated = projection.runs[0]!;
    assert.deepEqual(updated.output, output);
    assert.deepEqual(updated.restartCancelledBackgroundWork, [
      { kind: "task", id: "bg-1", label: "watcher" },
    ]);
  });

  it("preserves subagent completionDelivery when lifecycle updates omit it", () => {
    const subagentId = NodeId.make("node:subagent");
    const runId = RunId.make("run:subagent");
    const baseSubagent: OrchestrationV2Subagent = {
      id: subagentId,
      threadId,
      runId,
      parentNodeId: NodeId.make("node:root"),
      status: "completed",
      startedAt: createdAt,
      completedAt: createdAt,
      origin: "app_owned",
      createdBy: "agent",
      driver,
      providerInstanceId,
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: null,
      prompt: "work",
      title: "worker",
      model: null,
      completionDelivery: { state: "delivered", observedByRunId: null },
      result: null,
      updatedAt: createdAt,
    };

    let projection = emptyProjection(makeCreatedEvent());
    projection = applyToProjection(projection, {
      id: EventId.make("event:subagent-1"),
      type: "subagent.updated",
      threadId,
      runId,
      nodeId: subagentId,
      driver,
      providerInstanceId,
      occurredAt: createdAt,
      payload: baseSubagent,
    });
    projection = applyToProjection(projection, {
      id: EventId.make("event:subagent-2"),
      type: "subagent.updated",
      threadId,
      runId,
      nodeId: subagentId,
      driver,
      providerInstanceId,
      occurredAt: DateTime.add(createdAt, { minutes: 1 }),
      payload: {
        ...baseSubagent,
        completionDelivery: undefined,
        result: "finished",
      },
    });

    assert.deepEqual(projection.subagents[0]?.completionDelivery, {
      state: "delivered",
      observedByRunId: null,
    });
  });

  it("attributes pending background tasks to their originating run and preserves turn tokenUsage", () => {
    const firstRunId = RunId.make("run:first");
    const secondRunId = RunId.make("run:second");
    const baseThread: OrchestrationV2ProviderThread = {
      id: ProviderThreadId.make("provider-thread:1"),
      appThreadId: threadId,
      ownerNodeId: null,
      driver,
      providerInstanceId,
      providerSessionId: ProviderSessionId.make("session:1"),
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "active",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      pendingBackgroundTasks: [{ taskId: "bg-a", description: "A", kind: "background_task" }],
      createdAt,
      updatedAt: createdAt,
    };

    const first = attributePendingBackgroundTasks(baseThread, undefined, firstRunId);
    assert.equal(first.pendingBackgroundTasks?.[0]?.runId, firstRunId);

    const second = attributePendingBackgroundTasks(
      {
        ...baseThread,
        pendingBackgroundTasks: [
          { taskId: "bg-a", description: "A", kind: "background_task" },
          { taskId: "bg-b", description: "B", kind: "background_task" },
        ],
      },
      first,
      secondRunId,
    );
    assert.deepEqual(
      second.pendingBackgroundTasks?.map((task) => [task.taskId, task.runId]),
      [
        ["bg-a", firstRunId],
        ["bg-b", secondRunId],
      ],
    );

    const turnId = ProviderTurnId.make("turn:1");
    const initialTurn: OrchestrationV2ProviderTurn = {
      id: turnId,
      providerThreadId: baseThread.id,
      nodeId: NodeId.make("node:turn"),
      runAttemptId: RunAttemptId.make("attempt:1"),
      nativeTurnRef: null,
      ordinal: 1,
      status: "running",
      startedAt: createdAt,
      completedAt: null,
      tokenUsage: {
        usedTokens: 42,
        inputTokens: 30,
        outputTokens: 12,
        updatedAt: DateTime.formatIso(createdAt),
      },
    };
    const mergedTurns = upsertProviderTurn([initialTurn], {
      ...initialTurn,
      status: "completed",
      completedAt: DateTime.add(createdAt, { seconds: 5 }),
      tokenUsage: undefined,
    });
    assert.deepEqual(mergedTurns[0]?.tokenUsage, initialTurn.tokenUsage);
  });

  it("preserves thread timestamps on visit and reorder events", () => {
    const later = DateTime.add(createdAt, { minutes: 10 });
    const created = makeCreatedEvent();
    const initial = emptyProjection(created);

    const visited = applyToProjection(initial, {
      id: EventId.make("event:visit"),
      type: "thread.visit-recorded",
      threadId,
      occurredAt: later,
      payload: { lastVisitedAt: later },
    });
    assert.deepEqual(visited.updatedAt, createdAt);
    assert.deepEqual(visited.thread.lastVisitedAt, later);

    const reordered = applyToProjection(initial, {
      id: EventId.make("event:reorder"),
      type: "thread.active-reordered",
      threadId,
      occurredAt: later,
      payload: { ...created.payload, activeOrderKey: "a" },
    });
    assert.deepEqual(reordered.updatedAt, createdAt);
  });
});
