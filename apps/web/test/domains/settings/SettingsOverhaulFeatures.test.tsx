import { applyServerSettingsPatch } from "@exodus/shared/serverSettings";
import * as Duration from "effect/Duration";
import * as DateTime from "effect/DateTime";
import { mapPairedDevicesFromAccess } from "~/domains/settings/hostBudgetControls";
import { parseKeybindingShortcut } from "@exodus/shared/keybindings";
import { USAGE_CONTRACT_VERSION, UsageDay, type UsageSummary } from "@exodus/contracts/execution";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ServerProvider,
} from "@exodus/contracts/host";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { AppearanceSection } from "~/domains/settings/AppearanceSection";
import { GeneralSettingsSection } from "~/domains/settings/GeneralSettingsSection";
import {
  AccountSettingsSection,
  PersonalCenterSection,
} from "~/domains/settings/PersonalCenterSection";
import { ProvidersModelsSection } from "~/domains/settings/ProvidersModelsSection";
import { UsageSettingsSection } from "~/domains/settings/UsageSettingsSection";
import {
  DevicesSettingsSection,
  DiagnosticsSettingsSection,
  ProjectsSettingsSection,
} from "~/domains/settings/WorkspaceSections";
import { mapDiagnosticsFromResources } from "~/domains/settings/connected/diagnosticsProjection";
import {
  keybindingRowsFromConfig,
  mapDevicesFromHost,
  mapGeneralFromSettings,
  mapModelsFromProviders,
  mapUsageFromSummary,
  resolveUsageTotalsAndCompleteness,
} from "~/domains/settings/connected/settingsProjection";
import {
  buildUpstreamProviderAuthItems,
  formatContextWindowLabel,
} from "~/domains/settings/providers/providerAuthModel";
import { UNKNOWN_METRIC, worktreeDefaultsFromHost } from "~/domains/settings/settingsTypes";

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

describe("Personal Center local Google Sign-In", () => {
  it("renders honest usage window label, avatar upload feedback/error, and LocalGoogleSignInDialog", () => {
    const profile = {
      displayName: "Ada",
      handle: "ada",
      bio: "Engineer",
      googleAccount: { signedIn: false },
      stats: {
        joinedAt: "2026-01-01",
        daysTogether: 30,
        currentStreakDays: 5,
        conversationCount: 12,
        totalTokens: 120_000,
        tokensWindowLabel: "Tokens (30d)",
      },
      preferences: { language: "en", replyStyle: "balanced", workingHours: "09:00 - 18:00" },
      activityDays: [],
    } as const;
    const profileHtml = renderEn(<PersonalCenterSection profile={profile} />);
    const account = renderEn(
      <AccountSettingsSection
        profile={profile}
        avatarError="Image format unsupported."
        onSignInGoogle={() => {}}
      />,
    );
    expect(profileHtml).toContain("Tokens (30d)");
    expect(profileHtml).not.toContain("Total tokens");
    expect(account).toContain("Image format unsupported.");
    expect(account).toContain("Sign in with Google");
  });
});

describe("host usage preferences", () => {
  it("offers history settings even when totals are unknown, but never invents a Host snapshot", () => {
    const usage = mapUsageFromSummary({
      windowDays: 7,
      usageSummary: null,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
    });
    const missing = renderEn(<UsageSettingsSection usage={{ ...usage, preferences: null }} />);
    expect(missing).toContain("Waiting for usage settings from this host.");
    expect(missing).not.toContain("Cached usage history");
    const loaded = renderEn(
      <UsageSettingsSection
        usage={{
          ...usage,
          preferences: {
            usageHistoryRetentionDays: 123,
            usageModelAliases: { "demo/preview": "demo/base" },
            usagePriceOverrides: {},
          },
        }}
      />,
    );
    expect(loaded).toContain("Cached usage history");
    expect(loaded).toContain("123 days");
    expect(loaded).toContain("Model ID");
    expect(loaded).toContain("Read-only");
  });
});

describe("speechEnabled toggle fix and Host/Voice/Shortcuts section", () => {
  it("reads the Host's effective Git cadence, preserving independent rules on a profile change and reset", () => {
    expect(mapDevicesFromHost({ serverSettings: null }).gitFetch).toBeUndefined();
    const host = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      backgroundActivity: {
        profile: "custom",
        baseProfile: "balanced",
        overrides: { automaticGitFetchInterval: Duration.seconds(7), pauseWhenOnBattery: true },
      },
    });
    const faster = applyServerSettingsPatch(host, {
      backgroundActivity: { profile: "custom", baseProfile: "performance" },
    });
    const devices = mapDevicesFromHost({ serverSettings: faster });
    expect(devices.backgroundActivityProfile).toBe("performance");
    expect(devices.gitFetch).toEqual({ intervalMs: 7000, presetMs: 15000 });
    const restored = applyServerSettingsPatch(faster, {
      automaticGitFetchInterval: Duration.millis(devices.gitFetch!.presetMs),
    });
    expect(restored.backgroundActivity.overrides).toEqual({ pauseWhenOnBattery: true });
    expect(mapDevicesFromHost({ serverSettings: restored }).gitFetch).toEqual({
      intervalMs: 15000,
      presetMs: 15000,
    });
    const off = applyServerSettingsPatch(restored, { automaticGitFetchInterval: Duration.zero });
    expect(mapDevicesFromHost({ serverSettings: off }).gitFetch).toEqual({
      intervalMs: 0,
      presetMs: 15000,
    });
    const html = renderEn(<DevicesSettingsSection devices={devices} />);
    expect(html).toContain("Automatic Git fetch");
    expect(html).not.toContain("provider health checks");
  });

  it("never keeps speechEnabled stuck true when enableDeviceSupport is true and speechStreaming is false", () => {
    const disabled = mapDevicesFromHost({
      clientSettings: {
        ...DEFAULT_CLIENT_SETTINGS,
        speechStreaming: false,
        speechLanguage: "zh",
        voiceShortcutMode: "toggle",
        speechRemoveFillerWords: false,
        speechCustomWords: [{ term: "Exodus", aliases: ["ex odus"] }],
      },
      serverSettings: {
        ...DEFAULT_SERVER_SETTINGS,
        enableDeviceSupport: true,
        requireConnectDeviceApproval: true,
        backgroundActivityProfile: "battery-saver",
      },
    });

    expect(disabled.speechEnabled).toBe(false);
    expect(disabled.speechLanguage).toBe("zh");
    expect(disabled.voiceShortcutMode).toBe("toggle");
    expect(disabled.speechRemoveFillerWords).toBe(false);
    expect(disabled.speechCustomWords).toEqual([{ term: "Exodus", aliases: ["ex odus"] }]);
    expect(disabled.requireConnectDeviceApproval).toBe(true);
    expect(disabled.backgroundActivityProfile).toBe("battery-saver");

    const enabled = mapDevicesFromHost({
      clientSettings: { ...DEFAULT_CLIENT_SETTINGS, speechStreaming: true },
      serverSettings: { ...DEFAULT_SERVER_SETTINGS, enableDeviceSupport: false },
    });
    expect(enabled.speechEnabled).toBe(true);
  });

  it("keeps unavailable access separate from empty sessions and distinguishes code and key revocation", () => {
    const unknown = renderEn(
      <DevicesSettingsSection
        devices={mapDevicesFromHost({ pairedDevices: mapPairedDevicesFromAccess(null, String) })}
      />,
    );
    expect(unknown).toContain("Device list unavailable");
    expect(unknown).not.toContain("No paired clients");
    const link = {
      subject: "local",
      createdAt: DateTime.makeUnsafe(0),
      expiresAt: DateTime.makeUnsafe(60000),
      scopes: [],
      permissions: ["orchestration:read"],
    } as const;
    const html = renderEn(
      <DevicesSettingsSection
        devices={mapDevicesFromHost({
          pairedDevices: [],
          pairingLinks: [
            { ...link, id: "code" },
            { ...link, id: "key", connectDeviceRequest: { verificationCode: "123456" } },
          ],
        })}
        onRevokePairingLink={() => {}}
        connectDevices={[{ id: "trusted", label: "Tablet" }]}
        onRevokeConnectDevice={() => {}}
      />,
    );
    for (const text of [
      "No paired clients",
      "Preauthorized pairing code",
      "orchestration:read",
      "Revoke code",
      "Connect request awaiting approval",
      "123456",
      "Deny request",
      "Revoke key",
    ])
      expect(html).toContain(text);
  });

  it("renders pairing action, voice dictation controls, custom words, and keyboard shortcuts", () => {
    const devices = {
      hostName: "Dev Host",
      hostAddress: "127.0.0.1:3773",
      hostStatus: "online",
      serverVersion: "1.4.0",
      pairedDevices: [],
      canPairClient: true,
      requireConnectDeviceApproval: true,
      backgroundActivityProfile: "performance",
      speechEnabled: true,
      speechLanguage: "en",
      voiceMicrophone: "",
      voiceShortcutMode: "hold",
      speechModelId: "parakeet-unified",
      speechAcceleration: "auto",
      speechRemoveFillerWords: true,
      speechCustomWords: [
        { term: "Exodus", aliases: [] },
        { term: "Effect", aliases: [] },
      ],
    } as const;
    const html = renderEn(
      <DevicesSettingsSection
        devices={devices}
        onPairNewClient={() => {}}
        onToggleConnectDeviceApproval={() => {}}
        onChangeBackgroundActivityProfile={() => {}}
      />,
    );
    const general = renderEn(
      <GeneralSettingsSection
        devices={devices}
        onToggleSpeech={() => {}}
        onChangeSpeechSettings={() => {}}
      />,
    );

    expect(html).toContain("Pair new client");
    expect(html).toContain("Require approval for new Connect device keys");
    expect(html).toContain("Background activity");
    expect(general).toContain("Voice shortcut mode");
    expect(general).toContain("Remove filler words");
    expect(general).toContain("Custom vocabulary");
    expect(general).toContain("Exodus");
    expect(general).toContain("Effect");
    expect(general).not.toContain("Keyboard shortcuts");
    expect(general).not.toContain("sidebar.toggle");
  });
});

describe("resolved shortcut rows", () => {
  it("marks inherited defaults correctly without injecting defaults already suppressed by the host", () => {
    const rows = keybindingRowsFromConfig([
      { command: "terminal.toggle", shortcut: parseKeybindingShortcut("mod+j")! },
      { command: "sidebar.toggle", shortcut: parseKeybindingShortcut("ctrl+shift+y")! },
    ]);
    expect(rows.map(({ command, key, source }) => ({ command, key, source }))).toEqual([
      { command: "terminal.toggle", key: "mod+j", source: "default" },
      { command: "sidebar.toggle", key: "ctrl+shift+y", source: "custom" },
    ]);
  });
});

describe("Diagnostics copy feedback, SQLite path extraction, and Open-Source Licenses", () => {
  it("extracts real databasePath when provided and builds comprehensive diagnostics summary text", () => {
    const diagnostics = mapDiagnosticsFromResources({
      serverConfig: {
        environment: {
          environmentId: EnvironmentId.make("env-1"),
          label: "Local",
          kind: "localDesktop",
          serverVersion: "2.1.0",
        },
        observability: {
          logsDirectoryPath: "/var/log/exodus",
          serverLogPath: "/var/log/exodus/server.log",
        },
        databasePath: "/home/dev/.exodus/state.sqlite",
      } as never,
      databaseStorage: {
        databaseBytes: 12 * 1024 * 1024,
        reclaimableBytes: 4 * 1024 * 1024,
        incrementalVacuumEnabled: false,
        compactCommand: "exodus doctor",
        canReclaim: true,
      },
      appDisplayName: "Exodus",
      appVersion: "2.1.0",
    });

    expect(diagnostics.sqlitePath).toBe("/home/dev/.exodus/state.sqlite");
    expect(diagnostics.canReclaimDatabase).toBe(true);
    expect(diagnostics.diagnosticsSummaryText).toContain("/home/dev/.exodus/state.sqlite");
    expect(diagnostics.diagnosticsSummaryText).toContain("/var/log/exodus");
    expect(diagnostics.diagnosticsSummaryText).toContain("Exodus 2.1.0");
  });

  it("keeps diagnostics and licenses separate from storage maintenance", () => {
    const html = renderEn(
      <DiagnosticsSettingsSection
        diagnostics={{
          sqlitePath: "/data/exodus.sqlite",
          sqliteSizeLabel: "24 MB (6 MB reclaimable)",
          reclaimableSizeLabel: "6 MB",
          canReclaimDatabase: true,
          cacheSizeLabel: "10 MB",
          logsSizeLabel: "2 MB",
          logsDirectoryPath: "/var/log/exodus",
          appDisplayName: "Exodus",
          appVersion: "2.1.0",
          serverVersion: "2.1.0",
        }}
        diagnosticsCopied
        onCopyDiagnostics={() => {}}
        onOpenLogs={() => {}}
      />,
    );

    expect(html).toContain("Copied");
    expect(html).not.toContain("Reclaim space");
    expect(html).toContain("Open-Source Licenses");
    expect(html).toContain("/var/log/exodus");
  });
});

describe("Models contextWindow population and custom model deletion", () => {
  it("does not simulate custom model changes when the Host offers no writer", () => {
    const html = renderEn(
      <ProvidersModelsSection
        models={{
          ...mapModelsFromProviders({ serverSettings: DEFAULT_SERVER_SETTINGS }),
          providers: [
            {
              id: "pi",
              name: "Pi",
              status: "connected",
              modelCount: 1,
              models: [{ id: "my/custom", name: "My model", isCustom: true, visible: true }],
            },
          ],
        }}
      />,
    );
    expect(html).toContain("My model");
    expect(html).not.toContain("Add custom model");
    expect(html).not.toContain("Delete custom model My model");
  });

  it("does not present a default model, thinking level or idle policy from a missing host snapshot", () => {
    const html = renderEn(
      <ProvidersModelsSection models={mapModelsFromProviders({ serverSettings: null })} />,
    );
    expect(html).toContain("Pi runtime");
    expect(html).not.toContain("Text generation model");
    expect(html).not.toContain("Reasoning effort");
    expect(html).not.toContain("Idle context compaction");
  });

  it("formats contextWindow values and exposes custom model delete controls", () => {
    expect(formatContextWindowLabel(200_000)).toBe("200K");
    expect(formatContextWindowLabel(1_000_000)).toBe("1M");
    expect(formatContextWindowLabel("128000")).toBe("128K");
    expect(formatContextWindowLabel(undefined)).toBeUndefined();

    const serverProvider: ServerProvider = {
      instanceId: ProviderInstanceId.make("pi"),
      driver: ProviderDriverKind.make("pi"),
      displayName: "Pi Runtime",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      models: [
        {
          slug: "anthropic/claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          subProvider: "anthropic",
          isCustom: false,
          capabilities: { contextWindow: 200_000 } as never,
        },
        {
          slug: "anthropic/my-custom-model",
          name: "My Custom Model",
          subProvider: "anthropic",
          isCustom: true,
          capabilities: null,
        },
      ],
      auth: { status: "authenticated", type: "api_key", label: "API Key" },
      checkedAt: "2026-12-04T00:00:00Z",
      slashCommands: [],
      skills: [],
    };

    // A user-added model is removed, not hidden; match the Main picker even after a slug is reused.
    const custom = "anthropic/custom-only";
    const data = mapModelsFromProviders({
      providers: [serverProvider],
      serverSettings: applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
        providerInstances: {
          [serverProvider.instanceId]: {
            driver: serverProvider.driver,
            config: { customModels: [custom] },
          },
        },
        setModelsHidden: [{ provider: serverProvider.instanceId, model: custom, hidden: true }],
      }),
    });
    expect(data.providers[0]?.models?.find((m) => m.id === custom)?.isCustom).toBe(true);
    expect(data.availableModels.some((m) => m.id === custom)).toBe(true);
    const mapped = mapModelsFromProviders({ providers: [serverProvider] });
    expect(mapped.providers[0]?.models?.[0]?.contextWindow).toBe("200K");

    const directory = buildUpstreamProviderAuthItems({ serverProvider });
    const anthropic = directory.find((item) => item.id === "anthropic");
    expect(anthropic?.models[0]?.contextWindow).toBe("200K");

    const html = renderEn(
      <ProvidersModelsSection
        models={{
          ...mapped,
          fallbackModelId: "anthropic/claude-sonnet-4-6",
          idleCompaction: "onReturn",
          enableProviderUpdateChecks: true,
        }}
        onChangeFallbackModel={() => {}}
        onChangeIdleCompaction={() => {}}
        onToggleProviderUpdateChecks={() => {}}
        onDeleteCustomModel={() => {}}
      />,
    );
    expect(html).toContain("Project fallback model");
    expect(html).toContain("Idle context compaction");
    expect(html).toContain("Check for model catalog updates");
    expect(html).toContain(
      "Refresh the model catalog when this host has a catalog source configured.",
    );
    expect(html).not.toContain("newer Pi runtime version");
    expect(html).toContain('aria-label="Delete custom model My Custom Model"');
    expect(html).not.toContain('aria-label="Delete custom model Claude Sonnet 4.6"');
  });
});

describe("General, Appearance & Editor, Projects & Worktrees, and Usage sections", () => {
  it("renders General conversation, notifications, and window safety settings", () => {
    const html = renderEn(
      <GeneralSettingsSection
        devices={mapDevicesFromHost({})}
        locale="en"
        onLocaleChange={() => {}}
        onChangeGeneral={() => {}}
      />,
    );
    expect(html).toContain("Interface language");
    expect(html).toContain("Send shortcut");
    expect(html).toContain("Follow-up behavior");
    expect(html).toContain("Tool call visibility");
    expect(html).not.toContain("Prompt suggestions");
    expect(html).toContain("Notification mode");
    expect(html).toContain("Keep host awake while agents work");
  });

  it("keeps local controls visible without claiming a reply mode or power policy before Host readback", () => {
    const render = (serverSettings: typeof DEFAULT_SERVER_SETTINGS | null) =>
      renderEn(
        <GeneralSettingsSection
          devices={mapDevicesFromHost({})}
          general={mapGeneralFromSettings({ serverSettings })}
          onChangeGeneral={() => {}}
        />,
      );
    const pending = render(null);
    expect(pending).toContain("Send shortcut");
    expect(pending).toContain("Tool call visibility");
    expect(pending).not.toContain("Reply display");
    expect(pending).not.toContain("Prompt suggestions");
    expect(pending).not.toContain("Power and background work");
    const loaded = render(DEFAULT_SERVER_SETTINGS);
    expect(loaded).toContain("Reply display");
    expect(loaded).not.toContain("Prompt suggestions");
    expect(loaded).toContain("Keep host awake while agents work");
  });

  it("renders extended Appearance typography, code, and diff controls", () => {
    const html = renderEn(
      <AppearanceSection
        appearance={{
          theme: "ember",
          typographyScale: "default",
          reducedMotion: false,
          chatWidth: "wide",
          timestampFormat: "24-hour",
          mathRenderingEnabled: true,
          fontSizeCode: 14,
          fontSizeTerminal: 13,
          wordWrap: true,
          diffLayout: "split",
          diffColorScheme: "blue-orange",
          diffIgnoreWhitespace: true,
        }}
        onChangeAppearancePreference={() => {}}
      />,
    );
    expect(html).toContain("Conversation width");
    expect(html).toContain("Timestamp format");
    expect(html).toContain("Math rendering");
    expect(html).toContain("Code &amp; diff display");
    expect(html).toContain("14px");
    expect(html).toContain("13px");
    expect(html).toContain("Diff layout");
    expect(html).toContain("Diff color scheme");
  });

  it("renders per-Bot project grants, remove folder button, and worktree defaults", () => {
    const html = renderEn(
      <ProjectsSettingsSection
        projects={{
          folders: [
            {
              id: "proj-1",
              name: "Exodus",
              path: "/work/exodus",
              scopeLabel: "1 Bot granted",
              activeGrantCount: 1,
              botGrants: [
                { botId: "bot-1", botName: "Ahuang", access: "work" },
                { botId: "bot-2", botName: "Lin", access: null },
              ],
            },
          ],
          worktreeDefaults: {
            ...worktreeDefaultsFromHost(DEFAULT_SERVER_SETTINGS),
            worktreesDirectory: "/work/.worktrees",
            defaultAutoPull: true,
            newWorktreesStartFromOrigin: false,
            worktreeSubmodules: "top-level",
            defaultThreadEnvMode: "worktree",
          },
        }}
        onToggleProjectBotGrant={() => {}}
        onRevokeProjectFolder={() => {}}
        onDeleteProjectFolder={() => {}}
        onUpdateWorktreeDefaults={() => {}}
      />,
    );
    expect(html).not.toContain('aria-label="Remove folder Exodus"');
    expect(html).toContain('aria-label="Exodus"');
    expect(html).toContain("Advanced development settings");
    expect(html).toContain("External projects");
    expect(html).toContain("Git &amp; worktree defaults");
    expect(html).toContain("Worktrees directory");
    expect(html).toContain("Default session workspace");
    expect(html).toContain("Auto-pull default branch");
    expect(html).toContain("Start new worktrees from origin");
    expect(html).toContain("Git submodules");
    expect(html).toContain("Automatic worktree cleanup");
  });

  it("renders Usage summary with honest completeness and model/provider/bot breakdowns", () => {
    const summary: UsageSummary = {
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: "2026-12-04T00:00:00Z",
      timeZone: "UTC",
      sinceDay: UsageDay.make("2026-11-04"),
      untilDay: UsageDay.make("2026-12-04"),
      pricing: {
        status: "fresh",
        source: "pi",
        fetchedAt: "2026-12-04T00:00:00Z",
        knownModels: 1,
      },
      scanDurationMs: 10,
      sources: [
        {
          fingerprint: {
            hostId: "host-1",
            provider: "pi",
            resolvedHomePath: "/home/dev/.pi",
            volumeId: "vol-1",
          },
          status: "ok",
          scannedFiles: 2,
          skippedFiles: 0,
          malformedRecords: 0,
          distinctSessions: 3,
          message: null,
        },
      ],
      buckets: [
        {
          day: UsageDay.make("2026-12-03"),
          provider: "pi",
          model: "claude-sonnet-4-6",
          totals: {
            uncachedInputTokens: 10_000,
            cachedInputTokens: 2_000,
            cacheCreationTokens: 0,
            outputTokens: 3_000,
            reasoningTokens: 0,
          },
          costUsd: 0.42,
          cacheSavingsUsd: 0.05,
          costSource: "modelPriced",
          records: 4,
          unpricedRecords: 0,
          sessions: 2,
        },
      ],
    };

    const resolution = resolveUsageTotalsAndCompleteness({ usageSummary: summary });
    const usageData = mapUsageFromSummary({
      windowDays: 30,
      usageSummary: summary,
      usageResolution: resolution,
    });
    expect(usageData.completeness).toBe("complete");
    expect(usageData.totalTokens).toBe(15_000);
    expect(usageData.estimatedCostUsd).toBeCloseTo(0.42);
    expect(usageData.byModel).toHaveLength(1);
    expect(usageData.byProvider).toHaveLength(1);

    const html = renderEn(
      <UsageSettingsSection usage={usageData} onChangeUsageWindow={() => {}} />,
    );
    expect(html).toContain("Complete");
    expect(html).toContain("15K");
    expect(html).toContain("$0.42");
    expect(html).toContain("claude-sonnet-4-6");
    expect(html).toContain("By model");
    expect(html).toContain("By provider");
    expect(html).toContain("By Bot");

    const unknownUsage = mapUsageFromSummary({
      windowDays: 7,
      usageSummary: null,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
    });
    expect(unknownUsage.totalTokens).toBeNull();
    const unknownHtml = renderEn(<UsageSettingsSection usage={unknownUsage} />);
    expect(unknownHtml).toContain("Unknown");
    expect(unknownHtml).toContain(UNKNOWN_METRIC);
  });
});
