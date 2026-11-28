// @effect-diagnostics nodeBuiltinImport:off - verifies token and offline font CSS on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_EXODUS_THEME_ID,
  EXODUS_THEME_IDS,
  isDarkExodusTheme,
  isExodusThemeId,
  resolveExodusThemeAttributes,
} from "./theme";

const uiDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const webSrcDir = NodePath.resolve(uiDir, "..");
const fontsDir = NodePath.join(webSrcDir, "fonts");

function extractUnicodeRangeTokens(cssText: string): string[] {
  const matches = cssText.matchAll(/unicode-range:\s*([^;]+);/gu);
  const tokens: string[] = [];
  for (const match of matches) {
    const raw = match[1];
    if (!raw) continue;
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed) tokens.push(trimmed);
    }
  }
  return tokens;
}

describe("theme", () => {
  it("validates theme identifiers and distinguishes dark polarity", () => {
    expect(DEFAULT_EXODUS_THEME_ID).toBe("ember");
    expect(EXODUS_THEME_IDS).toEqual(["ember", "grove", "ocean", "dark"]);

    for (const themeId of EXODUS_THEME_IDS) {
      expect(isExodusThemeId(themeId)).toBe(true);
      expect(isDarkExodusTheme(themeId)).toBe(themeId === "dark");
    }

    expect(isExodusThemeId("midnight")).toBe(false);
    expect(resolveExodusThemeAttributes()).toEqual({
      "data-exodus-shell": "",
      "data-exodus-theme": "ember",
    });
    expect(resolveExodusThemeAttributes("dark")).toEqual({
      "data-exodus-shell": "",
      "data-exodus-theme": "dark",
    });
  });

  it("scopes tokens.css to [data-exodus-shell] with all four themes and zero legacy leakage", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const indexCss = NodeFS.readFileSync(NodePath.join(webSrcDir, "index.css"), "utf8");

    expect(tokensCss).toContain('@import "../fonts/ui-fonts.css";');
    expect(tokensCss).toContain("[data-exodus-shell]");
    for (const themeId of EXODUS_THEME_IDS) {
      expect(tokensCss).toContain(`[data-exodus-theme="${themeId}"]`);
    }

    expect(tokensCss).toContain("--ex-canvas: #f9f7f2;");
    expect(tokensCss).toContain("--ex-canvas: #090909;");
    expect(tokensCss).toContain("--ex-rail: #000000;");
    expect(tokensCss).toContain("--ex-accent: #82ba9c;");
    expect(tokensCss.toLowerCase()).not.toContain("#346bf1");

    expect(tokensCss).toContain("prefers-reduced-motion: reduce");
    expect(tokensCss).toContain("@supports not (backdrop-filter: blur(1px))");
    expect(tokensCss).toContain(".ex-surface-glass");
    expect(tokensCss).toContain(".ex-dropdown-glass");
    expect(tokensCss).toContain(".ex-scroll-fade");
    expect(tokensCss).toContain(".ex-avatar-stage");

    expect(indexCss).not.toContain("data-exodus-shell");
    expect(indexCss).not.toContain("--ex-canvas");
  });

  it("keeps offline CJK font CSS self-contained and excludes Basic Latin", () => {
    const uiFontsCss = NodeFS.readFileSync(NodePath.join(fontsDir, "ui-fonts.css"), "utf8");
    const readingFontsCss = NodeFS.readFileSync(
      NodePath.join(fontsDir, "reading-fonts.css"),
      "utf8",
    );

    expect(uiFontsCss).toContain('@import "@fontsource-variable/inter";');
    expect(uiFontsCss).toContain('@import "@fontsource-variable/jetbrains-mono";');
    expect(uiFontsCss).toContain('font-family: "Noto Sans SC";');
    expect(uiFontsCss).toContain("font-weight: 400 600;");
    expect(uiFontsCss).toContain("font-display: optional;");
    expect(uiFontsCss).not.toContain("LXGW WenKai Lite");
    expect(uiFontsCss).not.toMatch(/https?:\/\//u);
    expect(uiFontsCss).not.toContain("local(");

    expect(readingFontsCss).toContain('font-family: "LXGW WenKai Lite";');
    expect(readingFontsCss).not.toMatch(/https?:\/\//u);
    expect(readingFontsCss).not.toContain("local(");

    for (const cssText of [uiFontsCss, readingFontsCss]) {
      const ranges = extractUnicodeRangeTokens(cssText);
      expect(ranges.length).toBeGreaterThan(20);
      for (const range of ranges) {
        const hexBounds = range.replace(/^U\+/u, "").split("-");
        const lowerBound = Number.parseInt(hexBounds[0] ?? "0", 16);
        expect(lowerBound, `Basic Latin codepoint leaked into range ${range}`).toBeGreaterThan(
          0xff,
        );
      }

      const urls = [...cssText.matchAll(/url\("\.\/([^"]+)"\)/gu)];
      expect(urls.length).toBeGreaterThan(20);
      for (const urlMatch of urls) {
        const relPath = urlMatch[1];
        expect(relPath).toBeTruthy();
        expect(NodeFS.existsSync(NodePath.join(fontsDir, relPath ?? ""))).toBe(true);
      }
    }

    expect(NodeFS.existsSync(NodePath.join(fontsDir, "noto-sans-sc/OFL.txt"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(fontsDir, "lxgw-wenkai-lite/OFL.txt"))).toBe(true);
  });

  it("defines the six typography steps and three motion durations", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const typography = {
      display: ["20px", "1.3"],
      title: ["16px", "1.4"],
      body: ["14.5px", "1.74"],
      ui: ["13px", "1.45"],
      caption: ["12px", "1.45"],
      micro: ["11px", "1.4"],
    };
    for (const [step, [size, leading]] of Object.entries(typography)) {
      expect(tokensCss).toContain(`--ex-text-${step}: ${size};`);
      expect(tokensCss).toContain(`--ex-leading-${step}: ${leading};`);
    }
    expect(tokensCss).toContain("--ex-duration-micro: 140ms;");
    expect(tokensCss).toContain("--ex-duration-card: 200ms;");
    expect(tokensCss).toContain("--ex-duration-panel: 220ms;");
  });
});
