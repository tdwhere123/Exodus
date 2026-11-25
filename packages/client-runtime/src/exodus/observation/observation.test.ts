import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@exodus/contracts";
import {
  BotId,
  ConversationId,
  EntityVersion,
  ObservationCorrelation,
  ObservationCorrelationId,
  ObservationCursor,
  ObservationDelivery,
  ObservationDeliveryId,
  ObservationEvent,
  ObservationEventId,
  ObservationRule,
  ObservationRuleId,
  ObservationSubscription,
  ObservationSubscriptionId,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/exodus";
import * as Schema from "effect/Schema";

import {
  applyObservationProjectionUpdate,
  buildObservationNotificationFeed,
  classifyObservationRuleLifecycle,
  classifySuppressedDelivery,
  emptyObservationProjectionState,
  foldObservationProjectionUpdates,
  isBotlessSubscription,
  isProjectScopedSubscription,
  selectBotlessSubscriptions,
  selectCorrelatedEventsForTarget,
  selectCorrelationsForEvent,
  selectObservationCursorHealth,
  selectObservationDeliveriesByChannel,
  selectObservationRules,
  selectObservationRuleStatusSummary,
  selectObservationSubscriptionHealth,
  selectObservationSubscriptions,
  selectProjectScopedSubscriptions,
  selectRecentObservationEvents,
  selectSubscriptionsWithHistoryGap,
  selectSuppressedDeliveryBreakdown,
  selectSuppressedObservationDeliveries,
  type ObservationProjectionState,
} from "../index.ts";

const decodeSubscription = Schema.decodeUnknownSync(ObservationSubscription);
const decodeCursor = Schema.decodeUnknownSync(ObservationCursor);
const decodeEvent = Schema.decodeUnknownSync(ObservationEvent);
const decodeCorrelation = Schema.decodeUnknownSync(ObservationCorrelation);
const decodeRule = Schema.decodeUnknownSync(ObservationRule);
const decodeDelivery = Schema.decodeUnknownSync(ObservationDelivery);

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

const activeWorkflowRule = decodeRule({
  ruleId: ObservationRuleId.make("rule:workflow-active"),
  subscriptionId: botlessProjectSub.subscriptionId,
  executorKind: "deterministic_workflow",
  responsibleBotId: null,
  targetConversationId: null,
  targetProjectId: projectAlpha,
  workflowName: "ci-triage-workflow",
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
  executorKind: "bot_conversation",
  responsibleBotId: botMain,
  targetConversationId: convMain,
  targetProjectId: projectAlpha,
  workflowName: null,
  coalesceWindowMs: 1_000,
  offlineCatchupEnabled: true,
  maxWakesPerWindow: 2,
  quotaWindowMs: 60_000,
  status: "paused",
  version: EntityVersion.make(1),
  createdAt: t0,
  updatedAt: t1,
});

const unboundBotRule = decodeRule({
  ruleId: ObservationRuleId.make("rule:bot-unbound"),
  subscriptionId: botlessProjectSub.subscriptionId,
  executorKind: "bot_worker",
  responsibleBotId: botHelper,
  targetConversationId: null,
  targetProjectId: projectAlpha,
  workflowName: null,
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
  executorKind: "bot_conversation",
  responsibleBotId: botMain,
  targetConversationId: convMain,
  targetProjectId: projectAlpha,
  workflowName: null,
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
  channel: "notification_view",
  coalesceKey: "tick:t1",
  eventIds: [personalEvent.eventId],
  sourceRefs: [personalEvent.sourceRef],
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
  channel: "notification_view",
  coalesceKey: "webhook:delivery-2",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
  status: "delivered",
  executionRef: null,
  reason: null,
  createdAt: t2,
  updatedAt: t2,
});

const offlineSuppressedDelivery = decodeDelivery({
  deliveryId: ObservationDeliveryId.make("del:wake-offline"),
  subscriptionId: botlessProjectSub.subscriptionId,
  ruleId: pausedBotRule.ruleId,
  channel: "bot_wake",
  coalesceKey: "offline-batch-1",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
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
  channel: "bot_wake",
  coalesceKey: "quota-burst-1",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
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
  channel: "deterministic_execution",
  coalesceKey: "wf-1",
  eventIds: [projectEvent.eventId],
  sourceRefs: [projectEvent.sourceRef],
  status: "denied_auth",
  executionRef: null,
  reason: "Project authorization revoked",
  createdAt: t3,
  updatedAt: t3,
});

function buildSampleState(): ObservationProjectionState {
  return applyObservationProjectionUpdate(emptyObservationProjectionState, {
    kind: "snapshot",
    snapshot: {
      subscriptions: [botlessPersonalSub, botlessProjectSub, botExclusiveSub, botPrivateSub],
      cursors: [fullCursor, gapCursor, snapshotCursor],
      events: [personalEvent, projectEvent],
      correlations: [roomCorrelation, conversationCorrelation],
      rules: [activeWorkflowRule, pausedBotRule, unboundBotRule, revokedBotRule],
      deliveries: [
        personalNotificationDelivery,
        projectNotificationDelivery,
        offlineSuppressedDelivery,
        quotaSuppressedDelivery,
        unauthorizedSuppressedDelivery,
      ],
    },
  });
}

describe("client-runtime observation projections and selectors", () => {
  it("separates botless vs project-scoped subscriptions and surfaces tri-state cursor health without conflation", () => {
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
      hasHistoryGap: false,
      gapReason: null,
      isFullCatchup: false,
      isLatestSnapshotOnly: true,
    });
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
    ]);
  });

  it("ignores stale versioned updates and out-of-order delivery updates without mutating prior state", () => {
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
    const staleDelivery = {
      ...quotaSuppressedDelivery,
      status: "pending" as const,
      reason: null,
      updatedAt: t1,
    };

    const next = foldObservationProjectionUpdates(
      [
        { kind: "upsert_cursor", cursor: staleCursor },
        { kind: "upsert_delivery", delivery: staleDelivery },
        { kind: "upsert_cursor", cursor: newerGapCursor },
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
    expect(
      selectObservationDeliveriesByChannel(next, "bot_wake").find(
        (delivery) => delivery.deliveryId === quotaSuppressedDelivery.deliveryId,
      )?.status,
    ).toBe("suppressed_quota");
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

  it("classifies rule status (active, paused, detached) and suppressed deliveries across all channels", () => {
    const state = buildSampleState();

    expect(classifyObservationRuleLifecycle("active")).toBe("active");
    expect(classifyObservationRuleLifecycle("paused")).toBe("paused");
    expect(classifyObservationRuleLifecycle("unbound")).toBe("detached");
    expect(classifyObservationRuleLifecycle("revoked")).toBe("detached");

    expect(selectObservationRules(state, { status: "active" })).toEqual([activeWorkflowRule]);
    expect(selectObservationRules(state, { status: "paused" })).toEqual([pausedBotRule]);
    expect(
      selectObservationRules(state, { status: "detached" }).map((rule) => rule.ruleId),
    ).toEqual([unboundBotRule.ruleId, revokedBotRule.ruleId]);

    const summary = selectObservationRuleStatusSummary(state);
    expect(summary.total).toBe(4);
    expect(summary.active).toHaveLength(1);
    expect(summary.paused).toHaveLength(1);
    expect(summary.detached).toHaveLength(2);
    expect(summary.unbound).toEqual([unboundBotRule]);
    expect(summary.revoked).toEqual([revokedBotRule]);

    expect(selectObservationDeliveriesByChannel(state, "notification_view")).toHaveLength(2);
    expect(selectObservationDeliveriesByChannel(state, "bot_wake")).toHaveLength(2);
    expect(selectObservationDeliveriesByChannel(state, "deterministic_execution")).toHaveLength(1);

    expect(classifySuppressedDelivery("suppressed_offline")).toBe("suppressed_offline");
    expect(classifySuppressedDelivery("suppressed_quota")).toBe("suppressed_quota");
    expect(classifySuppressedDelivery("denied_auth")).toBe("suppressed_unauthorized");
    expect(classifySuppressedDelivery("delivered")).toBeNull();

    expect(selectSuppressedDeliveryBreakdown(state)).toEqual({
      suppressedOffline: 1,
      suppressedQuota: 1,
      suppressedUnauthorized: 1,
      total: 3,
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
      ruleCounts: { active: 1, paused: 1, detached: 1, total: 3 },
      deliveryCounts: {
        notificationView: 1,
        botWake: 2,
        deterministicExecution: 1,
        suppressedOffline: 1,
        suppressedQuota: 1,
        suppressedUnauthorized: 1,
      },
    });
  });

  it("builds zero-wake notification feeds carrying sourceRef and deep-link metadata without raw event payloads", () => {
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
      primarySourceRef: projectEvent.sourceRef,
      sourceRefs: [projectEvent.sourceRef],
      eventIds: [projectEvent.eventId],
      deepLink: {
        target: { kind: "source", sourceId: projectEvent.sourceRef.sourceId },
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
      primarySourceRef: personalEvent.sourceRef,
      deepLink: {
        target: { kind: "source", sourceId: personalEvent.sourceRef.sourceId },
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
});
