/* oxlint-disable exodus/no-hardcoded-color-literals -- declarative Exodus preset palette table matching ui/tokens.css and contrast ink anchors */
import {
  contrastRatio,
  hexToHsv,
  hexToRgb,
  hsvToHex,
  mixHexColors,
  normalizeHexColor,
  relativeLuminance,
} from "~/ui/color-picker/colorMath";
import type { ExodusThemeId } from "~/ui/theme";

export interface ExodusThemePalette {
  readonly canvas: string;
  readonly rail: string;
  readonly surface: string;
  readonly surfaceSubtle: string;
  readonly text: string;
  readonly textMuted: string;
  readonly accent: string;
  readonly bubbleUser: string;
  readonly actionBg: string;
  readonly actionFg: string;
  readonly border: string;
  readonly codeBg: string;
}

export interface CustomExodusThemeOverrides {
  readonly rail?: string | undefined;
  readonly surface?: string | undefined;
  readonly text?: string | undefined;
  readonly textMuted?: string | undefined;
  readonly bubbleUser?: string | undefined;
}

export interface CustomExodusTheme {
  readonly id: string;
  readonly name: string;
  readonly basePreset: ExodusThemeId;
  readonly canvas: string;
  readonly accent: string;
  readonly overrides?: CustomExodusThemeOverrides | undefined;
  readonly customCss?: string | undefined;
}

/** Curated Exodus preset palette anchors matching `apps/web/src/ui/tokens.css`. */
export const EXODUS_BASE_PRESETS: Readonly<Record<ExodusThemeId, ExodusThemePalette>> = {
  ember: {
    canvas: "#f9f7f2",
    rail: "#f1ede4",
    surface: "#fcfbf8",
    surfaceSubtle: "#efeae0",
    text: "#221e19",
    textMuted: "#71675c",
    accent: "#9a5234",
    bubbleUser: "#ede7dc",
    actionBg: "#29231d",
    actionFg: "#faf8f3",
    border: "rgba(45, 36, 25, 0.095)",
    codeBg: "#f1ede3",
  },
  grove: {
    canvas: "#f6f8f5",
    rail: "#ecf1ea",
    surface: "#fafcfa",
    surfaceSubtle: "#e7ede5",
    text: "#1c2420",
    textMuted: "#5e6c65",
    accent: "#2c6a51",
    bubbleUser: "#e3ece5",
    actionBg: "#234537",
    actionFg: "#f6faf8",
    border: "rgba(26, 42, 33, 0.092)",
    codeBg: "#edf2ec",
  },
  ocean: {
    canvas: "#f6f8fa",
    rail: "#ecf0f4",
    surface: "#fafcfe",
    surfaceSubtle: "#e6ecf2",
    text: "#1b222a",
    textMuted: "#5e6a79",
    accent: "#325e88",
    bubbleUser: "#e3eaf2",
    actionBg: "#233b54",
    actionFg: "#f7f9fc",
    border: "rgba(24, 36, 50, 0.092)",
    codeBg: "#edf1f6",
  },
  dark: {
    canvas: "#090909",
    rail: "#000000",
    surface: "#0f0f0f",
    surfaceSubtle: "#161616",
    text: "#eceae4",
    textMuted: "#84817a",
    accent: "#82ba9c",
    bubbleUser: "#161616",
    actionBg: "#82ba9c",
    actionFg: "#0b1410",
    border: "rgba(255, 255, 255, 0.088)",
    codeBg: "#111111",
  },
};

const MANAGED_THEME_TOKEN_KEYS = [
  "--ex-canvas",
  "--ex-rail",
  "--ex-surface",
  "--ex-surface-subtle",
  "--ex-text",
  "--ex-text-muted",
  "--ex-accent",
  "--ex-action-bg",
  "--ex-action-fg",
  "--ex-bubble-user",
  "--ex-border",
  "--ex-code-bg",
  "--ex-glass-base",
  "--ex-graph-1",
] as const;

const CUSTOM_THEME_STYLE_ATTR = "data-exodus-custom-theme";
const LIGHT_SOFT_INK = "#f5f3ee";
const DARK_SOFT_INK = "#161412";
const PURE_WHITE = "#ffffff";
const PURE_BLACK = "#000000";

function pickHigherContrast(backgroundHex: string, first: string, second: string): string {
  return contrastRatio(first, backgroundHex) >= contrastRatio(second, backgroundHex)
    ? first
    : second;
}

function blendUntilContrast(
  candidateHex: string,
  targetHex: string,
  backgroundHex: string,
  minRatio: number,
): string {
  if (contrastRatio(candidateHex, backgroundHex) >= minRatio) {
    return candidateHex;
  }
  if (contrastRatio(targetHex, backgroundHex) < minRatio) {
    return targetHex;
  }
  let low = 0;
  let high = 1;
  let best = targetHex;
  for (let step = 0; step < 14; step += 1) {
    const mid = (low + high) / 2;
    const sample = mixHexColors(targetHex, candidateHex, mid);
    if (contrastRatio(sample, backgroundHex) >= minRatio) {
      best = sample;
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

function ensureAccessibleColor(
  candidateHex: string,
  backgroundHex: string,
  minRatio: number,
): string {
  if (contrastRatio(candidateHex, backgroundHex) >= minRatio) {
    return candidateHex;
  }
  const prefersLightInk = relativeLuminance(backgroundHex) < 0.22;
  const softTarget = prefersLightInk ? LIGHT_SOFT_INK : DARK_SOFT_INK;
  const hardTarget = prefersLightInk ? PURE_WHITE : PURE_BLACK;

  if (contrastRatio(softTarget, backgroundHex) >= minRatio) {
    return blendUntilContrast(candidateHex, softTarget, backgroundHex, minRatio);
  }
  if (contrastRatio(hardTarget, backgroundHex) >= minRatio) {
    return blendUntilContrast(candidateHex, hardTarget, backgroundHex, minRatio);
  }
  return pickHigherContrast(backgroundHex, PURE_WHITE, PURE_BLACK);
}

function tintNeutralFromCanvas(
  canvasHex: string,
  lightness: number,
  maxSaturation: number,
): string {
  const { h, s } = hexToHsv(canvasHex);
  return hsvToHex(h, Math.min(s, maxSaturation), lightness);
}

function resolveOptionalHex(raw: string | undefined): string | null {
  if (!raw) return null;
  return normalizeHexColor(raw);
}

function formatBorderFromInk(textHex: string, isDark: boolean): string {
  const rgb = hexToRgb(textHex);
  const alpha = isDark ? 0.092 : 0.095;
  if (!rgb) return isDark ? "rgba(255, 255, 255, 0.092)" : "rgba(34, 30, 25, 0.095)";
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

export function createCustomThemeDraft(
  basePreset: ExodusThemeId,
  existing?: CustomExodusTheme,
): CustomExodusTheme {
  if (existing) {
    return {
      ...existing,
      overrides: existing.overrides ? { ...existing.overrides } : undefined,
    };
  }
  const preset = EXODUS_BASE_PRESETS[basePreset];
  return {
    id: `custom-${Date.now()}`,
    name: "",
    basePreset,
    canvas: preset.canvas,
    accent: preset.accent,
  };
}

export function deriveThemePreviewPalette(theme: CustomExodusTheme): ExodusThemePalette {
  const base = EXODUS_BASE_PRESETS[theme.basePreset] ?? EXODUS_BASE_PRESETS.ember;
  const canvas = normalizeHexColor(theme.canvas) ?? base.canvas;
  const accent = normalizeHexColor(theme.accent) ?? base.accent;
  const isDark = relativeLuminance(canvas) < 0.22;

  const isExactBaseCanvas = canvas === base.canvas;
  const isExactBaseAccent = accent === base.accent;

  const derivedRail = isExactBaseCanvas
    ? base.rail
    : isDark
      ? mixHexColors(PURE_BLACK, canvas, 0.56)
      : mixHexColors(tintNeutralFromCanvas(canvas, 0.22, 0.14), canvas, 0.045);

  const derivedSurface = isExactBaseCanvas
    ? base.surface
    : isDark
      ? mixHexColors(PURE_WHITE, canvas, 0.036)
      : mixHexColors(PURE_WHITE, canvas, 0.62);

  const surfaceSubtle = isExactBaseCanvas
    ? base.surfaceSubtle
    : isDark
      ? mixHexColors(PURE_WHITE, canvas, 0.075)
      : mixHexColors(tintNeutralFromCanvas(canvas, 0.22, 0.16), canvas, 0.055);

  const codeBg = isExactBaseCanvas
    ? base.codeBg
    : isDark
      ? mixHexColors(PURE_WHITE, canvas, 0.045)
      : mixHexColors(tintNeutralFromCanvas(canvas, 0.22, 0.14), canvas, 0.04);

  const rail = resolveOptionalHex(theme.overrides?.rail) ?? derivedRail;
  const surface = resolveOptionalHex(theme.overrides?.surface) ?? derivedSurface;

  const derivedBubbleUser =
    isExactBaseCanvas && isExactBaseAccent
      ? base.bubbleUser
      : mixHexColors(accent, surfaceSubtle, isDark ? 0.08 : 0.09);
  const bubbleUser = resolveOptionalHex(theme.overrides?.bubbleUser) ?? derivedBubbleUser;

  const textOverride = resolveOptionalHex(theme.overrides?.text);
  const candidateText =
    textOverride ??
    (isExactBaseCanvas
      ? base.text
      : isDark
        ? tintNeutralFromCanvas(canvas, 0.93, 0.04)
        : tintNeutralFromCanvas(canvas, 0.14, 0.18));
  const textTargetRatio = textOverride ? 7.0 : 10.0;
  const textOnCanvas = ensureAccessibleColor(candidateText, canvas, textTargetRatio);
  const text = ensureAccessibleColor(textOnCanvas, surface, Math.min(textTargetRatio, 7.0));

  const mutedOverride = resolveOptionalHex(theme.overrides?.textMuted);
  const candidateMuted =
    mutedOverride ??
    (isExactBaseCanvas ? base.textMuted : mixHexColors(text, canvas, isDark ? 0.56 : 0.64));
  const mutedOnCanvas = ensureAccessibleColor(candidateMuted, canvas, 4.5);
  const textMuted = ensureAccessibleColor(mutedOnCanvas, surface, 4.5);

  const actionBg =
    isExactBaseCanvas && isExactBaseAccent
      ? base.actionBg
      : isDark
        ? accent
        : mixHexColors(accent, text, 0.32);

  const actionFgCandidate =
    isExactBaseCanvas && isExactBaseAccent
      ? base.actionFg
      : relativeLuminance(actionBg) > 0.32
        ? "#0b1410"
        : "#faf8f3";
  const actionFg = ensureAccessibleColor(actionFgCandidate, actionBg, 4.5);

  const border = isExactBaseCanvas ? base.border : formatBorderFromInk(text, isDark);

  return {
    canvas,
    rail,
    surface,
    surfaceSubtle,
    text,
    textMuted,
    accent,
    bubbleUser,
    actionBg,
    actionFg,
    border,
    codeBg,
  };
}

export function deriveExodusThemeTokens(theme: CustomExodusTheme): Record<string, string> {
  const palette = deriveThemePreviewPalette(theme);
  const isDark = relativeLuminance(palette.canvas) < 0.22;
  const glassBase = isDark
    ? palette.surfaceSubtle
    : mixHexColors(PURE_WHITE, palette.surface, 0.22);

  return {
    "--ex-canvas": palette.canvas,
    "--ex-rail": palette.rail,
    "--ex-surface": palette.surface,
    "--ex-surface-subtle": palette.surfaceSubtle,
    "--ex-text": palette.text,
    "--ex-text-muted": palette.textMuted,
    "--ex-accent": palette.accent,
    "--ex-action-bg": palette.actionBg,
    "--ex-action-fg": palette.actionFg,
    "--ex-bubble-user": palette.bubbleUser,
    "--ex-border": palette.border,
    "--ex-code-bg": palette.codeBg,
    "--ex-glass-base": glassBase,
    "--ex-graph-1": palette.accent,
  };
}

function collectTokenTargets(doc: Document): HTMLElement[] {
  const targets: HTMLElement[] = [doc.documentElement];
  for (const node of doc.querySelectorAll<HTMLElement>("[data-ex-specimen-root]")) {
    if (node !== doc.documentElement) {
      targets.push(node);
    }
  }
  return targets;
}

export function applyCustomThemeTokens(
  tokens: Record<string, string> | null,
  customCss?: string,
): void {
  if (typeof document === "undefined") return;

  const targets = collectTokenTargets(document);
  const existingStyle = document.head?.querySelector<HTMLStyleElement>(
    `style[${CUSTOM_THEME_STYLE_ATTR}]`,
  );

  if (!tokens) {
    for (const target of targets) {
      for (const key of MANAGED_THEME_TOKEN_KEYS) {
        target.style.removeProperty(key);
      }
    }
    existingStyle?.remove();
    return;
  }

  for (const target of targets) {
    for (const key of MANAGED_THEME_TOKEN_KEYS) {
      target.style.removeProperty(key);
    }
    for (const [key, value] of Object.entries(tokens)) {
      if (key.startsWith("--")) {
        target.style.setProperty(key, value);
      }
    }
  }

  if (!document.head) return;
  const styleEl = existingStyle ?? document.createElement("style");
  if (!existingStyle) {
    styleEl.setAttribute(CUSTOM_THEME_STYLE_ATTR, "");
    document.head.appendChild(styleEl);
  }

  const declarations = Object.entries(tokens)
    .filter(([key]) => key.startsWith("--"))
    .map(([key, value]) => `  ${key}: ${value};`)
    .join("\n");

  const blocks = [`:root,\n[data-exodus-shell]:not([data-ex-theme-preview]) {\n${declarations}\n}`];
  const trimmedCss = customCss?.trim();
  if (trimmedCss) {
    blocks.push(trimmedCss);
  }
  styleEl.textContent = blocks.join("\n\n");
}
