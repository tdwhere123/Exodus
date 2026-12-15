import { useState, useSyncExternalStore, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { useActivityRightDock } from "~/domains/work/inbox/activityRightDock";
import { RightDockCardHost } from "~/domains/work/inbox/RightDockCardHost";
import {
  ActivityColumnContext,
  createActivityColumn,
  useActivityColumn,
} from "~/space/layout/activityColumn";
import { CENTER_ACTIVITY_MIN_WIDTH_PX } from "~/space/layout/layoutSizing";
import { PopoverCreateHandle, PopoverTrigger } from "~/ui/overlays/popover";
import "~/ui/crate.css";
import "~/domains/conversation/timeline/timeline.css";
import "~/domains/interaction/composer/composer.css";
import "~/space/space.css";

import { render } from "../../../render";

function ActivityColumn({
  composerHeight,
  showComposer,
}: {
  readonly composerHeight: number;
  readonly showComposer: boolean;
}) {
  const { bindActivityColumn } = useActivityColumn();
  const { placement } = useActivityRightDock(true);
  return (
    <div
      ref={(node) => {
        bindActivityColumn(node);
      }}
      data-testid="activity-column"
      style={{ position: "relative", width: 1200, height: 760, overflow: "hidden" }}
    >
      <header data-slot="conversation-header" style={{ height: 48 }} />
      {showComposer ? (
        <div
          data-slot="conversation-timeline-composer"
          style={{ position: "absolute", right: 0, bottom: 0, left: 0, height: composerHeight }}
        />
      ) : null}
      <p data-testid="dock-height">{placement?.height ?? "closed"}</p>
    </div>
  );
}

function GrowingComposer() {
  const [composerHeight, setComposerHeight] = useState(72);
  return (
    <>
      <button type="button" onClick={() => setComposerHeight(240)}>
        Grow composer
      </button>
      <ActivityColumn composerHeight={composerHeight} showComposer />
    </>
  );
}

function BareColumn() {
  const { bindActivityColumn } = useActivityColumn();
  const { placement } = useActivityRightDock(true);
  return (
    <div
      ref={(node) => {
        bindActivityColumn(node);
      }}
      data-testid="activity-column"
      style={{ position: "relative", width: 1200, height: 760, overflow: "hidden" }}
    >
      <p data-testid="dock-height">{placement?.height ?? "closed"}</p>
    </div>
  );
}

function OpenColumn({ width }: { readonly width: number }) {
  const { bindActivityColumn, subscribeActivityColumn, readActivityDockReserve } =
    useActivityColumn();
  const { placement } = useActivityRightDock(true);
  const reserve = useSyncExternalStore(
    subscribeActivityColumn,
    readActivityDockReserve,
    () => null,
  );
  return (
    <div data-exodus-shell="">
      <div
        ref={(node) => {
          bindActivityColumn(node);
        }}
        data-ex-activity-column=""
        data-testid="activity-column"
        {...(reserve === null ? {} : { "data-right-dock": "open" })}
        style={{
          position: "relative",
          width,
          height: 760,
          overflow: "hidden",
          ...(reserve === null ? {} : ({ "--ex-right-dock-reserve": reserve } as CSSProperties)),
        }}
      >
        <div
          data-slot="conversation-timeline-stage"
          data-testid="timeline"
          style={{ boxSizing: "border-box", width: "100%", height: "100%" }}
        >
          <div data-slot="conversation-timeline-composer">
            <div data-slot="exodus-composer" data-testid="composer" style={{ height: 48 }} />
          </div>
        </div>
        <p data-testid="dock-width">{placement?.width ?? "closed"}</p>
      </div>
    </div>
  );
}

function CompanionPopover() {
  const [open, setOpen] = useState(false);
  const [handle] = useState(() => PopoverCreateHandle());
  return (
    <>
      <PopoverTrigger handle={handle}>Companion</PopoverTrigger>
      <RightDockCardHost
        activeSlot={open ? "companion" : null}
        companionContent={<button type="button">Companion action</button>}
        inboxContent={null}
        handle={handle}
        mode="popover"
        onOpenChange={setOpen}
      />
    </>
  );
}

function NarrowConversation() {
  const [open, setOpen] = useState(false);
  const { bindActivityColumn, bindActivityCardHost } = useActivityColumn();
  const dock = useActivityRightDock(open);
  return (
    <div data-exodus-shell="">
      <div
        ref={(node) => {
          bindActivityColumn(node);
        }}
        data-ex-activity-column=""
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          width: 620,
          height: 660,
        }}
      >
        <header data-slot="conversation-header">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            Companion
          </button>
        </header>
        <div
          ref={(node) => {
            bindActivityCardHost(node);
          }}
          data-testid="companion-inline-host"
          data-ex-activity-card-host=""
        />
        <main data-ex-outlet="" data-testid="chat-outlet" style={{ position: "relative" }}>
          <p>Conversation content</p>
          <div data-slot="conversation-timeline-composer">
            <input aria-label="Draft" />
          </div>
        </main>
        <RightDockCardHost
          activeSlot={open ? "companion" : null}
          onDismissDock={() => setOpen(false)}
          companionContent={<button type="button">Companion action</button>}
          inboxContent={null}
          mode="docked"
          placement={dock.placement}
          portalContainer={dock.portalContainer ?? dock.flowContainer}
        />
      </div>
    </div>
  );
}

function LateComposer() {
  const [showComposer, setShowComposer] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setShowComposer(true)}>
        Mount composer
      </button>
      <ActivityColumn composerHeight={220} showComposer={showComposer} />
    </>
  );
}

const columnBox = (container: ParentNode) => {
  const column = container.querySelector("[data-testid='activity-column']");
  if (!(column instanceof HTMLElement)) throw new Error("activity column is missing");
  return column;
};

const dockHeight = (container: ParentNode) =>
  container.querySelector("[data-testid='dock-height']")?.textContent ?? "";

const dockWidth = (container: ParentNode) =>
  container.querySelector("[data-testid='dock-width']")?.textContent ?? "";

const timelineContentWidth = (container: ParentNode) => {
  const stage = container.querySelector("[data-testid='timeline']");
  if (!(stage instanceof HTMLElement)) throw new Error("timeline is missing");
  const style = getComputedStyle(stage);
  return (
    stage.clientWidth -
    Number.parseFloat(style.paddingInlineStart) -
    Number.parseFloat(style.paddingInlineEnd)
  );
};

describe("activity right dock placement", () => {
  it("retargets the same companion popup during exit and returns focus after Escape", async () => {
    await using screen = await render(<CompanionPopover />);
    const trigger = screen.getByRole("button", { name: "Companion" });
    await trigger.click();
    const popup = document.querySelector<HTMLElement>("[data-floating-details-motion]")!;
    const button = trigger.element() as HTMLButtonElement;
    const toggle = () => flushSync(() => button.click());
    const opacityAt = (time: number) => {
      const animation = popup.getAnimations()[0]!;
      animation.pause();
      animation.currentTime = time;
      return Number(getComputedStyle(popup).opacity);
    };
    const opening = opacityAt(56);
    toggle();
    expect(opacityAt(0)).toBeCloseTo(opening, 2);
    expect(opacityAt(8)).toBeGreaterThan(opening);
    const closing = opacityAt(88);
    toggle();
    expect(document.querySelector("[data-floating-details-motion]")).toBe(popup);
    expect(opacityAt(0)).toBeCloseTo(closing, 2);
    expect(opacityAt(8)).toBeLessThan(closing);
    popup.getAnimations()[0]!.finish();
    popup.querySelector("button")!.focus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup.isConnected).toBe(false);
    await expect.element(trigger).toHaveFocus();
  });

  it("keeps the closing companion in its original portal and reverses without a second card", async () => {
    await using screen = await render(
      <ActivityColumnContext value={createActivityColumn()}>
        <NarrowConversation />
      </ActivityColumnContext>,
    );
    const opener = screen
      .getByRole("button", { name: "Companion", exact: true })
      .element() as HTMLButtonElement;
    const host = screen.getByTestId("companion-inline-host").element();
    await userEvent.click(opener);
    const card = host.querySelector<HTMLElement>('[data-slot="floating-details-dock"]')!;
    expect(card.inert).toBe(false);
    flushSync(() => opener.click());
    expect(card.inert).toBe(true);
    expect(host.contains(card)).toBe(true);
    flushSync(() => opener.click());
    expect(host.querySelectorAll('[data-slot="floating-details-dock"]')).toHaveLength(1);
    expect(host.firstElementChild).toBe(card);
    expect(card.inert).toBe(false);
    flushSync(() => opener.click());
    await expect.poll(() => host.contains(card)).toBe(false);
  });

  it("keeps the narrow companion in flow above chat and leaves the composer usable", async () => {
    await using screen = await render(
      <ActivityColumnContext value={createActivityColumn()}>
        <NarrowConversation />
      </ActivityColumnContext>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Companion", exact: true }));
    const host = screen.getByTestId("companion-inline-host");
    await expect.element(host.getByRole("button", { name: "Companion action" })).toBeVisible();
    const chat = screen.getByTestId("chat-outlet").element();
    expect(host.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      chat.getBoundingClientRect().top,
    );
    const card = host.element().querySelector('[data-slot="floating-details-card"]');
    if (!(card instanceof HTMLElement)) throw new Error("companion card is missing");
    const cardBox = card.getBoundingClientRect();
    const chatBox = chat.getBoundingClientRect();
    expect(cardBox.left - chatBox.left).toBeGreaterThanOrEqual(16);
    expect(chatBox.right - cardBox.right).toBeGreaterThanOrEqual(16);
    expect(chatBox.top - cardBox.bottom).toBeGreaterThanOrEqual(8);
    expect(chat.getBoundingClientRect().width).toBeGreaterThanOrEqual(CENTER_ACTIVITY_MIN_WIDTH_PX);
    const input = screen.getByRole("textbox", { name: "Draft" });
    await userEvent.fill(input, "still editable");
    await expect.element(input).toHaveValue("still editable");
  });

  it("enters the open card on Tab, leaves conversation Escape alone and returns to its opener", async () => {
    await using screen = await render(
      <ActivityColumnContext value={createActivityColumn()}>
        <NarrowConversation />
      </ActivityColumnContext>,
    );
    const opener = screen.getByRole("button", { name: "Companion", exact: true });
    const input = screen.getByRole("textbox", { name: "Draft" });
    const action = screen.getByRole("button", { name: "Companion action" });
    opener.element().focus();
    await userEvent.keyboard("{Enter}{Tab}");
    await expect.element(action).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(opener).toHaveFocus();
    await expect.element(opener).toHaveAttribute("aria-expanded", "false");

    await opener.click();
    await input.fill("retain this draft");
    await userEvent.keyboard("{Escape}");
    await expect.element(input).toHaveValue("retain this draft");
    await expect.element(opener).toHaveAttribute("aria-expanded", "true");
    await expect.element(input).toHaveFocus();
    await opener.click();
    await expect.element(opener).toHaveAttribute("aria-expanded", "false");
  });

  it("shrinks the open card when the composer grows and the column does not", async () => {
    await using screen = await render(
      <ActivityColumnContext value={createActivityColumn()}>
        <GrowingComposer />
      </ActivityColumnContext>,
    );
    await vi.waitFor(() => {
      expect(dockHeight(screen.container)).not.toBe("closed");
    });
    const before = Number(dockHeight(screen.container));
    const column = columnBox(screen.container);
    const width = column.clientWidth;
    const height = column.clientHeight;

    await screen.getByRole("button", { name: "Grow composer" }).click();

    await vi.waitFor(() => {
      expect(Number(dockHeight(screen.container))).toBeLessThan(before - 100);
    });
    expect(column.clientWidth).toBe(width);
    expect(column.clientHeight).toBe(height);
  });

  it("rebinds when the composer mounts after the card is open", async () => {
    await using screen = await render(
      <ActivityColumnContext value={createActivityColumn()}>
        <LateComposer />
      </ActivityColumnContext>,
    );
    await vi.waitFor(() => {
      expect(dockHeight(screen.container)).not.toBe("closed");
    });
    const before = Number(dockHeight(screen.container));
    const column = columnBox(screen.container);
    const height = column.clientHeight;

    await screen.getByRole("button", { name: "Mount composer" }).click();

    await vi.waitFor(() => {
      expect(Number(dockHeight(screen.container))).toBeLessThan(before - 100);
    });
    expect(column.clientHeight).toBe(height);
  });

  it("measures a wide column when neither the header nor the composer is mounted", async () => {
    await using screen = await render(
      <ActivityColumnContext value={createActivityColumn()}>
        <BareColumn />
      </ActivityColumnContext>,
    );
    await vi.waitFor(() => {
      expect(dockHeight(screen.container)).not.toBe("closed");
    });
    expect(Number(dockHeight(screen.container))).toBeGreaterThan(0);
  });

  it("keeps a usable timeline when the card is docked and does not reserve one when it cannot", async () => {
    await using wide = await render(
      <ActivityColumnContext value={createActivityColumn()}>
        <OpenColumn width={1200} />
      </ActivityColumnContext>,
    );
    await vi.waitFor(() => {
      expect(dockWidth(wide.container)).toBe("300");
    });
    const wideStage = wide.container.querySelector("[data-testid='timeline']");
    if (!(wideStage instanceof HTMLElement)) throw new Error("timeline is missing");
    expect(getComputedStyle(wideStage).paddingInlineEnd).toBe("328px");
    const wideColumn = columnBox(wide.container);
    expect(timelineContentWidth(wide.container)).toBe(wideColumn.clientWidth - 328);
    expect(timelineContentWidth(wide.container)).toBeGreaterThanOrEqual(
      CENTER_ACTIVITY_MIN_WIDTH_PX,
    );
    const composer = wide.container.querySelector("[data-testid='composer']");
    if (!(composer instanceof HTMLElement)) throw new Error("composer is missing");
    expect(getComputedStyle(composer).maxWidth).toBe("740px");
    const reservedBandLeft = wideColumn.getBoundingClientRect().right - 328;
    expect(composer.getBoundingClientRect().right).toBeLessThanOrEqual(reservedBandLeft + 0.5);

    await using narrow = await render(
      <ActivityColumnContext value={createActivityColumn()}>
        <OpenColumn width={360} />
      </ActivityColumnContext>,
    );
    await vi.waitFor(() => {
      expect(dockWidth(narrow.container)).toBe("closed");
    });
    const column = columnBox(narrow.container);
    expect(column.hasAttribute("data-right-dock")).toBe(false);
    expect(dockWidth(wide.container)).toBe("300");
    expect(getComputedStyle(wideStage).paddingInlineEnd).toBe("328px");
    expect(timelineContentWidth(narrow.container)).toBe(column.clientWidth);
  });
});
