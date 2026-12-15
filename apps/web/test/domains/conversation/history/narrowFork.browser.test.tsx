import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  ConversationId,
  EntityVersion,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { MessageActionHost } from "~/domains/conversation/history/SelectedMessageActions";
import { ConversationBranchHistory } from "~/domains/conversation/history/ConversationBranchHistory";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import "~/domains/conversation/timeline/timeline.css";
import "~/index.css";

import { render } from "../../../render";

const CONV_ID = ConversationId.make("conv-main");
const BINDING_ID = BindingId.make("bind-main");
const THREAD_ID = ThreadId.make("thread-main");
const PROJECT_ID = ProjectId.make("project-main");
const DT = DateTime.makeUnsafe("2026-11-26T00:00:00.000Z");
const ISO_TIME = "2026-11-26T00:00:00.000Z";

function message(turnId: string, text: string, role: "user" | "assistant"): TimelineWindowItem {
  return {
    displayOrder: NonNegativeInt.make(4),
    conversationId: CONV_ID,
    bindingId: BINDING_ID,
    bindingGeneration: PositiveInt.make(1),
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    turnItemId: TurnItemId.make(turnId),
    runId: RunId.make(turnId),
    messageId: MessageId.make(turnId),
    item: {
      id: TurnItemId.make(turnId),
      threadId: THREAD_ID,
      runId: RunId.make(turnId),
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
      messageId: MessageId.make(turnId),
      text,
      ...(role === "user"
        ? ({
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            freshContext: false,
            inputIntent: "turn_start",
            attachments: [],
          } as const)
        : ({ type: "assistant_message", streaming: false } as const)),
    },
    textPreview: text,
    createdAt: ISO_TIME,
  };
}

const earlier = message("turn-earlier", "Start the branch here.", "assistant");
const later = {
  ...message("turn-later", "This turn comes after.", "user"),
  displayOrder: NonNegativeInt.make(5),
  bindingId: BindingId.make("bind-next"),
};

type Target = { bindingId: string; turnItemId: string | null };

function HistoryFixture({
  width,
  onFork,
  onChapter,
}: {
  readonly width: number;
  readonly onFork: (target: Target) => void;
  readonly onChapter: (target: Target) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<TimelineWindowItem | null>(null);
  return (
    <div ref={hostRef} style={{ width, height: 520 }} data-exodus-shell="">
      <MessageActionHost>
        {[earlier, later].map((item) => (
          <TimelineRow
            key={item.turnItemId}
            row={{ kind: "item", key: item.turnItemId, item }}
            environmentId={null}
            onOpenAnchor={() => undefined}
            selectedCommittedTurn={selected}
          />
        ))}
        <ConversationBranchHistory
          conversationId={CONV_ID}
          ruler={null}
          loadedItems={[earlier, later]}
          timelineRef={hostRef}
          selectedTurn={selected}
          onSelectCommittedTurn={setSelected}
          onForkFromHere={({ bindingId, turnItemId }) => onFork({ bindingId, turnItemId })}
          onChapterCommand={(envelope) => {
            if (envelope.command === "chapter.createMark") onChapter(envelope.payload);
          }}
        />
      </MessageActionHost>
    </div>
  );
}

it.each([559, 561])(
  "selects the second committed turn without per-message controls at %ipx",
  async (width) => {
    const fork = vi.fn<(target: Target) => void>();
    const chapter = vi.fn<(target: Target) => void>();
    await using screen = await render(
      <HistoryFixture width={width} onFork={fork} onChapter={chapter} />,
    );
    const articles = Array.from(screen.container.querySelectorAll("article"));
    expect(articles).toHaveLength(2);
    const heights = articles.map((article) => article.getBoundingClientRect().height);
    expect(
      screen.container.querySelector("[data-slot='conversation-timeline-message-actions']"),
    ).toBeNull();
    expect(screen.container.querySelector("article button")).toBeNull();
    const selector = screen.getByRole("button", { name: "Select turn", exact: true });
    const forkButton = screen.getByRole("button", { name: "Fork from here" });
    await expect.element(forkButton).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Chapter marks" }))
      .not.toBeInTheDocument();
    if (width < 560) {
      await expect.element(selector).toBeVisible();
      await userEvent.tab();
      await expect.element(selector).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect
        .element(page.getByRole("button", { name: /Assistant: Start the branch here/ }))
        .toBeVisible();
      const second = page.getByRole("button", { name: /You: This turn comes after/ });
      await expect.element(second).toBeVisible();
      await userEvent.click(second);
    } else {
      await expect
        .element(screen.getByRole("button", { name: /Start the branch here/ }))
        .not.toBeInTheDocument();
      const second = screen.getByRole("button", { name: /This turn comes after/ });
      await expect.element(second).toBeVisible();
      await expect.element(selector).not.toBeInTheDocument();
      await userEvent.click(second);
    }
    await expect.poll(() => articles[1]!.dataset.selected).toBe("true");
    expect(getComputedStyle(articles[1]!).outlineStyle).toBe("none");
    expect(articles[0]!.dataset.selected).toBeUndefined();
    expect(articles.map((article) => article.getBoundingClientRect().height)).toEqual(heights);
    expect(forkButton.element().closest("[data-slot=selected-message-tools]")).not.toBeNull();
    expect(forkButton.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      articles[1]!.getBoundingClientRect().bottom,
    );

    const target = { bindingId: later.bindingId, turnItemId: later.turnItemId };
    await userEvent.click(forkButton);
    expect(fork).toHaveBeenCalledExactlyOnceWith(target);
    await userEvent.click(screen.getByRole("button", { name: "Chapter marks" }));
    await userEvent.type(page.getByRole("textbox", { name: "New chapter title" }), "Here");
    await userEvent.click(page.getByRole("button", { name: "Add chapter mark" }));
    expect(chapter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(target));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Close", exact: true }));
    await expect.element(forkButton).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Chapter marks" }))
      .not.toBeInTheDocument();
    await expect.poll(() => articles[1]!.dataset.selected).toBeUndefined();
  },
);

it("does not target the latest turn before the user selects one", async () => {
  const fork = vi.fn<(target: Target) => void>();
  const chapter = vi.fn<(target: Target) => void>();
  await using screen = await render(
    <HistoryFixture width={559} onFork={fork} onChapter={chapter} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Select turn", exact: true }))
    .toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Select turn" }));
  await userEvent.click(page.getByRole("button", { name: "Chapter marks" }));
  await expect
    .element(page.getByText("Select a committed turn to mark a chapter.", { exact: true }))
    .toBeVisible();
  expect(fork).not.toHaveBeenCalled();
  expect(chapter).not.toHaveBeenCalled();
});

it.each([450, 800])("reaches older marks with no loaded turns at %ipx", async (width) => {
  const anchorId = AnchorId.make("old-chapter");
  const jump = vi.fn();
  await using screen = await render(
    <div data-exodus-shell="" style={{ width, height: 520 }}>
      <ConversationBranchHistory
        conversationId={CONV_ID}
        ruler={null}
        loadedItems={[]}
        chapterAnchors={[
          {
            anchorId,
            conversationId: CONV_ID,
            bindingId: BINDING_ID,
            threadId: THREAD_ID,
            turnItemId: TurnItemId.make("old-turn"),
            kind: "user_mark",
            title: "Earlier chapter",
            projectId: PROJECT_ID,
            displayOrder: NonNegativeInt.make(1),
            anchoredAt: ISO_TIME,
            metadata: {},
            deletedAt: null,
            version: EntityVersion.make(1),
            createdAt: ISO_TIME,
            updatedAt: ISO_TIME,
          },
        ]}
        onJumpToAnchor={jump}
        onChapterCommand={vi.fn()}
      />
    </div>,
  );
  const entry = screen.getByRole("button", {
    name: width < 560 ? "Select turn" : /Earlier chapter/,
  });
  await expect.element(entry).toBeVisible();
  await userEvent.tab();
  await expect.element(entry).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("button", { name: "Rename chapter" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Delete chapter" })).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "New chapter title" }))
    .not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Earlier chapter", exact: true }));
  expect(jump).toHaveBeenLastCalledWith(
    expect.objectContaining({ anchorId }),
    expect.objectContaining({ kind: "chapter_anchor" }),
  );
});
