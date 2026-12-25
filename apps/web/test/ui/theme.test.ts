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
} from "~/ui/theme";

const webSrcDir = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../src",
);
const uiDir = NodePath.join(webSrcDir, "ui");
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
    expect(DEFAULT_EXODUS_THEME_ID).toBe("grove");
    expect(EXODUS_THEME_IDS).toEqual(["ember", "grove", "ocean", "dark"]);

    for (const themeId of EXODUS_THEME_IDS) {
      expect(isExodusThemeId(themeId)).toBe(true);
      expect(isDarkExodusTheme(themeId)).toBe(themeId === "dark");
    }

    expect(isExodusThemeId("midnight")).toBe(false);
    expect(resolveExodusThemeAttributes()).toEqual({
      "data-exodus-shell": "",
      "data-exodus-theme": "grove",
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

    expect(tokensCss).toMatch(/--ex-canvas: #f9f7f2;/);
    expect(tokensCss).toMatch(/--ex-canvas: #090909;/);
    expect(tokensCss).toMatch(/--ex-rail: #000000;/);
    expect(tokensCss).toMatch(/--ex-accent: #82ba9c;/);
    expect(tokensCss).not.toMatch(/#346bf1/i);

    expect(tokensCss).toContain("prefers-reduced-motion: reduce");
    // Readable glass uses a solid base in every compositor, not a blur-dependent fallback.
    const readableGlass = tokensCss.match(/\.ex-surface-glass,[\s\S]*?\) \{([^}]+)\}/u)?.[1];
    expect(readableGlass).toContain("background-color: var(--ex-glass-base);");
    expect(readableGlass).toContain("background-image: var(--ex-glass-sheen);");
    expect(readableGlass).not.toContain("backdrop-filter");
    expect(tokensCss).toContain(".ex-surface-glass");
    expect(tokensCss).toContain(".ex-dropdown-glass");
    expect(tokensCss).toContain(".ex-scroll-fade");
    expect(tokensCss).toContain(".ex-avatar-stage");

    expect(indexCss).not.toContain("data-exodus-shell");
    expect(indexCss).toContain("--color-background: var(--ex-canvas);");
    expect(indexCss).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(|\boklab\(/iu);
    expect(indexCss).not.toMatch(/^\s*--(?:background|foreground|card|muted|border):/mu);

    const crateCss = NodeFS.readFileSync(NodePath.join(uiDir, "crate.css"), "utf8");
    expect(crateCss).toContain(":where(:root) {");
    expect(crateCss).toContain(":where(:root.dark) {");
    expect(crateCss).not.toMatch(/(?:^|\n)\s*:root(?:\.dark)?\s*\{/u);
    expect(tokensCss).toContain("--secondary: var(--ex-surface-subtle);");
    expect(tokensCss).toContain("--diff-addition-foreground: var(--ex-diff-add);");
    expect(tokensCss).toContain("--diff-deletion-foreground: var(--ex-diff-del);");
    expect(tokensCss).toContain("circle closest-side at 50% 50%");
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

  it("keeps fixed product text sizes in the shared scale, not in page styles", () => {
    const excluded = new Set([
      // The font specimen intentionally previews a range of concrete point sizes in its iframe.
      "domains/files/preview-core/media/FontViewer.tsx",
      "ui/typography.css",
    ]);
    const scattered = NodeFS.readdirSync(webSrcDir, { encoding: "utf8", recursive: true })
      .filter((entry) => /\.(?:css|tsx)$/.test(entry))
      .map((entry) => entry.replaceAll("\\", "/"))
      .filter((entry) => !entry.startsWith("gallery/") && !excluded.has(entry))
      .filter((entry) => {
        const contents = NodeFS.readFileSync(NodePath.join(webSrcDir, entry), "utf8");
        return /\bfont-size:\s*\d+(?:\.\d+)?(?:px|rem)\b|\btext-\[\d+(?:\.\d+)?(?:px|rem)\]/u.test(
          contents,
        );
      });
    expect(scattered).toEqual([]);
  });

  it("defines the six typography steps and four-tier motion tokens", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const crateCss = NodeFS.readFileSync(NodePath.join(uiDir, "crate.css"), "utf8");
    const typographyCss = NodeFS.readFileSync(NodePath.join(uiDir, "typography.css"), "utf8");
    const typography = {
      display: ["20px", "1.3"],
      title: ["16px", "1.4"],
      body: ["14.5px", "1.74"],
      ui: ["13px", "1.45"],
      caption: ["12px", "1.45"],
      micro: ["11px", "1.4"],
    };
    for (const [step, [size, leading]] of Object.entries(typography)) {
      expect(typographyCss).toContain(`--ex-text-${step}: ${size};`);
      expect(typographyCss).toContain(`--ex-leading-${step}: ${leading};`);
    }
    for (const css of [tokensCss, crateCss]) {
      expect(css).toContain("--ex-duration-micro: 150ms;");
      expect(css).toContain("--ex-duration-card: 220ms;");
      expect(css).toContain("--ex-duration-card-exit: 160ms;");
      expect(css).toContain("--ex-duration-panel: 260ms;");
      expect(css).toContain("--ex-ease-crisp: cubic-bezier(0.22, 1, 0.36, 1);");
      expect(css).toContain("--ex-ease-smooth: cubic-bezier(0.16, 1, 0.3, 1);");
      expect(css).toContain("--ex-ease-spatial: cubic-bezier(0.32, 0.72, 0, 1);");
      expect(css).toContain("--ex-ease-exit: cubic-bezier(0.4, 0, 1, 1);");
    }
    // Prevents infinite keyframes from strobing under in-app reduced motion.
    expect(tokensCss).toContain("animation-iteration-count: 1 !important;");
    expect(crateCss).not.toContain('data-visible-animation="running"');
    for (const weight of ["400", "500", "600"]) {
      expect(tokensCss).toMatch(new RegExp(`--ex-weight-\\w+: ${weight};`, "u"));
    }
    for (const radius of ["4px", "6px", "8px", "12px", "16px"]) {
      expect(tokensCss).toMatch(new RegExp(`--ex-radius-\\w+: ${radius};`, "u"));
    }
    expect(tokensCss).not.toMatch(/--ex-radius-\w+: (?:2|3|5|7|9|10|11|13|14|15)px;/u);
  });

  it("keeps body ink >= 10:1 and muted ink >= 4.5:1 on every reading surface of all four themes", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const palettes = readThemePalettes(tokensCss);
    expect(Object.keys(palettes).toSorted()).toEqual([...EXODUS_THEME_IDS].toSorted());

    for (const themeId of EXODUS_THEME_IDS) {
      const palette = palettes[themeId] ?? {};
      const ink = requireToken(palette, themeId, "text");
      const muted = requireToken(palette, themeId, "text-muted");
      for (const surface of BODY_SURFACES) {
        const ratio = contrastRatio(ink, requireToken(palette, themeId, surface));
        expect(ratio, `${themeId} body ink on --ex-${surface}`).toBeGreaterThanOrEqual(10);
      }
      for (const surface of MUTED_SURFACES) {
        const ratio = contrastRatio(muted, requireToken(palette, themeId, surface));
        expect(ratio, `${themeId} muted ink on --ex-${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps the selected segment lighter than its track in dark mode", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const dark = readThemePalettes(tokensCss).dark ?? {};
    const thumb = requireToken(dark, "dark", "segmented-thumb");
    const track = requireToken(dark, "dark", "segmented-track");

    expect(relativeLuminance(thumb)).toBeGreaterThan(relativeLuminance(track));
  });

  it("keeps warning text >= 4.5:1 on every chrome surface of all four themes", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const palettes = readThemePalettes(tokensCss);
    expect(tokensCss).toMatch(/:root \{[^}]*--ex-warning-text:/u);

    for (const themeId of EXODUS_THEME_IDS) {
      const palette = palettes[themeId] ?? {};
      const warningText = requireToken(palette, themeId, "warning-text");
      for (const surface of MUTED_SURFACES) {
        const ratio = contrastRatio(warningText, requireToken(palette, themeId, surface));
        expect(ratio, `${themeId} warning text on --ex-${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("declares every quiet diff token in the light and dark scopes and maps diff engine fills", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const blocks = readThemeBlocks(tokensCss);
    for (const scope of ["ember", "dark"]) {
      const body = blocks[scope] ?? "";
      for (const token of DIFF_TOKENS) {
        expect(body, `${scope} declares --ex-${token}`).toMatch(
          new RegExp(`--ex-${token}:\\s*[^;]+;`, "u"),
        );
      }
    }
    expect(tokensCss).toContain("--diff-addition-background: var(--ex-diff-add-bg);");
    expect(tokensCss).toContain("--diff-deletion-background: var(--ex-diff-del-bg);");
  });

  it("gives every theme six opaque commit-graph lanes led by its accent", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const palettes = readThemePalettes(tokensCss);
    for (const themeId of EXODUS_THEME_IDS) {
      const palette = palettes[themeId] ?? {};
      const lanes = GRAPH_LANES.map((lane) => requireToken(palette, themeId, lane));
      expect(new Set(lanes).size, `${themeId} lanes are distinct`).toBe(GRAPH_LANES.length);
      expect(lanes[0]).toBe(requireToken(palette, themeId, "accent"));
      for (const [index, lane] of lanes.entries()) {
        const ratio = contrastRatio(lane, requireToken(palette, themeId, "surface"));
        expect(ratio, `${themeId} --ex-graph-${index + 1} on surface`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("keeps diff counter ink >= 4.5:1 on the surface of all four themes", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    const palettes = readThemePalettes(tokensCss);
    for (const themeId of EXODUS_THEME_IDS) {
      // Light themes inherit the diff palette declared once on the Ember base scope.
      const palette = { ...(themeId === "dark" ? {} : palettes.ember), ...palettes[themeId] };
      const surface = requireToken(palette, themeId, "surface");
      for (const ink of ["diff-add-fg", "diff-del-fg"]) {
        const ratio = contrastRatio(requireToken(palette, themeId, ink), surface);
        expect(ratio, `${themeId} --ex-${ink} on surface`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("polishes text rendering and aligns numerals inside the shell", () => {
    const tokensCss = NodeFS.readFileSync(NodePath.join(uiDir, "tokens.css"), "utf8");
    expect(tokensCss).toContain("text-rendering: optimizeLegibility;");
    expect(tokensCss).toContain("-webkit-font-smoothing: antialiased;");
    expect(tokensCss).toContain("-moz-osx-font-smoothing: grayscale;");
    expect(tokensCss).toMatch(
      /\[data-exodus-shell\] :is\(time, kbd, data, \[data-ex-tabular\]\) \{\s*font-variant-numeric: tabular-nums;/u,
    );
  });
});

const BODY_SURFACES = ["canvas", "rail", "surface", "surface-subtle", "bubble-user", "code-bg"];
const MUTED_SURFACES = ["canvas", "rail", "surface", "surface-subtle"];
const DIFF_TOKENS = [
  "diff-add",
  "diff-add-fg",
  "diff-add-bg",
  "diff-add-emph",
  "diff-add-bar",
  "diff-del",
  "diff-del-fg",
  "diff-del-bg",
  "diff-del-emph",
  "diff-del-bar",
  "diff-hunk-bg",
  "diff-gutter-fg",
];
const GRAPH_LANES = ["graph-1", "graph-2", "graph-3", "graph-4", "graph-5", "graph-6"];

function readThemeBlocks(cssText: string): Record<string, string> {
  const blocks: Record<string, string> = {};
  const matches = cssText.matchAll(
    /\[data-exodus-shell\]\[data-exodus-theme="(\w+)"\]\s*\{([^}]*)\}/gu,
  );
  for (const [, themeId, body] of matches) {
    if (themeId && body !== undefined) blocks[themeId] = body;
  }
  return blocks;
}

function readThemePalettes(cssText: string): Record<string, Record<string, string>> {
  const palettes: Record<string, Record<string, string>> = {};
  for (const [themeId, body] of Object.entries(readThemeBlocks(cssText))) {
    const palette: Record<string, string> = {};
    for (const [, name, hex] of body.matchAll(/--ex-([\w-]+):\s*(#[0-9a-f]{6});/giu)) {
      if (name && hex) palette[name] = hex;
    }
    palettes[themeId] = palette;
  }
  return palettes;
}

function requireToken(palette: Record<string, string>, themeId: string, name: string): string {
  const value = palette[name];
  if (!value) throw new Error(`Theme ${themeId} is missing an opaque --ex-${name} token`);
  return value;
}

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [red = 0, green = 0, blue = 0] = channels;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
