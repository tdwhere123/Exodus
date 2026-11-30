import { useSyncExternalStore } from "react";

import {
  DEFAULT_EXODUS_THEME_ID,
  isDarkExodusTheme,
  isExodusThemeId,
  resolveExodusThemeAttributes,
  type ExodusThemeId,
} from "~/ui/theme";

type ResolvedAppearance = "light" | "dark";

interface ThemeSnapshot {
  readonly theme: ExodusThemeId;
  readonly resolvedTheme: ResolvedAppearance;
}

const STORAGE_KEY = "exodus:settings:theme-id:v1";
const THEME_COLOR_META_NAME = "theme-color";
const DYNAMIC_THEME_COLOR_SELECTOR = `meta[name="${THEME_COLOR_META_NAME}"][data-dynamic-theme-color="true"]`;

const DEFAULT_SNAPSHOT: ThemeSnapshot = {
  theme: DEFAULT_EXODUS_THEME_ID,
  resolvedTheme: isDarkExodusTheme(DEFAULT_EXODUS_THEME_ID) ? "dark" : "light",
};

const listeners = new Set<() => void>();
let cachedSnapshot: ThemeSnapshot = DEFAULT_SNAPSHOT;
let lastDesktopTheme: ResolvedAppearance | null = null;
let stopObservers: (() => void) | null = null;
let appStarted = false;

function resolveAppearance(theme: ExodusThemeId): ResolvedAppearance {
  return isDarkExodusTheme(theme) ? "dark" : "light";
}

function readDocumentThemeId(): ExodusThemeId | null {
  if (typeof document === "undefined") return null;
  const raw = document.documentElement.getAttribute("data-exodus-theme");
  return raw !== null && isExodusThemeId(raw) ? raw : null;
}

function readStoredThemeId(): ExodusThemeId | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw !== null && isExodusThemeId(raw) ? raw : null;
  } catch {
    return null;
  }
}

function readCurrentThemeId(): ExodusThemeId {
  return readDocumentThemeId() ?? readStoredThemeId() ?? DEFAULT_EXODUS_THEME_ID;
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
  const bridge = window.desktopBridge;
  if (!bridge || typeof bridge.setTheme !== "function" || lastDesktopTheme === resolvedTheme) {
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
  const resolvedTheme = resolveAppearance(theme);
  document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
  syncBrowserChromeTheme();
  syncDesktopTheme(resolvedTheme);
}

function applyThemeToDocument(theme: ExodusThemeId): void {
  if (typeof document === "undefined") return;
  const attrs = resolveExodusThemeAttributes(theme);
  for (const [key, value] of Object.entries(attrs)) {
    document.documentElement.setAttribute(key, value);
  }
  syncDocumentAppearance(theme);
}

function ensureObservers(): void {
  if (stopObservers !== null || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    const next = readStoredThemeId() ?? DEFAULT_EXODUS_THEME_ID;
    applyThemeToDocument(next);
    emitChange();
  };
  window.addEventListener("storage", handleStorage);

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => {
      syncDocumentAppearance(readCurrentThemeId());
      emitChange();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-exodus-theme"],
    });
  }

  stopObservers = () => {
    window.removeEventListener("storage", handleStorage);
    observer?.disconnect();
  };
}

function getSnapshot(): ThemeSnapshot {
  if (typeof window === "undefined" && typeof document === "undefined") {
    return DEFAULT_SNAPSHOT;
  }
  const theme = readCurrentThemeId();
  if (cachedSnapshot.theme === theme) {
    return cachedSnapshot;
  }
  cachedSnapshot = { theme, resolvedTheme: resolveAppearance(theme) };
  return cachedSnapshot;
}

function getServerSnapshot(): ThemeSnapshot {
  return DEFAULT_SNAPSHOT;
}

function subscribe(listener: () => void): () => void {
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

const ACTIVE_CUSTOM_THEME_STORAGE_KEY = "exodus:settings:active-custom-theme-id:v1";
const CUSTOM_THEME_STYLE_SELECTOR = "style[data-exodus-custom-theme]";
const MANAGED_CUSTOM_TOKEN_KEYS: ReadonlyArray<string> = [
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

function clearActiveCustomThemeOverrides(): void {
  if (typeof document === "undefined") return;
  document.head?.querySelector<HTMLStyleElement>(CUSTOM_THEME_STYLE_SELECTOR)?.remove();
  const targets = new Set<HTMLElement>([document.documentElement]);
  for (const shell of document.querySelectorAll<HTMLElement>("[data-exodus-shell]")) {
    targets.add(shell);
  }
  for (const target of targets) {
    for (const key of MANAGED_CUSTOM_TOKEN_KEYS) {
      target.style.removeProperty(key);
    }
  }
}

function setTheme(next: ExodusThemeId): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
    window.localStorage.removeItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY);
  } catch {
    return false;
  }
  clearActiveCustomThemeOverrides();
  applyThemeToDocument(next);
  emitChange();
  return true;
}

export function startExodusTheme(): void {
  appStarted = true;
  const persisted = readStoredThemeId() ?? readDocumentThemeId() ?? DEFAULT_EXODUS_THEME_ID;
  applyThemeToDocument(persisted);
  ensureObservers();
}

export function useTheme() {
  const { theme, resolvedTheme } = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return {
    theme,
    resolvedTheme,
    setTheme,
  } as const;
}

export function useRenderedAppearance(): ResolvedAppearance {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot).resolvedTheme;
}
