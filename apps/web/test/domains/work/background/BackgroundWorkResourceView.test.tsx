import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { PhysicalResourceOperationProjection } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  EnvironmentId,
  NonNegativeInt,
  ObservationDeliveryId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  RunId,
  SourceId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import * as Option from "effect/Option";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

import type {
  BackgroundWorkSection,
  BackgroundWorkWidget,
} from "~/domains/work/background/BackgroundWorkList";

const inspectWidget = vi.fn<(id: WorkItemId) => void>();
const capturedSections = new Map<string, ComponentProps<typeof BackgroundWorkSection>>();

const hooks = vi.hoisted(() => ({ domain: vi.fn(), thread: vi.fn() }));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => "controller",
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: hooks.domain,
  useExodusPassivePhysicalResource: () => ({ waitSummary: null, admission: { state: null } }),
  useExodusDispatchCommand: () => vi.fn(),
}));
vi.mock("~/environments/threads", async (original) => ({
  ...(await original<typeof import("~/environments/threads")>()),
  useEnvironmentThread: hooks.thread,
}));
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => vi.fn(),
}));

vi.mock("~/domains/work/background/BackgroundWorkList", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/domains/work/background/BackgroundWorkList")>();
  return {
    ...actual,
    BackgroundWorkWidget: (props: ComponentProps<typeof BackgroundWorkWidget>) => {
      inspectWidget.mockImplementation(props.onInspect);
      return <actual.BackgroundWorkWidget {...props} />;
    },
    BackgroundWorkSection: (props: ComponentProps<typeof actual.BackgroundWorkSection>) => {
      capturedSections.set(props.sectionKey, props);
      return actual.BackgroundWorkSection(props);
    },
  };
});

// Synchronous layout fixtures retain their injected projection. Actual paginated history is tested in Chromium.
vi.mock("~/domains/work/history/workHistoryQuery", async (original) => ({
  ...(await original<typeof import("~/domains/work/history/workHistoryQuery")>()),
  useWorkHistory: () => null,
}));
// Synchronous fixture projection only. The real selected-detail RPC/session lifecycle is tested in Chromium.
vi.mock("~/domains/work/worker/connected/workDetail", async (original) => ({
  ...(await original<typeof import("~/domains/work/worker/connected/workDetail")>()),
  useSelectedWorkDetail: (
    _environmentId: EnvironmentId,
    _workItemId: WorkItemId,
    state: DomainProjectionState,
  ) => ({ state, status: "ready" }),
}));
vi.mock("~/ui/useSurfaceTheme", () => ({
  useSurfaceTheme: () => ({
    theme: {
      appearance: "light" as const,
      canvas: "ember",
      ink: "neutral",
      paper: "warm",
      border: "subtle",
      font: "sans",
    },
    attachTheme: () => {},
  }),
}));

const BackgroundWorkModule = await import("~/domains/work/background/BackgroundWorkResourceView");
const { BackgroundWorkWorkspace } = BackgroundWorkModule;

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const ISO_TS = "2026-11-30T10:00:00.000Z";
const BOT_ADA = BotId.make("bot-ada");
const BOT_LIN = BotId.make("bot-lin");
const CONV_MAIN = ConversationId.make("conv-main");
const BIND_MAIN = BindingId.make("bind-main");
const BIND_WORKER = BindingId.make("bind-worker");
const PROJECT_ID = ProjectId.make("proj-1");

function makeBaseDomainState(): DomainProjectionState {
  return {
    ...emptyDomainProjectionState,
    bots: {
      [BOT_ADA]: {
        botId: BOT_ADA,
        name: "Ada",
        avatar: null,
        identityColor: "amber",
        defaultModel: null,
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: true,
        version: EntityVersion.make(1),
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
      [BOT_LIN]: {
        botId: BOT_LIN,
        name: "Lin",
        avatar: null,
        identityColor: "sky",
        defaultModel: null,
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: false,
        version: EntityVersion.make(1),
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    },
    conversations: {
      [CONV_MAIN]: {
        conversationId: CONV_MAIN,
        kind: "main",
        botId: BOT_ADA,
        version: EntityVersion.make(1),
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    },
  };
}

function makeWorkItem(
  overrides: Partial<WorkItemProjection> & { readonly workItemId: WorkItemId },
): WorkItemProjection {
  return {
    title: "Background task",
    goal: "Complete background verification",
    completionCondition: "Checks pass",
    origin: {
      conversationId: CONV_MAIN,
      bindingId: BIND_MAIN,
      messageId: null,
      initiator: { kind: "bot", botId: BOT_ADA },
      audience: { kind: "bot_private", botId: BOT_ADA },
    },
    responsibleBotId: BOT_ADA,
    projectId: PROJECT_ID,
    currentAttemptId: WorkAttemptId.make(`att-${overrides.workItemId}`),
    result: null,
    artifacts: [],
    version: EntityVersion.make(2),
    createdAt: ISO_TS,
    updatedAt: ISO_TS,
    status: "running",
    ...overrides,
  } as WorkItemProjection;
}

function makeAttempt(
  workItemId: WorkItemId,
  overrides?: Partial<WorkAttemptProjection>,
): WorkAttemptProjection {
  return {
    attemptId: WorkAttemptId.make(`att-${workItemId}`),
    workItemId,
    attemptOrdinal: PositiveInt.make(1),
    bindingId: BIND_WORKER,
    childThreadId: ThreadId.make(`thread-${workItemId}`),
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
    version: EntityVersion.make(1),
    createdAt: ISO_TS,
    updatedAt: ISO_TS,
    ...overrides,
  };
}

function makeDelivery(
  workItemId: WorkItemId,
  overrides?: Partial<WorkDeliveryProjection>,
): WorkDeliveryProjection {
  return {
    deliveryId: DeliveryId.make(`del-${workItemId}`),
    workItemId,
    attemptId: WorkAttemptId.make(`att-${workItemId}`),
    targetConversationId: CONV_MAIN,
    targetBindingId: BIND_MAIN,
    kind: "result_published",
    result: { sourceId: SourceId.make("src-report"), revision: Revision.make(1) },
    publishedAt: ISO_TS,
    uiDeliveredAt: null,
    userViewedAt: null,
    observedByRunId: null,
    observedAt: null,
    version: EntityVersion.make(1),
    ...overrides,
  };
}

function makeMultiWorkDomainState(): DomainProjectionState {
  const wUnknown = WorkItemId.make("work-unknown");
  const wWaitRes = WorkItemId.make("work-res");
  const wCompleted = WorkItemId.make("work-done");
  return {
    ...makeBaseDomainState(),
    workItems: {
      [wUnknown]: makeWorkItem({
        workItemId: wUnknown,
        title: "Reconcile nightly deploy",
        status: "waiting",
        waitingReason: "unknown_outcome",
        responsibleBotId: BOT_ADA,
      }),
      [wWaitRes]: makeWorkItem({
        workItemId: wWaitRes,
        title: "Index repository",
        status: "open",
        responsibleBotId: BOT_LIN,
        origin: {
          conversationId: null,
          bindingId: null,
          messageId: null,
          initiator: { kind: "automation", deliveryId: ObservationDeliveryId.make("obs-1") },
          audience: { kind: "user_private" },
        },
      }),
      [wCompleted]: makeWorkItem({
        workItemId: wCompleted,
        title: "Audit release notes",
        status: "completed",
        responsibleBotId: BOT_ADA,
        result: { sourceId: SourceId.make("src-notes"), revision: Revision.make(1) },
      }),
    },
    workAttempts: {
      [`att-${wUnknown}`]: makeAttempt(wUnknown, { phase: "dispatch_unknown" }),
      [`att-${wWaitRes}`]: makeAttempt(wWaitRes),
      [`att-${wCompleted}`]: makeAttempt(wCompleted),
    },
    workDeliveries: {
      [`del-${wCompleted}`]: makeDelivery(wCompleted),
    },
  };
}

beforeEach(() => {
  capturedSections.clear();
  hooks.thread.mockClear();
});

describe("BackgroundWorkResourceView and BackgroundWorkWorkspace", () => {
  it("keeps a direct Worker scoped and its child thread disconnected in the widget", () => {
    const Resource = BackgroundWorkModule.default;
    const workItemId = WorkItemId.make("work-done");
    hooks.domain.mockReturnValue({ status: "ready", state: makeMultiWorkDomainState() });
    hooks.thread.mockReturnValue({ data: Option.none() });
    const expand = vi.fn();
    const html = render(
      <Resource
        visible
        container="resources"
        resource={{ kind: "background-work", filter: { workItemId } }}
        compact={{ expand }}
      />,
    );
    expect(hooks.thread).not.toHaveBeenCalled();
    expect(html).toContain("Audit release notes");
    expect(html).not.toContain("Index repository");
    expect(html).not.toContain("Reconcile nightly deploy");
    expect(html).not.toContain("Bring into conversation");
    expect(expand).not.toHaveBeenCalled();
  });

  it("expands only the selected filtered Worker and exposes float only on the full list", () => {
    const domainState = makeMultiWorkDomainState();
    const expand = vi.fn();
    const select = vi.fn();
    const props = {
      domainState,
      onFloat: vi.fn(),
      initialDispatcherFilter: "automation" as const,
      onSelectedWorkItemChange: select,
    };
    expect(render(<BackgroundWorkWorkspace {...props} />)).toContain("Show as widget");
    const html = render(<BackgroundWorkWorkspace {...props} compact={{ expand }} />);
    expect(html).toContain("Index repository");
    expect(html).toContain("Lin");
    expect(html).not.toContain("Show as widget");
    expect(html).not.toContain("Audit release notes");
    expect(html).not.toContain("Inspect Worker");
    inspectWidget(WorkItemId.make("work-res"));
    expect(select).toHaveBeenCalledWith("work-res");
    expect(expand).toHaveBeenCalledOnce();
  });
  it("only shows the matching local child run in the background work resource", () => {
    const workItemId = WorkItemId.make("work-location");
    const runId = RunId.make("run-local");
    const attempt = makeAttempt(workItemId, { runId });
    const Resource = BackgroundWorkModule.default;
    const open = (current: WorkAttemptProjection, observed: ThreadId) => {
      hooks.domain.mockReturnValue({
        status: "ready",
        state: {
          ...makeBaseDomainState(),
          workItems: { [workItemId]: makeWorkItem({ workItemId }) },
          workAttempts: { [current.attemptId]: current },
        },
      });
      hooks.thread.mockReturnValue({
        data: Option.some({
          thread: {
            id: observed,
            branch: "feature",
            worktreePath: "/copy",
            modelSelection: { model: "test" },
          },
          runs: [
            {
              id: runId,
              threadId: attempt.childThreadId,
              executionLocation: { host: "desk", cwd: "/only-local" },
            },
          ],
          messages: [],
          turnItems: [],
          runtimeRequests: [],
        }),
      });
      return render(
        <Resource
          container="resources"
          visible
          resource={{ kind: "background-work", filter: { workItemId } }}
        />,
      );
    };
    const local = open(attempt, attempt.childThreadId);
    expect(local).toContain("/only-local");
    expect(local).toContain("Isolated copy");
    expect(local).not.toContain("Open workspace copy");
    const stale = open(attempt, ThreadId.make("previous"));
    expect(stale).not.toContain("/only-local");
    expect(stale).not.toContain("Isolated copy");
    const remote = open(
      {
        ...attempt,
        targetEnvironmentId: EnvironmentId.make("peer:lab"),
        remoteWorkspacePath: "/only-remote",
      },
      attempt.childThreadId,
    );
    expect(hooks.thread).toHaveBeenLastCalledWith("controller", null);
    expect(remote).not.toContain("/only-local");
    expect(remote).toContain("/only-remote");
  });
  it("exports BackgroundWorkResourceView as default export only and BackgroundWorkWorkspace as named export", () => {
    expect(typeof BackgroundWorkModule.default).toBe("function");
    expect(typeof BackgroundWorkModule.BackgroundWorkWorkspace).toBe("function");
    expect("BackgroundWorkResourceView" in BackgroundWorkModule).toBe(false);
  });

  it("renders explicit loading, error, and empty states", () => {
    expect(
      render(<BackgroundWorkWorkspace domainState={emptyDomainProjectionState} status="loading" />),
    ).toContain("Loading background work");

    expect(
      render(<BackgroundWorkWorkspace domainState={emptyDomainProjectionState} status="error" />),
    ).toContain("Unable to load background work.");

    expect(
      render(<BackgroundWorkWorkspace domainState={emptyDomainProjectionState} status="ready" />),
    ).toContain("No background work yet");
  });

  it("groups Needs You, Running (including waiting_resource), and Completed, blocks blind retry on unknown_outcome, and filters by dispatcher and Bot", () => {
    const state = makeMultiWorkDomainState();
    const physicalResourceWait: PhysicalResourceWaitSummary = {
      status: "constrained",
      containment: "cgroup_and_host",
      memoryDomain: "cgroup_clamped_host",
      freshnessStatus: "fresh",
      availableBytes: 1024 * 1024 * 1024,
      totalBytes: 16 * 1024 * 1024 * 1024,
      limitingHeadroomBytes: 1024 * 1024 * 1024,
      cpuUtilization: 0.91,
      cpuQuotaPercent: 100,
      trackedProcessCount: 2,
    };
    const operations: PhysicalResourceOperationProjection[] = [
      {
        operationId: "op-index",
        phase: "waiting",
        waitReason: "memory_headroom",
        requestedBytes: NonNegativeInt.make(2 * 1024 * 1024 * 1024),
        estimatedBytes: NonNegativeInt.make(1024 * 1024 * 1024),
        linuxHardLimitBytes: NonNegativeInt.make(2 * 1024 * 1024 * 1024),
        availableBytes: NonNegativeInt.make(1024 * 1024 * 1024),
        reservedBytes: NonNegativeInt.make(0),
        queuePosition: NonNegativeInt.make(1),
        epoch: "ep-1",
        revision: NonNegativeInt.make(1),
        containmentLevel: "cgroup",
        executionRef: { workItemId: WorkItemId.make("work-res") },
        updatedAt: NonNegativeInt.make(Date.parse(ISO_TS)),
      },
    ];

    const html = render(
      <BackgroundWorkWorkspace
        domainState={state}
        physicalResourceWait={physicalResourceWait}
        physicalResourceAdmission={{ operations }}
        dispatchCommand={() => true}
      />,
    );

    expect(html).toContain('data-section="needs-you"');
    expect(html).toContain('data-section="running"');
    expect(html).toContain('data-section="completed"');
    expect(html).toContain("Reconcile nightly deploy");
    expect(html).toContain("Verifying outcome...");
    expect(html).toContain("Checking status…");
    expect(html).not.toContain(">Retry</button>");
    expect(html).toContain("Index repository");
    expect(html).toContain("Low available host memory headroom");
    expect(html).toContain("Audit release notes");
    expect(html).toContain('data-slot="background-work-new-outcome"');
    expect(html).toContain("New outcome");

    expect(capturedSections.get("needs-you")?.items.map((item) => item.id)).toEqual([
      WorkItemId.make("work-unknown"),
    ]);
    expect(capturedSections.get("running")?.items.map((item) => item.id)).toEqual([
      WorkItemId.make("work-res"),
    ]);
    expect(capturedSections.get("completed")?.items.map((item) => item.id)).toEqual([
      WorkItemId.make("work-done"),
    ]);

    // Filter by Automation dispatcher
    capturedSections.clear();
    const automationHtml = render(
      <BackgroundWorkWorkspace
        domainState={state}
        initialDispatcherFilter="automation"
        physicalResourceWait={physicalResourceWait}
        physicalResourceAdmission={{ operations }}
      />,
    );
    expect(automationHtml).toContain("Index repository");
    expect(automationHtml).not.toContain("Reconcile nightly deploy");
    expect(automationHtml).not.toContain("Audit release notes");

    // Filter by Responsible Bot (Ada)
    capturedSections.clear();
    const adaHtml = render(
      <BackgroundWorkWorkspace
        domainState={state}
        initialFilter={{ responsibleBotId: BOT_ADA }}
        physicalResourceWait={physicalResourceWait}
        physicalResourceAdmission={{ operations }}
      />,
    );
    expect(adaHtml).toContain("Reconcile nightly deploy");
    expect(adaHtml).toContain("Audit release notes");
    expect(adaHtml).not.toContain("Index repository");
  });

  it("inserts completed Worker citations into active draft only and opens ConnectedWorkerLayerView directly when workItemId filter is set", () => {
    const state = makeMultiWorkDomainState();
    const commands: CommandEnvelope[] = [];
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");

    render(
      <BackgroundWorkWorkspace
        domainState={state}
        interactionStore={store}
        dispatchCommand={(envelope) => {
          commands.push(envelope);
          return true;
        }}
        createRequestId={() => RequestId.make("req-bg-1")}
      />,
    );

    const completedSection = capturedSections.get("completed");
    expect(completedSection?.items).toHaveLength(1);
    completedSection!.onBringIntoConversation(completedSection!.items[0]!);
    expect(store.getActiveTarget()).toEqual({ conversationId: CONV_MAIN });
    expect(store.getDraft(CONV_MAIN)?.selection).toMatchObject({
      resource: { kind: "background-work", filter: { workItemId: WorkItemId.make("work-done") } },
      label: "Audit release notes",
    });
    expect(commands).toHaveLength(0);

    // Cancel works directly on waiting unknown_outcome Worker too
    const needsYouSection = capturedSections.get("needs-you");
    needsYouSection?.onCancel?.(needsYouSection.items[0]!);
    expect(commands.map((command) => command.command)).toEqual(["work.cancel"]);

    // Direct workItemId filter opens the read-only Worker temporary layer cleanly
    const layerHtml = render(
      <BackgroundWorkWorkspace
        domainState={state}
        initialFilter={{ workItemId: WorkItemId.make("work-done") }}
        interactionStore={store}
        dispatchCommand={(envelope) => {
          commands.push(envelope);
          return true;
        }}
      />,
    );
    expect(layerHtml).toContain('data-slot="worker-view"');
    expect(layerHtml).toContain("Audit release notes");
    expect(layerHtml).toContain("Read-only Worker view");
  });

  it("renders global host pressure and stale telemetry separately without marking unmatched open Workers as waiting_resource", () => {
    const state = makeMultiWorkDomainState();
    const staleWait: PhysicalResourceWaitSummary = {
      status: "stale",
      containment: "cgroup_and_host",
      memoryDomain: "cgroup_clamped_host",
      freshnessStatus: "stale",
      availableBytes: 1024 * 1024 * 1024,
      totalBytes: 16 * 1024 * 1024 * 1024,
      limitingHeadroomBytes: 1024 * 1024 * 1024,
      cpuUtilization: 0.91,
      cpuQuotaPercent: 100,
      trackedProcessCount: 2,
    };

    const staleHtml = render(
      <BackgroundWorkWorkspace
        domainState={state}
        physicalResourceWait={staleWait}
        physicalResourceAdmission={{ operations: [] }}
      />,
    );
    expect(staleHtml).toContain('data-slot="background-work-host-status"');
    expect(staleHtml).toContain('data-host-status="stale"');
    expect(staleHtml).toContain("Host telemetry sample is stale");
    expect(staleHtml).not.toContain("91%");
    const openItem = capturedSections
      .get("running")
      ?.items.find((item) => item.id === WorkItemId.make("work-res"));
    expect(openItem?.status).toBe("queued");
    expect(openItem?.waitingResourceNotice).toBeUndefined();

    capturedSections.clear();
    const constrainedHtml = render(
      <BackgroundWorkWorkspace
        domainState={state}
        physicalResourceWait={{ ...staleWait, status: "constrained", freshnessStatus: "fresh" }}
        physicalResourceAdmission={{ operations: [] }}
      />,
    );
    expect(constrainedHtml).toContain('data-host-status="constrained"');
    expect(constrainedHtml).toContain("Host resources constrained");
    expect(constrainedHtml).toContain("CPU 91%");
    const constrainedOpen = capturedSections
      .get("running")
      ?.items.find((item) => item.id === WorkItemId.make("work-res"));
    expect(constrainedOpen?.status).toBe("queued");
    expect(constrainedOpen?.waitingResourceNotice).toBeUndefined();
  });
});
