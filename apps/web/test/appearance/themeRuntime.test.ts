import { describe, expect, it } from "vite-plus/test";

import { EXODUS_BASE_PRESETS } from "~/appearance/themeEngine";
import {
  ACTIVE_CUSTOM_THEME_STORAGE_KEY,
  applyCustomExodusTheme,
  applyExodusPresetTheme,
  applyReducedMotionPreference,
  applyTypographyScalePreference,
  clearCustomExodusTheme,
  loadPersistedExodusThemeState,
  persistCustomExodusTheme,
  PRESET_THEME_STORAGE_KEY,
  REDUCED_MOTION_STORAGE_KEY,
  restorePersistedExodusAppearance,
  TYPOGRAPHY_SCALE_STORAGE_KEY,
} from "~/appearance/themeRuntime";
import {
  startAppearanceRuntime,
  startExodusTheme,
  syncBrowserChromeTheme,
  useRenderedAppearance,
  useTheme,
} from "~/appearance/useTheme";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function createTargetElement() {
  const attrs = new Map<string, string>();
  const styleProps = new Map<string, string>();
  const classSet = new Set<string>();
  return {
    attrs,
    styleProps,
    classSet,
    element: {
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      removeAttribute: (name: string) => attrs.delete(name),
      classList: {
        toggle: (token: string, force?: boolean) => {
          const active = force ?? !classSet.has(token);
          if (active) classSet.add(token);
          else classSet.delete(token);
          return active;
        },
      },
      style: {
        setProperty: (prop: string, value: string) => styleProps.set(prop, value),
        removeProperty: (prop: string) => styleProps.delete(prop),
      },
      querySelectorAll: () => [],
    } as unknown as HTMLElement,
  };
}

describe("themeRuntime", () => {
  it("exposes unified boot, theme hook, and browser chrome helpers", () => {
    expect(startAppearanceRuntime).toBeTypeOf("function");
    expect(startExodusTheme).toBe(startAppearanceRuntime);
    expect(syncBrowserChromeTheme).toBeTypeOf("function");
    expect(useTheme).toBeTypeOf("function");
    expect(useRenderedAppearance).toBeTypeOf("function");
  });

  it("persists and restores preset theme, custom theme, typography scale, and reduced motion", () => {
    const storage = createMemoryStorage();
    const firstTarget = createTargetElement();

    applyExodusPresetTheme("grove", { root: firstTarget.element, storage });
    expect(storage.getItem(PRESET_THEME_STORAGE_KEY)).toBe("grove");
    expect(firstTarget.attrs.get("data-exodus-theme")).toBe("grove");
    expect(firstTarget.classSet.has("dark")).toBe(false);

    persistCustomExodusTheme(
      {
        id: "forest-night",
        name: "Forest Night",
        basePreset: "dark",
        canvas: EXODUS_BASE_PRESETS.dark.canvas,
        accent: "#79bf95",
      },
      { root: firstTarget.element, storage, activate: true },
    );
    expect(storage.getItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY)).toBe("forest-night");
    expect(firstTarget.attrs.get("data-exodus-theme")).toBe("dark");
    expect(firstTarget.classSet.has("dark")).toBe(true);
    expect(firstTarget.styleProps.get("--ex-accent")).toBe("#79bf95");

    applyTypographyScalePreference("compact", { root: firstTarget.element, storage });
    applyReducedMotionPreference(true, { root: firstTarget.element, storage });
    expect(storage.getItem(TYPOGRAPHY_SCALE_STORAGE_KEY)).toBe("compact");
    expect(storage.getItem(REDUCED_MOTION_STORAGE_KEY)).toBe("true");

    const rebootTarget = createTargetElement();
    const state = restorePersistedExodusAppearance({ root: rebootTarget.element, storage });
    expect(state.presetThemeId).toBe("dark");
    expect(state.activeCustomThemeId).toBe("forest-night");
    expect(state.typographyScale).toBe("compact");
    expect(state.reducedMotion).toBe(true);
    expect(rebootTarget.attrs.get("data-exodus-shell")).toBe("");
    expect(rebootTarget.attrs.get("data-exodus-theme")).toBe("dark");
    expect(rebootTarget.attrs.get("data-ex-text-scale")).toBe("compact");
    expect(rebootTarget.attrs.get("data-text-scale")).toBe("compact");
    expect(rebootTarget.attrs.get("data-ex-reduced-motion")).toBe("true");
    expect(rebootTarget.classSet.has("dark")).toBe(true);
    expect(rebootTarget.styleProps.get("--ex-accent")).toBe("#79bf95");

    applyCustomExodusTheme(
      {
        id: "ember-note",
        name: "Ember Note",
        basePreset: "ember",
        canvas: EXODUS_BASE_PRESETS.ember.canvas,
        accent: EXODUS_BASE_PRESETS.ember.accent,
      },
      { root: rebootTarget.element, storage },
    );
    expect(loadPersistedExodusThemeState(storage).presetThemeId).toBe("ember");
    expect(rebootTarget.classSet.has("dark")).toBe(false);
  });

  it("does not write back to storage during restorePersistedExodusAppearance and persists preset on clearCustomExodusTheme", () => {
    let writes = 0;
    const base = createMemoryStorage();
    const trackedStorage: Storage = {
      ...base,
      get length() {
        return base.length;
      },
      removeItem: (key: string) => {
        writes += 1;
        base.removeItem(key);
      },
      setItem: (key: string, value: string) => {
        writes += 1;
        base.setItem(key, value);
      },
    };
    const target = createTargetElement();

    const initialState = restorePersistedExodusAppearance({
      root: target.element,
      storage: trackedStorage,
    });
    expect(writes).toBe(0);
    expect(initialState.presetThemeId).toBe("ember");
    expect(target.attrs.get("data-exodus-theme")).toBe("ember");

    persistCustomExodusTheme(
      {
        id: "night-sage",
        name: "Night Sage",
        basePreset: "dark",
        canvas: EXODUS_BASE_PRESETS.dark.canvas,
        accent: "#79bf95",
      },
      { root: target.element, storage: trackedStorage, activate: true },
    );
    clearCustomExodusTheme("ocean", { root: target.element, storage: trackedStorage });
    expect(trackedStorage.getItem(ACTIVE_CUSTOM_THEME_STORAGE_KEY)).toBeNull();
    expect(trackedStorage.getItem(PRESET_THEME_STORAGE_KEY)).toBe("ocean");

    writes = 0;
    const afterReload = restorePersistedExodusAppearance({
      root: target.element,
      storage: trackedStorage,
    });
    expect(writes).toBe(0);
    expect(afterReload.presetThemeId).toBe("ocean");
    expect(afterReload.activeCustomThemeId).toBeNull();
  });
});
