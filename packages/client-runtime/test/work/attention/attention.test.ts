import {
  ProjectId,
  ProjectGrantRequestId,
  ProviderInstanceId,
  ThreadId,
  Bot,
  BotId,
  BotProjectGrant,
  Conversation,
  ConversationId,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  WorkAttemptId,
  WorkItemId,
  DeliveryId,
  BindingId,
} from "@exodus/contracts/protocol/identity";
import { ProjectGrantRequest } from "@exodus/contracts/access";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import {
  ObservationDelivery,
  ObservationEvent,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { WorkDeliveryProjection, WorkItemProjection } from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  selectPendingProjectGrantRequestForMainSwitch,
  selectPendingProjectGrantRequestForWorkItem,
  selectPendingProjectGrantRequests,
  selectProjectGrantRequest,
} from "../../../src/access/index.ts";
import { activityFeedItems, pendingAttentionItems, type ThreadAttentionInput } from "../../../src/work/attention/attention.ts";
import { emptyDomainProjectionState, foldDomainProjectionStream } from "../../../src/protocol/projection/projectionReducer.ts";
import {
  applyObservationProjectionStreamItem,
  emptyObservationProjectionState,
} from "../../../src/observation/truth/state.ts";

const t0 = "2026-11-26T00:00:00.000Z";
const t1 = "2026-11-26T00:01:00.000Z";
const t2 = "2026-11-26T00:02:00.000Z";

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeConv = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeCurrent = Schema.decodeUnknownSync(CurrentExecutionBinding);
const decodeGrant = Schema.decodeUnknownSync(BotProjectGrant);
const decodeGrantRequest = Schema.decodeUnknownSync(ProjectGrantRequest);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeDomainItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeSub = Schema.decodeUnknownSync(ObservationSubscription);
const decodeEvent = Schema.decodeUnknownSync(ObservationEvent);
const decodeRule = Schema.decodeUnknownSync(ObservationRule);
const decodeObsDelivery = Schema.decodeUnknownSync(ObservationDelivery);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);

const botAlpha = BotId.make("bot:alpha");
const projOne = ProjectId.make("project:one");
const convMain = ConversationId.make("conv:main");
const bindMain = BindingId.make("bind:main");
const threadMain = ThreadId.make("thread:main");
const workWaitingId = WorkItemId.make("work:waiting");
const subId = ObservationSubscriptionId.make("sub:feed");
const ruleId = ObservationRuleId.make("rule:approval");
const eventId = ObservationEventId.make("evt:obs-1");

describe("client-runtime Exodus attention and activity feed selectors", () => {
  it("surfaces human-blocking attention items across runtime, grants, work, and automation rules and removes them when resolved", () => {
    const bot = decodeBot({
      botId: botAlpha,
      name: "Alpha",
      avatar: null,
      identityColor: "green",
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      defaultModel: { instanceId: ProviderInstanceId.make("pi"), model: "claude", effort: null },
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const conversation = decodeConv({
      conversationId: convMain,
      kind: "main",
      botId: botAlpha,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const binding = decodeBinding({
      bindingId: bindMain,
      conversationId: convMain,
      botId: botAlpha,
      kind: "bot_main",
      generation: 1,
      projectId: projOne,
      threadId: threadMain,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const current = decodeCurrent({
      scope: { kind: "conversation", conversationId: convMain },
      bindingId: bindMain,
      version: 1,
      updatedAt: t0,
    });
    const waitingWork = decodeWorkItem({
      workItemId: workWaitingId,
      title: "Resolve conflict",
      goal: "Fix merge",
      completionCondition: "Clean working tree",
      origin: {
        conversationId: convMain,
        bindingId: bindMain,
        messageId: null,
        initiator: { kind: "bot", botId: botAlpha },
        audience: { kind: "bot_private", botId: botAlpha },
      },
      responsibleBotId: botAlpha,
      projectId: projOne,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "waiting",
      waitingReason: "user_decision",
      version: 1,
      createdAt: t0,
      updatedAt: t1,
    });

    const domainWithPending = foldDomainProjectionStream([
      decodeDomainItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "exodus", sequence: 4 },
          bots: [bot],
          grants: [],
          conversations: [conversation],
          bindings: [binding],
          currentBindings: [current],
          workItems: [waitingWork],
        },
      }),
    ]);

    const awaitingRule = decodeRule({
      ruleId,
      subscriptionId: subId,
      executorKind: "bot_worker",
      responsibleBotId: botAlpha,
      targetProjectId: projOne,
      workflowName: null,
      creatorKind: "bot",
      grantId: null,
      grantRevision: null,
      action: {
        schemaVersion: 1,
        executorKind: "bot_worker",
        subject: "Triage release blocker",
        params: {},
        toolIds: [],
        audience: { kind: "restricted_work" },
      },
      pendingProposal: {
        schemaVersion: 1,
        proposalDigest: "dig-1",
        expectedRuleVersion: 1,
        expectedGrantRevision: null,
        requestId: RequestId.make("req:prop-1"),
        proposedAction: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Approve triage worker",
          params: {},
          toolIds: [],
          audience: { kind: "restricted_work" },
        },
      },
      resumeAfterSequence: null,
      coalesceWindowMs: 0,
      offlineCatchupEnabled: false,
      maxWakesPerWindow: 2,
      quotaWindowMs: 60_000,
      status: "awaiting_approval",
      version: 1,
      createdAt: t0,
      updatedAt: t2,
    });

    const observationWithPending = applyObservationProjectionStreamItem(
      emptyObservationProjectionState,
      {
        kind: "snapshot",
        snapshot: {
          cursor: decodeCursor({ streamId: "obs", sequence: 2 }),
          subscriptions: [],
          cursors: [],
          coverageIntervals: [],
          events: [],
          correlations: [],
          rules: [awaitingRule],
          deliveries: [],
          automationGrants: [],
          disclosureGrants: [],
        },
      },
    );

    const threads: Array<ThreadAttentionInput> = [
      {
        id: threadMain,
        title: "Main session",
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        pendingUserInputAt: t2,
        updatedAt: t2,
      },
    ];

    const pending = pendingAttentionItems({
      domainState: domainWithPending,
      observationState: observationWithPending,
      threads,
    });
    expect(pending.map((item) => item.kind)).toEqual([
      "runtime_approval",
      "runtime_user_input",
      "project_grant_required",
      "automation_approval",
      "work_waiting",
    ]);
    expect(pending[0]?.target).toEqual({
      kind: "conversation",
      conversationId: convMain,
      presentation: "timeline",
    });
    expect(pending[3]?.target).toEqual({ kind: "automation", ruleId });
    expect(pending[4]?.target).toEqual({
      kind: "background-work",
      filter: { workItemId: workWaitingId },
    });

    // Resolve all items and confirm they disappear cleanly.
    const activeGrant = decodeGrant({
      botId: botAlpha,
      projectId: projOne,
      status: "active",
      revision: 1,
      createdAt: t2,
      updatedAt: t2,
    });
    const completedWork = decodeWorkItem({
      workItemId: workWaitingId,
      title: "Resolve conflict",
      goal: "Fix merge",
      completionCondition: "Clean working tree",
      origin: {
        conversationId: convMain,
        bindingId: bindMain,
        messageId: null,
        initiator: { kind: "bot", botId: botAlpha },
        audience: { kind: "bot_private", botId: botAlpha },
      },
      responsibleBotId: botAlpha,
      projectId: projOne,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "completed",
      version: 2,
      createdAt: t0,
      updatedAt: t2,
    });
    const resolvedDomain = foldDomainProjectionStream(
      [
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 5 },
            event: {
              eventId: "evt-grant",
              requestId: null,
              occurredAt: t2,
              change: { kind: "upsert", entity: { entity: "grant", value: activeGrant } },
            },
          },
        }),
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 6 },
            event: {
              eventId: "evt-work-done",
              requestId: null,
              occurredAt: t2,
              change: { kind: "upsert", entity: { entity: "work_item", value: completedWork } },
            },
          },
        }),
      ],
      domainWithPending,
    );
    const resolvedObs = applyObservationProjectionStreamItem(observationWithPending, {
      kind: "delta",
      delta: {
        cursor: decodeCursor({ streamId: "obs", sequence: 3 }),
        eventId: "evt-rule-paused" as never,
        requestId: null,
        occurredAt: t2,
        change: {
          kind: "upsert",
          entity: {
            entity: "rule",
            value: { ...awaitingRule, pendingProposal: null, status: "revoked", version: 2 as never },
          },
        },
      },
    });
    const cleared = pendingAttentionItems({
      domainState: resolvedDomain,
      observationState: resolvedObs,
      threads: [
        {
          id: threadMain,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          updatedAt: t2,
        },
      ],
    });
    expect(cleared).toEqual([]);
  });

  it("aggregates activity feed entries with canonical ResourceRef targets without faking unread counts", () => {
    const work = decodeWorkItem({
      workItemId: workWaitingId,
      title: "Nightly audit",
      goal: "Run checks",
      completionCondition: "Report published",
      origin: {
        conversationId: null,
        bindingId: null,
        messageId: null,
        initiator: { kind: "automation", deliveryId: ObservationDeliveryId.make("obs-del-work") },
        audience: { kind: "bot_private", botId: botAlpha },
      },
      responsibleBotId: botAlpha,
      projectId: projOne,
      currentAttemptId: WorkAttemptId.make("attempt:1"),
      result: { sourceId: "src:report" as never, revision: 1 as never },
      artifacts: [],
      status: "completed",
      version: 1,
      createdAt: t0,
      updatedAt: t1,
    });
    const delivery = decodeWorkDelivery({
      deliveryId: DeliveryId.make("deliv:work-1"),
      workItemId: workWaitingId,
      attemptId: WorkAttemptId.make("attempt:1"),
      targetConversationId: null,
      targetBindingId: null,
      kind: "result_published",
      result: { sourceId: "src:report" as never, revision: 1 as never },
      publishedAt: t1,
      uiDeliveredAt: t1,
      userViewedAt: null,
      observedByRunId: null,
      observedAt: null,
      version: 1,
    });

    const domainState = foldDomainProjectionStream([
      decodeDomainItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "exodus", sequence: 1 },
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          workItems: [work],
          workDeliveries: [delivery],
        },
      }),
    ]);

    const sub = decodeSub({
      subscriptionId: subId,
      sourceKind: "webhook",
      targetKey: "hook:ci",
      credentialScopeKey: "cred:ci",
      filterDigest: "all",
      ownerKind: "project",
      ownerId: projOne,
      projectId: projOne,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const obsEvent = decodeEvent({
      eventId,
      subscriptionId: subId,
      dedupeKey: "dk-1",
      sourceRef: { sourceId: "src:hook" as never, revision: 1 as never },
      occurredAt: t2,
      receivedAt: t2,
      relayReceivedAt: null,
      summaryTitle: "CI failure noticed",
      payload: {},
      createdAt: t2,
    });
    const obsDel = decodeObsDelivery({
      deliveryId: ObservationDeliveryId.make("obs-del-1"),
      subscriptionId: subId,
      ruleId: null,
      ruleVersion: null,
      channel: "notification_view",
      grantId: null,
      grantRevision: null,
      coalesceKey: "ck-1",
      eventIds: [eventId],
      sourceRefs: [obsEvent.sourceRef],
      sealedAction: null,
      timingGeneration: null,
      dueMonoMs: null,
      claimGeneration: null,
      claimedMonoMs: null,
      status: "delivered",
      executionRef: null,
      reason: null,
      createdAt: t2,
      updatedAt: t2,
    });

    const observationState = applyObservationProjectionStreamItem(emptyObservationProjectionState, {
      kind: "snapshot",
      snapshot: {
        cursor: decodeCursor({ streamId: "obs", sequence: 1 }),
        subscriptions: [sub],
        cursors: [],
        coverageIntervals: [],
        events: [obsEvent],
        correlations: [],
        rules: [],
        deliveries: [obsDel],
        automationGrants: [],
        disclosureGrants: [],
      },
    });

    const feed = activityFeedItems({ domainState, observationState, projectId: projOne });
    expect(feed).toHaveLength(2);
    expect(feed[0]?.kind).toBe("observation_notification");
    expect(feed[0]?.target).toEqual({
      kind: "observation",
      subscriptionId: subId,
      sourceId: obsEvent.sourceRef.sourceId,
      eventId,
    });
    expect(feed[1]?.kind).toBe("work_delivery");
    expect(feed[1]?.target).toEqual({
      kind: "background-work",
      filter: { workItemId: workWaitingId },
    });
    expect("unreadCount" in (feed[0] ?? {})).toBe(false);
    expect(emptyDomainProjectionState.bots).toEqual({});
  });

  it("projects pending project-grant requests without duplicating waiting work or Main grants and clears them on decision", () => {
    const projTwo = ProjectId.make("project:two");
    const workPendingId = WorkItemId.make("work:grant-pending");
    const reqWorkerId = ProjectGrantRequestId.make("req-grant-worker");
    const reqSwitchId = ProjectGrantRequestId.make("req-grant-switch");
    const bot = decodeBot({
      botId: botAlpha,
      name: "Alpha",
      avatar: null,
      identityColor: "green",
      lifecycle: "active",
      deletionBarrierAt: null,
      isMain: true,
      defaultModel: { instanceId: ProviderInstanceId.make("pi"), model: "claude", effort: null },
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const conversation = decodeConv({
      conversationId: convMain,
      kind: "main",
      botId: botAlpha,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const binding = decodeBinding({
      bindingId: bindMain,
      conversationId: convMain,
      botId: botAlpha,
      kind: "bot_main",
      generation: 1,
      projectId: projOne,
      threadId: threadMain,
      status: "valid",
      invalidationReason: null,
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const current = decodeCurrent({
      scope: { kind: "conversation", conversationId: convMain },
      bindingId: bindMain,
      version: 1,
      updatedAt: t0,
    });
    const workerPending = decodeWorkItem({
      workItemId: workPendingId,
      title: "Migrate repository script",
      goal: "Update build helper",
      completionCondition: "Report updated paths",
      origin: {
        conversationId: convMain,
        bindingId: bindMain,
        messageId: null,
        initiator: { kind: "bot", botId: botAlpha },
        audience: { kind: "bot_private", botId: botAlpha },
      },
      responsibleBotId: botAlpha,
      projectId: projTwo,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "waiting",
      waitingReason: "project_grant_approval",
      version: 1,
      createdAt: t0,
      updatedAt: t1,
    });
    const otherWaiting = decodeWorkItem({
      workItemId: workWaitingId,
      title: "Clarify scope",
      goal: "Confirm checklist",
      completionCondition: "Done",
      origin: {
        conversationId: convMain,
        bindingId: bindMain,
        messageId: null,
        initiator: { kind: "bot", botId: botAlpha },
        audience: { kind: "bot_private", botId: botAlpha },
      },
      responsibleBotId: botAlpha,
      projectId: projTwo,
      currentAttemptId: null,
      result: null,
      artifacts: [],
      status: "waiting",
      waitingReason: "user_decision",
      version: 1,
      createdAt: t0,
      updatedAt: t0,
    });
    const workerGrantReq = decodeGrantRequest({
      requestId: reqWorkerId,
      targetKind: "worker_dispatch",
      botId: botAlpha,
      projectId: projTwo,
      conversationId: convMain,
      workItemId: workPendingId,
      status: "pending",
      reason: null,
      decidedAt: null,
      version: 1,
      createdAt: t2,
      updatedAt: t2,
    });
    const switchGrantReq = decodeGrantRequest({
      requestId: reqSwitchId,
      targetKind: "main_project_switch",
      botId: botAlpha,
      projectId: projOne,
      conversationId: convMain,
      workItemId: null,
      status: "pending",
      reason: null,
      decidedAt: null,
      version: 1,
      createdAt: t1,
      updatedAt: t1,
    });

    const domainWithRequests = foldDomainProjectionStream([
      decodeDomainItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: { streamId: "exodus", sequence: 10 },
          bots: [bot],
          grants: [],
          conversations: [conversation],
          bindings: [binding],
          currentBindings: [current],
          workItems: [workerPending, otherWaiting],
          projectGrantRequests: [workerGrantReq, switchGrantReq],
        },
      }),
    ]);

    expect(selectProjectGrantRequest(domainWithRequests, reqWorkerId)).toEqual(workerGrantReq);
    expect(
      selectPendingProjectGrantRequests(domainWithRequests).map((r) => r.requestId),
    ).toEqual([reqSwitchId, reqWorkerId]);
    expect(selectPendingProjectGrantRequestForWorkItem(domainWithRequests, workPendingId)).toEqual(
      workerGrantReq,
    );
    expect(
      selectPendingProjectGrantRequestForMainSwitch(domainWithRequests, botAlpha, projOne, convMain),
    ).toEqual(switchGrantReq);

    const pending = pendingAttentionItems({ domainState: domainWithRequests });
    expect(pending.map((item) => ({ id: item.id, kind: item.kind, target: item.target }))).toEqual([
      {
        id: `project-grant-request:${reqWorkerId}`,
        kind: "project_grant_required",
        target: { kind: "background-work", filter: { workItemId: workPendingId } },
      },
      {
        id: `project-grant-request:${reqSwitchId}`,
        kind: "project_grant_required",
        target: { kind: "conversation", conversationId: convMain, presentation: "timeline" },
      },
      {
        id: `work-waiting:${workWaitingId}`,
        kind: "work_waiting",
        target: { kind: "background-work", filter: { workItemId: workWaitingId } },
      },
    ]);
    expect(pending[0]?.waitingReason).toBe("project_grant_approval");
    expect(pending[1]?.waitingReason).toBeNull();

    const approvedWorkerReq = decodeGrantRequest({
      ...workerGrantReq,
      status: "approved",
      decidedAt: t2,
      version: 2,
      updatedAt: t2,
    });
    const runningWorker = decodeWorkItem({
      ...workerPending,
      status: "running",
      waitingReason: undefined,
      currentAttemptId: WorkAttemptId.make("attempt:resumed"),
      version: 2,
      updatedAt: t2,
    });
    const rejectedSwitchReq = decodeGrantRequest({
      ...switchGrantReq,
      status: "rejected",
      reason: "User declined permission",
      decidedAt: t2,
      version: 2,
      updatedAt: t2,
    });
    const activeGrant = decodeGrant({
      botId: botAlpha,
      projectId: projOne,
      status: "active",
      revision: 1,
      createdAt: t2,
      updatedAt: t2,
    });
    const afterDecisions = foldDomainProjectionStream(
      [
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 11 },
            event: {
              eventId: "evt-req-worker-approved",
              requestId: null,
              occurredAt: t2,
              change: {
                kind: "upsert",
                entity: { entity: "project_grant_request", value: approvedWorkerReq },
              },
            },
          },
        }),
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 12 },
            event: {
              eventId: "evt-work-running",
              requestId: null,
              occurredAt: t2,
              change: { kind: "upsert", entity: { entity: "work_item", value: runningWorker } },
            },
          },
        }),
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 13 },
            event: {
              eventId: "evt-req-switch-rejected",
              requestId: null,
              occurredAt: t2,
              change: {
                kind: "upsert",
                entity: { entity: "project_grant_request", value: rejectedSwitchReq },
              },
            },
          },
        }),
        decodeDomainItem({
          kind: "delta",
          delta: {
            cursor: { streamId: "exodus", sequence: 14 },
            event: {
              eventId: "evt-grant-one",
              requestId: null,
              occurredAt: t2,
              change: { kind: "upsert", entity: { entity: "grant", value: activeGrant } },
            },
          },
        }),
      ],
      domainWithRequests,
    );

    expect(selectPendingProjectGrantRequests(afterDecisions)).toEqual([]);
    expect(pendingAttentionItems({ domainState: afterDecisions }).map((i) => i.id)).toEqual([
      `work-waiting:${workWaitingId}`,
    ]);
  });
});
