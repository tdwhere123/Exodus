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
import { useRef } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ConversationBranchHistory } from "~/domains/conversation/history/ConversationBranchHistory";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";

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
