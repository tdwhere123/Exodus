import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  ModelSelection,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";

import {
  agentAwarenessThreadFromState,
  shellFromState,
  shellIndexLineage,
  shellStatusFromStoredRunStatus,
  threadShellFromProjection,
  visibleItemCountForShell,
  type ShellThreadState,
} from "../../../../../src/execution/engine/projection/shell/shellState.ts";

const t0 = DateTime.makeUnsafe("2026-11-01T00:00:00.000Z");
const t1 = DateTime.makeUnsafe("2026-11-01T00:01:00.000Z");
const t2 = DateTime.makeUnsafe("2026-11-01T00:02:00.000Z");
const t3 = DateTime.makeUnsafe("2026-11-01T00:03:00.000Z");

const projectId = ProjectId.make("project:shell-state");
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

function makeProjection(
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
    userMessageId: MessageId.make(`message:${id}`),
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

function makeUserMessage(
  threadId: ThreadId,
  id: string,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    role: "user",
    text: "Hello",
    attachments: [],
    streaming: false,
    createdBy: "user",
    creationSource: "web",
    createdAt: t0,
    updatedAt: t0,
    ...overrides,
  };
}

describe("shellState", () => {
  it("hides silent idle compaction runs while surfacing failed idle compactions", () => {
    const threadId = ThreadId.make("thread:compaction");
    const thread = makeThread(threadId);
    const userMsg = makeUserMessage(threadId, "msg:user", { updatedAt: t0 });
    const idleMsg = makeUserMessage(threadId, "msg:idle", {
      text: "  /compact  ",
      createdBy: "agent",
      creationSource: "server",
      idleCompaction: "beforeCacheExpires",
      updatedAt: t1,
    });
    const userRun = makeRun(threadId, "run:user", 1, {
      userMessageId: userMsg.id,
      status: "completed",
    });
    const idleRun = makeRun(threadId, "run:idle", 2, {
      userMessageId: idleMsg.id,
      status: "running",
      completedAt: null,
    });

    const hiddenShell = threadShellFromProjection(
      makeProjection(thread, {
        runs: [userRun, idleRun],
        messages: [userMsg, idleMsg],
      }),
    );
    assert.strictEqual(hiddenShell.latestRunId, userRun.id);
    assert.strictEqual(hiddenShell.status, "completed");
    assert.isNull(hiddenShell.activeRunId);

    const failedCompactionItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:compaction-failed"),
      threadId,
      runId: idleRun.id,
      nodeId: idleRun.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "compaction",
      status: "failed",
      title: "Compaction failed",
      startedAt: t1,
      completedAt: t2,
      updatedAt: t2,
      driver: null,
    };
    const failedShell = threadShellFromProjection(
      makeProjection(thread, {
        runs: [userRun, { ...idleRun, status: "failed", completedAt: t2 }],
        messages: [userMsg, idleMsg],
        turnItems: [failedCompactionItem],
      }),
    );
    assert.strictEqual(failedShell.latestRunId, idleRun.id);
    assert.strictEqual(failedShell.status, "failed");
  });

  it("merges waiting secret and link cards with pending runtime requests", () => {
    const threadId = ThreadId.make("thread:waiting-cards");
    const thread = makeThread(threadId);
    const liveRun = makeRun(threadId, "run:live", 1, {
      status: "waiting",
      completedAt: null,
    });
    const pendingInput: OrchestrationV2RuntimeRequest = {
      id: RuntimeRequestId.make("req:input"),
      nodeId: NodeId.make("node:live"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: {
        type: "live",
        providerSessionId: ProviderSessionId.make("ps:1"),
      },
      createdAt: t1,
      resolvedAt: null,
    };
    const secretItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:secret"),
      threadId,
      runId: liveRun.id,
      nodeId: liveRun.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "secret_request",
      status: "waiting",
      title: "API Token",
      startedAt: t2,
      completedAt: null,
      updatedAt: t2,
      label: "API Token",
      reason: "Needed for API access",
      delivery: "file",
      secretStatus: "pending",
    };
    const linkItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:link"),
      threadId,
      runId: null,
      nodeId: NodeId.make("node:link"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      type: "link_request",
      status: "waiting",
      title: "Authorize link",
      startedAt: t1,
      completedAt: null,
      updatedAt: t1,
      label: "Link account",
      reason: "Connect account",
      url: "https://example.com",
      linkStatus: "pending",
    };

    const withSecret = threadShellFromProjection(
      makeProjection(thread, {
        runs: [liveRun],
        runtimeRequests: [pendingInput],
        turnItems: [secretItem],
      }),
    );
    assert.deepEqual(withSecret.pendingRuntimeRequest, {
      id: RuntimeRequestId.make(secretItem.id),
      kind: "user_input",
      createdAt: t2,
      blocking: true,
      userOnly: true,
    });

    // A later user-authored message dismisses a waiting link card.
    const afterUserMessage = threadShellFromProjection(
      makeProjection(thread, {
        runs: [{ ...liveRun, status: "completed", completedAt: t1 }],
        messages: [makeUserMessage(threadId, "msg:later", { createdBy: "user", updatedAt: t3 })],
        turnItems: [linkItem],
      }),
    );
    assert.isNull(afterUserMessage.pendingRuntimeRequest);
  });

  it("counts chained fork visible items excluding runs rolled back before the fork", () => {
    const rootId = ThreadId.make("thread:root");
    const midId = ThreadId.make("thread:mid");
    const leafId = ThreadId.make("thread:leaf");
    const r1 = RunId.make("run:root:1");
    const r2 = RunId.make("run:root:2");
    const r3 = RunId.make("run:mid:1");

    const makeState = (
      thread: OrchestrationV2AppThread,
      itemCount: number,
      runlessItemCount: number,
      runsById: ShellThreadState["runsById"],
      itemCountByRunId: ShellThreadState["itemCountByRunId"],
    ): ShellThreadState => ({
      thread,
      latestRunId: null,
      latestRunStatus: "idle",
      latestRunRequestedAt: null,
      latestRunStartedAt: null,
      latestRunCompletedAt: null,
      latestRunStopRequested: false,
      latestRunBackgroundWake: false,
      activeRunId: null,
      blockedOnThreadWait: false,
      activityRunStatus: null,
      activityRunStartedAt: null,
      lastError: null,
      lastErrorClass: null,
      lastErrorCode: null,
      usageLimitResetAt: null,
      pendingRuntimeRequest: null,
      latestUserMessageAt: null,
      latestUserAuthoredMessageAt: null,
      hasActionableProposedPlan: false,
      pendingBackgroundTasks: [],
      providerInstanceHistory: [],
      goal: null,
      itemCount,
      runlessItemCount,
      updatedAt: thread.updatedAt,
      runsById,
      itemCountByRunId,
    });

    const rootState = makeState(
      makeThread(rootId, { createdAt: t0 }),
      7,
      3,
      new Map([
        [r1, { ordinal: 1, rolledBackAt: null }],
        [r2, { ordinal: 2, rolledBackAt: t1 }],
      ]),
      new Map([
        [r1, 4],
        [r2, 5],
      ]),
    );
    const midState = makeState(
      makeThread(midId, {
        createdAt: t2,
        forkedFrom: { type: "run", threadId: rootId, runId: r2 },
      }),
      2,
      0,
      new Map([[r3, { ordinal: 1, rolledBackAt: null }]]),
      new Map([[r3, 2]]),
    );
    const leafState = makeState(
      makeThread(leafId, {
        createdAt: t3,
        forkedFrom: { type: "run", threadId: midId, runId: r3 },
      }),
      6,
      0,
      new Map(),
      new Map(),
    );

    const statesByThreadId = new Map([
      [rootId, rootState],
      [midId, midState],
      [leafId, leafState],
    ]);
    assert.strictEqual(visibleItemCountForShell({ threadId: rootId, statesByThreadId }), 7);
    // Mid inherits four items from r1 and a fork marker. Runless rows stay local, and r2 was rolled back.
    assert.strictEqual(visibleItemCountForShell({ threadId: midId, statesByThreadId }), 5 + 2);
    // Leaf also inherits the two items from r3 and another fork marker.
    assert.strictEqual(
      visibleItemCountForShell({ threadId: leafId, statesByThreadId }),
      5 + 2 + 1 + 6,
    );
  });

  it("maps stored run statuses, shell lineage, and awareness threads", () => {
    assert.strictEqual(shellStatusFromStoredRunStatus(null), "idle");
    assert.strictEqual(shellStatusFromStoredRunStatus("waiting"), "waiting");
    assert.strictEqual(shellStatusFromStoredRunStatus("unexpected"), "failed");

    const rootId = ThreadId.make("thread:awareness-root");
    const childId = ThreadId.make("thread:awareness-child");
    assert.deepEqual(
      shellIndexLineage({
        relationship_to_parent: "subagent",
        parent_thread_id: rootId,
        root_thread_id: rootId,
        side_chat: 1,
      }),
      {
        parentThreadId: rootId,
        relationshipToParent: "subagent",
        rootThreadId: rootId,
        sideChat: true,
      },
    );

    const thread = makeThread(childId, {
      providerInstanceId,
      activeProviderThreadId: ProviderThreadId.make("pt:1"),
    });
    const state: ShellThreadState = {
      thread,
      latestRunId: RunId.make("run:1"),
      latestRunStatus: "running",
      latestRunRequestedAt: t0,
      latestRunStartedAt: t1,
      latestRunCompletedAt: null,
      latestRunStopRequested: true,
      latestRunBackgroundWake: true,
      activeRunId: RunId.make("run:1"),
      blockedOnThreadWait: false,
      activityRunStatus: "running",
      activityRunStartedAt: t1,
      lastError: null,
      lastErrorClass: null,
      lastErrorCode: null,
      usageLimitResetAt: null,
      pendingRuntimeRequest: null,
      latestUserMessageAt: t0,
      latestUserAuthoredMessageAt: t0,
      hasActionableProposedPlan: true,
      pendingBackgroundTasks: [],
      providerInstanceHistory: [providerInstanceId],
      goal: null,
      itemCount: 3,
      runlessItemCount: 0,
      updatedAt: t1,
      runsById: new Map(),
      itemCountByRunId: new Map(),
    };
    const shell = shellFromState({ state, visibleItemCount: 3 });
    const awareness = agentAwarenessThreadFromState(state);
    assert.strictEqual(awareness.id, shell.id);
    assert.strictEqual(awareness.latestRunStopRequested, true);
    assert.strictEqual(awareness.latestRunBackgroundWake, true);
    assert.strictEqual(awareness.hasActionableProposedPlan, true);
  });
});
