import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { AutomationGrant } from "@exodus/contracts/automation";
import { ObservationRule } from "@exodus/contracts/observation";
import { RequestId, Revision } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import {
  buildAttentionCommand,
  projectAttention,
} from "~/domains/work/attention/attentionController";
import { buildAttentionThread } from "~/domains/work/attention/useAttentionController";
import {
  NodeId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import {
  attentionThread,
  attempt,
  bindingFor,
  delivery,
  domainWithRunningAndPublishedWork,
  publishedDelivery,
  domainWithGrant,
  emptyObservation,
  grantRequest,
  runtimeRequest,
  timestamp,
  workItem,
} from "./attentionFixtures";

const requestId = RequestId.make("attention-action");
const decodeGrant = Schema.decodeUnknownSync(AutomationGrant);
const decodeRule = Schema.decodeUnknownSync(ObservationRule);

it("keeps unviewed work deliveries in Activity without adding to pending attention", () => {
  const projection = projectAttention({
    domainState: domainWithRunningAndPublishedWork,
    observationState: emptyObservation,
  });
  expect(projection.anchor).toEqual({ pendingCount: 0, runningCount: 1 });
  expect(projection.card.activityEntries.map((item) => item.id)).toEqual([
    `work-delivery:${publishedDelivery.deliveryId}`,
  ]);
  expect(projection.card.activityEntries[0]).not.toHaveProperty("unread");
  expect(projection.card.pendingItems).toEqual([]);
});

it("uses a short local time today and preserves the full timestamp for details", () => {
  const now = Date.parse(publishedDelivery.publishedAt);
  const project = (current: number) =>
    projectAttention({
      domainState: domainWithRunningAndPublishedWork,
      observationState: emptyObservation,
      now: current,
      locale: "en-US",
    }).card.activityEntries[0]!;
  const today = project(now);
  expect(today.timestampLabel).toBe(
    new Intl.DateTimeFormat("en-US", { timeStyle: "short" }).format(now),
  );
  expect(today.fullTimestampLabel).not.toBe(today.timestampLabel);
  expect(project(now + 86400000).timestampLabel).not.toBe(today.timestampLabel);
});

it("does not offer Retry for an unconfirmed Worker and still offers it after a committed failure", () => {
  const unknownWork = workItem("waiting", "unknown_outcome");
  const unknownAttempt = { ...attempt, phase: "dispatch_unknown" as const };
  const unknownProjection = projectAttention({
    domainState: {
      ...emptyDomainProjectionState,
      workItems: { [unknownWork.workItemId]: unknownWork },
      workAttempts: { [unknownAttempt.attemptId]: unknownAttempt },
    },
    observationState: emptyObservation,
  });
  const unknownRow = unknownProjection.card.pendingItems[0];
  expect(unknownRow?.action).toMatchObject({ kind: "work", canRetry: false });
  expect(unknownRow).toBeDefined();
  if (unknownRow) {
    expect(buildAttentionCommand(unknownRow, requestId, { kind: "retry" })).toBeNull();
  }

  const failedWork = workItem("waiting", "failed");
  const failedAttempt = {
    ...attempt,
    phase: "result_committed" as const,
    terminalOutcome: "failed" as const,
    failureReason: "Isolated worker snapshot was not found.",
  };
  const failedProjection = projectAttention({
    domainState: {
      ...emptyDomainProjectionState,
      workItems: { [failedWork.workItemId]: failedWork },
      workAttempts: { [failedAttempt.attemptId]: failedAttempt },
    },
    observationState: emptyObservation,
  });
  const failedRow = failedProjection.card.pendingItems[0];
  expect(failedRow?.action).toMatchObject({ kind: "work", canRetry: true });
});

it.each(["failed", "user_decision", "unknown_outcome"])(
  "shows the WorkItem waiting for %s",
  (waitingReason) => {
    const waiting = workItem("waiting", waitingReason);
    const projection = projectAttention({
      domainState: {
        ...emptyDomainProjectionState,
        workItems: { [waiting.workItemId]: waiting },
        workDeliveries: { [delivery.deliveryId]: delivery },
      },
      observationState: emptyObservation,
    });
    expect(projection.card.pendingItems[0]?.item.waitingReason).toBe(waitingReason);
    expect(projection.card.activityEntries).toEqual([]);
  },
);

it.each(["bot_main", "room_member", "bot_fork"] as const)(
  "builds the native approval response for %s",
  (kind) => {
    const binding = bindingFor(kind);
    const approval = runtimeRequest("permission");
    const projection = projectAttention({
      domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
      observationState: emptyObservation,
      threads: [
        attentionThread(kind, [
          approval,
          runtimeRequest("auth_refresh"),
          runtimeRequest("dynamic_tool_call"),
          runtimeRequest("permission", { id: "runtime:expired", status: "expired" }),
        ]),
      ],
    });
    expect(projection.anchor.pendingCount).toBe(1);
    const row = projection.card.pendingItems[0]!;
    expect(row.item.target).toEqual({
      kind: "conversation",
      conversationId: binding.conversationId,
      presentation: "timeline",
    });
    expect(
      buildAttentionCommand(row, requestId, { kind: "approval", decision: "decline" }),
    ).toEqual({
      channel: "orchestration",
      envelope: {
        type: "runtime-request.respond",
        commandId: requestId,
        threadId: binding.threadId,
        requestId: approval.id,
        decision: "decline",
        answeredBy: { kind: "user" },
      },
    });
  },
);

it("counts only the current Worker's escalated questions and avoids duplicating the decision row", () => {
  const binding = bindingFor("ephemeral_worker");
  const waiting = workItem("waiting", "user_decision");
  const grantedQuestion = runtimeRequest("user_input", {
    id: "runtime:escalated",
    escalatedToUserAt: timestamp,
    escalatedByBotId: "bot:alpha",
  });
  const projection = projectAttention({
    domainState: {
      ...emptyDomainProjectionState,
      bindings: { [binding.bindingId]: binding },
      workItems: { [waiting.workItemId]: waiting },
      workAttempts: { [attempt.attemptId]: attempt },
    },
    observationState: emptyObservation,
    threads: [attentionThread("ephemeral_worker", [runtimeRequest("user_input"), grantedQuestion])],
  });
  expect(projection.anchor.pendingCount).toBe(1);
  const response = { kind: "user_input", answers: { tool: "make" } } as const;
  expect(buildAttentionCommand(projection.card.pendingItems[0]!, requestId, response)).toEqual({
    channel: "exodus",
    envelope: {
      command: "work.answerRuntimeRequest",
      requestId,
      payload: {
        workItemId: waiting.workItemId,
        attemptId: attempt.attemptId,
        childThreadId: attempt.childThreadId,
        runtimeRequestId: grantedQuestion.id,
        response,
        answeredBy: { kind: "user" },
      },
    },
  });
});

it.each(["approve", "deny"] as const)(
  "uses a versioned native project-grant envelope to %s",
  (kind) => {
    const { card } = projectAttention({
      domainState: domainWithGrant,
      observationState: emptyObservation,
    });
    expect(buildAttentionCommand(card.pendingItems[0]!, requestId, { kind })).toEqual({
      channel: "exodus",
      envelope: {
        command:
          kind === "approve"
            ? "access.approveProjectGrantRequest"
            : "access.rejectProjectGrantRequest",
        requestId,
        payload: { requestId: grantRequest.requestId, expectedVersion: grantRequest.version },
      },
    });
  },
);

it("requires a matching grant revision to confirm the exact automation proposal", () => {
  const audience = { kind: "project", projectId: grantRequest.projectId };
  const action = {
    schemaVersion: 1,
    executorKind: "bot_worker",
    subject: "Triage build failures",
    params: {},
    toolIds: [],
    audience,
  };
  const grant = decodeGrant({
    grantId: "grant:automation",
    botId: grantRequest.botId,
    projectId: grantRequest.projectId,
    ceiling: {
      schemaVersion: 1,
      sourceSelectors: [{ ownerKind: "project", projectId: grantRequest.projectId }],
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
    revision: 2,
    revokedAt: null,
    commandRequestId: "grant-command",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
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
      expectedGrantRevision: 2,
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
  const projection = projectAttention({
    domainState: emptyDomainProjectionState,
    observationState: {
      ...emptyObservation,
      rules: { [rule.ruleId]: rule },
      automationGrants: { [grant.grantId]: grant },
    },
  });
  const row = projection.card.pendingItems[0]!;
  const payload = {
    ruleId: rule.ruleId,
    subscriptionId: rule.subscriptionId,
    proposalDigest: "build-proposal-digest",
    proposalRequestId: "proposal-request",
  };
  expect(buildAttentionCommand(row, requestId, { kind: "confirm-automation", grant })).toEqual({
    channel: "exodus",
    envelope: {
      command: "automation.confirmProposal",
      requestId,
      expectedVersion: rule.version,
      payload: { ...payload, grantId: grant.grantId, expectedGrantRevision: grant.revision },
    },
  });
  expect(buildAttentionCommand(row, requestId, { kind: "deny" })).toEqual({
    channel: "exodus",
    envelope: {
      command: "automation.rejectProposal",
      requestId,
      expectedVersion: rule.version,
      payload,
    },
  });
  expect(
    buildAttentionCommand(row, requestId, {
      kind: "confirm-automation",
      grant: { ...grant, revision: Revision.make(3) },
    }),
  ).toBeNull();
});

it("does not recreate a question from a stale shell after synchronized detail clears it", () => {
  const binding = bindingFor("bot_main");
  const request = runtimeRequest("user_input");
  const thread = buildAttentionThread(
    {
      id: ThreadId.make(binding.threadId),
      title: "Deploy pipeline",
      updatedAt: request.createdAt,
      pendingRuntimeRequest: { id: request.id, kind: request.kind, createdAt: request.createdAt },
    },
    { runtimeRequests: [], turnItems: [] },
  );
  const projection = projectAttention({
    domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
    observationState: emptyObservation,
    threads: [thread],
  });
  expect(projection.anchor.pendingCount).toBe(0);
});

it.each(["secret_request", "link_request"] as const)(
  "projects waiting %s cards into pending attention with a binding-scoped source anchor and clears once answered",
  (cardType) => {
    const binding = bindingFor("bot_main");
    const utcNow = DateTime.makeUnsafe(timestamp);
    const turnItemId = TurnItemId.make(`turn:${cardType}`);
    const pendingRuntimeRequest = {
      id: RuntimeRequestId.make(turnItemId),
      kind: "user_input" as const,
      createdAt: utcNow,
      blocking: true,
      userOnly: true,
    };

    const baseTurnItem = {
      id: turnItemId,
      threadId: ThreadId.make(binding.threadId),
      runId: RunId.make("run:main"),
      nodeId: NodeId.make("node:card"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "waiting" as const,
      title: null,
      startedAt: utcNow,
      completedAt: null,
      updatedAt: utcNow,
    };

    const pendingItem =
      cardType === "secret_request"
        ? {
            ...baseTurnItem,
            type: "secret_request" as const,
            label: "API key",
            reason: "Authenticate CLI",
            secretStatus: "pending" as const,
          }
        : {
            ...baseTurnItem,
            type: "link_request" as const,
            reason: "Connect remote host",
            linkStatus: "pending" as const,
          };

    const emptyDetail = {
      thread: { id: ThreadId.make(binding.threadId) },
      runs: [],
      turnItems: [pendingItem],
      runtimeRequests: [],
    } as unknown as Parameters<typeof buildAttentionThread>[1];

    const thread = buildAttentionThread(
      {
        id: ThreadId.make(binding.threadId),
        title: "Deploy pipeline",
        updatedAt: utcNow,
        pendingRuntimeRequest,
      },
      emptyDetail,
    );

    expect(thread.runtimeRequests).toEqual([]);
    const projection = projectAttention({
      domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
      observationState: emptyObservation,
      threads: [thread],
    });

    expect(projection.anchor.pendingCount).toBe(1);
    expect(projection.card.pendingItems[0]).toMatchObject({
      kind: "question",
      summary: "Deploy pipeline",
      sourceAnchor: { bindingId: binding.bindingId, turnItemId },
      action: null,
    });

    // Once the card transitions out of pending, stale shell pendingRuntimeRequest is suppressed.
    const answeredItem =
      pendingItem.type === "secret_request"
        ? { ...pendingItem, secretStatus: "saved" as const }
        : { ...pendingItem, linkStatus: "declined" as const };
    const answeredThread = buildAttentionThread(
      {
        id: ThreadId.make(binding.threadId),
        title: "Deploy pipeline",
        updatedAt: utcNow,
        pendingRuntimeRequest,
      },
      { ...emptyDetail, turnItems: [answeredItem] },
    );
    const settledProjection = projectAttention({
      domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
      observationState: emptyObservation,
      threads: [answeredThread],
    });
    expect(settledProjection.anchor.pendingCount).toBe(0);
  },
);
