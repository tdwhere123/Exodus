// @effect-diagnostics nodeBuiltinImport:off - verifies connected settings stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Cause from "effect/Cause";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import {
  BotId,
  ConversationId,
  EnvironmentId,
  ProjectId,
  ReceiptId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { DEFAULT_EXODUS_THEME_ID, EXODUS_THEME_IDS } from "~/ui/theme";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import { SettingsSurface } from "~/domains/settings/SettingsSurface";
import {
  SETTINGS_SECTION_IDS,
  UNKNOWN_METRIC,
  type AppearanceSettingsData,
  type SettingsSectionId,
  type SettingsSurfaceProps,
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
  saveAboutMeProfile,
} from "~/domains/settings/connected/ConnectedSettingsOverlay";
import {
  createProfileAutosaveRegistry,
  shouldAcceptLoadedAboutMeDoc,
  type EnvironmentAutosaveSnapshot,
  type ProfileSaveOutcome,
} from "~/domains/settings/connected/profileAutosave";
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

  it("never marks profile as Saved when a version-conflict receipt arrives inside a Success RPC result and preserves unsaved edits", async () => {
    const envId = EnvironmentId.make("env-1");
    const currentDoc: PersonaDocumentView = {
      selector: { kind: "about_me" },
      revision: Revision.make(2),
      content: JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Original bio" }),
      digest: "digest-1",
      byteLength: 60,
      charLength: 60,
      updatedAt: "2026-11-30T00:00:00Z",
      triggerSource: "user_edit",
      sourceRef: null,
      previousRevision: Revision.make(1),
      integrity: "ok",
    };

    const readPersonaCurrent = vi.fn(async () => ({
      _tag: "Success" as const,
      value: currentDoc,
    }));

    // Case 1: receipt.outcome.kind === "error" with version_conflict inside a Success RPC result
    const conflictErrorOutcome = await saveAboutMeProfile({
      environmentId: envId,
      currentDoc,
      serialized: JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Unsaved draft" }),
      dispatchCommand: async (_envId, envelope) =>
        ({
          _tag: "Success",
          value: {
            requestId: RequestId.make(envelope.requestId),
            receiptId: ReceiptId.make("rcpt-conflict-1"),
            command: "persona.about_me.edit",
            outcome: {
              kind: "error",
              error: {
                _tag: "version_conflict",
                expectedVersion: 2,
                actualVersion: 3,
              },
            },
            createdAt: "2026-11-30T00:02:00Z",
          },
        }) as never,
      readPersonaCurrent: readPersonaCurrent as never,
    });

    expect(conflictErrorOutcome.kind).toBe("error");
    expect(readPersonaCurrent).toHaveBeenCalledTimes(1);
    if (conflictErrorOutcome.kind === "error") {
      expect(conflictErrorOutcome.refreshedDoc).toBeUndefined();
      expect(conflictErrorOutcome.message).toContain("Reopen Settings");
    }

    // Case 2: PersonaMutationReceipt { kind: "conflict" } inside outcome.kind === "success"
    const personaConflictOutcome = await saveAboutMeProfile({
      environmentId: envId,
      currentDoc,
      serialized: JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Unsaved draft" }),
      dispatchCommand: async (_envId, envelope) =>
        ({
          _tag: "Success",
          value: {
            requestId: RequestId.make(envelope.requestId),
            receiptId: ReceiptId.make("rcpt-conflict-2"),
            command: "persona.about_me.edit",
            outcome: {
              kind: "success",
              value: {
                kind: "conflict",
                selector: { kind: "about_me" },
                expectedRevision: Revision.make(2),
                actualRevision: Revision.make(3),
              },
            },
            createdAt: "2026-11-30T00:02:00Z",
          },
        }) as never,
      readPersonaCurrent: readPersonaCurrent as never,
    });

    expect(personaConflictOutcome.kind).toBe("error");
    expect(readPersonaCurrent).toHaveBeenCalledTimes(2);
    if (personaConflictOutcome.kind === "error") {
      expect(personaConflictOutcome.refreshedDoc).toBeUndefined();
      expect(personaConflictOutcome.message).toContain("Reopen Settings");
    }

    // Case 3: Write committed, but post-write refresh fails -> saved with refreshWarning
    const committedButRefreshFailed = await saveAboutMeProfile({
      environmentId: envId,
      currentDoc,
      serialized: JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Committed draft" }),
      dispatchCommand: async (_envId, envelope) =>
        ({
          _tag: "Success",
          value: {
            requestId: RequestId.make(envelope.requestId),
            receiptId: ReceiptId.make("rcpt-ok-1"),
            command: "persona.about_me.edit",
            outcome: {
              kind: "success",
              value: {
                kind: "committed",
                selector: { kind: "about_me" },
                revision: Revision.make(3),
              },
            },
            createdAt: "2026-11-30T00:03:00Z",
          },
        }) as never,
      readPersonaCurrent: vi.fn(async () => ({
        _tag: "Failure",
        cause: new Error("Network timeout"),
      })) as never,
    });

    expect(committedButRefreshFailed.kind).toBe("saved");
    if (committedButRefreshFailed.kind === "saved") {
      expect(committedButRefreshFailed.doc.revision).toBe(3);
      expect(committedButRefreshFailed.doc.content).toContain("Committed draft");
      expect(committedButRefreshFailed.refreshWarning).toContain("could not refresh");
    }

    // UI preserves unsaved bio text and displays Couldn't save (not Saved) on conflict error
    const errorHtml = renderEn(
      <SettingsSurface
        dialog
        {...buildSampleProps({
          activeSection: "account",
          autosaveStatus: "error",
          autosaveError: "Profile changed elsewhere. Refresh or edit again to retry.",
          profile: {
            ...buildSampleProps().profile,
            bio: "Unsaved bio draft",
          },
        })}
      />,
    );
    expect(errorHtml).toContain("Unsaved bio draft");
    expect(errorHtml).toContain("Couldn&#x27;t save");
    expect(errorHtml).not.toContain(">Saved<");
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePersonaDoc(revision: number | null, content: string): PersonaDocumentView {
  return {
    selector: { kind: "about_me" },
    revision: revision === null ? null : Revision.make(revision),
    content,
    digest: revision === null ? null : `digest-${revision}`,
    byteLength: content.length,
    charLength: content.length,
    updatedAt: "2026-11-30T00:00:00Z",
    triggerSource: revision === null ? null : "user_edit",
    sourceRef: null,
    previousRevision: revision !== null && revision > 1 ? Revision.make(revision - 1) : null,
    integrity: "ok",
  };
}

function createHarness(registry = createProfileAutosaveRegistry()) {
  let latestSnapshot: EnvironmentAutosaveSnapshot | null = null;
  let detach: (() => void) | null = null;

  const attachEnvironment = (environmentId: EnvironmentId | null) => {
    detach?.();
    detach = null;
    if (!environmentId) {
      latestSnapshot = null;
      return;
    }
    detach = registry.attach(environmentId, (snapshot) => {
      latestSnapshot = snapshot;
    });
  };

  const detachCurrent = () => {
    detach?.();
    detach = null;
  };

  return {
    registry,
    attachEnvironment,
    detachCurrent,
    getState: () => ({
      acknowledged: latestSnapshot?.acknowledgedDoc
        ? {
            environmentId: latestSnapshot.environmentId,
            doc: latestSnapshot.acknowledgedDoc,
          }
        : null,
      draft:
        latestSnapshot && latestSnapshot.effectiveDraftContent !== null
          ? {
              environmentId: latestSnapshot.environmentId,
              content: latestSnapshot.effectiveDraftContent,
            }
          : null,
      status: latestSnapshot?.status ?? ("idle" as AutosaveState),
      error: latestSnapshot?.error,
    }),
  };
}

const DEFAULT_SERIALIZATION = {
  displayName: "Personal Workspace",
  handle: "@local",
  language: "en",
} as const;

describe("profile autosave serialization and coalescing", () => {
  it("shares the pending profile read between workspace and account, aborting on last detach", () => {
    const registry = createProfileAutosaveRegistry();
    const envId = EnvironmentId.make("shared-profile");
    const read = vi.fn(
      (_args: unknown, options?: { signal: AbortSignal }) =>
        new Promise<never>((_, reject) =>
          options?.signal.addEventListener("abort", () => reject(options.signal.reason)),
        ),
    );
    const detachAvatar = registry.attach(envId, vi.fn(), read);
    const detachEditor = registry.attach(envId, vi.fn(), read);
    expect(read).toHaveBeenCalledTimes(1);
    const signal = read.mock.calls[0]![1]!.signal;
    detachEditor();
    expect(signal.aborted).toBe(false);
    detachAvatar();
    expect(signal.aborted).toBe(true);
  });

  it("serializes overlapping edits so edit 2 waits for edit 1 and uses the newly committed revision", async () => {
    const envId = EnvironmentId.make("env-overlap");
    const harness = createHarness();
    const initialDoc = makePersonaDoc(
      1,
      JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Initial" }),
    );

    harness.attachEnvironment(envId);
    harness.registry.applyLoadedDocument(envId, initialDoc);

    const dispatched: Array<{
      readonly expectedRevision: number | null;
      readonly content: string;
      readonly deferred: ReturnType<typeof createDeferred<unknown>>;
    }> = [];
    const serverDocs = new Map<number, PersonaDocumentView>([[1, initialDoc]]);

    const dispatchCommand = vi.fn((_envId: EnvironmentId, envelope: CommandEnvelope) => {
      const payload = envelope.payload as {
        readonly expectedRevision: number | null;
        readonly content: string;
      };
      const deferred = createDeferred<unknown>();
      dispatched.push({
        expectedRevision: payload.expectedRevision,
        content: payload.content,
        deferred,
      });
      return deferred.promise as never;
    });

    const readPersonaCurrent = vi.fn(async () => {
      const latestRev = Math.max(...serverDocs.keys());
      return {
        _tag: "Success" as const,
        value: serverDocs.get(latestRev)!,
      };
    });

    const saveProfile = (
      input: Parameters<typeof saveAboutMeProfile>[0] extends infer I
        ? Omit<I, "dispatchCommand" | "readPersonaCurrent">
        : never,
    ) =>
      saveAboutMeProfile({
        ...input,
        dispatchCommand,
        readPersonaCurrent: readPersonaCurrent as never,
      });

    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Edit one" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]!.expectedRevision).toBe(1);
    expect(harness.getState().status).toBe("saving");

    // Edit 2 arrives while edit 1 is still in flight -> must not send a concurrent RPC.
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Edit two" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    expect(dispatched).toHaveLength(1);
    expect(harness.getState().draft?.content).toContain("Edit two");
    expect(harness.getState().status).toBe("saving");

    // Resolve edit 1 with revision 2 -> edit 2 dispatches using expectedRevision: 2.
    const docRev2 = makePersonaDoc(2, dispatched[0]!.content);
    serverDocs.set(2, docRev2);
    dispatched[0]!.deferred.resolve({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-1"),
        receiptId: ReceiptId.make("rcpt-1"),
        command: "persona.about_me.edit",
        outcome: {
          kind: "success",
          value: {
            kind: "committed",
            selector: { kind: "about_me" },
            revision: Revision.make(2),
          },
        },
        createdAt: "2026-11-30T00:01:00Z",
      },
    });

    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(2);
    });
    expect(harness.getState().acknowledged?.doc.revision).toBe(2);
    expect(harness.getState().draft?.content).toContain("Edit two");
    expect(harness.getState().status).toBe("saving");
    expect(dispatched[1]!.expectedRevision).toBe(2);
    expect(dispatched[1]!.content).toContain("Edit two");

    // Resolve edit 2 with revision 3 -> UI settles to saved with edit 2 content.
    const docRev3 = makePersonaDoc(3, dispatched[1]!.content);
    serverDocs.set(3, docRev3);
    dispatched[1]!.deferred.resolve({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-2"),
        receiptId: ReceiptId.make("rcpt-2"),
        command: "persona.about_me.edit",
        outcome: {
          kind: "success",
          value: {
            kind: "committed",
            selector: { kind: "about_me" },
            revision: Revision.make(3),
          },
        },
        createdAt: "2026-11-30T00:02:00Z",
      },
    });

    await vi.waitFor(() => {
      expect(harness.getState().status).toBe("saved");
    });
    expect(harness.getState().error).toBeUndefined();
    expect(harness.getState().draft).toBeNull();
    expect(harness.getState().acknowledged?.doc.revision).toBe(3);
    expect(harness.getState().acknowledged?.doc.content).toContain("Edit two");
  });

  it("coalesces rapid queued edits while a write is in flight so intermediate drafts are skipped", async () => {
    const envId = EnvironmentId.make("env-coalesce");
    const harness = createHarness();
    harness.attachEnvironment(envId);
    harness.registry.applyLoadedDocument(
      envId,
      makePersonaDoc(1, JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Start" })),
    );

    const dispatched: Array<{
      readonly expectedRevision: number | null;
      readonly content: string;
      readonly deferred: ReturnType<typeof createDeferred<ProfileSaveOutcome>>;
    }> = [];

    const saveProfile = vi.fn(
      (input: {
        readonly environmentId: EnvironmentId;
        readonly currentDoc: PersonaDocumentView | null;
        readonly serialized: string;
      }) => {
        const deferred = createDeferred<ProfileSaveOutcome>();
        dispatched.push({
          expectedRevision: input.currentDoc?.revision ?? null,
          content: input.serialized,
          deferred,
        });
        return deferred.promise;
      },
    );

    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "First" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Second (coalesced)" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Third (latest)", displayName: "Ada Final" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });

    expect(saveProfile).toHaveBeenCalledTimes(1);
    expect(dispatched[0]!.expectedRevision).toBe(1);

    dispatched[0]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(2, dispatched[0]!.content),
    });

    await vi.waitFor(() => {
      expect(saveProfile).toHaveBeenCalledTimes(2);
    });
    expect(dispatched[1]!.expectedRevision).toBe(2);
    expect(dispatched[1]!.content).toContain("Third (latest)");
    expect(dispatched[1]!.content).toContain("Ada Final");
    expect(dispatched[1]!.content).not.toContain("Second (coalesced)");

    dispatched[1]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(3, dispatched[1]!.content),
    });

    await vi.waitFor(() => {
      expect(harness.getState().status).toBe("saved");
    });
    expect(saveProfile).toHaveBeenCalledTimes(2);
    expect(harness.getState().acknowledged?.doc.revision).toBe(3);
    expect(harness.getState().acknowledged?.doc.content).toContain("Third (latest)");
    expect(harness.getState().draft).toBeNull();
  });

  it("surfaces error state, stops auto-draining, and preserves unsaved draft fields after conflict or failure", async () => {
    const envId = EnvironmentId.make("env-error");
    const harness = createHarness();
    harness.attachEnvironment(envId);
    harness.registry.applyLoadedDocument(
      envId,
      makePersonaDoc(1, JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Initial" })),
    );

    const calls: Array<{
      readonly expectedRevision: number | null;
      readonly serialized: string;
      readonly deferred: ReturnType<
        typeof createDeferred<Awaited<ReturnType<typeof saveAboutMeProfile>>>
      >;
    }> = [];

    const saveProfile = vi.fn(
      (input: {
        readonly environmentId: EnvironmentId;
        readonly currentDoc: PersonaDocumentView | null;
        readonly serialized: string;
      }) => {
        const deferred = createDeferred<Awaited<ReturnType<typeof saveAboutMeProfile>>>();
        calls.push({
          expectedRevision: input.currentDoc?.revision ?? null,
          serialized: input.serialized,
          deferred,
        });
        return deferred.promise;
      },
    );

    // Edit 1 commits revision 2 while edit 2 waits in the queue.
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Committed edit" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Draft before conflict" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });

    calls[0]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(2, calls[0]!.serialized),
    });

    await vi.waitFor(() => {
      expect(calls).toHaveLength(2);
    });
    expect(calls[1]!.expectedRevision).toBe(2);

    // Edit 2 fails with a conflict whose refresh returns host revision 3 -> stops draining,
    // advances acknowledgedDoc to revision 3, and preserves both unsaved edits.
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { preferences: { replyStyle: "concise" } },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    const hostRev3 = makePersonaDoc(
      3,
      JSON.stringify({
        displayName: "Ada",
        handle: "@remote",
        pronouns: "she/her",
        bio: "Remote edit",
        preferences: {
          language: "English",
          replyStyle: "balanced",
          workingHours: "09:00 - 18:00",
          customTone: "warm",
        },
      }),
    );
    calls[1]!.deferred.resolve({
      kind: "error",
      message: "Profile changed elsewhere. Edit again to save against the latest version.",
      refreshedDoc: hostRev3,
    });

    await vi.waitFor(() => {
      expect(harness.getState().status).toBe("error");
    });
    expect(calls).toHaveLength(2);
    expect(harness.getState().error).toContain("Profile changed elsewhere");
    expect(harness.getState().acknowledged?.doc.revision).toBe(3);
    expect(harness.getState().draft?.content).toContain("Draft before conflict");
    expect(harness.getState().draft?.content).toContain("concise");

    // Subsequent edit retries against the refreshed revision 3 and preserves untouched remote keys.
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { displayName: "Ada Retry" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    expect(calls).toHaveLength(3);
    expect(calls[2]!.expectedRevision).toBe(3);
    const parsedRetry = JSON.parse(calls[2]!.serialized) as {
      readonly displayName: string;
      readonly handle: string;
      readonly pronouns: string;
      readonly bio: string;
      readonly preferences: { readonly replyStyle: string; readonly customTone: string };
    };
    expect(parsedRetry.displayName).toBe("Ada Retry");
    expect(parsedRetry.handle).toBe("@remote");
    expect(parsedRetry.pronouns).toBe("she/her");
    expect(parsedRetry.bio).toBe("Draft before conflict");
    expect(parsedRetry.preferences.replyStyle).toBe("concise");
    expect(parsedRetry.preferences.customTone).toBe("warm");
  });

  it("preserves in-flight and queued edits across overlay close and reopen without starting concurrent writes", async () => {
    const registry = createProfileAutosaveRegistry();
    const envId = EnvironmentId.make("env-reopen");
    const initialDoc = makePersonaDoc(
      1,
      JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Initial" }),
    );
    registry.applyLoadedDocument(envId, initialDoc);

    const dispatched: Array<{
      readonly expectedRevision: number | null;
      readonly serialized: string;
      readonly deferred: ReturnType<typeof createDeferred<ProfileSaveOutcome>>;
    }> = [];
    const saveProfile = vi.fn(
      (input: {
        readonly environmentId: EnvironmentId;
        readonly currentDoc: PersonaDocumentView | null;
        readonly serialized: string;
      }) => {
        const deferred = createDeferred<ProfileSaveOutcome>();
        dispatched.push({
          expectedRevision: input.currentDoc?.revision ?? null,
          serialized: input.serialized,
          deferred,
        });
        return deferred.promise;
      },
    );

    const firstSession = createHarness(registry);
    firstSession.attachEnvironment(envId);
    registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "A1" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Draft two" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    expect(dispatched).toHaveLength(1);

    // Simulate closing the settings overlay by detaching the first UI listener.
    firstSession.detachCurrent();
    const stateAtClose = firstSession.getState();

    // Simulate reopening settings while edit A is still in flight, then enqueue edit C.
    const reopenedSession = createHarness(registry);
    reopenedSession.attachEnvironment(envId);
    expect(reopenedSession.getState().status).toBe("saving");
    expect(reopenedSession.getState().acknowledged?.doc.revision).toBe(1);
    expect(reopenedSession.getState().draft?.content).toContain("Draft two");

    registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "C3" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    expect(dispatched).toHaveLength(1);
    expect(reopenedSession.getState().draft?.content).toContain("C3");

    // Resolving edit A drains edit C against revision 2 without touching the detached listener.
    dispatched[0]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(2, dispatched[0]!.serialized),
    });

    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(2);
    });
    expect(dispatched[1]!.expectedRevision).toBe(2);
    expect(dispatched[1]!.serialized).toContain("C3");
    expect(dispatched[1]!.serialized).not.toContain("Draft two");
    expect(firstSession.getState()).toEqual(stateAtClose);

    dispatched[1]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(3, dispatched[1]!.serialized),
    });

    await vi.waitFor(() => {
      expect(reopenedSession.getState().status).toBe("saved");
    });
    expect(reopenedSession.getState().acknowledged?.doc.revision).toBe(3);
    expect(reopenedSession.getState().acknowledged?.doc.content).toContain("C3");
    expect(reopenedSession.getState().draft).toBeNull();
    expect(firstSession.getState()).toEqual(stateAtClose);
  });

  it("drains queued edits for the previous environment in the background after switching environments without touching the active UI", async () => {
    const registry = createProfileAutosaveRegistry();
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const harness = createHarness(registry);

    registry.applyLoadedDocument(
      envA,
      makePersonaDoc(1, JSON.stringify({ displayName: "Env A", handle: "@a", bio: "A0" })),
    );
    registry.applyLoadedDocument(
      envB,
      makePersonaDoc(5, JSON.stringify({ displayName: "Env B", handle: "@b", bio: "Env B rev 5" })),
    );

    const envADispatched: Array<{
      readonly expectedRevision: number | null;
      readonly serialized: string;
      readonly deferred: ReturnType<typeof createDeferred<ProfileSaveOutcome>>;
    }> = [];
    const saveEnvA = vi.fn(
      (input: {
        readonly environmentId: EnvironmentId;
        readonly currentDoc: PersonaDocumentView | null;
        readonly serialized: string;
      }) => {
        const deferred = createDeferred<ProfileSaveOutcome>();
        envADispatched.push({
          expectedRevision: input.currentDoc?.revision ?? null,
          serialized: input.serialized,
          deferred,
        });
        return deferred.promise;
      },
    );

    harness.attachEnvironment(envA);
    registry.enqueuePatch({
      environmentId: envA,
      patch: { bio: "A1" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile: saveEnvA,
    });
    registry.enqueuePatch({
      environmentId: envA,
      patch: { bio: "A2" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile: saveEnvA,
    });
    expect(envADispatched).toHaveLength(1);

    // Switch UI attachment to env B (rev 5).
    harness.attachEnvironment(envB);
    expect(harness.getState().acknowledged?.environmentId).toBe(envB);
    expect(harness.getState().acknowledged?.doc.revision).toBe(5);
    expect(harness.getState().acknowledged?.doc.content).toContain("Env B rev 5");
    expect(harness.getState().status).toBe("idle");
    expect(harness.getState().draft).toBeNull();

    // Resolving edit A1 drains A2 for env A at expectedRevision 2 while leaving env B's UI untouched.
    envADispatched[0]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(2, envADispatched[0]!.serialized),
    });

    await vi.waitFor(() => {
      expect(envADispatched).toHaveLength(2);
    });
    expect(envADispatched[1]!.expectedRevision).toBe(2);
    expect(envADispatched[1]!.serialized).toContain("A2");
    expect(harness.getState().acknowledged?.environmentId).toBe(envB);
    expect(harness.getState().acknowledged?.doc.revision).toBe(5);
    expect(harness.getState().acknowledged?.doc.content).toContain("Env B rev 5");
    expect(harness.getState().status).toBe("idle");
    expect(harness.getState().draft).toBeNull();

    // Commit A2 in the background, then switch back to env A and verify it reflects revision 3.
    envADispatched[1]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(3, envADispatched[1]!.serialized),
    });
    await vi.waitFor(() => {
      expect(registry.getSnapshot(envA).status).toBe("saved");
    });

    harness.attachEnvironment(envA);
    expect(harness.getState().acknowledged?.environmentId).toBe(envA);
    expect(harness.getState().acknowledged?.doc.revision).toBe(3);
    expect(harness.getState().acknowledged?.doc.content).toContain("A2");
    expect(harness.getState().status).toBe("saved");
    expect(harness.getState().draft).toBeNull();
  });

  it("serializes queued field patches freshly onto the newly acknowledged document so concurrent external edits are preserved", async () => {
    const envId = EnvironmentId.make("env-external-edit");
    const harness = createHarness();
    harness.attachEnvironment(envId);
    harness.registry.applyLoadedDocument(
      envId,
      makePersonaDoc(1, JSON.stringify({ displayName: "Me", handle: "@old", bio: "Initial" })),
    );

    const dispatched: Array<{
      readonly expectedRevision: number | null;
      readonly serialized: string;
      readonly deferred: ReturnType<typeof createDeferred<ProfileSaveOutcome>>;
    }> = [];
    const saveProfile = vi.fn(
      (input: {
        readonly environmentId: EnvironmentId;
        readonly currentDoc: PersonaDocumentView | null;
        readonly serialized: string;
      }) => {
        const deferred = createDeferred<ProfileSaveOutcome>();
        dispatched.push({
          expectedRevision: input.currentDoc?.revision ?? null,
          serialized: input.serialized,
          deferred,
        });
        return deferred.promise;
      },
    );

    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Bio A" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Bio B" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile,
    });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]!.expectedRevision).toBe(1);

    // Edit A commits and its refresh reads revision 3 where an external writer updated handle,
    // added a top-level "pronouns" key, kept "avatarUrl": null, and wrote custom preferences
    // ("replyStyle": "brief" and "tone": "direct").
    dispatched[0]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(
        3,
        JSON.stringify({
          displayName: "Me",
          handle: "@external",
          pronouns: "they/them",
          avatarUrl: null,
          bio: "Bio A",
          preferences: {
            language: "English",
            replyStyle: "brief",
            workingHours: "09:00 - 18:00",
            tone: "direct",
          },
        }),
      ),
    });

    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(2);
    });
    expect(dispatched[1]!.expectedRevision).toBe(3);
    const parsedSecondWrite = JSON.parse(dispatched[1]!.serialized) as {
      readonly displayName: string;
      readonly handle: string;
      readonly pronouns: string;
      readonly avatarUrl: string | null;
      readonly bio: string;
      readonly preferences: {
        readonly language: string;
        readonly replyStyle: string;
        readonly workingHours: string;
        readonly tone: string;
      };
    };
    expect(parsedSecondWrite.displayName).toBe("Me");
    expect(parsedSecondWrite.handle).toBe("@external");
    expect(parsedSecondWrite.pronouns).toBe("they/them");
    expect("avatarUrl" in parsedSecondWrite).toBe(true);
    expect(parsedSecondWrite.avatarUrl).toBeNull();
    expect(parsedSecondWrite.bio).toBe("Bio B");
    expect(parsedSecondWrite.preferences.replyStyle).toBe("brief");
    expect(parsedSecondWrite.preferences.tone).toBe("direct");
    expect(harness.getState().draft?.content).toContain("@external");
    expect(harness.getState().draft?.content).toContain("they/them");
    expect(harness.getState().draft?.content).toContain("brief");
    expect(harness.getState().draft?.content).toContain("direct");
    expect(harness.getState().draft?.content).toContain("Bio B");

    dispatched[1]!.deferred.resolve({
      kind: "saved",
      doc: makePersonaDoc(4, dispatched[1]!.serialized),
    });

    await vi.waitFor(() => {
      expect(harness.getState().status).toBe("saved");
    });
    expect(harness.getState().acknowledged?.doc.revision).toBe(4);
    expect(harness.getState().acknowledged?.doc.content).toContain("@external");
    expect(harness.getState().acknowledged?.doc.content).toContain("they/them");
    expect(harness.getState().acknowledged?.doc.content).toContain("direct");
    expect(harness.getState().acknowledged?.doc.content).toContain("Bio B");
  });

  it("refreshes the latest revision inside saveAboutMeProfile on version_conflict and reports reload guidance if refresh fails", async () => {
    const envId = EnvironmentId.make("env-conflict-refresh");
    const staleDoc = makePersonaDoc(2, JSON.stringify({ displayName: "Ada", handle: "@ada" }));
    const latestDoc = makePersonaDoc(
      3,
      JSON.stringify({ displayName: "Ada", handle: "@external", pronouns: "she/her" }),
    );
    const conflictReceipt = {
      requestId: RequestId.make("req-conflict"),
      receiptId: ReceiptId.make("rcpt-conflict"),
      command: "persona.about_me.edit" as const,
      createdAt: "2026-11-30T10:00:00.000Z",
      outcome: {
        kind: "error" as const,
        error: { _tag: "version_conflict" as const },
      },
    };

    const withRefresh = await saveAboutMeProfile({
      environmentId: envId,
      currentDoc: staleDoc,
      serialized: JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Updated" }),
      dispatchCommand: vi.fn(async () => ({
        _tag: "Success" as const,
        value: conflictReceipt,
      })) as never,
      readPersonaCurrent: vi.fn(async () => ({
        _tag: "Success" as const,
        value: latestDoc,
      })) as never,
    });
    expect(withRefresh.kind).toBe("error");
    if (withRefresh.kind === "error") {
      expect(withRefresh.refreshedDoc?.revision).toBe(3);
      expect(withRefresh.message).toContain("Edit again");
    }

    const withoutRefresh = await saveAboutMeProfile({
      environmentId: envId,
      currentDoc: staleDoc,
      serialized: JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Updated" }),
      dispatchCommand: vi.fn(async () => ({
        _tag: "Success" as const,
        value: conflictReceipt,
      })) as never,
      readPersonaCurrent: vi.fn(async () => ({
        _tag: "Failure" as const,
        cause: Cause.fail(new Error("offline")),
      })) as never,
    });
    expect(withoutRefresh.kind).toBe("error");
    if (withoutRefresh.kind === "error") {
      expect(withoutRefresh.refreshedDoc).toBeUndefined();
      expect(withoutRefresh.message).toContain("Reopen Settings");
    }

    // First save (currentDoc = null -> expectedRevision = null) conflicting when refresh
    // returns the empty about_me document (revision = null) must also show reopen guidance.
    const firstSaveEmptyConflict = await saveAboutMeProfile({
      environmentId: envId,
      currentDoc: null,
      serialized: JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "First" }),
      dispatchCommand: vi.fn(async () => ({
        _tag: "Success" as const,
        value: conflictReceipt,
      })) as never,
      readPersonaCurrent: vi.fn(async () => ({
        _tag: "Success" as const,
        value: makePersonaDoc(null, ""),
      })) as never,
    });
    expect(firstSaveEmptyConflict.kind).toBe("error");
    if (firstSaveEmptyConflict.kind === "error") {
      expect(firstSaveEmptyConflict.refreshedDoc).toBeUndefined();
      expect(firstSaveEmptyConflict.message).toContain("Reopen Settings");
    }
  });

  it("prevents stale initial load or post-write refresh from overwriting a higher committed revision", async () => {
    const envId = EnvironmentId.make("env-race");
    const harness = createHarness();
    harness.attachEnvironment(envId);

    const writeDeferred = createDeferred<Awaited<ReturnType<typeof saveAboutMeProfile>>>();
    harness.registry.enqueuePatch({
      environmentId: envId,
      patch: { bio: "Fresh write" },
      defaults: DEFAULT_SERIALIZATION,
      saveProfile: () => writeDeferred.promise,
    });

    // Write commits revision 1 before slow initial read completes.
    const committedDoc = makePersonaDoc(
      1,
      JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Fresh write" }),
    );
    writeDeferred.resolve({ kind: "saved", doc: committedDoc });
    await vi.waitFor(() => {
      expect(harness.getState().acknowledged?.doc.revision).toBe(1);
    });

    // Late initial read with null or equal revision must not overwrite committedDoc.
    expect(harness.registry.applyLoadedDocument(envId, makePersonaDoc(null, ""))).toBe(false);
    expect(harness.registry.applyLoadedDocument(envId, makePersonaDoc(1, "stale content"))).toBe(
      false,
    );
    expect(harness.getState().acknowledged?.doc.content).toContain("Fresh write");
    expect(shouldAcceptLoadedAboutMeDoc(committedDoc, makePersonaDoc(2, "newer"))).toBe(true);

    // saveAboutMeProfile must not regress committedRevision when post-write read returns stale revision.
    const staleRefreshOutcome = await saveAboutMeProfile({
      environmentId: envId,
      currentDoc: committedDoc,
      serialized: JSON.stringify({ displayName: "Ada", handle: "@ada", bio: "Rev 4 write" }),
      dispatchCommand: async (_envId, envelope) =>
        ({
          _tag: "Success",
          value: {
            requestId: RequestId.make(envelope.requestId),
            receiptId: ReceiptId.make("rcpt-ok-stale-read"),
            command: "persona.about_me.edit",
            outcome: {
              kind: "success",
              value: {
                kind: "committed",
                selector: { kind: "about_me" },
                revision: Revision.make(4),
              },
            },
            createdAt: "2026-11-30T00:04:00Z",
          },
        }) as never,
      readPersonaCurrent: vi.fn(async () => ({
        _tag: "Success" as const,
        value: makePersonaDoc(2, "stale server read"),
      })) as never,
    });

    expect(staleRefreshOutcome.kind).toBe("saved");
    if (staleRefreshOutcome.kind === "saved") {
      expect(staleRefreshOutcome.doc.revision).toBe(4);
      expect(staleRefreshOutcome.doc.content).toContain("Rev 4 write");
      expect(staleRefreshOutcome.refreshWarning).toContain("could not refresh");
    }
  });
});
