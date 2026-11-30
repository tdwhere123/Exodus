import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { Button } from "~/ui/primitives/button";
import { Badge } from "~/ui/primitives/badge";
import { Kbd } from "~/ui/primitives/kbd";
import { splitForMiddleTruncate } from "~/ui/layout/middle-truncate";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "~/ui/layout/tabs";
import {
  buildVisibleToastLayout,
  hasVisibleToastAction,
  shouldHideCollapsedToastContent,
  stackedThreadToast,
} from "~/ui/layout/toast";
import { formatFindCount, nextFindAnnouncement, stepFindIndex } from "~/ui/overlays/FindBar";
import {
  FLOATING_DETAILS_CARD_GAP,
  FLOATING_DETAILS_CARD_WIDTH,
  FloatingDetailsDivider,
  FloatingDetailsHeader,
  FloatingDetailsSection,
  resolveFloatingDetailsCardLayout,
  resolveFloatingDetailsDensity,
} from "~/ui/overlays/FloatingDetailsCard";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

describe("FloatingDetailsCard pure layout & density", () => {
  it("computes docked geometry when container clears content minimum width and falls back to null when narrow", () => {
    const docked = resolveFloatingDetailsCardLayout({
      container: { width: 1200, height: 760 },
      lane: { padding: 32, minContentWidth: 420 },
      topInset: 20,
    });
    expect(docked).toEqual({
      x: 1200 - FLOATING_DETAILS_CARD_WIDTH - FLOATING_DETAILS_CARD_GAP,
      right: FLOATING_DETAILS_CARD_GAP,
      width: FLOATING_DETAILS_CARD_WIDTH,
      y: FLOATING_DETAILS_CARD_GAP + 20,
      height: 760 - (FLOATING_DETAILS_CARD_GAP + 20) - FLOATING_DETAILS_CARD_GAP,
    });

    const tooNarrow = resolveFloatingDetailsCardLayout({
      container: { width: 680, height: 760 },
      lane: { padding: 32, minContentWidth: 420 },
    });
    expect(tooNarrow).toBeNull();

    const blockedTooShort = resolveFloatingDetailsCardLayout({
      container: { width: 1200, height: 760 },
      lane: { padding: 32, minContentWidth: 420 },
      blockedBottomY: 140,
    });
    expect(blockedTooShort).toBeNull();
  });

  it("honours a custom card width in docked geometry and the narrow-lane fallback", () => {
    const wide = resolveFloatingDetailsCardLayout({
      container: { width: 1200, height: 760 },
      lane: { padding: 32, minContentWidth: 420 },
      width: 308,
    });
    expect(wide).toMatchObject({
      x: 1200 - 308 - FLOATING_DETAILS_CARD_GAP,
      right: FLOATING_DETAILS_CARD_GAP,
      width: 308,
    });

    // 280px fits a 760px lane (760 - 280 - 12 - 16 - 32 = 420) but 308px does not.
    const lane = { padding: 32, minContentWidth: 420 };
    const container = { width: 760, height: 760 };
    expect(resolveFloatingDetailsCardLayout({ container, lane })?.width).toBe(
      FLOATING_DETAILS_CARD_WIDTH,
    );
    expect(resolveFloatingDetailsCardLayout({ container, lane, width: 308 })).toBeNull();
  });

  it("picks full, compact, or essential density from available height", () => {
    expect(resolveFloatingDetailsDensity(500, { full: 420, compact: 300 })).toBe("full");
    expect(resolveFloatingDetailsDensity(360, { full: 420, compact: 300 })).toBe("compact");
    expect(resolveFloatingDetailsDensity(240, { full: 420, compact: 300 })).toBe("essential");
  });
});

describe("FindBar pure counter & live announcement helpers", () => {
  it("wraps match indices and formats 1-based counters", () => {
    expect(stepFindIndex(0, 4, -1)).toBe(3);
    expect(stepFindIndex(3, 4, 1)).toBe(0);
    expect(stepFindIndex(2, 0, 1)).toBe(0);
    expect(formatFindCount(0, 0)).toBe("0/0");
    expect(formatFindCount(2, 5)).toBe("3/5");
  });

  it("announces provisional and settled results once per navigation", () => {
    const searching = nextFindAnnouncement(null, {
      navigationId: 1,
      text: "Searching…",
      settled: true,
      provisional: true,
    });
    expect(searching.text).toBe("Searching…");

    const settled = nextFindAnnouncement(searching, {
      navigationId: 1,
      text: "1/3",
      settled: true,
      provisional: false,
    });
    expect(settled.text).toBe("1/3");

    const backgroundRefresh = nextFindAnnouncement(settled, {
      navigationId: 1,
      text: "1/4",
      settled: true,
      provisional: false,
    });
    expect(backgroundRefresh).toBe(settled);
  });
});

describe("Layout and SSR markup primitives", () => {
  it("renders SSR HTML cleanly for Tabs, Button, Badge, Kbd, and ComposerSurface", () => {
    const html = renderToStaticMarkup(
      createElement(
        ComposerSurface.Shell,
        null,
        createElement(
          ComposerSurface.Host,
          null,
          createElement(
            ComposerSurface.Main,
            null,
            createElement(
              Tabs,
              { defaultValue: "one" },
              createElement(
                TabsList,
                null,
                createElement(TabsTab, { value: "one" }, "One"),
                createElement(TabsIndicator, null),
              ),
              createElement(TabsPanel, { value: "one" }, createElement(Button, null, "Go")),
            ),
            createElement(Badge, { variant: "info" }, "Ready"),
            createElement(Kbd, { variant: "outline" }, "Esc"),
          ),
        ),
      ),
    );
    expect(html).toContain('data-slot="composer-surface"');
    expect(html).toContain('data-slot="tabs"');
    expect(html).toContain('data-slot="button"');
    expect(html).toContain('data-slot="badge"');
    expect(html).toContain('data-slot="kbd"');
  });

  it("computes visible toast layout and stacked options without legacy stores", () => {
    expect(hasVisibleToastAction({ children: "Undo" })).toBe(true);
    expect(hasVisibleToastAction({ children: "" })).toBe(false);
    expect(shouldHideCollapsedToastContent(1, 3)).toBe(true);

    const layout = buildVisibleToastLayout([
      { height: 64 },
      { height: 48, transitionStatus: "ending" },
      { height: 52 },
    ]);
    expect(layout.frontmostHeight).toBe(64);
    expect(layout.items.map((item) => item.visibleIndex)).toEqual([0, 1, 1]);

    const payload = stackedThreadToast({
      type: "error",
      title: "Oops",
      description: "Details",
      actionVariant: "outline",
    });
    expect(payload.data?.actionLayout).toBe("stacked-end");
    expect(payload.data?.actionVariant).toBe("outline");
  });

  it("splits long paths at segment or word boundaries for MiddleTruncate", () => {
    expect(splitForMiddleTruncate("short.ts")).toBeNull();
    const split = splitForMiddleTruncate("apps/web/src/ui/overlays/FloatingDetailsCard.tsx");
    expect(split).not.toBeNull();
    expect(split?.tail).toContain("Card.tsx");
  });
});

describe("Signature floating surfaces SSR markup", () => {
  it("renders the companion card identity header, labelled sections and hairline dividers", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(FloatingDetailsHeader, {
          portrait: createElement("img", { alt: "", src: "portrait.webp" }),
          title: "Ada",
          subtitle: "Default bot",
          actions: createElement("button", { type: "button" }, "More"),
        }),
        createElement(FloatingDetailsDivider),
        createElement(FloatingDetailsSection, { label: "Context" }, "Row"),
        createElement(FloatingDetailsSection, null, "Unlabelled"),
      ),
    );
    expect(html).toContain('data-slot="floating-details-header"');
    expect(html).toContain('data-slot="floating-details-portrait"');
    expect(html).toContain("Ada");
    expect(html).toContain("Default bot");
    expect(html).toContain('role="separator"');
    expect(html.match(/role="group"/gu)).toHaveLength(2);
    expect(html.match(/aria-labelledby=/gu)).toHaveLength(1);
  });

  it("renders the banner drawer stack in order and the composer veil as decorative", () => {
    const html = renderToStaticMarkup(
      createElement(
        ComposerSurface.Shell,
        null,
        createElement(ComposerSurface.Veil),
        createElement(ComposerBanner.Stack, {
          items: [
            { id: "paused", content: createElement("span", null, "Queue paused") },
            { id: "notice", content: createElement("span", null, "Status notice") },
          ],
        }),
      ),
    );
    expect(html).toContain('data-slot="composer-veil"');
    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/data-slot="composer-banner-stack-item"/gu)).toHaveLength(2);
    expect(html.indexOf("Queue paused")).toBeLessThan(html.indexOf("Status notice"));

    const empty = renderToStaticMarkup(createElement(ComposerBanner.Stack, { items: [] }));
    expect(empty).toContain('data-slot="composer-banner-stack"');
    expect(empty).not.toContain("composer-banner-stack-item");
  });
});
