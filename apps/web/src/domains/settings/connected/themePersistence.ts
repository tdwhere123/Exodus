import {
  DEFAULT_EXODUS_THEME_ID,
  isExodusThemeId,
  resolveExodusThemeAttributes,
  type ExodusThemeId,
} from "~/ui/theme";
import type { TypographyScale } from "../settingsTypes";
import {
  applyCustomThemeTokens,
  deriveExodusThemeTokens,
  type CustomExodusTheme,
} from "../theme-editor/exodusThemeEngine";

const PRESET_THEME_STORAGE_KEY = "exodus:settings:theme-id:v1";
const CUSTOM_THEMES_STORAGE_KEY = "exodus:settings:custom-themes:v1";
const ACTIVE_CUSTOM_THEME_STORAGE_KEY = "exodus:settings:active-custom-theme-id:v1";
const TYPOGRAPHY_SCALE_STORAGE_KEY = "exodus:settings:typography-scale:v1";
const REDUCED_MOTION_STORAGE_KEY = "exodus:settings:reduced-motion:v1";
const APPEARANCE_PREFS_STYLE_ATTR = "data-exodus-appearance-prefs";

const APPEARANCE_PREFS_CSS = `
:root[data-ex-text-scale="compact"] [data-exodus-shell] {
  --ex-text-display: 19px;
  --ex-text-title: 15px;
  --ex-text-body: 13.5px;
  --ex-text-ui: 12.5px;
  --ex-text-caption: 11.5px;
  --ex-text-micro: 10.5px;
}
:root[data-ex-text-scale="comfortable"] [data-exodus-shell] {
  --ex-text-display: 26px;
  --ex-text-title: 19px;
  --ex-text-body: 16.5px;
  --ex-text-ui: 15px;
  --ex-text-caption: 13.5px;
  --ex-text-micro: 12.5px;
}
:root[data-ex-reduced-motion="true"] [data-exodus-shell] {
  --ex-duration-micro: 0ms;
  --ex-duration-card: 0ms;
  --ex-duration-panel: 0ms;
  --ex-press-scale: 1;
}
`.trim();

function ensureAppearancePrefsStyleElement(root: HTMLElement | null): void {
  const doc = root?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const head = doc?.head;
  if (!head || typeof head.querySelector !== "function") return;
  let styleEl = head.querySelector<HTMLStyleElement>(`style[${APPEARANCE_PREFS_STYLE_ATTR}]`);
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.setAttribute(APPEARANCE_PREFS_STYLE_ATTR, "true");
    head.appendChild(styleEl);
  }
  if (styleEl.textContent !== APPEARANCE_PREFS_CSS) {
    styleEl.textContent = APPEARANCE_PREFS_CSS;
  }
}

export interface PersistedExodusThemeState {
  readonly presetThemeId: ExodusThemeId;
  readonly customThemes: ReadonlyArray<CustomExodusTheme>;
  readonly activeCustomThemeId: string | null;
  readonly typographyScale: TypographyScale;
  readonly reducedMotion: boolean;
}

function getSafeStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function resolveRootElement(targetRoot?: HTMLElement | null): HTMLElement | null {
  if (targetRoot) return targetRoot;
  if (typeof document === "undefined") return null;
  return document.documentElement;
}

const MANAGED_TOKEN_KEYS: ReadonlyArray<string> = [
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
];

function applyTokenPropsToRoot(
  root: HTMLElement | null,
  tokens: Readonly<Record<string, string>> | null,
): void {
  if (!root) return;
  for (const key of MANAGED_TOKEN_KEYS) {
    root.style.removeProperty(key);
  }
  if (!tokens) return;
  for (const [key, value] of Object.entries(tokens)) {
    if (key.startsWith("--")) {
      root.style.setProperty(key, value);
    }
  }
}

function applyThemeAttributes(root: HTMLElement | null, themeId: ExodusThemeId): void {
  if (!root) return;
  const attrs = resolveExodusThemeAttributes(themeId);
  for (const [key, value] of Object.entries(attrs)) {
    root.setAttribute(key, value);
  }
  root.classList?.toggle("dark", themeId === "dark");
}

function loadPersistedPresetTheme(storage?: Storage): ExodusThemeId {
  const store = getSafeStorage(storage);
  if (!store) return DEFAULT_EXODUS_THEME_ID;
  const raw = store.getItem(PRESET_THEME_STORAGE_KEY);
  return raw !== null && isExodusThemeId(raw) ? raw : DEFAULT_EXODUS_THEME_ID;
}

function loadPersistedCustomThemes(storage?: Storage): ReadonlyArray<CustomExodusTheme> {
  const store = getSafeStorage(storage);
  if (!store) return [];
  const raw = store.getItem(CUSTOM_THEMES_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is CustomExodusTheme =>
        entry !== null &&
        typeof entry === "object" &&
        typeof (entry as CustomExodusTheme).id === "string" &&
        typeof (entry as CustomExodusTheme).name === "string" &&
        typeof (entry as CustomExodusTheme).basePreset === "string" &&
        isExodusThemeId((entry as CustomExodusTheme).basePreset) &&
        typeof (entry as CustomExodusTheme).canvas === "string" &&
        typeof (entry as CustomExodusTheme).accent === "string",
    );
  } catch {
    return [];
  }
}

function loadPersistedActiveCustomThemeId(storage?: Storage): string | null {
  const store = getSafeStorage(storage);
  if (!store) return null;
  const raw = store.getItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY);
  return raw && raw.trim().length > 0 ? raw : null;
}

function loadPersistedTypographyScale(storage?: Storage): TypographyScale {
  const store = getSafeStorage(storage);
  if (!store) return "default";
  const raw = store.getItem(TYPOGRAPHY_SCALE_STORAGE_KEY);
  if (raw === "compact" || raw === "default" || raw === "comfortable") {
    return raw;
  }
  return "default";
}

function loadPersistedReducedMotion(storage?: Storage): boolean {
  const store = getSafeStorage(storage);
  if (!store) return false;
  return store.getItem(REDUCED_MOTION_STORAGE_KEY) === "true";
}

export function loadPersistedExodusThemeState(storage?: Storage): PersistedExodusThemeState {
  const customThemes = loadPersistedCustomThemes(storage);
  const rawActiveId = loadPersistedActiveCustomThemeId(storage);
  const activeCustomThemeId =
    rawActiveId && customThemes.some((theme) => theme.id === rawActiveId) ? rawActiveId : null;
  return {
    presetThemeId: loadPersistedPresetTheme(storage),
    customThemes,
    activeCustomThemeId,
    typographyScale: loadPersistedTypographyScale(storage),
    reducedMotion: loadPersistedReducedMotion(storage),
  };
}

export function applyExodusPresetTheme(
  themeId: ExodusThemeId,
  options?: {
    readonly root?: HTMLElement | null | undefined;
    readonly storage?: Storage | undefined;
  },
): void {
  const store = getSafeStorage(options?.storage);
  if (store) {
    store.setItem(PRESET_THEME_STORAGE_KEY, themeId);
    store.removeItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY);
  }
  const root = resolveRootElement(options?.root);
  applyCustomThemeTokens(null);
  applyTokenPropsToRoot(root, null);
  applyThemeAttributes(root, themeId);
}

export function applyCustomExodusTheme(
  theme: CustomExodusTheme,
  options?: {
    readonly root?: HTMLElement | null | undefined;
    readonly storage?: Storage | undefined;
  },
): Readonly<Record<string, string>> {
  const tokens = deriveExodusThemeTokens(theme);
  const root = resolveRootElement(options?.root);
  applyThemeAttributes(root, theme.basePreset);
  applyCustomThemeTokens(tokens, theme.customCss);
  applyTokenPropsToRoot(root, tokens);
  const store = getSafeStorage(options?.storage);
  if (store) {
    store.setItem(PRESET_THEME_STORAGE_KEY, theme.basePreset);
    store.setItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY, theme.id);
  }
  return tokens;
}

export function clearCustomExodusTheme(
  presetThemeId: ExodusThemeId = DEFAULT_EXODUS_THEME_ID,
  options?: {
    readonly root?: HTMLElement | null | undefined;
    readonly storage?: Storage | undefined;
  },
): void {
  const store = getSafeStorage(options?.storage);
  if (store) {
    store.removeItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY);
  }
  const root = resolveRootElement(options?.root);
  applyCustomThemeTokens(null);
  applyTokenPropsToRoot(root, null);
  applyThemeAttributes(root, presetThemeId);
}

export function persistCustomExodusTheme(
  theme: CustomExodusTheme,
  options?: {
    readonly storage?: Storage | undefined;
    readonly root?: HTMLElement | null | undefined;
    readonly activate?: boolean | undefined;
  },
): ReadonlyArray<CustomExodusTheme> {
  const existing = loadPersistedCustomThemes(options?.storage);
  const index = existing.findIndex((item) => item.id === theme.id);
  const next =
    index >= 0 ? existing.map((item, idx) => (idx === index ? theme : item)) : [...existing, theme];
  const store = getSafeStorage(options?.storage);
  if (store) {
    store.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(next));
  }
  if (options?.activate !== false) {
    applyCustomExodusTheme(theme, { root: options?.root, storage: options?.storage });
  }
  return next;
}

export function removePersistedCustomExodusTheme(
  themeId: string,
  fallbackPreset: ExodusThemeId = DEFAULT_EXODUS_THEME_ID,
  options?: {
    readonly storage?: Storage | undefined;
    readonly root?: HTMLElement | null | undefined;
  },
): ReadonlyArray<CustomExodusTheme> {
  const existing = loadPersistedCustomThemes(options?.storage);
  const next = existing.filter((item) => item.id !== themeId);
  const store = getSafeStorage(options?.storage);
  if (store) {
    store.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(next));
  }
  if (loadPersistedActiveCustomThemeId(options?.storage) === themeId) {
    clearCustomExodusTheme(fallbackPreset, options);
  }
  return next;
}

export function applyTypographyScalePreference(
  scale: TypographyScale,
  options?: {
    readonly root?: HTMLElement | null | undefined;
    readonly storage?: Storage | undefined;
  },
): void {
  const store = getSafeStorage(options?.storage);
  if (store) {
    store.setItem(TYPOGRAPHY_SCALE_STORAGE_KEY, scale);
  }
  const root = resolveRootElement(options?.root);
  if (root) {
    root.setAttribute("data-ex-text-scale", scale);
    root.setAttribute("data-text-scale", scale);
    const shells = root.querySelectorAll?.("[data-exodus-shell]") ?? [];
    for (const shell of shells) {
      shell.setAttribute("data-text-scale", scale);
    }
    ensureAppearancePrefsStyleElement(root);
  }
}

export function applyReducedMotionPreference(
  reducedMotion: boolean,
  options?: {
    readonly root?: HTMLElement | null | undefined;
    readonly storage?: Storage | undefined;
  },
): void {
  const store = getSafeStorage(options?.storage);
  if (store) {
    store.setItem(REDUCED_MOTION_STORAGE_KEY, reducedMotion ? "true" : "false");
  }
  const root = resolveRootElement(options?.root);
  if (root) {
    const flag = reducedMotion ? "true" : "false";
    root.setAttribute("data-ex-reduced-motion", flag);
    const shells = root.querySelectorAll?.("[data-exodus-shell]") ?? [];
    for (const shell of shells) {
      shell.setAttribute("data-ex-reduced-motion", flag);
    }
    ensureAppearancePrefsStyleElement(root);
  }
}

/** Rehydrates custom theme tokens, typography scale, and reduced motion at app boot. */
export function restorePersistedExodusAppearance(options?: {
  readonly root?: HTMLElement | null | undefined;
  readonly storage?: Storage | undefined;
}): PersistedExodusThemeState {
  const state = loadPersistedExodusThemeState(options?.storage);
  const activeCustomTheme =
    state.activeCustomThemeId !== null
      ? (state.customThemes.find((item) => item.id === state.activeCustomThemeId) ?? null)
      : null;
  if (activeCustomTheme) {
    applyCustomExodusTheme(activeCustomTheme, options);
  } else {
    applyExodusPresetTheme(state.presetThemeId, options);
  }
  applyTypographyScalePreference(state.typographyScale, options);
  applyReducedMotionPreference(state.reducedMotion, options);
  return state;
}
