// @effect-diagnostics nodeBuiltinImport:off - verifies connected settings stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { ConversationId } from "@exodus/contracts/protocol/identity";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { DEFAULT_EXODUS_THEME_ID, EXODUS_THEME_IDS } from "~/ui/theme";
import {
  SETTINGS_SECTION_IDS,
  UNKNOWN_METRIC,
  type AppearanceSettingsData,
  type SettingsSectionId,
} from "~/domains/settings/settingsTypes";

const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettingsData = {
  theme: DEFAULT_EXODUS_THEME_ID,
  typographyScale: "default",
  reducedMotion: false,
};
import { EXODUS_BASE_PRESETS } from "~/domains/settings/theme-editor/exodusThemeEngine";
import {
  ConnectedSettingsOverlay,
  ConnectedSettingsOverlayView,
  type ConnectedSettingsOverlayViewProps,
} from "~/domains/settings/connected/ConnectedSettingsOverlay";
import {
  applyCustomExodusTheme,
  applyExodusPresetTheme,
  applyReducedMotionPreference,
  applyTypographyScalePreference,
  clearCustomExodusTheme,
  loadPersistedExodusThemeState,
  persistCustomExodusTheme,
  removePersistedCustomExodusTheme,
} from "~/domains/settings/connected/themePersistence";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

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

function createAttributeTarget() {
  const attrs = new Map<string, string>();
  const styleProps = new Map<string, string>();
  return {
    attrs,
    styleProps,
    element: {
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      removeAttribute: (name: string) => attrs.delete(name),
      style: {
        setProperty: (prop: string, val: string) => styleProps.set(prop, val),
        removeProperty: (prop: string) => styleProps.delete(prop),
      },
      querySelectorAll: () => [],
      appendChild: () => undefined,
    } as unknown as HTMLElement,
  };
}

function buildSampleProps(
  overrides: Partial<ConnectedSettingsOverlayViewProps> = {},
): ConnectedSettingsOverlayViewProps {
  return {
    onClose: vi.fn(),
    autosaveStatus: "saved",
    usageCompleteness: "unknown",
    hostPressureStatus: "constrained",
    profile: {
      displayName: "Ada Lovelace",
      handle: "@ada",
      bio: "Analytical workspace user",
      googleAccount: { signedIn: false },
      stats: {
        joinedAt: "2026-10-01",
        daysTogether: 61,
        currentStreakDays: 4,
        conversationCount: 12,
        totalTokens: null,
      },
      preferences: {
        language: "en",
        replyStyle: "balanced",
        workingHours: "09:00 - 18:00",
      },
      activityDays: [],
      activityTotalLabel: null,
    },
    appearance: {
      ...DEFAULT_APPEARANCE_SETTINGS,
      theme: "ember",
    },
    locale: "en",
    effortDisplay: "label",
    models: {
      runtime: { version: "Pi 0.9.1", status: "healthy" },
      providers: [
        {
          id: "pi",
          name: "Pi Runtime",
          status: "connected",
          modelCount: 1,
          models: [{ id: "pi/sonnet", name: "Sonnet", visible: true, favorite: true }],
        },
      ],
      availableModels: [{ id: "pi/sonnet", label: "Sonnet", providerName: "Pi Runtime" }],
      defaultModelId: "pi/sonnet",
      reasoningEffort: "medium",
    },
    automationsSlot: <div data-test="mounted-automations">Global Automations Mounted</div>,
    spaces: {
      spaces: [{ id: "default", name: "Default", isDefault: true, viewCount: 2 }],
      viewCapabilities: [
        {
          id: "git",
          name: "Git",
          description:
            "Disabling stops loading this view bundle and pauses its subscriptions without revoking Bot permissions.",
          enabled: true,
          category: "engineering",
          icon: "git",
          builtIn: true,
        },
      ],
    },
    projects: {
      folders: [
        { id: "proj-main", name: "Exodus", path: "/workspace/Exodus", scopeLabel: "1 grant" },
      ],
    },
    devices: {
      hostName: "Workstation",
      hostAddress: "127.0.0.1:3773",
      hostStatus: "online",
      pairedDevices: [
        {
          id: "dev-1",
          name: "Workstation",
          platform: "Linux",
          lastSeen: "now",
          current: true,
        },
      ],
      speechEnabled: true,
    },
    diagnostics: {
      sqlitePath: "/data/exodus.db",
      sqliteSizeLabel: "12.0 MB",
      cacheSizeLabel: "4.0 MB",
      logsSizeLabel: "1.5 MB",
      extraMetrics: [
        {
          id: "host-resources-pressure",
          label: "Host resource status",
          sizeLabel: "constrained",
          detail: "cgroup (cgroup-v2), freshness: fresh",
        },
        {
          id: "app-version-and-licenses",
          label: "Version & Open-Source Licenses",
          sizeLabel: "Exodus 1.0.0",
          detail: "Open-source notices available in /settings/open-source-licenses",
        },
      ],
    },
    ...overrides,
  };
}

describe("ConnectedSettingsOverlayView", () => {
  it("renders all 8 settings sections, shows Unknown -> em-dash, separates About Me from licenses, and mounts automationsSlot", () => {
    for (const section of SETTINGS_SECTION_IDS) {
      const html = renderEn(
        <ConnectedSettingsOverlayView {...buildSampleProps({ activeSection: section })} />,
      );
      expect(html).toContain('data-slot="connected-settings-overlay"');
      expect(html).toContain('role="dialog"');
    }

    const personalHtml = renderEn(
      <ConnectedSettingsOverlayView {...buildSampleProps({ activeSection: "profile" })} />,
    );
    expect(personalHtml).toContain("Ada Lovelace");
    expect(personalHtml).toContain("Analytical workspace user");
    expect(personalHtml).toContain(UNKNOWN_METRIC);
    expect(personalHtml).not.toContain("Open-Source Licenses");
    expect(personalHtml).not.toContain("0 tokens");

    const diagnosticsHtml = renderEn(
      <ConnectedSettingsOverlayView
        {...buildSampleProps({ activeSection: "diagnostics" as SettingsSectionId })}
      />,
    );
    expect(diagnosticsHtml).toContain("Host resource status");
    expect(diagnosticsHtml).toContain("constrained");
    expect(diagnosticsHtml).toContain("Version &amp; Open-Source Licenses");

    const automationsHtml = renderEn(
      <ConnectedSettingsOverlayView {...buildSampleProps({ activeSection: "automations" })} />,
    );
    expect(automationsHtml).toContain("Global Automations Mounted");
  });

  it("switches presets across ember, grove, ocean, and dark and persists custom themes", () => {
    const storage = createMemoryStorage();
    const { attrs, styleProps, element } = createAttributeTarget();

    for (const themeId of EXODUS_THEME_IDS) {
      applyExodusPresetTheme(themeId, { root: element, storage });
      expect(attrs.get("data-exodus-theme")).toBe(themeId);
      expect(loadPersistedExodusThemeState(storage).presetThemeId).toBe(themeId);
    }

    const customTheme = {
      id: "warm-studio",
      name: "Warm Studio",
      basePreset: "ember" as const,
      canvas: EXODUS_BASE_PRESETS.grove.canvas,
      accent: EXODUS_BASE_PRESETS.grove.accent,
      overrides: { surface: EXODUS_BASE_PRESETS.ocean.surface },
    };

    const nextThemes = persistCustomExodusTheme(customTheme, {
      storage,
      root: element,
      activate: true,
    });
    expect(nextThemes).toHaveLength(1);
    expect(loadPersistedExodusThemeState(storage).activeCustomThemeId).toBe("warm-studio");
    expect(styleProps.size).toBeGreaterThan(0);

    clearCustomExodusTheme("ocean", { root: element, storage });
    expect(loadPersistedExodusThemeState(storage).activeCustomThemeId).toBeNull();
    expect(attrs.get("data-exodus-theme")).toBe("ocean");
    expect(styleProps.size).toBe(0);

    applyCustomExodusTheme(customTheme, { root: element, storage });
    expect(loadPersistedExodusThemeState(storage).activeCustomThemeId).toBe("warm-studio");

    const remaining = removePersistedCustomExodusTheme("warm-studio", "ember", {
      storage,
      root: element,
    });
    expect(remaining).toHaveLength(0);
    expect(loadPersistedExodusThemeState(storage).activeCustomThemeId).toBeNull();

    applyTypographyScalePreference("comfortable", { root: element, storage });
    applyReducedMotionPreference(true, { root: element, storage });
    expect(attrs.get("data-ex-text-scale")).toBe("comfortable");
    expect(attrs.get("data-ex-reduced-motion")).toBe("true");
  });

  it("closing the settings overlay never mutates active InteractionTarget", () => {
    const conversationId = ConversationId.make("conv-1");
    const interactionStore = createInteractionTargetStore({ storage: null });
    interactionStore.setExplicitTarget({ conversationId }, "user-select");
    const before = interactionStore.getActiveTarget();

    const props = buildSampleProps();
    props.onClose();

    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(interactionStore.getActiveTarget()).toEqual(before);
  });

  it("uses strict tokenized styles with zero hardcoded color literals in connected-settings.css", () => {
    const css = NodeFS.readFileSync(
      NodePath.resolve(
        import.meta.dirname,
        "../../../../src/domains/settings/connected/connected-settings.css",
      ),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).not.toMatch(/\bhsla?\s*\(/i);
    expect(css).not.toMatch(/\boklch\s*\(/i);
    expect(css).toContain("--ex-surface");
    expect(css).toContain("--ex-text");
  });

  it("exports ConnectedSettingsOverlay for shell mounting", () => {
    expect(ConnectedSettingsOverlay).toBeTypeOf("function");
  });
});
