import "~/gallery/gallery.css";

import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../render";
import { FileText, GitBranch, GitDiff } from "~/ui/icons";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import {
  type ConnectedPanelTab,
  ConnectedRightPanel,
} from "~/space/connected-panel/ConnectedRightPanel";

const TABS: readonly ConnectedPanelTab[] = [
  { id: "diff", title: "Diff", icon: GitDiff },
  { id: "git", title: "Git", icon: GitBranch },
  { id: "file", title: "merge.ts", icon: FileText, closable: true },
];

function Harness({
  presentation = "docked",
  suppressLayoutAnimation = false,
  onPinTab,
  onSheetOpenChange,
  width = 720,
  height = 480,
  overflowHidden = false,
  onAdd,
}: {
  readonly presentation?: "docked" | "sheet";
  readonly suppressLayoutAnimation?: boolean;
  readonly onPinTab?: (tabId: string) => void;
  readonly onSheetOpenChange?: (open: boolean) => void;
  readonly width?: number;
  readonly height?: number;
  readonly overflowHidden?: boolean;
  readonly onAdd?: () => void;
}) {
  const [tabs, setTabs] = useState(TABS);
  const [active, setActive] = useState("diff");
  return (
    <div
      {...resolveExodusThemeAttributes()}
      data-testid="panel-host"
      style={{
        width,
        height,
        position: "relative",
        paddingTop: 16,
        overflow: overflowHidden ? "hidden" : undefined,
      }}
    >
      <ConnectedRightPanel
        tabs={tabs}
        activeTabId={active}
        onActiveTabChange={setActive}
        onCloseTab={(tabId) => {
          setTabs(tabs.filter((tab) => tab.id !== tabId));
          if (tabId === active) setActive("diff");
        }}
        onPinTab={onPinTab}
        ariaLabel="Resources"
        presentation={presentation}
        suppressLayoutAnimation={suppressLayoutAnimation}
        onSheetOpenChange={onSheetOpenChange}
        addableViews={
          onAdd ? [{ id: "files", label: "Files", icon: FileText, onSelect: onAdd }] : undefined
        }
      >
        <p>Panel for {active}</p>
      </ConnectedRightPanel>
    </div>
  );
}

describe("ConnectedRightPanel", () => {
  it("fuses the active tab into the card with flanks that cover its top hairline", async () => {
    await page.viewport(1200, 800);
    await using screen = await render(<Harness />, { router: false });
    await expect.element(screen.getByRole("tab", { name: "Diff", selected: true })).toBeVisible();
    await expect
      .element(screen.getByRole("tabpanel", { name: "Diff" }))
      .toHaveTextContent("Panel for diff");

    const flare = screen.container.querySelector<HTMLElement>('[data-connected="flare"]')!;
    const card = screen.container.querySelector<HTMLElement>('[data-connected="card"]')!;
    expect(flare.querySelectorAll('[data-connected="flank"]')).toHaveLength(2);
    expect(flare.dataset.layoutAnimated).toBe("true");
    const flareBox = flare.getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    // The fill reaches exactly through the card's 1px top border, no seam and no double line.
    expect(flareBox.bottom).toBeCloseTo(cardBox.top + 1, 1);
    // When the first tab is active, its left edge sits flush with the card's left seam.
    expect(flareBox.left).toBeCloseTo(cardBox.left, 1);
    expect(getComputedStyle(card).borderTopLeftRadius).toBe("0px");
    expect(getComputedStyle(card).borderRightWidth).toBe("0px");

    // Switching to a subsequent tab restores the card's rounded top-left corner.
    await userEvent.click(screen.getByRole("tab", { name: "Git" }));
    await expect.poll(() => getComputedStyle(card).borderTopLeftRadius).toBe("12px");
  });

  it("keeps the concave join inside the overflowing scrollport and exposes both menus to keyboard users", async () => {
    const onAdd = vi.fn();
    await using screen = await render(<Harness width={212} onAdd={onAdd} />, { router: false });
    const allTabs = screen.getByRole("button", { name: "All tabs" });
    await expect.element(allTabs).toBeVisible();
    const scroller = screen.container.querySelector<HTMLElement>(
      '[data-connected="tabbar-scroller"]',
    )!;
    const flare = screen.container.querySelector<HTMLElement>('[data-connected="flare"]')!;
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    expect(scroller.getBoundingClientRect().bottom).toBeCloseTo(
      flare.getBoundingClientRect().bottom,
      1,
    );

    (allTabs.element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("menuitemradio", { name: "Diff" })).toHaveFocus();
    await userEvent.keyboard("{End}{Enter}");
    await expect
      .element(screen.getByRole("tab", { name: "merge.ts", selected: true }))
      .toHaveFocus();

    const add = screen.getByRole("button", { name: "Add view" });
    await userEvent.click(add);
    const filesItem = page.getByRole("menuitem", { name: "Files" });
    await expect.element(filesItem).toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onAdd).toHaveBeenCalledTimes(1);
    await expect.element(add).toHaveFocus();
  });

  it("portals the Add view menu outside an overflow-hidden panel host without clipping", async () => {
    await page.viewport(1200, 800);
    const onAdd = vi.fn();
    await using screen = await render(
      <Harness width={240} height={60} overflowHidden onAdd={onAdd} />,
      { router: false },
    );
    const host = screen.getByTestId("panel-host").element();
    const hostBounds = host.getBoundingClientRect();

    await userEvent.click(screen.getByTestId("connected-tab-add"));
    const menu = page.getByRole("menu", { name: "Add view" });
    await expect.element(menu).toBeVisible();
    const menuEl = menu.element();
    expect(menuEl.getAttribute("data-ex-glass")).toBe("dropdown");
    expect(host.contains(menuEl)).toBe(false);

    const menuBounds = menuEl.getBoundingClientRect();
    expect(menuBounds.width).toBeGreaterThan(0);
    expect(menuBounds.height).toBeGreaterThan(0);
    expect(menuBounds.bottom).toBeGreaterThan(hostBounds.bottom);
    expect(menuBounds.left).toBeGreaterThanOrEqual(0);
    expect(menuBounds.right).toBeLessThanOrEqual(window.innerWidth);
    expect(menuBounds.bottom).toBeLessThanOrEqual(window.innerHeight);

    const item = page.getByRole("menuitem", { name: "Files" });
    const itemBounds = item.element().getBoundingClientRect();
    const hitTarget = document.elementFromPoint(
      itemBounds.left + itemBounds.width / 2,
      itemBounds.top + itemBounds.height / 2,
    );
    expect(menuEl.contains(hitTarget)).toBe(true);
    await userEvent.click(item);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("moves selection with arrow keys, Home, End and closes with Delete", async () => {
    await page.viewport(1200, 800);
    await using screen = await render(<Harness />, { router: false });
    await userEvent.click(screen.getByRole("tab", { name: "Diff" }));
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(screen.getByRole("tab", { name: "Git", selected: true })).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect
      .element(screen.getByRole("tab", { name: "merge.ts", selected: true }))
      .toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(screen.getByRole("tab", { name: "Diff", selected: true })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await userEvent.keyboard("{Delete}");
    await expect.element(screen.getByRole("tab", { name: "merge.ts" })).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Close merge.ts" }))
      .not.toBeInTheDocument();
  });

  it("keeps the last active tab and its close control in view when the pane narrows", async () => {
    const onAdd = vi.fn();
    await using screen = await render(<Harness onAdd={onAdd} />, { router: false });
    await screen.getByRole("tab", { name: "merge.ts" }).click();
    await screen.rerender(<Harness width={212} onAdd={onAdd} />);
    await expect.element(screen.getByRole("button", { name: "All tabs" })).toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: "merge.ts", selected: true }))
      .toBeVisible();
    const scroller = screen.container.querySelector<HTMLElement>(
      '[data-connected="tabbar-scroller"]',
    )!;
    const tab = screen
      .getByRole("tab", { name: "merge.ts" })
      .element()
      .closest('[data-connected="tab"]')!;
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    await expect
      .poll(() => tab.getBoundingClientRect().right - scroller.getBoundingClientRect().right)
      .toBeLessThanOrEqual(1);
    expect(tab.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      scroller.getBoundingClientRect().left - 1,
    );
  });

  it("freezes the flare while the host drag-resizes and pins the active tab", async () => {
    await page.viewport(1200, 800);
    const onPinTab = vi.fn();
    await using screen = await render(<Harness suppressLayoutAnimation onPinTab={onPinTab} />, {
      router: false,
    });
    const flare = screen.container.querySelector<HTMLElement>('[data-connected="flare"]')!;
    expect(flare.dataset.layoutAnimated).toBe("false");
    await userEvent.click(screen.getByRole("button", { name: "Pin Diff to this Space" }));
    expect(onPinTab).toHaveBeenCalledWith("diff");
  });

  it("degrades to a bottom sheet that closes on Escape and from its handle", async () => {
    await page.viewport(760, 800);
    const onSheetOpenChange = vi.fn();
    await using screen = await render(
      <Harness presentation="sheet" onSheetOpenChange={onSheetOpenChange} />,
      { router: false },
    );
    const sheet = screen.getByRole("region", { name: "Resources" });
    await expect.element(sheet).toHaveAttribute("data-presentation", "sheet");
    await expect.element(screen.getByRole("tablist", { name: "Resources" })).toBeVisible();
    expect(screen.container.querySelector('[data-connected="flare"]')).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "Git" }));
    await userEvent.keyboard("{Escape}");
    expect(onSheetOpenChange).toHaveBeenLastCalledWith(false);
    onSheetOpenChange.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Collapse panel" }));
    expect(onSheetOpenChange).toHaveBeenLastCalledWith(false);
  });
});
