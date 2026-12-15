import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  type ChapterAnchor,
  type ForkAnchorL1,
  type ForkProjection,
  type TimelineRulerBucket,
  type TimelineRulerResponse,
  type TimelineWindowItem,
  type WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  BotId,
  CheckpointId,
  CheckpointScopeId,
  ConversationId,
  EntityVersion,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import { resolveBranchRailLayout } from "~/domains/conversation/branch-rail/branchRailGeometry";
import {
  emptyTimeline,
  resolveWindowChapters,
} from "~/domains/conversation/timeline/timelineState";
import {
  buildDefaultChapterTitle,
  createChapterMarkCommand,
  deleteChapterMarkCommand,
  dispatchHistoryRailSelection,
  projectConversationBranchHistory,
  renameChapterMarkCommand,
  resolveChapterAnchorActions,
  resolveRulerTargetAtOffset,
  resolveVisibleRailRangeForDisplayOrder,
} from "~/domains/conversation/history/historyProjection";

const CONV_ID = ConversationId.make("conv-main");
const FORK_CONV_ID = ConversationId.make("conv-fork-crdt");
const BINDING_A = BindingId.make("bind-a");
const BINDING_B = BindingId.make("bind-b");
const THREAD_A = ThreadId.make("thread-a");
const BOT_ID = BotId.make("bot-mira");
const PROJECT_A = ProjectId.make("proj-notes");
const ISO_BASE = "2026-11-30T09:15:00.000Z";
const DT = DateTime.makeUnsafe(ISO_BASE);

function makeBaseItem(displayOrder: number, turnItemId: string) {
  return {
    id: TurnItemId.make(turnItemId),
    threadId: THREAD_A,
    runId: RunId.make("run-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: NonNegativeInt.make(displayOrder),
    status: "completed" as const,
    title: null,
    startedAt: DT,
    completedAt: DT,
    updatedAt: DT,
  };
}

function makeMessage(
  displayOrder: number,
  turnItemId: string,
  role: "user" | "assistant",
  text: string,
  bindingId: BindingId = BINDING_A,
): TimelineWindowItem {
  const id = TurnItemId.make(turnItemId);
  const messageId = MessageId.make(`msg-${turnItemId}`);
  const item: TimelineWindowItem["item"] =
    role === "user"
      ? {
          ...makeBaseItem(displayOrder, turnItemId),
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          messageId,
          freshContext: false,
          inputIntent: "turn_start",
          text,
          attachments: [],
        }
      : {
          ...makeBaseItem(displayOrder, turnItemId),
          type: "assistant_message",
          messageId,
          text,
          streaming: false,
        };
  return {
    displayOrder: NonNegativeInt.make(displayOrder),
    conversationId: CONV_ID,
    bindingId,
    bindingGeneration: PositiveInt.make(1),
    threadId: THREAD_A,
    projectId: PROJECT_A,
    turnItemId: id,
    runId: RunId.make("run-1"),
    messageId,
    item,
    textPreview: text,
    createdAt: ISO_BASE,
  };
}

function makeSubagent(displayOrder: number, turnItemId: string): TimelineWindowItem {
  return {
    displayOrder: NonNegativeInt.make(displayOrder),
    conversationId: CONV_ID,
    bindingId: BINDING_A,
    bindingGeneration: PositiveInt.make(1),
    threadId: THREAD_A,
    projectId: PROJECT_A,
    turnItemId: TurnItemId.make(turnItemId),
    runId: RunId.make("run-1"),
    messageId: null,
    item: {
      ...makeBaseItem(displayOrder, turnItemId),
      type: "subagent",
      subagentId: "worker-sub-1",
      role: "Researcher",
      prompt: "Audit dependencies",
      summary: "Done",
      childThreadId: null,
    } as unknown as TimelineWindowItem["item"],
    textPreview: "Background worker",
    createdAt: ISO_BASE,
  };
}

function makeChapterAnchor(
  anchorId: string,
  kind: ChapterAnchor["kind"],
  title: string,
  displayOrder: number,
  turnItemId: string | null = null,
  version = 1,
): ChapterAnchor {
  return {
    anchorId: AnchorId.make(anchorId),
    conversationId: CONV_ID,
    bindingId: BINDING_A,
    threadId: THREAD_A,
    turnItemId: turnItemId ? TurnItemId.make(turnItemId) : null,
    kind,
    title,
    projectId: PROJECT_A,
    displayOrder: NonNegativeInt.make(displayOrder),
    anchoredAt: ISO_BASE,
    metadata: {},
    deletedAt: null,
    version: EntityVersion.make(version),
    createdAt: ISO_BASE,
    updatedAt: ISO_BASE,
  };
}

const FORK_ANCHOR: ForkAnchorL1 = {
  anchorId: AnchorId.make("anchor-fork-1"),
  conversationId: CONV_ID,
  bindingId: BINDING_A,
  threadId: THREAD_A,
  turnItemId: TurnItemId.make("turn-11"),
  kind: "fork_cut_point",
  title: "Explore CRDT sync",
  projectId: PROJECT_A,
  displayOrder: NonNegativeInt.make(11),
  anchoredAt: ISO_BASE,
  forkConversationId: FORK_CONV_ID,
  forkBindingId: BindingId.make("bind-fork"),
  forkThreadId: ThreadId.make("thread-fork"),
  botId: BOT_ID,
  forkProjectId: PROJECT_A,
  originCutRunId: RunId.make("run-1"),
  mode: "native_fork",
  status: "active",
};

const WORKER_ANCHOR: WorkerDispatchAnchorL1 = {
  anchorId: AnchorId.make("anchor-worker-1"),
  conversationId: CONV_ID,
  bindingId: BINDING_A,
  threadId: THREAD_A,
  turnItemId: TurnItemId.make("turn-12"),
  kind: "worker_dispatch",
  title: "Worker: run migration",
  projectId: PROJECT_A,
  displayOrder: NonNegativeInt.make(12),
  anchoredAt: ISO_BASE,
  workItemId: WorkItemId.make("work-1"),
  responsibleBotId: BOT_ID,
  workStatus: "running",
  waitingReason: null,
};

const BUCKETS: readonly TimelineRulerBucket[] = [
  {
    bucketIndex: NonNegativeInt.make(0),
    startOffset: 0,
    endOffset: 0.49,
    startDisplayOrder: NonNegativeInt.make(0),
    endDisplayOrder: NonNegativeInt.make(9),
    turnCount: PositiveInt.make(10),
    representativeAnchorId: AnchorId.make("anchor-ch-early"),
    representativeBindingId: BINDING_A,
    representativeThreadId: THREAD_A,
    representativeTurnItemId: TurnItemId.make("turn-0"),
    projectIds: [PROJECT_A],
  },
  {
    bucketIndex: NonNegativeInt.make(1),
    startOffset: 0.5,
    endOffset: 1,
    startDisplayOrder: NonNegativeInt.make(10),
    endDisplayOrder: NonNegativeInt.make(15),
    turnCount: PositiveInt.make(6),
    representativeAnchorId: null,
    representativeBindingId: BINDING_A,
    representativeThreadId: THREAD_A,
    representativeTurnItemId: TurnItemId.make("turn-10"),
    projectIds: [PROJECT_A],
  },
];

describe("projectConversationBranchHistory", () => {
  it("locates compaction by order on the preceding turn", () => {
    const projection = projectConversationBranchHistory({
      conversationId: CONV_ID,
      ruler: null,
      loadedItems: [
        makeMessage(1, "start", "user", "First"),
        {
          ...makeMessage(2, "compact", "assistant", "Compacted context"),
          item: {
            ...makeBaseItem(2, "compact"),
            type: "compaction",
            driver: null,
            beforeTokenCount: 1500,
            afterTokenCount: 0,
            summary: "Compacted context",
          },
        },
      ],
    });
    expect(projection.turns[0]?.landmark).toEqual({ kind: "segment", label: "Compacted context" });
  });
  it("attaches a chapter to the matching binding when message ids repeat", () => {
    const mark = {
      ...makeChapterAnchor("second", "user_mark", "Second", 5, "same"),
      bindingId: BINDING_B,
    };
    const projection = projectConversationBranchHistory({
      conversationId: CONV_ID,
      ruler: null,
      loadedItems: [
        makeMessage(2, "same", "user", "First"),
        makeMessage(5, "same", "user", "Second", BINDING_B),
      ],
      chapterAnchors: [mark],
    });
    expect(projection.turns.find((turn) => turn.landmark?.label === "Second")?.id).toBe(
      `turn:${BINDING_B}:same`,
    );
  });
  it("does not restore a removed mark from an older ruler or anchored window", () => {
    const mark = makeChapterAnchor("anchor-ch-early", "user_mark", "Earlier", 5, "turn-10");
    const loadedItems = [makeMessage(10, "turn-10", "user", "Hello")];
    const projection = projectConversationBranchHistory({
      conversationId: CONV_ID,
      loadedItems,
      projectionState: emptyDomainProjectionState,
      ruler: {
        conversationId: CONV_ID,
        snapshotVersion: NonNegativeInt.make(2),
        totalVisibleTurns: NonNegativeInt.make(16),
        buckets: BUCKETS,
        anchors: [mark],
      },
    });
    expect(projection.chapterAnchors).toEqual([]);
    const onJumpToTurnItem = vi.fn();
    dispatchHistoryRailSelection({ id: "bucket:0:turn-0" }, projection, {
      onJumpToTurnItem,
      onJumpToAnchor: vi.fn(),
    });
    expect(onJumpToTurnItem).toHaveBeenCalledWith(
      expect.objectContaining({ bindingId: BINDING_A, turnItemId: "turn-0" }),
      expect.objectContaining({ kind: "ruler_bucket", anchorId: null }),
    );
    const window = { ...emptyTimeline, items: loadedItems, anchors: [mark] };
    expect(resolveWindowChapters(window, [])).toEqual([]);
    expect(resolveWindowChapters(window, [{ ...mark, title: "New title" }])).toMatchObject([
      { title: "New title", displayOrder: 10 },
    ]);
    expect(resolveWindowChapters(window, [{ ...mark, bindingId: BINDING_B }])).toEqual([]);
  });

  it("navigates user messages without dots for Bot replies or worker items", () => {
    const ruler: TimelineRulerResponse = {
      conversationId: CONV_ID,
      snapshotVersion: NonNegativeInt.make(2),
      totalVisibleTurns: NonNegativeInt.make(16),
      buckets: BUCKETS,
      anchors: [WORKER_ANCHOR],
    };
    const projection = projectConversationBranchHistory({
      conversationId: CONV_ID,
      ruler,
      loadedItems: [
        makeMessage(10, "turn-10", "user", "Hi"),
        makeSubagent(11, "turn-worker-sub"),
        makeMessage(12, "turn-12", "assistant", "I will check."),
        makeMessage(13, "turn-13", "assistant", "Here is the result."),
        makeMessage(14, "turn-14", "user", "Thank you"),
        makeMessage(15, "turn-15", "assistant", "You are welcome."),
      ],
    });

    expect(projection.turns.some((turn) => turn.id.includes("worker"))).toBe(false);
    expect(projection.turns.some((turn) => turn.markdown.includes("Worker:"))).toBe(false);
    expect(resolveVisibleRailRangeForDisplayOrder(projection, { start: 11, end: 13 })).toEqual({
      start: 1,
      end: 1,
    });
    expect(projection.chapterAnchors).toHaveLength(0);
    expect(projection.forkAnchors).toHaveLength(0);
    expect(projection.turns.map((turn) => turn.id)).toEqual([
      "bucket:0:turn-0",
      "turn:bind-a:turn-10",
      "turn:bind-a:turn-14",
    ]);
  });

  it("projects fork cut points as curved branch nodes and dispatches fork switch on selection", () => {
    const ruler: TimelineRulerResponse = {
      conversationId: CONV_ID,
      snapshotVersion: NonNegativeInt.make(3),
      totalVisibleTurns: NonNegativeInt.make(16),
      buckets: BUCKETS,
      anchors: [FORK_ANCHOR, WORKER_ANCHOR],
    };
    const projection = projectConversationBranchHistory({
      conversationId: CONV_ID,
      ruler,
      loadedItems: [
        makeMessage(10, "turn-10", "user", "Should we use CRDTs?"),
        makeMessage(11, "turn-11", "assistant", "Let us compare CRDT and OT."),
        makeMessage(12, "turn-12", "user", "Keep the main thread focused."),
      ],
      assistantAuthorLabel: "Mira",
    });

    const forkTurn = projection.turns.find((turn) => turn.branchId === FORK_CONV_ID);
    expect(forkTurn).toBeDefined();
    expect(forkTurn?.parentId).toBe("turn:bind-a:turn-11");
    expect(forkTurn?.branchLabel).toBe("Explore CRDT sync");

    const layout = resolveBranchRailLayout({
      turns: projection.turns,
      activeBranchId: CONV_ID,
      metrics: { laneGap: 15, insetX: 12, insetY: 40 },
    });
    expect(layout.edges.filter((edge) => edge.fork)).toHaveLength(1);

    const onSwitchForkLayer = vi.fn();
    const onJumpToTurnItem = vi.fn();
    dispatchHistoryRailSelection(forkTurn!, projection, { onSwitchForkLayer, onJumpToTurnItem });
    expect(onSwitchForkLayer).toHaveBeenCalledWith(FORK_CONV_ID, FORK_ANCHOR);
    expect(onJumpToTurnItem).not.toHaveBeenCalled();
  });

  it("shows a newly published Fork on its exact loaded cut without refreshing or duplicating the ruler", () => {
    const cut = makeMessage(11, "turn-11", "assistant", "Choose a design");
    const origin = {
      conversationId: CONV_ID,
      kind: "main",
      botId: BOT_ID,
      version: EntityVersion.make(1),
      createdAt: ISO_BASE,
      updatedAt: ISO_BASE,
    } as const;
    const child: ForkProjection = {
      forkConversationId: FORK_CONV_ID,
      botId: BOT_ID,
      originConversationId: CONV_ID,
      originBindingId: cut.bindingId,
      originThreadId: cut.threadId,
      originCutRunId: cut.runId,
      originTurnItemId: cut.turnItemId,
      originDisplayOrder: cut.displayOrder,
      title: "Explore an alternate design",
      mode: "native_fork",
      projectId: PROJECT_A,
      bindingId: FORK_ANCHOR.forkBindingId,
      threadId: FORK_ANCHOR.forkThreadId,
      modelOverride: null,
      handoffId: null,
      status: "pending_native_fork",
      failureReason: null,
      version: origin.version,
      createdAt: ISO_BASE,
      updatedAt: ISO_BASE,
    };
    const state = {
      ...emptyDomainProjectionState,
      conversations: {
        [CONV_ID]: origin,
        [FORK_CONV_ID]: { ...origin, conversationId: FORK_CONV_ID, kind: "fork" as const },
      },
      bindings: {
        [cut.bindingId]: {
          bindingId: cut.bindingId,
          conversationId: CONV_ID,
          botId: BOT_ID,
          kind: "bot_main",
          projectId: cut.projectId,
          threadId: cut.threadId,
          generation: cut.bindingGeneration,
          status: "valid",
          invalidationReason: null,
          version: origin.version,
          createdAt: ISO_BASE,
          updatedAt: ISO_BASE,
        } as const,
      },
      forks: { [FORK_CONV_ID]: child },
    };
    const input = {
      conversationId: CONV_ID,
      ruler: null,
      loadedItems: [cut],
      projectionState: state,
    };
    const projection = projectConversationBranchHistory(input);
    const node = projection.turns.find(({ branchId }) => branchId === FORK_CONV_ID)!;
    expect(node.parentId).toBe("turn:bind-a:turn-11");
    const open = vi.fn();
    dispatchHistoryRailSelection(node, projection, { onSwitchForkLayer: open });
    expect(open).toHaveBeenCalledExactlyOnceWith(
      FORK_CONV_ID,
      expect.objectContaining({
        anchorId: `fork-cut:${FORK_CONV_ID}`,
        turnItemId: cut.turnItemId,
      }),
    );
    // Pi's canonical fork coordinate is its final checkpoint, not the
    // earlier assistant reply the user picked in the rail.
    const checkpointId = TurnItemId.make("fork-checkpoint");
    const checkpoint: TimelineWindowItem = {
      ...cut,
      displayOrder: NonNegativeInt.make(cut.displayOrder + 1),
      turnItemId: checkpointId,
      messageId: null,
      item: {
        ...makeBaseItem(cut.displayOrder + 1, checkpointId),
        type: "checkpoint",
        checkpointId: CheckpointId.make("test-checkpoint"),
        scopeId: CheckpointScopeId.make("test-checkpoint-scope"),
        files: [],
      },
    };
    const forkAfterCheckpoint = projectConversationBranchHistory({
      ...input,
      loadedItems: [cut, checkpoint],
      projectionState: {
        ...state,
        forks: {
          [FORK_CONV_ID]: {
            ...child,
            originTurnItemId: checkpointId,
            originDisplayOrder: checkpoint.displayOrder,
          },
        },
      },
    });
    expect(forkAfterCheckpoint.forkAnchors).toEqual([
      expect.objectContaining({ turnItemId: checkpointId, displayOrder: checkpoint.displayOrder }),
    ]);
    expect(
      forkAfterCheckpoint.turns.find(({ branchId }) => branchId === FORK_CONV_ID)?.parentId,
    ).toBe(node.parentId);

    const canonical = { ...FORK_ANCHOR, title: "Authoritative title" };
    expect(
      projectConversationBranchHistory({
        ...input,
        ruler: {
          conversationId: CONV_ID,
          snapshotVersion: NonNegativeInt.make(2),
          totalVisibleTurns: NonNegativeInt.make(16),
          buckets: BUCKETS,
          anchors: [canonical],
        },
      }).forkAnchors,
    ).toEqual([canonical]);

    const wrongScope = ConversationId.make("other-origin");
    const notReady = (name: string, loadedItem: TimelineWindowItem, fork = child) => {
      expect(
        projectConversationBranchHistory({
          ...input,
          loadedItems: [loadedItem],
          projectionState: { ...state, forks: { [FORK_CONV_ID]: fork } },
        }).forkAnchors,
        name,
      ).toHaveLength(0);
    };
    notReady("foreign origin", cut, { ...child, originConversationId: wrongScope });
    notReady("foreign row", { ...cut, conversationId: wrongScope });
    notReady("wrong binding", { ...cut, bindingId: BINDING_B });
    notReady("wrong thread", { ...cut, threadId: ThreadId.make("other-thread") });
    notReady("pending cut", {
      ...cut,
      item: { ...cut.item, status: "running", completedAt: null },
    });
    notReady("missing precise cut", cut, { ...child, originTurnItemId: null });
  });

  it("projects chapter marks, project switches, date boundaries, and segments as landmarks", () => {
    const userChapter = makeChapterAnchor(
      "anchor-u",
      "user_mark",
      "Architecture lock",
      10,
      "turn-10",
    );
    const projectSwitch = makeChapterAnchor(
      "anchor-p",
      "project_switch",
      "Switched to Notes",
      11,
      "turn-11",
    );
    const dateBoundary = makeChapterAnchor("anchor-d", "date_boundary", "Nov 30", 12, "turn-12");

    const projection = projectConversationBranchHistory({
      conversationId: CONV_ID,
      ruler: null,
      loadedItems: [
        makeMessage(10, "turn-10", "user", "One"),
        makeMessage(11, "turn-11", "assistant", "Two"),
        makeMessage(12, "turn-12", "user", "Three", BINDING_B),
      ],
      projectionState: {
        ...emptyDomainProjectionState,
        chapterAnchors: {
          [userChapter.anchorId]: userChapter,
          [projectSwitch.anchorId]: projectSwitch,
          [dateBoundary.anchorId]: dateBoundary,
        },
      },
    });

    expect(projection.turns[0]?.landmark).toEqual({ kind: "chapter", label: "Architecture lock" });
    expect(projection.turns[1]?.landmark).toEqual({ kind: "segment", label: "Switched to Notes" });
    expect(projection.turns[2]?.landmark).toEqual({ kind: "segment", label: "Nov 30" });
    expect(resolveVisibleRailRangeForDisplayOrder(projection, { start: 11, end: 12 })).toEqual({
      start: 1,
      end: 2,
    });
  });

  it("maps ruler offsets to windowAround anchor and turnItem requests", () => {
    const ruler: TimelineRulerResponse = {
      conversationId: CONV_ID,
      snapshotVersion: NonNegativeInt.make(1),
      totalVisibleTurns: NonNegativeInt.make(16),
      buckets: BUCKETS,
      anchors: [],
    };

    expect(
      resolveRulerTargetAtOffset(ruler, 0.2, { beforeCount: 15, afterCount: 15 })?.request,
    ).toEqual({
      conversationId: CONV_ID,
      anchorId: AnchorId.make("anchor-ch-early"),
      beforeCount: 15,
      afterCount: 15,
    });
    expect(
      resolveRulerTargetAtOffset(ruler, 0.85, { beforeCount: 10, afterCount: 20 })?.request,
    ).toEqual({
      conversationId: CONV_ID,
      bindingId: BINDING_A,
      turnItemId: TurnItemId.make("turn-10"),
      beforeCount: 10,
      afterCount: 20,
    });
  });
});

describe("chapter titles and command envelopes", () => {
  it("builds deterministic local short date + truncated first sentence titles without models", () => {
    const title = buildDefaultChapterTitle(
      ISO_BASE,
      "## Let's finalize the **indexing** strategy. We can defer caching until later.",
      { locale: "en-US", timeZone: "UTC" },
    );
    expect(title).toBe("Nov 30 · Let's finalize the indexing strategy.");

    const longTitle = buildDefaultChapterTitle(
      ISO_BASE,
      "This is a deliberately verbose opening sentence that exceeds forty eight characters easily.",
      { locale: "en-US", timeZone: "UTC", maxChars: 36 },
    );
    expect(longTitle.startsWith("Nov 30 · ")).toBe(true);
    expect(longTitle.endsWith("…")).toBe(true);
    expect(longTitle.length).toBeLessThanOrEqual("Nov 30 · ".length + 36);
    expect(buildDefaultChapterTitle(ISO_BASE, "   ", { locale: "en-US", timeZone: "UTC" })).toBe(
      "Nov 30",
    );
  });

  it("enforces renamable and deletable guards with expectedVersion on chapter commands", () => {
    const userMark = makeChapterAnchor("anchor-u1", "user_mark", "Milestone", 4, null, 3);
    const projectSwitch = makeChapterAnchor(
      "anchor-p1",
      "project_switch",
      "Project Notes",
      6,
      null,
      2,
    );
    const compactionHint = makeChapterAnchor(
      "anchor-c1",
      "compaction_hint",
      "Compacted",
      8,
      null,
      5,
    );

    expect(resolveChapterAnchorActions(userMark)).toEqual({ canRename: true, canDelete: true });
    expect(resolveChapterAnchorActions(projectSwitch)).toEqual({
      canRename: true,
      canDelete: false,
    });
    expect(resolveChapterAnchorActions(compactionHint)).toEqual({
      canRename: false,
      canDelete: false,
    });

    expect(
      createChapterMarkCommand({
        requestId: "req-create-1",
        conversationId: CONV_ID,
        bindingId: BINDING_A,
        turnItemId: TurnItemId.make("turn-10"),
        title: "   ",
        anchoredAtIso: ISO_BASE,
        excerptText: "First sentence here. Second sentence omitted.",
        locale: "en-US",
        timeZone: "UTC",
      }),
    ).toMatchObject({
      requestId: "req-create-1",
      command: ChapterCreateMarkCommand,
      payload: {
        conversationId: CONV_ID,
        bindingId: BINDING_A,
        turnItemId: TurnItemId.make("turn-10"),
        title: "Nov 30 · First sentence here.",
      },
    });

    expect(
      renameChapterMarkCommand({ requestId: "req-r1", anchor: userMark, title: "  Updated  " }),
    ).toMatchObject({
      requestId: "req-r1",
      command: ChapterRenameMarkCommand,
      payload: {
        anchorId: userMark.anchorId,
        title: "Updated",
        expectedVersion: EntityVersion.make(3),
      },
    });
    expect(
      renameChapterMarkCommand({ requestId: "req-r2", anchor: compactionHint, title: "No" }),
    ).toBeNull();

    expect(deleteChapterMarkCommand({ requestId: "req-d1", anchor: userMark })).toMatchObject({
      requestId: "req-d1",
      command: ChapterDeleteMarkCommand,
      payload: { anchorId: userMark.anchorId, expectedVersion: EntityVersion.make(3) },
    });
    expect(deleteChapterMarkCommand({ requestId: "req-d2", anchor: projectSwitch })).toBeNull();
    expect(deleteChapterMarkCommand({ requestId: "req-d3", anchor: compactionHint })).toBeNull();
  });
});
