import { foldDomainProjectionStream } from "@exodus/client-runtime/protocol/projection";
import {
  ForkBringBackConclusionCommand,
  ForkCreateNativeCommand,
  ForkCreateSummaryContinuationCommand,
  ForkProjection,
  ForkUpdateModelOverrideCommand,
  type TimelineWindowItem,
} from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  MessageId,
  NonNegativeInt,
  PiModelSelection,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  ReceiptId,
  RequestId,
  Revision,
  RunAttemptId,
  RunId,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { initializeGT } from "gt-react";
import { describe, expect, it } from "vite-plus/test";
import { sampleProviders } from "../../conversationWorkspace.test-fixtures";

import {
  buildBringBackConclusionEnvelope,
  buildForkModelOverrideEnvelope,
  buildNativeForkEnvelope,
  buildSummaryContinuationEnvelope,
  classifyForkBringBackDispatchResult,
  classifyForkCreateFailure,
  deriveForkModelOptionsFromProviders,
  evaluateForkCutPointEligibility,
  extractForkBringBackCandidates,
  planForkLayerClose,
  projectForkAnchorCardState,
  projectForkLayerState,
} from "~/domains/conversation/fork/connected/forkController";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const T0 = "2026-11-30T10:00:00.000Z";
const DT = DateTime.makeUnsafe(T0);
const decodeStream = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeFork = Schema.decodeUnknownSync(ForkProjection);

const BOT_MAIN = BotId.make("bot-lin");
const CONV_MAIN = ConversationId.make("conv-main");
const CONV_ROOM = ConversationId.make("conv-room");
const CONV_FORK = ConversationId.make("conv-fork-1");
const BIND_MAIN = BindingId.make("bind-main");
const BIND_INVALID = BindingId.make("bind-invalid");
const BIND_FORK = BindingId.make("bind-fork-1");
const THREAD_MAIN = ThreadId.make("thread-main");
const THREAD_FORK = ThreadId.make("thread-fork-1");
const PROJ_A = ProjectId.make("proj-a");
const PROJ_B = ProjectId.make("proj-b");
const PROJ_UNGRANTED = ProjectId.make("proj-ungranted");
const RUN_DONE = RunId.make("run-done");
const RUN_ACTIVE = RunId.make("run-active");
const ITEM_DONE = TurnItemId.make("item-done");
const MSG_DONE = MessageId.make("msg-done");
const OVERRIDE_MODEL: PiModelSelection = {
  instanceId: ProviderInstanceId.make("pi-2"),
  model: "openai/gpt-5",
  effort: "high",
};
const DEFAULT_MODEL: PiModelSelection = {
  instanceId: ProviderInstanceId.make("pi-1"),
  model: "anthropic/sonnet-4",
  effort: "medium",
};

const mkBinding = (
  bindingId: BindingId,
  conversationId: ConversationId,
  kind: "bot_main" | "bot_fork",
  threadId: ThreadId,
  status: "valid" | "invalidated",
) => ({
  bindingId,
  conversationId,
  botId: BOT_MAIN,
  kind,
  generation: 1,
  projectId: PROJ_A,
  threadId,
  status,
  invalidationReason: status === "invalidated" ? "broken" : null,
  version: 1,
  createdAt: T0,
  updatedAt: T0,
});

const META = { version: 1, createdAt: T0, updatedAt: T0 } as const;

function makeState(options?: {
  readonly forkStatus?: ForkProjection["status"];
  readonly forkBindingValid?: boolean;
  readonly mainBotLifecycle?: "active" | "deleting";
  readonly grantProjB?: boolean;
}) {
  const lifecycle = options?.mainBotLifecycle ?? "active";
  const fork = decodeFork({
    forkConversationId: CONV_FORK,
    botId: BOT_MAIN,
    originConversationId: CONV_MAIN,
    originBindingId: BIND_MAIN,
    originThreadId: THREAD_MAIN,
    originCutRunId: RUN_DONE,
    originTurnItemId: ITEM_DONE,
    originDisplayOrder: 4,
    mode: "native_fork",
    projectId: PROJ_A,
    bindingId: BIND_FORK,
    threadId: THREAD_FORK,
    modelOverride: OVERRIDE_MODEL,
    handoffId: null,
    title: "Latency investigation",
    status: options?.forkStatus ?? "active",
    failureReason: options?.forkStatus === "failed" ? "missing_native_session" : null,
    version: 3,
    createdAt: T0,
    updatedAt: T0,
  });
  const grant = (projectId: ProjectId) => ({
    botId: BOT_MAIN,
    projectId,
    status: "active" as const,
    revision: 1,
    createdAt: T0,
    updatedAt: T0,
  });

  return foldDomainProjectionStream([
    decodeStream({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: decodeCursor({ streamId: "stream-fork", sequence: 4 }),
        bots: [
          {
            botId: BOT_MAIN,
            name: "Lin",
            avatar: null,
            identityColor: "ember",
            defaultModel: DEFAULT_MODEL,
            lifecycle,
            isMain: lifecycle === "active",
            deletionBarrierAt: lifecycle === "deleting" ? T0 : null,
            ...META,
          },
        ],
        grants:
          options?.grantProjB === false
            ? [grant(PROJ_A), { ...grant(PROJ_UNGRANTED), status: "revoked" as const }]
            : [grant(PROJ_A), grant(PROJ_B)],
        conversations: [
          { conversationId: CONV_MAIN, kind: "main", botId: BOT_MAIN, ...META },
          {
            conversationId: CONV_ROOM,
            kind: "room",
            roomId: "room-1",
            title: "Lab",
            participantBotIds: [BOT_MAIN],
            ...META,
          },
          { conversationId: CONV_FORK, kind: "fork", botId: BOT_MAIN, ...META },
        ],
        bindings: [
          mkBinding(BIND_MAIN, CONV_MAIN, "bot_main", THREAD_MAIN, "valid"),
          mkBinding(
            BIND_INVALID,
            CONV_MAIN,
            "bot_main",
            ThreadId.make("thread-old"),
            "invalidated",
          ),
          mkBinding(
            BIND_FORK,
            CONV_FORK,
            "bot_fork",
            THREAD_FORK,
            options?.forkBindingValid === false ? "invalidated" : "valid",
          ),
        ],
        currentBindings: [
          {
            scope: { kind: "conversation", conversationId: CONV_MAIN },
            bindingId: BIND_MAIN,
            version: 1,
            updatedAt: T0,
          },
          {
            scope: { kind: "conversation", conversationId: CONV_FORK },
            bindingId: BIND_FORK,
            version: 1,
            updatedAt: T0,
          },
        ],
        forks: [fork],
      },
    }),
  ]);
}

const mkBase = (
  id: TurnItemId,
  ordinal: number,
  status: "running" | "pending" | "completed" | "failed",
) => ({
  id,
  threadId: THREAD_MAIN,
  runId: RUN_DONE,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: NonNegativeInt.make(ordinal),
  status,
  title: null,
  startedAt: DT,
  completedAt: status === "completed" ? DT : null,
  updatedAt: DT,
});

function makeAssistantItem(overrides?: {
  readonly streaming?: boolean;
  readonly status?: "running" | "pending" | "completed" | "failed";
  readonly phase?: "commentary" | "partial_answer" | "final_answer";
  readonly bindingId?: BindingId;
}): TimelineWindowItem {
  const status = overrides?.status ?? "completed";
  return {
    displayOrder: NonNegativeInt.make(4),
    conversationId: CONV_MAIN,
    bindingId: overrides?.bindingId ?? BIND_MAIN,
    bindingGeneration: PositiveInt.make(1),
    threadId: THREAD_MAIN,
    projectId: PROJ_A,
    turnItemId: ITEM_DONE,
    runId: RUN_DONE,
    messageId: MSG_DONE,
    textPreview: "Root cause isolated in queue flush.",
    createdAt: T0,
    item: {
      ...mkBase(ITEM_DONE, 1, status),
      type: "assistant_message",
      phase: overrides?.phase ?? "final_answer",
      messageId: MSG_DONE,
      text: "Root cause isolated in queue flush.",
      streaming: overrides?.streaming ?? false,
    },
  };
}

function makeUserItem(inputIntent: "turn_start" | "steer" = "turn_start"): TimelineWindowItem {
  const messageId = MessageId.make("msg-user");
  const id = TurnItemId.make("item-user");
  return {
    displayOrder: NonNegativeInt.make(3),
    conversationId: CONV_MAIN,
    bindingId: BIND_MAIN,
    bindingGeneration: PositiveInt.make(1),
    threadId: THREAD_MAIN,
    projectId: PROJ_A,
    turnItemId: id,
    runId: RUN_DONE,
    messageId,
    textPreview: "Check the flush path.",
    createdAt: T0,
    item: {
      ...mkBase(id, 0, "completed"),
      createdBy: "user",
      creationSource: "web",
      type: "user_message",
      workflowScript: null,
      freshContext: false,
      inputIntent,
      messageId,
      text: "Check the flush path.",
      attachments: [],
    },
  } as unknown as TimelineWindowItem;
}

describe("forkController eligibility and envelopes", () => {
  it("names the immediate parent Fork, not the Main Bot, as the conclusion destination", () => {
    const state = makeState();
    const origin = state.forks[CONV_FORK]!;
    const childId = ConversationId.make("conv-fork-child");
    expect(
      projectForkLayerState({
        domainState: {
          ...state,
          forks: {
            ...state.forks,
            [CONV_FORK]: { ...origin, title: "Compare two approaches" },
            [childId]: {
              ...origin,
              forkConversationId: childId,
              originConversationId: CONV_FORK,
              originBindingId: origin.bindingId,
              originThreadId: origin.threadId,
              title: "Explore approach B",
            },
          },
        },
        forkConversationId: childId,
      }).originLabel,
    ).toBe("Compare two approaches");
  });

  it("enables native fork only on provably closed cut points", () => {
    const domainState = makeState();
    const closedAssistant = makeAssistantItem();
    const completedRun = { id: RUN_DONE, status: "completed" as const, completedAt: DT };
    const checkCut = (
      item: TimelineWindowItem,
      extra?: Partial<Parameters<typeof evaluateForkCutPointEligibility>[0]>,
    ) =>
      evaluateForkCutPointEligibility({
        domainState,
        originConversationId: CONV_MAIN,
        item,
        ...extra,
      });

    expect(checkCut(closedAssistant, { originRun: completedRun }).eligible).toBe(true);
    expect(checkCut(makeAssistantItem({ streaming: true, status: "running" }))).toMatchObject({
      eligible: false,
      reason: "streaming_in_progress",
    });
    expect(
      checkCut(closedAssistant, {
        threadRuns: [
          { ...completedRun, ordinal: PositiveInt.make(1) },
          { id: RUN_ACTIVE, status: "running", ordinal: PositiveInt.make(2), completedAt: null },
        ],
      }),
    ).toMatchObject({ eligible: false, reason: "streaming_in_progress" });
    expect(checkCut(makeAssistantItem({ phase: "partial_answer" }))).toMatchObject({
      eligible: false,
      reason: "uncommitted_turn",
    });
    expect(checkCut(makeUserItem())).toMatchObject({
      eligible: false,
      reason: "uncommitted_turn",
    });
    expect(checkCut(makeUserItem(), { originRun: completedRun }).eligible).toBe(true);
    const witnessed = { ...makeUserItem(), userRunCompleted: true as const };
    expect(checkCut(witnessed).eligible).toBe(true);
    expect(checkCut(witnessed, { originRun: { ...completedRun, id: RUN_ACTIVE } })).toMatchObject({
      eligible: false,
      reason: "uncommitted_turn",
    });
    expect(checkCut({ ...makeUserItem("steer"), userRunCompleted: true })).toMatchObject({
      eligible: false,
      reason: "uncommitted_turn",
    });
    expect(checkCut(makeAssistantItem({ bindingId: BIND_INVALID }))).toMatchObject({
      eligible: false,
      reason: "binding_invalidated",
    });
    expect(
      checkCut(closedAssistant, { domainState: makeState({ mainBotLifecycle: "deleting" }) }),
    ).toMatchObject({
      eligible: false,
      reason: "bot_inactive",
    });
    expect(checkCut(closedAssistant, { originConversationId: CONV_ROOM })).toMatchObject({
      eligible: false,
      reason: "room_fork_not_supported",
    });
  });

  it("detects cross-project forks and routes straight to summary continuation", () => {
    const domainState = makeState();
    const nativeAttempt = buildNativeForkEnvelope({
      domainState,
      originConversationId: CONV_MAIN,
      item: makeAssistantItem(),
      targetProjectId: PROJ_B,
      originRun: { id: RUN_DONE, status: "completed", completedAt: DT },
      requestId: "req-cross",
    });
    expect(nativeAttempt.kind).toBe("cross_project_requires_summary");
    expect(nativeAttempt.eligibility.requiresSummaryContinuation).toBe(true);

    const summaryBuild = buildSummaryContinuationEnvelope({
      domainState,
      originConversationId: CONV_MAIN,
      originBindingId: BIND_MAIN,
      targetProjectId: PROJ_B,
      title: "Cross-project branch",
      requestId: "req-sum-1",
    });
    expect(summaryBuild.kind).toBe("envelope");
    if (summaryBuild.kind === "envelope") {
      expect(summaryBuild.envelope.command).toBe(ForkCreateSummaryContinuationCommand);
      expect(summaryBuild.envelope.payload.targetProjectId).toBe(PROJ_B);
    }

    const nativeSameProject = buildNativeForkEnvelope({
      domainState,
      originConversationId: CONV_MAIN,
      item: makeAssistantItem(),
      targetProjectId: PROJ_A,
      originRun: { id: RUN_DONE, status: "completed", completedAt: DT },
      requestId: "req-nat-1",
    });
    expect(nativeSameProject.kind).toBe("envelope");
    if (nativeSameProject.kind === "envelope") {
      expect(nativeSameProject.envelope.command).toBe(ForkCreateNativeCommand);
      expect(nativeSameProject.envelope.payload.originCutRunId).toBe(RUN_DONE);
    }
  });

  it("scopes model override to forkConversationId and enforces zero-wake bring-back + close planning", () => {
    const domainState = makeState();
    const mainBotBefore = domainState.bots[BOT_MAIN]?.defaultModel;

    const modelEnv = buildForkModelOverrideEnvelope({
      domainState,
      forkConversationId: CONV_FORK,
      modelOverride: OVERRIDE_MODEL,
      requestId: "req-ov",
    });
    expect(modelEnv.kind).toBe("envelope");
    if (modelEnv.kind === "envelope") {
      expect(modelEnv.envelope.command).toBe(ForkUpdateModelOverrideCommand);
      expect(modelEnv.envelope.payload).toEqual({
        forkConversationId: CONV_FORK,
        modelOverride: OVERRIDE_MODEL,
        expectedVersion: EntityVersion.make(3),
      });
    }
    expect(domainState.bots[BOT_MAIN]?.defaultModel).toEqual(mainBotBefore);

    const candidates = extractForkBringBackCandidates([makeAssistantItem()]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.citedSource).toEqual({
      sourceId: SourceId.make(`main-reply:${MSG_DONE}`),
      revision: Revision.make(1),
    });

    const bringBack = buildBringBackConclusionEnvelope({
      domainState,
      forkConversationId: CONV_FORK,
      citedSource: candidates[0]!.citedSource,
      note: "Queue flush fix verified.",
      requestId: "req-bb",
    });
    expect(bringBack.kind).toBe("envelope");
    if (bringBack.kind === "envelope") {
      expect(bringBack.zeroWake).toBe(true);
      expect(bringBack.envelope.command).toBe(ForkBringBackConclusionCommand);
    }

    expect(
      buildBringBackConclusionEnvelope({
        domainState: makeState({ forkStatus: "failed" }),
        forkConversationId: CONV_FORK,
        citedSource: candidates[0]!.citedSource,
      }).kind,
    ).toBe("unavailable");

    const closePlan = planForkLayerClose({
      forkConversationId: CONV_FORK,
      activeRun: { runId: RUN_ACTIVE, attemptVersion: RunAttemptId.make("att-9") },
      pausedQueueVersion: 2,
      requestId: () => "req-close",
    });
    expect(closePlan.popTemporaryLayer).toBe(true);
    expect(closePlan.stopRunEnvelope?.command).toBe("fork.stopRun");
    expect(closePlan.clearQueueEnvelope?.command).toBe("fork.clearQueue");
  });

  it("classifies native fork failures explicitly and projects layer and anchor state", () => {
    const failedProjection = makeState({ forkStatus: "failed" }).forks[CONV_FORK];
    expect(classifyForkCreateFailure(failedProjection)).toMatchObject({
      kind: "native_fork_failed",
      reasonCode: "missing_native_session",
      canContinueWithSummary: true,
    });
    expect(classifyForkCreateFailure(undefined)).toMatchObject({
      kind: "error",
      errorTag: "no_receipt",
      canContinueWithSummary: false,
    });
    expect(
      classifyForkCreateFailure({
        receiptId: ReceiptId.make("rcpt-config-unavailable"),
        requestId: RequestId.make("req-config-unavailable"),
        command: ForkCreateNativeCommand,
        createdAt: T0,
        outcome: { kind: "error", error: { _tag: "configuration_unavailable" } },
      }),
    ).toMatchObject({
      kind: "error",
      errorTag: "configuration_unavailable",
      canContinueWithSummary: false,
    });
    const transportFailure = classifyForkCreateFailure({});
    expect(transportFailure).toMatchObject({
      kind: "error",
      errorTag: "transport_error",
      canContinueWithSummary: false,
    });
    expect(transportFailure?.message.toLowerCase()).not.toContain("summary");
    expect(
      classifyForkCreateFailure({
        kind: "native_fork_unavailable",
        originConversationId: CONV_MAIN,
        originBindingId: BIND_MAIN,
        originProjectId: PROJ_A,
        suggestedCommand: ForkCreateSummaryContinuationCommand,
        message: "Native session is missing.",
      }),
    ).toMatchObject({
      kind: "native_fork_failed",
      reasonCode: "native_fork_unavailable",
      detail: "Native session is missing.",
      canContinueWithSummary: true,
    });
    expect(
      classifyForkCreateFailure({
        receiptId: ReceiptId.make("rcpt-target-invalid"),
        requestId: RequestId.make("req-target-invalid"),
        command: ForkCreateNativeCommand,
        createdAt: T0,
        outcome: { kind: "error", error: { _tag: "target_invalidated" } },
      }),
    ).toMatchObject({
      kind: "error",
      errorTag: "target_invalidated",
      canContinueWithSummary: false,
    });
    expect(
      buildSummaryContinuationEnvelope({
        domainState: makeState({ grantProjB: false }),
        originConversationId: CONV_MAIN,
        originBindingId: BIND_MAIN,
        targetProjectId: PROJ_UNGRANTED,
      }).kind,
    ).toBe("grant_required");
    expect(
      classifyForkBringBackDispatchResult({
        receiptId: ReceiptId.make("rcpt-err"),
        requestId: RequestId.make("req-bb"),
        command: ForkBringBackConclusionCommand,
        createdAt: T0,
        outcome: { kind: "error", error: { _tag: "permission_denied" } },
      }).kind,
    ).toBe("error");

    expect(
      projectForkLayerState({
        domainState: makeState(),
        forkConversationId: CONV_FORK,
        projects: [{ id: PROJ_A, title: "Exodus" }],
        forkTimelineItems: [makeAssistantItem()],
      }),
    ).toMatchObject({
      canBringBack: true,
      isModelOverridden: true,
      modelLabel: "openai/gpt-5 (high)",
    });

    const anchor = {
      anchorId: AnchorId.make("anchor-1"),
      conversationId: CONV_MAIN,
      bindingId: BIND_MAIN,
      threadId: THREAD_MAIN,
      turnItemId: ITEM_DONE,
      kind: "fork_cut_point",
      title: "Latency investigation",
      projectId: PROJ_A,
      displayOrder: NonNegativeInt.make(4),
      anchoredAt: T0,
      forkConversationId: CONV_FORK,
      forkBindingId: BIND_FORK,
      forkThreadId: THREAD_FORK,
      botId: BOT_MAIN,
      forkProjectId: PROJ_A,
      originCutRunId: RUN_DONE,
      mode: "native_fork",
      status: "active",
    } as const;
    const projection = { anchor, domainState: makeState() };
    expect(projectForkAnchorCardState({ ...projection, turnCount: 3 })).toMatchObject({
      branchRailNodeId: `fork:${CONV_FORK}:anchor-1`,
      turnCount: 3,
    });
    expect(projectForkAnchorCardState(projection).turnCount).toBeNull();
    expect(projectForkAnchorCardState({ ...projection, turnCount: 0 }).turnCount).toBe(0);
    const emptyThread = projectForkAnchorCardState({ ...projection, forkThread: { runs: [] } });
    expect(emptyThread.turnCount).toBe(0);
  });
});

it("offers provider models for branches without a composer", () => {
  expect(deriveForkModelOptionsFromProviders(sampleProviders)).toMatchObject([
    { label: "Claude Sonnet 4", selection: { model: "claude-sonnet-4" } },
  ]);
});
