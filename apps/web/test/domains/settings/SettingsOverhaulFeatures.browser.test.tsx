import { BotId, ProviderInstanceId, EntityVersion } from "@exodus/contracts/protocol/identity";
import { SkillId } from "@exodus/contracts/execution";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../render";
import "~/ui/tokens.css";
import { OpenSourceLicensesDialog } from "~/domains/settings/OpenSourceLicensesDialog";
import { ProvidersModelsSection } from "~/domains/settings/ProvidersModelsSection";
import { BundledCapabilities, ViewPluginCatalog } from "~/domains/settings/ViewPluginCatalog";
import { ManagedSkillPackages } from "~/domains/settings/sections/skills/ManagedSkillPackages";
import { BotSkillsSection } from "~/domains/settings/sections/skills/BotSkillsSection";
import {
  DiagnosticsSettingsSection,
  DevicesSettingsSection,
} from "~/domains/settings/WorkspaceSections";
import { LocalGoogleSignInDialog } from "~/domains/settings/connected/SettingsActionDialogs";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function localized(ui: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {ui}
    </GTProvider>
  );
}

describe("Settings overhaul interactive browser flows", () => {
  const instanceId = ProviderInstanceId.make("pi");
  it("confirms the selected SKILL.md and never treats receipt-only success as readback", async () => {
    const item = {
      name: "note",
      description: "Note",
      skillId: SkillId.make("managed:1"),
      release: "1.0",
      digest: "d".repeat(64),
      source: "local_markdown",
      enabled: false,
      supported: true,
      version: EntityVersion.make(1),
      updatedAt: "2026-12-13T00:00:00.000Z",
    } as const;
    const write = vi.fn(async () => ({ skillId: item.skillId, version: item.version }));
    await using screen = await render(
      localized(
        <ManagedSkillPackages supported installed={[]} assignments={[]} bots={[]} write={write} />,
      ),
    );
    await screen.getByRole("button", { name: "Install SKILL.md" }).click();
    const input = screen.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const install = screen.getByRole("button", { name: "Install", exact: true });
    const upload = async (name: string, document: string) => {
      await userEvent.upload(input, new File([document], name, { type: "text/markdown" }));
      await expect.element(install).toBeEnabled();
      await install.click();
    };
    await upload("notes.md", "Wrong filename");
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(write).not.toHaveBeenCalled();
    const document = "---\nname: note\ndescription: Note\n---\nExample";
    await upload("SKILL.md", document);
    await expect.poll(() => write.mock.calls.length).toBe(1);
    expect(write).toHaveBeenCalledExactlyOnceWith({ operation: "install", document }, null);
    await expect.element(screen.getByText("No local skills installed")).toBeVisible();
    const installSkill = screen.getByRole("button", { name: "Install SKILL.md" });
    await expect.element(installSkill).toBeDisabled();
    const show = (skillId: typeof item.skillId) =>
      screen.rerender(
        localized(
          <ManagedSkillPackages
            supported
            installed={[{ ...item, skillId }]}
            assignments={[]}
            bots={[]}
            write={write}
          />,
        ),
      );
    await show(SkillId.make("managed:other"));
    await expect.element(installSkill).toBeDisabled();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Waiting for the host to update the skill list…");
    await show(item.skillId);
    await expect.element(installSkill).toBeEnabled();
    await expect.element(screen.getByText("Not assigned")).toBeVisible();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("opens the chosen neighbor's skills using its stable identity", async () => {
    const onManage = vi.fn();
    const bots = [
      {
        instanceId,
        botId: BotId.make("a"),
        name: "Mira",
        avatar: "mira",
        status: "valid_empty",
        skills: [],
      },
      {
        instanceId: undefined,
        botId: BotId.make("b"),
        name: "Ren",
        avatar: "ren",
        status: "no-model",
        skills: [],
      },
    ] as const;
    await using screen = await render(
      localized(<BotSkillsSection catalogs={[]} bots={bots} onManage={onManage} />),
    );
    await screen.getByRole("button", { name: /Ren/ }).click();
    expect(onManage).toHaveBeenCalledExactlyOnceWith(bots[1]!.botId);
  });

  it("searches current catalogs, distinguishes provider blocks and keeps stale entries out of counts", async () => {
    const onManage = vi.fn();
    const skill = {
      skillId: SkillId.make("guide"),
      name: "Reading guide",
      description: "Summarize books",
      enabled: true,
      providerEnabled: true,
      effective: true,
    };
    const bots = [
      {
        instanceId,
        botId: BotId.make("a"),
        name: "Mira",
        avatar: "mira",
        status: "fresh",
        skills: [skill],
      },
      {
        instanceId,
        botId: BotId.make("b"),
        name: "Ren",
        avatar: "ren",
        status: "fresh",
        skills: [{ ...skill, providerEnabled: false, effective: false }],
      },
      {
        instanceId,
        botId: BotId.make("c"),
        name: "Xi",
        avatar: "xi",
        status: "stale",
        skills: [skill],
      },
    ] as const;
    await using screen = await render(
      localized(
        <BotSkillsSection
          catalogs={[{ instanceId, source: "Pi", status: "fresh", skills: [skill] }]}
          bots={bots}
          onManage={onManage}
        />,
      ),
    );
    const search = screen.getByRole("searchbox", { name: "Search skills" });
    await search.fill("missing");
    await expect.element(screen.getByText("No matching skills")).toBeVisible();
    await search.fill("BOOKS Mira");
    await screen.getByText("Reading guide").click();
    await expect.element(screen.getByText("Available to 1")).toBeVisible();
    await expect.element(screen.getByText("Catalog out of date")).toBeVisible();
    await screen.getByRole("button", { name: /Ren.*Disabled by provider/ }).click();
    expect(onManage).toHaveBeenCalledExactlyOnceWith(bots[1].botId);
  });

  it("keeps matching skill paths on separate providers distinct when searching and managing", async () => {
    const onManage = vi.fn();
    const skill = {
      skillId: SkillId.make("shared"),
      name: "Shared guide",
      enabled: true,
      providerEnabled: true,
      effective: true,
    };
    const second = ProviderInstanceId.make("second");
    const bots = [
      {
        instanceId,
        botId: BotId.make("home"),
        name: "Home Bot",
        avatar: null,
        status: "fresh",
        skills: [skill],
      },
      {
        instanceId: second,
        botId: BotId.make("work"),
        name: "Work Bot",
        avatar: null,
        status: "fresh",
        skills: [skill],
      },
    ] as const;
    await using screen = await render(
      localized(
        <BotSkillsSection
          catalogs={[
            { instanceId, source: "Home", status: "fresh", skills: [skill] },
            { instanceId: second, source: "Office", status: "fresh", skills: [skill] },
          ]}
          bots={bots}
          onManage={onManage}
        />,
      ),
    );
    await expect.element(screen.getByText("Shared guide")).toHaveLength(2);
    await screen.getByRole("searchbox", { name: "Search skills" }).fill("Office");
    await screen.getByText("Discovered by Office").click();
    await expect.element(screen.getByText("Available to 1")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /Home Bot.*Available globally/ }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: /Work Bot.*Available globally/ }).click();
    expect(onManage).toHaveBeenCalledExactlyOnceWith(bots[1].botId);
  });

  it("loads, searches, and expands entries inside OpenSourceLicensesDialog", async () => {
    const loadLicenses = vi.fn(async () => [
      {
        name: "effect",
        version: "4.0.0",
        license: "MIT",
        noticeText: "Copyright (c) Effect Contributors",
        sourceUrl: "https://effect.website",
      },
      {
        name: "react",
        version: "19.0.0",
        license: "MIT",
        noticeText: "Copyright (c) Meta Platforms",
        sourceUrl: "https://react.dev",
      },
    ]);

    await using _screen = await render(
      localized(
        <OpenSourceLicensesDialog open onOpenChange={() => {}} loadLicenses={loadLicenses} />,
      ),
    );

    await expect.element(page.getByText("effect")).toBeVisible();
    await expect.element(page.getByText("react")).toBeVisible();

    await page.getByLabelText("Search open-source licenses").fill("effect");
    await expect.element(page.getByText("effect")).toBeVisible();
    await expect.element(page.getByText("react")).not.toBeInTheDocument();

    await page.getByRole("button", { name: /effect/i }).click();
    await expect.element(page.getByText("Copyright (c) Effect Contributors")).toBeVisible();
  });

  it("shows Copied feedback after clicking Copy diagnostics", async () => {
    const onCopyDiagnostics = vi.fn();
    await using screen = await render(
      localized(
        <DiagnosticsSettingsSection
          diagnostics={{
            sqlitePath: "/tmp/exodus.sqlite",
            sqliteSizeLabel: "16 MB",
            cacheSizeLabel: "4 MB",
            logsSizeLabel: "1 MB",
          }}
          onCopyDiagnostics={onCopyDiagnostics}
        />,
      ),
    );

    await screen.getByRole("button", { name: "Copy diagnostics" }).click();
    expect(onCopyDiagnostics).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
  });

  it("shows the log directory once, preserves its size, and opens it from Diagnostics", async () => {
    const logsDirectoryPath = "/tmp/exodus-diagnostics/logs";
    const onOpenLogs = vi.fn();
    await using screen = await render(
      localized(
        <DiagnosticsSettingsSection
          diagnostics={{
            sqlitePath: "/tmp/exodus.sqlite",
            sqliteSizeLabel: "16 MB",
            cacheSizeLabel: "4 MB",
            logsSizeLabel: "1 MB",
            logsDirectoryPath,
          }}
          onOpenLogs={onOpenLogs}
        />,
      ),
    );

    const path = screen.getByText(logsDirectoryPath, { exact: true });
    await expect.element(path).toHaveLength(1);
    await expect.element(path).toBeVisible();
    await expect.element(screen.getByText("1 MB", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Open logs" }).click();
    expect(onOpenLogs).toHaveBeenCalledTimes(1);
  });

  it("submits Google OAuth client ID in LocalGoogleSignInDialog", async () => {
    const onSubmitOAuth = vi.fn(async () => ({ ok: true }));
    const onOpenChange = vi.fn();
    await using _screen = await render(
      localized(
        <LocalGoogleSignInDialog open onOpenChange={onOpenChange} onSubmitOAuth={onSubmitOAuth} />,
      ),
    );

    await page.getByLabelText("Google OAuth Client ID").fill("not-a-public-client-id");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Enter a Google OAuth desktop client ID to continue.");
    expect(onSubmitOAuth).not.toHaveBeenCalled();
    await page.getByLabelText("Google OAuth Client ID").fill("12345.apps.googleusercontent.com");
    await page.getByRole("button", { name: "Continue with Google" }).click();

    await vi.waitFor(() => {
      expect(onSubmitOAuth).toHaveBeenCalledWith({
        clientId: "12345.apps.googleusercontent.com",
      });
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("deletes custom models and invokes onDeleteCustomModel", async () => {
    const onDeleteCustomModel = vi.fn();
    await using screen = await render(
      localized(
        <ProvidersModelsSection
          models={{
            runtime: { version: "1.0.0", status: "healthy" },
            providers: [
              {
                id: "pi",
                name: "Pi Runtime",
                status: "connected",
                modelCount: 2,
                models: [
                  { id: "anthropic/sonnet", name: "Sonnet", visible: true, isCustom: false },
                  {
                    id: "anthropic/custom-1",
                    name: "Custom Model",
                    visible: true,
                    isCustom: true,
                  },
                ],
              },
            ],
            availableModels: [],
            defaultModelId: "anthropic/sonnet",
            reasoningEffort: "medium",
          }}
          onDeleteCustomModel={onDeleteCustomModel}
        />,
      ),
    );

    await screen.getByLabelText("Delete custom model Custom Model").click();
    expect(onDeleteCustomModel).toHaveBeenCalledWith("pi", "anthropic/custom-1");
  });

  it("finds host capabilities by permission or descriptor without offering installation controls", async () => {
    await using screen = await render(
      localized(
        <BundledCapabilities
          bundle={{
            label: "Studio",
            version: "0.1.0",
            apps: [
              { id: "terminal", description: "Interactive PTY", access: ["processes", "files"] },
              { id: "speech", description: "Transcription", access: ["network", "audio"] },
            ],
          }}
        />,
      ),
    );
    await screen.getByText("Capabilities and access", { exact: true }).click();
    const search = screen.getByRole("searchbox", { name: "Search capabilities or access" });
    const terminal = screen.getByText("May use: Processes · Files", { exact: true });
    const speech = screen.getByText("May use: Network · Audio", { exact: true });
    await search.fill("  FILES  pty ");
    await expect.element(terminal).toBeVisible();
    await expect.element(speech).not.toBeInTheDocument();
    await search.fill("network");
    await expect.element(speech).toBeVisible();
    await expect.element(terminal).not.toBeInTheDocument();
    await search.fill("not present");
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("No matching built-in capabilities");
    await search.fill("");
    await expect.element(terminal).toBeVisible();
    await expect.element(speech).toBeVisible();
    expect(screen.container.querySelector('[role="switch"],button')).toBeNull();
  });

  it("shows a matching static view preview and waits for the global availability readback", async () => {
    const onToggle = vi.fn();
    const catalog = (enabled: boolean) =>
      localized(
        <ViewPluginCatalog
          capabilities={[
            { id: "git", name: "Git Workbench", enabled, builtIn: true },
            { id: "terminal", name: "Terminal", enabled: true },
          ]}
          onToggleViewCapability={onToggle}
        />,
      );
    await using screen = await render(catalog(false));
    const search = screen.getByRole("searchbox", { name: "Search views" });
    await search.fill("GIT branches");
    await expect.element(screen.getByRole("heading", { name: "Terminal" })).not.toBeInTheDocument();
    await screen.getByRole("heading", { name: "Git Workbench" }).click();
    expect(onToggle).not.toHaveBeenCalled();
    const add = screen.getByRole("button", { name: "Add Git Workbench" });
    await add.click();
    expect(onToggle).toHaveBeenCalledExactlyOnceWith("git", true);
    await expect.element(add).toBeVisible();
    await screen.rerender(catalog(true));
    const manage = screen.getByRole("button", { name: /^Git Workbench added/ });
    await expect.element(manage).toBeVisible();
    await manage.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(manage).toHaveFocus();
    await expect.element(manage).toHaveAttribute("aria-expanded", "false");
    await expect.element(search).toHaveValue("GIT branches");
    await search.fill("MCP");
    await expect.element(screen.getByText("No matching views")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /External MCP services/ }))
      .not.toBeInTheDocument();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("filters the static cards by work family without closing or changing any view", async () => {
    const capabilities = ["file", "diff", "git", "pr", "issue", "workflow", "terminal"].map(
      (id) => ({ id, name: id, enabled: id !== "workflow" }),
    );
    const onToggle = vi.fn();
    await using screen = await render(
      localized(
        <ViewPluginCatalog capabilities={capabilities} onToggleViewCapability={onToggle} />,
      ),
    );
    await expect.element(screen.getByRole("heading", { name: "git" })).toBeVisible();
    await screen.getByRole("tab", { name: "Run & preview" }).click();
    await expect.element(screen.getByRole("heading", { name: "terminal" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "git" })).not.toBeInTheDocument();
    await screen.getByRole("tab", { name: "Activity" }).click();
    await expect.element(screen.getByRole("button", { name: "Add workflow" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "terminal" })).not.toBeInTheDocument();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("retains the readback state under Added and shows Coming soon items", async () => {
    const onToggle = vi.fn();
    await using screen = await render(
      localized(
        <ViewPluginCatalog
          capabilities={[
            {
              id: "git",
              name: "Git Workbench",
              enabled: true,
              category: "source-control",
              icon: "git",
            },
            {
              id: "workflow",
              name: "Workflows",
              enabled: false,
              comingSoon: true,
              icon: "workflow",
            },
            {
              id: "device",
              name: "Mobile Devices",
              enabled: false,
              comingSoon: true,
              icon: "device",
            },
          ]}
          onToggleViewCapability={onToggle}
        />,
      ),
    );

    await screen.getByRole("tab", { name: "Added", exact: true }).click();
    const manage = screen.getByRole("button", { name: /^Git Workbench added/ });
    await manage.click();
    await screen.getByRole("button", { name: "Remove from global views" }).click();
    expect(onToggle).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Remove view", exact: true }).click();
    expect(onToggle).toHaveBeenCalledExactlyOnceWith("git", false);
    // No optimistic removal while the source still reports Added.
    await expect.element(manage).toBeVisible();
    await expect.element(screen.getByText("Coming soon")).toBeVisible();
    await expect.element(screen.getByText("Workflows")).toBeVisible();
    await expect.element(screen.getByText("Mobile Devices")).toBeVisible();
  });

  it("saves a shortcut edit and restores the custom rule", async () => {
    const onUpsertKeybinding = vi.fn();
    const onRestoreKeybinding = vi.fn();
    const section = (custom = false) =>
      localized(
        <DevicesSettingsSection
          devices={{
            hostName: "Dev Host",
            hostAddress: "127.0.0.1:3773",
            hostStatus: "online",
            serverVersion: "1.4.0",
            pairedDevices: [],
            canPairClient: true,
            speechEnabled: false,
            speechLanguage: "en",
            voiceMicrophone: "",
            voiceShortcutMode: "hold",
            speechModelId: "parakeet-unified",
            speechAcceleration: "auto",
            speechRemoveFillerWords: false,
            speechCustomWords: [],
          }}
          keybindings={[
            {
              id: custom ? "custom-terminal" : "default-terminal",
              command: "terminal.toggle",
              key: custom ? "mod+k" : "mod+j",
              source: custom ? "custom" : "default",
            },
          ]}
          onUpsertKeybinding={onUpsertKeybinding}
          onRestoreKeybinding={onRestoreKeybinding}
        />,
      );
    await using screen = await render(section());
    const shortcut = screen.getByRole("textbox", { name: "Shortcut for Show or hide terminal" });
    const details = screen.container.querySelector<HTMLDetailsElement>(
      '[data-slot="settings-shortcut-details"]',
    )!;
    expect(details.open).toBe(false);
    await expect.element(shortcut).toBeVisible();
    await screen.getByText("Command details", { exact: true }).click();
    expect(details.open).toBe(true);
    expect(details.textContent).toContain("terminal.toggle");
    await screen.getByText("Command details", { exact: true }).click();
    expect(details.open).toBe(false);
    await shortcut.fill("mod+k");
    await screen.getByRole("button", { name: "Save" }).click();
    expect(onUpsertKeybinding).toHaveBeenCalledWith({
      key: "mod+k",
      command: "terminal.toggle",
      replace: { key: "mod+j", command: "terminal.toggle" },
    });
    await screen.rerender(section(true));
    await expect.element(shortcut).toHaveValue("mod+k");
    await screen.getByRole("button", { name: "Restore default" }).click();
    expect(onRestoreKeybinding).toHaveBeenCalledWith({
      key: "mod+k",
      command: "terminal.toggle",
    });
    await screen.rerender(section());
    await expect.element(shortcut).toHaveValue("mod+j");
  });
});
