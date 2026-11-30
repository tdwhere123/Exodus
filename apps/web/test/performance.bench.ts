import type { TimelineAnchorL1, TimelineWindowItem } from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectId,
  RoomId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { describe, test } from "vite-plus/test";

import {
  buildTimelineRows,
  openTimelineWindow,
} from "~/domains/conversation/timeline/timelineState";
import { searchCommandPalette } from "~/shell/command-palette/commandPaletteSearch";
import type {
  CommandPaletteDataSource,
  CommandPaletteOpenResourceInput,
} from "~/shell/command-palette/commandPaletteTypes";
import {
  firstBinding,
  timelineItem,
  timelineWindow,
  turnItemBase,
} from "./domains/conversation/timeline/timeline.test-fixtures";

function toolItem(id: string, displayOrder: number, input: string): TimelineWindowItem {
  return {
    ...timelineItem(id, displayOrder),
    messageId: null,
    item: {
      ...turnItemBase(id, displayOrder),
      type: "command_execution",
      input,
      output: "Command completed",
    },
  };
}

function timelineAnchors(row: TimelineWindowItem): TimelineAnchorL1[] {
  const common = {
    conversationId: row.conversationId,
    bindingId: row.bindingId,
    threadId: row.threadId,
    turnItemId: row.turnItemId,
    displayOrder: row.displayOrder,
    projectId: row.projectId,
    anchoredAt: row.createdAt,
  };
  return [
    {
      ...common,
      anchorId: AnchorId.make(`chapter-${row.displayOrder}`),
      kind: "user_mark",
      title: "Review checkpoint",
      metadata: {},
      deletedAt: null,
      version: EntityVersion.make(1),
      createdAt: row.createdAt,
      updatedAt: row.createdAt,
    },
    {
      ...common,
      anchorId: AnchorId.make(`fork-${row.displayOrder}`),
      kind: "fork_cut_point",
      title: "Investigate follow-up",
      forkConversationId: ConversationId.make(`fork-conversation-${row.displayOrder}`),
      forkBindingId: BindingId.make(`fork-binding-${row.displayOrder}`),
      forkThreadId: ThreadId.make(`fork-thread-${row.displayOrder}`),
      botId: BotId.make("review-bot"),
      forkProjectId: row.projectId,
      originCutRunId: row.runId,
      mode: "native_fork",
      status: "active",
    },
  ];
}

const timelineItems = Array.from({ length: 300 }, (_, index) => {
  const runId = RunId.make(`review-run-${index}`);
  const firstOrder = index * 4 + 1;
  return [
    timelineItem(`request-${index}`, firstOrder, firstBinding, { type: "user_message" }),
    toolItem(`read-${index}`, firstOrder + 1, "cat README.md"),
    toolItem(`search-${index}`, firstOrder + 2, "rg timeline src"),
    timelineItem(`reply-${index}`, firstOrder + 3),
  ].map((row) => ({ ...row, runId, item: { ...row.item, runId } }));
}).flat();
const timeline = openTimelineWindow(
  timelineWindow(timelineItems, {
    anchorsInWindow: timelineItems
      .filter((row) => row.displayOrder % 120 === 0)
      .flatMap(timelineAnchors),
  }),
  "live",
);

const projectId = ProjectId.make("benchmark-project");
const workstreams = ["timeline", "workspace", "automation", "onboarding"] as const;
const paletteSource: CommandPaletteDataSource = {
  rooms: Array.from({ length: 100 }, (_, index) => ({
    roomId: RoomId.make(`room-${index}`),
    conversationId: ConversationId.make(`room-conversation-${index}`),
    name: `${workstreams[index % workstreams.length]} planning ${index}`,
    keywords: ["review"],
  })),
  openResources: Array.from({ length: 200 }, (_, index): CommandPaletteOpenResourceInput => {
    const path = `${workstreams[index % workstreams.length]}/review-${index}.md`;
    return {
      identityKey: `file:${projectId}:${path}`,
      resource: { kind: "file", projectId, path },
      title: path,
      container: "resources",
    };
  }),
};

describe("Exodus frontend performance", () => {
  test("project and group 1,200 timeline items with chapter and fork anchors", async ({
    bench,
  }) => {
    await bench("build timeline rows", () => {
      buildTimelineRows(timeline, () => undefined);
    }).run();
  });

  test("filter and rank command palette results across 100 rooms and 200 files", async ({
    bench,
  }) => {
    await bench("search command palette", () => {
      searchCommandPalette(paletteSource, "timeline review");
    }).run();
  });
});
