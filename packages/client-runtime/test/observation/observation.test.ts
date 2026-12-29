import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  ProjectId,
  AutomationGrantId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationCorrelationId,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  RoomId,
  SourceDisclosureId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { AutomationGrant, SourceDisclosureGrant } from "@exodus/contracts/automation";
import {
  ObservationCorrelation,
  ObservationCoverageInterval,
  ObservationCursor,
  ObservationDelivery,
  ObservationEvent,
  ObservationProjectionStreamItem,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../src/protocol/command/command.ts";
import {
  buildObservationNotificationFeed,
  selectCorrelatedEventsForTarget,
  selectCorrelationsForEvent,
  selectRecentObservationEvents,
} from "../../src/observation/awareness/feeds.ts";
import {
  makeCreateObservationSubscriptionEnvelope,
  makeUpdateObservationSubscriptionEnvelope,
  makePauseObservationSubscriptionEnvelope,
  makeResumeObservationSubscriptionEnvelope,
  makeDeleteObservationSubscriptionEnvelope,
} from "../../src/observation/subscription/envelopes.ts";
import {
  makeCreateAutomationRuleEnvelope,
  makeUpdateAutomationRuleEnvelope,
  makePauseAutomationRuleEnvelope,
  makeResumeAutomationRuleEnvelope,
  makeRevokeAutomationRuleEnvelope,
  makeConfirmAutomationProposalEnvelope,
  makeRejectAutomationProposalEnvelope,
} from "../../src/automation/rule/envelopes.ts";
import {
  makePutAutomationGrantEnvelope,
  makeRevokeAutomationGrantEnvelope,
} from "../../src/automation/grant/envelopes.ts";
import { selectAutomationGrants } from "../../src/automation/rule/selectors.ts";
import {
  makeGrantSourceDisclosureEnvelope,
  makeRevokeSourceDisclosureEnvelope,
} from "../../src/access/disclosure/envelopes.ts";
import { selectDisclosureGrants } from "../../src/access/disclosure/selectors.ts";
import {
  classifyObservationRuleLifecycle,
  classifySuppressedDelivery,
  selectAwaitingApprovalRules,
  selectBotlessSubscriptions,
  selectCoverageIntervalsForSubscription,
  selectObservationCursorHealth,
  selectObservationDeliveriesByChannel,
  selectObservationRules,
  selectObservationRuleStatusSummary,
  selectObservationSubscriptionHealth,
  selectObservationSubscriptions,
  selectProjectScopedSubscriptions,
  selectSubscriptionsWithHistoryGap,
  selectSuppressedDeliveryBreakdown,
  selectSuppressedObservationDeliveries,
  selectWithheldRulePausedDeliveries,
} from "../../src/observation/truth/selectors.ts";
import {
  applyObservationProjectionStreamItem,
  coverageIntervalKey,
  emptyObservationProjectionState,
  foldObservationProjectionStream,
  type ObservationProjectionState,
} from "../../src/observation/truth/state.ts";

import {
  isBotlessSubscription,
  isProjectScopedSubscription,
} from "../../src/observation/truth/selectors.ts";

const decodeSubscription = Schema.decodeUnknownSync(ObservationSubscription);
const decodeCursor = Schema.decodeUnknownSync(ObservationCursor);
const decodeInterval = Schema.decodeUnknownSync(ObservationCoverageInterval);
const decodeEvent = Schema.decodeUnknownSync(ObservationEvent);
const decodeCorrelation = Schema.decodeUnknownSync(ObservationCorrelation);
const decodeRule = Schema.decodeUnknownSync(ObservationRule);
const decodeDelivery = Schema.decodeUnknownSync(ObservationDelivery);
const decodeGrant = Schema.decodeUnknownSync(AutomationGrant);
const decodeDisclosure = Schema.decodeUnknownSync(SourceDisclosureGrant);
const decodeStreamItem = Schema.decodeUnknownSync(ObservationProjectionStreamItem);

const t0 = "2026-11-26T00:00:00.000Z";
const t1 = "2026-11-26T00:01:00.000Z";
const t2 = "2026-11-26T00:02:00.000Z";
const t3 = "2026-11-26T00:03:00.000Z";

const projectAlpha = ProjectId.make("project:alpha");
const projectBeta = ProjectId.make("project:beta");
const botMain = BotId.make("bot:main");
const botHelper = BotId.make("bot:helper");
const convMain = ConversationId.make("conversation:main");
const roomAlpha = RoomId.make("room:alpha");
const grantAlphaId = AutomationGrantId.make("grant:alpha");
const disclosureId = SourceDisclosureId.make("disclosure:alpha");
const grantRequestId = RequestId.make("req:grant-1");

const grantAlpha = decodeGrant({
  grantId: grantAlphaId,
  botId: botMain,
  projectId: projectAlpha,
  ceiling: {
    schemaVersion: 1,
    sourceSelectors: [{ ownerKind: "project", projectId: projectAlpha }],
    triggers: ["webhook"],
    allowedActions: [
      {
        schemaVersion: 1,
        executorKind: "bot_worker",
        toolIds: [],
        audience: { kind: "project", projectId: projectAlpha },
      },
    ],
    allowedToolIds: [],
    runtimeCeiling: { maxRuntimeMode: "approval-required", allowNetwork: false },
    allowedAudiences: [{ kind: "project", projectId: projectAlpha }],
    minIntervalMs: 0,
    quotaWindowMs: 60_000,
    maxRunsPerWindow: 5,
    maxCostUnitsPerWindow: null,
    maxConcurrency: 1,
    maxDepth: 1,
    maxFanOut: 1,
    allowWebhook: true,
    allowOfflineCatchup: true,
  },
  revision: Revision.make(1),
  revokedAt: null,
  commandRequestId: grantRequestId,
  createdAt: t0,
  updatedAt: t0,
});

const botlessPersonalSub = decodeSubscription({
  subscriptionId: ObservationSubscriptionId.make("sub:personal"),
  sourceKind: "schedule",
  targetKey: "daily-personal-digest",
  credentialScopeKey: "user:personal",
  filterDigest: "interval:3600000",
  ownerKind: "user_private",
  ownerId: "user",
  projectId: null,
  exclusiveBotId: null,
  schedule: { type: "interval", everyMs: 3_600_000 },
  nextDueAt: t2,
  status: "active",
  version: EntityVersion.make(1),
  createdAt: t0,
  updatedAt: t0,
});

const botlessProjectSub = decodeSubscription({
  subscriptionId: ObservationSubscriptionId.make("sub:project-alpha"),
  sourceKind: "webhook",
  targetKey: "github:alpha:ci",
  credentialScopeKey: "project:alpha:token",
  filterDigest: "branch:main",
  ownerKind: "project",
  ownerId: projectAlpha,
  projectId: projectAlpha,
  exclusiveBotId: null,
  schedule: null,
  nextDueAt: null,
  status: "active",
  version: EntityVersion.make(1),
  createdAt: t0,
  updatedAt: t0,
});

const botExclusiveSub = decodeSubscription({
  subscriptionId: ObservationSubscriptionId.make("sub:bot-exclusive"),
  sourceKind: "pull_request",
  targetKey: "pr:alpha:42",
  credentialScopeKey: "project:alpha:token",
  filterDigest: "pr:42",
  ownerKind: "project",
  ownerId: projectAlpha,
  projectId: projectAlpha,
  exclusiveBotId: botMain,
  schedule: null,
  nextDueAt: null,
  status: "paused",
  version: EntityVersion.make(1),
  createdAt: t1,
  updatedAt: t1,
});

const botPrivateSub = decodeSubscription({
  subscriptionId: ObservationSubscriptionId.make("sub:bot-private"),
  sourceKind: "issue",
  targetKey: "issue:beta:9",
  credentialScopeKey: "project:beta:token",
  filterDigest: "issue:9",
  ownerKind: "bot_private",
  ownerId: botHelper,
  projectId: projectBeta,
  exclusiveBotId: botHelper,
  schedule: null,
  nextDueAt: null,
  status: "active",
  version: EntityVersion.make(1),
  createdAt: t1,
  updatedAt: t1,
});

const disclosurePersonal = decodeDisclosure({
  disclosureId,
  targetBotId: botMain,
  ruleId: null,
  sourceId: null,
  sourceRevision: null,
  subscriptionId: botlessPersonalSub.subscriptionId,
  expiresAt: null,
  revokedAt: null,
  revision: Revision.make(1),
  commandRequestId: grantRequestId,
  createdAt: t0,
  updatedAt: t0,
});

const fullCursor = decodeCursor({
  subscriptionId: botlessPersonalSub.subscriptionId,
  cursorValue: "cursor:t1",
  coverageMode: "full_catchup",
  coveredFromAt: t0,
  coveredThroughAt: t1,
  gapReason: null,
  lastSyncAt: t1,
  version: EntityVersion.make(2),
});

const gapCursor = decodeCursor({
  subscriptionId: botlessProjectSub.subscriptionId,
  cursorValue: "cursor:latest-100",
  coverageMode: "history_gap",
  coveredFromAt: t2,
  coveredThroughAt: t2,
  gapReason: "Upstream webhook backlog truncated past 100 events",
  lastSyncAt: t2,
  version: EntityVersion.make(1),
});

const snapshotCursor = decodeCursor({
  subscriptionId: botExclusiveSub.subscriptionId,
  cursorValue: "sha:head",
  coverageMode: "latest_snapshot",
  coveredFromAt: t1,
  coveredThroughAt: t1,
  gapReason: null,
  lastSyncAt: t1,
  version: EntityVersion.make(1),
});

const preservedGapInterval = decodeInterval({
  subscriptionId: botExclusiveSub.subscriptionId,
  cursorVersion: Revision.make(1),
  intervalOrdinal: 0,
  coverageMode: "history_gap",
  coveredFromAt: null,
  coveredThroughAt: null,
  gapReason: "Relay downtime caused prior snapshot gap",
  createdAt: t0,
});

const latestSnapshotInterval = decodeInterval({
  subscriptionId: botExclusiveSub.subscriptionId,
  cursorVersion: Revision.make(1),
  intervalOrdinal: 1,
  coverageMode: "latest_snapshot",
  coveredFromAt: t1,
  coveredThroughAt: t1,
  gapReason: null,
  createdAt: t1,
});

const secretWebhookPayload = {
  secretToken: "RAW_WEBHOOK_BODY_SECRET_DO_NOT_LEAK",
  diff: "diff --git a/secrets.txt b/secrets.txt",
};

const personalEvent = decodeEvent({
  eventId: ObservationEventId.make("evt:personal-1"),
  subscriptionId: botlessPersonalSub.subscriptionId,
  dedupeKey: "tick:t1",
  sourceRef: { sourceId: SourceId.make("src:personal-1"), revision: Revision.make(1) },
  occurredAt: t1,
  receivedAt: t1,
  relayReceivedAt: null,
  summaryTitle: "Daily schedule synced",
  payload: { secretPersonalText: "RAW_PERSONAL_PAYLOAD_NEVER_IN_FEED" },
  createdAt: t1,
});

const projectEvent = decodeEvent({
  eventId: ObservationEventId.make("evt:project-2"),
  subscriptionId: botlessProjectSub.subscriptionId,
  dedupeKey: "webhook:delivery-2",
  sourceRef: { sourceId: SourceId.make("src:project-2"), revision: Revision.make(3) },
  occurredAt: t2,
  receivedAt: t2,
  relayReceivedAt: t3,
  summaryTitle: "CI workflow failed on main",
  payload: secretWebhookPayload,
  createdAt: t2,
});

const roomCorrelation = decodeCorrelation({
  correlationId: ObservationCorrelationId.make("corr:room-alpha"),
  eventId: personalEvent.eventId,
  targetKind: "room",
  targetId: roomAlpha,
  createdAt: t1,
});

const conversationCorrelation = decodeCorrelation({
  correlationId: ObservationCorrelationId.make("corr:conv-main"),
  eventId: projectEvent.eventId,
  targetKind: "conversation",
  targetId: convMain,
  createdAt: t2,
});

const workflowAction = {
  schemaVersion: 1 as const,
  executorKind: "deterministic_workflow" as const,
  subject: "CI triage workflow",
  params: { branch: "main" },
  toolIds: [],
  audience: { kind: "project" as const, projectId: projectAlpha },
};

const workerAction = {
  schemaVersion: 1 as const,
  executorKind: "bot_worker" as const,
  subject: "Inspect CI failure",
  params: { repo: "alpha" },
  toolIds: [],
  audience: { kind: "project" as const, projectId: projectAlpha },
};

const activeWorkflowRule = decodeRule({
  ruleId: ObservationRuleId.make("rule:workflow-active"),
  subscriptionId: botlessProjectSub.subscriptionId,
  executorKind: "deterministic_workflow",
  responsibleBotId: null,
  targetProjectId: projectAlpha,
  workflowName: "ci-triage-workflow",
  creatorKind: "user",
  grantId: null,
  grantRevision: null,
  action: workflowAction,
  pendingProposal: null,
  resumeAfterSequence: null,
  coalesceWindowMs: 5_000,
  offlineCatchupEnabled: false,
  maxWakesPerWindow: 5,
  quotaWindowMs: 60_000,
  status: "active",
  version: EntityVersion.make(1),
  createdAt: t0,
  updatedAt: t0,
});

const pausedBotRule = decodeRule({
  ruleId: ObservationRuleId.make("rule:bot-paused"),
  subscriptionId: botlessProjectSub.subscriptionId,
  executorKind: "bot_worker",
  responsibleBotId: botMain,
  targetProjectId: projectAlpha,
  workflowName: null,
  creatorKind: "user",
  grantId: grantAlphaId,
  grantRevision: Revision.make(1),
  action: workerAction,
  pendingProposal: null,
  resumeAfterSequence: 5,
  coalesceWindowMs: 1_000,
  offlineCatchupEnabled: true,
  maxWakesPerWindow: 2,
  quotaWindowMs: 60_000,
  status: "paused",
  version: EntityVersion.make(1),
  createdAt: t0,
  updatedAt: t1,
});

const awaitingApprovalRule = decodeRule({
  ruleId: ObservationRuleId.make("rule:bot-approval"),
  subscriptionId: botlessProjectSub.subscriptionId,
  executorKind: "bot_worker",
  responsibleBotId: botHelper,
  targetProjectId: projectAlpha,
  workflowName: null,
  creatorKind: "bot",
  grantId: null,
  grantRevision: null,
  action: workerAction,
  pendingProposal: {
    schemaVersion: 1,
    proposalDigest: "sha256:proposal",
    expectedRuleVersion: EntityVersion.make(1),
    expectedGrantRevision: null,
    requestId: grantRequestId,
    proposedAction: workerAction,
  },
  resumeAfterSequence: null,
  coalesceWindowMs: 0,
  offlineCatchupEnabled: false,
  maxWakesPerWindow: 1,
  quotaWindowMs: 60_000,
  status: "awaiting_approval",
  version: EntityVersion.make(1),
  createdAt: t0,
  updatedAt: t1,
});

const unboundBotRule = decodeRule({
  ruleId: ObservationRuleId.make("rule:bot-unbound"),
  subscriptionId: botlessProjectSub.subscriptionId,
  executorKind: "bot_worker",
  responsibleBotId: botHelper,
  targetProjectId: projectAlpha,
  workflowName: null,
  creatorKind: "user",
  grantId: null,
  grantRevision: null,
  action: workerAction,
  pendingProposal: null,
  resumeAfterSequence: null,
  coalesceWindowMs: 0,
  offlineCatchupEnabled: false,
  maxWakesPerWindow: 1,
  quotaWindowMs: 60_000,
  status: "unbound",
  version: EntityVersion.make(2),
  createdAt: t0,
  updatedAt: t2,
});

const revokedBotRule = decodeRule({
  ruleId: ObservationRuleId.make("rule:bot-revoked"),
  subscriptionId: botExclusiveSub.subscriptionId,
  executorKind: "bot_worker",
  responsibleBotId: botMain,
  targetProjectId: projectAlpha,
  workflowName: null,
  creatorKind: "user",
  grantId: null,
  grantRevision: null,
  action: workerAction,
  pendingProposal: null,
  resumeAfterSequence: null,
  coalesceWindowMs: 0,
  offlineCatchupEnabled: false,
  maxWakesPerWindow: 1,
  quotaWindowMs: 60_000,
  status: "revoked",
  version: EntityVersion.make(2),
  createdAt: t1,
  updatedAt: t2,
});

const personalNotificationDelivery = decodeDelivery({
  deliveryId: ObservationDeliveryId.make("del:notif-personal"),
  subscriptionId: botlessPersonalSub.subscriptionId,
  ruleId: null,
  ruleVersion: null,
  channel: "notification_view",
  grantId: null,
  grantRevision: null,
  coalesceKey: "tick:t1",
  eventIds: [personalEvent.eventId],
  sourceRefs: [personalEvent.sourceRef],
  sealedAction: null,
  timingGeneration: null,
  dueMonoMs: null,
  claimGeneration: null,
  claimedMonoMs: null,
  status: "pending",
  executionRef: null,
  reason: null,
  createdAt: t1,
  updatedAt: t1,
});

const projectNotificationDelivery = decodeDelivery({
  deliveryId: ObservationDeliveryId.make("del:notif-project"),
  subscriptionId: botlessProjectSub.subscriptionId,
  ruleId: null,
  ruleVersion: null,
  channel: "notification_view",
  grantId: null,
  grantRevision: null,
  coalesceKey: "webhook:delivery-2",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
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

const withheldPausedDelivery = decodeDelivery({
  deliveryId: ObservationDeliveryId.make("del:exec-withheld"),
  subscriptionId: botlessProjectSub.subscriptionId,
  ruleId: pausedBotRule.ruleId,
  ruleVersion: EntityVersion.make(1),
  channel: "worker_execution",
  grantId: grantAlphaId,
  grantRevision: Revision.make(1),
  coalesceKey: "paused-batch-1",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
  sealedAction: null,
  timingGeneration: null,
  dueMonoMs: null,
  claimGeneration: null,
  claimedMonoMs: null,
  status: "withheld_rule_paused",
  executionRef: null,
  reason: "Automation rule paused by human",
  createdAt: t2,
  updatedAt: t2,
});

const offlineSuppressedDelivery = decodeDelivery({
  deliveryId: ObservationDeliveryId.make("del:wake-offline"),
  subscriptionId: botlessProjectSub.subscriptionId,
  ruleId: pausedBotRule.ruleId,
  ruleVersion: EntityVersion.make(1),
  channel: "worker_execution",
  grantId: grantAlphaId,
  grantRevision: Revision.make(1),
  coalesceKey: "offline-batch-1",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
  sealedAction: null,
  timingGeneration: null,
  dueMonoMs: null,
  claimGeneration: null,
  claimedMonoMs: null,
  status: "suppressed_offline",
  executionRef: null,
  reason: "Offline catch-up is disabled",
  createdAt: t2,
  updatedAt: t2,
});

const quotaSuppressedDelivery = decodeDelivery({
  deliveryId: ObservationDeliveryId.make("del:wake-quota"),
  subscriptionId: botlessProjectSub.subscriptionId,
  ruleId: pausedBotRule.ruleId,
  ruleVersion: EntityVersion.make(1),
  channel: "worker_execution",
  grantId: grantAlphaId,
  grantRevision: Revision.make(1),
  coalesceKey: "quota-burst-1",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
  sealedAction: null,
  timingGeneration: null,
  dueMonoMs: null,
  claimGeneration: null,
  claimedMonoMs: null,
  status: "suppressed_quota",
  executionRef: null,
  reason: "Rule wake quota exhausted",
  createdAt: t2,
  updatedAt: t3,
});

const unauthorizedSuppressedDelivery = decodeDelivery({
  deliveryId: ObservationDeliveryId.make("del:exec-unauth"),
  subscriptionId: botlessProjectSub.subscriptionId,
  ruleId: activeWorkflowRule.ruleId,
  ruleVersion: EntityVersion.make(1),
  channel: "deterministic_execution",
  grantId: null,
  grantRevision: null,
  coalesceKey: "wf-1",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
  sealedAction: null,
  timingGeneration: null,
  dueMonoMs: null,
  claimGeneration: null,
  claimedMonoMs: null,
  status: "denied_auth",
  executionRef: null,
  reason: "Project authorization revoked",
  createdAt: t3,
  updatedAt: t3,
});

function buildSampleState(): ObservationProjectionState {
  return applyObservationProjectionStreamItem(emptyObservationProjectionState, {
    kind: "snapshot",
    snapshot: {
      cursor: ProjectionCursor.make({ streamId: "exodus_observation", sequence: 10 }),
      subscriptions: [botlessPersonalSub, botlessProjectSub, botExclusiveSub, botPrivateSub],
      cursors: [fullCursor, gapCursor, snapshotCursor],
      coverageIntervals: [preservedGapInterval, latestSnapshotInterval],
      events: [personalEvent, projectEvent],
      correlations: [roomCorrelation, conversationCorrelation],
      rules: [
        activeWorkflowRule,
        pausedBotRule,
        awaitingApprovalRule,
        unboundBotRule,
        revokedBotRule,
      ],
      deliveries: [
        personalNotificationDelivery,
        projectNotificationDelivery,
        withheldPausedDelivery,
        offlineSuppressedDelivery,
        quotaSuppressedDelivery,
        unauthorizedSuppressedDelivery,
      ],
      automationGrants: [grantAlpha],
      disclosureGrants: [disclosurePersonal],
    },
  });
}

describe("client-runtime observation projections and selectors", () => {
  it.each(["external.news", "builtin.issue", "builtin.pull-request"])(
    "tracks %s attempts independently of cursor history and rejects stale results after recovery or edits",
    (sourceKind) => {
      const news = decodeSubscription({
        ...botlessPersonalSub,
        sourceKind,
        version: 2,
        schedule: null,
        nextDueAt: null,
      });
      const delta = (sequence: number, value: ObservationSubscription) =>
        decodeStreamItem({
          kind: "delta",
          delta: {
            cursor: ProjectionCursor.make({ streamId: "exodus_observation", sequence }),
            eventId: EventId.make(`news-attempt-${sequence}`),
            requestId: null,
            occurredAt: t3,
            change: { kind: "upsert", entity: { entity: "subscription", value } },
          },
        });
      const health = (state: ObservationProjectionState) =>
        selectObservationCursorHealth(state, news.subscriptionId);
      const initial = foldObservationProjectionStream([delta(11, news)], buildSampleState());
      expect(health(initial)).toMatchObject({ lastSyncAt: null, cursor: fullCursor });
      const limited = decodeSubscription({
        ...news,
        collection: {
          lastAttemptAt: t1,
          lastSuccessAt: null,
          failure: "rate_limited",
          retryAt: t2,
        },
      });
      const failed = foldObservationProjectionStream([delta(12, limited)], initial);
      expect(health(failed).collection).toEqual(limited.collection);
      const success = decodeSubscription({
        ...news,
        collection: { lastAttemptAt: t2, lastSuccessAt: t3, failure: null, retryAt: null },
      });
      const recovered = foldObservationProjectionStream(
        [delta(13, success), delta(12, limited), delta(14, limited)],
        failed,
      );
      expect(health(recovered)).toMatchObject({ collection: success.collection, lastSyncAt: t3 });
      const changed = foldObservationProjectionStream(
        [delta(15, decodeSubscription({ ...news, version: 3 })), delta(16, success)],
        recovered,
      );
      expect(health(changed).collection).toBeUndefined();
      expect(health(changed).lastSyncAt).toBeNull();
    },
  );

  it("separates botless vs project-scoped subscriptions and preserves history_gap intervals alongside latest_snapshot", () => {
    const state = buildSampleState();

    expect(isBotlessSubscription(botlessPersonalSub)).toBe(true);
    expect(isBotlessSubscription(botlessProjectSub)).toBe(true);
    expect(isBotlessSubscription(botExclusiveSub)).toBe(false);
    expect(isBotlessSubscription(botPrivateSub)).toBe(false);

    expect(isProjectScopedSubscription(botlessPersonalSub)).toBe(false);
    expect(isProjectScopedSubscription(botlessProjectSub)).toBe(true);
    expect(isProjectScopedSubscription(botExclusiveSub)).toBe(true);

    expect(selectBotlessSubscriptions(state).map((sub) => sub.subscriptionId)).toEqual([
      botlessPersonalSub.subscriptionId,
      botlessProjectSub.subscriptionId,
    ]);
    expect(
      selectProjectScopedSubscriptions(state, { botlessOnly: true }).map(
        (sub) => sub.subscriptionId,
      ),
    ).toEqual([botlessProjectSub.subscriptionId]);
    expect(
      selectObservationSubscriptions(state, { scope: "bot_exclusive" }).map(
        (sub) => sub.subscriptionId,
      ),
    ).toEqual([botExclusiveSub.subscriptionId, botPrivateSub.subscriptionId]);

    expect(selectObservationCursorHealth(state, botlessPersonalSub.subscriptionId)).toMatchObject({
      coverageMode: "full_catchup",
      hasHistoryGap: false,
      gapReason: null,
      isFullCatchup: true,
      isLatestSnapshotOnly: false,
    });
    expect(selectObservationCursorHealth(state, botlessProjectSub.subscriptionId)).toMatchObject({
      coverageMode: "history_gap",
      hasHistoryGap: true,
      gapReason: "Upstream webhook backlog truncated past 100 events",
      isFullCatchup: false,
      isLatestSnapshotOnly: false,
    });
    expect(selectObservationCursorHealth(state, botExclusiveSub.subscriptionId)).toMatchObject({
      coverageMode: "latest_snapshot",
      hasHistoryGap: true,
      gapReason: "Relay downtime caused prior snapshot gap",
      isFullCatchup: false,
      isLatestSnapshotOnly: true,
    });
    expect(selectCoverageIntervalsForSubscription(state, botExclusiveSub.subscriptionId)).toEqual([
      preservedGapInterval,
      latestSnapshotInterval,
    ]);
    expect(selectObservationCursorHealth(state, botPrivateSub.subscriptionId)).toMatchObject({
      coverageMode: "uninitialized",
      hasHistoryGap: false,
      gapReason: null,
      isFullCatchup: false,
      isLatestSnapshotOnly: false,
      cursor: null,
    });

    expect(selectSubscriptionsWithHistoryGap(state)).toEqual([
      {
        subscription: botlessProjectSub,
        cursor: gapCursor,
        gapReason: "Upstream webhook backlog truncated past 100 events",
      },
      {
        subscription: botExclusiveSub,
        cursor: snapshotCursor,
        gapReason: "Relay downtime caused prior snapshot gap",
      },
    ]);
  });

  it("folds ObservationProjectionStreamItem with atomic snapshotPage buffering, cursor sequence ordering, explicit removals, and resnapshot", () => {
    const page0 = decodeStreamItem({
      kind: "snapshotPage",
      cursor: ProjectionCursor.make({ streamId: "obs-stream", sequence: 10 }),
      pageIndex: 0,
      totalPages: 2,
      isLastPage: false,
      subscriptions: [botlessProjectSub],
      cursors: [gapCursor],
      coverageIntervals: [preservedGapInterval],
    });
    const afterPage0 = applyObservationProjectionStreamItem(emptyObservationProjectionState, page0);
    expect(afterPage0.pendingSnapshot).not.toBeNull();
    expect(afterPage0.subscriptions).toEqual({});

    const page1 = decodeStreamItem({
      kind: "snapshotPage",
      cursor: ProjectionCursor.make({ streamId: "obs-stream", sequence: 10 }),
      pageIndex: 1,
      totalPages: 2,
      isLastPage: true,
      rules: [awaitingApprovalRule],
      deliveries: [quotaSuppressedDelivery],
      automationGrants: [grantAlpha],
      disclosureGrants: [disclosurePersonal],
    });
    const staleCursorDelta = decodeStreamItem({
      kind: "delta",
      delta: {
        cursor: ProjectionCursor.make({ streamId: "obs-stream", sequence: 10 }),
        eventId: EventId.make("evt-stale"),
        requestId: null,
        occurredAt: t3,
        change: {
          kind: "upsert",
          entity: {
            entity: "delivery",
            value: { ...quotaSuppressedDelivery, status: "pending", reason: null },
          },
        },
      },
    });
    // Higher sequence delivery update wins even if civil updatedAt is earlier (monotonic cursor authority).
    const sequenceWinsDelta = decodeStreamItem({
      kind: "delta",
      delta: {
        cursor: ProjectionCursor.make({ streamId: "obs-stream", sequence: 11 }),
        eventId: EventId.make("evt-win"),
        requestId: null,
        occurredAt: t0,
        change: {
          kind: "upsert",
          entity: {
            entity: "delivery",
            value: {
              ...quotaSuppressedDelivery,
              status: "admitted",
              reason: null,
              updatedAt: t0,
            },
          },
        },
      },
    });
    const removeInterval = decodeStreamItem({
      kind: "delta",
      delta: {
        cursor: ProjectionCursor.make({ streamId: "obs-stream", sequence: 12 }),
        eventId: EventId.make("evt-rem-int"),
        requestId: null,
        occurredAt: t3,
        change: {
          kind: "remove",
          key: {
            entity: "coverage_interval",
            subscriptionId: botExclusiveSub.subscriptionId,
            cursorVersion: Revision.make(1),
            intervalOrdinal: 0,
          },
          version: 1,
        },
      },
    });
    const removeGrant = decodeStreamItem({
      kind: "delta",
      delta: {
        cursor: ProjectionCursor.make({ streamId: "obs-stream", sequence: 13 }),
        eventId: EventId.make("evt-rem-grant"),
        requestId: null,
        occurredAt: t3,
        change: {
          kind: "remove",
          key: { entity: "automation_grant", grantId: grantAlphaId },
          version: 2,
        },
      },
    });

    const folded = foldObservationProjectionStream([
      page0,
      page1,
      staleCursorDelta,
      sequenceWinsDelta,
      removeInterval,
      removeGrant,
    ]);
    expect(folded.resync).toBeNull();
    expect(folded.cursor?.sequence).toBe(13);
    expect(folded.deliveries[quotaSuppressedDelivery.deliveryId]?.status).toBe("admitted");
    expect(
      folded.coverageIntervals[coverageIntervalKey(botExclusiveSub.subscriptionId, 1, 0)],
    ).toBeUndefined();
    expect(selectAutomationGrants(folded)).toEqual([]);
    expect(selectAwaitingApprovalRules(folded)).toEqual([awaitingApprovalRule]);
    expect(selectDisclosureGrants(folded)).toEqual([disclosurePersonal]);

    const resynced = applyObservationProjectionStreamItem(folded, {
      kind: "snapshot_required",
      reason: "cursor_expired",
    });
    expect(resynced.resync).toEqual({ reason: "cursor_expired" });

    const invalid = applyObservationProjectionStreamItem(folded, {
      kind: "delta",
      delta: { cursor: { streamId: "", sequence: -1 } },
    } as never);
    expect(invalid.resync).toEqual({ reason: "gap" });
  });

  it("ignores stale versioned updates without mutating prior state", () => {
    const initial = buildSampleState();
    const staleCursor = decodeCursor({
      ...fullCursor,
      coverageMode: "latest_snapshot",
      gapReason: null,
      version: EntityVersion.make(1),
    });
    const newerGapCursor = decodeCursor({
      ...fullCursor,
      coverageMode: "history_gap",
      gapReason: "Relay offline past retention window",
      version: EntityVersion.make(3),
    });

    const next = foldObservationProjectionStream(
      [
        decodeStreamItem({
          kind: "delta",
          delta: {
            cursor: ProjectionCursor.make({ streamId: "exodus_observation", sequence: 11 }),
            eventId: EventId.make("evt-cursor-stale"),
            requestId: null,
            occurredAt: t1,
            change: { kind: "upsert", entity: { entity: "cursor", value: staleCursor } },
          },
        }),
        decodeStreamItem({
          kind: "delta",
          delta: {
            cursor: ProjectionCursor.make({ streamId: "exodus_observation", sequence: 12 }),
            eventId: EventId.make("evt-cursor-newer"),
            requestId: null,
            occurredAt: t2,
            change: { kind: "upsert", entity: { entity: "cursor", value: newerGapCursor } },
          },
        }),
      ],
      initial,
    );

    expect(
      selectObservationCursorHealth(initial, botlessPersonalSub.subscriptionId).coverageMode,
    ).toBe("full_catchup");
    expect(selectObservationCursorHealth(next, botlessPersonalSub.subscriptionId)).toMatchObject({
      coverageMode: "history_gap",
      hasHistoryGap: true,
      gapReason: "Relay offline past retention window",
    });
  });

  it("applies same-sequence cascaded entity removals on subscription delete while keeping replays and stale removes idempotent", () => {
    const projectInterval = decodeInterval({
      subscriptionId: botlessProjectSub.subscriptionId,
      cursorVersion: Revision.make(1),
      intervalOrdinal: 0,
      coverageMode: "history_gap",
      coveredFromAt: null,
      coveredThroughAt: t1,
      gapReason: "Offline backlog",
      createdAt: t1,
    });
    const projectDisclosure = decodeDisclosure({
      disclosureId: SourceDisclosureId.make("disclosure:project-alpha"),
      targetBotId: botMain,
      ruleId: null,
      sourceId: null,
      sourceRevision: null,
      subscriptionId: botlessProjectSub.subscriptionId,
      expiresAt: null,
      revokedAt: null,
      revision: Revision.make(1),
      commandRequestId: grantRequestId,
      createdAt: t1,
      updatedAt: t1,
    });

    const initial = applyObservationProjectionStreamItem(buildSampleState(), {
      kind: "snapshot",
      snapshot: {
        cursor: ProjectionCursor.make({ streamId: "exodus_observation", sequence: 10 }),
        subscriptions: [botlessPersonalSub, botlessProjectSub],
        cursors: [fullCursor, gapCursor],
        coverageIntervals: [projectInterval, preservedGapInterval],
        events: [personalEvent, projectEvent],
        correlations: [roomCorrelation, conversationCorrelation],
        rules: [activeWorkflowRule, pausedBotRule],
        deliveries: [
          personalNotificationDelivery,
          projectNotificationDelivery,
          withheldPausedDelivery,
        ],
        automationGrants: [grantAlpha],
        disclosureGrants: [disclosurePersonal, projectDisclosure],
      },
    });

    const seq11 = ProjectionCursor.make({ streamId: "exodus_observation", sequence: 11 });
    const removeDelta = (
      id: string,
      key: Extract<
        ObservationProjectionStreamItem,
        { kind: "delta" }
      >["delta"]["change"] extends infer C
        ? C extends { kind: "remove"; key: infer K }
          ? K
          : never
        : never,
      version: number,
    ) =>
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: seq11,
          eventId: EventId.make(id),
          requestId: null,
          occurredAt: t3,
          change: { kind: "remove", key, version },
        },
      });

    const cascadedBatch = [
      removeDelta(
        "evt-rem-sub",
        { entity: "subscription", subscriptionId: botlessProjectSub.subscriptionId },
        2,
      ),
      removeDelta(
        "evt-rem-cursor",
        { entity: "cursor", subscriptionId: botlessProjectSub.subscriptionId },
        2,
      ),
      removeDelta(
        "evt-rem-interval",
        {
          entity: "coverage_interval",
          subscriptionId: botlessProjectSub.subscriptionId,
          cursorVersion: Revision.make(1),
          intervalOrdinal: 0,
        },
        2,
      ),
      removeDelta("evt-rem-event", { entity: "event", eventId: projectEvent.eventId }, 2),
      removeDelta(
        "evt-rem-corr",
        { entity: "correlation", correlationId: conversationCorrelation.correlationId },
        2,
      ),
      removeDelta("evt-rem-rule-wf", { entity: "rule", ruleId: activeWorkflowRule.ruleId }, 2),
      removeDelta("evt-rem-rule-bot", { entity: "rule", ruleId: pausedBotRule.ruleId }, 2),
      removeDelta(
        "evt-rem-del-notif",
        { entity: "delivery", deliveryId: projectNotificationDelivery.deliveryId },
        2,
      ),
      removeDelta(
        "evt-rem-del-exec",
        { entity: "delivery", deliveryId: withheldPausedDelivery.deliveryId },
        2,
      ),
      removeDelta(
        "evt-rem-disc",
        { entity: "disclosure_grant", disclosureId: projectDisclosure.disclosureId },
        2,
      ),
    ] as const;

    const afterCascade = foldObservationProjectionStream(cascadedBatch, initial);
    expect(afterCascade.cursor).toEqual(seq11);
    expect(afterCascade.subscriptions[botlessProjectSub.subscriptionId]).toBeUndefined();
    expect(afterCascade.cursors[botlessProjectSub.subscriptionId]).toBeUndefined();
    expect(
      afterCascade.coverageIntervals[coverageIntervalKey(botlessProjectSub.subscriptionId, 1, 0)],
    ).toBeUndefined();
    expect(afterCascade.events[projectEvent.eventId]).toBeUndefined();
    expect(afterCascade.correlations[conversationCorrelation.correlationId]).toBeUndefined();
    expect(afterCascade.rules[activeWorkflowRule.ruleId]).toBeUndefined();
    expect(afterCascade.rules[pausedBotRule.ruleId]).toBeUndefined();
    expect(afterCascade.deliveries[projectNotificationDelivery.deliveryId]).toBeUndefined();
    expect(afterCascade.deliveries[withheldPausedDelivery.deliveryId]).toBeUndefined();
    expect(afterCascade.disclosureGrants[projectDisclosure.disclosureId]).toBeUndefined();

    // Unrelated subscription, its children, and grants remain intact.
    expect(afterCascade.subscriptions[botlessPersonalSub.subscriptionId]).toEqual(
      botlessPersonalSub,
    );
    expect(afterCascade.cursors[botlessPersonalSub.subscriptionId]).toEqual(fullCursor);
    expect(afterCascade.events[personalEvent.eventId]).toEqual(personalEvent);
    expect(afterCascade.correlations[roomCorrelation.correlationId]).toEqual(roomCorrelation);
    expect(afterCascade.deliveries[personalNotificationDelivery.deliveryId]).toEqual(
      personalNotificationDelivery,
    );
    expect(afterCascade.disclosureGrants[disclosurePersonal.disclosureId]).toEqual(
      disclosurePersonal,
    );
    expect(afterCascade.automationGrants[grantAlphaId]).toEqual(grantAlpha);

    // Same-sequence duplicate upsert and duplicate/stale removes remain idempotent.
    const replayedUpsert = applyObservationProjectionStreamItem(
      afterCascade,
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: seq11,
          eventId: EventId.make("evt-dup-upsert"),
          requestId: null,
          occurredAt: t3,
          change: {
            kind: "upsert",
            entity: {
              entity: "subscription",
              value: { ...botlessProjectSub, version: EntityVersion.make(2) },
            },
          },
        },
      }),
    );
    expect(replayedUpsert).toBe(afterCascade);

    const replayedRemove = foldObservationProjectionStream(cascadedBatch, afterCascade);
    expect(replayedRemove).toBe(afterCascade);

    const staleRemove = applyObservationProjectionStreamItem(
      afterCascade,
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: ProjectionCursor.make({ streamId: "exodus_observation", sequence: 10 }),
          eventId: EventId.make("evt-stale-remove"),
          requestId: null,
          occurredAt: t3,
          change: {
            kind: "remove",
            key: { entity: "subscription", subscriptionId: botlessPersonalSub.subscriptionId },
            version: 2,
          },
        },
      }),
    );
    expect(staleRemove).toBe(afterCascade);

    // Defense-in-depth: removing a subscription alone also clears any child entities still in state.
    const seq12 = ProjectionCursor.make({ streamId: "exodus_observation", sequence: 12 });
    const afterSubscriptionOnlyRemove = applyObservationProjectionStreamItem(
      afterCascade,
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: seq12,
          eventId: EventId.make("evt-rem-personal-sub-only"),
          requestId: null,
          occurredAt: t3,
          change: {
            kind: "remove",
            key: { entity: "subscription", subscriptionId: botlessPersonalSub.subscriptionId },
            version: 2,
          },
        },
      }),
    );
    expect(afterSubscriptionOnlyRemove.subscriptions).toEqual({});
    expect(afterSubscriptionOnlyRemove.cursors).toEqual({});
    expect(afterSubscriptionOnlyRemove.events).toEqual({});
    expect(afterSubscriptionOnlyRemove.correlations).toEqual({});
    expect(afterSubscriptionOnlyRemove.deliveries).toEqual({});
    expect(afterSubscriptionOnlyRemove.disclosureGrants).toEqual({});
    expect(afterSubscriptionOnlyRemove.automationGrants[grantAlphaId]).toEqual(grantAlpha);
  });

  it("exposes recent events and non-authorizing correlation hints without payload leakage or conversation side effects", () => {
    const state = buildSampleState();
    const recent = selectRecentObservationEvents(state);
    expect(recent.map((event) => event.eventId)).toEqual([
      projectEvent.eventId,
      personalEvent.eventId,
    ]);
    expect(selectRecentObservationEvents(state, { projectId: projectAlpha, limit: 1 })).toEqual([
      projectEvent,
    ]);

    expect(selectCorrelationsForEvent(state, personalEvent.eventId)).toEqual([roomCorrelation]);
    const roomHints = selectCorrelatedEventsForTarget(state, {
      targetKind: "room",
      targetId: roomAlpha,
    });
    expect(roomHints).toEqual([
      {
        correlationId: roomCorrelation.correlationId,
        eventId: personalEvent.eventId,
        subscriptionId: botlessPersonalSub.subscriptionId,
        targetKind: "room",
        targetId: roomAlpha,
        summaryTitle: personalEvent.summaryTitle,
        occurredAt: personalEvent.occurredAt,
        sourceRef: personalEvent.sourceRef,
        createdAt: roomCorrelation.createdAt,
        authority: "navigation_hint_only",
        grantsDisclosure: false,
        authorizesExecution: false,
      },
    ]);
    const convHints = selectCorrelatedEventsForTarget(state, {
      targetKind: "conversation",
      targetId: convMain,
    });
    expect(convHints).toHaveLength(1);
    expect(JSON.stringify(roomHints)).not.toContain("RAW_PERSONAL_PAYLOAD_NEVER_IN_FEED");
    expect(JSON.stringify(convHints)).not.toContain("RAW_WEBHOOK_BODY_SECRET_DO_NOT_LEAK");
  });

  it("classifies rule lifecycles (incl. awaiting_approval) and withheld/suppressed deliveries across channels", () => {
    const state = buildSampleState();

    expect(classifyObservationRuleLifecycle("active")).toBe("active");
    expect(classifyObservationRuleLifecycle("paused")).toBe("paused");
    expect(classifyObservationRuleLifecycle("awaiting_approval")).toBe("awaiting_approval");
    expect(classifyObservationRuleLifecycle("unbound")).toBe("detached");
    expect(classifyObservationRuleLifecycle("revoked")).toBe("detached");

    expect(selectObservationRules(state, { status: "active" })).toEqual([activeWorkflowRule]);
    expect(selectObservationRules(state, { status: "paused" })).toEqual([pausedBotRule]);
    expect(selectAwaitingApprovalRules(state)).toEqual([awaitingApprovalRule]);
    expect(
      selectObservationRules(state, { status: "detached" }).map((rule) => rule.ruleId),
    ).toEqual([unboundBotRule.ruleId, revokedBotRule.ruleId]);

    const summary = selectObservationRuleStatusSummary(state);
    expect(summary.total).toBe(5);
    expect(summary.active).toHaveLength(1);
    expect(summary.paused).toHaveLength(1);
    expect(summary.awaitingApproval).toHaveLength(1);
    expect(summary.detached).toHaveLength(2);
    expect(summary.unbound).toEqual([unboundBotRule]);
    expect(summary.revoked).toEqual([revokedBotRule]);

    expect(selectObservationDeliveriesByChannel(state, "notification_view")).toHaveLength(2);
    expect(selectObservationDeliveriesByChannel(state, "worker_execution")).toHaveLength(3);
    expect(selectObservationDeliveriesByChannel(state, "deterministic_execution")).toHaveLength(1);
    expect(selectWithheldRulePausedDeliveries(state)).toEqual([withheldPausedDelivery]);

    expect(classifySuppressedDelivery("suppressed_offline")).toBe("suppressed_offline");
    expect(classifySuppressedDelivery("suppressed_quota")).toBe("suppressed_quota");
    expect(classifySuppressedDelivery("denied_auth")).toBe("suppressed_unauthorized");
    expect(classifySuppressedDelivery("delivered")).toBeNull();

    expect(selectSuppressedDeliveryBreakdown(state)).toEqual({
      withheldRulePaused: 1,
      suppressedOffline: 1,
      suppressedQuota: 1,
      suppressedUnauthorized: 1,
      total: 4,
    });
    expect(
      selectSuppressedObservationDeliveries(state, { kind: "suppressed_unauthorized" }),
    ).toMatchObject([
      {
        suppressionKind: "suppressed_unauthorized",
        contractStatus: "denied_auth",
        channel: "deterministic_execution",
        reason: "Project authorization revoked",
      },
    ]);

    const health = selectObservationSubscriptionHealth(state, { scope: "project_scoped" });
    expect(
      health.find((item) => item.subscription.subscriptionId === botlessProjectSub.subscriptionId),
    ).toMatchObject({
      isBotless: true,
      isProjectScoped: true,
      ruleCounts: { active: 1, paused: 1, awaitingApproval: 1, detached: 1, total: 4 },
      deliveryCounts: {
        notificationView: 1,
        workerExecution: 3,
        deterministicExecution: 1,
        withheldRulePaused: 1,
        suppressedOffline: 1,
        suppressedQuota: 1,
        suppressedUnauthorized: 1,
      },
    });
  });

  it("keeps cold, private, stale and mismatched notice titles opaque", () => {
    const state = buildSampleState();
    const sub = { ...botlessProjectSub, targetKey: "https://feed.invalid/?token=PRIVATE" };
    const delivery = projectNotificationDelivery;
    const events = [
      undefined,
      { ...projectEvent, subscriptionId: botlessPersonalSub.subscriptionId },
      { ...projectEvent, sourceRef: { ...projectEvent.sourceRef, revision: Revision.make(22) } },
      { ...projectEvent, sourceRef: personalEvent.sourceRef },
    ];
    for (const event of events) {
      const feed = buildObservationNotificationFeed({
        ...state,
        subscriptions: { [sub.subscriptionId]: sub },
        deliveries: { [delivery.deliveryId]: delivery },
        events: event ? { [projectEvent.eventId]: event } : {},
      });
      expect(feed[0]?.title).toBe("Environment monitoring");
      expect(feed[0]?.deepLink?.target.eventId).toBeUndefined();
      expect(JSON.stringify(feed)).not.toContain("PRIVATE");
    }
    for (const status of ["pending", "delivered"] as const) {
      const notice = { ...personalNotificationDelivery, status };
      const feed = buildObservationNotificationFeed({
        ...state,
        deliveries: { [notice.deliveryId]: notice },
        events: { [personalEvent.eventId]: { ...personalEvent, summaryTitle: "PRIVATE" } },
      });
      expect(feed[0]?.title).toBe("Environment monitoring");
      expect(JSON.stringify(feed)).not.toContain("PRIVATE");
    }
  });

  it("builds zero-wake notification feeds carrying sourceRef, coverage gap flags, and deep-link metadata", () => {
    const state = buildSampleState();
    const feed = buildObservationNotificationFeed(state);

    expect(feed).toHaveLength(2);
    expect(feed[0]).toEqual({
      deliveryId: projectNotificationDelivery.deliveryId,
      subscriptionId: botlessProjectSub.subscriptionId,
      status: "delivered",
      channel: "notification_view",
      title: projectEvent.summaryTitle,
      occurredAt: projectEvent.occurredAt,
      updatedAt: projectNotificationDelivery.updatedAt,
      coverageMode: "history_gap",
      hasHistoryGap: true,
      gapReason: "Upstream webhook backlog truncated past 100 events",
      primarySourceRef: projectEvent.sourceRef,
      sourceRefs: [projectEvent.sourceRef],
      eventIds: [projectEvent.eventId],
      deepLink: {
        target: {
          kind: "observation",
          subscriptionId: botlessProjectSub.subscriptionId,
          sourceId: projectEvent.sourceRef.sourceId,
          eventId: projectEvent.eventId,
        },
        sourceRef: projectEvent.sourceRef,
        subscriptionId: botlessProjectSub.subscriptionId,
        sourceKind: "webhook",
        ownerKind: "project",
        projectId: projectAlpha,
        requiresLiveAuthorizationCheck: true,
      },
      additionalSourceLinks: [],
      wakesModel: false,
    });
    expect(feed[1]).toMatchObject({
      deliveryId: personalNotificationDelivery.deliveryId,
      subscriptionId: botlessPersonalSub.subscriptionId,
      status: "pending",
      coverageMode: "full_catchup",
      hasHistoryGap: false,
      gapReason: null,
      primarySourceRef: personalEvent.sourceRef,
      deepLink: {
        target: {
          kind: "observation",
          subscriptionId: botlessPersonalSub.subscriptionId,
          sourceId: personalEvent.sourceRef.sourceId,
          eventId: personalEvent.eventId,
        },
        ownerKind: "user_private",
        projectId: null,
        requiresLiveAuthorizationCheck: true,
      },
      wakesModel: false,
    });

    const serializedFeed = JSON.stringify(feed);
    expect(serializedFeed).not.toContain("RAW_WEBHOOK_BODY_SECRET_DO_NOT_LEAK");
    expect(serializedFeed).not.toContain("RAW_PERSONAL_PAYLOAD_NEVER_IN_FEED");
    expect(serializedFeed).not.toContain("diff --git");
  });

  it("builds strict CommandEnvelopes for automation and source disclosure human commands", () => {
    const grantId = AutomationGrantId.make("grant:env-1");
    const subId = ObservationSubscriptionId.make("sub:env-1");
    const ruleId = ObservationRuleId.make("rule:env-1");
    const disclosureId = SourceDisclosureId.make("disc:env-1");
    const sourceId = SourceId.make("src:env-1");
    const ceiling = {
      schemaVersion: 1 as const,
      sourceSelectors: [{ ownerKind: "user_private" as const }],
      triggers: ["webhook" as const],
      allowedActions: [
        {
          schemaVersion: 1 as const,
          executorKind: "bot_worker" as const,
          toolIds: [],
          audience: { kind: "bot_private" as const, botId: botMain },
        },
      ],
      allowedToolIds: [],
      runtimeCeiling: { maxRuntimeMode: "approval-required" as const },
      allowedAudiences: [{ kind: "bot_private" as const, botId: botMain }],
      minIntervalMs: 0,
      quotaWindowMs: 60_000,
      maxRunsPerWindow: 2,
      maxCostUnitsPerWindow: null,
      maxConcurrency: 1,
      maxDepth: 0,
      maxFanOut: 1,
      allowWebhook: true,
      allowOfflineCatchup: false,
    };

    expect(
      makePutAutomationGrantEnvelope({
        requestId: "req-env-put",
        grantId,
        botId: botMain,
        projectId: null,
        ceiling,
      }),
    ).toEqual({
      requestId: RequestId.make("req-env-put"),
      expectedVersion: null,
      command: "automation.putGrant",
      payload: { grantId, botId: botMain, projectId: null, ceiling },
    });

    expect(
      makeRevokeAutomationGrantEnvelope({
        requestId: "req-env-revoke",
        expectedVersion: Revision.make(1),
        grantId,
        botId: botMain,
        projectId: null,
      }),
    ).toEqual({
      requestId: RequestId.make("req-env-revoke"),
      expectedVersion: 1,
      command: "automation.revokeGrant",
      payload: { grantId, botId: botMain, projectId: null },
    });

    expect(
      makeConfirmAutomationProposalEnvelope({
        requestId: "req-env-confirm",
        expectedVersion: EntityVersion.make(2),
        subscriptionId: subId,
        ruleId,
        proposalDigest: "digest-1",
        proposalRequestId: RequestId.make("req-prop-1"),
        grantId,
        expectedGrantRevision: Revision.make(1),
      }),
    ).toEqual({
      requestId: RequestId.make("req-env-confirm"),
      expectedVersion: 2,
      command: "automation.confirmProposal",
      payload: {
        subscriptionId: subId,
        ruleId,
        proposalDigest: "digest-1",
        proposalRequestId: RequestId.make("req-prop-1"),
        grantId,
        expectedGrantRevision: 1,
      },
    });

    expect(
      makeRejectAutomationProposalEnvelope({
        requestId: "req-env-reject",
        expectedVersion: EntityVersion.make(2),
        subscriptionId: subId,
        ruleId,
        proposalDigest: "digest-1",
        proposalRequestId: RequestId.make("req-prop-1"),
      }),
    ).toEqual({
      requestId: RequestId.make("req-env-reject"),
      expectedVersion: 2,
      command: "automation.rejectProposal",
      payload: {
        subscriptionId: subId,
        ruleId,
        proposalDigest: "digest-1",
        proposalRequestId: RequestId.make("req-prop-1"),
      },
    });

    expect(
      makeGrantSourceDisclosureEnvelope({
        requestId: "req-env-disc-grant",
        disclosureId,
        targetBotId: botMain,
        sourceId,
        sourceRevision: Revision.make(1),
      }),
    ).toEqual({
      requestId: RequestId.make("req-env-disc-grant"),
      command: "disclosure.grant",
      payload: {
        disclosureId,
        targetBotId: botMain,
        sourceId,
        sourceRevision: 1,
      },
    });

    expect(
      makeRevokeSourceDisclosureEnvelope({
        requestId: "req-env-disc-revoke",
        expectedVersion: Revision.make(1),
        disclosureId,
      }),
    ).toEqual({
      requestId: RequestId.make("req-env-disc-revoke"),
      expectedVersion: 1,
      command: "disclosure.revoke",
      payload: { disclosureId },
    });

    expect(
      makeRevokeSourceDisclosureEnvelope({
        requestId: "req-strip-excess",
        expectedVersion: Revision.make(1),
        disclosureId,
        ...({ actor: { kind: "user" }, caller: { kind: "bot_main" } } as Record<string, unknown>),
      } as never),
    ).toEqual({
      requestId: RequestId.make("req-strip-excess"),
      expectedVersion: 1,
      command: "disclosure.revoke",
      payload: { disclosureId },
    });
    expect(() =>
      makeCommandEnvelope({
        requestId: "req-spoof-actor",
        expectedVersion: Revision.make(1),
        command: "disclosure.revoke",
        payload: { disclosureId, actor: { kind: "user" } } as never,
      }),
    ).toThrow();
    expect(() =>
      makeRevokeSourceDisclosureEnvelope({
        requestId: "req-invalid-id",
        expectedVersion: Revision.make(1),
        disclosureId: "" as never,
      }),
    ).toThrow();
    expect(() =>
      makeRevokeSourceDisclosureEnvelope({
        requestId: "req-missing-revision",
        disclosureId,
      } as never),
    ).toThrow();
    expect(() =>
      makeGrantSourceDisclosureEnvelope({
        requestId: "req-bad-selector",
        targetBotId: botMain,
      }),
    ).toThrow();
  });
});

it("builds all ten observation CRUD envelopes with their command preconditions", () => {
  const requestId = "crud-requests";
  const subscriptionId = ObservationSubscriptionId.make("subscription:crud");
  const ruleId = ObservationRuleId.make("rule:crud");
  const sub = { requestId, subscriptionId };
  const rule = { ...sub, ruleId };
  const revision = { expectedVersion: 2 };
  const createSub = makeCreateObservationSubscriptionEnvelope({
    ...sub,
    sourceKind: "connector.email",
    targetKey: "mailbox",
    credentialScopeKey: "credentials",
    filterDigest: "all",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
  });
  const createRule = makeCreateAutomationRuleEnvelope({
    ...rule,
    executorKind: "bot_worker",
    responsibleBotId: botMain,
    targetProjectId: null,
    workflowName: null,
    action: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: "Review facts",
      params: {},
      toolIds: [],
      audience: { kind: "user_private" },
    },
  });
  expect(createSub).toMatchObject({
    command: "observation.subscription.create",
    requestId,
    payload: { sourceKind: "connector.email", subscriptionId },
  });
  expect(createRule).toMatchObject({
    command: "automation.rule.create",
    requestId,
    payload: { ruleId },
  });
  expect(createSub).not.toHaveProperty("expectedVersion");
  expect(createRule).not.toHaveProperty("expectedVersion");

  const mutations = [
    [
      makeUpdateObservationSubscriptionEnvelope({ ...sub, ...revision, schedule: null }),
      "observation.subscription.update",
      { schedule: null },
    ],
    [
      makePauseObservationSubscriptionEnvelope({ ...sub, ...revision }),
      "observation.subscription.pause",
      {},
    ],
    [
      makeResumeObservationSubscriptionEnvelope({ ...sub, ...revision, nextDueAt: t1 }),
      "observation.subscription.resume",
      { nextDueAt: t1 },
    ],
    [
      makeDeleteObservationSubscriptionEnvelope({ ...sub, ...revision }),
      "observation.subscription.delete",
      {},
    ],
    [
      makeUpdateAutomationRuleEnvelope({ ...rule, ...revision, grantId: null }),
      "automation.rule.update",
      { ruleId, grantId: null },
    ],
    [
      makePauseAutomationRuleEnvelope({ ...rule, ...revision }),
      "automation.rule.pause",
      { ruleId },
    ],
    [
      makeResumeAutomationRuleEnvelope({ ...rule, ...revision }),
      "automation.rule.resume",
      { ruleId },
    ],
    [
      makeRevokeAutomationRuleEnvelope({ ...rule, ...revision }),
      "automation.rule.revoke",
      { ruleId },
    ],
  ] as const;
  for (const [envelope, command, fields] of mutations) {
    expect(envelope).toEqual({
      requestId,
      command,
      ...revision,
      payload: { subscriptionId, ...fields },
    });
  }
});
