// @effect-diagnostics nodeBuiltinImport:off - verifies history stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import type {
  ChapterAnchor,
  ForkAnchorL1,
  TimelineRulerResponse,
  TimelineWindowItem,
  WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  BotId,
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
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { ConversationBranchHistory } from "~/domains/conversation/history/ConversationBranchHistory";
import {
  dispatchHistoryRailSelection,
  projectConversationBranchHistory,
} from "~/domains/conversation/history/historyProjection";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const CONV_ID = ConversationId.make("conv-history");
const FORK_ID = ConversationId.make("conv-fork-1");
const BINDING_ID = BindingId.make("bind-1");
const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("proj-1");
const BOT_ID = BotId.make("bot-lin");
const ISO_TIME = "2026-11-30T10:00:00.000Z";
const DT = DateTime.makeUnsafe(ISO_TIME);

const LOADED_ITEMS: readonly TimelineWindowItem[] = [
  {
    displayOrder: NonNegativeInt.make(4),
    conversationId: CONV_ID,
    bindingId: BINDING_ID,
    bindingGeneration: PositiveInt.make(1),
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    turnItemId: TurnItemId.make("turn-4"),
    runId: RunId.make("run-4"),
    messageId: MessageId.make("msg-4"),
    item: {
      id: TurnItemId.make("turn-4"),
      threadId: THREAD_ID,
      runId: RunId.make("run-4"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: NonNegativeInt.make(4),
      status: "completed",
      title: null,
      startedAt: DT,
      completedAt: DT,
      updatedAt: DT,
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("msg-4"),
      freshContext: false,
      inputIntent: "turn_start",
      text: "Let us plan the rollout.",
      attachments: [],
    },
    textPreview: "Let us plan the rollout.",
    createdAt: ISO_TIME,
  },
  {
    displayOrder: NonNegativeInt.make(5),
    conversationId: CONV_ID,
    bindingId: BINDING_ID,
    bindingGeneration: PositiveInt.make(1),
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    turnItemId: TurnItemId.make("turn-5"),
    runId: RunId.make("run-4"),
    messageId: MessageId.make("msg-5"),
    item: {
      id: TurnItemId.make("turn-5"),
      threadId: THREAD_ID,
      runId: RunId.make("run-4"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: NonNegativeInt.make(5),
      status: "completed",
      title: null,
      startedAt: DT,
      completedAt: DT,
      updatedAt: DT,
      type: "assistant_message",
      messageId: MessageId.make("msg-5"),
      text: "Here is the staged schedule.",
      streaming: false,
    },
    textPreview: "Here is the staged schedule.",
    createdAt: ISO_TIME,
  },
];

const CHAPTER_MARK: ChapterAnchor = {
  anchorId: AnchorId.make("anchor-mark-4"),
  conversationId: CONV_ID,
  bindingId: BINDING_ID,
  threadId: THREAD_ID,
  turnItemId: TurnItemId.make("turn-4"),
  kind: "user_mark",
  title: "Rollout milestone",
  projectId: PROJECT_ID,
  displayOrder: NonNegativeInt.make(4),
  anchoredAt: ISO_TIME,
  metadata: {},
  deletedAt: null,
  version: EntityVersion.make(1),
  createdAt: ISO_TIME,
  updatedAt: ISO_TIME,
};

const FORK_ANCHOR: ForkAnchorL1 = {
  anchorId: AnchorId.make("anchor-fork-5"),
  conversationId: CONV_ID,
  bindingId: BINDING_ID,
  threadId: THREAD_ID,
  turnItemId: TurnItemId.make("turn-5"),
  kind: "fork_cut_point",
  title: "Alternative rollout",
  projectId: PROJECT_ID,
  displayOrder: NonNegativeInt.make(5),
  anchoredAt: ISO_TIME,
  forkConversationId: FORK_ID,
  forkBindingId: BindingId.make("bind-fork"),
  forkThreadId: ThreadId.make("thread-fork"),
  botId: BOT_ID,
  forkProjectId: PROJECT_ID,
  originCutRunId: RunId.make("run-4"),
  mode: "native_fork",
  status: "active",
};

const WORKER_ANCHOR: WorkerDispatchAnchorL1 = {
  anchorId: AnchorId.make("anchor-worker-5"),
  conversationId: CONV_ID,
  bindingId: BINDING_ID,
  threadId: THREAD_ID,
  turnItemId: TurnItemId.make("turn-5"),
  kind: "worker_dispatch",
  title: "Worker: verify checksums",
  projectId: PROJECT_ID,
  displayOrder: NonNegativeInt.make(5),
  anchoredAt: ISO_TIME,
  workItemId: WorkItemId.make("work-5"),
  responsibleBotId: BOT_ID,
  workStatus: "completed",
  waitingReason: null,
};

const RULER: TimelineRulerResponse = {
  conversationId: CONV_ID,
  snapshotVersion: NonNegativeInt.make(1),
  totalVisibleTurns: NonNegativeInt.make(6),
  buckets: [
    {
      bucketIndex: NonNegativeInt.make(0),
      startOffset: 0,
      endOffset: 0.5,
      startDisplayOrder: NonNegativeInt.make(0),
      endDisplayOrder: NonNegativeInt.make(3),
      turnCount: PositiveInt.make(4),
      representativeAnchorId: AnchorId.make("anchor-early"),
      representativeBindingId: BINDING_ID,
      representativeThreadId: THREAD_ID,
      representativeTurnItemId: TurnItemId.make("turn-0"),
      projectIds: [PROJECT_ID],
    },
  ],
  anchors: [CHAPTER_MARK, FORK_ANCHOR, WORKER_ANCHOR],
};

let timestampFormat = "locale";
vi.mock("~/environments/settings/clientSettings", () => ({
  useClientSettings: (select: (settings: { timestampFormat: string }) => unknown) =>
    select({ timestampFormat }),
}));

describe("ConversationBranchHistory", () => {
  it("renders the selected clock format in turn labels", () => {
    for (const format of ["12-hour", "24-hour", "locale"]) {
      timestampFormat = format;
      const html = render(
        <ConversationBranchHistory
          conversationId={CONV_ID}
          ruler={RULER}
          loadedItems={LOADED_ITEMS}
        />,
      );
      const expected = new Intl.DateTimeFormat("en", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: format !== "24-hour",
      }).format(new Date(ISO_TIME));
      expect(html).toContain(expected);
    }
  });
  it("renders SmartBranchRail with chapter ticks, fork curves, and excludes worker anchors", () => {
    const html = render(
      <ConversationBranchHistory
        conversationId={CONV_ID}
        ruler={RULER}
        loadedItems={LOADED_ITEMS}
        selectedTurn={LOADED_ITEMS[1]!}
        onForkFromHere={() => {}}
        onChapterCommand={() => {}}
      />,
    );

    expect(html).toContain('data-slot="smart-branch-rail"');
    expect(html).toContain('data-branch-landmark="chapter"');
    expect(html).toContain('aria-description="Rollout milestone"');
    expect(html).toContain('data-fork="true"');
    expect(html).toContain("Chapter marks");
    expect(html).toContain('data-slot="history-fork-trigger"');
    expect(html).not.toContain('data-slot="history-search-trigger"');
    expect(html).not.toContain("Worker: verify checksums");
    expect(html).not.toContain('data-slot="history-back-to-latest"');
    expect(html).not.toMatch(/\stitle="/);
  });

  it("keeps existing chapters on the rail without reserving an idle actions row", () => {
    const html = render(
      <ConversationBranchHistory
        conversationId={CONV_ID}
        ruler={RULER}
        loadedItems={LOADED_ITEMS}
        onChapterCommand={() => {}}
        onForkFromHere={() => {}}
      />,
    );
    expect(html).toContain('data-branch-landmark="chapter"');
    expect(html).not.toContain('data-slot="history-rail-actions"');
    expect(html).not.toContain("Chapter marks");
  });

  it("suppresses rail action icons when the timeline is empty so empty states stay quiet", () => {
    const emptyHtml = render(
      <ConversationBranchHistory
        conversationId={CONV_ID}
        ruler={null}
        loadedItems={[]}
        onChapterCommand={() => {}}
      />,
    );

    expect(emptyHtml).not.toContain('data-slot="history-rail-actions"');
    expect(emptyHtml).not.toContain('data-slot="history-search-trigger"');
    expect(emptyHtml).not.toContain("Chapter marks");
  });

  it("defers return-to-latest to the unified timeline pill without duplicating history-back-to-latest", () => {
    const html = render(
      <ConversationBranchHistory
        conversationId={CONV_ID}
        ruler={RULER}
        loadedItems={LOADED_ITEMS}
      />,
    );

    expect(html).not.toContain('data-slot="history-back-to-latest"');
  });

  it("routes rail clicks to anchor jump, turnItem jump, or Fork layer switch", () => {
    const projection = projectConversationBranchHistory({
      conversationId: CONV_ID,
      ruler: RULER,
      loadedItems: LOADED_ITEMS,
    });

    const onJumpToAnchor = vi.fn();
    const onJumpToTurnItem = vi.fn();
    const onSwitchForkLayer = vi.fn();

    const bucketTurn = projection.turns.find((turn) => turn.id.startsWith("bucket:"))!;
    dispatchHistoryRailSelection(bucketTurn, projection, {
      onJumpToAnchor,
      onJumpToTurnItem,
      onSwitchForkLayer,
    });
    expect(onJumpToAnchor).toHaveBeenCalledTimes(1);
    expect(onJumpToAnchor.mock.calls[0]?.[0]).toEqual({
      conversationId: CONV_ID,
      anchorId: AnchorId.make("anchor-early"),
    });

    const loadedTurn = projection.turns.find((turn) => turn.id === "turn:bind-1:turn-4")!;
    dispatchHistoryRailSelection(loadedTurn, projection, {
      onJumpToAnchor,
      onJumpToTurnItem,
      onSwitchForkLayer,
    });
    expect(onJumpToTurnItem).toHaveBeenCalledTimes(1);
    expect(onJumpToTurnItem.mock.calls[0]?.[0]).toEqual({
      conversationId: CONV_ID,
      bindingId: BINDING_ID,
      turnItemId: TurnItemId.make("turn-4"),
    });

    const forkTurn = projection.turns.find((turn) => turn.branchId === FORK_ID)!;
    dispatchHistoryRailSelection(forkTurn, projection, {
      onJumpToAnchor,
      onJumpToTurnItem,
      onSwitchForkLayer,
    });
    expect(onSwitchForkLayer).toHaveBeenCalledTimes(1);
    expect(onSwitchForkLayer).toHaveBeenCalledWith(FORK_ID, FORK_ANCHOR);
  });

  it("uses only semantic --ex-* tokens in history.css with zero hardcoded color literals", () => {
    const css = NodeFS.readFileSync(
      new URL("../../../../src/domains/conversation/history/history.css", import.meta.url),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\(/i);
    expect(css).toContain("--ex-");
  });
});
