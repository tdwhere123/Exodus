import {
  coverageIntervalKey,
  emptyObservationProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  ObservationDelivery,
  ObservationEvent,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import {
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  EnvironmentId,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationSubscriptionId,
  ProjectId,
  Revision,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { WorkDeliveryProjection, WorkItemProjection } from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_ACTIVITY_ALERT_PREFERENCES,
  projectActivityFeed,
  setActivitySourceAlertIntensity,
} from "~/domains/work/activity/activityProjection";

const T0 = "2026-11-30T08:00:00.000Z";
const T1 = "2026-11-30T09:00:00.000Z";
const T2 = "2026-11-30T10:00:00.000Z";

const ENV_ID = EnvironmentId.make("env-1");
const BOT_ID = BotId.make("bot-lin");
const PROJ_ID = ProjectId.make("proj-1");
const CONV_ID = ConversationId.make("conv-1");
const BIND_ID = BindingId.make("bind-1");

const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeSub = Schema.decodeUnknownSync(ObservationSubscription);
const decodeEvent = Schema.decodeUnknownSync(ObservationEvent);
const decodeObsDelivery = Schema.decodeUnknownSync(ObservationDelivery);

const mocks = vi.hoisted(() => ({
  domainStatus: "ready" as "idle" | "loading" | "ready" | "error",
  domainState: null as DomainProjectionState | null,
  domainError: null as unknown,
  observationStatus: "ready" as "idle" | "loading" | "ready" | "error",
  observationState: null as ObservationProjectionState | null,
  observationError: null as unknown,
  dispatchCommand: vi.fn(),
  runAtomCommand: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("~/ui/overlays/popover", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/ui/overlays/popover")>()),
  PopoverPopup: ({ children }: { children: ReactNode }) => (
    <div data-slot="popover-popup">{children}</div>
  ),
}));

vi.mock("~/ui/primitives/select", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/ui/primitives/select")>()),
  SelectPopup: ({ children }: { children: ReactNode }) => (
    <div data-slot="select-popup">{children}</div>
  ),
}));

vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => ENV_ID,
  useEnvironment: () => ({ connection: { phase: "connected" } }),
}));

vi.mock("~/environments/exodus", () => ({
  exodusStreams: {
    domainProjection: (args: unknown) => ({ kind: "domain", args }),
    observationProjection: (args: unknown) => ({ kind: "observation", args }),
    physicalResource: (args: unknown) => ({ kind: "physical", args }),
    observationSnapshot: { label: "observation-snapshot" },
    openDeepLink: { label: "open-deep-link" },
  },
  useExodusDomainProjection: () => ({
    status: mocks.domainStatus,
    state: mocks.domainState ?? emptyDomainProjectionState,
    error: mocks.domainError,
  }),
  useExodusObservationProjection: () => ({
    status: mocks.observationStatus,
    state: mocks.observationState ?? emptyObservationProjectionState,
    error: mocks.observationError,
  }),
  useExodusPassivePhysicalResource: () => ({
    admission: { status: "ready" as const, state: null, error: null },
    hostResources: { status: "ready" as const, state: null, error: null },
    telemetry: { status: "ready" as const, state: null, error: null },
    waitSummary: {
      status: "unavailable" as const,
      containment: "unknown" as const,
      memoryDomain: "unknown" as const,
      freshnessStatus: "unknown" as const,
      availableBytes: null,
      totalBytes: null,
      limitingHeadroomBytes: null,
      cpuUtilization: null,
      cpuQuotaPercent: null,
      trackedProcessCount: 0,
    },
  }),
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => mocks.runAtomCommand,
}));

vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    refresh: mocks.refresh,
  },
}));

const { ActivityFeedWorkspace } = await import("~/domains/work/activity/ActivityFeedWorkspace");
const ResourceViewModule = await import("~/domains/work/activity/ActivityFeedResourceView");
const { default: ActivityFeedResourceView } = ResourceViewModule;

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

function buildSampleStates(): {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
} {
  const runningWorkId = WorkItemId.make("work-run-1");
  const doneWorkId = WorkItemId.make("work-done-1");
  const deliveryId = DeliveryId.make("deliv-1");
  const subId = ObservationSubscriptionId.make("sub-pr-gap");
  const eventId = ObservationEventId.make("evt-pr-1");
  const obsDeliveryId = ObservationDeliveryId.make("obs-deliv-1");

  const domainState: DomainProjectionState = {
    ...emptyDomainProjectionState,
    bots: {
      [BOT_ID]: {
        botId: BOT_ID,
        name: "Lin",
        avatar: "lin",
        identityColor: "ember",
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: true,
        defaultModel: null,
        version: EntityVersion.make(1),
        createdAt: T0,
        updatedAt: T0,
      },
    },
    workItems: {
      [runningWorkId]: decodeWorkItem({
        workItemId: runningWorkId,
        title: "Running background audit",
        goal: "Check workspace files",
        completionCondition: "Audit complete",
        origin: {
          conversationId: CONV_ID,
          bindingId: BIND_ID,
          messageId: null,
          initiator: { kind: "bot", botId: BOT_ID },
          audience: { kind: "user_private" },
        },
        responsibleBotId: BOT_ID,
        projectId: PROJ_ID,
        currentAttemptId: null,
        result: null,
        artifacts: [],
        status: "running",
        version: 1,
        createdAt: T2,
        updatedAt: T2,
      }),
      [doneWorkId]: decodeWorkItem({
        workItemId: doneWorkId,
        title: "Published work summary",
        goal: "Summarize patch",
        completionCondition: "Posted",
        origin: {
          conversationId: CONV_ID,
          bindingId: BIND_ID,
          messageId: null,
          initiator: { kind: "bot", botId: BOT_ID },
          audience: { kind: "user_private" },
        },
        responsibleBotId: BOT_ID,
        projectId: PROJ_ID,
        currentAttemptId: WorkAttemptId.make("att-1"),
        result: null,
        artifacts: [],
        status: "completed",
        version: 2,
        createdAt: T0,
        updatedAt: T1,
      }),
    },
    workDeliveries: {
      [deliveryId]: decodeWorkDelivery({
        deliveryId,
        workItemId: doneWorkId,
        attemptId: WorkAttemptId.make("att-1"),
        targetConversationId: CONV_ID,
        targetBindingId: BIND_ID,
        kind: "result_published",
        result: null,
        publishedAt: T1,
        uiDeliveredAt: T1,
        userViewedAt: null,
        observedByRunId: null,
        observedAt: null,
        version: 1,
      }),
    },
  };

  const intervalKey = coverageIntervalKey(subId, 1, 0);
  const observationState: ObservationProjectionState = {
    ...emptyObservationProjectionState,
    subscriptions: {
      [subId]: decodeSub({
        subscriptionId: subId,
        sourceKind: "pull_request",
        targetKey: "org/exodus#88",
        credentialScopeKey: "github",
        filterDigest: "all",
        ownerKind: "project",
        ownerId: PROJ_ID,
        projectId: PROJ_ID,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        version: 1,
        createdAt: T0,
        updatedAt: T2,
      }),
    },
    cursors: {
      [subId]: {
        subscriptionId: subId,
        cursorValue: null,
        coverageMode: "history_gap",
        coveredFromAt: T0,
        coveredThroughAt: T1,
        gapReason: "Relay cursor expired before catch-up",
        lastSyncAt: T2,
        version: EntityVersion.make(1),
      },
    },
    coverageIntervals: {
      [intervalKey]: {
        subscriptionId: subId,
        cursorVersion: Revision.make(1),
        intervalOrdinal: 0,
        coverageMode: "history_gap",
        coveredFromAt: T0,
        coveredThroughAt: T1,
        gapReason: "Relay cursor expired before catch-up",
        createdAt: T2,
      },
    },
    events: {
      [eventId]: decodeEvent({
        eventId,
        subscriptionId: subId,
        dedupeKey: "pr-88",
        sourceRef: { sourceId: SourceId.make("src-pr-88"), revision: Revision.make(1) },
        occurredAt: T2,
        receivedAt: T2,
        relayReceivedAt: null,
        summaryTitle: "PR #88 review approved",
        payload: {},
        createdAt: T2,
      }),
    },
    deliveries: {
      [obsDeliveryId]: decodeObsDelivery({
        deliveryId: obsDeliveryId,
        subscriptionId: subId,
        ruleId: null,
        ruleVersion: null,
        channel: "notification_view",
        grantId: null,
        grantRevision: null,
        coalesceKey: "pr-88",
        eventIds: [eventId],
        sourceRefs: [{ sourceId: SourceId.make("src-pr-88"), revision: Revision.make(1) }],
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
    deliverySequences: { [obsDeliveryId]: 1 },
  };

  return { domainState, observationState };
}

beforeEach(() => {
  const sample = buildSampleStates();
  mocks.domainStatus = "ready";
  mocks.domainState = sample.domainState;
  mocks.domainError = null;
  mocks.observationStatus = "ready";
  mocks.observationState = sample.observationState;
  mocks.observationError = null;
  mocks.dispatchCommand.mockReset();
  mocks.runAtomCommand.mockReset();
  mocks.refresh.mockReset();
});

describe("ActivityFeedWorkspace", () => {
  it("renders filter pills, in-progress section, history_gap banner, and stream rows with zero red dots, zero badge counts, and zero native title attributes", () => {
    const sample = buildSampleStates();
    const prefs = setActivitySourceAlertIntensity(
      DEFAULT_ACTIVITY_ALERT_PREFERENCES,
      "pull_request",
      "highlight",
    );
    const projection = projectActivityFeed({
      domainState: sample.domainState,
      observationState: sample.observationState,
      alertPreferences: prefs,
      locale: "en-US",
    });

    const html = renderEn(
      <ActivityFeedWorkspace
        alertPreferences={prefs}
        defaultAlertPopoverOpen
        onChangeAlertIntensity={() => {}}
        onInspectTarget={() => {}}
        onRefreshSubscription={() => {}}
        projection={projection}
      />,
    );

    // Filter pills exist without any numeric count badges
    expect(html).toContain('data-category-pill="all"');
    expect(html).toContain('data-category-pill="background-work"');
    expect(html).toContain('data-category-pill="automations"');
    expect(html).toContain('data-category-pill="environment"');
    expect(html).toContain("Background Work");
    expect(html).toContain("Automations");
    expect(html).toContain("Environment");

    // In-progress section pinned above timeline
    const inProgressIdx = html.indexOf('data-slot="activity-progress-row"');
    const gapIdx = html.indexOf('data-slot="activity-gap-banner"');
    const timelineIdx = html.indexOf('data-slot="activity-stream-list"');
    expect(inProgressIdx).toBeGreaterThan(-1);
    expect(gapIdx).toBeGreaterThan(inProgressIdx);
    expect(timelineIdx).toBeGreaterThan(gapIdx);
    expect(html).toContain("Running background audit");

    // Explicit history_gap notice with affected subscription, reason, window, and refresh button
    expect(html).toContain("History gap in");
    expect(html).toContain("Pull requests");
    expect(html).not.toContain("org/exodus#88");
    expect(html).toContain("Relay cursor expired before catch-up");
    expect(html).toContain("Window:");
    expect(html).toContain("Refresh");

    // Alert intensity popover controls
    expect(html).toContain("Source alert intensity");
    expect(html).toContain("Silent (default)");
    expect(html).toContain("Highlight");
    expect(html).toContain("System notification");

    // Highlighted PR entry without red dots or unread counts
    expect(html).toContain('data-alert-intensity="highlight"');
    expect(html).toContain("Pull request update");
    expect(html).toContain("Delivered");
    expect(html).not.toContain("PR #88 review approved");
    expect(html).not.toContain('data-slot="inbox-anchor-dot"');
    expect(html).not.toContain('data-slot="activity-entry-dot"');
    expect(html).not.toContain('data-slot="activity-status-pill" data-tone="completed"');
    expect(html).not.toContain('data-slot="segmented-control-count"');
    expect(html).not.toMatch(/\bunread\b/iu);
    expect(html).not.toContain(" title=");
  });

  it("renders explicit loading, empty, and error with retry states", () => {
    const emptyProjection = projectActivityFeed({
      domainState: emptyDomainProjectionState,
      observationState: emptyObservationProjectionState,
    });

    const loadingHtml = renderEn(
      <ActivityFeedWorkspace projection={emptyProjection} status="loading" />,
    );
    expect(loadingHtml).toContain('data-status="loading"');
    expect(loadingHtml).toContain('data-slot="skeleton"');

    const emptyHtml = renderEn(
      <ActivityFeedWorkspace projection={emptyProjection} status="ready" />,
    );
    expect(emptyHtml).toContain("No activity yet");
    expect(emptyHtml).toContain(
      "Background work, automations, and environment events will appear here.",
    );
    expect(emptyHtml).not.toContain("without unread counts");

    const errorHtml = renderEn(
      <ActivityFeedWorkspace
        errorMessage="Observation projection unavailable"
        onRetry={() => {}}
        projection={emptyProjection}
        status="error"
      />,
    );
    expect(errorHtml).toContain("Unable to load activity");
    expect(errorHtml).toContain("Observation projection unavailable");
    expect(errorHtml).toContain("Retry");
  });
});

describe("ActivityFeedResourceView", () => {
  it("shows only scoped changes and a single gap without private details or widget controls", () => {
    const html = renderEn(
      <ActivityFeedResourceView
        compact={{ expand: vi.fn() }}
        container="resources"
        onFloat={vi.fn()}
        resource={{
          kind: "activity-feed",
          filter: { subscriptionId: ObservationSubscriptionId.make("sub-pr-gap") },
        }}
        visible
      />,
    );
    expect(html).toContain('data-slot="activity-widget"');
    expect(html.match(/History gap/g)).toHaveLength(1);
    expect(html).toContain("Pull requests");
    expect(html).toContain("Pull request update");
    expect(html).toContain("Delivered");
    expect(html).not.toMatch(
      /org\/exodus|review approved|Relay cursor|background audit|work summary|Show as widget|Alert preferences/,
    );
    expect(mocks.runAtomCommand).not.toHaveBeenCalled();
  });

  it("keeps loading, failure and empty states distinct in the widget", () => {
    const view = (
      <ActivityFeedResourceView
        compact={{ expand: vi.fn() }}
        container="resources"
        resource={{ kind: "activity-feed", filter: {} }}
        visible
      />
    );
    mocks.observationStatus = "loading";
    expect(renderEn(view)).toContain('aria-busy="true"');
    mocks.observationStatus = "error";
    mocks.observationError = new Error("private connection details");
    const failed = renderEn(view);
    expect(failed).toContain("Unable to load activity");
    expect(failed).not.toContain("private connection details");
    mocks.observationStatus = "ready";
    mocks.observationState = emptyObservationProjectionState;
    mocks.domainState = emptyDomainProjectionState;
    // An empty live widget does not prove the separately fetched history is empty.
    expect(renderEn(view)).toContain("No live activity");
  });

  it("exposes default export only and wires projections without making any model calls", () => {
    expect(typeof ActivityFeedResourceView).toBe("function");
    expect(Object.keys(ResourceViewModule)).toEqual(["default"]);

    const html = renderEn(
      <ActivityFeedResourceView
        container="resources"
        onFloat={vi.fn()}
        resource={{ kind: "activity-feed", filter: {} }}
        visible
      />,
    );

    expect(html).toContain('data-slot="activity-feed-view"');
    expect(html).toContain("Show as widget");
    expect(html).toContain("Running background audit");
    expect(html).toContain("Published work summary");
    expect(html).toContain("Pull requests");
    expect(html).not.toContain("org/exodus#88");
    expect(html).toContain("Pull request update");
    expect(html).toContain("Delivered");
    expect(html).not.toContain("PR #88 review approved");
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
    expect(mocks.runAtomCommand).not.toHaveBeenCalled();
  });
});
