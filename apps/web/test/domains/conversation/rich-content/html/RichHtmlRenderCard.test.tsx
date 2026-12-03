import { ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  EXODUS_HTML_RENDER_TOKEN_MAP,
  RichHtmlRenderCard,
  hasActiveUserActivation,
  isAllowedHtmlRenderSrc,
  resolveExodusHtmlRenderTheme,
  resolveSafeExternalLinkUrl,
  validateRichHtmlRenderView,
  type RichHtmlRenderView,
} from "~/domains/conversation/rich-content/html/RichHtmlRenderCard";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

function stubGlobals(overrides: Record<string, unknown>): Disposable {
  for (const [key, value] of Object.entries(overrides)) {
    vi.stubGlobal(key, value);
  }
  return {
    [Symbol.dispose]: () => {
      vi.unstubAllGlobals();
    },
  };
}

describe("RichHtmlRenderCard", () => {
  it("derives theme variables from computed --ex-* tokens without hardcoded hex literals", () => {
    const tokenValues: Record<string, string> = {
      "--ex-canvas": "canvas-paper",
      "--ex-text": "ink-primary",
      "--ex-surface-subtle": "surface-subtle",
      "--ex-text-muted": "ink-muted",
      "--ex-surface": "surface-card",
      "--ex-border": "hairline-border",
      "--ex-control-border": "control-border",
      "--ex-focus-ring": "focus-ring",
      "--ex-action-bg": "action-bg",
      "--ex-action-fg": "action-fg",
      "--ex-accent": "sage-accent",
      "--ex-error": "error-token",
      "--ex-warning": "warning-token",
      "--ex-warning-text": "warning-ink",
      "--ex-diff-add": "diff-add",
      "--ex-diff-add-fg": "diff-add-ink",
      "--ex-info": "info-token",
      "--ex-code-bg": "code-bg",
      "--ex-graph-1": "sage-accent",
      "--ex-graph-2": "lane-2",
      "--ex-graph-3": "lane-3",
      "--ex-graph-4": "lane-4",
      "--ex-graph-5": "lane-5",
      "--ex-graph-6": "lane-6",
      "--ex-radius-card": "12px",
      "--ex-font-sans": "Inter Variable",
      "--ex-font-mono": "JetBrains Mono Variable",
    };

    const fakeShell = {
      closest: () => fakeShell,
      getAttribute: (name: string) => (name === "data-exodus-theme" ? "dark" : null),
    } as unknown as Element;

    using _stubs = stubGlobals({
      getComputedStyle: () => ({
        colorScheme: "dark",
        getPropertyValue: (name: string) => tokenValues[name] ?? "",
      }),
    });

    const theme = resolveExodusHtmlRenderTheme(fakeShell);
    expect(theme.appearance).toBe("dark");
    expect(theme.variables["--background"]).toBe("canvas-paper");
    expect(theme.variables["--foreground"]).toBe("ink-primary");
    expect(theme.variables["--card"]).toBe("surface-card");
    expect(theme.variables["--border"]).toBe("hairline-border");
    expect(theme.variables["--accent"]).toBe("sage-accent");
    expect(theme.variables["--muted"]).toBe("surface-subtle");
    expect(theme.variables["--destructive"]).toBe("error-token");
    expect(theme.variables["--chart-1"]).toBe("sage-accent");
    expect(theme.variables["--chart-6"]).toBe("lane-6");
    expect(theme.variables["--destructive-surface"]).toBe(
      "color-mix(in srgb, error-token 12%, surface-card)",
    );

    // Fallback when DOM/styles are unavailable still references --ex-* tokens directly.
    const fallbackTheme = resolveExodusHtmlRenderTheme(null);
    for (const [cssVar, exToken] of Object.entries(EXODUS_HTML_RENDER_TOKEN_MAP)) {
      expect(fallbackTheme.variables[cssVar]).toBe(`var(${exToken})`);
    }
  });

  it("renders sandboxed HtmlRenderFrame and replays identically from persisted RichHtmlRenderView", () => {
    const view: RichHtmlRenderView = {
      kind: "html_render",
      viewId: "html-view-1",
      replayKey: "replay-1",
      htmlRender: {
        attachmentId: "att-chart",
        title: "Latency Breakdown",
        height: 320,
        heights: [
          [360, 410],
          [728, 320],
        ],
      },
      src: "https://exodus.local/assets/att-chart.html",
      status: "ready",
    };

    const firstRender = render(<RichHtmlRenderCard view={view} />);
    const secondRender = render(<RichHtmlRenderCard view={view} />);

    expect(firstRender).toBe(secondRender);
    expect(firstRender).toContain('data-slot="rich-html-render-card"');
    expect(firstRender).toContain('data-slot="rich-html-render-topbar"');
    expect(firstRender).not.toContain('data-slot="rich-html-render-badge"');
    expect(firstRender).toContain('data-slot="rich-html-render-title">Latency Breakdown<');
    expect(firstRender).toContain('data-slot="rich-html-render-fullscreen"');
    expect(firstRender).not.toContain('data-slot="rich-html-render-open-panel"');
    expect(firstRender).toContain('data-attachment-id="att-chart"');
    expect(firstRender).toContain('data-frame-height="320"');
    expect(firstRender).toContain('sandbox="allow-scripts allow-forms"');
    expect(firstRender).toContain('referrerPolicy="no-referrer"');
    expect(firstRender).toContain('title="Latency Breakdown"');
    expect(firstRender).toContain("t3-theme=");
    expect(firstRender).toContain("t3-contain-scroll");
    expect(firstRender).toContain('aria-label="Open full screen"');
    expect(firstRender).not.toMatch(/<(?!iframe\b)[a-z0-9-]+[^>]*\stitle="/i);

    const withPanelRender = render(<RichHtmlRenderCard view={view} onOpenInPanel={vi.fn()} />);
    expect(withPanelRender).toContain('data-slot="rich-html-render-open-panel"');
    expect(withPanelRender).not.toMatch(/<(?!iframe\b)[a-z0-9-]+[^>]*\stitle="/i);
  });

  it("enforces user-activation and safe URL protocol checks", () => {
    expect(isAllowedHtmlRenderSrc("https://exodus.local/assets/a.html")).toBe(true);
    expect(isAllowedHtmlRenderSrc("blob:https://exodus.local/1234")).toBe(true);
    expect(isAllowedHtmlRenderSrc("data:text/html;charset=utf-8,%3Cp%3Eok%3C%2Fp%3E")).toBe(true);
    expect(isAllowedHtmlRenderSrc("/api/assets/att-1")).toBe(true);

    expect(isAllowedHtmlRenderSrc("javascript:alert(1)")).toBe(false);
    expect(isAllowedHtmlRenderSrc("data:image/png;base64,AAAA")).toBe(false);
    expect(isAllowedHtmlRenderSrc("//evil.example/payload.html")).toBe(false);
    expect(isAllowedHtmlRenderSrc("")).toBe(false);

    expect(resolveSafeExternalLinkUrl("https://example.com/docs")).toBe("https://example.com/docs");
    expect(resolveSafeExternalLinkUrl("javascript:alert(1)")).toBeNull();
    expect(resolveSafeExternalLinkUrl("data:text/html,hi")).toBeNull();

    {
      using _inactive = stubGlobals({ navigator: { userActivation: { isActive: false } } });
      expect(hasActiveUserActivation()).toBe(false);
    }
    {
      using _active = stubGlobals({ navigator: { userActivation: { isActive: true } } });
      expect(hasActiveUserActivation()).toBe(true);
    }
  });

  it("degrades cleanly on malformed, blocked, invalidated, or unavailable payloads", () => {
    const blocked = render(
      <RichHtmlRenderCard
        view={{
          kind: "html_render",
          viewId: "blocked-1",
          htmlRender: { attachmentId: "att-bad", title: "Untrusted", height: 200 },
          src: "javascript:alert(1)",
        }}
      />,
    );
    expect(blocked).toContain('data-slot="rich-html-render-fallback"');
    expect(blocked).toContain('data-reason="blocked"');
    expect(blocked).toContain("Blocked HTML preview: Untrusted");
    expect(blocked).not.toContain("<iframe");

    const invalidated = render(
      <RichHtmlRenderCard
        view={{
          kind: "html_render",
          viewId: "inv-1",
          htmlRender: { attachmentId: "att-old", title: "Old Report", height: 200 },
          src: null,
          status: "invalidated",
        }}
      />,
    );
    expect(invalidated).toContain('data-reason="invalidated"');
    expect(invalidated).toContain("Outdated HTML preview: Old Report");
    expect(invalidated).not.toContain("<iframe");

    const malformed = validateRichHtmlRenderView({
      kind: "html_render",
      viewId: "",
      htmlRender: { attachmentId: "", title: "Bad", height: Number.NaN },
      src: null,
    });
    expect(malformed.kind).toBe("degraded");
    if (malformed.kind === "degraded") {
      expect(malformed.reason).toBe("malformed");
    }

    const malformedHtml = render(<RichHtmlRenderCard view={{} as RichHtmlRenderView} />);
    expect(malformedHtml).toContain("Malformed HTML preview");
    expect(malformedHtml).not.toContain("<iframe");

    const unavailableResourceHtml = render(
      <RichHtmlRenderCard
        view={{
          kind: "html_render",
          viewId: "res-1",
          htmlRender: { attachmentId: "att-missing", title: "Metrics", height: 200 },
          src: null,
          status: "unavailable",
          fallbackResource: {
            kind: "file",
            projectId: ProjectId.make("proj-3"),
            path: "metrics/report.html",
          },
        }}
      />,
    );
    expect(unavailableResourceHtml).toContain('data-ex-resource-card=""');
    expect(unavailableResourceHtml).toContain("metrics/report.html");
    expect(unavailableResourceHtml).toContain("Unavailable");

    const loadingHtml = render(
      <RichHtmlRenderCard
        view={{
          kind: "html_render",
          viewId: "loading-1",
          htmlRender: { attachmentId: "att-pending", title: "Flamegraph", height: 260 },
          src: null,
          status: "loading",
        }}
      />,
    );
    expect(loadingHtml).toContain('data-slot="rich-html-render-loading"');
    expect(loadingHtml).toContain('data-slot="spinner"');
    expect(loadingHtml).toContain("Flamegraph");
  });
});
