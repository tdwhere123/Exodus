// @effect-diagnostics nodeBuiltinImport:off - verifies settings stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ActivityHeatmap } from "~/domains/settings/ActivityHeatmap";
import {
  AccountSettingsSection,
  PersonalCenterSection,
} from "~/domains/settings/PersonalCenterSection";
import { SettingsSurface, type SettingsSurfaceProps } from "~/domains/settings/SettingsSurface";
import {
  buildHeatmapMonthMarkers,
  buildHeatmapWeeks,
  formatCountValue,
  formatHandle,
  formatTokenCount,
  resolveInitials,
  SETTINGS_SECTION_IDS,
  UNKNOWN_METRIC,
  type ActivityHeatmapDay,
} from "~/domains/settings/settingsTypes";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

function buildSampleActivityDays(weekCount = 8): ReadonlyArray<ActivityHeatmapDay> {
  const days: Array<ActivityHeatmapDay> = [];
  const startUtc = Date.UTC(2026, 0, 4);
  const totalDays = weekCount * 7;
  for (let offset = 0; offset < totalDays; offset++) {
    const stamp = new Date(startUtc + offset * 86_400_000);
    const yyyy = stamp.getUTCFullYear();
    const mm = String(stamp.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(stamp.getUTCDate()).padStart(2, "0");
    const level = (offset % 5) as 0 | 1 | 2 | 3 | 4;
    days.push({
      date: `${yyyy}-${mm}-${dd}`,
      level,
      count: level * 3,
    });
  }
  return days;
}

function createFixtureProps(overrides: Partial<SettingsSurfaceProps> = {}): SettingsSurfaceProps {
  return {
    profile: {
      displayName: "Lin Wei",
      handle: "linwei",
      avatarUrl: null,
      bio: "Systems engineer working on local-first tools. Prefer concise, direct replies.",
      googleAccount: {
        signedIn: true,
        email: "linwei@gmail.com",
        displayName: "Lin Wei",
        photoUrl: "https://example.invalid/avatar.jpg",
      },
      stats: {
        joinedAt: "2026-07-23",
        daysTogether: 128,
        currentStreakDays: 62,
        conversationCount: 418,
        totalTokens: 4_820_000,
      },
      preferences: {
        language: "English / Chinese",
        replyStyle: "concise",
        workingHours: "09:30 to 19:00",
      },
      activityDays: buildSampleActivityDays(12),
    },
    appearance: {
      theme: "ember",
      typographyScale: "default",
      reducedMotion: false,
    },
    models: {
      runtime: {
        version: "0.24.1",
        status: "healthy",
      },
      providers: [
        {
          id: "anthropic",
          name: "Anthropic",
          status: "connected",
          modelCount: 6,
          accountLabel: "API key",
        },
        {
          id: "openai",
          name: "OpenAI",
          status: "needs_auth",
          modelCount: 12,
        },
      ],
      availableModels: [
        {
          id: "claude-sonnet-4-6",
          label: "Claude Sonnet 4.6",
          providerName: "Anthropic",
          thinkingChoices: [
            { id: "off", label: "Off" },
            { id: "medium", label: "Balanced thinking" },
          ],
        },
        { id: "gpt-5", label: "GPT-5", providerName: "OpenAI" },
      ],
      defaultModelId: "claude-sonnet-4-6",
      reasoningEffort: "medium",
    },
    spaces: {
      spaces: [
        { id: "default", name: "Default", isDefault: true, viewCount: 2 },
        { id: "research", name: "Reading Room", isDefault: false, viewCount: 3 },
      ],
    },
    projects: {
      folders: [
        {
          id: "proj-1",
          name: "Exodus",
          path: "/home/dev/exodus",
          scopeLabel: "Read & write",
        },
      ],
    },
    devices: {
      hostName: "Workstation",
      hostAddress: "127.0.0.1:3773",
      hostStatus: "online",
      pairedDevices: [
        {
          id: "dev-1",
          name: "Desktop Browser",
          platform: "Linux",
          lastSeen: "Active now",
          current: true,
        },
        {
          id: "dev-2",
          name: "Phone",
          platform: "iOS",
          lastSeen: "2h ago",
        },
      ],
      speechEnabled: true,
      speechLanguage: "Auto",
    },
    diagnostics: {
      sqlitePath: "~/.exodus/state.sqlite",
      sqliteSizeLabel: "42.6 MB",
      cacheSizeLabel: "118.4 MB",
      logsSizeLabel: "6.2 MB",
    },
    onChangeTypographyScale: () => {},
    onChangeReasoningEffort: () => {},
    onRestoreDefaultSpaces: () => {},
    onDeleteSpace: () => {},
    onAddProjectFolder: () => {},
    onRevokeProjectFolder: () => {},
    onRevokeDevice: () => {},
    onConfigureProvider: () => {},
    onCopyDiagnostics: () => {},
    onOpenLogs: () => {},
    onClose: () => {},
    ...overrides,
  };
}

describe("settings pure helpers", () => {
  it("formats unknown token metrics as em dash and never zero", () => {
    expect(formatTokenCount(null)).toBe(UNKNOWN_METRIC);
    expect(formatTokenCount(undefined)).toBe(UNKNOWN_METRIC);
    expect(formatTokenCount(-10)).toBe(UNKNOWN_METRIC);
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(950)).toBe("950");
    expect(formatTokenCount(12_400)).toBe("12.4K");
    expect(formatTokenCount(4_820_000)).toBe("4.8M");
    expect(formatTokenCount(1_250_000_000)).toBe("1.3B");
  });

  it("formats counts, handles, and initials cleanly", () => {
    expect(formatCountValue(null)).toBe(UNKNOWN_METRIC);
    expect(formatCountValue(418)).toBe("418");
    expect(formatHandle("@@tdwhere")).toBe("@tdwhere");
    expect(formatHandle("   ")).toBe("");
    expect(resolveInitials("Lin Wei")).toBe("LW");
    expect(resolveInitials("Ahuang")).toBe("AH");
    expect(resolveInitials("")).toBe("U");
  });

  it("keeps missing dates empty and separates activity across a week boundary", () => {
    const dates: ActivityHeatmapDay[] = ["2026-02-07", "2026-01-22", "2026-01-24"].map((date) => ({
      date,
      level: 1,
      count: 1,
      tokens: null,
    }));
    const weeks = buildHeatmapWeeks(dates);
    expect(weeks.map((week) => [week.index, week.startDate, week.totalCount])).toEqual([
      [0, "2026-01-22", 2],
      [2, "2026-02-07", 1],
    ]);
    const html = renderEn(<ActivityHeatmap days={dates} defaultMode="weekly" />);
    expect(html).toContain("2 messages sent");
    expect(html).not.toContain("tokens");
  });

  it("defers a crowded month label following a short opening month", () => {
    const weeks = buildHeatmapWeeks(
      ["2026-01-31", "2026-02-07", "2026-02-14", "2026-02-21"].map((date) => ({
        date,
        level: 0,
        count: 0,
      })),
    );
    expect(
      buildHeatmapMonthMarkers(weeks).map((marker) => [marker.monthIndex, marker.columnIndex]),
    ).toEqual([
      [0, 0],
      [1, 3],
    ]);
  });

  it("spaces month markers across the year and assigns one tab stop per activity plot", () => {
    const days = buildSampleActivityDays(52);
    const markers = buildHeatmapMonthMarkers(buildHeatmapWeeks(days));
    expect(markers).toHaveLength(12);
    expect(
      markers.slice(1).every((marker, i) => marker.columnIndex - markers[i]!.columnIndex >= 3),
    ).toBe(true);
    for (const mode of ["daily", "weekly"] as const) {
      const html = renderEn(<ActivityHeatmap days={days} mode={mode} />);
      expect(html.match(/tabindex="0"/giu)).toHaveLength(1);
      expect(html).not.toContain('role="grid"');
    }
  });

  it("aggregates daily activity into weekly buckets and month markers", () => {
    const days = buildSampleActivityDays(10);
    const weeks = buildHeatmapWeeks(days);
    expect(weeks).toHaveLength(10);
    expect(weeks[0]?.days).toHaveLength(7);
    expect(weeks[0]?.totalCount).toBeGreaterThan(0);

    const markers = buildHeatmapMonthMarkers(weeks);
    expect(markers.length).toBeGreaterThanOrEqual(2);
    expect(markers[0]?.columnIndex).toBe(0);
  });
});

describe("PersonalCenterSection and ActivityHeatmap", () => {
  it("distinguishes a saved Google profile from a verified local link", () => {
    const { profile } = createFixtureProps();
    const renderAccount = (googleAccount: typeof profile.googleAccount) =>
      renderEn(
        <AccountSettingsSection
          profile={{ ...profile, googleAccount }}
          onSignOutGoogle={() => {}}
        />,
      );
    const saved = renderAccount({
      signedIn: false,
      linkState: "profile_only",
      email: "old@example.test",
    });
    expect(saved).toContain("Saved Google profile only");
    expect(saved).not.toContain("old@example.test");
    expect(saved).toContain("Sign in with Google");
    expect(renderAccount({ signedIn: true })).toContain("Link status unknown");
    expect(renderAccount({ signedIn: false, linkState: "unlinked" })).toContain(
      "Google is not linked",
    );
    const linked = renderAccount({ signedIn: true, linkState: "linked" });
    expect(linked).toContain("Linked to this local account");
    expect(linked).toContain("Sign out and unlink");
  });
  it("renders independent profile with account editing separate, 5-column stats, bio, and circular-dot heatmap", () => {
    const fixture = createFixtureProps();
    const html = renderEn(<SettingsSurface {...fixture} activeSection="profile" />);

    const account = renderEn(<SettingsSurface {...fixture} activeSection="account" />);
    expect(html).not.toContain("linwei@gmail.com");
    expect(html).toContain('data-slot="personal-center"');
    expect(account).toContain("Signed in with Google");
    expect(account).toContain("linwei@gmail.com");
    expect(account).toContain("Local only");
    expect(html).toContain("Edit");
    expect(html).toContain("Lin Wei");
    expect(html).toContain("@linwei");
    expect(account.match(/linwei@gmail.com/gu)).toHaveLength(1);
    expect(html).toContain('data-slot="personal-stats-strip"');
    expect(html).toContain("2026-07-23");
    expect(html).toContain("128");
    expect(html).toContain("62");
    expect(html).toContain("418");
    expect(html).toContain("4.8M");
    expect(html).toContain("Tokens (90d)");
    expect(html).not.toContain("Total tokens");
    expect(account).toContain("About me");
    expect(html).toContain("Systems engineer working on local-first tools.");
    expect(html).toContain('data-slot="activity-heatmap"');
    expect(html).toContain('data-slot="heatmap-daily-grid"');
    expect(html).toContain('data-slot="heatmap-dot"');
    expect(html).toContain('data-level="4"');

    const renderBio = (bio: string) =>
      renderEn(
        <SettingsSurface
          {...fixture}
          activeSection="profile"
          profile={{ ...fixture.profile, bio }}
        />,
      );
    expect(renderBio("   ")).not.toContain('data-slot="personal-bio"');
    expect(renderBio("")).not.toContain('data-slot="personal-bio"');
  });

  it("displays unknown token metric as em dash when totalTokens is null without sign-in controls", () => {
    const fixture = createFixtureProps();
    const html = renderEn(
      <PersonalCenterSection
        profile={{
          ...fixture.profile,
          avatarUrl: null,
          googleAccount: { signedIn: false },
          stats: {
            ...fixture.profile.stats,
            totalTokens: null,
          },
        }}
      />,
    );

    expect(html).not.toContain("Sign in with Google");
    expect(html).toContain('data-slot="personal-avatar-monogram">LW<');
    expect(html).toContain(`data-slot="personal-stat-value">${UNKNOWN_METRIC}<`);
  });

  it("renders inline edit controls and avatar upload overlay in editing mode", () => {
    const fixture = createFixtureProps();
    const html = renderEn(
      <SettingsSurface
        {...fixture}
        activeSection="account"
        profile={fixture.profile}
        defaultEditing
        onUpdateProfile={() => {}}
        autosaveStatus="saved"
        onUploadAvatar={() => {}}
        onSyncGoogleAvatar={() => {}}
        onSignOutGoogle={() => {}}
      />,
    );

    expect(html).toContain('data-editing=""');
    expect(html).toContain("Done");
    expect(html).toContain("Sign out");
    expect(html).toContain('data-slot="personal-avatar-upload"');
    expect(html).toContain("Sync Google photo");
    expect(html).toContain("Display name");
    expect(html).toContain("Saved");
    expect(html).not.toContain("Save changes");
  });

  it("renders weekly activity and the empty state", () => {
    const weeklyHtml = renderEn(
      <ActivityHeatmap days={buildSampleActivityDays(8)} defaultMode="weekly" />,
    );
    expect(weeklyHtml).toContain('data-mode="weekly"');
    expect(weeklyHtml).toContain('data-slot="heatmap-weekly-grid"');
    expect(weeklyHtml).toContain('data-slot="heatmap-week-trigger"');

    const emptyHtml = renderEn(<ActivityHeatmap days={[]} />);
    expect(emptyHtml).toContain("No activity yet");
  });
});

describe("SettingsSurface sections and states", () => {
  it.each([
    { section: "general", row: "voice-dictation" },
    { section: "diagnostics", row: "check-updates" },
    { section: "diagnostics", row: "logs-path" },
  ] as const)("exposes exactly one deep-link destination for $row", (navigation) => {
    const fixture = createFixtureProps();
    const html = renderEn(
      <SettingsSurface
        {...fixture}
        activeSection={navigation.section}
        rowNavigation={navigation}
      />,
    );
    expect(html.match(/data-settings-jump-active=/g)).toHaveLength(1);
    expect(html).toContain(`data-settings-jump="${navigation.row}" data-settings-jump-active=""`);
    expect(
      renderEn(<SettingsSurface {...fixture} activeSection={navigation.section} />),
    ).not.toContain("data-settings-jump-active");
  });

  it("renders labeled navigation groups and native two-tone theme chips with zero hardcoded hexes", () => {
    const fixture = createFixtureProps();
    const html = renderEn(<SettingsSurface {...fixture} activeSection="appearance" />);

    expect(new Set(SETTINGS_SECTION_IDS).size).toBe(SETTINGS_SECTION_IDS.length);
    expect(html.match(/data-slot="settings-nav-item"/gu)).toHaveLength(12);
    for (const sectionId of SETTINGS_SECTION_IDS) {
      expect(html.includes(`data-section="${sectionId}"`)).toBe(
        !["usage", "automations"].includes(sectionId),
      );
    }
    for (const group of ["Preferences", "Workspace", "Devices &amp; Data"]) {
      expect(html).toContain(`role="group" aria-label="${group}"`);
    }
    expect(html).toContain('aria-label="Back to workspace"');
    expect(html).toContain('data-exodus-shell="" data-exodus-theme="ember"');
    expect(html).toContain('data-exodus-shell="" data-exodus-theme="grove"');
    expect(html).toContain('data-exodus-shell="" data-exodus-theme="ocean"');
    expect(html).toContain('data-exodus-shell="" data-exodus-theme="dark"');
    expect(html).toContain("Compact");
    expect(html).toContain("Standard");
    expect(html).toContain("Comfortable");
    expect(html).toContain("Reduce motion");
    expect(html).not.toContain("Reasoning effort display");

    expect(html).not.toContain('data-variant="outline"');

    {
      const cssSource = NodeFS.readFileSync(
        NodePath.resolve(import.meta.dirname, "../../../src/domains/settings/settings.css"),
        "utf8",
      );
      expect(cssSource).not.toMatch(/#(?:[0-9a-f]{3,8})\b/iu);
      expect(cssSource).not.toMatch(/\b(?:rgba?|hsla?|oklch|oklab)\(/iu);
      expect(cssSource).not.toContain("--ex-weight-semibold");
      expect(cssSource).not.toMatch(/font-weight:\s*600\b/iu);
    }
  });

  it("renders interface language in General and reasoning effort display in Appearance", () => {
    const generalHtml = renderEn(
      <SettingsSurface
        {...createFixtureProps()}
        activeSection="general"
        locale="zh"
        onLocaleChange={() => {}}
      />,
    );
    expect(generalHtml).toContain('aria-label="Interface language"');
    expect(generalHtml).toMatch(
      /aria-selected="true"[^>]*>(?:<span[^>]*><\/span>)?<span[^>]*>中文<\/span>/u,
    );
    expect(generalHtml).toContain("English");

    const appearanceHtml = renderEn(
      <SettingsSurface
        {...createFixtureProps()}
        activeSection="appearance"
        effortDisplay="dots"
        onEffortDisplayChange={() => {}}
      />,
    );
    expect(appearanceHtml).toContain('aria-label="Reasoning effort display"');
    expect(appearanceHtml).toMatch(
      /aria-selected="true"[^>]*>(?:<span[^>]*><\/span>)?<span[^>]*>Adaptive dots<\/span>/u,
    );
    expect(appearanceHtml).toContain("English label");
  });

  it("renders Pi runtime, model providers, and reasoning effort controls", () => {
    const html = renderEn(<SettingsSurface {...createFixtureProps()} activeSection="models" />);
    expect(html).toContain("Pi agent runtime");
    expect(html).toContain("0.24.1");
    expect(html).toContain("Healthy");
    expect(html).toContain("Anthropic");
    expect(html).toContain("OpenAI");
    expect(html).toContain("Claude Sonnet 4.6");
    expect(html).toContain('aria-label="Title and Git reasoning"');
    expect(html).toContain("Balanced thinking");
    expect(html).not.toContain("Extra High");
    // A saved value is not capability evidence for the other model.
    const fixture = createFixtureProps();
    const unknown = renderEn(
      <SettingsSurface
        {...fixture}
        activeSection="models"
        models={{ ...fixture.models, defaultModelId: "gpt-5" }}
      />,
    );
    expect(unknown).not.toContain('aria-label="Title and Git reasoning"');
    expect(unknown).not.toContain("Balanced thinking");
  });

  it("composes automations via slot prop and shows calm empty fallback when omitted", () => {
    const withSlot = renderEn(
      <SettingsSurface
        {...createFixtureProps()}
        activeSection="automations"
        automationsSlot={<div data-testid="custom-automations">Daily digest schedule</div>}
      />,
    );
    expect(withSlot).toContain("Daily digest schedule");

    const withoutSlot = renderEn(
      <SettingsSurface {...createFixtureProps()} activeSection="automations" />,
    );
    expect(withoutSlot).toContain("No automations configured");
  });

  it("renders spaces, projects, devices, diagnostics, and loading/error/empty states", () => {
    const fixture = createFixtureProps();

    const spacesHtml = renderEn(<SettingsSurface {...fixture} activeSection="spaces" />);
    expect(spacesHtml).toContain("Restore system default");
    expect(spacesHtml).toContain("Protected");
    expect(spacesHtml).toContain("Reading Room");
    expect(spacesHtml).not.toContain('data-slot="view-store-card"');
    expect(spacesHtml).toContain("Workspace views");

    const projectsHtml = renderEn(<SettingsSurface {...fixture} activeSection="projects" />);
    expect(projectsHtml).toContain("Add folder");
    expect(projectsHtml).toContain("/home/dev/exodus");
    expect(projectsHtml).toContain('aria-expanded="false"');
    expect(projectsHtml).not.toContain(">Revoke<");

    const devicesHtml = renderEn(<SettingsSurface {...fixture} activeSection="devices" />);
    expect(devicesHtml).toContain("Workstation");
    expect(devicesHtml).toContain("127.0.0.1:3773");
    expect(devicesHtml).toContain("This device");
    expect(devicesHtml).not.toContain("Voice &amp; dictation");
    expect(renderEn(<SettingsSurface {...fixture} activeSection="general" />)).toContain(
      "Voice &amp; dictation",
    );
    expect(devicesHtml).not.toContain("Streaming transcription");

    const diagnosticsHtml = renderEn(<SettingsSurface {...fixture} activeSection="diagnostics" />);
    expect(diagnosticsHtml).toContain("About &amp; Diagnostics");
    expect(diagnosticsHtml).toContain("Copy diagnostics");
    expect(diagnosticsHtml).toContain("Open logs");
    expect(diagnosticsHtml).not.toContain("Local storage");

    const loadingHtml = renderEn(<SettingsSurface {...fixture} status="loading" />);
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).toContain('data-slot="skeleton"');

    const errorHtml = renderEn(
      <SettingsSurface
        {...fixture}
        status="error"
        errorMessage="Host disconnected"
        onRetry={() => {}}
      />,
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain("Host disconnected");
    expect(errorHtml).toContain("Retry");
    expect(errorHtml).not.toContain('data-variant="outline"');

    const emptyHtml = renderEn(<SettingsSurface {...fixture} status="empty" />);
    expect(emptyHtml).toContain("Settings unavailable");
  });

  it("renders dialog role, aria-modal, and custom dialogLabel directly on settings-surface", () => {
    const fixture = createFixtureProps();
    const html = renderEn(<SettingsSurface {...fixture} dialog dialogLabel="Custom settings" />);

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Custom settings"');
  });
});

it("shows a single Backup title and the host-access condition when actions are unavailable", () => {
  const html = renderEn(
    <SettingsSurface
      {...createFixtureProps({ activeSection: "backup", backupActions: undefined })}
    />,
  );
  expect(html.match(/<h[12][^>]*>Data &amp; Storage<\/h[12]>/gu)).toHaveLength(1);
  expect(html).toContain("Connect to a host you administer to manage its backups.");
  expect(html).not.toContain("Create backup");
});
