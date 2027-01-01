import type { ProjectGrantRequest } from "@exodus/contracts/access";
import { RunId } from "@exodus/contracts/protocol/identity";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ExecutionRuntimeRequest, ExecutionTurnItem } from "@exodus/contracts/execution";
import {
  BindingId,
  ConversationId,
  ProjectGrantRequestId,
  EntityVersion,
  EnvironmentId,
  MessageId,
  NodeId,
  ObservationDeliveryId,
  PositiveInt,
  RequestId,
  Revision,
  RuntimeRequestId,
  SourceId,
  ThreadId,
  TurnItemId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

import {
  bringWorkerIntoConversationDraft,
  buildAnswerWorkerQuestionEnvelope,
  buildCancelWorkerEnvelope,
  buildMarkWorkerUiDeliveredEnvelope,
  buildMarkWorkerUserViewedEnvelope,
  buildOverrideWorkerQuestionEnvelope,
  buildRespondProjectGrantEnvelope,
  buildRespondWorkerApprovalEnvelope,
  buildRetryWorkerEnvelope,
  describeGlobalHostResourceNotice,
  groupBackgroundWorkItems,
  projectWorkerDelegations,
  projectWorkerReadOnlyView,
  toWorkerStackItems,
} from "~/domains/work/worker/connected/workerProjection";
import {
  BIND_MAIN,
  BOT_ADA,
  BOT_LIN,
  CONV_MAIN,
  TEST_ISO_TS,
  TEST_NOW_MS,
  makeConstrainedHostWait,
  makeWaitingResourceOperation,
  makeWorkerAttempt,
  makeWorkerBaseDomainState,
  makeWorkerDelivery,
  makeWorkerItem,
} from "./workerTestFixtures";

const DT_NOW = DateTime.makeUnsafe(TEST_ISO_TS);

describe("workerProjection", () => {
  it("marks only the visible, published current-attempt assistant prose as copyable", () => {
    const workItemId = WorkItemId.make("suggestion");
    const runId = RunId.make("suggestion-run");
    const messageId = MessageId.make("suggestion-message");
    const result = {
      sourceId: SourceId.make(`worker-result:${messageId}`),
      revision: Revision.make(1),
    };
    const attempt = makeWorkerAttempt(workItemId, {
      runId,
      phase: "result_committed",
      terminalOutcome: "completed",
      result,
    });
    const work = makeWorkerItem({ workItemId, status: "completed", result });
    const assistant: Extract<ExecutionTurnItem, { type: "assistant_message" }> = {
      type: "assistant_message",
      id: TurnItemId.make("suggestion-item"),
      messageId,
      runId,
      threadId: attempt.childThreadId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: DT_NOW,
      completedAt: DT_NOW,
      updatedAt: DT_NOW,
      streaming: false,
      text: "Suggest a clearer label.\n```work-result\n{}\n```",
    };
    const project = (turnItems: readonly ExecutionTurnItem[], current = attempt) =>
      projectWorkerReadOnlyView({
        workItemId,
        threadDetail: { turnItems },
        domainState: {
          ...makeWorkerBaseDomainState(),
          workItems: { [workItemId]: work },
          workAttempts: { [attempt.attemptId]: current },
        },
      })?.result;
    expect(project([assistant])).toMatchObject({
      summary: "Suggest a clearer label.",
      canCopySuggestion: true,
    });
    for (const bad of [
      { ...assistant, runId: RunId.make("prior-run") },
      { ...assistant, threadId: ThreadId.make("other-thread") },
      { ...assistant, messageId: MessageId.make("other-message") },
      { ...assistant, status: "running" as const, streaming: true },
      { ...assistant, textOmitted: true as const },
      { ...assistant, text: "```work-result\n{}\n```" },
    ])
      expect(project([bad])?.canCopySuggestion).toBeUndefined();
    expect(project([])?.canCopySuggestion).toBeUndefined();
    for (const current of [
      { ...attempt, isArchivedLateResult: true },
      { ...attempt, targetEnvironmentId: EnvironmentId.make("peer") },
      { ...attempt, result: { ...result, revision: Revision.make(2) } },
      { ...attempt, terminalOutcome: "failed" as const, failureReason: "Failure" },
    ])
      expect(project([assistant], current)?.canCopySuggestion).toBeUndefined();
  });

  it("routes ordinary project consent to only the originating current Worker attempt", () => {
    const originId = WorkItemId.make("project-consent-origin");
    const siblingId = WorkItemId.make("project-consent-sibling");
    const origin = makeWorkerItem({ workItemId: originId });
    const sibling = makeWorkerItem({ workItemId: siblingId });
    const attempt = makeWorkerAttempt(originId, {
      bindingId: BindingId.make("project-consent-binding"),
      runId: RunId.make("project-consent-run"),
    });
    const other = makeWorkerAttempt(siblingId, {
      bindingId: BindingId.make("project-consent-other-binding"),
      runId: RunId.make("project-consent-other-run"),
    });
    const common: ProjectGrantRequest = {
      requestId: ProjectGrantRequestId.make("project-consent-current"),
      targetKind: "project_access",
      botId: BOT_ADA,
      projectId: origin.projectId,
      requestedAccess: "read",
      operation: "read",
      conversationId: CONV_MAIN,
      workItemId: null,
      status: "pending",
      reason: null,
      decidedAt: null,
      version: EntityVersion.make(1),
      createdAt: TEST_ISO_TS,
      updatedAt: TEST_ISO_TS,
    };
    // Draft wire shape: the Host already persists this identity in the
    // operation payload. The request still has no dispatch work-item ID.
    const current = {
      ...common,
      operationOrigin: { bindingId: attempt.bindingId, runId: attempt.runId! },
    };
    const stale = {
      ...current,
      requestId: ProjectGrantRequestId.make("project-consent-stale"),
      operationOrigin: { ...current.operationOrigin, runId: RunId.make("project-consent-old-run") },
    };
    const unknown = {
      ...common,
      requestId: ProjectGrantRequestId.make("project-consent-no-origin"),
    };
    const domainState = {
      ...makeWorkerBaseDomainState(),
      workItems: { [originId]: origin, [siblingId]: sibling },
      workAttempts: { [attempt.attemptId]: attempt, [other.attemptId]: other },
      projectGrantRequests: {
        [current.requestId]: current,
        [stale.requestId]: stale,
        [unknown.requestId]: unknown,
      },
    } satisfies DomainProjectionState;

    const originView = projectWorkerReadOnlyView({ domainState, workItemId: originId });
    const siblingView = projectWorkerReadOnlyView({ domainState, workItemId: siblingId });
    expect(siblingView).not.toBeNull();
    expect(siblingView?.requests).toEqual([]);
    expect(originView?.requests).toEqual([
      expect.objectContaining({
        id: current.requestId,
        kind: "permission_approval",
        status: "awaiting_user",
      }),
    ]);
    expect(Object.keys(originView?.projectGrantRequestsById ?? {})).toEqual([current.requestId]);
    expect(
      buildRespondProjectGrantEnvelope({
        request: current,
        approve: true,
        requestId: RequestId.make("approve-exact-read"),
      }),
    ).toMatchObject({
      command: "access.approveProjectGrantRequest",
      payload: { requestId: current.requestId, expectedVersion: current.version, access: "read" },
    });
    expect(
      buildRespondProjectGrantEnvelope({
        request: { ...current, requestedAccess: "work", operation: "write" },
        approve: true,
        once: true,
        requestId: RequestId.make("approve-only-this-operation"),
      }),
    ).toMatchObject({
      command: "access.approveProjectGrantRequest",
      payload: {
        requestId: current.requestId,
        expectedVersion: current.version,
        access: "work",
        once: true,
      },
    });
  });

  it("separates Worker binding, process and command locations and rejects unrelated run evidence", () => {
    const workItemId = WorkItemId.make("work-location");
    const workItem = makeWorkerItem({ workItemId });
    const runId = RunId.make("worker-run");
    const attempt = makeWorkerAttempt(workItemId, { runId });
    const threadId = attempt.childThreadId;
    const domainState: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: { [workItemId]: workItem },
      workAttempts: { [attempt.attemptId]: attempt },
      bindings: {
        [attempt.bindingId]: {
          bindingId: attempt.bindingId,
          conversationId: null,
          botId: BOT_ADA,
          kind: "ephemeral_worker",
          generation: PositiveInt.make(1),
          projectId: workItem.projectId,
          threadId,
          version: EntityVersion.make(1),
          createdAt: TEST_ISO_TS,
          updatedAt: TEST_ISO_TS,
          status: "valid",
          invalidationReason: null,
          workLocationCwd: "/admitted",
        },
      },
    };
    const executionLocation = { host: "desk", cwd: "/worker-copy" };
    const command: ExecutionTurnItem = {
      type: "command_execution",
      id: TurnItemId.make("command"),
      threadId,
      nodeId: NodeId.make("node-1"),
      runId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: DT_NOW,
      completedAt: DT_NOW,
      updatedAt: DT_NOW,
      input: "pwd",
    };
    const view = projectWorkerReadOnlyView({
      domainState,
      workItemId,
      threadDetail: {
        runs: [{ id: runId, threadId, executionLocation }],
        turnItems: [
          command,
          {
            ...command,
            id: TurnItemId.make("subdir"),
            executionLocation: { host: "desk", cwd: "/worker-copy/src" },
          },
          {
            ...command,
            type: "dynamic_tool",
            id: TurnItemId.make("plugin"),
            toolName: "fffind",
            input: { query: "controller" },
          },
        ],
      },
    });
    expect(view?.location).toEqual({
      targetHost: "Controller",
      acceptedCwd: "/admitted",
      startedIn: executionLocation,
    });
    expect(view?.trace?.steps[0]?.executionLocation).toBeUndefined();
    expect(view?.trace?.steps[1]?.executionLocation).toEqual({
      host: "desk",
      cwd: "/worker-copy/src",
    });
    expect(view?.trace?.steps[1]?.detail).toBe("pwd");
    expect(view?.trace?.steps[2]?.label).toBe("fffind controller");
    expect(view?.trace?.summary).toBe("Tool calls · 3");
    const unrelated = projectWorkerReadOnlyView({
      domainState,
      workItemId,
      threadDetail: {
        runs: [
          { id: runId, threadId: ThreadId.make("other"), executionLocation },
          { id: RunId.make("prior"), threadId, executionLocation },
        ],
      },
    });
    expect(unrelated?.location.startedIn).toBeNull();

    const remote = { ...attempt, targetEnvironmentId: EnvironmentId.make("peer-lab") };
    for (const current of [remote, { ...remote, remoteWorkspacePath: "/peer-only" }]) {
      const projected = projectWorkerReadOnlyView({
        domainState: { ...domainState, workAttempts: { [attempt.attemptId]: current } },
        workItemId,
        threadDetail: { runs: [{ id: runId, threadId, executionLocation }] },
      });
      expect(projected?.location).toEqual({
        targetHost: "peer-lab",
        acceptedCwd: current.remoteWorkspacePath ?? null,
        startedIn: null,
      });
    }
  });

  it("updates delegation state in place without incrementing Main unread and tracks unviewed outcome", () => {
    const workId = WorkItemId.make("work-1");
    const runningState: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: { [workId]: makeWorkerItem({ workItemId: workId, status: "running" }) },
      workAttempts: { [`att-${workId}`]: makeWorkerAttempt(workId) },
    };

    const initial = projectWorkerDelegations({
      domainState: runningState,
      conversationId: CONV_MAIN,
      nowMs: TEST_NOW_MS,
    });
    expect(initial).toHaveLength(1);
    expect(initial[0]?.status).toBe("queued");
    const confirmedState: DomainProjectionState = {
      ...runningState,
      workAttempts: {
        [`att-${workId}`]: makeWorkerAttempt(workId, { runId: RunId.make("confirmed-worker-run") }),
      },
    };
    expect(
      projectWorkerDelegations({ domainState: confirmedState, conversationId: CONV_MAIN })[0]
        ?.status,
    ).toBe("running");
    expect(initial[0]?.hasNewOutcome).toBe(false);
    expect(runningState.conversationReadStates[CONV_MAIN]?.unreadCount).toBe(0);

    const completedState: DomainProjectionState = {
      ...runningState,
      workItems: {
        [workId]: makeWorkerItem({
          workItemId: workId,
          status: "completed",
          version: EntityVersion.make(3),
          result: { sourceId: SourceId.make("src-report"), revision: Revision.make(1) },
        }),
      },
      workDeliveries: { [`del-${workId}`]: makeWorkerDelivery(workId) },
    };

    const completed = projectWorkerDelegations({
      domainState: completedState,
      conversationId: CONV_MAIN,
      nowMs: TEST_NOW_MS,
    });
    expect(completed).toHaveLength(1);
    expect(completed[0]?.id).toBe(workId);
    expect(completed[0]?.status).toBe("completed");
    expect(completed[0]?.hasNewOutcome).toBe(true);
    expect(completed[0]?.needsUiDeliveredReceipt).toBe(true);
    expect(completedState.conversationReadStates[CONV_MAIN]?.unreadCount).toBe(0);

    const viewedState: DomainProjectionState = {
      ...completedState,
      workDeliveries: {
        [`del-${workId}`]: makeWorkerDelivery(workId, {
          uiDeliveredAt: TEST_ISO_TS,
          userViewedAt: TEST_ISO_TS,
          version: EntityVersion.make(2),
        }),
      },
    };
    const viewed = projectWorkerDelegations({
      domainState: viewedState,
      conversationId: CONV_MAIN,
      nowMs: TEST_NOW_MS,
    });
    expect(viewed[0]?.hasNewOutcome).toBe(false);
    expect(viewed[0]?.needsUiDeliveredReceipt).toBe(false);
  });

  it("maps waiting_resource with host headroom and blocks blind retry on unknown_outcome", () => {
    const resourceWorkId = WorkItemId.make("work-resource");
    const unknownWorkId = WorkItemId.make("work-unknown");
    const state: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: {
        [resourceWorkId]: makeWorkerItem({ workItemId: resourceWorkId, status: "open" }),
        [unknownWorkId]: makeWorkerItem({
          workItemId: unknownWorkId,
          status: "waiting",
          waitingReason: "unknown_outcome",
        }),
      },
      workAttempts: {
        [`att-${resourceWorkId}`]: makeWorkerAttempt(resourceWorkId),
        [`att-${unknownWorkId}`]: makeWorkerAttempt(unknownWorkId, { phase: "dispatch_unknown" }),
      },
    };

    const projected = projectWorkerDelegations({
      domainState: state,
      physicalResourceWait: makeConstrainedHostWait(),
      physicalResourceAdmission: { operations: [makeWaitingResourceOperation(resourceWorkId)] },
      nowMs: TEST_NOW_MS,
    });

    const resourceItem = projected.find((item) => item.id === resourceWorkId);
    expect(resourceItem?.status).toBe("waiting_resource");
    expect(resourceItem?.group).toBe("running");
    expect(resourceItem?.canCancel).toBe(true);
    expect(resourceItem?.waitingResourceNotice).toContain("Low available host memory headroom");
    expect(resourceItem?.waitingResourceNotice).toContain("1.0 GB free of 16 GB");
    expect(resourceItem?.waitingResourceNotice).toContain("Required capacity: 2.0 GB");
    expect(resourceItem?.waitingResourceNotice).toContain("Configured Linux limit: 2.0 GB");
    const operation = makeWaitingResourceOperation(resourceWorkId);
    const native = projectWorkerDelegations({
      domainState: state,
      physicalResourceWait: makeConstrainedHostWait(),
      physicalResourceAdmission: {
        operations: [
          {
            ...operation,
            containmentLevel: "host_cooperative",
            requestedBytes: operation.estimatedBytes!,
            linuxHardLimitBytes: null,
          },
        ],
      },
      nowMs: TEST_NOW_MS,
    }).find((item) => item.id === resourceWorkId);
    expect(native?.waitingResourceNotice).toContain("Required capacity: 1.0 GB");
    expect(native?.waitingResourceNotice).not.toContain("Configured Linux limit");

    const unknownItem = projected.find((item) => item.id === unknownWorkId);
    expect(unknownItem?.status).toBe("unknown");
    expect(unknownItem?.group).toBe("needs_you");
    expect(unknownItem?.canCancel).toBe(true);
    expect(unknownItem?.canRetry).toBe(false);
    expect(unknownItem?.unknownOutcomeNotice).toContain("before allowing retry");
    expect(buildRetryWorkerEnvelope(unknownItem!.workItem, RequestId.make("req-retry"))).toBeNull();
    expect(
      buildCancelWorkerEnvelope(unknownItem!.workItem, RequestId.make("req-cancel")).command,
    ).toBe("work.cancel");

    const stackItems = toWorkerStackItems(projected, { onInspectWorker: () => {} });
    expect(stackItems.find((item) => item.id === unknownWorkId)?.quickActionLabel).toBeUndefined();

    const rejectedWorkId = WorkItemId.make("work-rejected");
    const rejected = projectWorkerDelegations({
      domainState: {
        ...makeWorkerBaseDomainState(),
        workItems: {
          [rejectedWorkId]: makeWorkerItem({
            workItemId: rejectedWorkId,
            status: "waiting",
            waitingReason: "failed",
          }),
        },
        workAttempts: {
          [`att-${rejectedWorkId}`]: makeWorkerAttempt(rejectedWorkId, {
            phase: "result_committed",
            terminalOutcome: "failed",
            failureReason: "Worker execution was rejected.",
          }),
        },
      },
      nowMs: TEST_NOW_MS,
    })[0];
    expect(rejected?.status).toBe("failed");
    expect(rejected?.unknownOutcomeNotice).toBeUndefined();
    expect(rejected?.detail).toBe("Worker execution was rejected.");
  });

  it("projects signed Bot-answered question records and builds exact work command envelopes", () => {
    const workId = WorkItemId.make("work-qa");
    const reqId = RuntimeRequestId.make("rt-q-1");
    const state: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: {
        [workId]: makeWorkerItem({
          workItemId: workId,
          status: "waiting",
          waitingReason: "failed",
          origin: {
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN,
            messageId: null,
            initiator: { kind: "bot", botId: BOT_LIN },
            audience: { kind: "restricted_work", workItemId: workId },
          },
        }),
      },
      workAttempts: { [`att-${workId}`]: makeWorkerAttempt(workId) },
      workDeliveries: { [`del-${workId}`]: makeWorkerDelivery(workId, { kind: "waiting_notice" }) },
    };

    const runtimeRequest: ExecutionRuntimeRequest = {
      id: reqId,
      nodeId: NodeId.make("node-1"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "resolved",
      responseCapability: { type: "message" },
      createdAt: DT_NOW,
      resolvedAt: DT_NOW,
      answers: { q1: "Keep the existing empty state." },
      answeredBy: { kind: "bot", botId: BOT_LIN },
    };
    const turnItem: ExecutionTurnItem = {
      id: TurnItemId.make("item-1"),
      threadId: ThreadId.make(`thread-${workId}`),
      nodeId: NodeId.make("node-1"),
      runId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: DT_NOW,
      completedAt: DT_NOW,
      updatedAt: DT_NOW,
      type: "user_input_request",
      requestId: reqId,
      questions: [
        {
          id: "q1",
          header: "Empty state",
          question: "Which empty state copy should we use?",
          options: [],
        },
      ],
    };

    const view = projectWorkerReadOnlyView({
      domainState: state,
      workItemId: workId,
      threadDetail: {
        runtimeRequests: [runtimeRequest],
        turnItems: [turnItem],
        branch: "feat/sort",
      },
    });

    expect(view?.restrictedReason).toContain("Restricted scope");
    expect(view?.identity.workspaceCopyLabel).toContain("feat/sort");
    expect(view?.requests).toHaveLength(1);
    expect(view?.requests[0]).toMatchObject({
      kind: "detail_question",
      id: reqId,
      status: "bot_answered",
      botAnswer: { botName: "Lin", answer: "Keep the existing empty state." },
    });
    expect(view?.requests[0]).toMatchObject({ questions: [{ id: "q1" }] });

    const attempt = state.workAttempts[`att-${workId}`]!;
    const delivery = state.workDeliveries[`del-${workId}`]!;

    expect(buildRetryWorkerEnvelope(state.workItems[workId]!, RequestId.make("r-1"))?.command).toBe(
      "work.retry",
    );
    expect(buildMarkWorkerUiDeliveredEnvelope(delivery, RequestId.make("r-2")).command).toBe(
      "work.markUiDelivered",
    );
    expect(buildMarkWorkerUserViewedEnvelope(delivery, RequestId.make("r-3")).command).toBe(
      "work.markUserViewed",
    );

    const overrideEnvelope = buildOverrideWorkerQuestionEnvelope({
      workItemId: workId,
      attempt,
      runtimeRequestId: reqId,
      answers: { q1: "Use a concise one-line notice." },
      requestId: RequestId.make("r-4"),
    });
    expect(overrideEnvelope.command).toBe("work.answerRuntimeRequest");
    expect(overrideEnvelope.payload).toMatchObject({
      workItemId: workId,
      runtimeRequestId: reqId,
      answeredBy: { kind: "user" },
      response: { kind: "user_input", answers: { q1: "Use a concise one-line notice." } },
    });

    expect(
      buildAnswerWorkerQuestionEnvelope({
        workItemId: workId,
        attempt,
        runtimeRequestId: reqId,
        answers: { q1: "Confirmed" },
        requestId: RequestId.make("r-5"),
      }).command,
    ).toBe("work.answerRuntimeRequest");

    const approvalEnvelope = buildRespondWorkerApprovalEnvelope({
      workItemId: workId,
      attempt,
      runtimeRequestId: RuntimeRequestId.make("rt-app-1"),
      decision: "accept",
      requestId: RequestId.make("r-6"),
    });
    expect(approvalEnvelope.payload).toMatchObject({
      response: { kind: "approval", decision: "accept" },
      answeredBy: { kind: "user" },
    });
  });

  it("attaches structured Worker selection chips into the active draft without mutating activeTarget or overwriting text", () => {
    const store = createInteractionTargetStore({ storage: null });
    const otherConv = ConversationId.make("conv-other");
    store.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");
    store.setDraftText(CONV_MAIN, "Please review:");

    const result = bringWorkerIntoConversationDraft(store, {
      workItemId: WorkItemId.make("work-7"),
      title: "Sort regression suite",
      summary: "All 8 assertions passed.",
    });

    expect(result.inserted).toBe(true);
    expect(result.conversationId).toBe(CONV_MAIN);
    expect(store.getActiveTarget()).toEqual({ conversationId: CONV_MAIN });
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Please review:");
    expect(store.getDraft(CONV_MAIN)?.selection).toEqual({
      resource: { kind: "background-work", filter: { workItemId: WorkItemId.make("work-7") } },
      label: "Sort regression suite",
      excerpt: "All 8 assertions passed.",
    });
    expect(store.getDraft(otherConv)).toBeUndefined();

    const emptyStore = createInteractionTargetStore({ storage: null });
    const noTarget = bringWorkerIntoConversationDraft(emptyStore, {
      workItemId: WorkItemId.make("work-7"),
      title: "Sort regression suite",
    });
    expect(noTarget.inserted).toBe(false);
    expect(emptyStore.getActiveTarget()).toBeNull();
  });

  it("groups background work into Needs You, Running, and Completed and filters by dispatcher and Bot", () => {
    const wNeeds = WorkItemId.make("work-needs");
    const wRun = WorkItemId.make("work-run");
    const wDone = WorkItemId.make("work-done");
    const state: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: {
        [wNeeds]: makeWorkerItem({
          workItemId: wNeeds,
          status: "waiting",
          waitingReason: "user_decision",
          responsibleBotId: BOT_ADA,
        }),
        [wRun]: makeWorkerItem({
          workItemId: wRun,
          status: "running",
          responsibleBotId: BOT_LIN,
          origin: {
            conversationId: null,
            bindingId: null,
            messageId: null,
            initiator: { kind: "automation", deliveryId: ObservationDeliveryId.make("obs-del-1") },
            audience: { kind: "user_private" },
          },
        }),
        [wDone]: makeWorkerItem({
          workItemId: wDone,
          status: "completed",
          responsibleBotId: BOT_ADA,
        }),
      },
      workAttempts: {
        [`att-${wNeeds}`]: makeWorkerAttempt(wNeeds),
        [`att-${wRun}`]: makeWorkerAttempt(wRun),
        [`att-${wDone}`]: makeWorkerAttempt(wDone),
      },
      workDeliveries: { [`del-${wDone}`]: makeWorkerDelivery(wDone) },
    };

    const delegations = projectWorkerDelegations({ domainState: state, nowMs: TEST_NOW_MS });
    const allGrouped = groupBackgroundWorkItems(delegations);
    expect(allGrouped.needsYou.map((item) => item.id)).toEqual([wNeeds]);
    expect(allGrouped.running.map((item) => item.id)).toEqual([wRun]);
    expect(allGrouped.completed.map((item) => item.id)).toEqual([wDone]);

    const automationOnly = groupBackgroundWorkItems(delegations, { dispatcher: "automation" });
    expect(automationOnly.filteredCount).toBe(1);
    expect(automationOnly.running.map((item) => item.id)).toEqual([wRun]);

    const adaOnly = groupBackgroundWorkItems(delegations, { responsibleBotId: BOT_ADA });
    expect(adaOnly.filteredCount).toBe(2);
    expect(adaOnly.needsYou.map((item) => item.id)).toEqual([wNeeds]);
    expect(adaOnly.completed.map((item) => item.id)).toEqual([wDone]);
  });

  it("attributes waiting_resource only to Workers with a matching waiting operation and separates global pressure or stale samples", () => {
    const waitingWorkId = WorkItemId.make("work-waiting");
    const queuedWorkId = WorkItemId.make("work-queued");
    const state: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: {
        [waitingWorkId]: makeWorkerItem({ workItemId: waitingWorkId, status: "open" }),
        [queuedWorkId]: makeWorkerItem({ workItemId: queuedWorkId, status: "open" }),
      },
      workAttempts: {
        [`att-${waitingWorkId}`]: makeWorkerAttempt(waitingWorkId),
        [`att-${queuedWorkId}`]: makeWorkerAttempt(queuedWorkId),
      },
    };

    // Global host pressure without any matching waiting operation must not attribute waiting_resource.
    const constrainedNoOp = projectWorkerDelegations({
      domainState: state,
      physicalResourceWait: makeConstrainedHostWait(),
      physicalResourceAdmission: { operations: [] },
      nowMs: TEST_NOW_MS,
    });
    expect(
      constrainedNoOp.map((item) => [item.id, item.status, item.waitingResourceNotice]),
    ).toEqual([
      [queuedWorkId, "queued", undefined],
      [waitingWorkId, "queued", undefined],
    ]);

    // Stale idle telemetry must never attribute waiting_resource to an open Worker.
    const staleWait = {
      ...makeConstrainedHostWait(),
      status: "stale" as const,
      freshnessStatus: "stale" as const,
    };
    const staleNoOp = projectWorkerDelegations({
      domainState: state,
      physicalResourceWait: staleWait,
      physicalResourceAdmission: { operations: [] },
      nowMs: TEST_NOW_MS,
    });
    expect(staleNoOp.map((item) => [item.id, item.status, item.waitingResourceNotice])).toEqual([
      [queuedWorkId, "queued", undefined],
      [waitingWorkId, "queued", undefined],
    ]);

    // Matching operation marks only the matched Worker, leaving its open sibling queued.
    const matched = projectWorkerDelegations({
      domainState: state,
      physicalResourceWait: staleWait,
      physicalResourceAdmission: { operations: [makeWaitingResourceOperation(waitingWorkId)] },
      nowMs: TEST_NOW_MS,
    });
    const matchedWaiting = matched.find((item) => item.id === waitingWorkId);
    const siblingQueued = matched.find((item) => item.id === queuedWorkId);
    expect(matchedWaiting?.status).toBe("waiting_resource");
    expect(matchedWaiting?.waitingResourceNotice).toContain("Host telemetry sample is stale");
    expect(matchedWaiting?.waitingResourceNotice).not.toContain("1.0 GB free");
    expect(siblingQueued?.status).toBe("queued");
    expect(siblingQueued?.waitingResourceNotice).toBeUndefined();

    // Global pressure and stale samples have separate host-level descriptions.
    expect(describeGlobalHostResourceNotice(makeConstrainedHostWait())).toMatchObject({
      status: "constrained",
      title: "Host resources constrained",
    });
    expect(describeGlobalHostResourceNotice(makeConstrainedHostWait())?.detail).toContain(
      "CPU 92%",
    );
    expect(describeGlobalHostResourceNotice(staleWait)).toMatchObject({
      status: "stale",
      title: "Host telemetry sample is stale",
    });
    expect(describeGlobalHostResourceNotice(staleWait)?.detail).not.toContain("92%");
    expect(
      describeGlobalHostResourceNotice({ ...makeConstrainedHostWait(), status: "healthy" }),
    ).toBeNull();
  });
});
