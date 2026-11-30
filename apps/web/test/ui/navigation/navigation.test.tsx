import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { TabStrip, type TabStripItem } from "~/ui/navigation/TabStrip";
import {
  computeHorizontalOverflowState,
  NO_HORIZONTAL_OVERFLOW,
  partitionOverflowTabs,
  resolveRovingIndex,
} from "~/ui/navigation/tabOverflow";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const noop = () => {};

describe("tab overflow helpers", () => {
  it("reports no overflow when content fits within epsilon", () => {
    expect(
      computeHorizontalOverflowState({ scrollLeft: 0, clientWidth: 300, scrollWidth: 300.5 }),
    ).toBe(NO_HORIZONTAL_OVERFLOW);
  });

  it("tracks start and end scroll affordances across the scroll range", () => {
    const geometry = { clientWidth: 200, scrollWidth: 500 };
    expect(computeHorizontalOverflowState({ ...geometry, scrollLeft: 0 })).toEqual({
      hasOverflow: true,
      canScrollStart: false,
      canScrollEnd: true,
    });
    expect(computeHorizontalOverflowState({ ...geometry, scrollLeft: 120 })).toEqual({
      hasOverflow: true,
      canScrollStart: true,
      canScrollEnd: true,
    });
    expect(computeHorizontalOverflowState({ ...geometry, scrollLeft: 299.5 })).toEqual({
      hasOverflow: true,
      canScrollStart: true,
      canScrollEnd: false,
    });
    expect(computeHorizontalOverflowState({ ...geometry, scrollLeft: -300 })).toMatchObject({
      canScrollStart: true,
      canScrollEnd: false,
    });
  });

  it("partitions tabs into visible and overflow lists in original order", () => {
    const tabs = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    expect(partitionOverflowTabs(tabs, ["c", "a"])).toEqual({
      visible: [{ id: "a" }, { id: "c" }],
      overflow: [{ id: "b" }, { id: "d" }],
    });
    expect(partitionOverflowTabs(tabs, new Set(["a", "b", "c", "d"])).overflow).toEqual([]);
  });

  it("wraps arrow navigation and jumps with Home and End", () => {
    expect(resolveRovingIndex("ArrowRight", 3, 2)).toBe(0);
    expect(resolveRovingIndex("ArrowLeft", 3, 0)).toBe(2);
    expect(resolveRovingIndex("ArrowRight", 3, -1)).toBe(0);
    expect(resolveRovingIndex("Home", 3, 2)).toBe(0);
    expect(resolveRovingIndex("End", 3, 0)).toBe(2);
    expect(resolveRovingIndex("Enter", 3, 0)).toBeNull();
    expect(resolveRovingIndex("ArrowRight", 0, -1)).toBeNull();
  });
});

describe("SegmentedControl", () => {
  it("renders a labelled tablist with one selected, focusable segment and tabular counts", () => {
    const html = renderEn(
      <SegmentedControl
        ariaLabel="Git view"
        items={[
          { id: "changes", label: "Changes", count: 12 },
          { id: "graph", label: "Graph" },
          { id: "stash", label: "Stash", disabled: true },
        ]}
        value="changes"
        onValueChange={noop}
      />,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Git view"');
    expect(html).toContain('data-size="sm"');
    expect(html.match(/role="tab"/gu)).toHaveLength(3);
    expect(html.match(/aria-selected="true"/gu)).toHaveLength(1);
    expect(html.match(/tabindex="0"/gu)).toHaveLength(1);
    expect(html).toContain('data-slot="segmented-control-count">12<');
    expect(html).toContain("disabled");
  });

  it("supports the medium size and keeps the first enabled segment reachable", () => {
    const html = renderEn(
      <SegmentedControl
        ariaLabel="Mode"
        size="md"
        items={[
          { id: "off", label: "Off", disabled: true },
          { id: "preview", label: "Preview" },
        ]}
        value="off"
        onValueChange={noop}
      />,
    );
    expect(html).toContain('data-size="md"');
    expect(html.match(/tabindex="0"/gu)).toHaveLength(1);
    expect(html.indexOf('tabindex="0"')).toBeGreaterThan(html.indexOf("Off"));
  });
});

describe("TabStrip", () => {
  const items: TabStripItem[] = [
    { id: "readme", label: "README.md", closable: true },
    { id: "app", label: "app.tsx", closable: true, dirty: true },
    {
      id: "notes",
      label: "notes.md",
      dirty: true,
      activeWriter: { name: "Ada", avatarSrc: "ada.webp" },
    },
    { id: "plan", label: "plan.md", activeWriter: { name: "Lin" } },
  ];

  it("marks the active tab and renders close, unsaved and writer affordances", () => {
    const html = renderEn(
      <TabStrip
        ariaLabel="Open files"
        items={items}
        activeId="app"
        onActivate={noop}
        onClose={noop}
        trailing={<button type="button">Source</button>}
      />,
    );
    expect(html).toContain('data-slot="tab-strip"');
    expect(html).toContain('aria-label="Open files"');
    expect(html.match(/role="tab"/gu)).toHaveLength(4);
    expect(html.match(/data-active=""/gu)).toHaveLength(1);
    expect(html.match(/data-slot="tab-strip-close"/gu)).toHaveLength(2);
    expect(html.match(/data-slot="tab-strip-dirty"/gu)).toHaveLength(2);
    expect(html).toContain('aria-label="Close README.md"');
    expect(html).toContain('aria-label="Being edited by Ada"');
    expect(html).toContain('src="ada.webp"');
    expect(html).toContain(">L</span>");
    expect(html).toContain('data-slot="tab-strip-trailing"');
    expect(html).not.toContain(" title=");
  });

  it("omits close buttons without a close handler and keeps unsaved dots", () => {
    const html = renderEn(
      <TabStrip ariaLabel="Open files" items={items} activeId={null} onActivate={noop} />,
    );
    expect(html).not.toContain('data-slot="tab-strip-close"');
    expect(html.match(/data-slot="tab-strip-dirty"/gu)).toHaveLength(2);
    expect(html).not.toContain('data-active=""');
    expect(html).not.toContain('data-slot="tab-strip-trailing"');
  });
});
