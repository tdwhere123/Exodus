import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import {
  BindingId,
  ConversationId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { GTProvider, initializeGT } from "gt-react";
import { useRef, useState } from "react";
import { expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";

import { ConversationBranchHistory } from "~/domains/conversation/history/ConversationBranchHistory";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import "~/domains/conversation/timeline/timeline.css";

import { render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const CONV_ID = ConversationId.make("conv-main");
const BINDING_ID = BindingId.make("bind-main");
const THREAD_ID = ThreadId.make("thread-main");
const PROJECT_ID = ProjectId.make("project-main");
const DT = DateTime.makeUnsafe("2026-11-26T00:00:00.000Z");
const ISO_TIME = "2026-11-26T00:00:00.000Z";

function message(turnId: string, text: string): TimelineWindowItem {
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
      type: "assistant_message",
      messageId: MessageId.make(turnId),
      text,
      streaming: false,
    },
    textPreview: text,
    createdAt: ISO_TIME,
  };
}

const earlier = message("turn-earlier", "Start the branch here.");
const later = message("turn-later", "This turn comes after.");

function NarrowHistory({
  onFork,
  onChapter,
  selected = earlier,
}: {
  readonly onFork: (turnId: string) => void;
  readonly onChapter: (turnId: string | null) => void;
  readonly selected?: TimelineWindowItem | null;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div ref={hostRef} style={{ width: 400 }}>
        {selected ? (
          <TimelineRow
            row={{ kind: "item", key: selected.turnItemId, item: selected }}
            environmentId={null}
            onOpenAnchor={() => undefined}
            onSelectCommittedTurn={() => undefined}
            selectedCommittedTurn={selected}
          />
        ) : null}
        <ConversationBranchHistory
          conversationId={CONV_ID}
          ruler={null}
          loadedItems={[earlier, later]}
          isViewingHistory={false}
          hostRef={hostRef}
          selectedTurn={selected}
          onForkFromHere={(item) => onFork(item.turnItemId)}
          onChapterCommand={(envelope) => {
            const record = envelope as {
              readonly turnItemId?: string | null;
              readonly payload?: { readonly turnItemId?: string | null };
            };
            onChapter(record.payload?.turnItemId ?? record.turnItemId ?? null);
          }}
        />
      </div>
    </GTProvider>
  );
}

it("forks and chapters the selected committed turn from a narrow conversation", async () => {
  let forked: string | null = null;
  let marked: string | null = null;
  await using screen = await render(
    <NarrowHistory
      onFork={(turnId) => (forked = turnId)}
      onChapter={(turnId) => (marked = turnId)}
    />,
  );
  await expect
    .poll(() => document.querySelector("[data-slot='history-fork-trigger'][data-narrow='']"))
    .toBeTruthy();
  await expect
    .poll(() => document.querySelector("[data-slot='chapter-popover-trigger'][data-narrow='']"))
    .toBeTruthy();
  await expect
    .poll(
      () =>
        document.querySelector("[data-slot='history-action-target'][data-narrow='']")?.textContent,
    )
    .toBe("Start the branch here.");
  expect(screen.container.querySelector("[data-selected='true']")).not.toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Fork from here" }));
  expect(forked).toBe(TurnItemId.make("turn-earlier"));
  await userEvent.click(screen.getByRole("button", { name: "Chapter marks" }));
  await userEvent.type(screen.getByRole("textbox", { name: "New chapter title" }), "Here");
  await userEvent.click(screen.getByRole("button", { name: "Add chapter mark" }));
  expect(marked).toBe(TurnItemId.make("turn-earlier"));
});

function KeyboardNarrow({
  onFork,
  onChapter,
}: {
  readonly onFork: (turnId: string) => void;
  readonly onChapter: (turnId: string | null) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<TimelineWindowItem | null>(null);
  const turn = (item: TimelineWindowItem) => (
    <TimelineRow
      row={{ kind: "item", key: item.turnItemId, item }}
      environmentId={null}
      onOpenAnchor={() => undefined}
      onSelectCommittedTurn={setSelected}
      selectedCommittedTurn={selected}
    />
  );
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div ref={hostRef} style={{ width: 400 }}>
        {turn(earlier)}
        {turn(later)}
        <ConversationBranchHistory
          conversationId={CONV_ID}
          ruler={null}
          loadedItems={[earlier, later]}
          isViewingHistory={false}
          hostRef={hostRef}
          selectedTurn={selected}
          onForkFromHere={(item) => onFork(item.turnItemId)}
          onChapterCommand={(envelope) => {
            const record = envelope as {
              readonly turnItemId?: string | null;
              readonly payload?: { readonly turnItemId?: string | null };
            };
            onChapter(record.payload?.turnItemId ?? record.turnItemId ?? null);
          }}
        />
      </div>
    </GTProvider>
  );
}

it("selects the earlier turn from the keyboard and forks and chapters that turn", async () => {
  let forked: string | null = null;
  let marked: string | null = null;
  await using screen = await render(
    <KeyboardNarrow
      onFork={(turnId) => (forked = turnId)}
      onChapter={(turnId) => (marked = turnId)}
    />,
  );
  const message = document.querySelector("[data-committed-turn]");
  expect(message?.tagName).toBe("ARTICLE");
  expect(message?.getAttribute("role")).toBeNull();
  expect(message?.hasAttribute("aria-pressed")).toBe(false);
  await userEvent.tab();
  const select = document.activeElement;
  expect(select?.getAttribute("data-slot")).toBe("timeline-message-action");
  expect(select?.textContent).toBe("Select turn");
  expect(select?.closest("article")?.textContent).toContain("Start the branch here.");
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => document.querySelector("[data-selected='true']")?.textContent ?? "")
    .toContain("Start the branch here.");
  expect(document.querySelector("[data-selected='true']")?.textContent).not.toContain(
    "This turn comes after.",
  );
  await userEvent.click(screen.getByRole("button", { name: "Fork from here" }));
  expect(forked).toBe(TurnItemId.make("turn-earlier"));
  await userEvent.click(screen.getByRole("button", { name: "Chapter marks" }));
  await userEvent.type(screen.getByRole("textbox", { name: "New chapter title" }), "Here");
  await userEvent.click(screen.getByRole("button", { name: "Add chapter mark" }));
  expect(marked).toBe(TurnItemId.make("turn-earlier"));
});

it("shows Select turn without hover and a click selects the earlier turn", async () => {
  let forked: string | null = null;
  await using screen = await render(
    <KeyboardNarrow onFork={(turnId) => (forked = turnId)} onChapter={() => undefined} />,
  );
  const actions = document.querySelector(
    "[data-slot='conversation-timeline-message-actions']",
  ) as HTMLElement | null;
  const button = actions?.querySelector(
    "[data-slot='timeline-message-action']",
  ) as HTMLButtonElement | null;
  expect(button?.textContent).toBe("Select turn");
  expect(actions).not.toBeNull();
  expect(actions!.matches(":hover")).toBe(false);
  expect(actions!.matches(":focus-within")).toBe(false);
  expect(actions!.closest("[data-selected='true']")).toBeNull();
  const visible = await commands.noHoverActionVisibility(actions!.outerHTML);
  expect(visible?.hoverNone).toBe(true);
  expect(visible?.hovered).toBe(false);
  expect(visible?.focused).toBe(false);
  expect(visible?.selected).toBe(false);
  expect(visible?.display).toBe("flex");
  expect(visible?.opacity).toBe("1");
  const message = actions?.closest("article");
  expect(message?.textContent).toContain("Start the branch here.");
  await userEvent.click(message!.querySelector("p, [data-slot='chat-markdown']") ?? message!);
  expect(document.querySelector("[data-selected='true']")).toBeNull();
  await userEvent.click(button!);
  await expect
    .poll(() => document.querySelector("[data-selected='true']")?.textContent ?? "")
    .toContain("Start the branch here.");
  await userEvent.click(screen.getByRole("button", { name: "Fork from here" }));
  expect(forked).toBe(TurnItemId.make("turn-earlier"));
});

it("selects the earlier turn with Space", async () => {
  await using screen = await render(
    <KeyboardNarrow onFork={() => undefined} onChapter={() => undefined} />,
  );
  await userEvent.tab();
  expect(document.activeElement?.textContent).toBe("Select turn");
  await userEvent.keyboard(" ");
  await expect
    .poll(() => document.querySelector("[data-selected='true']")?.textContent ?? "")
    .toContain("Start the branch here.");
  expect(screen.container.querySelectorAll("[data-selected='true']")).toHaveLength(1);
});

it("does not fork or chapter the latest turn when nothing is selected", async () => {
  let forked: string | null = null;
  let marked: string | null = null;
  await using screen = await render(
    <NarrowHistory
      selected={null}
      onFork={(turnId) => (forked = turnId)}
      onChapter={(turnId) => (marked = turnId)}
    />,
  );
  await expect
    .poll(() => document.querySelector("[data-slot='chapter-popover-trigger'][data-narrow='']"))
    .toBeTruthy();
  expect(document.querySelector("[data-slot='history-fork-trigger']")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Chapter marks" }));
  await expect
    .poll(() => document.body.textContent)
    .toContain("Select a committed turn to mark a chapter.");
  expect(screen.container.textContent ?? document.body.textContent).not.toContain(
    "This turn comes after.",
  );
  expect(forked).toBeNull();
  expect(marked).toBeNull();
});
