import { useState } from "react";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../render";
import { applyReducedMotionPreference } from "~/appearance/themeRuntime";
import { createPanelsLayoutEngineInstance, PanelsLayoutSurface } from "~/space/PanelsLayoutEngine";
import {
  createDefaultSpaceLayout,
  DEFAULT_RESOURCES_PANE_ID,
  type LayoutFrame,
  type LayoutOutletSlot,
  type ResourcePresentation,
} from "~/space/spaceLayout";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import "~/space/space.css";

function LayoutHarness({
  initialPresentation = "dock",
  initialCollapsed = true,
  initialSubheader = false,
  onBindOutlet,
}: {
  readonly initialPresentation?: ResourcePresentation;
  readonly initialCollapsed?: boolean;
  readonly initialSubheader?: boolean;
  readonly onBindOutlet: (slot: LayoutOutletSlot, el: HTMLElement | null) => void;
}) {
  const [engine] = useState(() => createPanelsLayoutEngineInstance());
  const [revision, setRevision] = useState(1);
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [presentation, setPresentation] = useState<ResourcePresentation>(initialPresentation);
  const [showSubheader, setShowSubheader] = useState(initialSubheader);

  const baseLayout = createDefaultSpaceLayout();
  const frame: LayoutFrame = {
    revision,
    resourcePresentation: presentation,
    layout: {
      ...baseLayout,
      resources: {
        ...baseLayout.resources,
        collapsed,
      },
    },
  };

  return (
    <div
      {...resolveExodusThemeAttributes()}
      style={{
        width: 1000,
        height: 600,
        position: "relative",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div style={{ display: "flex", gap: 6 }}>
        <button
          type="button"
          onClick={() => {
            setCollapsed((current) => !current);
            setRevision((rev) => rev + 1);
          }}
        >
          Toggle resources
        </button>
        <button
          type="button"
          onClick={() => {
            setCollapsed(false);
            setPresentation("sheet");
            setRevision((rev) => rev + 1);
          }}
        >
          Show sheet
        </button>
        <button
          type="button"
          onClick={() => {
            setCollapsed(false);
            setPresentation("dock");
            setRevision((rev) => rev + 1);
          }}
        >
          Show dock
        </button>
        <button
          type="button"
          onClick={() => {
            setCollapsed(false);
            setPresentation("focus");
            setRevision((rev) => rev + 1);
          }}
        >
          Show focus
        </button>
        <button type="button" onClick={() => setShowSubheader((current) => !current)}>
          Toggle subheader
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        <PanelsLayoutSurface
          engine={engine}
          frame={frame}
          availableWidthPx={1000}
          bindOutlet={onBindOutlet}
          paneChrome={
            new Map([
              [
                DEFAULT_RESOURCES_PANE_ID,
                {
                  header: <div>Resources header</div>,
                  subheader: showSubheader ? <div data-testid="sub-bar">Open files</div> : null,
                },
              ],
            ])
          }
          onCloseSheet={() => {
            setCollapsed(true);
            setRevision((rev) => rev + 1);
          }}
        />
      </div>
    </div>
  );
}

describe("PanelsLayoutEngine spatial transitions", () => {
  it("animates docked panel, sheet, focus stage, and subheader while handing off keep-alive outlets cleanly", async () => {
    await page.viewport(1200, 800);
    const activeOutlets = new Map<LayoutOutletSlot, HTMLElement | null>();
    const onBindOutlet = vi.fn((slot: LayoutOutletSlot, el: HTMLElement | null) => {
      activeOutlets.set(slot, el);
    });

    await using screen = await render(<LayoutHarness onBindOutlet={onBindOutlet} />);
    expect(screen.container.querySelector("[data-ex-resources-column]")).toBeNull();
    expect(activeOutlets.get("activity")).not.toBeNull();

    // Open docked resources panel and toggle subheader reveal.
    await screen.getByRole("button", { name: "Toggle resources" }).click();
    await expect
      .poll(() => screen.container.querySelector("[data-ex-resources-column]"))
      .not.toBeNull();
    expect(activeOutlets.get("resources")?.getAttribute("data-ex-outlet")).toBe("resources");

    await screen.getByRole("button", { name: "Toggle subheader" }).click();
    await expect.element(screen.getByTestId("sub-bar")).toBeVisible();
    expect(screen.container.querySelector('[data-slot="reveal-disclosure"]')).not.toBeNull();

    // Switch to narrow sheet presentation and back to dock: exiting sheet must NOT clobber dock outlet!
    await screen.getByRole("button", { name: "Show sheet" }).click();
    await expect.element(screen.getByRole("dialog", { name: "Resource panel" })).toBeVisible();
    await expect
      .poll(() => activeOutlets.get("resources")?.getAttribute("data-ex-outlet"))
      .toBe("sheet");

    await screen.getByRole("button", { name: "Show dock" }).click();
    await expect.poll(() => screen.container.querySelector("[data-ex-sheet-panel]")).toBeNull();
    expect(activeOutlets.get("resources")?.getAttribute("data-ex-outlet")).toBe("resources");

    // Enter focus stage and exit cleanly.
    await screen.getByRole("button", { name: "Show focus" }).click();
    await expect
      .element(screen.getByRole("region", { name: "Focused resource view" }))
      .toBeVisible();
    await expect
      .poll(() => activeOutlets.get("resources")?.getAttribute("data-ex-outlet"))
      .toBe("focus");

    await screen.getByRole("button", { name: "Show dock" }).click();
    await expect.poll(() => screen.container.querySelector("[data-ex-focus-stage]")).toBeNull();
    expect(activeOutlets.get("resources")?.getAttribute("data-ex-outlet")).toBe("resources");
  });

  it("keeps the moving separator centered, retains natural content width, and reverses in place", async () => {
    await page.viewport(1200, 800);
    await using screen = await render(<LayoutHarness onBindOutlet={vi.fn()} />);
    const toggle = screen
      .getByRole("button", { name: "Toggle resources" })
      .element() as HTMLButtonElement;
    const activity = screen.container.querySelector<HTMLElement>("[data-ex-activity-panel]")!;
    const full = activity.getBoundingClientRect().width;
    toggle.focus();
    const click = () => flushSync(() => toggle.click());
    click();
    const panel = screen.container.querySelector<HTMLElement>("[data-ex-resources-panel]")!;
    const column = panel.querySelector<HTMLElement>("[data-ex-resources-column]")!;
    const separator = screen.container.querySelector<HTMLElement>("[data-ex-panel-separator]")!;
    const seek = (progress: number) => {
      const animation = panel.getAnimations()[0]!;
      expect(animation).toBeDefined();
      animation.pause();
      animation.currentTime = Number(animation.effect!.getTiming().duration) * progress;
      const edge = panel.getBoundingClientRect();
      // Neither reading column should lose pixels to its side of the gutter.
      const rule = separator.getBoundingClientRect();
      expect(rule.left - activity.getBoundingClientRect().right).toBeCloseTo(4, 1);
      expect(rule.width).toBeCloseTo(1, 1);
      expect(edge.left - rule.right).toBeCloseTo(4, 1);
      return edge.width;
    };
    const natural = column.getBoundingClientRect().width;
    const quarter = seek(0.25);
    const halfway = seek(0.5);
    expect(quarter).toBeGreaterThan(1);
    expect(halfway).toBeGreaterThan(quarter);
    expect(halfway).toBeLessThan(natural);
    expect(activity.getBoundingClientRect().width).toBeGreaterThanOrEqual(420);
    expect(column.getBoundingClientRect().width).toBeCloseTo(natural, 0);
    expect(getComputedStyle(column).transform).toBe("none");
    click();
    expect(panel.inert).toBe(true);
    expect(Math.abs(seek(0) - halfway)).toBeLessThan(2);
    const reversing = seek(0.5);
    expect(reversing).toBeLessThan(halfway);
    click();
    expect(Math.abs(seek(0) - reversing)).toBeLessThan(2);
    panel.getAnimations()[0]!.finish();
    await expect.poll(() => panel.getAnimations().length).toBe(0);
    expect(panel.getBoundingClientRect().width).toBeCloseTo(natural, 0);
    expect(document.activeElement).toBe(toggle);
    click();
    panel.getAnimations()[0]!.finish();
    await expect.poll(() => panel.isConnected).toBe(false);
    expect(activity.getBoundingClientRect().width).toBeCloseTo(full, 0);
  });

  it("carries the edge velocity through both reversals and settles immediately when motion is reduced", async () => {
    await page.viewport(1200, 800);
    await using screen = await render(<LayoutHarness onBindOutlet={vi.fn()} />);
    const toggle = screen
      .getByRole("button", { name: "Toggle resources" })
      .element() as HTMLButtonElement;
    const click = () => flushSync(() => toggle.click());
    click();
    const panel = screen.container.querySelector<HTMLElement>("[data-ex-resources-panel]")!;
    const widthAt = (ms: number) => {
      const animation = panel.getAnimations()[0]!;
      animation.pause();
      animation.currentTime = ms;
      return panel.getBoundingClientRect().width;
    };
    const opening = widthAt(56);
    click();
    expect(widthAt(0)).toBeCloseTo(opening, 0);
    expect(widthAt(8)).toBeGreaterThan(opening);
    const closing = widthAt(88);
    expect(closing).toBeLessThan(opening);
    click();
    expect(widthAt(0)).toBeCloseTo(closing, 0);
    expect(widthAt(8)).toBeLessThan(closing);
    try {
      applyReducedMotionPreference(true);
      await expect.poll(() => panel.getAnimations().length).toBe(0);
      expect(panel.inert).toBe(false);
      expect(panel.getBoundingClientRect().width).toBeGreaterThanOrEqual(280);
    } finally {
      applyReducedMotionPreference(false);
    }
  });

  it("opens and closes the dock without a single travel frame under reduced motion", async () => {
    await page.viewport(1200, 800);
    try {
      applyReducedMotionPreference(true);
      await using screen = await render(<LayoutHarness onBindOutlet={vi.fn()} />);
      const toggle = screen
        .getByRole("button", { name: "Toggle resources" })
        .element() as HTMLButtonElement;
      flushSync(() => toggle.click());
      const panel = screen.container.querySelector<HTMLElement>("[data-ex-resources-panel]")!;
      expect(panel.getAnimations()).toHaveLength(0);
      expect(panel.getBoundingClientRect().width).toBeGreaterThanOrEqual(280);
      flushSync(() => toggle.click());
      expect(panel.isConnected).toBe(false);
    } finally {
      applyReducedMotionPreference(false);
    }
  });

  it("makes a closing sheet inert and reuses the same panel on immediate reopen", async () => {
    await using screen = await render(
      <LayoutHarness initialPresentation="sheet" initialCollapsed={false} onBindOutlet={vi.fn()} />,
    );
    const backdrop = screen.container.querySelector<HTMLElement>("[data-ex-sheet-backdrop]")!;
    const toggle = screen
      .getByRole("button", { name: "Toggle resources" })
      .element() as HTMLButtonElement;
    flushSync(() => toggle.click());
    expect(backdrop.inert).toBe(true);
    flushSync(() => toggle.click());
    expect(screen.container.querySelector("[data-ex-sheet-backdrop]")).toBe(backdrop);
    expect(backdrop.inert).toBe(false);
  });

  it("closes sheet immediately without leaving stale overlays when reduced motion is enabled", async () => {
    await page.viewport(1200, 800);
    const onBindOutlet = vi.fn();
    try {
      applyReducedMotionPreference(true);
      await using screen = await render(
        <LayoutHarness
          initialPresentation="sheet"
          initialCollapsed={false}
          onBindOutlet={onBindOutlet}
        />,
      );
      await expect.element(screen.getByRole("dialog", { name: "Resource panel" })).toBeVisible();
      await screen.getByRole("button", { name: "Collapse panel" }).click();
      await expect.poll(() => screen.container.querySelector("[data-ex-sheet-panel]")).toBeNull();
    } finally {
      applyReducedMotionPreference(false);
    }
  });
});
