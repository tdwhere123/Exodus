import { GTProvider } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../render";
import { applyExodusPresetTheme, applyReducedMotionPreference } from "~/appearance/themeRuntime";
import { observeVisibleAnimation } from "~/ui/dom/visibleAnimation";
import { ActivityShimmer } from "~/ui/motion/ActivityShimmer";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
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
import { resolveExodusThemeAttributes } from "~/ui/theme";
import "~/ui/crate.css";
import "~/shell/workspaceAppearance.css";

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

  it("applies in-app reduced motion to useExodusReducedMotion, ActivityShimmer static ink, and observeVisibleAnimation", async () => {
    function ReducedMotionHarness() {
      const reduced = useExodusReducedMotion();
      const spinnerRef = useRef<HTMLDivElement>(null);
      useEffect(() => observeVisibleAnimation(spinnerRef.current), []);
      return (
        <div {...resolveExodusThemeAttributes()}>
          <span data-testid="reduced-state">{reduced ? "reduced" : "normal"}</span>
          <ActivityShimmer active>
            <span data-testid="shimmer-text">Thinking</span>
          </ActivityShimmer>
          <div ref={spinnerRef} data-testid="observed-spinner" style={{ width: 16, height: 16 }} />
        </div>
      );
    }

    try {
      applyReducedMotionPreference(false);
      await using screen = await render(<ReducedMotionHarness />);
      await expect.element(screen.getByTestId("reduced-state")).toHaveTextContent("normal");

      const spinner = screen.getByTestId("observed-spinner").element() as HTMLElement;
      await expect
        .poll(() => spinner.style.getPropertyValue("--visible-animation-state"))
        .toBe("running");

      applyReducedMotionPreference(true);
      await expect.element(screen.getByTestId("reduced-state")).toHaveTextContent("reduced");
      await expect
        .poll(() => spinner.style.getPropertyValue("--visible-animation-state"))
        .toBe("paused");

      const shimmer = screen.container.querySelector<HTMLElement>('[data-slot="activity-shimmer"]');
      expect(shimmer).not.toBeNull();
      const computed = getComputedStyle(shimmer!);
      expect(computed.animationName).toBe("none");
      const ink = getComputedStyle(screen.getByTestId("reduced-state").element()).color;
      expect(ink).not.toBe("rgba(0, 0, 0, 0)");
      expect(computed.color).toBe(ink);
      expect(computed.webkitTextFillColor).toBe(ink);
    } finally {
      applyReducedMotionPreference(false);
    }
  });

  it("animates FloatingDetailsCard body swap inside AnimatedHeight and clears outgoing body", async () => {
    function BodySwapHarness() {
      const [slot, setSlot] = useState<"companion" | "inbox">("companion");
      return (
        <GTProvider locale="en" translations={{}}>
          <button
            type="button"
            onClick={() => setSlot((current) => (current === "companion" ? "inbox" : "companion"))}
          >
            Swap body
          </button>
          <FloatingDetailsCard open mode="docked" contentKey={slot} ariaLabel="Shared dock">
            {slot === "companion" ? (
              <div data-testid="body-companion" style={{ height: 60 }}>
                Companion pane
              </div>
            ) : (
              <div data-testid="body-inbox" style={{ height: 140 }}>
                Inbox pane
              </div>
            )}
          </FloatingDetailsCard>
        </GTProvider>
      );
    }

    await using screen = await render(<BodySwapHarness />);
    expect(screen.container.querySelector('[data-slot="animated-height"]')).not.toBeNull();
    await expect.element(screen.getByTestId("body-companion")).toBeVisible();

    await screen.getByRole("button", { name: "Swap body" }).click();
    await expect.element(screen.getByTestId("body-inbox")).toBeVisible();
    const body = screen.container.querySelector<HTMLElement>(
      '[data-slot="floating-details-body"][data-content-key="inbox"]',
    )!;
    expect(getComputedStyle(body).transform).toBe("none");
    await expect
      .poll(() => screen.container.querySelector('[data-testid="body-companion"]'))
      .toBeNull();
    expect(
      screen.container
        .querySelector('[data-slot="floating-details-body"]')
        ?.getAttribute("data-content-key"),
    ).toBe("inbox");
  });
});

it("keeps stacked toast surfaces readable in the desktop dark and light themes", async () => {
  await page.viewport(1060, 720);
  const prior = document.documentElement.getAttribute("data-exodus-theme");
  const storage = (() => {
    const records = new Map<string, string>();
    return {
      getItem: (k: string) => records.get(k) ?? null,
      setItem: (k: string, v: string) => {
        records.set(k, v);
      },
      removeItem: (k: string) => {
        records.delete(k);
      },
      clear: () => records.clear(),
      key: (i: number) => [...records.keys()][i] ?? null,
      get length() {
        return records.size;
      },
    } satisfies Storage;
  })();
  try {
    applyExodusPresetTheme("grove", { storage });
    await using screen = await render(
      <GTProvider locale="en" translations={{}}>
        <div
          data-ex-desktop=""
          data-exodus-shell=""
          style={{
            minHeight: 680,
            padding: 32,
            background: "var(--ex-reading-paper,var(--ex-surface))",
          }}
        >
          <ToastProvider>
            <h2>Conversation</h2>
            <p>Review the notes and keep a short record of what changed.</p>
            <p>Review the notes and keep a short record of what changed.</p>
          </ToastProvider>
        </div>
      </GTProvider>,
      { router: false },
    );
    const ids = [
      toastManager.add({ type: "success", title: "Changes saved", timeout: 10000 }),
      toastManager.add({
        type: "info",
        title: "File ready",
        description: "The report has been prepared.",
        timeout: 10000,
      }),
      toastManager.add({
        type: "error",
        title: "Could not view the change",
        description: "Try opening the recorded edits.",
        data: { avoidWorkspaceHeader: true },
        timeout: 10000,
      }),
    ];
    await expect.element(page.getByText("Could not view the change")).toBeVisible();
    const top = document.querySelector<HTMLElement>('[data-slot="toast-root"]')!;
    top.focus();
    if (document.activeElement === top) {
      expect(getComputedStyle(top).outlineStyle).toBe("none");
    }
    const light = getComputedStyle(top).backgroundColor;
    expect(light).not.toBe("rgba(0, 0, 0, 0)");
    if (import.meta.env.VITE_EXODUS_MATERIAL_CAPTURE === "1") {
      await page.screenshot({
        path: ".workbench-previews/toast-light.png",
        animations: "disabled",
      });
    }
    applyExodusPresetTheme("dark", { storage });
    await expect.poll(() => getComputedStyle(top).backgroundColor).not.toBe(light);
    if (import.meta.env.VITE_EXODUS_MATERIAL_CAPTURE === "1") {
      await page.screenshot({ path: ".workbench-previews/toast-dark.png", animations: "disabled" });
    }
    for (const id of ids) toastManager.close(id);
    expect(screen.container.textContent).toContain("Conversation");
  } finally {
    applyExodusPresetTheme(
      prior === "dark" || prior === "ocean" || prior === "ember" ? prior : "grove",
      { storage },
    );
  }
});
