import {
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_INTERFACE_FONT_SIZE,
  DEFAULT_PROMPT_FONT_SIZE,
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MAX_PROMPT_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  MIN_PROMPT_FONT_SIZE,
  type ClientSettings,
} from "@exodus/contracts/host";

export const DEFAULT_SANS_FONT_STACK =
  '"Inter Variable", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif';

export const DEFAULT_CODE_FONT_STACK =
  '"JetBrains Mono Variable", "Noto Sans SC", ui-monospace, monospace';

export const TYPOGRAPHY_ADVANCED_STORAGE_KEY = "exodus:typography-advanced";

export function resolveTerminalFontPreference(input: {
  readonly advanced: boolean;
  readonly code: string;
  readonly terminal: string;
}): string {
  if (input.advanced) return input.terminal;
  return input.code;
}

export function resolveTerminalFontSizePreference(input: {
  readonly advanced: boolean;
  readonly code: number;
  readonly terminal: number;
}): number {
  if (input.advanced) return input.terminal;
  return input.code;
}

function quoteFontFamilyName(name: string): string {
  const bare = name.trim();
  if (bare.length === 0) return "";
  if (/^(['"]).*\1$/.test(bare)) return bare;
  if (/^[a-zA-Z][a-zA-Z0-9-]*$/.test(bare)) return bare;
  return `"${bare.replaceAll('"', "")}"`;
}

function cssFontFamilies(input: string): string | null {
  const families = input
    .split(",")
    .map(quoteFontFamilyName)
    .filter((name) => name.length > 0);
  return families.length > 0 ? families.join(", ") : null;
}

export function appearanceFontStack(custom: string, defaultStack: string): string {
  const families = cssFontFamilies(custom);
  return families === null ? defaultStack : `${families}, ${defaultStack}`;
}

export interface AppearanceFontPreferences {
  readonly sans: string;
  readonly code: string;
  readonly composer: string;
  readonly readingWeight?: ClientSettings["readingWeight"];
  readonly readingSpacing?: ClientSettings["readingSpacing"];
  readonly sizeInterface: number;
  readonly sizePrompt: number;
  readonly sizeCode: number;
  readonly smoothing: boolean;
  readonly separate: boolean;
}

/** Small type must not shrink hit targets or the rem-based reading measure. */
export function applyAppearanceFontVariables(
  root: HTMLElement,
  preferences: AppearanceFontPreferences,
): void {
  const families: ReadonlyArray<readonly [variable: string, custom: string, fallback: string]> = [
    ["--font-sans", preferences.sans, DEFAULT_SANS_FONT_STACK],
    ["--font-mono", preferences.code, DEFAULT_CODE_FONT_STACK],
    ["--font-composer", preferences.separate ? preferences.composer : "", "var(--font-sans)"],
  ];
  for (const [variable, custom, fallback] of families) {
    const list = cssFontFamilies(custom);
    if (list === null) {
      root.style.removeProperty(variable);
    } else {
      root.style.setProperty(variable, `${list}, ${fallback}`);
    }
  }

  const markerWidth = probeWidth(
    appearanceFontStack(preferences.sans, DEFAULT_SANS_FONT_STACK),
    LIST_MARKER_PROBE_TEXT,
  );
  if (markerWidth === null) {
    root.style.removeProperty("--list-marker-sans");
  } else {
    root.style.setProperty("--list-marker-sans", `${(markerWidth / PROBE_FONT_SIZE).toFixed(3)}em`);
  }

  const size = clampInterfaceFontSize(preferences.sizeInterface);
  root.style.fontSize = `${Math.max(16, size)}px`;
  root.style.setProperty("--desk-ui-size", `${size}px`);
  root.style.setProperty(
    "--desk-reading-weight",
    preferences.readingWeight === "medium" ? "var(--desk-medium)" : "var(--desk-regular)",
  );
  root.style.setProperty(
    "--desk-spacing",
    preferences.readingSpacing === "relaxed"
      ? "0.22"
      : preferences.readingSpacing === "compact"
        ? "-0.2"
        : "0",
  );
  if (preferences.sans.trim()) {
    root.style.setProperty(
      "--desk-ui-family",
      appearanceFontStack(preferences.sans, DEFAULT_SANS_FONT_STACK),
    );
    root.style.setProperty("--desk-regular", "400");
    root.style.setProperty("--desk-medium", "500");
    root.style.setProperty("--desk-semibold", "600");
  } else {
    for (const key of ["ui-family", "regular", "medium", "semibold"])
      root.style.removeProperty(`--desk-${key}`);
  }
  if (preferences.code.trim()) {
    root.style.setProperty(
      "--desk-code-family",
      appearanceFontStack(preferences.code, DEFAULT_CODE_FONT_STACK),
    );
  } else root.style.removeProperty("--desk-code-family");
  root.style.setProperty(
    "--font-size-prompt",
    preferences.separate ? `${clampPromptFontSize(preferences.sizePrompt)}px` : "var(--text-sm)",
  );
  const code = clampCodeFontSize(preferences.sizeCode);
  root.style.setProperty("--font-size-code", `${code}px`);
  root.style.setProperty("--diffs-font-size", `${code}px`);

  if (preferences.smoothing) {
    root.style.setProperty("-webkit-font-smoothing", "antialiased");
  } else {
    root.style.removeProperty("-webkit-font-smoothing");
  }
}

export interface AppearanceFontSyncInput {
  readonly getSettings: () => ClientSettings;
  readonly subscribeSettings: (listener: () => void) => () => void;
  readonly readAdvancedToggle: () => boolean;
  readonly subscribeAdvancedToggle: (listener: () => void) => () => void;
  readonly root?: HTMLElement | undefined;
}

/** Synchronizes client typography settings and advanced font toggle onto the document root. */
export function startAppearanceFontSync(input: AppearanceFontSyncInput): () => void {
  const root = input.root ?? (typeof document !== "undefined" ? document.documentElement : null);
  if (!root) return () => {};

  let applied: ClientSettings | null = null;
  let appliedSeparateFonts: boolean | null = null;

  const apply = () => {
    const settings = input.getSettings();
    const previous = applied;
    applied = settings;
    const separateFonts = input.readAdvancedToggle();
    const previousSeparateFonts = appliedSeparateFonts;
    appliedSeparateFonts = separateFonts;

    if (
      previous?.fontFamilySans !== settings.fontFamilySans ||
      previous.fontFamilyCode !== settings.fontFamilyCode ||
      previous.fontFamilyComposer !== settings.fontFamilyComposer ||
      previous.readingWeight !== settings.readingWeight ||
      previous.readingSpacing !== settings.readingSpacing ||
      previous.fontSizeInterface !== settings.fontSizeInterface ||
      previous.fontSizePrompt !== settings.fontSizePrompt ||
      previous.fontSizeCode !== settings.fontSizeCode ||
      previous.fontSmoothing !== settings.fontSmoothing ||
      previousSeparateFonts !== separateFonts
    ) {
      applyAppearanceFontVariables(root, {
        sans: settings.fontFamilySans,
        code: settings.fontFamilyCode,
        composer: settings.fontFamilyComposer,
        sizeInterface: settings.fontSizeInterface,
        readingWeight: settings.readingWeight,
        readingSpacing: settings.readingSpacing,
        sizePrompt: settings.fontSizePrompt,
        sizeCode: settings.fontSizeCode,
        smoothing: settings.fontSmoothing,
        separate: separateFonts,
      });
    }
  };

  const unsubscribeSettings = input.subscribeSettings(apply);
  const unsubscribeLocalStorage = input.subscribeAdvancedToggle(apply);
  apply();

  return () => {
    unsubscribeSettings();
    unsubscribeLocalStorage();
  };
}

function clampFontSize(value: number, minimum: number, maximum: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

function clampInterfaceFontSize(value: number): number {
  return clampFontSize(
    value,
    MIN_INTERFACE_FONT_SIZE,
    MAX_INTERFACE_FONT_SIZE,
    DEFAULT_INTERFACE_FONT_SIZE,
  );
}

function clampPromptFontSize(value: number): number {
  return clampFontSize(value, MIN_PROMPT_FONT_SIZE, MAX_PROMPT_FONT_SIZE, DEFAULT_PROMPT_FONT_SIZE);
}

function clampCodeFontSize(value: number): number {
  return clampFontSize(value, MIN_CODE_FONT_SIZE, MAX_CODE_FONT_SIZE, DEFAULT_CODE_FONT_SIZE);
}

const FONT_PROBE_TEXT = "mmmmmmmmMMWli1O0@# fjord";
// The widest single-digit `ol` marker; CSS can't measure it to size the list gutter.
const LIST_MARKER_PROBE_TEXT = "0. ";
const PROBE_FONT_SIZE = 16;
let fontProbeContext: CanvasRenderingContext2D | null | undefined;

function probeWidth(fontList: string, text = FONT_PROBE_TEXT): number | null {
  if (fontProbeContext === undefined) {
    fontProbeContext =
      typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
  }
  if (fontProbeContext === null) return null;
  fontProbeContext.font = `${PROBE_FONT_SIZE}px ${fontList}`;
  return fontProbeContext.measureText(text).width;
}

const MONOSPACE_PROBE_VARIANTS = ["normal 400", "normal 700", "italic 400", "italic 700"] as const;
const MONOSPACE_PROBE_GLYPHS = ["i", "M", "W", "0", "@", "#", ".", " "] as const;
const MONOSPACE_ADVANCE_TOLERANCE = 0.01;

function areFontAdvancesMonospace(advances: readonly number[]): boolean {
  const reference = advances[0];
  if (
    reference === undefined ||
    reference <= 0 ||
    advances.some((advance) => !Number.isFinite(advance) || advance <= 0)
  ) {
    return true;
  }
  return advances.every((advance) => Math.abs(advance - reference) < MONOSPACE_ADVANCE_TOLERANCE);
}

export function isMonospaceFamily(family: string): boolean {
  const families = cssFontFamilies(family);
  if (families === null) return true;
  try {
    if (fontProbeContext === undefined) {
      fontProbeContext =
        typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
    }
    if (fontProbeContext === null) return true;
    const context = fontProbeContext;
    for (const variant of MONOSPACE_PROBE_VARIANTS) {
      context.font = `${variant} 32px ${families}, monospace`;
      const advances = MONOSPACE_PROBE_GLYPHS.map((glyph) => context.measureText(glyph).width);
      if (!areFontAdvancesMonospace(advances)) return false;
    }
    return true;
  } catch {
    return true;
  }
}

export interface InstalledFontFamiliesResult {
  readonly families: readonly string[];
  readonly status: "granted" | "denied" | "unsupported";
}
