import { ProjectGrantRequest } from "@exodus/contracts/access";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { pendingAttentionItems, type PendingAttentionItem } from "@exodus/client-runtime/work";
import { AutomationGrant } from "@exodus/contracts/automation";
import { ObservationRule } from "@exodus/contracts/observation";
import {
  BOT_ADA,
  makeWorkerBaseDomainState,
  makeWorkerAttempt,
  makeWorkerItem,
} from "../domains/work/worker/connected/workerTestFixtures";
import {
  EnvironmentId,
  ProjectId,
  WorkItemId,
  Revision,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMobileApprovalDispatch,
  canApproveMobilePendingItem,
  projectMobileApprovalTurnItem,
  resolveMobileAutomationApproval,
} from "~/mobile/mobileApprovals";

const timestamp = "2026-12-23T00:00:00.000Z";
const decodeGrant = Schema.decodeUnknownSync(AutomationGrant);
const decodeRule = Schema.decodeUnknownSync(ObservationRule);

const labels = {
  pending: "待审批",
  completed: "已处理",
  cancelled: "已取消",
  expired: "已过期",
  fallbackTitle: "等待审批确认",
} as const;

function makeAutomationFixtures(overrides?: {
  readonly grantRevision?: number;
  readonly expectedGrantRevision?: number | null;
  readonly extraGrantId?: string;
}) {
  const audience = { kind: "bot_private" as const, botId: "bot:alpha" };
  const action = {
    schemaVersion: 1,
    executorKind: "bot_worker",
    subject: "Triage build failures",
    params: {},
    toolIds: [],
    audience,
  };
  const makeGrant = (grantId: string, revision: number) =>
    decodeGrant({
      grantId,
      botId: "bot:alpha",
      projectId: "project:target",
      ceiling: {
        schemaVersion: 1,
        sourceSelectors: [{ ownerKind: "project", projectId: "project:target" }],
        triggers: ["webhook"],
        allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience }],
        allowedToolIds: [],
        runtimeCeiling: { maxRuntimeMode: "approval-required", allowNetwork: false },
        allowedAudiences: [audience],
        minIntervalMs: 0,
        quotaWindowMs: 60_000,
        maxRunsPerWindow: 1,
        maxCostUnitsPerWindow: null,
        maxConcurrency: 1,
        maxDepth: 1,
        maxFanOut: 1,
        allowWebhook: true,
        allowOfflineCatchup: false,
      },
      revision,
      revokedAt: null,
      commandRequestId: `cmd:${grantId}`,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const grant = makeGrant("grant:automation", overrides?.grantRevision ?? 2);
  const extraGrant = overrides?.extraGrantId
    ? makeGrant(overrides.extraGrantId, overrides?.grantRevision ?? 2)
    : null;
  const rule = decodeRule({
    ruleId: "rule:automation",
    subscriptionId: "sub:build",
    executorKind: "bot_worker",
    responsibleBotId: grant.botId,
    targetProjectId: grant.projectId,
    workflowName: null,
    creatorKind: "bot",
    grantId: null,
    grantRevision: null,
    action,
    pendingProposal: {
      schemaVersion: 1,
      proposalDigest: "build-proposal-digest",
      expectedRuleVersion: 4,
      expectedGrantRevision:
        overrides && "expectedGrantRevision" in overrides ? overrides.expectedGrantRevision : 2,
      requestId: "proposal-request",
      proposedAction: action,
    },
    resumeAfterSequence: null,
    coalesceWindowMs: 0,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: 1,
    quotaWindowMs: 60_000,
    status: "awaiting_approval",
    version: 4,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const automationGrants: Record<string, AutomationGrant> = { [grant.grantId]: grant };
  if (extraGrant) automationGrants[extraGrant.grantId] = extraGrant;

  const observationState = {
    ...emptyObservationProjectionState,
    rules: { [rule.ruleId]: rule },
    automationGrants,
  };
  const attentionItems = pendingAttentionItems({
    domainState: emptyDomainProjectionState,
    observationState,
  });

  return { grant, extraGrant, rule, observationState, attentionItems };
}

describe("projectMobileApprovalTurnItem & runtime approval dispatch guard", () => {
  const activeThreadId = ThreadId.make("thread:main");

  it("marks waiting + live approval_request as actionable and dispatches runtime-request.respond", () => {
    const requestId = RuntimeRequestId.make("req:live");
    const liveApprovals = [{ requestId, responseCapability: "live" as const }];
    const projected = projectMobileApprovalTurnItem(
      {
        id: "item:1",
        requestId,
        status: "waiting",
        title: "Write SpaceShell.tsx",
        prompt: "apps/web/src/shell/SpaceShell.tsx",
      },
      liveApprovals,
      labels,
    );

    expect(projected).toEqual({
      id: requestId,
      title: "Write SpaceShell.tsx",
      badge: "待审批",
      command: "apps/web/src/shell/SpaceShell.tsx",
      canApprove: true,
    });

    const command = buildMobileApprovalDispatch({
      requestId,
      decision: "accept",
      rawPendingAttention: [],
      domainState: emptyDomainProjectionState,
      observationState: emptyObservationProjectionState,
      activeThreadId,
      liveApprovals,
      newId: () => "cmd:live-1",
    });

    expect(command).toEqual({
      channel: "orchestration",
      input: {
        type: "runtime-request.respond",
        commandId: "cmd:live-1",
        threadId: activeThreadId,
        requestId,
        decision: "accept",
      },
    });
  });

  it("marks completed, cancelled, and expired approval_request items non-actionable and blocks runtime-request.respond", () => {
    const completedId = RuntimeRequestId.make("req:completed");
    const cancelledId = RuntimeRequestId.make("req:cancelled");
    const expiredId = RuntimeRequestId.make("req:expired");

    const completed = projectMobileApprovalTurnItem(
      { id: "item:c", requestId: completedId, status: "completed", title: "Run tests" },
      [],
      labels,
    );
    expect(completed.badge).toBe("已处理");
    expect(completed.canApprove).toBe(false);

    const cancelled = projectMobileApprovalTurnItem(
      { id: "item:x", requestId: cancelledId, status: "cancelled", title: "Delete file" },
      [],
      labels,
    );
    expect(cancelled.badge).toBe("已取消");
    expect(cancelled.canApprove).toBe(false);

    const expired = projectMobileApprovalTurnItem(
      { id: "item:e", requestId: expiredId, status: "waiting", title: "Stale approval" },
      [{ requestId: expiredId, responseCapability: "not_resumable" }],
      labels,
    );
    expect(expired.badge).toBe("已过期");
    expect(expired.canApprove).toBe(false);

    for (const staleId of [completedId, cancelledId, expiredId]) {
      const command = buildMobileApprovalDispatch({
        requestId: staleId,
        decision: "accept",
        rawPendingAttention: [],
        domainState: emptyDomainProjectionState,
        observationState: emptyObservationProjectionState,
        activeThreadId,
        liveApprovals: [{ requestId: expiredId, responseCapability: "not_resumable" }],
        newId: () => "cmd:should-not-fire",
      });
      expect(command).toBeNull();
    }
  });

  it("uses authoritative runtime request status to distinguish expired from cancelled even when turnItem.status is cancelled", () => {
    const expiredId = RuntimeRequestId.make("req:server-expired");
    const cancelledId = RuntimeRequestId.make("req:server-cancelled");

    const expiredCard = projectMobileApprovalTurnItem(
      { id: "item:exp", requestId: expiredId, status: "cancelled", title: "Run build" },
      [],
      labels,
      [{ id: expiredId, status: "expired" }],
    );
    expect(expiredCard.badge).toBe("已过期");
    expect(expiredCard.canApprove).toBe(false);

    const cancelledCard = projectMobileApprovalTurnItem(
      { id: "item:can", requestId: cancelledId, status: "cancelled", title: "Run deploy" },
      [],
      labels,
      [{ id: cancelledId, status: "cancelled" }],
    );
    expect(cancelledCard.badge).toBe("已取消");
    expect(cancelledCard.canApprove).toBe(false);
  });

  it("blocks runtime-request.respond when turn item status or runtime request status is terminal even if liveApprovals is stale", () => {
    const completedId = RuntimeRequestId.make("req:stale-completed");
    const expiredId = RuntimeRequestId.make("req:stale-expired");
    const cancelledId = RuntimeRequestId.make("req:stale-cancelled");

    const staleLive = [
      { requestId: completedId, responseCapability: "live" as const },
      { requestId: expiredId, responseCapability: "live" as const },
      { requestId: cancelledId, responseCapability: "live" as const },
    ];

    expect(
      buildMobileApprovalDispatch({
        requestId: completedId,
        decision: "accept",
        rawPendingAttention: [],
        domainState: emptyDomainProjectionState,
        observationState: emptyObservationProjectionState,
        activeThreadId,
        liveApprovals: staleLive,
        turnItems: [{ requestId: completedId, status: "completed" }],
        newId: () => "cmd:blocked-completed",
      }),
    ).toBeNull();

    expect(
      buildMobileApprovalDispatch({
        requestId: expiredId,
        decision: "accept",
        rawPendingAttention: [],
        domainState: emptyDomainProjectionState,
        observationState: emptyObservationProjectionState,
        activeThreadId,
        liveApprovals: staleLive,
        turnItems: [{ requestId: expiredId, status: "waiting" }],
        runtimeRequests: [{ id: expiredId, status: "expired" }],
        newId: () => "cmd:blocked-expired",
      }),
    ).toBeNull();

    expect(
      buildMobileApprovalDispatch({
        requestId: cancelledId,
        decision: "accept",
        rawPendingAttention: [],
        domainState: emptyDomainProjectionState,
        observationState: emptyObservationProjectionState,
        activeThreadId,
        liveApprovals: staleLive,
        turnItems: [{ requestId: cancelledId, status: "cancelled" }],
        runtimeRequests: [{ id: cancelledId, status: "cancelled" }],
        newId: () => "cmd:blocked-cancelled",
      }),
    ).toBeNull();
  });
});

describe("automation_approval resolution & confirm-automation dispatch", () => {
  const activeThreadId = ThreadId.make("thread:unrelated-main");

  it("routes automation_approval approve/decline to automation.confirmProposal / automation.rejectProposal, never runtime-request.respond", () => {
    const { grant, rule, observationState, attentionItems } = makeAutomationFixtures();
    const pendingItem = attentionItems[0]!;
    expect(pendingItem.kind).toBe("automation_approval");
    expect(pendingItem.id).toBe(`automation-approval:${rule.ruleId}`);
    expect(pendingItem.threadId).toBeNull();
    expect(pendingItem.runtimeRequestId).toBeUndefined();

    expect(resolveMobileAutomationApproval(pendingItem, observationState)?.grants).toEqual([grant]);
    expect(canApproveMobilePendingItem(pendingItem, observationState, [], activeThreadId)).toBe(
      true,
    );

    const approveCmd = buildMobileApprovalDispatch({
      requestId: pendingItem.id,
      decision: "accept",
      rawPendingAttention: attentionItems,
      domainState: emptyDomainProjectionState,
      observationState,
      activeThreadId,
      liveApprovals: [],
      newId: () => "req:confirm-auto",
    });

    expect(approveCmd).toEqual({
      channel: "exodus",
      envelope: {
        command: "automation.confirmProposal",
        requestId: "req:confirm-auto",
        expectedVersion: rule.version,
        payload: {
          ruleId: rule.ruleId,
          subscriptionId: rule.subscriptionId,
          proposalDigest: "build-proposal-digest",
          proposalRequestId: "proposal-request",
          grantId: grant.grantId,
          expectedGrantRevision: grant.revision,
        },
      },
    });

    const rejectCmd = buildMobileApprovalDispatch({
      requestId: pendingItem.id,
      decision: "decline",
      rawPendingAttention: attentionItems,
      domainState: emptyDomainProjectionState,
      observationState,
      activeThreadId,
      liveApprovals: [],
      newId: () => "req:reject-auto",
    });

    expect(rejectCmd).toEqual({
      channel: "exodus",
      envelope: {
        command: "automation.rejectProposal",
        requestId: "req:reject-auto",
        expectedVersion: rule.version,
        payload: {
          ruleId: rule.ruleId,
          subscriptionId: rule.subscriptionId,
          proposalDigest: "build-proposal-digest",
          proposalRequestId: "proposal-request",
        },
      },
    });
  });

  it("blocks automation_approval approve when no matching grant exists and still allows reject without falling back to runtime-request.respond", () => {
    const { observationState, attentionItems, rule } = makeAutomationFixtures({
      grantRevision: 3,
      expectedGrantRevision: 2,
    });
    const pendingItem = attentionItems[0]!;

    expect(canApproveMobilePendingItem(pendingItem, observationState, [], activeThreadId)).toBe(
      false,
    );

    const approveCmd = buildMobileApprovalDispatch({
      requestId: pendingItem.id,
      decision: "accept",
      rawPendingAttention: attentionItems,
      domainState: emptyDomainProjectionState,
      observationState,
      activeThreadId,
      liveApprovals: [],
      newId: () => "req:no-grant",
    });
    expect(approveCmd).toBeNull();

    const rejectCmd = buildMobileApprovalDispatch({
      requestId: pendingItem.id,
      decision: "decline",
      rawPendingAttention: attentionItems,
      domainState: emptyDomainProjectionState,
      observationState,
      activeThreadId,
      liveApprovals: [],
      newId: () => "req:reject-no-grant",
    });
    expect(rejectCmd).toEqual({
      channel: "exodus",
      envelope: {
        command: "automation.rejectProposal",
        requestId: "req:reject-no-grant",
        expectedVersion: rule.version,
        payload: {
          ruleId: rule.ruleId,
          subscriptionId: rule.subscriptionId,
          proposalDigest: "build-proposal-digest",
          proposalRequestId: "proposal-request",
        },
      },
    });
  });

  it("requires an explicit selectedGrant when multiple eligible automation grants exist", () => {
    const { extraGrant, observationState, attentionItems, rule } = makeAutomationFixtures({
      extraGrantId: "grant:automation-2",
    });
    const pendingItem = attentionItems[0]!;

    expect(canApproveMobilePendingItem(pendingItem, observationState, [], activeThreadId)).toBe(
      false,
    );

    const ambiguousCmd = buildMobileApprovalDispatch({
      requestId: pendingItem.id,
      decision: "accept",
      rawPendingAttention: attentionItems,
      domainState: emptyDomainProjectionState,
      observationState,
      activeThreadId,
      liveApprovals: [],
      newId: () => "req:ambiguous",
    });
    expect(ambiguousCmd).toBeNull();

    const mismatchedRevCmd = buildMobileApprovalDispatch({
      requestId: pendingItem.id,
      decision: "accept",
      rawPendingAttention: attentionItems,
      domainState: emptyDomainProjectionState,
      observationState,
      activeThreadId,
      liveApprovals: [],
      selectedGrant: { grantId: extraGrant!.grantId, revision: Revision.make(99) },
      newId: () => "req:bad-rev",
    });
    expect(mismatchedRevCmd).toBeNull();

    const explicitCmd = buildMobileApprovalDispatch({
      requestId: pendingItem.id,
      decision: "accept",
      rawPendingAttention: attentionItems,
      domainState: emptyDomainProjectionState,
      observationState,
      activeThreadId,
      liveApprovals: [],
      selectedGrant: { grantId: extraGrant!.grantId, revision: extraGrant!.revision },
      newId: () => "req:explicit-grant",
    });
    expect(explicitCmd).toEqual({
      channel: "exodus",
      envelope: {
        command: "automation.confirmProposal",
        requestId: "req:explicit-grant",
        expectedVersion: rule.version,
        payload: {
          ruleId: rule.ruleId,
          subscriptionId: rule.subscriptionId,
          proposalDigest: "build-proposal-digest",
          proposalRequestId: "proposal-request",
          grantId: extraGrant!.grantId,
          expectedGrantRevision: extraGrant!.revision,
        },
      },
    });
  });
});

const decodeProjectRequest = Schema.decodeSync(ProjectGrantRequest);
it("dispatches one-time, persistent, and rejected project decisions with their original version", () => {
  const request = decodeProjectRequest({
    requestId: "pending-grant",
    botId: "bot",
    projectId: "p",
    conversationId: "room",
    operation: "edit",
    targetKind: "project_access",
    requestedAccess: "work",
    requestedWorkspaceRoot: "/p",
    status: "pending",
    reason: "update",
    workItemId: null,
    version: 3,
    createdAt: timestamp,
    updatedAt: timestamp,
    decidedAt: null,
  });
  const domainState = {
    ...emptyDomainProjectionState,
    projectGrantRequests: { [request.requestId]: request },
  };
  const observationState = emptyObservationProjectionState;
  const rawPendingAttention = pendingAttentionItems({ domainState, observationState, threads: [] });
  const item = rawPendingAttention[0]!;
  expect(canApproveMobilePendingItem(item, observationState, [], null)).toBe(true);
  const dispatch = (decision: "accept" | "acceptAlways" | "decline", state = domainState) =>
    buildMobileApprovalDispatch({
      requestId: item.id,
      decision,
      rawPendingAttention,
      domainState: state,
      observationState,
      activeThreadId: null,
      liveApprovals: [],
      newId: () => "cmd-project",
    });
  expect(dispatch("accept")).toMatchObject({
    channel: "exodus",
    envelope: {
      command: "access.approveProjectGrantRequest",
      payload: { expectedVersion: 3, requestId: request.requestId, once: true, access: "work" },
    },
  });
  expect(dispatch("acceptAlways")).toMatchObject({
    channel: "exodus",
    envelope: { command: "access.approveProjectGrantRequest", payload: { access: "work" } },
  });
  expect(dispatch("acceptAlways")).not.toHaveProperty("envelope.payload.once");
  expect(dispatch("decline")).toMatchObject({
    channel: "exodus",
    envelope: { command: "access.rejectProjectGrantRequest" },
  });
  expect(dispatch("accept", { ...domainState, projectGrantRequests: {} })).toBeNull();
});

it("answers only the current remote Worker host request from mobile", () => {
  const workItemId = WorkItemId.make("remote-worker");
  const environmentId = EnvironmentId.make("remote-host");
  const projectId = ProjectId.make("remote-folder");
  const item = makeWorkerItem({
    workItemId,
    projectId: null,
    targetEnvironmentId: environmentId,
    remoteProjectId: projectId,
    hostGrantRequest: {
      requestId: "original-host-request",
      botId: BOT_ADA,
      environmentId,
      projectId,
      workItemId,
      createdAt: timestamp,
      updatedAt: timestamp,
      status: "pending",
    },
    status: "waiting",
    waitingReason: "host_grant_approval",
    currentAttemptId: null,
  });
  const domainState = { ...makeWorkerBaseDomainState(), workItems: { [workItemId]: item } };
  const observationState = emptyObservationProjectionState;
  const rawPendingAttention = pendingAttentionItems({ domainState, observationState, threads: [] });
  const requestId = "host-grant-request:original-host-request";
  const answer = (decision: "acceptAlways" | "decline", state = domainState) =>
    buildMobileApprovalDispatch({
      requestId,
      decision,
      rawPendingAttention,
      domainState: state,
      observationState,
      activeThreadId: null,
      liveApprovals: [],
      newId: () => "mobile-host",
    });
  expect(answer("acceptAlways")).toMatchObject({
    channel: "exodus",
    envelope: {
      command: "work.decideHostGrant",
      payload: { requestId: "original-host-request", decision: "approve" },
    },
  });
  expect(answer("decline")).toMatchObject({ envelope: { payload: { decision: "reject" } } });
  expect(answer("acceptAlways", { ...domainState, workItems: {} })).toBeNull();
});

it("does not dispatch a generic thread approval when the current Worker attempt cannot be verified", () => {
  const workItemId = WorkItemId.make("worker-runtime");
  const runtimeRequestId = RuntimeRequestId.make("worker-request");
  const item = makeWorkerItem({ workItemId });
  const attempt = makeWorkerAttempt(workItemId);
  const threadId = ThreadId.make("thread-worker-runtime");
  const state = {
    ...makeWorkerBaseDomainState(),
    workItems: { [workItemId]: item },
    workAttempts: { [attempt.attemptId]: attempt },
  };
  const card: PendingAttentionItem = {
    id: "worker-card",
    kind: "runtime_approval",
    botId: BOT_ADA,
    projectId: null,
    workItemId,
    ruleId: null,
    threadId,
    runtimeRequestId,
    waitingReason: null,
    title: "Approval",
    detail: null,
    occurredAt: timestamp,
    target: { kind: "background-work", filter: { workItemId } },
  };
  const answer = (domainState = state, pending = card) =>
    buildMobileApprovalDispatch({
      requestId: pending.id,
      decision: "accept",
      rawPendingAttention: [pending],
      domainState,
      observationState: emptyObservationProjectionState,
      activeThreadId: ThreadId.make("another-thread"),
      liveApprovals: [],
      newId: () => "mobile-worker",
    });
  expect(answer()).toMatchObject({
    channel: "exodus",
    envelope: {
      command: "work.answerRuntimeRequest",
      payload: {
        workItemId,
        attemptId: attempt.attemptId,
        childThreadId: threadId,
        runtimeRequestId,
      },
    },
  });
  expect(answer({ ...state, workAttempts: {} })).toBeNull();
  expect(
    answer({
      ...state,
      workAttempts: {
        [attempt.attemptId]: { ...attempt, childThreadId: ThreadId.make("stale-thread") },
      },
    }),
  ).toBeNull();
  const { runtimeRequestId: _, ...missingRequest } = card;
  expect(answer(state, missingRequest)).toBeNull();
  expect(answer(state, { ...card, workItemId: null })).toMatchObject({
    channel: "orchestration",
    input: { type: "runtime-request.respond", threadId, requestId: runtimeRequestId },
  });
});
