import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  NodeId,
  RuntimeRequestId,
  ProviderSessionId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
} from "../../../src/protocol/projection/projectionReducer.ts";
import {
  isObservedByParentRun,
  isUiDelivered,
  isUserViewed,
  selectCurrentWorkAttempt,
  selectLatestWorkDeliveryForItem,
  selectWorkAttemptsForItem,
  selectWorkDelegationRowsL1,
  selectWorkDeliveriesForItem,
  selectWorkItemById,
  selectWorkItemsByOriginBinding,
  selectWorkItemsByOriginConversation,
} from "../../../src/work/item/selectors.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const t2 = "2026-11-26T00:01:00.000Z";
const t3 = "2026-11-26T00:02:00.000Z";

const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkAttempt = Schema.decodeUnknownSync(WorkAttemptProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);

const botId = BotId.make("bot-1");
const convMain = ConversationId.make("conv-main");
const convRoom = ConversationId.make("conv-room");
const bindMain = BindingId.make("bind-main");
const bindRoom = BindingId.make("bind-room");
const projectId = ProjectId.make("proj-1");
const work1 = WorkItemId.make("work-1");
const work2 = WorkItemId.make("work-2");
const workRejected = WorkItemId.make("work-rejected");
const att1 = WorkAttemptId.make("att-1");
const att2 = WorkAttemptId.make("att-2");
const del1 = DeliveryId.make("del-1");
const del2 = DeliveryId.make("del-2");
const delLate = DeliveryId.make("del-late");
const childThread1 = ThreadId.make("thread-worker-1");
const childThread2 = ThreadId.make("thread-worker-2");

describe("Work client-runtime selectors", () => {
  it("selects WorkItems by origin, resolves current Attempt, preserves independent delivery/view states, and derives L1 rows", () => {
    const item1 = decodeWorkItem({
      workItemId: work1,
      title: "Refactor parser",
      goal: "Split parser modules",
      completionCondition: "Unit tests green",
      origin: {
        conversationId: convMain,
        bindingId: bindMain,
        messageId: null,
        initiator: { kind: "bot", botId },
        audience: { kind: "bot_private", botId },
      },
      responsibleBotId: botId,
      projectId,
      currentAttemptId: att2,
      result: { sourceId: "src-1", revision: 1 },
      artifacts: [],
      status: "completed",
      version: 3,
      createdAt: timestamp,
      updatedAt: t2,
    });
    const item2 = decodeWorkItem({
      workItemId: work2,
      title: null,
      goal: "Inspect Room permissions",
      completionCondition: "Decision received",
      origin: {
        conversationId: convRoom,
        bindingId: bindRoom,
        messageId: "msg-1",
        initiator: { kind: "bot", botId },
        audience: { kind: "room", roomId: "room-1" },
      },
      responsibleBotId: botId,
      projectId: null,
      currentAttemptId: att1,
      result: null,
      artifacts: [],
      status: "waiting",
      waitingReason: "user_decision",
      version: 2,
      createdAt: t2,
      updatedAt: t2,
    });
    const itemRejected = decodeWorkItem({
      workItemId: workRejected,
      title: "Access restricted repo",
      goal: "Inspect restricted repo",
      completionCondition: "Report written",
      origin: {
        conversationId: convMain,
        bindingId: bindMain,
        messageId: null,
        initiator: { kind: "bot", botId },
        audience: { kind: "bot_private", botId },
      },
      responsibleBotId: botId,
      projectId,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "rejected",
      rejectionReason: "Project grant denied by user",
      version: 1,
      createdAt: t3,
      updatedAt: t3,
    });
    const attempt1 = decodeWorkAttempt({
      attemptId: att1,
      workItemId: work2,
      attemptOrdinal: 1,
      bindingId: "bind-worker-1",
      childThreadId: childThread1,
      launchMode: "parent_run_delegation",
      parentRunId: "run-parent-1",
      delegatedTaskId: "node-1",
      runId: "run-child-1",
      executionSnapshotId: null,
      phase: "result_pending",
      terminalOutcome: null,
      result: null,
      failureReason: null,
      isArchivedLateResult: false,
      version: 2,
      createdAt: t2,
      updatedAt: t2,
    });
    const attempt2 = decodeWorkAttempt({
      attemptId: att2,
      workItemId: work1,
      attemptOrdinal: 2,
      bindingId: "bind-worker-2",
      childThreadId: childThread2,
      launchMode: "idle_standalone",
      parentRunId: null,
      delegatedTaskId: null,
      runId: "run-child-2",
      executionSnapshotId: null,
      phase: "result_committed",
      terminalOutcome: "completed",
      result: { sourceId: "src-1", revision: 1 },
      failureReason: null,
      isArchivedLateResult: false,
      version: 2,
      createdAt: t2,
      updatedAt: t2,
    });
    const staleAttempt = decodeWorkAttempt({
      attemptId: "att-0",
      workItemId: work1,
      attemptOrdinal: 1,
      bindingId: "bind-worker-0",
      childThreadId: "thread-worker-0",
      launchMode: "idle_standalone",
      parentRunId: null,
      delegatedTaskId: null,
      runId: "run-child-0",
      executionSnapshotId: null,
      phase: "result_committed",
      terminalOutcome: "completed",
      result: { sourceId: "src-stale", revision: 1 },
      failureReason: null,
      isArchivedLateResult: true,
      version: 3,
      createdAt: timestamp,
      updatedAt: t3,
    });

    const authoritativeDelivery = decodeWorkDelivery({
      deliveryId: del2,
      workItemId: work1,
      attemptId: att2,
      targetConversationId: convMain,
      targetBindingId: bindMain,
      kind: "result_published",
      result: { sourceId: "src-1", revision: 1 },
      publishedAt: t2,
      uiDeliveredAt: t2,
      userViewedAt: null,
      observedByRunId: null,
      observedAt: null,
      version: 2,
    });
    // Late archived delivery arriving later must NOT hijack L1 row's current delivery.
    const lateArchivedDelivery = decodeWorkDelivery({
      deliveryId: delLate,
      workItemId: work1,
      attemptId: "att-0",
      targetConversationId: convMain,
      targetBindingId: bindMain,
      kind: "archived_late_result",
      result: { sourceId: "src-stale", revision: 1 },
      publishedAt: t3,
      uiDeliveredAt: null,
      userViewedAt: null,
      observedByRunId: null,
      observedAt: null,
      version: 1,
    });
    const observedDelivery = decodeWorkDelivery({
      deliveryId: del1,
      workItemId: work2,
      attemptId: att1,
      targetConversationId: convRoom,
      targetBindingId: bindRoom,
      kind: "waiting_notice",
      result: null,
      publishedAt: t2,
      uiDeliveredAt: t2,
      userViewedAt: t3,
      observedByRunId: RunId.make("run-parent-2"),
      observedAt: t3,
      version: 4,
    });

    const state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          workItems: [itemRejected, item2, item1],
          workAttempts: [attempt2, staleAttempt, attempt1],
          workDeliveries: [lateArchivedDelivery, authoritativeDelivery, observedDelivery],
        },
      }),
    );

    expect(selectWorkItemById(state, work1)).toEqual(item1);
    expect(selectWorkItemsByOriginConversation(state, convMain).map((w) => w.workItemId)).toEqual([
      work1,
      workRejected,
    ]);
    expect(selectWorkItemsByOriginBinding(state, bindRoom).map((w) => w.workItemId)).toEqual([
      work2,
    ]);
    expect(selectWorkAttemptsForItem(state, work1).map((a) => a.attemptOrdinal)).toEqual([1, 2]);
    expect(selectCurrentWorkAttempt(state, work1)?.attemptId).toBe(att2);
    expect(selectWorkDeliveriesForItem(state, work1).map((d) => d.deliveryId)).toEqual([
      del2,
      delLate,
    ]);
    expect(selectLatestWorkDeliveryForItem(state, work1)?.deliveryId).toBe(del2);

    // UI delivery, user viewed, and parent Run observation stay strictly independent.
    expect(isUiDelivered(authoritativeDelivery)).toBe(true);
    expect(isUserViewed(authoritativeDelivery)).toBe(false);
    expect(isObservedByParentRun(authoritativeDelivery)).toBe(false);
    expect(isUiDelivered(observedDelivery)).toBe(true);
    expect(isUserViewed(observedDelivery)).toBe(true);
    expect(isObservedByParentRun(observedDelivery)).toBe(true);
    expect(isObservedByParentRun(null)).toBe(false);

    const approval = {
      id: RuntimeRequestId.make("approval"),
      nodeId: NodeId.make("approval-node"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "permission",
      status: "pending",
      responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
      createdAt: DateTime.makeUnsafe(t2),
      resolvedAt: null,
    } as const;
    const rows = selectWorkDelegationRowsL1(state, {
      threadDetailsByThreadId: {
        [childThread1]: { runtimeRequests: [approval] },
        // A stale live request cannot put completed work back into pending attention.
        [childThread2]: { runtimeRequests: [{ ...approval, id: RuntimeRequestId.make("old") }] },
      },
    });
    expect(rows).toEqual([
      {
        kind: "work_delegation",
        workItemId: work1,
        currentAttemptId: att2,
        responsibleBotId: botId,
        originConversationId: convMain,
        originBindingId: bindMain,
        originMessageId: null,
        title: "Refactor parser",
        goal: "Split parser modules",
        completionCondition: "Unit tests green",
        projectId,
        status: "completed",
        waitingReason: null,
        rejectionReason: null,
        result: { sourceId: "src-1", revision: 1 },
        artifacts: [],
        latestDeliveryId: del2,
        publishedAt: t2,
        uiDeliveredAt: t2,
        userViewedAt: null,
        hasPendingHumanRequest: false,
        version: 3,
      },
      {
        kind: "work_delegation",
        workItemId: work2,
        currentAttemptId: att1,
        responsibleBotId: botId,
        originConversationId: convRoom,
        originBindingId: bindRoom,
        originMessageId: "msg-1",
        title: "Inspect Room permissions",
        goal: "Inspect Room permissions",
        completionCondition: "Decision received",
        projectId: null,
        status: "waiting",
        waitingReason: "user_decision",
        rejectionReason: null,
        result: null,
        artifacts: [],
        latestDeliveryId: del1,
        publishedAt: t2,
        uiDeliveredAt: t2,
        userViewedAt: t3,
        hasPendingHumanRequest: true,
        version: 2,
      },
      {
        kind: "work_delegation",
        workItemId: workRejected,
        currentAttemptId: null,
        responsibleBotId: botId,
        originConversationId: convMain,
        originBindingId: bindMain,
        originMessageId: null,
        title: "Access restricted repo",
        goal: "Inspect restricted repo",
        completionCondition: "Report written",
        projectId,
        status: "rejected",
        waitingReason: null,
        rejectionReason: "Project grant denied by user",
        result: null,
        artifacts: [],
        latestDeliveryId: null,
        publishedAt: null,
        uiDeliveredAt: null,
        userViewedAt: null,
        hasPendingHumanRequest: false,
        version: 1,
      },
    ]);
  });
});
