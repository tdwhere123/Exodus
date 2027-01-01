import {
  coverageIntervalKey,
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { AutomationReportCardL1 } from "@exodus/contracts/automation";
import {
  ObservationDelivery,
  ObservationEvent,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import {
  AutomationReportId,
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectId,
  Revision,
  RunId,
  SourceId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
  type Bot,
} from "@exodus/contracts/protocol/identity";
import { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { projectAttention } from "~/domains/work/attention/attentionController";

import {
  ACTIVITY_ALERT_PREFERENCES_STORAGE_KEY,
  createActivityAlertPreferencesStore,
  DEFAULT_ACTIVITY_ALERT_INTENSITY,
  DEFAULT_ACTIVITY_ALERT_PREFERENCES,
  filterActivityFeedEntries,
  isSystemNotificationEnabled,
  loadActivityAlertPreferences,
  parseActivityAlertPreferences,
  projectActivityFeed,
  resolveActivityAlertIntensity,
  saveActivityAlertPreferences,
  setActivitySourceAlertIntensity,
  type ActivityAlertStorageLike,
  type ActivityPhysicalResourceInput,
} from "~/domains/work/activity/activityProjection";

const T0 = "2026-11-30T08:00:00.000Z";
const T1 = "2026-11-30T09:00:00.000Z";
const T2 = "2026-11-30T09:30:00.000Z";
const T3 = "2026-11-30T10:00:00.000Z";
const T4 = "2026-11-30T10:15:00.000Z";

const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkAttempt = Schema.decodeUnknownSync(WorkAttemptProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeReport = Schema.decodeUnknownSync(AutomationReportCardL1);
const decodeSub = Schema.decodeUnknownSync(ObservationSubscription);
const decodeEvent = Schema.decodeUnknownSync(ObservationEvent);
const decodeRule = Schema.decodeUnknownSync(ObservationRule);
const decodeObsDelivery = Schema.decodeUnknownSync(ObservationDelivery);
const decodeAdmission = Schema.decodeUnknownSync(PhysicalResourceAdmissionProjectionSnapshotSchema);

const BOT_LIN = BotId.make("bot-lin");
const PROJ_ONE = ProjectId.make("proj-one");
const CONV_MAIN = ConversationId.make("conv-main");
const BIND_MAIN = BindingId.make("bind-main");
const BIND_WORKER = BindingId.make("bind-worker");
const THREAD_WORKER = ThreadId.make("thread-worker");

function makeBot(botId: BotId, name: string): Bot {
  return {
    botId,
    name,
    avatar: "lin",
    identityColor: "ember",
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: true,
    defaultModel: null,
    version: EntityVersion.make(1),
    createdAt: T0,
    updatedAt: T0,
  };
}

function makeMemoryStorage(): ActivityAlertStorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makePhysicalFixture(): ActivityPhysicalResourceInput {
  const admission = decodeAdmission({
    hostResources: {
      epoch: "epoch-1",
      revision: 2,
      sampledAt: 1_700_000_000_000,
      freshness: { status: "fresh", maxStalenessMs: 10_000 },
      measurementScope: {
        containment: "cgroup_and_host",
        cgroupPath: null,
        memoryDomain: "cgroup_clamped_host",
      },
      provenance: {
        cpuUtilization: "proc_meminfo",
        cpuCount: "os_sysinfo",
        availableMemoryBytes: "proc_meminfo",
        totalMemoryBytes: "os_sysinfo",
        cgroupHeadroom: "cgroup_v2",
      },
      cpuUtilization: 0.92,
      cpuCount: 8,
      availableMemoryBytes: 512_000_000,
      totalMemoryBytes: 8_000_000_000,
      limitingHeadroomBytes: 512_000_000,
      cpuQuotaPercent: null,
    },
    epoch: "epoch-1",
    revision: 2,
    reservedBytes: 256_000_000,
    availableBytes: 512_000_000,
    operations: [],
    notices: [
      {
        noticeId: "notice-pressure-1",
        kind: "pressure_threshold",
        epoch: "epoch-1",
        revision: 2,
        operationId: null,
        summary: "Available memory below 10% headroom threshold",
        occurredAt: DateTime.makeUnsafe(T4),
      },
    ],
  });

  return {
    admission: { state: admission },
    hostResources: { state: admission.hostResources },
    telemetry: { state: null },
    waitSummary: {
      status: "constrained",
      containment: "cgroup_and_host",
      memoryDomain: "cgroup_clamped_host",
      freshnessStatus: "fresh",
      availableBytes: 512_000_000,
      totalBytes: 8_000_000_000,
      limitingHeadroomBytes: 512_000_000,
      cpuUtilization: 0.92,
      cpuQuotaPercent: null,
      trackedProcessCount: 3,
    },
  };
}

describe("activityProjection", () => {
  it("projects in-progress work, background outcomes, automation executions/reports, environment events, host status, and history_gap notices with zero unread counts or red dots", () => {
    const workRunningId = WorkItemId.make("work-running");
    const workDoneId = WorkItemId.make("work-done");
    const attemptRunningId = WorkAttemptId.make("attempt-running");
    const attemptDoneId = WorkAttemptId.make("attempt-done");
    const workDeliveryId = DeliveryId.make("deliv-work-done");

    const subPrId = ObservationSubscriptionId.make("sub-pr");
    const subWebhookId = ObservationSubscriptionId.make("sub-webhook");
    const subScheduleId = ObservationSubscriptionId.make("sub-schedule");
    const evtPrId = ObservationEventId.make("evt-pr-1");
    const evtWebhookId = ObservationEventId.make("evt-webhook-1");
    const evtScheduleId = ObservationEventId.make("evt-schedule-1");
    const ruleAutoId = ObservationRuleId.make("rule-auto-1");
    const obsExecDeliveryId = ObservationDeliveryId.make("obs-deliv-exec");
    const obsPrDeliveryId = ObservationDeliveryId.make("obs-deliv-pr");
    const obsWebhookDeliveryId = ObservationDeliveryId.make("obs-deliv-webhook");
    const reportId = AutomationReportId.make("report-1");

    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: { [BOT_LIN]: makeBot(BOT_LIN, "Lin") },
      workItems: {
        [workRunningId]: decodeWorkItem({
          workItemId: workRunningId,
          title: "Indexing workspace dependencies",
          goal: "Scan package graph",
          completionCondition: "Graph updated",
          origin: {
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN,
            messageId: null,
            initiator: { kind: "bot", botId: BOT_LIN },
            audience: { kind: "user_private" },
          },
          responsibleBotId: BOT_LIN,
          projectId: PROJ_ONE,
          currentAttemptId: attemptRunningId,
          result: null,
          artifacts: [],
          status: "running",
          version: 1,
          createdAt: T3,
          updatedAt: T4,
        }),
        [workDoneId]: decodeWorkItem({
          workItemId: workDoneId,
          title: "Drafted PR checklist",
          goal: "Drafted PR checklist",
          completionCondition: "Checklist posted",
          origin: {
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN,
            messageId: null,
            initiator: { kind: "bot", botId: BOT_LIN },
            audience: { kind: "user_private" },
          },
          responsibleBotId: BOT_LIN,
          projectId: PROJ_ONE,
          currentAttemptId: attemptDoneId,
          result: null,
          artifacts: [],
          status: "completed",
          version: 2,
          createdAt: T0,
          updatedAt: T2,
        }),
      },
      workAttempts: {
        [attemptRunningId]: decodeWorkAttempt({
          attemptId: attemptRunningId,
          workItemId: workRunningId,
          attemptOrdinal: 1,
          bindingId: BIND_WORKER,
          childThreadId: THREAD_WORKER,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          runId: null,
          executionSnapshotId: null,
          phase: "result_pending",
          terminalOutcome: null,
          result: null,
          failureReason: null,
          isArchivedLateResult: false,
          version: 1,
          createdAt: T4,
          updatedAt: T4,
        }),
      },
      workDeliveries: {
        [workDeliveryId]: decodeWorkDelivery({
          deliveryId: workDeliveryId,
          workItemId: workDoneId,
          attemptId: attemptDoneId,
          targetConversationId: CONV_MAIN,
          targetBindingId: BIND_MAIN,
          kind: "result_published",
          result: null,
          publishedAt: T2,
          uiDeliveredAt: T2,
          userViewedAt: null,
          observedByRunId: null,
          observedAt: null,
          version: 1,
        }),
      },
      automationReports: {
        [reportId]: decodeReport({
          kind: "automation_report",
          reportId,
          ruleId: ruleAutoId,
          deliveryId: obsExecDeliveryId,
          workItemId: null,
          targetConversationId: CONV_MAIN,
          responsibleBotId: BOT_LIN,
          author: { kind: "automation", ruleId: ruleAutoId, label: "Nightly summary" },
          source: { sourceId: SourceId.make("src-report"), revision: Revision.make(1) },
          deliveryStatus: "delivered",
          title: "Nightly summary report",
          summary: "2 checks passed, 1 coverage gap noted",
          evidenceRefs: [],
          withheldReason: null,
          version: 1,
          createdAt: T3,
          updatedAt: T3,
        }),
      },
    };

    const subPr = decodeSub({
      subscriptionId: subPrId,
      sourceKind: "pull_request",
      targetKey: "org/repo#42",
      credentialScopeKey: "github:default",
      filterDigest: "all",
      ownerKind: "project",
      ownerId: PROJ_ONE,
      projectId: PROJ_ONE,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      version: 1,
      createdAt: T0,
      updatedAt: T3,
    });
    const subWebhook = decodeSub({
      subscriptionId: subWebhookId,
      sourceKind: "webhook",
      targetKey: "ci-deploy-hook",
      credentialScopeKey: "webhook:default",
      filterDigest: "all",
      ownerKind: "user_private",
      ownerId: "user",
      projectId: null,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      version: 1,
      createdAt: T0,
      updatedAt: T2,
    });
    const subSchedule = decodeSub({
      subscriptionId: subScheduleId,
      sourceKind: "schedule",
      targetKey: "morning-brief",
      credentialScopeKey: "local",
      filterDigest: "all",
      ownerKind: "user_private",
      ownerId: "user",
      projectId: null,
      exclusiveBotId: null,
      schedule: { type: "interval", everyMs: 60_000 },
      nextDueAt: T4,
      status: "active",
      version: 1,
      createdAt: T0,
      updatedAt: T3,
    });

    const intervalKey = coverageIntervalKey(subScheduleId, 2, 0);
    const observationState: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      subscriptions: {
        [subPrId]: subPr,
        [subWebhookId]: subWebhook,
        [subScheduleId]: subSchedule,
      },
      cursors: {
        [subScheduleId]: {
          subscriptionId: subScheduleId,
          cursorValue: null,
          coverageMode: "history_gap",
          coveredFromAt: T1,
          coveredThroughAt: T3,
          gapReason: "Exceeded 64 missed schedule ticks while offline",
          lastSyncAt: T3,
          version: EntityVersion.make(2),
        },
      },
      coverageIntervals: {
        [intervalKey]: {
          subscriptionId: subScheduleId,
          cursorVersion: Revision.make(2),
          intervalOrdinal: 0,
          coverageMode: "history_gap",
          coveredFromAt: T1,
          coveredThroughAt: T3,
          gapReason: "Exceeded 64 missed schedule ticks while offline",
          createdAt: T3,
        },
      },
      events: {
        [evtPrId]: decodeEvent({
          eventId: evtPrId,
          subscriptionId: subPrId,
          dedupeKey: "pr-42-review",
          sourceRef: { sourceId: SourceId.make("src-pr"), revision: Revision.make(1) },
          occurredAt: T3,
          receivedAt: T3,
          relayReceivedAt: null,
          summaryTitle: "PR #42 review requested",
          payload: {},
          createdAt: T3,
        }),
        [evtWebhookId]: decodeEvent({
          eventId: evtWebhookId,
          subscriptionId: subWebhookId,
          dedupeKey: "wh-1",
          sourceRef: { sourceId: SourceId.make("src-wh"), revision: Revision.make(1) },
          occurredAt: T1,
          receivedAt: T1,
          relayReceivedAt: null,
          summaryTitle: "Deployment webhook received",
          payload: {},
          createdAt: T1,
        }),
        [evtScheduleId]: decodeEvent({
          eventId: evtScheduleId,
          subscriptionId: subScheduleId,
          dedupeKey: "sched-1",
          sourceRef: { sourceId: SourceId.make("src-sched"), revision: Revision.make(1) },
          occurredAt: T3,
          receivedAt: T3,
          relayReceivedAt: null,
          summaryTitle: "Morning brief triggered",
          payload: {},
          createdAt: T3,
        }),
      },
      rules: {
        [ruleAutoId]: decodeRule({
          ruleId: ruleAutoId,
          subscriptionId: subScheduleId,
          executorKind: "bot_worker",
          responsibleBotId: BOT_LIN,
          targetProjectId: PROJ_ONE,
          workflowName: null,
          creatorKind: "user",
          grantId: null,
          grantRevision: null,
          action: {
            schemaVersion: 1,
            executorKind: "bot_worker",
            subject: "Nightly summary",
            params: {},
            toolIds: [],
            audience: { kind: "user_private" },
          },
          pendingProposal: null,
          resumeAfterSequence: null,
          coalesceWindowMs: 0,
          offlineCatchupEnabled: false,
          maxWakesPerWindow: 2,
          quotaWindowMs: 60_000,
          status: "active",
          version: 1,
          createdAt: T0,
          updatedAt: T2,
        }),
      },
      deliveries: {
        [obsExecDeliveryId]: decodeObsDelivery({
          deliveryId: obsExecDeliveryId,
          subscriptionId: subScheduleId,
          ruleId: ruleAutoId,
          ruleVersion: 1,
          channel: "worker_execution",
          grantId: null,
          grantRevision: null,
          coalesceKey: "c-exec",
          eventIds: [evtScheduleId],
          sourceRefs: [{ sourceId: SourceId.make("src-sched"), revision: Revision.make(1) }],
          sealedAction: null,
          timingGeneration: null,
          dueMonoMs: null,
          claimGeneration: null,
          claimedMonoMs: null,
          status: "admitted",
          executionRef: null,
          reason: null,
          createdAt: T3,
          updatedAt: T3,
        }),
        [obsPrDeliveryId]: decodeObsDelivery({
          deliveryId: obsPrDeliveryId,
          subscriptionId: subPrId,
          ruleId: null,
          ruleVersion: null,
          channel: "notification_view",
          grantId: null,
          grantRevision: null,
          coalesceKey: "c-pr",
          eventIds: [evtPrId],
          sourceRefs: [{ sourceId: SourceId.make("src-pr"), revision: Revision.make(1) }],
          sealedAction: null,
          timingGeneration: null,
          dueMonoMs: null,
          claimGeneration: null,
          claimedMonoMs: null,
          status: "delivered",
          executionRef: null,
          reason: null,
          createdAt: T3,
          updatedAt: T3,
        }),
        [obsWebhookDeliveryId]: decodeObsDelivery({
          deliveryId: obsWebhookDeliveryId,
          subscriptionId: subWebhookId,
          ruleId: null,
          ruleVersion: null,
          channel: "notification_view",
          grantId: null,
          grantRevision: null,
          coalesceKey: "c-wh",
          eventIds: [evtWebhookId],
          sourceRefs: [{ sourceId: SourceId.make("src-wh"), revision: Revision.make(1) }],
          sealedAction: null,
          timingGeneration: null,
          dueMonoMs: null,
          claimGeneration: null,
          claimedMonoMs: null,
          status: "delivered",
          executionRef: null,
          reason: null,
          createdAt: T1,
          updatedAt: T1,
        }),
      },
      deliverySequences: {
        [obsExecDeliveryId]: 3,
        [obsPrDeliveryId]: 2,
        [obsWebhookDeliveryId]: 1,
      },
    };

    const preferences = setActivitySourceAlertIntensity(
      DEFAULT_ACTIVITY_ALERT_PREFERENCES,
      "pull_request",
      "highlight",
    );

    const projected = projectActivityFeed({
      domainState,
      observationState,
      physicalResource: makePhysicalFixture(),
      alertPreferences: preferences,
      locale: "en-US",
      now: Date.parse(T4) + 120_000,
    });

    const notificationId = `obs-notification:${obsPrDeliveryId}`;
    const inboxSource = (state: ObservationProjectionState) =>
      projectAttention({ domainState, observationState: state }).card.activityEntries.find(
        (entry) => entry.id === notificationId,
      )?.alertSourceId;
    expect(inboxSource(observationState)).toBe("pull_request");
    expect(
      inboxSource({
        ...observationState,
        subscriptions: {
          ...observationState.subscriptions,
          [subPrId]: { ...subPr, status: "revoked" },
        },
      }),
    ).toBeUndefined();

    // In-progress section
    expect(projected.inProgress).toHaveLength(1);
    expect(projected.inProgress[0]).toMatchObject({
      workItemId: workRunningId,
      title: "Indexing workspace dependencies",
      botName: "Lin",
      status: "running",
      elapsedLabel: expect.stringMatching(/^2 min\.? ago$/),
      target: { kind: "background-work", filter: { workItemId: workRunningId } },
    });

    // Explicit history_gap notice with affected subscription and gap window
    expect(projected.historyGaps).toHaveLength(1);
    expect(projected.historyGaps[0]).toMatchObject({
      subscriptionId: subScheduleId,
      sourceLabel: "Schedules",
      sourceKind: "schedule",
      gapReason: "Exceeded 64 missed schedule ticks while offline",
      coveredFromAt: T1,
      coveredThroughAt: T3,
      target: { kind: "observation", subscriptionId: subScheduleId },
    });
    expect(projected.historyGaps[0]?.gapWindowLabel).toContain("to");

    // Host status summary
    const scoped = projectActivityFeed({
      domainState,
      observationState,
      physicalResource: makePhysicalFixture(),
      filter: { subscriptionId: subPrId },
    });
    expect(scoped.hostStatus).toBeNull();
    expect(scoped.inProgress).toEqual([]);
    expect(scoped.historyGaps).toEqual([]);
    expect(scoped.entries.map((entry) => entry.id)).toEqual([
      `obs-notification:${obsPrDeliveryId}`,
    ]);

    expect(projected.hostStatus).toMatchObject({
      status: "constrained",
      statusLabel: "Host constrained",
    });

    // Unified chronological stream contains host status, automation report, PR, gap, work delivery, webhook
    const ids = projected.entries.map((entry) => entry.id);
    expect(ids).toContain("host-notice:notice-pressure-1");
    expect(ids).toContain(`obs-execution:${obsExecDeliveryId}`);
    const inbox = (domain: DomainProjectionState, observation = observationState) =>
      projectAttention({
        domainState: domain,
        observationState: observation,
      }).card.activityEntries.find((item) => item.id === `obs-execution:${obsExecDeliveryId}`);
    expect(inbox(domainState)?.summary).toBe("Nightly summary report");
    expect(inbox(domainState)?.alertSourceId).toBe("automations");
    const noReport = { ...domainState, automationReports: {} };
    expect(inbox(noReport)).toBeUndefined();
    expect(
      inbox(noReport, {
        ...observationState,
        deliveries: {
          ...observationState.deliveries,
          [obsExecDeliveryId]: {
            ...observationState.deliveries[obsExecDeliveryId]!,
            status: "denied_auth",
          },
        },
      }),
    ).toBeDefined();
    expect(ids).toContain(`obs-notification:${obsPrDeliveryId}`);
    expect(ids).toContain(`obs-gap:${subScheduleId}`);
    expect(ids).toContain(`work-delivery:${workDeliveryId}`);
    expect(ids).toContain(`obs-notification:${obsWebhookDeliveryId}`);

    // Chronological order (newest first: T4 host notice -> T3 items -> T2 work -> T1 webhook)
    expect(projected.entries[0]?.id).toBe("host-notice:notice-pressure-1");
    expect(projected.entries.at(-1)?.id).toBe(`obs-notification:${obsWebhookDeliveryId}`);

    // Per-source alert intensity applied without red dots or unread counts
    const prEntry = projected.entries.find((e) => e.id === `obs-notification:${obsPrDeliveryId}`);
    expect(prEntry?.alertIntensity).toBe("highlight");
    const whEntry = projected.entries.find(
      (e) => e.id === `obs-notification:${obsWebhookDeliveryId}`,
    );
    expect(whEntry?.alertIntensity).toBe("silent");

    // Category filtering
    expect(
      filterActivityFeedEntries(projected.entries, "background-work").map((e) => e.id),
    ).toEqual([`work-delivery:${workDeliveryId}`]);
    expect(filterActivityFeedEntries(projected.entries, "automations").map((e) => e.id)).toEqual([
      `obs-execution:${obsExecDeliveryId}`,
    ]);
    expect(
      filterActivityFeedEntries(projected.entries, "environment").map((e) => e.entryKind),
    ).toEqual(["host_status", "history_gap", "environment_event", "environment_event"]);

    // Strict invariant: zero unread count / badge count properties on projected model
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toMatch(/unreadCount|badgeCount|redDot/iu);
  });

  it("defaults every source alert intensity to silent (system notifications OFF) and persists safely with corrupt fallback", () => {
    expect(DEFAULT_ACTIVITY_ALERT_INTENSITY).toBe("silent");
    expect(resolveActivityAlertIntensity(undefined, "pull_request")).toBe("silent");
    expect(resolveActivityAlertIntensity(DEFAULT_ACTIVITY_ALERT_PREFERENCES, "webhook")).toBe(
      "silent",
    );
    expect(isSystemNotificationEnabled("silent")).toBe(false);
    expect(isSystemNotificationEnabled("highlight")).toBe(false);
    expect(isSystemNotificationEnabled("system_notification")).toBe(true);

    // Corrupt or mismatched payloads always fall back safely to silent defaults
    expect(parseActivityAlertPreferences(null)).toEqual(DEFAULT_ACTIVITY_ALERT_PREFERENCES);
    expect(parseActivityAlertPreferences("{bad json")).toEqual(DEFAULT_ACTIVITY_ALERT_PREFERENCES);
    expect(
      parseActivityAlertPreferences(JSON.stringify({ version: 99, sources: { pr: "highlight" } })),
    ).toEqual(DEFAULT_ACTIVITY_ALERT_PREFERENCES);
    expect(
      parseActivityAlertPreferences(
        JSON.stringify({
          version: 1,
          sources: {
            pull_request: "highlight",
            webhook: "system_notification",
            invalid_entry: "loud_alarm",
          },
        }),
      ),
    ).toEqual({
      version: 1,
      sources: {
        pull_request: "highlight",
        webhook: "system_notification",
      },
    });

    const storage = makeMemoryStorage();
    const store = createActivityAlertPreferencesStore({ storage });
    expect(resolveActivityAlertIntensity(store.getSnapshot(), "schedule")).toBe("silent");

    store.setIntensity("schedule", "highlight");
    expect(resolveActivityAlertIntensity(store.getSnapshot(), "schedule")).toBe("highlight");
    expect(loadActivityAlertPreferences(storage)).toEqual({
      version: 1,
      sources: { schedule: "highlight" },
    });

    store.setIntensity("webhook", "system_notification");
    expect(
      isSystemNotificationEnabled(resolveActivityAlertIntensity(store.getSnapshot(), "webhook")),
    ).toBe(true);

    // Setting back to silent removes explicit override cleanly
    store.setIntensity("schedule", "silent");
    expect(store.getSnapshot().sources.schedule).toBeUndefined();

    // Reset restores every source to silent (system notifications off)
    store.resetAll();
    expect(store.getSnapshot()).toEqual(DEFAULT_ACTIVITY_ALERT_PREFERENCES);
    expect(storage.getItem(ACTIVITY_ALERT_PREFERENCES_STORAGE_KEY)).toBe(
      JSON.stringify(DEFAULT_ACTIVITY_ALERT_PREFERENCES),
    );

    // Storage exceptions never throw
    const throwingStorage: ActivityAlertStorageLike = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(loadActivityAlertPreferences(throwingStorage)).toEqual(
      DEFAULT_ACTIVITY_ALERT_PREFERENCES,
    );
    expect(saveActivityAlertPreferences(DEFAULT_ACTIVITY_ALERT_PREFERENCES, throwingStorage)).toBe(
      false,
    );
  });

  it("supports ActivityFeedFilter scopes including botlessOnly and sourceKind", () => {
    const subPrId = ObservationSubscriptionId.make("sub-pr-only");
    const subBotId = ObservationSubscriptionId.make("sub-bot-excl");
    const obsPrDeliveryId = ObservationDeliveryId.make("obs-pr-only");
    const obsBotDeliveryId = ObservationDeliveryId.make("obs-bot-excl");
    const evtPrId = ObservationEventId.make("evt-pr-only");
    const evtBotId = ObservationEventId.make("evt-bot-excl");

    const observationState: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      subscriptions: {
        [subPrId]: decodeSub({
          subscriptionId: subPrId,
          sourceKind: "pull_request",
          targetKey: "org/exodus#12?token=fixture-private",
          credentialScopeKey: "gh",
          filterDigest: "all",
          ownerKind: "project",
          ownerId: PROJ_ONE,
          projectId: PROJ_ONE,
          exclusiveBotId: null,
          schedule: null,
          nextDueAt: null,
          status: "active",
          version: 1,
          createdAt: T0,
          updatedAt: T1,
        }),
        [subBotId]: decodeSub({
          subscriptionId: subBotId,
          sourceKind: "webhook",
          targetKey: "bot-private-hook",
          credentialScopeKey: "wh",
          filterDigest: "all",
          ownerKind: "bot_private",
          ownerId: BOT_LIN,
          projectId: null,
          exclusiveBotId: BOT_LIN,
          schedule: null,
          nextDueAt: null,
          status: "active",
          version: 1,
          createdAt: T0,
          updatedAt: T1,
        }),
      },
      events: {
        [evtPrId]: decodeEvent({
          eventId: evtPrId,
          subscriptionId: subPrId,
          dedupeKey: "pr-12",
          sourceRef: { sourceId: SourceId.make("src-1"), revision: Revision.make(1) },
          occurredAt: T2,
          receivedAt: T2,
          relayReceivedAt: null,
          summaryTitle: "PR #12 merged",
          payload: {},
          createdAt: T2,
        }),
        [evtBotId]: decodeEvent({
          eventId: evtBotId,
          subscriptionId: subBotId,
          dedupeKey: "bot-hook",
          sourceRef: { sourceId: SourceId.make("src-2"), revision: Revision.make(1) },
          occurredAt: T2,
          receivedAt: T2,
          relayReceivedAt: null,
          summaryTitle: "Bot webhook event",
          payload: {},
          createdAt: T2,
        }),
      },
      deliveries: {
        [obsPrDeliveryId]: decodeObsDelivery({
          deliveryId: obsPrDeliveryId,
          subscriptionId: subPrId,
          ruleId: null,
          ruleVersion: null,
          channel: "notification_view",
          grantId: null,
          grantRevision: null,
          coalesceKey: "c1",
          eventIds: [evtPrId],
          sourceRefs: [{ sourceId: SourceId.make("src-1"), revision: Revision.make(1) }],
          sealedAction: null,
          timingGeneration: null,
          dueMonoMs: null,
          claimGeneration: null,
          claimedMonoMs: null,
          status: "delivered",
          executionRef: null,
          reason: null,
          createdAt: T2,
          updatedAt: T2,
        }),
        [obsBotDeliveryId]: decodeObsDelivery({
          deliveryId: obsBotDeliveryId,
          subscriptionId: subBotId,
          ruleId: null,
          ruleVersion: null,
          channel: "notification_view",
          grantId: null,
          grantRevision: null,
          coalesceKey: "c2",
          eventIds: [evtBotId],
          sourceRefs: [{ sourceId: SourceId.make("src-2"), revision: Revision.make(1) }],
          sealedAction: null,
          timingGeneration: null,
          dueMonoMs: null,
          claimGeneration: null,
          claimedMonoMs: null,
          status: "delivered",
          executionRef: null,
          reason: null,
          createdAt: T2,
          updatedAt: T2,
        }),
      },
      deliverySequences: {
        [obsPrDeliveryId]: 2,
        [obsBotDeliveryId]: 1,
      },
    };

    const filtered = projectActivityFeed({
      domainState: emptyDomainProjectionState,
      observationState,
      filter: { botlessOnly: true, sourceKind: "pull_request" },
      locale: "en-US",
    });

    expect(filtered.entries).toMatchObject([
      {
        id: `obs-notification:${obsPrDeliveryId}`,
        entryKind: "environment_event",
        category: "environment",
        title: "Pull request update",
        sourceLabel: "Pull requests",
        status: "delivered",
        wakesModel: false,
        target: { kind: "observation", subscriptionId: subPrId, eventId: evtPrId },
      },
    ]);
    expect(JSON.stringify(filtered)).not.toMatch(
      /PR #12 merged|org\/exodus|fixture-private|Bot webhook event/,
    );
    const scoped = projectActivityFeed({
      domainState: emptyDomainProjectionState,
      observationState,
      filter: { subscriptionId: subPrId, sourceKind: "builtin.pull-request" },
      locale: "en-US",
    });
    expect(scoped.activeScopeLabel).toBe("Pull requests");
    expect(scoped.entries).toEqual(filtered.entries);
    expect(JSON.stringify(scoped)).not.toContain("fixture-private");
    expect(filtered.activeScopeLabel).toContain("Pull requests");
    expect(filtered.activeScopeLabel).toContain("Environment only");
  });

  it("drops a stale waiting notice once the work item is cancelled", () => {
    const workCancelledId = WorkItemId.make("work-cancelled");
    const workWaitingId = WorkItemId.make("work-still-waiting");
    const attemptCancelledId = WorkAttemptId.make("attempt-cancelled");
    const attemptWaitingId = WorkAttemptId.make("attempt-waiting");
    const waitingDeliveryId = DeliveryId.make("delivery-stale-waiting");
    const cancelledDeliveryId = DeliveryId.make("delivery-cancelled");
    const liveWaitingDeliveryId = DeliveryId.make("delivery-live-waiting");
    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      workItems: {
        [workCancelledId]: decodeWorkItem({
          workItemId: workCancelledId,
          title: "Cancelled follow-up",
          goal: "Cancelled follow-up",
          completionCondition: "Stop",
          origin: {
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN,
            messageId: null,
            initiator: { kind: "bot", botId: BOT_LIN },
            audience: { kind: "user_private" },
          },
          responsibleBotId: BOT_LIN,
          projectId: PROJ_ONE,
          currentAttemptId: attemptCancelledId,
          result: null,
          artifacts: [],
          status: "cancelled",
          version: 3,
          createdAt: T0,
          updatedAt: T3,
        }),
        [workWaitingId]: decodeWorkItem({
          workItemId: workWaitingId,
          title: "Still waiting",
          goal: "Still waiting",
          completionCondition: "Answer",
          origin: {
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN,
            messageId: null,
            initiator: { kind: "bot", botId: BOT_LIN },
            audience: { kind: "user_private" },
          },
          responsibleBotId: BOT_LIN,
          projectId: PROJ_ONE,
          currentAttemptId: attemptWaitingId,
          result: null,
          artifacts: [],
          status: "waiting",
          waitingReason: "unknown_outcome",
          version: 2,
          createdAt: T0,
          updatedAt: T2,
        }),
      },
      workDeliveries: {
        [waitingDeliveryId]: decodeWorkDelivery({
          deliveryId: waitingDeliveryId,
          workItemId: workCancelledId,
          attemptId: attemptCancelledId,
          targetConversationId: CONV_MAIN,
          targetBindingId: BIND_MAIN,
          kind: "waiting_notice",
          result: null,
          publishedAt: T1,
          uiDeliveredAt: null,
          userViewedAt: null,
          observedByRunId: null,
          observedAt: null,
          version: 1,
        }),
        [cancelledDeliveryId]: decodeWorkDelivery({
          deliveryId: cancelledDeliveryId,
          workItemId: workCancelledId,
          attemptId: attemptCancelledId,
          targetConversationId: CONV_MAIN,
          targetBindingId: BIND_MAIN,
          kind: "cancelled_notice",
          result: null,
          publishedAt: T3,
          uiDeliveredAt: null,
          userViewedAt: null,
          observedByRunId: null,
          observedAt: null,
          version: 1,
        }),
        [liveWaitingDeliveryId]: decodeWorkDelivery({
          deliveryId: liveWaitingDeliveryId,
          workItemId: workWaitingId,
          attemptId: attemptWaitingId,
          targetConversationId: CONV_MAIN,
          targetBindingId: BIND_MAIN,
          kind: "waiting_notice",
          result: null,
          publishedAt: T2,
          uiDeliveredAt: null,
          userViewedAt: null,
          observedByRunId: null,
          observedAt: null,
          version: 1,
        }),
      },
    };

    const projected = projectActivityFeed({
      domainState,
      locale: "en-US",
    });
    const labels = projected.entries.map((entry) => entry.statusLabel);
    expect(labels).toContain("Cancelled");
    expect(labels.filter((label) => label === "Waiting")).toEqual(["Waiting"]);
    expect(projected.entries.find((entry) => entry.title === "Cancelled follow-up")?.status).toBe(
      "cancelled_notice",
    );
    expect(projected.inProgress).toEqual([]);
  });
});

describe("wired observation facts", () => {
  it("lists workspace file and news facts without waking a model", () => {
    const filesId = ObservationSubscriptionId.make("sub-files");
    const newsId = ObservationSubscriptionId.make("sub-news");
    const fileEventId = ObservationEventId.make("evt-files");
    const newsEventId = ObservationEventId.make("evt-news");
    const observationState: ObservationProjectionState = {
      ...emptyObservationProjectionState,
      subscriptions: {
        [filesId]: decodeSub({
          subscriptionId: filesId,
          sourceKind: "builtin.workspace-files",
          targetKey: JSON.stringify({
            directory: "/work/app",
            includeGlobs: [],
            excludeGlobs: [],
            respectGitignore: true,
            debounceMs: 400,
          }),
          credentialScopeKey: "/work/app",
          filterDigest: "{}",
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          exclusiveBotId: null,
          schedule: null,
          nextDueAt: null,
          status: "active",
          version: 1,
          createdAt: T0,
          updatedAt: T2,
        }),
        [newsId]: decodeSub({
          subscriptionId: newsId,
          sourceKind: "external.news",
          targetKey: "https://example.com/feed.xml",
          credentialScopeKey: "user:news",
          filterDigest: "news:v1:abc",
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          exclusiveBotId: null,
          schedule: null,
          nextDueAt: null,
          status: "active",
          version: 1,
          createdAt: T0,
          updatedAt: T3,
        }),
      },
      events: {
        [fileEventId]: decodeEvent({
          eventId: fileEventId,
          subscriptionId: filesId,
          dedupeKey: "file-1",
          sourceRef: { sourceId: SourceId.make("src-files"), revision: Revision.make(1) },
          occurredAt: T2,
          receivedAt: T2,
          relayReceivedAt: null,
          summaryTitle: "created notes.md",
          payload: {},
          createdAt: T2,
        }),
        [newsEventId]: decodeEvent({
          eventId: newsEventId,
          subscriptionId: newsId,
          dedupeKey: "news-1",
          sourceRef: { sourceId: SourceId.make("src-news"), revision: Revision.make(1) },
          occurredAt: T3,
          receivedAt: T3,
          relayReceivedAt: null,
          summaryTitle: "Launch window",
          payload: { _tag: "auth_failed", reason: "HTTP 401" },
          createdAt: T3,
        }),
      },
    };

    const projected = projectActivityFeed({
      domainState: emptyDomainProjectionState,
      observationState,
      locale: "en-US",
    });
    const facts = projected.entries.filter((entry) => entry.id.startsWith("obs-fact:"));
    expect(facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: `obs-fact:${fileEventId}`,
          entryKind: "environment_event",
          category: "environment",
          sourceKind: "builtin.workspace-files",
          title: "created notes.md",
          status: "recorded",
          wakesModel: false,
          target: { kind: "observation", subscriptionId: filesId, eventId: fileEventId },
        }),
        expect.objectContaining({
          id: `obs-fact:${newsEventId}`,
          sourceKind: "external.news",
          title: "Feed update",
          status: "auth_failed",
          statusLabel: "Sign-in failed",
          detail: "HTTP 401",
          wakesModel: false,
          target: {
            kind: "observation",
            subscriptionId: newsId,
            eventId: newsEventId,
            sourceId: "src-news",
            sourceRevision: 1,
          },
        }),
      ]),
    );

    // A delivered RSS change replaces only its exact raw fact, not sibling events.
    const deliveryId = ObservationDeliveryId.make("rss-receipt");
    const otherId = ObservationEventId.make("rss-other");
    const original = observationState.events[newsEventId]!;
    const memory = projectActivityFeed({
      domainState: emptyDomainProjectionState,
      observationState: {
        ...observationState,
        subscriptions: {
          [newsId]: {
            ...observationState.subscriptions[newsId]!,
            sourceKind: "builtin.host-perception",
          },
        },
        events: {
          [newsEventId]: {
            ...original,
            summaryTitle: "Available memory recovered",
            payload: { kind: "memory_recovered" },
          },
          [otherId]: { ...original, eventId: otherId, payload: { kind: "wait_entered" } },
        },
      },
      locale: "en-US",
    });
    expect(memory.entries.filter((entry) => entry.id.startsWith("obs-fact:"))).toEqual([
      expect.objectContaining({
        title: "Available memory recovered",
        alertSourceId: "host_status",
        wakesModel: false,
      }),
    ]);
    const feed = projectActivityFeed({
      domainState: emptyDomainProjectionState,
      observationState: {
        ...observationState,
        events: {
          [newsEventId]: { ...original, payload: {} },
          [otherId]: decodeEvent({
            ...original,
            eventId: otherId,
            dedupeKey: "other",
            sourceRef: { sourceId: SourceId.make("src-other"), revision: Revision.make(1) },
            payload: { _tag: "auth_failed", reason: "https://fixture.invalid/?secret=private" },
          }),
        },
        deliveries: {
          [deliveryId]: decodeObsDelivery({
            deliveryId,
            subscriptionId: newsId,
            channel: "notification_view",
            coalesceKey: newsEventId,
            eventIds: [newsEventId],
            sourceRefs: [original.sourceRef],
            status: "delivered",
            createdAt: T3,
            updatedAt: T3,
            ruleId: null,
            ruleVersion: null,
            grantId: null,
            grantRevision: null,
            sealedAction: null,
            timingGeneration: null,
            dueMonoMs: null,
            claimGeneration: null,
            claimedMonoMs: null,
            executionRef: null,
            reason: null,
          }),
        },
        deliverySequences: { [deliveryId]: 1 },
      },
    });
    expect(feed.entries).toHaveLength(2);
    expect(feed.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: `obs-notification:${deliveryId}`,
          title: "Feed update",
          status: "delivered",
          target: {
            kind: "observation",
            subscriptionId: newsId,
            eventId: newsEventId,
            sourceId: original.sourceRef.sourceId,
            sourceRevision: original.sourceRef.revision,
          },
        }),
        expect.objectContaining({
          id: `obs-fact:${otherId}`,
          title: "Feed update",
          status: "auth_failed",
          detail: null,
        }),
      ]),
    );
    expect(JSON.stringify(feed)).not.toMatch(/Launch window|secret=private|feed\.xml/);
  });

  it("attributes only exact server Work references, never guesses from hot attempts, and hides stale CPU numbers", () => {
    const workDirectId = WorkItemId.make("work-oom-direct");
    const workByRunId = WorkItemId.make("work-by-run");
    const attemptByRunId = WorkAttemptId.make("attempt-by-run");
    const runKnownId = RunId.make("run-worker-known");
    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: { [BOT_LIN]: makeBot(BOT_LIN, "Lin") },
      workItems: {
        [workByRunId]: decodeWorkItem({
          workItemId: workByRunId,
          title: "Run tests",
          goal: "Verify build",
          completionCondition: "Green",
          origin: {
            conversationId: CONV_MAIN,
            bindingId: BIND_MAIN,
            messageId: null,
            initiator: { kind: "bot", botId: BOT_LIN },
            audience: { kind: "user_private" },
          },
          responsibleBotId: BOT_LIN,
          projectId: PROJ_ONE,
          currentAttemptId: attemptByRunId,
          result: null,
          artifacts: [],
          status: "running",
          waitingReason: null,
          rejectionReason: null,
          version: 1,
          createdAt: T1,
          updatedAt: T2,
        }),
      },
      workAttempts: {
        [attemptByRunId]: decodeWorkAttempt({
          attemptId: attemptByRunId,
          workItemId: workByRunId,
          attemptOrdinal: 1,
          bindingId: BIND_MAIN,
          childThreadId: THREAD_WORKER,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          runId: runKnownId,
          executionSnapshotId: null,
          phase: "result_pending",
          terminalOutcome: null,
          result: null,
          failureReason: null,
          isArchivedLateResult: false,
          version: 1,
          createdAt: T1,
          updatedAt: T2,
        }),
      },
    };

    const basePhysical = makePhysicalFixture();
    const admission = decodeAdmission({
      ...basePhysical.admission.state!,
      hostResources: {
        ...basePhysical.admission.state!.hostResources,
        freshness: { status: "stale", maxStalenessMs: 6_000 },
      },
      operations: [
        {
          operationId: "op-run",
          phase: "waiting",
          waitReason: "slot_busy",
          requestedBytes: 1024,
          estimatedBytes: 1024,
          linuxHardLimitBytes: null,
          availableBytes: 4096,
          reservedBytes: 0,
          queuePosition: 1,
          epoch: "epoch-1",
          revision: 3,
          containmentLevel: "host_cooperative",
          executionRef: { runId: runKnownId, workItemId: workByRunId, attemptId: attemptByRunId },
          updatedAt: Date.parse(T3),
        },
      ],
      notices: [
        {
          noticeId: "notice-direct-work",
          kind: "oom_confirmed",
          epoch: "epoch-1",
          revision: 3,
          operationId: "op-finished",
          executionRef: { runId: "run-finished", workItemId: workDirectId },
          summary: "terminal: confirmed_oom",
          occurredAt: DateTime.makeUnsafe(T4),
        },
        {
          noticeId: "notice-by-run",
          kind: "wait_entered",
          epoch: "epoch-1",
          revision: 2,
          operationId: "op-run",
          executionRef: { runId: runKnownId },
          summary: "waiting: wait_entry",
          occurredAt: DateTime.makeUnsafe(T3),
        },
        {
          noticeId: "notice-unattributed",
          kind: "pressure_threshold",
          epoch: "epoch-1",
          revision: 1,
          operationId: "op-main-chat",
          executionRef: { runId: "run-non-worker", threadId: "thread-main" },
          summary: "waiting: pressure",
          occurredAt: DateTime.makeUnsafe(T2),
        },
        {
          noticeId: "notice-operation-ref",
          kind: "wait_entered",
          epoch: "epoch-1",
          revision: 3,
          operationId: "op-run",
          summary: "waiting: wait_entry",
          occurredAt: DateTime.makeUnsafe(T3),
        },
        {
          noticeId: "notice-old-operation",
          kind: "wait_entered",
          epoch: "epoch-old",
          revision: 3,
          operationId: "op-run",
          summary: "waiting: wait_entry",
          occurredAt: DateTime.makeUnsafe(T2),
        },
      ],
    });

    const projected = projectActivityFeed({
      domainState,
      physicalResource: {
        admission: { state: admission },
        hostResources: { state: admission.hostResources },
        telemetry: { state: null },
        waitSummary: {
          ...basePhysical.waitSummary,
          status: "stale",
          freshnessStatus: "stale",
        },
      },
    });

    expect(projected.hostStatus).toEqual({
      status: "stale",
      statusLabel: "Host telemetry stale",
      detailLabel: null,
    });
    expect(
      projected.entries.find((entry) => entry.id === "host-notice:notice-direct-work")?.target,
    ).toEqual({
      kind: "background-work",
      filter: { workItemId: workDirectId },
    });
    expect(
      projected.entries.find((entry) => entry.id === "host-notice:notice-by-run")?.target,
    ).toBeNull();
    expect(
      projected.entries.find((entry) => entry.id === "host-notice:notice-operation-ref")?.target,
    ).toEqual({
      kind: "background-work",
      filter: { workItemId: workByRunId },
    });
    expect(
      projected.entries.find((entry) => entry.id === "host-notice:notice-old-operation")?.target,
    ).toBeNull();
    expect(
      projected.entries.find((entry) => entry.id === "host-notice:notice-unattributed")?.target,
    ).toBeNull();
  });
});
