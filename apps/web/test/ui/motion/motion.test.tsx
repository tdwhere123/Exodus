import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ExpandableSearch, resolveExpandableSearchEscape } from "~/ui/motion/ExpandableSearch";
import { HoverScatterStack, partitionScatterStackItems } from "~/ui/motion/HoverScatterStack";
import {
  CRISP_TRANSITION,
  EXODUS_EASE_CRISP,
  EXODUS_EASE_SMOOTH,
  PANEL_TRANSITION,
  SCATTER_TRANSITION,
  SPRING_RING,
  SPRING_SNAP,
} from "~/ui/motion/motionTokens";
import {
  formatOpticalPosition,
  PortraitStage,
  preloadPortraitImages,
  resolvePortraitFallbackInitial,
} from "~/ui/motion/PortraitStage";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";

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

describe("motionTokens", () => {
  it("exports calibrated easing curves and transitions", () => {
    expect(EXODUS_EASE_CRISP).toHaveLength(4);
    expect(EXODUS_EASE_SMOOTH).toHaveLength(4);
    expect(CRISP_TRANSITION.duration).toBeGreaterThan(0);
    expect(PANEL_TRANSITION.duration).toBeGreaterThan(CRISP_TRANSITION.duration);
    expect(SPRING_SNAP.type).toBe("spring");
    expect(SPRING_RING.type).toBe("spring");
    expect(SCATTER_TRANSITION.type).toBe("spring");
  });
});

describe("ExpandableSearch", () => {
  it("renders a quiet resting trigger when collapsed and reveals input with clear action when expanded", () => {
    const collapsed = renderEn(
      <ExpandableSearch value="" onValueChange={noop} ariaLabel="Filter contacts" />,
    );
    expect(collapsed).toContain('data-slot="expandable-search-trigger"');
    expect(collapsed).toContain('aria-label="Filter contacts"');
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).not.toContain('data-slot="expandable-search-input"');

    const expandedEmpty = renderEn(
      <ExpandableSearch
        value=""
        onValueChange={noop}
        ariaLabel="Filter contacts"
        placeholder="Find neighbor"
        shortcutHint="/"
        expanded
      />,
    );
    expect(expandedEmpty).toContain('data-expanded=""');
    expect(expandedEmpty).toContain('data-slot="expandable-search-input"');
    expect(expandedEmpty).toContain('placeholder="Find neighbor"');
    expect(expandedEmpty).toContain('data-slot="expandable-search-shortcut">/</kbd>');
    expect(expandedEmpty).not.toContain('data-slot="expandable-search-clear"');

    const expandedWithQuery = renderEn(
      <ExpandableSearch
        value="Ada"
        onValueChange={noop}
        ariaLabel="Filter contacts"
        shortcutHint="/"
        expanded
      />,
    );
    expect(expandedWithQuery).toContain('value="Ada"');
    expect(expandedWithQuery).toContain('data-slot="expandable-search-clear"');
    expect(expandedWithQuery).toContain('aria-label="Clear search"');
    expect(expandedWithQuery).not.toContain(" title=");
  });

  it("clears non-empty values and collapses on Escape", () => {
    expect(resolveExpandableSearchEscape("Ada")).toEqual({ clearValue: true, collapse: true });
    expect(resolveExpandableSearchEscape("")).toEqual({ clearValue: false, collapse: true });
  });
});

describe("HoverScatterStack", () => {
  it("slices visible items by maxVisible and renders an accessible overflow badge", () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => <span key={id}>{id}</span>);
    expect(partitionScatterStackItems(items, 3)).toMatchObject({
      overflowCount: 2,
    });
    expect(partitionScatterStackItems(items, 3).visible).toHaveLength(3);

    const html = renderEn(
      <HoverScatterStack items={items} maxVisible={3} overflowLabel="Two additional workers" />,
    );
    expect(html).toContain('data-slot="hover-scatter-stack"');
    expect(html.match(/data-slot="hover-scatter-stack-item"/gu)).toHaveLength(3);
    expect(html).toContain('data-slot="hover-scatter-stack-overflow"');
    expect(html).toContain('aria-label="Two additional workers"');
    expect(html).toContain(">+2</span>");

    const fits = renderEn(<HoverScatterStack items={items.slice(0, 2)} maxVisible={4} />);
    expect(fits.match(/data-slot="hover-scatter-stack-item"/gu)).toHaveLength(2);
    expect(fits).not.toContain("hover-scatter-stack-overflow");
  });
});

describe("PortraitStage", () => {
  it("frames images with optical positioning and open default silhouette", () => {
    expect(formatOpticalPosition({ x: 50, y: 24 })).toBe("50% 24%");
    expect(formatOpticalPosition({ x: 0.5, y: 0.2 })).toBe("50% 20%");
    expect(resolvePortraitFallbackInitial("  lin ")).toBe("L");
    expect(resolvePortraitFallbackInitial("   ")).toBeNull();

    const html = renderEn(
      <PortraitStage
        src="/portraits/ada.webp"
        alt="Ada"
        size={40}
        opticalCenter={{ x: 50, y: 20 }}
      />,
    );
    expect(html).toContain('data-slot="portrait-stage"');
    expect(html).toContain('data-shape="open"');
    expect(html).toContain('src="/portraits/ada.webp"');
    expect(html).toContain("object-position:50% 20%");
    expect(html).not.toContain('data-fallback=""');
  });

  it("renders a calm typographic initial or neutral icon fallback when src is missing or errors", () => {
    const initialFallback = renderEn(
      <PortraitStage src={null} alt="Ada" fallbackLabel="Ada" size={40} shape="soft-round" />,
    );
    expect(initialFallback).toContain('data-shape="soft-round"');
    expect(initialFallback).toContain('data-fallback=""');
    expect(initialFallback).toContain('data-slot="portrait-stage-initial"');
    expect(initialFallback).toContain(">A</span>");
    expect(initialFallback).not.toContain("<img");

    const iconFallback = renderEn(<PortraitStage src="" size={40} />);
    expect(iconFallback).toContain('data-slot="portrait-stage-fallback"');
    expect(iconFallback).toContain("<svg");
    expect(iconFallback).not.toContain("<img");
  });

  it("handles preloadPortraitImages safely without DOM globals", () => {
    expect(() =>
      preloadPortraitImages(["/portraits/ada.webp", "", "/portraits/ada.webp"]),
    ).not.toThrow();
  });

  it("frames headshot stages and fallbacks as circles while keeping full portraits unclipped", async () => {
    // @effect-diagnostics nodeBuiltinImport:off - verifies portrait CSS contract on disk.
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../../../src/ui/motion/motion.css", import.meta.url), "utf8");
    expect(css).toMatch(
      /\[data-slot="portrait-stage"\]\[data-variant="headshot"\]\s*\{[^}]*box-sizing:\s*border-box;[^}]*border-radius:\s*var\(--ex-radius-pill\)/s,
    );
    expect(css).toMatch(
      /\[data-slot="portrait-stage"\]\[data-variant="headshot"\]:not\(\[data-fallback\]\)\s*\{[^}]*padding:\s*8%\s+8%\s+0/s,
    );
    expect(css).toMatch(
      /\[data-slot="portrait-stage"\]\[data-variant="headshot"\]\s+\[data-slot="portrait-stage-image"\]\s*\{[^}]*object-fit:\s*contain;[^}]*object-position:\s*center bottom/s,
    );
    expect(css).toMatch(
      /\[data-slot="portrait-stage"\]\[data-variant="headshot"\]\s+\[data-slot="portrait-stage-fallback"\]\s*\{[^}]*border-radius:\s*var\(--ex-radius-pill\)/s,
    );
  });
});

describe("RevealDisclosure", () => {
  it("mounts content only while open", () => {
    const opened = renderEn(
      <RevealDisclosure open id="details">
        <span>Step output</span>
      </RevealDisclosure>,
    );
    expect(opened).toContain('data-slot="reveal-disclosure"');
    expect(opened).toContain('id="details"');
    expect(opened).toContain("Step output");

    const closed = renderEn(
      <RevealDisclosure open={false}>
        <span>Step output</span>
      </RevealDisclosure>,
    );
    expect(closed).not.toContain("Step output");
    expect(closed).not.toContain('data-slot="reveal-disclosure"');
  });
});
