import {
  decodePalettePreferences,
  presetPreferences,
  paletteTheme,
  pigmentTokens,
  namedPigment,
  type PalettePreferences,
} from "./deskPalette";
import {
  DEFAULT_EXODUS_THEME_ID,
  DEFAULT_TYPOGRAPHY_SCALE,
  isExodusThemeId,
  isTypographyScale,
  resolveExodusAppearance,
  resolveExodusThemeAttributes,
  type ExodusThemeId,
  type ResolvedAppearance,
  type TypographyScale,
} from "~/ui/theme";
import {
  MANAGED_THEME_TOKEN_KEYS,
  applyCustomThemeTokens,
  deriveExodusThemeTokens,
  type CustomExodusTheme,
} from "./themeEngine";
import { getPlatformBridge } from "../platform/platformBridge";

export const PRESET_THEME_STORAGE_KEY = "exodus:settings:theme-id:v1";
const PALETTES_KEY = "exodus:settings:palettes:v1";
const CUSTOM_THEMES_STORAGE_KEY = "exodus:settings:custom-themes:v1";
export const ACTIVE_CUSTOM_THEME_STORAGE_KEY = "exodus:settings:active-custom-theme-id:v1";
export const TYPOGRAPHY_SCALE_STORAGE_KEY = "exodus:settings:typography-scale:v1";
export const REDUCED_MOTION_STORAGE_KEY = "exodus:settings:reduced-motion:v1";

const APPEARANCE_STORAGE_KEYS = new Set<string>([
  PRESET_THEME_STORAGE_KEY,
  PALETTES_KEY,
  CUSTOM_THEMES_STORAGE_KEY,
  ACTIVE_CUSTOM_THEME_STORAGE_KEY,
  TYPOGRAPHY_SCALE_STORAGE_KEY,
  REDUCED_MOTION_STORAGE_KEY,
]);

const THEME_COLOR_META_NAME = "theme-color";
const DYNAMIC_THEME_COLOR_SELECTOR = `meta[name="${THEME_COLOR_META_NAME}"][data-dynamic-theme-color="true"]`;

export interface ThemeSnapshot {
  readonly theme: ExodusThemeId;
  readonly resolvedTheme: ResolvedAppearance;
}

export interface PersistedExodusThemeState {
  readonly palettes: PalettePreferences;
  readonly presetThemeId: ExodusThemeId;
  readonly customThemes: ReadonlyArray<CustomExodusTheme>;
  readonly activeCustomThemeId: string | null;
  readonly typographyScale: TypographyScale;
  readonly reducedMotion: boolean;
}

export interface AppearanceRuntimeSnapshot extends PersistedExodusThemeState {
  readonly theme: ExodusThemeId;
  readonly resolvedTheme: ResolvedAppearance;
}

export interface AppearanceTargetOptions {
  readonly root?: HTMLElement | null | undefined;
  readonly storage?: Storage | undefined;
}

const DEFAULT_THEME_SNAPSHOT: ThemeSnapshot = {
  theme: DEFAULT_EXODUS_THEME_ID,
  resolvedTheme: resolveExodusAppearance(DEFAULT_EXODUS_THEME_ID),
};

const DEFAULT_APPEARANCE_SNAPSHOT: AppearanceRuntimeSnapshot = {
  theme: DEFAULT_EXODUS_THEME_ID,
  resolvedTheme: resolveExodusAppearance(DEFAULT_EXODUS_THEME_ID),
  presetThemeId: DEFAULT_EXODUS_THEME_ID,
  palettes: presetPreferences(DEFAULT_EXODUS_THEME_ID),
  customThemes: [],
  activeCustomThemeId: null,
  typographyScale: DEFAULT_TYPOGRAPHY_SCALE,
  reducedMotion: false,
};

const listeners = new Set<() => void>();
let cachedThemeSnapshot: ThemeSnapshot = DEFAULT_THEME_SNAPSHOT;
let cachedAppearanceSnapshot: AppearanceRuntimeSnapshot = DEFAULT_APPEARANCE_SNAPSHOT;
let cachedCustomThemesRaw: string | null = null;
let cachedCustomThemesParsed: ReadonlyArray<CustomExodusTheme> = [];
let lastDesktopTheme: ResolvedAppearance | null = null;
let lastSyncedDocumentTheme: ExodusThemeId | null = null;
let lastSyncedReducedMotion: boolean | null = null;
let stopObservers: (() => void) | null = null;
let appStarted = false;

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

function isLiveDocumentTarget(
  root: HTMLElement | null,
  options?: AppearanceTargetOptions,
): boolean {
  return (
    !options?.storage &&
    typeof document !== "undefined" &&
    root !== null &&
    root === document.documentElement
  );
}

function emitChange(): void {
  for (const listener of listeners) listener();
}

function normalizeThemeColor(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase();
  if (
    !normalized ||
    normalized === "transparent" ||
    normalized === "rgba(0, 0, 0, 0)" ||
    normalized === "rgba(0 0 0 / 0)"
  ) {
    return null;
  }
  return value?.trim() ?? null;
}

function ensureThemeColorMetaTag(): HTMLMetaElement {
  const existing = document.querySelector<HTMLMetaElement>(DYNAMIC_THEME_COLOR_SELECTOR);
  if (existing) return existing;
  const element = document.createElement("meta");
  element.name = THEME_COLOR_META_NAME;
  element.setAttribute("data-dynamic-theme-color", "true");
  document.head.append(element);
  return element;
}

export function syncBrowserChromeTheme(): void {
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return;
  const shell =
    document.querySelector<HTMLElement>("[data-exodus-shell]") ?? document.documentElement;
  const tokenColor = normalizeThemeColor(getComputedStyle(shell).getPropertyValue("--ex-canvas"));
  const bodyColor = document.body
    ? normalizeThemeColor(getComputedStyle(document.body).backgroundColor)
    : null;
  const backgroundColor = tokenColor ?? bodyColor;
  if (!backgroundColor) return;

  document.documentElement.style.backgroundColor = backgroundColor;
  if (document.body) {
    document.body.style.backgroundColor = backgroundColor;
  }
  const metas = document.querySelectorAll<HTMLMetaElement>(`meta[name="${THEME_COLOR_META_NAME}"]`);
  if (metas.length === 0) {
    ensureThemeColorMetaTag().setAttribute("content", backgroundColor);
    return;
  }
  for (const meta of metas) {
    meta.setAttribute("content", backgroundColor);
  }
}

function syncDesktopTheme(resolvedTheme: ResolvedAppearance): void {
  if (typeof window === "undefined") return;
  const bridge = getPlatformBridge();
  if (!bridge.isDesktop || lastDesktopTheme === resolvedTheme) {
    return;
  }
  lastDesktopTheme = resolvedTheme;
  void Promise.resolve(bridge.setTheme(resolvedTheme)).catch(() => {
    if (lastDesktopTheme === resolvedTheme) {
      lastDesktopTheme = null;
    }
  });
}

function syncDocumentAppearance(theme: ExodusThemeId): void {
  if (typeof document === "undefined") return;
  lastSyncedDocumentTheme = theme;
  const resolvedTheme = resolveExodusAppearance(theme);
  document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
  syncBrowserChromeTheme();
  syncDesktopTheme(resolvedTheme);
}

function applyTokenPropsToRoot(
  root: HTMLElement | null,
  tokens: Readonly<Record<string, string>> | null,
): void {
  if (!root) return;
  for (const key of MANAGED_THEME_TOKEN_KEYS) {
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

function readDocumentThemeId(): ExodusThemeId | null {
  if (typeof document === "undefined") return null;
  const raw = document.documentElement.getAttribute("data-exodus-theme");
  return raw !== null && isExodusThemeId(raw) ? raw : null;
}

function readDocumentReducedMotion(): boolean | null {
  if (typeof document === "undefined") return null;
  const raw = document.documentElement.getAttribute("data-ex-reduced-motion");
  if (raw === "true") return true;
  if (raw === "false") return false;
  return null;
}

function loadPersistedPresetTheme(storage?: Storage): ExodusThemeId | null {
  const store = getSafeStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(PRESET_THEME_STORAGE_KEY);
    return raw !== null && isExodusThemeId(raw) ? raw : null;
  } catch {
    return null;
  }
}

function parseCustomThemes(raw: string | null): ReadonlyArray<CustomExodusTheme> {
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

function loadPersistedCustomThemes(storage?: Storage): ReadonlyArray<CustomExodusTheme> {
  const store = getSafeStorage(storage);
  if (!store) return [];
  let raw: string | null;
  try {
    raw = store.getItem(CUSTOM_THEMES_STORAGE_KEY);
  } catch {
    return [];
  }
  if (!storage && typeof window !== "undefined") {
    if (raw === cachedCustomThemesRaw) {
      return cachedCustomThemesParsed;
    }
    cachedCustomThemesRaw = raw;
    cachedCustomThemesParsed = parseCustomThemes(raw);
    return cachedCustomThemesParsed;
  }
  return parseCustomThemes(raw);
}

function loadPersistedActiveCustomThemeId(storage?: Storage): string | null {
  const store = getSafeStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY);
    return raw && raw.trim().length > 0 ? raw : null;
  } catch {
    return null;
  }
}

function loadPersistedTypographyScale(storage?: Storage): TypographyScale {
  const store = getSafeStorage(storage);
  if (!store) return DEFAULT_TYPOGRAPHY_SCALE;
  try {
    const raw = store.getItem(TYPOGRAPHY_SCALE_STORAGE_KEY);
    return raw !== null && isTypographyScale(raw) ? raw : DEFAULT_TYPOGRAPHY_SCALE;
  } catch {
    return DEFAULT_TYPOGRAPHY_SCALE;
  }
}

function loadPersistedReducedMotion(storage?: Storage): boolean {
  const store = getSafeStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(REDUCED_MOTION_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

let lastPalette:
  | { raw: string | null; preset: ExodusThemeId; value: PalettePreferences }
  | undefined;
function readPalettes(preset: ExodusThemeId, storage?: Storage) {
  let raw = null;
  try {
    raw = getSafeStorage(storage)?.getItem(PALETTES_KEY) ?? null;
    if (lastPalette?.raw === raw && lastPalette.preset === preset) return lastPalette.value;
    const value = raw && decodePalettePreferences(raw);
    if (value) {
      lastPalette = { raw, preset, value };
      return value;
    }
  } catch {
    /* A corrupt or inaccessible local palette must not block startup. */
  }
  const value = presetPreferences(preset);
  lastPalette = { raw, preset, value };
  return value;
}
function paletteScheme(prefs: PalettePreferences) {
  return prefs.mode === "system"
    ? typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light"
    : prefs.mode;
}
function resolvedPreset(prefs: PalettePreferences) {
  const scheme = paletteScheme(prefs);
  return paletteTheme(scheme, prefs.choices[scheme]);
}

function syncPalette(root: HTMLElement | null, prefs?: PalettePreferences) {
  if (!root) return;
  root.removeAttribute("data-desk-palette");
  root.style.removeProperty("--desk-material");
  for (const scheme of ["light", "dark"])
    for (const field of ["tint", "accent"])
      root.style.removeProperty("--desk-" + scheme + "-" + field);
  if (!prefs) return;
  const scheme = paletteScheme(prefs);
  const id = prefs.choices[scheme];
  root.setAttribute("data-desk-palette", id);
  const theme = prefs.custom.find((t) => t.id === id);
  for (const [key, value] of Object.entries(
    pigmentTokens(scheme, theme?.[scheme] ?? namedPigment(id, scheme), theme?.strength),
  )) {
    root.style.setProperty(key, value);
  }
}

export function loadPersistedExodusThemeState(storage?: Storage): PersistedExodusThemeState {
  const customThemes = loadPersistedCustomThemes(storage);
  const rawActiveId = loadPersistedActiveCustomThemeId(storage);
  const activeCustomThemeId =
    rawActiveId && customThemes.some((theme) => theme.id === rawActiveId) ? rawActiveId : null;
  const preset = loadPersistedPresetTheme(storage) ?? DEFAULT_EXODUS_THEME_ID;
  const palettes = readPalettes(preset, storage);
  return {
    palettes,
    presetThemeId: activeCustomThemeId ? preset : resolvedPreset(palettes),
    customThemes,
    activeCustomThemeId,
    typographyScale: loadPersistedTypographyScale(storage),
    reducedMotion: loadPersistedReducedMotion(storage),
  };
}

function readCurrentThemeId(): ExodusThemeId {
  return readDocumentThemeId() ?? loadPersistedPresetTheme() ?? DEFAULT_EXODUS_THEME_ID;
}

function syncPresetThemeDom(
  themeId: ExodusThemeId,
  options?: AppearanceTargetOptions,
  notify = true,
  palettes?: PalettePreferences,
): void {
  const root = resolveRootElement(options?.root);
  const live = isLiveDocumentTarget(root, options);
  if (live) {
    applyCustomThemeTokens(null);
  }
  applyTokenPropsToRoot(root, null);
  applyThemeAttributes(root, themeId);
  syncPalette(root, palettes);
  if (live) {
    syncDocumentAppearance(themeId);
    if (notify) emitChange();
  }
}

function syncCustomThemeDom(
  theme: CustomExodusTheme,
  options?: AppearanceTargetOptions,
  notify = true,
): Readonly<Record<string, string>> {
  const tokens = deriveExodusThemeTokens(theme);
  const root = resolveRootElement(options?.root);
  const live = isLiveDocumentTarget(root, options);
  applyThemeAttributes(root, theme.basePreset);
  syncPalette(root);
  if (live) {
    applyCustomThemeTokens(tokens, theme.customCss);
  }
  applyTokenPropsToRoot(root, tokens);
  if (live) {
    syncDocumentAppearance(theme.basePreset);
    if (notify) emitChange();
  }
  return tokens;
}

function syncTypographyScaleDom(
  scale: TypographyScale,
  options?: AppearanceTargetOptions,
  notify = true,
): void {
  const root = resolveRootElement(options?.root);
  if (!root) return;
  root.setAttribute("data-ex-text-scale", scale);
  root.setAttribute("data-text-scale", scale);
  const shells = root.querySelectorAll?.("[data-exodus-shell]") ?? [];
  for (const shell of shells) {
    shell.setAttribute("data-text-scale", scale);
  }
  if (notify && isLiveDocumentTarget(root, options)) {
    emitChange();
  }
}

function syncReducedMotionDom(
  reducedMotion: boolean,
  options?: AppearanceTargetOptions,
  notify = true,
): void {
  const root = resolveRootElement(options?.root);
  if (!root) return;
  const flag = reducedMotion ? "true" : "false";
  root.setAttribute("data-ex-reduced-motion", flag);
  const shells = root.querySelectorAll?.("[data-exodus-shell]") ?? [];
  for (const shell of shells) {
    shell.setAttribute("data-ex-reduced-motion", flag);
  }
  if (isLiveDocumentTarget(root, options)) {
    lastSyncedReducedMotion = reducedMotion;
    if (notify) emitChange();
  }
}

/** Previews a draft custom theme or restores a fallback preset on the live DOM without mutating storage. */
export function previewCustomExodusThemeDom(
  theme: CustomExodusTheme | null,
  fallbackPreset: ExodusThemeId = DEFAULT_EXODUS_THEME_ID,
): void {
  const previousTheme = readDocumentThemeId();
  const nextTheme = theme ? theme.basePreset : fallbackPreset;
  const notify = previousTheme !== nextTheme;
  if (theme) {
    syncCustomThemeDom(theme, undefined, notify);
    return;
  }
  syncPresetThemeDom(fallbackPreset, undefined, notify, readPalettes(fallbackPreset));
}

export function applyExodusPresetTheme(
  themeId: ExodusThemeId,
  options?: AppearanceTargetOptions,
): void {
  applyPalettePreferences(
    presetPreferences(themeId, readPalettes(themeId, options?.storage)),
    options,
  );
}

export function applyPalettePreferences(
  palettes: PalettePreferences,
  options?: AppearanceTargetOptions,
): void {
  const themeId = resolvedPreset(palettes);
  const store = getSafeStorage(options?.storage);
  if (store) {
    try {
      store.setItem(PALETTES_KEY, JSON.stringify(palettes));
      store.setItem(PRESET_THEME_STORAGE_KEY, themeId);
      store.removeItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY);
    } catch {
      // Ignore storage write failures when applying attributes in memory.
    }
  }
  syncPresetThemeDom(themeId, options, true, palettes);
}

export function applyCustomExodusTheme(
  theme: CustomExodusTheme,
  options?: AppearanceTargetOptions,
): Readonly<Record<string, string>> {
  const store = getSafeStorage(options?.storage);
  if (store) {
    try {
      if (!loadPersistedCustomThemes(options?.storage).some((item) => item.id === theme.id))
        store.setItem(
          PALETTES_KEY,
          JSON.stringify(
            presetPreferences(theme.basePreset, readPalettes(theme.basePreset, options?.storage)),
          ),
        );
      store.setItem(PRESET_THEME_STORAGE_KEY, theme.basePreset);
      store.setItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY, theme.id);
    } catch {
      // Ignore storage write failures when applying tokens in memory.
    }
  }
  return syncCustomThemeDom(theme, options, true);
}

export function clearCustomExodusTheme(
  presetThemeId: ExodusThemeId = DEFAULT_EXODUS_THEME_ID,
  options?: AppearanceTargetOptions,
): void {
  applyExodusPresetTheme(presetThemeId, options);
}

export function persistCustomExodusTheme(
  theme: CustomExodusTheme,
  options?: AppearanceTargetOptions & { readonly activate?: boolean | undefined },
): ReadonlyArray<CustomExodusTheme> {
  const existing = loadPersistedCustomThemes(options?.storage);
  const index = existing.findIndex((item) => item.id === theme.id);
  const next =
    index >= 0 ? existing.map((item, idx) => (idx === index ? theme : item)) : [...existing, theme];
  const store = getSafeStorage(options?.storage);
  if (store) {
    try {
      store.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage write failures.
    }
  }
  if (options?.activate !== false) {
    applyCustomExodusTheme(theme, { root: options?.root, storage: options?.storage });
  } else if (isLiveDocumentTarget(resolveRootElement(options?.root), options)) {
    emitChange();
  }
  return next;
}

export function removePersistedCustomExodusTheme(
  themeId: string,
  fallbackPreset: ExodusThemeId = DEFAULT_EXODUS_THEME_ID,
  options?: AppearanceTargetOptions,
): ReadonlyArray<CustomExodusTheme> {
  const existing = loadPersistedCustomThemes(options?.storage);
  const next = existing.filter((item) => item.id !== themeId);
  const wasActive = loadPersistedActiveCustomThemeId(options?.storage) === themeId;
  const store = getSafeStorage(options?.storage);
  if (store) {
    try {
      store.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage write failures.
    }
  }
  if (wasActive) {
    clearCustomExodusTheme(fallbackPreset, options);
  } else if (isLiveDocumentTarget(resolveRootElement(options?.root), options)) {
    emitChange();
  }
  return next;
}

export function applyTypographyScalePreference(
  scale: TypographyScale,
  options?: AppearanceTargetOptions,
): void {
  const store = getSafeStorage(options?.storage);
  if (store) {
    try {
      store.setItem(TYPOGRAPHY_SCALE_STORAGE_KEY, scale);
    } catch {
      // Ignore storage write failures.
    }
  }
  syncTypographyScaleDom(scale, options, true);
}

export function applyReducedMotionPreference(
  reducedMotion: boolean,
  options?: AppearanceTargetOptions,
): void {
  const store = getSafeStorage(options?.storage);
  if (store) {
    try {
      store.setItem(REDUCED_MOTION_STORAGE_KEY, reducedMotion ? "true" : "false");
    } catch {
      // Ignore storage write failures.
    }
  }
  syncReducedMotionDom(reducedMotion, options, true);
}

/** Rehydrates preset or custom theme tokens, typography scale, and reduced motion without mutating storage. */
export function restorePersistedExodusAppearance(
  options?: AppearanceTargetOptions,
): PersistedExodusThemeState {
  const state = loadPersistedExodusThemeState(options?.storage);
  const activeCustomTheme =
    state.activeCustomThemeId !== null
      ? (state.customThemes.find((item) => item.id === state.activeCustomThemeId) ?? null)
      : null;
  if (activeCustomTheme) {
    syncCustomThemeDom(activeCustomTheme, options, false);
  } else {
    syncPresetThemeDom(state.presetThemeId, options, false, state.palettes);
  }
  syncTypographyScaleDom(state.typographyScale, options, false);
  syncReducedMotionDom(state.reducedMotion, options, false);
  if (isLiveDocumentTarget(resolveRootElement(options?.root), options)) {
    emitChange();
  }
  return state;
}

export function setExodusTheme(next: ExodusThemeId): boolean {
  if (typeof window === "undefined" || !isExodusThemeId(next)) return false;
  try {
    window.localStorage.setItem(
      PALETTES_KEY,
      JSON.stringify(presetPreferences(next, readPalettes(next))),
    );
    window.localStorage.setItem(PRESET_THEME_STORAGE_KEY, next);
    window.localStorage.removeItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY);
  } catch {
    return false;
  }
  syncPresetThemeDom(next, undefined, true);
  return true;
}

function ensureObservers(): void {
  if (stopObservers !== null || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== null && !APPEARANCE_STORAGE_KEYS.has(event.key)) return;
    restorePersistedExodusAppearance();
  };
  window.addEventListener("storage", handleStorage);
  const system = window.matchMedia?.("(prefers-color-scheme: dark)");
  const followSystem = () => {
    const saved = loadPersistedExodusThemeState();
    if (saved.palettes.mode === "system" && !saved.activeCustomThemeId)
      syncPresetThemeDom(saved.presetThemeId, undefined, true, saved.palettes);
  };
  system?.addEventListener("change", followSystem);

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => {
      let changed = false;
      const currentTheme = readCurrentThemeId();
      if (currentTheme !== lastSyncedDocumentTheme) {
        syncDocumentAppearance(currentTheme);
        changed = true;
      }
      const currentReducedMotion = readDocumentReducedMotion();
      if (currentReducedMotion !== null && currentReducedMotion !== lastSyncedReducedMotion) {
        lastSyncedReducedMotion = currentReducedMotion;
        changed = true;
      }
      if (changed) emitChange();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-exodus-theme", "data-ex-reduced-motion"],
    });
  }

  stopObservers = () => {
    window.removeEventListener("storage", handleStorage);
    system?.removeEventListener("change", followSystem);
    observer?.disconnect();
  };
}

export function startAppearanceRuntime(): () => void {
  appStarted = true;
  restorePersistedExodusAppearance();
  ensureObservers();
  return () => {
    appStarted = false;
    if (listeners.size === 0) {
      stopObservers?.();
      stopObservers = null;
    }
  };
}

export function getThemeSnapshot(): ThemeSnapshot {
  if (typeof window === "undefined" && typeof document === "undefined") {
    return DEFAULT_THEME_SNAPSHOT;
  }
  const theme = readCurrentThemeId();
  if (cachedThemeSnapshot.theme === theme) {
    return cachedThemeSnapshot;
  }
  cachedThemeSnapshot = { theme, resolvedTheme: resolveExodusAppearance(theme) };
  return cachedThemeSnapshot;
}

export function getThemeServerSnapshot(): ThemeSnapshot {
  return DEFAULT_THEME_SNAPSHOT;
}

export function getAppearanceRuntimeSnapshot(): AppearanceRuntimeSnapshot {
  if (typeof window === "undefined" && typeof document === "undefined") {
    return DEFAULT_APPEARANCE_SNAPSHOT;
  }
  const persisted = loadPersistedExodusThemeState();
  const theme = readDocumentThemeId() ?? persisted.presetThemeId;
  const resolvedTheme = resolveExodusAppearance(theme);
  const reducedMotion = readDocumentReducedMotion() ?? persisted.reducedMotion;
  if (
    cachedAppearanceSnapshot.theme === theme &&
    cachedAppearanceSnapshot.resolvedTheme === resolvedTheme &&
    cachedAppearanceSnapshot.presetThemeId === persisted.presetThemeId &&
    cachedAppearanceSnapshot.activeCustomThemeId === persisted.activeCustomThemeId &&
    cachedAppearanceSnapshot.typographyScale === persisted.typographyScale &&
    cachedAppearanceSnapshot.reducedMotion === reducedMotion &&
    cachedAppearanceSnapshot.palettes === persisted.palettes &&
    cachedAppearanceSnapshot.customThemes === persisted.customThemes
  ) {
    return cachedAppearanceSnapshot;
  }
  cachedAppearanceSnapshot = {
    theme,
    resolvedTheme,
    ...persisted,
    reducedMotion,
  };
  return cachedAppearanceSnapshot;
}

export function getAppearanceRuntimeServerSnapshot(): AppearanceRuntimeSnapshot {
  return DEFAULT_APPEARANCE_SNAPSHOT;
}

export function subscribeAppearanceRuntime(listener: () => void): () => void {
  listeners.add(listener);
  ensureObservers();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && !appStarted) {
      stopObservers?.();
      stopObservers = null;
    }
  };
}
