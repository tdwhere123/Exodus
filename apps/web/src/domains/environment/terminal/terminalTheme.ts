import { DEFAULT_CLIENT_SETTINGS } from "@exodus/contracts/host";
import { useEffect, useState } from "react";
import {
  resolveTerminalFontPreference,
  resolveTerminalFontSizePreference,
  TYPOGRAPHY_ADVANCED_STORAGE_KEY,
} from "~/appearance/appearanceFonts";
import {
  readBrowserClientSettings,
  subscribeBrowserClientSettingsWrites,
} from "~/host/clientPersistenceStorage";
import type { TerminalColor, TerminalTheme } from "./terminalSurface";

const ANSI_VAR_NAMES = [
  "--terminal-ansi-0",
  "--terminal-ansi-1",
  "--terminal-ansi-2",
  "--terminal-ansi-3",
  "--terminal-ansi-4",
  "--terminal-ansi-5",
  "--terminal-ansi-6",
  "--terminal-ansi-7",
  "--terminal-ansi-8",
  "--terminal-ansi-9",
  "--terminal-ansi-10",
  "--terminal-ansi-11",
  "--terminal-ansi-12",
  "--terminal-ansi-13",
  "--terminal-ansi-14",
  "--terminal-ansi-15",
] as const;

let colorProbeContext: CanvasRenderingContext2D | null | undefined;

function readColorProbeContext(): CanvasRenderingContext2D | null {
  if (colorProbeContext !== undefined) return colorProbeContext;
  if (typeof document === "undefined") {
    colorProbeContext = null;
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  colorProbeContext = canvas.getContext("2d", { willReadFrequently: true });
  return colorProbeContext;
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

function resolveCssColorRgba(
  cssColor: string,
): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } | null {
  const trimmed = cssColor.trim();
  if (trimmed.length === 0) return null;
  const ctx = readColorProbeContext();
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = trimmed;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  const a = data[3] ?? 0;
  if (a === 0) return null;
  return { r: data[0] ?? 0, g: data[1] ?? 0, b: data[2] ?? 0, a };
}

function resolveCssColorBytes(cssColor: string, fallback: TerminalColor): TerminalColor {
  const rgba = resolveCssColorRgba(cssColor);
  return rgba ? { r: rgba.r, g: rgba.g, b: rgba.b } : fallback;
}

function resolveCssSelectionColor(cssColor: string): string | undefined {
  const rgba = resolveCssColorRgba(cssColor);
  if (!rgba) return undefined;
  const hexPrefix = String.fromCharCode(35);
  const base = `${hexPrefix}${toHexByte(rgba.r)}${toHexByte(rgba.g)}${toHexByte(rgba.b)}`;
  return rgba.a === 255 ? base : `${base}${toHexByte(rgba.a)}`;
}

function readTokenProperty(
  computed: CSSStyleDeclaration | null,
  rootComputed: CSSStyleDeclaration | null,
  property: string,
): string {
  const local = computed?.getPropertyValue(property).trim() ?? "";
  if (local.length > 0) return local;
  return rootComputed?.getPropertyValue(property).trim() ?? "";
}

function defaultContrastColor(isDark: boolean, foreground: boolean): TerminalColor {
  const value = foreground === isDark ? 236 : 24;
  return { r: value, g: value, b: value };
}

/**
 * Resolves the terminal palette strictly from computed `--terminal-*` and `--ex-*` CSS tokens.
 */
export function resolveTerminalThemeFromTokens(element: HTMLElement): TerminalTheme {
  const view =
    element.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  const root = element.ownerDocument?.documentElement ?? null;
  const isDark =
    root?.dataset.exodusTheme === "dark" ||
    root?.classList.contains("dark") === true ||
    element.closest("[data-exodus-theme]")?.getAttribute("data-exodus-theme") === "dark";

  if (!view || typeof view.getComputedStyle !== "function") {
    const background = defaultContrastColor(isDark, false);
    const foreground = defaultContrastColor(isDark, true);
    return { background, foreground, cursor: foreground };
  }

  const computed = view.getComputedStyle(element);
  const rootComputed = root ? view.getComputedStyle(root) : null;
  const backgroundFallback = defaultContrastColor(isDark, false);
  const foregroundFallback = defaultContrastColor(isDark, true);

  const background = resolveCssColorBytes(
    readTokenProperty(computed, rootComputed, "--terminal-background") ||
      readTokenProperty(computed, rootComputed, "--ex-canvas"),
    backgroundFallback,
  );
  const foreground = resolveCssColorBytes(
    readTokenProperty(computed, rootComputed, "--terminal-foreground") ||
      readTokenProperty(computed, rootComputed, "--ex-text"),
    foregroundFallback,
  );
  const cursor = resolveCssColorBytes(
    readTokenProperty(computed, rootComputed, "--terminal-cursor") ||
      readTokenProperty(computed, rootComputed, "--ex-accent"),
    foreground,
  );
  const selectionRaw =
    readTokenProperty(computed, rootComputed, "--terminal-selection-background") ||
    readTokenProperty(computed, rootComputed, "--ex-selection");
  const selectionBackground = resolveCssSelectionColor(selectionRaw);

  const palette = ANSI_VAR_NAMES.map((name, index) => {
    const token = readTokenProperty(computed, rootComputed, name);
    const fallback = index === 0 ? background : foreground;
    return resolveCssColorBytes(token, fallback);
  });

  return {
    background,
    foreground,
    cursor,
    palette,
    ...(selectionBackground !== undefined ? { selectionBackground } : {}),
  };
}

export interface TerminalFontPreferences {
  readonly fontFamily: string;
  readonly fontSize: number;
}

function readTerminalFontPreferences(): TerminalFontPreferences {
  const settings = readBrowserClientSettings() ?? DEFAULT_CLIENT_SETTINGS;
  let advancedTypography = false;
  try {
    if (typeof window !== "undefined") {
      advancedTypography = window.localStorage.getItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY) === "true";
    }
  } catch {
    advancedTypography = false;
  }
  return {
    fontFamily: resolveTerminalFontPreference({
      advanced: advancedTypography,
      code: settings.fontFamilyCode,
      terminal: settings.fontFamilyTerminal,
    }),
    fontSize: resolveTerminalFontSizePreference({
      advanced: advancedTypography,
      code: settings.fontSizeCode,
      terminal: settings.fontSizeTerminal,
    }),
  };
}

export function useTerminalFontPreferences(): TerminalFontPreferences {
  const [fonts, setFonts] = useState<TerminalFontPreferences>(() => readTerminalFontPreferences());

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribe to browser client settings and typography storage updates
  useEffect(() => {
    const refresh = () => {
      setFonts(readTerminalFontPreferences());
    };
    const stopClientSettings = subscribeBrowserClientSettingsWrites(refresh);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === TYPOGRAPHY_ADVANCED_STORAGE_KEY) {
        refresh();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      stopClientSettings();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return fonts;
}
