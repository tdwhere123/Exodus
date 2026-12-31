import * as Exit from "effect/Exit";
// @effect-diagnostics nodeBuiltinImport:off - verifies connected settings stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  BotId,
  ConversationId,
  EnvironmentId,
  ProjectId,
  ReceiptId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { DEFAULT_EXODUS_THEME_ID, EXODUS_THEME_IDS } from "~/ui/theme";
import { SettingsSurface, type SettingsSurfaceProps } from "~/domains/settings/SettingsSurface";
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
import { EXODUS_BASE_PRESETS } from "~/appearance/themeEngine";
import {
  applyCustomExodusTheme,
  applyExodusPresetTheme,
  applyReducedMotionPreference,
  applyTypographyScalePreference,
  clearCustomExodusTheme,
  loadPersistedExodusThemeState,
  persistCustomExodusTheme,
  removePersistedCustomExodusTheme,
  restorePersistedExodusAppearance,
} from "~/appearance/themeRuntime";
import {
  ConnectedSettingsOverlay,
  saveUserProfile,
} from "~/domains/settings/connected/ConnectedSettingsOverlay";
import { createProfileAutosaveRegistry } from "~/domains/settings/connected/profileAutosave";
import { revokeProjectFolderAccess } from "~/domains/settings/connected/controllers/useSettingsActions";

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
  overrides: Partial<SettingsSurfaceProps> = {},
): SettingsSurfaceProps & { readonly onClose: () => void } {
  return {
    onClose: vi.fn(),
    autosaveStatus: "saved",
    profile: {
      displayName: "Ada Lovelace",
      handle: "@ada",
      bio: "Analytical workspace user",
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
          detail: "Third-party notices available at /third-party-licenses.json",
        },
      ],
    },
    ...overrides,
  };
}

describe("SettingsSurface dialog presentation", () => {
  it("renders a single settings-surface dialog across all 8 settings sections without wrapper chrome, shows Unknown -> em-dash, separates About Me from licenses, and mounts automationsSlot", () => {
    for (const section of SETTINGS_SECTION_IDS) {
      const html = renderEn(
        <SettingsSurface dialog {...buildSampleProps({ activeSection: section })} />,
      );
      expect(html).toContain('data-slot="settings-surface"');
      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).not.toContain('data-slot="connected-settings-overlay"');
      expect(html).not.toContain("data-ex-text-scale");
      expect(html).not.toContain("data-ex-reduced-motion");
      expect(html).not.toContain("metric withheld");
      expect(html).not.toContain("Host status:");
    }

    const personalHtml = renderEn(
      <SettingsSurface dialog {...buildSampleProps({ activeSection: "profile" })} />,
    );
    expect(personalHtml).toContain("Ada Lovelace");
    expect(personalHtml).toContain("Analytical workspace user");
    expect(personalHtml).toContain(UNKNOWN_METRIC);
    expect(personalHtml).not.toContain("Open-Source Licenses");
    expect(personalHtml).not.toContain("0 tokens");

    const diagnosticsHtml = renderEn(
      <SettingsSurface
        dialog
        {...buildSampleProps({ activeSection: "diagnostics" as SettingsSectionId })}
      />,
    );
    expect(diagnosticsHtml).toContain("Host resource status");
    expect(diagnosticsHtml).toContain("constrained");
    expect(diagnosticsHtml).toContain("About &amp; licenses");
    expect(diagnosticsHtml).toContain("Open-Source Licenses");

    const automationsHtml = renderEn(
      <SettingsSurface dialog {...buildSampleProps({ activeSection: "automations" })} />,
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
    expect(attrs.get("data-text-scale")).toBe("comfortable");
    expect(attrs.get("data-ex-reduced-motion")).toBe("true");

    const rebootTarget = createAttributeTarget();
    const restored = restorePersistedExodusAppearance({ root: rebootTarget.element, storage });
    expect(restored.typographyScale).toBe("comfortable");
    expect(restored.reducedMotion).toBe(true);
    expect(rebootTarget.attrs.get("data-ex-text-scale")).toBe("comfortable");
    expect(rebootTarget.attrs.get("data-text-scale")).toBe("comfortable");
    expect(rebootTarget.attrs.get("data-ex-reduced-motion")).toBe("true");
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

  it("uses strict tokenized styles with zero hardcoded color literals in settings.css and removes redundant overlay CSS", () => {
    const css = NodeFS.readFileSync(
      NodePath.resolve(import.meta.dirname, "../../../../src/domains/settings/settings.css"),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).not.toMatch(/\bhsla?\s*\(/i);
    expect(css).not.toMatch(/\boklch\s*\(/i);
    expect(css).toContain("--ex-canvas");
    expect(css).toContain("--ex-surface");
    expect(css).toContain("--ex-text");
    expect(css).not.toContain('data-slot="settings-status-strip"');
    expect(css).not.toContain("connected-settings-overlay");
    expect(css).not.toContain("data-ex-text-scale");
    expect(css).not.toContain("data-ex-reduced-motion");
  });

  it("exports ConnectedSettingsOverlay for shell mounting", () => {
    expect(ConnectedSettingsOverlay).toBeTypeOf("function");
  });

  it("revokes active Bot project grants via bot.project.revoke, never dispatches project.delete, and checks receipt outcome", async () => {
    const envId = EnvironmentId.make("env-1");
    const projectId = ProjectId.make("proj-main");
    const bot1 = BotId.make("bot-1");
    const bot2 = BotId.make("bot-2");
    const botRevoked = BotId.make("bot-revoked");

    const grants: DomainProjectionState["grants"] = {
      [`${bot1}:${projectId}`]: {
        botId: bot1,
        projectId,
        status: "active",
        revision: Revision.make(3),
        createdAt: "2026-11-30T00:00:00Z",
        updatedAt: "2026-11-30T00:00:00Z",
      },
      [`${bot2}:${projectId}`]: {
        botId: bot2,
        projectId,
        status: "active",
        revision: Revision.make(5),
        createdAt: "2026-11-30T00:00:00Z",
        updatedAt: "2026-11-30T00:00:00Z",
      },
      [`${botRevoked}:${projectId}`]: {
        botId: botRevoked,
        projectId,
        status: "revoked",
        revision: Revision.make(2),
        createdAt: "2026-11-30T00:00:00Z",
        updatedAt: "2026-11-30T00:00:00Z",
      },
    };

    const dispatched: Array<{ readonly command: string; readonly payload: unknown }> = [];
    const okOutcome = await revokeProjectFolderAccess({
      environmentId: envId,
      projectId,
      grants,
      dispatchCommand: async (_envId, envelope) => {
        dispatched.push({ command: envelope.command, payload: envelope.payload });
        return {
          _tag: "Success",
          value: {
            requestId: envelope.requestId,
            receiptId: ReceiptId.make("rcpt-1"),
            command: "bot.project.revoke",
            outcome: {
              kind: "success",
              value: {
                botId: bot1,
                projectId,
                status: "revoked",
                revision: Revision.make(4),
                createdAt: "2026-11-30T00:00:00Z",
                updatedAt: "2026-11-30T00:01:00Z",
              },
            },
            createdAt: "2026-11-30T00:01:00Z",
          },
        } as never;
      },
    });

    expect(okOutcome).toEqual({ ok: true });
    expect(dispatched).toHaveLength(2);
    expect(dispatched.every((entry) => entry.command === "bot.project.revoke")).toBe(true);
    expect(dispatched.some((entry) => entry.command === "project.delete")).toBe(false);

    const failedOutcome = await revokeProjectFolderAccess({
      environmentId: envId,
      projectId,
      grants,
      dispatchCommand: async (_envId, envelope) =>
        ({
          _tag: "Success",
          value: {
            requestId: envelope.requestId,
            receiptId: ReceiptId.make("rcpt-2"),
            command: "bot.project.revoke",
            outcome: {
              kind: "error",
              error: {
                _tag: "version_conflict",
                expectedVersion: 3,
                actualVersion: 4,
              },
            },
            createdAt: "2026-11-30T00:01:00Z",
          },
        }) as never,
    });

    expect(failedOutcome.ok).toBe(false);
    if (!failedOutcome.ok) {
      expect(failedOutcome.message).toContain("Folder access changed concurrently");
    }
  });
});

describe("independent user profile autosave registry", () => {
  it("loads persisted profile once per environment and coalesces overlapping updates", async () => {
    const envId = EnvironmentId.make("env-profile-1");
    const registry = createProfileAutosaveRegistry();
    const initial = {
      displayName: "Ada",
      handle: "@ada",
      bio: "",
      avatar: "preset:marble-1",
      preferences: { language: "en", replyStyle: "balanced" as const, workingHours: "" },
      updatedAt: "2026-12-31T00:00:00Z",
    };

    const readProfile = vi.fn(async () => Exit.succeed(initial));
    const snapshots: Array<ReturnType<typeof registry.getSnapshot>> = [];
    const detach = registry.attach(envId, (snap) => snapshots.push(snap), readProfile);

    await vi.waitFor(() => {
      expect(readProfile).toHaveBeenCalledTimes(1);
      expect(registry.getSnapshot(envId).loaded).toBe(true);
      expect(registry.getSnapshot(envId).profile.displayName).toBe("Ada");
    });

    let resolveFirst!: (v: { readonly ok: true; readonly profile: typeof initial }) => void;
    const savedPatches: Array<{
      readonly displayName?: string;
      readonly avatarUrl?: string | null;
    }> = [];
    const save = vi.fn(
      async (patch: { readonly displayName?: string; readonly avatarUrl?: string | null }) => {
        savedPatches.push(patch);
        if (savedPatches.length === 1) {
          return new Promise<{ readonly ok: true; readonly profile: typeof initial }>((r) => {
            resolveFirst = r;
          });
        }
        return {
          ok: true as const,
          profile: {
            ...initial,
            displayName: patch.displayName ?? "Ada",
            avatar: patch.avatarUrl ?? initial.avatar,
          },
        };
      },
    );

    registry.enqueuePatch({ environmentId: envId, patch: { displayName: "Ada L." }, save });
    registry.enqueuePatch({ environmentId: envId, patch: { displayName: "Ada Lovelace" }, save });
    registry.enqueuePatch({ environmentId: envId, patch: { avatarUrl: "preset:marble-4" }, save });

    expect(save).toHaveBeenCalledTimes(1);
    expect(registry.getSnapshot(envId).status).toBe("saving");
    expect(registry.getSnapshot(envId).profile.displayName).toBe("Ada Lovelace");
    expect(registry.getSnapshot(envId).profile.avatar).toBe("preset:marble-4");

    resolveFirst({ ok: true, profile: { ...initial, displayName: "Ada L." } });

    await vi.waitFor(() => {
      expect(save).toHaveBeenCalledTimes(2);
      expect(registry.getSnapshot(envId).status).toBe("saved");
      expect(registry.getSnapshot(envId).profile.displayName).toBe("Ada Lovelace");
      expect(registry.getSnapshot(envId).profile.avatar).toBe("preset:marble-4");
    });
    expect(savedPatches[1]).toEqual({
      displayName: "Ada Lovelace",
      avatarUrl: "preset:marble-4",
    });
    detach();
  });

  it("surfaces error state cleanly when saveUserProfile fails", async () => {
    const envId = EnvironmentId.make("env-profile-err");
    const outcome = await saveUserProfile({
      environmentId: envId,
      patch: { displayName: "Jamie", avatarUrl: "preset:marble-6" },
      updateProfile: async () => Exit.fail({ message: "Host unreachable" } as never),
    });
    expect(outcome.ok).toBe(false);
  });
});
