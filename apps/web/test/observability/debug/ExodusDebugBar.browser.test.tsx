import "~/index.css";

import {
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  BindingId,
  Bot,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  ExecutionBindingProjection,
  ObservationSubscriptionId,
  ReceiptId,
  RequestId,
  Revision,
  RoomId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { EvidenceQueryResponse } from "@exodus/contracts/source";
import {
  ForkProjection,
  HandoffId,
  MessageId,
  Room,
  RoomMember,
} from "@exodus/contracts/conversation";
import { ObservationCursor, ObservationSubscription } from "@exodus/contracts/observation";
import { PersonaBotDocuments, PersonaHistoryEntry } from "@exodus/contracts/bot";
import {
  WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItemProjection,
} from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../render";
import { ExodusDebugBar } from "~/observability/debug/ExodusDebugBar";
import type { ExodusDebugInspectorController } from "~/observability/debug/exodusDebugTypes";

const T0 = "2026-11-26T00:00:00.000Z";
const T1 = "2026-11-26T00:05:00.000Z";

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeRoom = Schema.decodeUnknownSync(Room);
const decodeRoomMember = Schema.decodeUnknownSync(RoomMember);
const decodeWorkItem = Schema.decodeUnknownSync(WorkItemProjection);
const decodeWorkAttempt = Schema.decodeUnknownSync(WorkAttemptProjection);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);
const decodeFork = Schema.decodeUnknownSync(ForkProjection);
const decodeSub = Schema.decodeUnknownSync(ObservationSubscription);
const decodeCursor = Schema.decodeUnknownSync(ObservationCursor);
const decodeEvidence = Schema.decodeUnknownSync(EvidenceQueryResponse);
const decodePersonaDocs = Schema.decodeUnknownSync(PersonaBotDocuments);
const decodeHistoryEntry = Schema.decodeUnknownSync(PersonaHistoryEntry);

function makeReadyController(
  overrides: Partial<ExodusDebugInspectorController> = {},
): ExodusDebugInspectorController {
  const envId = EnvironmentId.make("env-local-dev");
  const botAtlasId = BotId.make("bot-atlas");
  const botLyraId = BotId.make("bot-lyra");
  const roomId = RoomId.make("room-design");
  const projectCoreId = ProjectId.make("project-core");
  const mainConvId = ConversationId.make("conv-atlas-main");
  const mainBindingId = BindingId.make("bind-atlas-2");
  const mainThreadId = ThreadId.make("thread-atlas-2");
  const attemptId = WorkAttemptId.make("attempt-1");
  const receiptId = ReceiptId.make("receipt-1");
  const requestId = RequestId.make("req-1");

  const botAtlas = decodeBot({
    botId: botAtlasId,
    name: "Atlas",
    avatar: null,
    identityColor: "mint",
    defaultModel: null,
    version: EntityVersion.make(1),
    createdAt: T0,
    updatedAt: T0,
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: true,
  });
  const botLyra = decodeBot({
    botId: botLyraId,
    name: "Lyra",
    avatar: null,
    identityColor: "sage",
    defaultModel: null,
    version: EntityVersion.make(1),
    createdAt: T0,
    updatedAt: T0,
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: false,
  });
  const room = decodeRoom({
    roomId,
    conversationId: ConversationId.make("conv-room-design"),
    name: "Design Room",
    coordinatorBotId: botAtlasId,
    projectId: null,
    nextSeq: 3,
    revision: Revision.make(1),
    createdAt: T0,
    updatedAt: T0,
  });
  const binding = decodeBinding({
    bindingId: mainBindingId,
    conversationId: mainConvId,
    botId: botAtlasId,
    kind: "bot_main",
    generation: 2,
    projectId: projectCoreId,
    threadId: mainThreadId,
    version: EntityVersion.make(4),
    createdAt: T0,
    updatedAt: T1,
    status: "valid",
    invalidationReason: null,
  });
  const workItem = decodeWorkItem({
    workItemId: WorkItemId.make("work-1"),
    title: "Check cursor health",
    goal: "Audit observation cursor health",
    completionCondition: "Summarize coverage",
    origin: {
      conversationId: mainConvId,
      bindingId: mainBindingId,
      messageId: MessageId.make("msg-1"),
      initiator: { kind: "bot", botId: botAtlasId },
      audience: { kind: "bot_private", botId: botAtlasId },
    },
    responsibleBotId: botAtlasId,
    projectId: null,
    currentAttemptId: attemptId,
    result: null,
    artifacts: [],
    status: "running",
    version: EntityVersion.make(1),
    createdAt: T1,
    updatedAt: T1,
  });
  const attempt = decodeWorkAttempt({
    attemptId,
    workItemId: workItem.workItemId,
    attemptOrdinal: 1,
    bindingId: BindingId.make("bind-worker-1"),
    childThreadId: ThreadId.make("thread-worker-1"),
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
    runId: RunId.make("run-live-1"),
    executionSnapshotId: null,
    phase: "result_pending",
    terminalOutcome: null,
    result: null,
    failureReason: null,
    isArchivedLateResult: false,
    version: EntityVersion.make(1),
    createdAt: T1,
    updatedAt: T1,
  });
  const delivery = decodeWorkDelivery({
    deliveryId: DeliveryId.make("del-1"),
    workItemId: workItem.workItemId,
    attemptId,
    targetConversationId: mainConvId,
    targetBindingId: mainBindingId,
    kind: "result_published",
    result: null,
    publishedAt: T1,
    uiDeliveredAt: null,
    userViewedAt: null,
    observedByRunId: null,
    observedAt: null,
    version: EntityVersion.make(1),
  });
  const fork = decodeFork({
    forkConversationId: ConversationId.make("conv-fork-1"),
    botId: botAtlasId,
    originConversationId: mainConvId,
    originBindingId: mainBindingId,
    originThreadId: mainThreadId,
    originCutRunId: RunId.make("run-done-0"),
    originTurnItemId: null,
    originDisplayOrder: 3,
    mode: "summary_continuation",
    projectId: null,
    bindingId: BindingId.make("bind-fork-1"),
    threadId: ThreadId.make("thread-fork-1"),
    modelOverride: null,
    handoffId: HandoffId.make("handoff-fork-1"),
    title: "Architecture Branch",
    status: "active",
    failureReason: null,
    version: EntityVersion.make(1),
    createdAt: T1,
    updatedAt: T1,
  });

  const subComplete = decodeSub({
    subscriptionId: ObservationSubscriptionId.make("sub-complete"),
    sourceKind: "schedule",
    targetKey: "daily-digest",
    credentialScopeKey: "user:personal",
    filterDigest: "interval:60000",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: { type: "interval", everyMs: 60_000 },
    nextDueAt: T1,
    status: "active",
    version: EntityVersion.make(1),
    createdAt: T0,
    updatedAt: T0,
  });
  const subGap = decodeSub({
    subscriptionId: ObservationSubscriptionId.make("sub-gap"),
    sourceKind: "pull_request",
    targetKey: "repo:exodus",
    credentialScopeKey: "user:gh",
    filterDigest: "open",
    ownerKind: "project",
    ownerId: projectCoreId,
    projectId: projectCoreId,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: EntityVersion.make(1),
    createdAt: T0,
    updatedAt: T0,
  });

  const docs = decodePersonaDocs({
    publicBaseline: {
      selector: { kind: "public_baseline" },
      revision: Revision.make(1),
      content: "# Public baseline\nStay grounded.",
      digest: "digest-pub",
      byteLength: 31,
      charLength: 31,
      updatedAt: T0,
      triggerSource: "product_release",
      sourceRef: null,
      previousRevision: null,
      integrity: "ok",
    },
    aboutMe: {
      selector: { kind: "about_me" },
      revision: Revision.make(2),
      content: "# About me\nPrefers terse diffs.",
      digest: "digest-about",
      byteLength: 31,
      charLength: 31,
      updatedAt: T0,
      triggerSource: "user_edit",
      sourceRef: null,
      previousRevision: Revision.make(1),
      integrity: "ok",
    },
    selfAgreement: {
      selector: { kind: "self_agreement", botId: botAtlasId },
      revision: Revision.make(1),
      content: "# Self agreement\nAlways report verification gaps.",
      digest: "digest-agr",
      byteLength: 49,
      charLength: 49,
      updatedAt: T0,
      triggerSource: "bot_self_agreement",
      sourceRef: null,
      previousRevision: null,
      integrity: "ok",
    },
    selfHabits: {
      selector: { kind: "self_habits", botId: botAtlasId },
      revision: Revision.make(2),
      content: "# Habits note\nInspect contracts before tests.",
      digest: "digest-hab",
      byteLength: 45,
      charLength: 45,
      updatedAt: T1,
      triggerSource: "bot_self_habits",
      sourceRef: null,
      previousRevision: Revision.make(1),
      integrity: "ok",
    },
  });

  const base: ExodusDebugInspectorController = {
    status: "ready",
    errorMessage: null,
    environmentId: envId,
    projectionCursorLabel: "exodus-main#42",
    bots: [botAtlas, botLyra],
    selectedBotId: botAtlasId,
    onSelectBotId: vi.fn(),
    rooms: [room],
    selectedRoomId: roomId,
    onSelectRoomId: vi.fn(),
    projects: [
      {
        id: projectCoreId,
        title: "Core App",
        workspaceRoot: "/workspace/core-app",
      },
    ],
    selectedProjectId: projectCoreId,
    onSelectProjectId: vi.fn(),
    telemetry: {
      selectedBot: botAtlas,
      mainConversationId: mainConvId,
      mainBinding: {
        bindingId: mainBindingId,
        conversationId: mainConvId,
        botId: botAtlasId,
        generation: 2,
        projectId: projectCoreId,
        threadId: mainThreadId,
        status: "valid",
        invalidationReason: null,
        version: EntityVersion.make(5),
      },
      currentSegment: {
        conversation: {
          conversationId: mainConvId,
          version: EntityVersion.make(1),
          createdAt: T0,
          updatedAt: T0,
          kind: "main",
          botId: botAtlasId,
        },
        currentBinding: {
          scope: { kind: "conversation", conversationId: mainConvId },
          bindingId: mainBindingId,
          version: EntityVersion.make(5),
          updatedAt: T1,
        },
        binding,
      },
      pointerVersion: 5,
      segments: [binding],
      projectSwitchState: {
        eligible: true,
        requiresGrantPrompt: false,
        grant: null,
        currentBinding: binding,
        existingValidBinding: binding,
      },
      workItems: [{ workItem, currentAttempt: attempt, latestDelivery: delivery }],
      forks: [fork],
      activeThreadRunId: RunId.make("run-live-1"),
      activeThreadRunStatus: "running",
      latestCompletedRunId: RunId.make("run-done-0"),
      roomDetail: {
        room,
        coordinator: {
          roomId,
          botId: botAtlasId,
          bot: botAtlas,
          member: decodeRoomMember({
            roomId,
            botId: botAtlasId,
            status: "active",
            revision: Revision.make(1),
            joinedAt: T0,
            removedAt: null,
            updatedAt: T0,
          }),
          isValid: true,
        },
        activeMembers: [],
      },
      handoffCandidates: [
        {
          handoffId: HandoffId.make("handoff-fork-1"),
          source: "fork",
          detail: "Architecture Branch (summary_continuation)",
        },
      ],
      evidenceCandidates: [
        {
          kind: "receipt",
          id: receiptId,
          label: "Receipt (fork.createSummaryContinuation)",
        },
        {
          kind: "attempt",
          id: attemptId,
          label: "Attempt #1 (running)",
        },
      ],
    },
    physicalResource: {
      status: "healthy",
      containment: "cgroup_and_host",
      memoryDomain: "cgroup_clamped_host",
      freshnessStatus: "fresh",
      availableBytes: 8 * 1024 * 1024 * 1024,
      totalBytes: 16 * 1024 * 1024 * 1024,
      limitingHeadroomBytes: 8 * 1024 * 1024 * 1024,
      cpuUtilization: 0.25,
      cpuQuotaPercent: 200,
      trackedProcessCount: 4,
    },
    observation: {
      status: "ready",
      errorMessage: null,
      refreshing: false,
      health: {
        subscriptions: [
          {
            subscription: subComplete,
            cursorHealth: {
              subscriptionId: subComplete.subscriptionId,
              cursor: decodeCursor({
                subscriptionId: subComplete.subscriptionId,
                cursorValue: "c-1",
                coverageMode: "full_catchup",
                coveredFromAt: T0,
                coveredThroughAt: T1,
                gapReason: null,
                lastSyncAt: T1,
                version: EntityVersion.make(1),
              }),
              coverageMode: "full_catchup",
              coverageIntervals: [],
              hasHistoryGap: false,
              gapReason: null,
              isFullCatchup: true,
              isLatestSnapshotOnly: false,
              coveredFromAt: T0,
              coveredThroughAt: T1,
              lastSyncAt: T1,
            },
            coverageLabel: "complete",
          },
          {
            subscription: subGap,
            cursorHealth: {
              subscriptionId: subGap.subscriptionId,
              cursor: decodeCursor({
                subscriptionId: subGap.subscriptionId,
                cursorValue: "c-2",
                coverageMode: "history_gap",
                coveredFromAt: null,
                coveredThroughAt: null,
                gapReason: "relay offline",
                lastSyncAt: T0,
                version: EntityVersion.make(1),
              }),
              coverageMode: "history_gap",
              coverageIntervals: [],
              hasHistoryGap: true,
              gapReason: "relay offline",
              isFullCatchup: false,
              isLatestSnapshotOnly: false,
              coveredFromAt: null,
              coveredThroughAt: null,
              lastSyncAt: T0,
            },
            coverageLabel: "history_gap",
          },
        ],
        coverageCounts: {
          complete: 1,
          partial: 0,
          historyGap: 1,
          uninitialized: 0,
        },
        suppressed: {
          withheldRulePaused: 1,
          suppressedOffline: 2,
          suppressedQuota: 1,
          suppressedUnauthorized: 0,
          total: 4,
        },
        awaitingApprovalRuleCount: 1,
        activeAutomationGrantCount: 2,
        activeDisclosureGrantCount: 1,
        lastRefreshedAt: T1,
      },
      refresh: vi.fn(async () => {}),
    },
    actions: {
      busyCommand: null,
      lastReceipt: {
        command: "fork.createSummaryContinuation",
        requestId,
        receiptId,
        outcomeKind: "success",
        errorTag: null,
        summary: "fork.createSummaryContinuation: accepted",
        createdAt: T1,
        payloadJson: '{\n  "kind": "accepted"\n}',
        handoffId: null,
      },
      lastError: null,
      canCreateFork: true,
      canSwitchSegment: true,
      canRestartSegment: true,
      triggerFork: vi.fn(async () => {}),
      triggerSegmentSwitch: vi.fn(async () => {}),
      triggerSegmentRestart: vi.fn(async () => {}),
    },
    evidence: {
      status: "ready",
      lastRequest: { kind: "receipt", receiptId },
      result: decodeEvidence({
        kind: "found",
        requestId,
        receiptId,
        attemptId,
        receiptOutcome: "success",
        effects: [{ effectId: "eff-1", status: "succeeded" }],
        native: [
          {
            commandId: "cmd-1",
            threadId: "thread-worker-1",
            runId: "run-live-1",
          },
        ],
      }),
      errorMessage: null,
      query: vi.fn(async () => {}),
    },
    persona: {
      status: "ready",
      loadedBotId: botAtlasId,
      documents: docs,
      historyByKind: {
        self_habits: [
          decodeHistoryEntry({
            revision: Revision.make(1),
            createdAt: T0,
            triggerSource: "user_edit",
            sourceRef: null,
            previousRevision: null,
            digest: "digest-hab-1",
            byteLength: 14,
            charLength: 14,
            content: "Initial habit.",
          }),
        ],
      },
      historyLoadingKind: null,
      errorMessage: null,
      refreshCurrent: vi.fn(async () => {}),
      loadHistory: vi.fn(async () => {}),
    },
  };

  return { ...base, ...overrides };
}

describe("ExodusDebugBar", () => {
  it("renders loading, empty (with projectless mode), and error states cleanly", async () => {
    const emptyBase = makeReadyController({
      status: "loading",
      bots: [],
      rooms: [],
      projects: [],
      selectedBotId: null,
      selectedRoomId: null,
      selectedProjectId: null,
    });
    await using screen = await render(<ExodusDebugBar controller={emptyBase} />, {
      router: false,
    });

    const debugBar = screen.getByTestId("exodus-debug-bar");
    await expect.element(debugBar).toHaveAttribute("data-expanded", "true");
    await expect.element(debugBar).toHaveClass("start-2.5", "bottom-11");

    await expect.element(screen.getByText("loading")).toBeVisible();

    await screen.getByRole("button", { name: "Collapse debug bar" }).click();
    await expect.element(debugBar).toHaveAttribute("data-expanded", "false");
    expect(debugBar.element().getBoundingClientRect().width).toBeLessThanOrEqual(224);
    await screen.getByRole("button", { name: "Expand debug bar" }).click();
    await expect.element(debugBar).toHaveAttribute("data-expanded", "true");

    await screen.rerender(
      <ExodusDebugBar
        controller={{
          ...emptyBase,
          status: "empty",
        }}
      />,
    );
    await expect.element(screen.getByText("empty")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "No Bots or Rooms registered yet; projectless context and observation sync remain inspectable.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("combobox", { name: "Select Project" }))
      .toHaveTextContent("Projectless (null)");

    await screen.rerender(
      <ExodusDebugBar
        controller={{
          ...emptyBase,
          status: "error",
          errorMessage: "WebSocket stream closed",
        }}
      />,
    );
    await expect.element(screen.getByText("Projection error")).toBeVisible();
    await expect.element(screen.getByText("WebSocket stream closed")).toBeVisible();
  });

  it("switches Bot, Room, and Projectless (null) context and triggers Fork, Switch, and Restart actions", async () => {
    const controller = makeReadyController();
    await using screen = await render(<ExodusDebugBar controller={controller} />, {
      router: false,
    });

    await expect
      .element(screen.getByText("obs 2 (c:1 p:0 gap:1 paused:1 off:2 q:1)"))
      .toBeVisible();
    await expect
      .element(screen.getByText("ready", { exact: true }))
      .toHaveClass("bg-(--ex-selected-fill)", "text-(color:--ex-text-muted)");
    await expect.element(screen.getByText("res: healthy (cgroup_and_host)")).toBeVisible();
    await expect.element(screen.getByText("bind: bind-atlas-2 (v5)")).toBeVisible();

    await screen.getByRole("combobox", { name: "Select Bot" }).click();
    await page.getByRole("option", { name: /Lyra/ }).click();
    expect(controller.onSelectBotId).toHaveBeenCalledWith(BotId.make("bot-lyra"));

    await screen.getByRole("combobox", { name: "Select Room" }).click();
    await page.getByRole("option", { name: "Design Room" }).click();
    expect(controller.onSelectRoomId).toHaveBeenCalledWith(RoomId.make("room-design"));

    await screen.getByRole("combobox", { name: "Select Project" }).click();
    await page.getByRole("option", { name: "Projectless (null)" }).click();
    expect(controller.onSelectProjectId).toHaveBeenCalledWith(null);

    await screen.getByRole("button", { name: "Fork", exact: true }).click();
    expect(controller.actions.triggerFork).toHaveBeenCalledWith({
      mode: "summary_continuation",
      title: "",
      originCutRunId: "run-done-0",
    });

    await screen.getByRole("button", { name: "Switch Project", exact: true }).click();
    expect(controller.actions.triggerSegmentSwitch).toHaveBeenCalledWith(false);

    await screen.getByRole("button", { name: "Restart", exact: true }).click();
    expect(controller.actions.triggerSegmentRestart).toHaveBeenCalledWith("clean");
  });

  it("opens details drawer to inspect runtime telemetry, observation sync health, evidence/handoffs, and read-only persona documents", async () => {
    const controller = makeReadyController();
    await using screen = await render(<ExodusDebugBar controller={controller} />, {
      router: false,
    });

    await screen.getByRole("button", { name: "Details", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText("bind-atlas-2")).toBeVisible();
    await expect.element(dialog.getByText("gen 2")).toBeVisible();
    await expect.element(dialog.getByText("v5")).toBeVisible();
    await expect.element(dialog.getByText("cgroup_and_host / cgroup_clamped_host")).toBeVisible();
    await expect.element(dialog.getByText("work-1 [running]")).toBeVisible();
    await expect
      .element(dialog.getByText("Architecture Branch (summary_continuation / active)"))
      .toBeVisible();

    await dialog.getByRole("button", { name: "Evidence", exact: true }).last().click();
    expect(controller.evidence.query).toHaveBeenCalledWith({
      kind: "attempt",
      attemptId: WorkAttemptId.make("attempt-1"),
    });
    await expect.element(dialog.getByText(/outcome: success \| receipt: receipt-1/)).toBeVisible();
    await expect.element(dialog.getByText("- eff-1: succeeded")).toBeVisible();
    await expect.element(dialog.getByText("handoff-fork-1")).toBeVisible();

    await dialog.getByRole("button", { name: "Observation", exact: true }).click();
    await expect.element(dialog.getByText("complete: 1")).toBeVisible();
    await expect.element(dialog.getByText("history_gap: 1")).toBeVisible();
    await expect.element(dialog.getByText("withheld paused: 1")).toBeVisible();
    await expect.element(dialog.getByText("awaiting approval: 1")).toBeVisible();
    await expect.element(dialog.getByText("grants: 2 auto / 1 disc")).toBeVisible();
    await expect.element(dialog.getByText("suppressed offline: 2")).toBeVisible();
    await expect.element(dialog.getByText("suppressed quota: 1")).toBeVisible();
    await expect.element(dialog.getByText(/gap: relay offline/)).toBeVisible();
    await dialog.getByRole("button", { name: "Refresh Snapshot", exact: true }).click();
    expect(controller.observation.refresh).toHaveBeenCalledTimes(1);

    await dialog.getByRole("button", { name: "Persona", exact: true }).click();
    await expect.element(dialog.getByText(/# Public baseline/)).toBeVisible();
    await dialog.getByRole("button", { name: "self_habits", exact: true }).click();
    await expect.element(dialog.getByText(/# Habits note/)).toBeVisible();
    await expect.element(dialog.getByText(/Initial habit\./)).toBeVisible();
    await dialog.getByRole("button", { name: "Load History", exact: true }).click();
    expect(controller.persona.loadHistory).toHaveBeenCalledWith({
      kind: "self_habits",
      botId: BotId.make("bot-atlas"),
    });
  });
});
