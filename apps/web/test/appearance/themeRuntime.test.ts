import { defaultTypography, typographyPreferences } from "~/appearance/deskTypography";
import {
  exportPalette,
  namedPigment,
  readablePalette,
  importPalette,
  paletteControls,
  presetPreferences,
} from "~/appearance/deskPalette";
import { describe, expect, it } from "vite-plus/test";

import { EXODUS_BASE_PRESETS } from "~/appearance/themeEngine";
import {
  ACTIVE_CUSTOM_THEME_STORAGE_KEY,
  applyCustomExodusTheme,
  applyPalettePreferences,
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
    expect(initialState.presetThemeId).toBe("grove");
    expect(target.attrs.get("data-exodus-theme")).toBe("grove");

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

it("remembers independent day and night palettes, including editing and removing a custom pair", () => {
  const storage = createMemoryStorage();
  const target = createTargetElement();
  const options = { root: target.element, storage };
  const change = (prefs: Parameters<typeof applyPalettePreferences>[0]) =>
    applyPalettePreferences(prefs, options);
  const read = () => loadPersistedExodusThemeState(storage).palettes;
  const controls = () => paletteControls(read(), change);
  expect(read()).toEqual(presetPreferences("grove"));
  controls().onPick("light", "ember");
  controls().onPick("dark", "grove");
  expect(read().choices).toEqual({ light: "ember", dark: "grove" });
  expect(target.attrs.get("data-exodus-theme")).toBe("dark");
  expect(target.attrs.get("data-desk-palette")).toBe("grove");
  const theme = {
    id: "custom-ink" as const,
    name: "Ink",
    light: { tint: "#112233", accent: "#223344" },
    dark: { tint: "#223355", accent: "#ddffee" },
  };
  controls().onSave(theme);
  controls().onModeChange?.("light");
  restorePersistedExodusAppearance(options);
  expect(target.styleProps.get("--desk-light-tint")).toBe("#112233");
  controls().onModeChange?.("system");
  controls().onPick("dark", "ember");
  expect(read().mode).toBe("system");
  controls().onRemove(theme);
  expect(read().choices).toEqual({ light: "grove", dark: "ember" });
  expect(target.styleProps.has("--desk-light-tint")).toBe(false);
});

it.each(["cloud", "mist", "wisteria"] as const)(
  "keeps the %s pigment shared across named light and dark choices",
  (id) => {
    const storage = createMemoryStorage();
    const target = createTargetElement();
    const options = { root: target.element, storage };
    const light = namedPigment(id, "light")!;
    const dark = namedPigment(id, "dark")!;
    expect(readablePalette({ light, dark })).toBe(true);
    applyPalettePreferences(
      { mode: "light", choices: { light: id, dark: id }, custom: [] },
      options,
    );
    expect(target.attrs.get("data-desk-palette")).toBe(id);
    expect(target.styleProps.get("--desk-light-tint")).toBe(light.tint);
    expect(target.styleProps.get("--desk-light-accent")).toBe(light.accent);
    restorePersistedExodusAppearance(options);
    expect(loadPersistedExodusThemeState(storage).palettes.choices).toEqual({
      light: id,
      dark: id,
    });
    applyPalettePreferences(
      { mode: "dark", choices: { light: id, dark: id }, custom: [] },
      options,
    );
    expect(target.styleProps.get("--desk-dark-tint")).toBe(dark.tint);
    expect(target.styleProps.get("--desk-dark-accent")).toBe(dark.accent);
    expect(target.styleProps.has("--desk-light-tint")).toBe(false);
  },
);
describe("portable desk themes", () => {
  const theme = {
    id: "custom-personal",
    name: "Morning",
    light: { tint: "#aa9988", accent: "#123456" },
    dark: { tint: "#665544", accent: "#ccdddd" },
    strength: 40,
    typography: { ...defaultTypography, ui: { family: "inter", size: 14 }, wrap: false },
  } as const;
  it("shares only portable settings and never activates by file identity", () => {
    const local = {
      ...theme,
      light: { ...theme.light, source: "private" },
      typography: {
        ...theme.typography,
        code: { family: "installed:/home/private/font", size: 13 },
      },
      customCss: "private",
    };
    const json = exportPalette(local);
    expect(json).not.toContain("private");
    expect(json).not.toContain(local.id);
    const copy = importPalette(json)!;
    expect(copy.id).not.toBe(local.id);
    expect(copy.typography?.code).toEqual({ family: "system", size: 13 });
    expect(typographyPreferences(copy.typography!)).toMatchObject({
      fontFamilySans: "Inter Variable",
      fontFamilyCode: "ui-monospace",
      wordWrap: false,
    });
  });
  it("rejects unsupported or unsafe content at any depth", () => {
    const file = JSON.parse(exportPalette(theme));
    for (const patch of [
      { version: 3 },
      { id: "custom-other" },
      { name: "/home/secret" },
      { strength: 101 },
      { strength: -1 },
      { customCss: "body{}" },
      { light: { ...theme.light, url: "file:///local" } },
      { dark: { ...theme.dark, accent: "#000000" } },
      { dark: { tint: "#ffffff", accent: "#808080" }, strength: 100 },
      { typography: { ...theme.typography, ui: { family: "installed:local", size: 12 } } },
      { typography: { ...theme.typography, code: { family: "system", size: 500 } } },
      { typography: { ...theme.typography, reducedMotion: false } },
    ])
      expect(importPalette(JSON.stringify({ ...file, ...patch }))).toBeNull();
    expect(importPalette("not JSON")).toBeNull();
  });
  it("restores tint strength and applies typography only on explicit theme selection", () => {
    const storage = createMemoryStorage();
    const target = createTargetElement();
    const options = { root: target.element, storage };
    const read = () => loadPersistedExodusThemeState(storage).palettes;
    const writes: unknown[] = [];
    const controls = () =>
      paletteControls(read(), (prefs, reading) => {
        applyPalettePreferences(prefs, options);
        if (reading) writes.push(reading);
      });
    controls().onSave(theme);
    controls().onModeChange?.("dark");
    restorePersistedExodusAppearance(options);
    expect(read().custom).toEqual([theme]);
    expect(target.styleProps.get("--desk-dark-tint")).toContain("40%");
    expect(target.styleProps.get("--desk-material")).toBe("0.4");
    expect(writes).toEqual([theme.typography]);
    controls().onPick("light", "grove");
    expect(target.styleProps.has("--desk-material")).toBe(false);
    controls().onPick("dark", theme.id);
    expect(writes).toEqual([theme.typography, theme.typography]);
  });
});
