import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ExpandableSearch, resolveExpandableSearchEscape } from "~/ui/motion/ExpandableSearch";
import { HoverScatterStack, partitionScatterStackItems } from "~/ui/motion/HoverScatterStack";
import {
  CARD_EXIT_TRANSITION,
  CARD_TRANSITION,
  CRISP_TRANSITION,
  EXODUS_EASE_CRISP,
  EXODUS_EASE_EXIT,
  EXODUS_EASE_SMOOTH,
  EXODUS_EASE_SPATIAL,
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
  resolvePortraitMedia,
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
  it("exports calibrated 4-tier easing curves and transitions matching tokens.css 1:1", async () => {
    // @effect-diagnostics nodeBuiltinImport:off - verifies 1:1 CSS/JS motion token parity on disk.
    const { readFileSync } = await import("node:fs");
    const tokensCss = readFileSync(new URL("../../../src/ui/tokens.css", import.meta.url), "utf8");
    const motionCss = readFileSync(
      new URL("../../../src/ui/motion/motion.css", import.meta.url),
      "utf8",
    );

    expect(EXODUS_EASE_CRISP).toEqual([0.22, 1, 0.36, 1]);
    expect(EXODUS_EASE_SMOOTH).toEqual([0.16, 1, 0.3, 1]);
    expect(EXODUS_EASE_SPATIAL).toEqual([0.32, 0.72, 0, 1]);
    expect(EXODUS_EASE_EXIT).toEqual([0.4, 0, 1, 1]);

    expect(CRISP_TRANSITION.duration).toBe(0.15);
    expect(CARD_TRANSITION.duration).toBe(0.22);
    expect(CARD_EXIT_TRANSITION.duration).toBe(0.16);
    expect(PANEL_TRANSITION.duration).toBe(0.26);
    expect(SPRING_SNAP.type).toBe("spring");
    expect(SPRING_RING.type).toBe("spring");
    expect(SCATTER_TRANSITION.type).toBe("spring");

    expect(tokensCss).toContain(`--ex-ease-crisp: cubic-bezier(${EXODUS_EASE_CRISP.join(", ")});`);
    expect(tokensCss).toContain(
      `--ex-ease-smooth: cubic-bezier(${EXODUS_EASE_SMOOTH.join(", ")});`,
    );
    expect(tokensCss).toContain(
      `--ex-ease-spatial: cubic-bezier(${EXODUS_EASE_SPATIAL.join(", ")});`,
    );
    expect(tokensCss).toContain(`--ex-ease-exit: cubic-bezier(${EXODUS_EASE_EXIT.join(", ")});`);
    expect(tokensCss).toContain(
      `--ex-duration-micro: ${Math.round(CRISP_TRANSITION.duration * 1000)}ms;`,
    );
    expect(tokensCss).toContain(
      `--ex-duration-card: ${Math.round(CARD_TRANSITION.duration * 1000)}ms;`,
    );
    expect(tokensCss).toContain(
      `--ex-duration-card-exit: ${Math.round(CARD_EXIT_TRANSITION.duration * 1000)}ms;`,
    );
    expect(tokensCss).toContain(
      `--ex-duration-panel: ${Math.round(PANEL_TRANSITION.duration * 1000)}ms;`,
    );

    // ActivityShimmer restores readable ink under both OS and in-app reduced motion.
    expect(motionCss).toMatch(
      /:root\[data-ex-reduced-motion="true"\]\s*\[data-slot="activity-shimmer"\][\s\S]*?\{[^}]*animation:\s*none;[^}]*-webkit-text-fill-color:\s*currentcolor;[^}]*color:\s*var\(--ex-text\);/s,
    );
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
    expect(html).toContain("--portrait-inset:3.2px");
    expect(renderEn(<PortraitStage src="/portraits/ada.webp" size={48} />)).toContain(
      "--portrait-inset:3.84px",
    );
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

  it("supports multi-format portrait packs and semantic state attributes", () => {
    const videoPack = {
      kind: "video-loop" as const,
      posterSrc: "/portraits/mira-poster.webp",
      clips: {
        idle: { webm: "/portraits/mira-idle.webm" },
        thinking: { mp4: "/portraits/mira-think.mp4" },
      },
    };
    expect(
      resolvePortraitMedia({
        mediaPack: videoPack,
        activity: "thinking",
        reducedMotion: false,
      }).videoClip,
    ).toEqual({ mp4: "/portraits/mira-think.mp4" });
    expect(
      resolvePortraitMedia({
        mediaPack: videoPack,
        activity: "thinking",
        reducedMotion: true,
      }),
    ).toMatchObject({
      packKind: "video-loop",
      imageSrc: "/portraits/mira-poster.webp",
      videoClip: null,
    });
    const videoHtml = renderEn(
      <PortraitStage
        alt="Mira"
        size={52}
        surface="island"
        activity="thinking"
        gaze="up"
        reaction="curious"
        mediaPack={videoPack}
      />,
    );
    expect(videoHtml).toContain('data-portrait-activity="thinking"');
    expect(videoHtml).toContain('data-portrait-gaze="up"');
    expect(videoHtml).toContain('data-portrait-reaction="curious"');
    expect(videoHtml).toContain('data-portrait-surface="island"');
    expect(videoHtml).toContain('data-portrait-pack="video-loop"');
    expect(videoHtml).toContain('data-slot="portrait-stage-video"');
    expect(videoHtml).toContain('src="/portraits/mira-think.mp4"');

    const riveHtml = renderEn(
      <PortraitStage
        alt="Mira"
        size={52}
        mediaPack={{
          kind: "rive",
          src: "/portraits/mira.riv",
          stateMachine: "companion",
          posterSrc: "/portraits/mira-poster.webp",
        }}
      />,
    );
    expect(riveHtml).toContain('data-portrait-pack="rive"');
    expect(riveHtml).toContain('data-rive-src="/portraits/mira.riv"');
    expect(riveHtml).toContain('src="/portraits/mira-poster.webp"');
  });

  it("frames headshot stages and fallbacks as circles while keeping full portraits unclipped", async () => {
    // @effect-diagnostics nodeBuiltinImport:off - verifies portrait CSS contract on disk.
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../../../src/ui/motion/motion.css", import.meta.url), "utf8");
    expect(css).toMatch(
      /\[data-slot="portrait-stage"\]\[data-variant="headshot"\]\s*\{[^}]*box-sizing:\s*border-box;[^}]*border-radius:\s*var\(--ex-radius-pill\)/s,
    );
    expect(css).toMatch(
      /\[data-slot="portrait-stage"\]\[data-variant="headshot"\]:not\(\[data-fallback\]\)\s*\{[^}]*padding:\s*var\(--portrait-inset\)\s+var\(--portrait-inset\)\s+0/s,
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
