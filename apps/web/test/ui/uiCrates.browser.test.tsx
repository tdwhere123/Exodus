import { GTProvider } from "gt-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../render";
import {
  FIND_ACTIVE_HIGHLIGHT_NAME,
  FIND_HIGHLIGHT_NAME,
  FindBar,
  collectDomFindRanges,
  stepFindIndex,
  syncDomFindHighlights,
} from "~/ui/overlays/FindBar";
import { FloatingDetailsCard, FloatingDetailsControl } from "~/ui/overlays/FloatingDetailsCard";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "~/ui/layout/tabs";
import { AnchoredToastProvider, ToastProvider, toastManager } from "~/ui/layout/toast";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

function FindHarness({ onClose }: { readonly onClose: () => void }) {
  const [query, setQuery] = useState("surface");
  const [index, setIndex] = useState(0);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const ranges = container ? collectDomFindRanges(container, query) : [];
  syncDomFindHighlights(ranges, index);

  return (
    <GTProvider locale="en" translations={{}}>
      <FindBar
        open
        query={query}
        matchCount={ranges.length}
        activeIndex={index}
        ariaLabel="Find in sample"
        placeholder="Search..."
        onQueryChange={(next) => {
          setQuery(next);
          setIndex(0);
        }}
        onNext={() => setIndex((i) => stepFindIndex(i, ranges.length, 1))}
        onPrevious={() => setIndex((i) => stepFindIndex(i, ranges.length, -1))}
        onClose={onClose}
      />
      <div ref={setContainer}>
        <p>First surface and second surface match cleanly.</p>
      </div>
    </GTProvider>
  );
}

describe("UI crates interactive browser behavior", () => {
  it("drives FindBar keyboard navigation, Escape close, and CSS custom highlights without mutating DOM", async () => {
    const onClose = vi.fn();
    await using screen = await render(<FindHarness onClose={onClose} />);
    const input = screen.getByRole("searchbox", { name: "Find in sample" });
    await expect.element(input).toHaveFocus();

    await expect.element(screen.getByText("1/2")).toBeVisible();
    if (typeof CSS !== "undefined" && CSS.highlights) {
      expect(CSS.highlights.get(FIND_HIGHLIGHT_NAME)?.size).toBe(1);
      expect(CSS.highlights.get(FIND_ACTIVE_HIGHLIGHT_NAME)?.size).toBe(1);
    }

    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("2/2")).toBeVisible();

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect.element(screen.getByText("1/2")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    syncDomFindHighlights([], 0);
  });

  it("supports FloatingDetailsCard in both docked and anchored popover modes", async () => {
    function DetailsHarness() {
      const [mode, setMode] = useState<"docked" | "popover">("docked");
      const [open, setOpen] = useState(false);
      const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
      return (
        <GTProvider locale="en" translations={{}}>
          <button
            ref={setAnchor}
            type="button"
            onClick={() => {
              if (mode === "docked") setMode("popover");
              setOpen(true);
            }}
          >
            Toggle details
          </button>
          <FloatingDetailsCard
            open={mode === "docked" ? true : open}
            onOpenChange={setOpen}
            mode={mode}
            anchor={{ current: anchor }}
            ariaLabel="Details card"
          >
            <FloatingDetailsControl>Row action</FloatingDetailsControl>
          </FloatingDetailsCard>
        </GTProvider>
      );
    }

    await using screen = await render(<DetailsHarness />);
    expect(document.querySelector('[data-floating-details-panel="docked"]')).not.toBeNull();
    await screen.getByRole("button", { name: "Toggle details" }).click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-floating-details-panel="popover"]')).not.toBeNull();
    });
  });

  it("switches Tabs with pointer & keyboard arrows and mounts ComposerBanner + ToastProvider cleanly", async () => {
    const onDismiss = vi.fn();
    await using screen = await render(
      <GTProvider locale="en" translations={{}}>
        <ToastProvider>
          <AnchoredToastProvider>
            <Tabs defaultValue="first">
              <TabsList variant="pill">
                <TabsTab value="first">Alpha</TabsTab>
                <TabsTab value="second">Beta</TabsTab>
                <TabsIndicator />
              </TabsList>
              <TabsPanel value="first">Panel One</TabsPanel>
              <TabsPanel value="second">Panel Two</TabsPanel>
            </Tabs>

            <ComposerSurface.Shell>
              <ComposerBanner.Attachment>
                <ComposerBanner.Root variant="info">
                  <ComposerBanner.Row>
                    <ComposerBanner.Content>Attached notice</ComposerBanner.Content>
                    <ComposerBanner.Actions>
                      <ComposerBanner.Dismiss aria-label="Dismiss banner" onClick={onDismiss} />
                    </ComposerBanner.Actions>
                  </ComposerBanner.Row>
                </ComposerBanner.Root>
              </ComposerBanner.Attachment>
              <ComposerSurface.Host>
                <ComposerSurface.Main>Composer input body</ComposerSurface.Main>
              </ComposerSurface.Host>
            </ComposerSurface.Shell>
          </AnchoredToastProvider>
        </ToastProvider>
      </GTProvider>,
    );

    const alphaTab = screen.getByRole("tab", { name: "Alpha" });
    await expect.element(screen.getByText("Panel One")).toBeVisible();
    await alphaTab.click();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(screen.getByRole("tab", { name: "Beta" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Panel Two")).toBeVisible();

    await screen.getByRole("button", { name: "Dismiss banner" }).click();
    expect(onDismiss).toHaveBeenCalledOnce();

    toastManager.add({ type: "success", title: "Saved cleanly" });
    await expect.element(page.getByText("Saved cleanly")).toBeVisible();
  });
});
