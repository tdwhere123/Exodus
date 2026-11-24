import { assert, describe, it } from "@effect/vitest";
import {
  ContextHandoffId,
  ContextTransferId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  activeLocalTurnItems,
  buildVisibleTurnItems,
  forkInheritedRunOrdinals,
  inheritedRunFork,
  inheritsForkConversation,
  isRolledBackBeforeFork,
  sortMessagesByTurnItemOrder,
  withLocalVisibleTurnItems,
} from "./timelineVisibility.ts";

const t0 = DateTime.makeUnsafe("2026-11-01T00:00:00.000Z");
const t1 = DateTime.makeUnsafe("2026-11-01T00:01:00.000Z");
const t2 = DateTime.makeUnsafe("2026-11-01T00:02:00.000Z");
const t3 = DateTime.makeUnsafe("2026-11-01T00:03:00.000Z");

const projectId = ProjectId.make("project:timeline-visibility");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection: ModelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
};

function makeThread(
  id: string,
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread {
  const threadId = ThreadId.make(id);
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: id,
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: t0,
    updatedAt: t0,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeRun(
  threadId: ThreadId,
  id: string,
  ordinal: number,
  overrides: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  return {
    id: RunId.make(id),
    threadId,
    ordinal,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`msg:${id}`),
    rootNodeId: NodeId.make(`node:${id}`),
    activeAttemptId: null,
    status: "completed",
    requestedAt: t0,
    startedAt: t0,
    completedAt: t1,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  };
}

function makeUserItem(
  threadId: ThreadId,
  id: string,
  runId: RunId | null,
  ordinal: number,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "user_message" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "user_message" }> {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: runId === null ? null : NodeId.make(`node:${runId}`),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: id,
    startedAt: t0,
    completedAt: t0,
    updatedAt: t0,
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: MessageId.make(`msg:${id}`),
    inputIntent: "turn_start",
    text: id,
    attachments: [],
    ...overrides,
  };
}

function makeEmptyProjection(
  thread: OrchestrationV2AppThread,
  overrides: Partial<OrchestrationV2ThreadProjection> = {},
): OrchestrationV2ThreadProjection {
  return {
    thread,
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: thread.updatedAt,
    ...overrides,
  };
}

describe("timelineVisibility", () => {
  it("sorts messages by earliest matching turn item ordinal, then createdAt, then id", () => {
    const threadId = ThreadId.make("thread:sort");
    const mA = {
      id: MessageId.make("msg:b"),
      threadId,
      runId: null,
      nodeId: null,
      role: "user",
      createdBy: "user",
      creationSource: "web",
      text: "b",
      attachments: [],
      streaming: false,
      createdAt: t0,
      updatedAt: t0,
    } satisfies OrchestrationV2ConversationMessage;
    const mB = { ...mA, id: MessageId.make("msg:a"), text: "a", createdAt: t2, updatedAt: t2 };
    const mC = { ...mA, id: MessageId.make("msg:c"), text: "c", createdAt: t1, updatedAt: t1 };

    const items: Array<OrchestrationV2TurnItem> = [
      makeUserItem(threadId, "item:1", null, 1, { messageId: mB.id }),
      makeUserItem(threadId, "item:2", null, 5, { messageId: mB.id }),
    ];

    const sorted = sortMessagesByTurnItemOrder([mA, mB, mC], items);
    assert.deepEqual(
      sorted.map((message) => message.id),
      [mB.id, mA.id, mC.id],
    );
  });

  it("filters local visible turn items and preserves positions", () => {
    const thread = makeThread("thread:local");
    const completedRun = makeRun(thread.id, "run:1", 1);
    const queuedRun = makeRun(thread.id, "run:2", 2, { status: "queued", completedAt: null });
    const rolledBackRun = makeRun(thread.id, "run:3", 3, { status: "rolled_back" });
    const attemptSuperseded: OrchestrationV2RunAttempt = {
      id: RunAttemptId.make("attempt:1"),
      runId: completedRun.id,
      attemptOrdinal: 1,
      rootNodeId: NodeId.make(`node:${completedRun.id}`),
      providerInstanceId,
      providerThreadId: ProviderThreadId.make("pt:1"),
      providerTurnId: null,
      reason: "initial",
      status: "superseded",
      startedAt: t0,
      completedAt: t1,
    };

    const visibleItem = makeUserItem(thread.id, "item:visible", completedRun.id, 0);
    const heldQueuedItem = makeUserItem(thread.id, "item:held", queuedRun.id, 1, {
      inputIntent: "queued_turn",
    });
    const rolledBackItem = makeUserItem(thread.id, "item:rewound", rolledBackRun.id, 2);
    const hiddenInterruptResult: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:interrupt-result"),
      threadId: thread.id,
      runId: completedRun.id,
      nodeId: NodeId.make(`node:${completedRun.id}`),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 3,
      status: "completed",
      title: "Interrupted",
      startedAt: t0,
      completedAt: t0,
      updatedAt: t0,
      type: "run_interrupt_result",
      message: "Interrupted",
    };

    const projection = withLocalVisibleTurnItems(
      makeEmptyProjection(thread, {
        runs: [completedRun, queuedRun, rolledBackRun],
        attempts: [attemptSuperseded],
        turnItems: [visibleItem, heldQueuedItem, rolledBackItem, hiddenInterruptResult],
      }),
    );

    assert.deepEqual(
      activeLocalTurnItems(projection).map((row) => [row.position, row.sourceItemId]),
      [[0, visibleItem.id]],
    );
    assert.deepEqual(projection.visibleTurnItems, activeLocalTurnItems(projection));
  });

  it("distinguishes run forks from side chats and builds inherited timelines across rollbacks", () => {
    const sourceThread = makeThread("thread:source", { historyOrigin: "v1_import" });
    const run1 = makeRun(sourceThread.id, "run:source:1", 1, { completedAt: t1 });
    // Rolled back BEFORE fork creation (t2): excluded from fork inheritance.
    const rolledBackBefore = makeRun(sourceThread.id, "run:source:before", 2, {
      status: "rolled_back",
      completedAt: t1,
    });
    // Rolled back AFTER fork creation (t2): still retained in fork inheritance.
    const rolledBackAfter = makeRun(sourceThread.id, "run:source:after", 3, {
      status: "rolled_back",
      completedAt: t3,
    });

    assert.isTrue(isRolledBackBeforeFork(t1, t2));
    assert.isFalse(isRolledBackBeforeFork(t2, t2));
    assert.isFalse(isRolledBackBeforeFork(null, t2));

    const ordinals = forkInheritedRunOrdinals([run1, rolledBackBefore, rolledBackAfter], t2);
    assert.deepEqual(
      [...ordinals.entries()],
      [
        [run1.id, 1],
        [rolledBackAfter.id, 3],
      ],
    );

    const sideChat = makeThread("thread:side-chat", {
      lineage: {
        parentThreadId: sourceThread.id,
        relationshipToParent: "fork",
        rootThreadId: sourceThread.id,
        sideChat: true,
      },
      forkedFrom: { type: "run", threadId: sourceThread.id, runId: rolledBackAfter.id },
      createdAt: t2,
    });
    assert.isNull(inheritedRunFork(sideChat));

    const forkThread = makeThread("thread:fork", {
      lineage: {
        parentThreadId: sourceThread.id,
        relationshipToParent: "fork",
        rootThreadId: sourceThread.id,
      },
      forkedFrom: { type: "run", threadId: sourceThread.id, runId: rolledBackAfter.id },
      createdAt: t2,
    });
    assert.deepEqual(inheritedRunFork(forkThread), forkThread.forkedFrom);

    const runlessImport = makeUserItem(sourceThread.id, "item:import", null, 0);
    const itemRun1 = makeUserItem(sourceThread.id, "item:run1", run1.id, 1);
    const itemBefore = makeUserItem(sourceThread.id, "item:before", rolledBackBefore.id, 2);
    const itemAfter = makeUserItem(sourceThread.id, "item:after", rolledBackAfter.id, 3);
    const localForkItem = makeUserItem(forkThread.id, "item:fork-local", null, 0);

    const sourceProjection = makeEmptyProjection(sourceThread, {
      runs: [run1, rolledBackBefore, rolledBackAfter],
      turnItems: [runlessImport, itemRun1, itemBefore, itemAfter],
    });
    const forkProjection = makeEmptyProjection(forkThread, {
      turnItems: [localForkItem],
    });

    const visible = buildVisibleTurnItems({
      projection: forkProjection,
      sourceProjection,
    });
    assert.deepEqual(
      visible.map((row) => [row.position, row.visibility, row.sourceThreadId, row.sourceItemId]),
      [
        [0, "inherited", sourceThread.id, runlessImport.id],
        [1, "inherited", sourceThread.id, itemRun1.id],
        [2, "inherited", sourceThread.id, itemAfter.id],
        [3, "synthetic", sourceThread.id, TurnItemId.make(`turn-item:fork:${forkThread.id}`)],
        [4, "local", forkThread.id, localForkItem.id],
      ],
    );

    const offsetVisible = buildVisibleTurnItems({
      projection: forkProjection,
      sourceProjection: null,
      inheritedRowCount: 5,
    });
    assert.deepEqual(
      offsetVisible.map((row) => [row.position, row.visibility, row.sourceItemId]),
      [
        [5, "synthetic", TurnItemId.make(`turn-item:fork:${forkThread.id}`)],
        [6, "local", localForkItem.id],
      ],
    );
  });

  it("checks inheritsForkConversation against portable handoff message presence", () => {
    const sourceId = ThreadId.make("thread:src");
    const runId = RunId.make("run:src:1");
    const fork = makeThread("thread:dst", {
      forkedFrom: { type: "run", threadId: sourceId, runId },
    });
    const handoffId = ContextHandoffId.make("handoff:1");
    const transfer: OrchestrationV2ThreadProjection["contextTransfers"][number] = {
      id: ContextTransferId.make("transfer:1"),
      type: "fork",
      sourceThreadId: sourceId,
      targetThreadId: fork.id,
      sourcePoint: { threadId: sourceId, runId },
      basePoint: null,
      sourceProviderInstanceId: null,
      targetProviderInstanceId: null,
      targetRunId: null,
      status: "resolved_portable",
      resolution: { strategy: "portable_context", contextHandoffId: handoffId },
      createdBy: "user",
      error: null,
      createdAt: t0,
      updatedAt: t0,
      consumedAt: null,
    };

    assert.isFalse(
      inheritsForkConversation({
        thread: fork,
        contextTransfers: [transfer],
        contextHandoffs: [],
      }),
    );
    assert.isTrue(
      inheritsForkConversation({
        thread: fork,
        contextTransfers: [transfer],
        contextHandoffs: [
          {
            id: handoffId,
            threadId: fork.id,
            transferId: transfer.id,
            status: "ready",
            createdAt: t0,
            updatedAt: t0,
            history: {
              messages: [{ role: "user", text: "hi" }],
            },
          } as unknown as OrchestrationV2ThreadProjection["contextHandoffs"][number],
        ],
      }),
    );
    assert.isTrue(
      inheritsForkConversation({
        thread: fork,
        contextTransfers: [],
        contextHandoffs: [],
      }),
    );
  });
});
