import {
  ProjectGrantRequestId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  BindingId,
  Bot,
  BotId,
  CommandId,
  Conversation,
  ConversationId,
  CurrentExecutionBinding,
  DeliveryId,
  ExecutionBindingProjection,
  RunId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { ProjectGrantRequest } from "@exodus/contracts/access";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import { ConversationReadState, ForkProjection } from "@exodus/contracts/conversation";
import { PhysicalResourceOperationProjection } from "@exodus/contracts/host";
import { WorkDeliveryProjection, WorkItemProjection } from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  currentBindingKey,
  foldDomainProjectionStream,
} from "../../../src/protocol/projection/projectionReducer.ts";
import type { PhysicalResourceWaitSummary } from "../../../src/host/admission/subscription.ts";
import {
  selectAllBotsPresence,
  selectBotPresence,
  type BotPresenceJumpTarget,
  type BotPresenceThreadInput,
} from "../../../src/bot/presence/presence.ts";
import { activityFeedItems } from "../../../src/work/attention/attention.ts";

const t0 = "2026-11-26T00:00:00.000Z";
const t1 = "2026-11-26T00:01:00.000Z";
const model = {
  instanceId: ProviderInstanceId.make("pi"),
  model: "anthropic/claude-sonnet",
  effort: "medium" as const,
};

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeConv = Schema.decodeUnknownSync(Conversation);
const decodeGrantRequest = Schema.decodeUnknownSync(ProjectGrantRequest);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrent = Schema.decodeUnknownSync(CurrentExecutionBinding);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeFork = Schema.decodeUnknownSync(ForkProjection);
const decodeReadState = Schema.decodeUnknownSync(ConversationReadState);
const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeResourceOperation = Schema.decodeUnknownSync(PhysicalResourceOperationProjection);

function resourceWaitOperation(runId: RunId) {
  return decodeResourceOperation({
    operationId: `op:${runId}`,
    phase: "waiting",
    waitReason: "memory_headroom",
    requestedBytes: 8,
    estimatedBytes: 8,
    linuxHardLimitBytes: null,
    availableBytes: 1,
    reservedBytes: 0,
    queuePosition: 1,
    epoch: "resource-epoch",
    revision: 1,
    containmentLevel: "host_cooperative",
    executionRef: { runId },
    updatedAt: Date.parse(t1),
  });
}

function presenceFixture() {
  const botA = BotId.make("bot:multi");
  const botArchived = BotId.make("bot:archived");
  const convA = ConversationId.make("conv:multi");
  const bindA = BindingId.make("bind:multi");
  const threadA = ThreadId.make("thread:multi");

  const activeBot = decodeBot({
    botId: botA,
    name: "Multi",
    avatar: null,
    identityColor: "green",
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: true,
    defaultModel: model,
    version: 1,
    createdAt: t0,
    updatedAt: t0,
  });
  const archivedBot = decodeBot({
    botId: botArchived,
    name: "Archived",
    avatar: null,
    identityColor: "slate",
    lifecycle: "archived",
    deletionBarrierAt: null,
    isMain: false,
    defaultModel: null,
    version: 1,
    createdAt: t0,
    updatedAt: t0,
  });
  const runningWork = decodeWorkItem({
    workItemId: WorkItemId.make("work:run"),
    title: "Index logs",
    goal: "Process logs",
    completionCondition: "Indexed",
    origin: {
      conversationId: convA,
      bindingId: bindA,
      messageId: null,
      initiator: { kind: "bot", botId: botA },
      audience: { kind: "bot_private", botId: botA },
    },
    responsibleBotId: botA,
    projectId: null,
    currentAttemptId: null,
    result: null,
    artifacts: [],
    status: "running",
    version: 1,
    createdAt: t0,
    updatedAt: t1,
  });
  const completedWork = decodeWorkItem({
    workItemId: WorkItemId.make("work:done"),
    title: "Audit complete",
    goal: "Audit",
    completionCondition: "Done",
    origin: {
      conversationId: convA,
      bindingId: bindA,
      messageId: null,
      initiator: { kind: "bot", botId: botA },
      audience: { kind: "bot_private", botId: botA },
    },
    responsibleBotId: botA,
    projectId: null,
    currentAttemptId: WorkAttemptId.make("att:done"),
    result: { sourceId: "src:done" as never, revision: 1 as never },
    artifacts: [],
    status: "completed",
    version: 1,
    createdAt: t0,
    updatedAt: t1,
  });
  const waitingWork = decodeWorkItem({
    workItemId: WorkItemId.make("work:wait"),
    title: "Need user confirmation",
    goal: "Confirm",
    completionCondition: "Confirmed",
    origin: {
      conversationId: convA,
      bindingId: bindA,
      messageId: null,
      initiator: { kind: "bot", botId: botA },
      audience: { kind: "bot_private", botId: botA },
    },
    responsibleBotId: botA,
    projectId: null,
    currentAttemptId: null,
    result: null,
    artifacts: [],
    status: "waiting",
    waitingReason: "failed",
    version: 1,
    createdAt: t0,
    updatedAt: t1,
  });
  const approvalWork = decodeWorkItem({
    ...waitingWork,
    workItemId: WorkItemId.make("work:approval"),
    waitingReason: "project_grant_approval",
  });
  const approvalGrantRequest = decodeGrantRequest({
    requestId: ProjectGrantRequestId.make("pgr:approval"),
    targetKind: "worker_dispatch",
    botId: botA,
    projectId: ProjectId.make("project:approval"),
    conversationId: convA,
    workItemId: approvalWork.workItemId,
    status: "pending",
    reason: null,
    decidedAt: null,
    version: 1,
    createdAt: t1,
    updatedAt: t1,
  });
  const unviewedDelivery = decodeWorkDelivery({
    deliveryId: DeliveryId.make("del:done"),
    workItemId: completedWork.workItemId,
    attemptId: WorkAttemptId.make("att:done"),
    targetConversationId: convA,
    targetBindingId: bindA,
    kind: "result_published",
    result: { sourceId: "src:done" as never, revision: 1 as never },
    publishedAt: t1,
    uiDeliveredAt: t1,
    userViewedAt: null,
    observedByRunId: null,
    observedAt: null,
    version: 1,
  });

  const domainState = foldDomainProjectionStream([
    decodeItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: { streamId: "exodus", sequence: 2 },
        bots: [activeBot, archivedBot],
        botReadiness: [{ botId: botA, status: "ready", model, reason: null }],
        grants: [],
        projectGrantRequests: [approvalGrantRequest],
        conversations: [
          decodeConv({
            conversationId: convA,
            kind: "main",
            botId: botA,
            version: 1,
            createdAt: t0,
            updatedAt: t0,
          }),
        ],
        bindings: [
          decodeBinding({
            bindingId: bindA,
            conversationId: convA,
            botId: botA,
            kind: "bot_main",
            generation: 1,
            projectId: null,
            threadId: threadA,
            status: "valid",
            invalidationReason: null,
            version: 1,
            createdAt: t0,
            updatedAt: t0,
          }),
        ],
        currentBindings: [
          decodeCurrent({
            scope: { kind: "conversation", conversationId: convA },
            bindingId: bindA,
            version: 1,
            updatedAt: t0,
          }),
        ],
        workItems: [runningWork, completedWork, waitingWork, approvalWork],
        workDeliveries: [unviewedDelivery],
      },
    }),
  ]);

  const activeRunId = RunId.make("run:active");
  const queuedRunId = RunId.make("run:queued");
  const thread: BotPresenceThreadInput = {
    id: threadA,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    updatedAt: t1,
    runtime: { status: "running", activeRunId },
    runs: [
      { id: activeRunId, status: "running" },
      { id: queuedRunId, status: "queued" },
      { id: RunId.make("run:second-in-queue"), status: "queued" },
    ],
    queuePause: {
      version: 1,
      hold: {
        reason: "user_stop",
        runId: RunId.make("run:stopped"),
        interruptCommandId: CommandId.make("cmd:stop"),
        steerClear: { status: "reconciled", messageIds: [] },
      },
    },
  };
  return {
    domainState,
    botA,
    botArchived,
    convA,
    thread,
    queuedRunId,
    activeBot,
    runningWork,
    completedWork,
    waitingWork,
    approvalWork,
    unviewedDelivery,
  };
}

describe("client-runtime multi-dimensional Bot presence selectors", () => {
  it("exposes a running conversation, paused queue and Worker approval independently", () => {
    const { domainState, botA, botArchived, convA, thread, approvalWork } = presenceFixture();
    const threads = [thread];
    const multiPresence = selectBotPresence({ domainState, botId: botA, threads })!;
    expect(multiPresence.dimensions.conversation).toMatchObject({
      state: "active",
      isRunning: true,
      queuedCount: 2,
      pausedQueueCount: 2,
      isPausedQueue: true,
      resourceWaitReason: null,
    });
    expect(multiPresence.dimensions.backgroundWork).toMatchObject({
      runningCount: 1,
      waitingCount: 2,
      waitingApprovalCount: 1,
      failedCount: 1,
      inProgress: true,
      hasFailure: true,
    });
    expect(multiPresence.dimensions.pendingAttention.count).toBe(2);
    expect(multiPresence.dimensions.pendingAttention.items).toContainEqual(
      expect.objectContaining({
        workItemId: approvalWork.workItemId,
        waitingReason: "project_grant_approval",
      }),
    );
    expect(multiPresence.jumpTargets).toContainEqual({
      kind: "paused_queue",
      conversationId: convA,
      threadId: thread.id,
      pausedCount: 2,
    });
    expect(multiPresence.dimensions.newOutcomes.count).toBe(1);
    expect(multiPresence.dimensions.unread).toEqual({ status: "unknown" });
    expect("count" in multiPresence.dimensions.unread).toBe(false);
    expect(multiPresence.dimensions.unread.count).toBeUndefined();
    expect(multiPresence.dimensions.lifecycle.modelReadiness.status).toBe("ready");
    expect(multiPresence.primaryHint).toEqual({ kind: "pending_attention", count: 2 });

    const allPresence = selectAllBotsPresence({
      domainState,
      threads,
      unreadCountsByBotId: { [botA]: 2 },
    });
    const withKnownUnread = allPresence.find((entry) => entry.bot.botId === botA)!;
    const archivedPresence = allPresence.find((entry) => entry.bot.botId === botArchived)!;
    expect(withKnownUnread.dimensions.unread).toEqual({ status: "known", count: 2 });
    expect(archivedPresence.dimensions.lifecycle.isAnomaly).toBe(true);
    expect(archivedPresence.primaryHint).toEqual({
      kind: "lifecycle_anomaly",
      lifecycle: "archived",
      reason: "archived",
    });
    expect(archivedPresence.jumpTargets).toEqual([
      {
        kind: "lifecycle_anomaly",
        lifecycle: "archived",
        reason: "archived",
        botId: botArchived,
        target: "bot_config",
      },
    ]);
  });

  it("selects the first applicable hint as each higher tier clears", () => {
    const { domainState, botA, thread, activeBot, runningWork, completedWork } = presenceFixture();
    const waitingForModel = {
      ...domainState,
      bots: { ...domainState.bots, [botA]: { ...activeBot, defaultModel: null } },
    };
    const failedThread = { ...thread, runtime: { status: "failed", activeRunId: null } };
    const unreadCountsByBotId = { [botA]: 5 };
    const allSignals = { botId: botA, threads: [failedThread], unreadCountsByBotId };
    const unready = selectBotPresence({ ...allSignals, domainState: waitingForModel })!;
    expect(unready.primaryHint).toEqual({
      kind: "lifecycle_anomaly",
      lifecycle: "active",
      reason: "model_unready",
    });
    expect(unready.dimensions.lifecycle).toMatchObject({ isAnomaly: true, hasModelWarning: true });
    expect(selectBotPresence({ ...allSignals, domainState })?.primaryHint).toEqual({
      kind: "pending_attention",
      count: 2,
    });
    expect(
      selectBotPresence({ ...allSignals, domainState, attentionItems: [] })?.primaryHint,
    ).toEqual({ kind: "failed", count: 2 });

    const healthyWork = {
      ...domainState,
      projectGrantRequests: {},
      workItems: {
        [runningWork.workItemId]: runningWork,
        [completedWork.workItemId]: completedWork,
      },
    };
    const running = { botId: botA, domainState: healthyWork, threads: [thread] };
    expect(selectBotPresence({ ...running, unreadCountsByBotId })?.primaryHint).toEqual({
      kind: "unread",
      count: 5,
    });
    expect(selectBotPresence(running)?.primaryHint).toEqual({ kind: "in_progress", count: 2 });

    const completed = { ...healthyWork, workItems: { [completedWork.workItemId]: completedWork } };
    expect(selectBotPresence({ domainState: completed, botId: botA })?.primaryHint).toEqual({
      kind: "new_outcome",
      count: 1,
    });
    const quiet = selectBotPresence({
      domainState: { ...completed, workDeliveries: {} },
      botId: botA,
    })!;
    expect(quiet.dimensions.conversation.state).toBe("unknown");
    expect(quiet.primaryHint).toBeNull();
  });

  it("anchors a paused Fork while its Bot is replying in Main", () => {
    const { domainState, botA, convA, thread } = presenceFixture();
    const mainBinding = Object.values(domainState.bindings)[0]!;
    const conversationId = ConversationId.make("conv:branch");
    const bindingId = BindingId.make("bind:branch");
    const threadId = ThreadId.make("thread:branch");
    const scope = { kind: "conversation" as const, conversationId };
    const fork = decodeFork({
      forkConversationId: conversationId,
      botId: botA,
      originConversationId: convA,
      originBindingId: mainBinding.bindingId,
      originThreadId: thread.id,
      originCutRunId: null,
      originTurnItemId: null,
      originDisplayOrder: null,
      mode: "summary_continuation",
      projectId: null,
      bindingId,
      threadId,
      modelOverride: null,
      handoffId: null,
      title: "Branch",
      status: "active",
      failureReason: null,
      version: 1,
      createdAt: t0,
      updatedAt: t1,
    });
    const { queuePause, ...mainThread } = thread;
    const forkThread = {
      id: threadId,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      updatedAt: t1,
      runtime: { status: "idle", activeRunId: null },
      runs: [{ id: RunId.make("run:fork-queued"), status: "queued" as const }],
      ...(queuePause === undefined ? {} : { queuePause }),
    };
    const presence = selectBotPresence({
      botId: botA,
      domainState: {
        ...domainState,
        forks: { [conversationId]: fork },
        bindings: {
          ...domainState.bindings,
          [bindingId]: { ...mainBinding, kind: "bot_fork", conversationId, bindingId, threadId },
        },
        currentBindings: {
          ...domainState.currentBindings,
          [currentBindingKey(scope)]: decodeCurrent({
            scope,
            bindingId,
            version: 1,
            updatedAt: t1,
          }),
        },
      },
      threads: [mainThread, forkThread],
    })!;
    expect(presence.dimensions.conversation).toMatchObject({
      conversationId: convA,
      isRunning: true,
      queuedCount: 3,
      pausedQueueCount: 1,
      isPausedQueue: true,
    });
    expect(presence.jumpTargets.filter(({ kind }) => kind === "paused_queue")).toEqual([
      { kind: "paused_queue", conversationId, threadId, pausedCount: 1 },
    ]);
  });

  it("shows a matched run's resource wait separately from queue pause, failure and host pressure", () => {
    const { domainState, botA, convA, thread, queuedRunId } = presenceFixture();
    const operation = resourceWaitOperation(queuedRunId);
    const waitingThread: BotPresenceThreadInput = {
      id: thread.id,
      updatedAt: thread.updatedAt,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      runtime: { status: "queued", activeRunId: null },
      latestRun: { status: "queued", runId: queuedRunId },
    };
    const input = { domainState, botId: botA, threads: [waitingThread] };
    const waiting = selectBotPresence({
      ...input,
      physicalResourceAdmission: { operations: [operation] },
    })!;
    expect(waiting.dimensions.conversation).toMatchObject({
      state: "waiting",
      isRunning: false,
      queuedCount: 1,
      pausedQueueCount: 0,
      isPausedQueue: false,
      resourceWaitReason: "memory_headroom",
    });
    expect(waiting.jumpTargets).toContainEqual({
      kind: "resource_wait",
      conversationId: convA,
      threadId: thread.id,
      reason: "memory_headroom",
    });
    expect(waiting.jumpTargets.map(({ kind }) => kind)).not.toContain("failed_conversation");
    expect(waiting.jumpTargets.map(({ kind }) => kind)).not.toContain("paused_queue");

    const unrelatedWait = selectBotPresence({
      ...input,
      physicalResourceAdmission: { operations: [resourceWaitOperation(RunId.make("run:other"))] },
    })!;
    expect(unrelatedWait.dimensions.conversation.resourceWaitReason).toBeNull();

    const physicalResourceWait: PhysicalResourceWaitSummary = {
      status: "constrained",
      containment: "cgroup_and_host",
      memoryDomain: "cgroup_clamped_host",
      freshnessStatus: "fresh",
      availableBytes: 1,
      totalBytes: 100,
      limitingHeadroomBytes: 1,
      cpuUtilization: null,
      cpuQuotaPercent: null,
      trackedProcessCount: 1,
    };
    expect(
      selectBotPresence({ ...input, physicalResourceWait })?.dimensions.conversation
        .resourceWaitReason,
    ).toBeNull();
    expect(
      selectBotPresence({
        ...input,
        physicalResourceWait,
        threads: [{ ...waitingThread, runtime: { status: "waiting", activeRunId: queuedRunId } }],
      })?.dimensions.conversation.resourceWaitReason,
    ).toBe("host_constrained");
  });

  it("orders and anchors all jump targets even when the lifecycle hint replaces other hints", () => {
    const {
      domainState,
      botA,
      convA,
      thread,
      queuedRunId,
      activeBot,
      approvalWork,
      waitingWork,
      runningWork,
      unviewedDelivery,
    } = presenceFixture();
    const presence = selectBotPresence({
      botId: botA,
      domainState: {
        ...domainState,
        bots: { ...domainState.bots, [botA]: { ...activeBot, defaultModel: null } },
        conversationReadStates: {
          [convA]: decodeReadState({
            conversationId: convA,
            conversationKind: "main",
            cursor: null,
            unreadCount: 3,
            firstUnreadAnchor: null,
            lastDeviceSource: null,
            version: 1,
            markedAt: null,
            updatedAt: t1,
          }),
        },
      },
      threads: [{ ...thread, runtime: { status: "failed", activeRunId: null } }],
      physicalResourceAdmission: { operations: [resourceWaitOperation(queuedRunId)] },
    })!;
    const expected: ReadonlyArray<BotPresenceJumpTarget> = [
      {
        kind: "lifecycle_anomaly",
        botId: botA,
        lifecycle: "active",
        reason: "model_unready",
        target: "model_settings",
      },
      {
        kind: "pending_attention",
        attentionItemId: "project-grant-request:pgr:approval",
        conversationId: convA,
        workItemId: approvalWork.workItemId,
        target: { kind: "background-work", filter: { workItemId: approvalWork.workItemId } },
      },
      {
        kind: "pending_attention",
        attentionItemId: `work-waiting:${waitingWork.workItemId}`,
        conversationId: convA,
        workItemId: waitingWork.workItemId,
        target: { kind: "background-work", filter: { workItemId: waitingWork.workItemId } },
      },
      { kind: "paused_queue", conversationId: convA, threadId: thread.id, pausedCount: 2 },
      {
        kind: "resource_wait",
        conversationId: convA,
        threadId: thread.id,
        reason: "memory_headroom",
      },
      { kind: "failed_work", workItemId: waitingWork.workItemId },
      { kind: "failed_conversation", conversationId: convA, threadId: thread.id },
      { kind: "unread", conversationId: convA, count: 3 },
      { kind: "background_work", workItemId: approvalWork.workItemId },
      { kind: "background_work", workItemId: runningWork.workItemId },
      {
        kind: "new_outcome",
        deliveryId: unviewedDelivery.deliveryId,
        workItemId: unviewedDelivery.workItemId,
      },
    ];
    expect(presence.jumpTargets).toEqual(expected);
  });

  it("wakes the initiating Bot for an unconfirmed Worker instead of leaving it in progress", () => {
    const { domainState, botA, waitingWork, unviewedDelivery } = presenceFixture();
    const unknownWork = decodeWorkItem({
      ...waitingWork,
      workItemId: WorkItemId.make("work:unknown"),
      title: "Unconfirmed worker",
      waitingReason: "unknown_outcome",
    });
    const notice = decodeWorkDelivery({
      ...unviewedDelivery,
      deliveryId: DeliveryId.make("del:unknown"),
      workItemId: unknownWork.workItemId,
      attemptId: WorkAttemptId.make("att:unknown"),
      kind: "waiting_notice",
      result: null,
    });
    const state = {
      ...domainState,
      workItems: { ...domainState.workItems, [unknownWork.workItemId]: unknownWork },
      workDeliveries: { ...domainState.workDeliveries, [notice.deliveryId]: notice },
    };
    const presence = selectBotPresence({ botId: botA, domainState: state, threads: [] })!;
    expect(
      presence.jumpTargets.some(
        (target) =>
          target.kind === "background_work" && target.workItemId === unknownWork.workItemId,
      ),
    ).toBe(false);
    expect(presence.jumpTargets).toContainEqual({
      kind: "new_outcome",
      deliveryId: notice.deliveryId,
      workItemId: unknownWork.workItemId,
    });
    const wake = activityFeedItems({ domainState: state, botId: botA }).find(
      (item) => item.id === `work-delivery:${notice.deliveryId}`,
    );
    expect(wake?.wakesModel).toBe(true);
    const seen = {
      ...state,
      workDeliveries: {
        ...state.workDeliveries,
        [notice.deliveryId]: { ...notice, observedByRunId: RunId.make("run:parent") },
      },
    };
    expect(
      activityFeedItems({ domainState: seen, botId: botA }).find(
        (item) => item.id === `work-delivery:${notice.deliveryId}`,
      )?.wakesModel,
    ).toBe(false);
  });

  it("derives Bot unread presence from conversationReadStates across Main and active Forks while ignoring archived Forks and Rooms", () => {
    const botA = BotId.make("bot:read-a");
    const botB = BotId.make("bot:read-b");
    const convMainA = ConversationId.make("conv:read-main-a");
    const convForkActiveA = ConversationId.make("conv:read-fork-active-a");
    const convForkArchivedA = ConversationId.make("conv:read-fork-archived-a");
    const convMainB = ConversationId.make("conv:read-main-b");
    const convRoom = ConversationId.make("conv:read-room");
    const bindMainA = BindingId.make("bind:read-main-a");
    const bindForkActiveA = BindingId.make("bind:read-fork-active-a");
    const bindForkArchivedA = BindingId.make("bind:read-fork-archived-a");
    const threadMainA = ThreadId.make("thread:read-main-a");
    const threadForkActiveA = ThreadId.make("thread:read-fork-active-a");
    const threadForkArchivedA = ThreadId.make("thread:read-fork-archived-a");

    const botRecordA = decodeBot({
      botId: botA,
      name: "ReadA",
      avatar: null,
      identityColor: "green",
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      defaultModel: model,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const botRecordB = decodeBot({
      botId: botB,
      name: "ReadB",
      avatar: null,
      identityColor: "blue",
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: false,
      defaultModel: model,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });

    const domainState = foldDomainProjectionStream([
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "exodus", sequence: 10 },
          bots: [botRecordA, botRecordB],
          botReadiness: [botA, botB].map((botId) => ({
            botId,
            status: "ready",
            model,
            reason: null,
          })),
          grants: [],
          conversations: [
            decodeConv({
              conversationId: convMainA,
              kind: "main",
              botId: botA,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
            decodeConv({
              conversationId: convForkActiveA,
              kind: "fork",
              botId: botA,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
            decodeConv({
              conversationId: convForkArchivedA,
              kind: "fork",
              botId: botA,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
            decodeConv({
              conversationId: convMainB,
              kind: "main",
              botId: botB,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
            decodeConv({
              conversationId: convRoom,
              kind: "room",
              roomId: "room:read-1",
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          bindings: [],
          currentBindings: [],
          forks: [
            decodeFork({
              forkConversationId: convForkActiveA,
              botId: botA,
              originConversationId: convMainA,
              originBindingId: bindMainA,
              originThreadId: threadMainA,
              originCutRunId: null,
              originTurnItemId: null,
              originDisplayOrder: null,
              mode: "summary_continuation",
              projectId: null,
              bindingId: bindForkActiveA,
              threadId: threadForkActiveA,
              modelOverride: null,
              handoffId: null,
              title: "Active Fork",
              status: "active",
              failureReason: null,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
            decodeFork({
              forkConversationId: convForkArchivedA,
              botId: botA,
              originConversationId: convMainA,
              originBindingId: bindMainA,
              originThreadId: threadMainA,
              originCutRunId: null,
              originTurnItemId: null,
              originDisplayOrder: null,
              mode: "summary_continuation",
              projectId: null,
              bindingId: bindForkArchivedA,
              threadId: threadForkArchivedA,
              modelOverride: null,
              handoffId: null,
              title: "Archived Fork",
              status: "archived",
              failureReason: null,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          conversationReadStates: [
            decodeReadState({
              conversationId: convMainA,
              conversationKind: "main",
              cursor: null,
              unreadCount: 2,
              firstUnreadAnchor: null,
              lastDeviceSource: null,
              version: 1,
              markedAt: null,
              updatedAt: t1,
            }),
            decodeReadState({
              conversationId: convForkActiveA,
              conversationKind: "fork",
              cursor: null,
              unreadCount: 3,
              firstUnreadAnchor: null,
              lastDeviceSource: null,
              version: 1,
              markedAt: null,
              updatedAt: t1,
            }),
            decodeReadState({
              conversationId: convForkArchivedA,
              conversationKind: "fork",
              cursor: null,
              unreadCount: 9,
              firstUnreadAnchor: null,
              lastDeviceSource: null,
              version: 1,
              markedAt: null,
              updatedAt: t1,
            }),
            decodeReadState({
              conversationId: convRoom,
              conversationKind: "room",
              cursor: null,
              unreadCount: 11,
              firstUnreadAnchor: null,
              lastDeviceSource: null,
              version: 1,
              markedAt: null,
              updatedAt: t1,
            }),
          ],
        },
      }),
    ]);

    const all = selectAllBotsPresence({ domainState });
    const presenceA = all.find((entry) => entry.bot.botId === botA)!;
    const presenceB = all.find((entry) => entry.bot.botId === botB)!;

    expect(presenceA.dimensions.unread).toEqual({ status: "known", count: 5 });
    expect(presenceA.primaryHint).toEqual({ kind: "unread", count: 5 });
    expect(presenceA.jumpTargets).toEqual([
      { kind: "unread", conversationId: convMainA, count: 2 },
      { kind: "unread", conversationId: convForkActiveA, count: 3 },
    ]);
    expect(presenceB.dimensions.unread).toEqual({ status: "unknown" });
    expect(presenceB.primaryHint).toBeNull();
    expect(presenceB.jumpTargets).toEqual([]);

    // Hydrated read-state with 0 unread reports { status: "known", count: 0 }, not "unknown".
    const caughtUpState = foldDomainProjectionStream(
      [
        decodeItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 11 },
            event: {
              eventId: "evt:caught-up",
              requestId: null,
              occurredAt: t1,
              change: {
                kind: "upsert",
                entity: {
                  entity: "conversation_read_state",
                  value: decodeReadState({
                    conversationId: convMainB,
                    conversationKind: "main",
                    cursor: null,
                    unreadCount: 0,
                    firstUnreadAnchor: null,
                    lastDeviceSource: null,
                    version: 1,
                    markedAt: t1,
                    updatedAt: t1,
                  }),
                },
              },
            },
          },
        }),
      ],
      domainState,
    );
    const caughtUpB = selectBotPresence({ domainState: caughtUpState, botId: botB })!;
    expect(caughtUpB.dimensions.unread).toEqual({ status: "known", count: 0 });
    expect(caughtUpB.primaryHint).toBeNull();

    // Explicit unreadCountsByBotId override takes precedence over derived read states.
    const overriddenA = selectBotPresence({
      domainState,
      botId: botA,
      unreadCountsByBotId: { [botA]: 1 },
    })!;
    expect(overriddenA.dimensions.unread).toEqual({ status: "known", count: 1 });
    expect(overriddenA.primaryHint).toEqual({ kind: "unread", count: 1 });
  });

  it("preserves unknown total unread when Main or active Fork readState is partially hydrated", () => {
    const botPartial = BotId.make("bot:read-partial");
    const convMain = ConversationId.make("conv:read-partial-main");
    const convFork = ConversationId.make("conv:read-partial-fork");
    const bindMain = BindingId.make("bind:read-partial-main");
    const bindFork = BindingId.make("bind:read-partial-fork");
    const threadMain = ThreadId.make("thread:read-partial-main");
    const threadFork = ThreadId.make("thread:read-partial-fork");

    const baseState = foldDomainProjectionStream([
      decodeItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "exodus", sequence: 20 },
          bots: [
            decodeBot({
              botId: botPartial,
              name: "Partial",
              avatar: null,
              identityColor: "teal",
              lifecycle: "active",
              deletionBarrierAt: null,
              isMain: false,
              defaultModel: model,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          botReadiness: [{ botId: botPartial, status: "ready", model, reason: null }],
          grants: [],
          conversations: [
            decodeConv({
              conversationId: convMain,
              kind: "main",
              botId: botPartial,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
            decodeConv({
              conversationId: convFork,
              kind: "fork",
              botId: botPartial,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          bindings: [],
          currentBindings: [],
          forks: [
            decodeFork({
              forkConversationId: convFork,
              botId: botPartial,
              originConversationId: convMain,
              originBindingId: bindMain,
              originThreadId: threadMain,
              originCutRunId: null,
              originTurnItemId: null,
              originDisplayOrder: null,
              mode: "summary_continuation",
              projectId: null,
              bindingId: bindFork,
              threadId: threadFork,
              modelOverride: null,
              handoffId: null,
              title: "Active Fork",
              status: "active",
              failureReason: null,
              version: 1,
              createdAt: t0,
              updatedAt: t0,
            }),
          ],
          conversationReadStates: [
            decodeReadState({
              conversationId: convMain,
              conversationKind: "main",
              cursor: null,
              unreadCount: 0,
              firstUnreadAnchor: null,
              lastDeviceSource: null,
              version: 1,
              markedAt: t1,
              updatedAt: t1,
            }),
          ],
        },
      }),
    ]);

    // Main readState is known (0), active Fork readState is missing -> must stay unknown.
    const forkMissing = selectBotPresence({ domainState: baseState, botId: botPartial })!;
    expect(forkMissing.dimensions.unread).toEqual({ status: "unknown" });
    expect("count" in forkMissing.dimensions.unread).toBe(false);
    expect(forkMissing.primaryHint).toBeNull();

    // Active Fork readState is known (0), Main readState is missing -> must also stay unknown.
    const mainMissingState = {
      ...baseState,
      conversationReadStates: {
        [convFork]: decodeReadState({
          conversationId: convFork,
          conversationKind: "fork",
          cursor: null,
          unreadCount: 0,
          firstUnreadAnchor: null,
          lastDeviceSource: null,
          version: 1,
          markedAt: t1,
          updatedAt: t1,
        }),
      },
    };
    const mainMissing = selectBotPresence({ domainState: mainMissingState, botId: botPartial })!;
    expect(mainMissing.dimensions.unread).toEqual({ status: "unknown" });

    // Once all counted conversations have loaded readStates, unread resolves to known.
    const fullyHydratedState = {
      ...baseState,
      conversationReadStates: {
        ...baseState.conversationReadStates,
        ...mainMissingState.conversationReadStates,
      },
    };
    const fullyHydrated = selectBotPresence({
      domainState: fullyHydratedState,
      botId: botPartial,
    })!;
    expect(fullyHydrated.dimensions.unread).toEqual({ status: "known", count: 0 });
  });
});
