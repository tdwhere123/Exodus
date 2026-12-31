import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { EXODUS_BASE_PRESETS } from "~/appearance/themeEngine";
import { AppearanceSection } from "~/domains/settings/AppearanceSection";
import { buildUpstreamProviderAuthItems } from "~/domains/settings/providers/providerAuthModel";
import { ProvidersModelsSection } from "~/domains/settings/ProvidersModelsSection";
import { ThemeEditorDrawer } from "~/domains/settings/theme-editor/ThemeEditorDrawer";
import { BundledCapabilities } from "~/domains/settings/view-catalog/BundledCapabilities";
import { ConnectedBotSkillsSection } from "~/domains/settings/connected/ConnectedBotSkillsSection";
import {
  ProjectsSettingsSection,
  SpacesSettingsSection,
} from "~/domains/settings/WorkspaceSections";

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

describe("Settings rich interactive sections", () => {
  it.each([false, true])(
    "uses the same Models settings order with provider directory=%s",
    (directory) => {
      const html = renderEn(
        <ProvidersModelsSection
          models={{
            runtime: { version: "1.8.0", status: "offline", detail: "Pi startup did not complete" },
            providers: [],
            availableModels: [],
            defaultModelId: "",
            reasoningEffort: "medium",
          }}
          providerDirectory={directory ? buildUpstreamProviderAuthItems() : []}
        />,
      );
      const headings = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((heading) => heading[1]);
      expect(headings).toEqual(["Model providers", "Model preferences", "Pi runtime"]);
      expect(html).toContain("Pi startup did not complete");
    },
  );

  it("renders palette swatches, custom themes, and the live theme editor drawer", () => {
    const customTheme = {
      id: "warm-study",
      name: "Warm Study",
      basePreset: "ember" as const,
      canvas: EXODUS_BASE_PRESETS.ember.canvas,
      accent: EXODUS_BASE_PRESETS.ember.accent,
    };

    const appearanceHtml = renderEn(
      <AppearanceSection
        appearance={{ theme: "ember", typographyScale: "default", reducedMotion: false }}
        customThemes={[customTheme]}
        activeCustomThemeId={customTheme.id}
        onChangeTheme={() => {}}
      />,
    );
    expect(appearanceHtml).toContain('data-slot="theme-palette-card"');
    expect(appearanceHtml).toContain("Customize theme");
    expect(appearanceHtml).toContain("Warm Study");
    expect(appearanceHtml).toContain('aria-label="Edit Warm Study"');
    expect(appearanceHtml).toContain('aria-label="Delete Warm Study"');

    const drawerHtml = renderEn(
      <ThemeEditorDrawer
        open
        initialTheme={customTheme}
        isEditingExisting
        onCancel={() => {}}
        onSave={() => {}}
      />,
    );
    expect(drawerHtml).toContain('data-slot="theme-editor-drawer"');
    expect(drawerHtml).toContain('data-ex-glass="dropdown"');
    expect(drawerHtml).toContain("Edit theme");
    expect(drawerHtml).toContain("Background");
    expect(drawerHtml).toContain("Accent");
    expect(drawerHtml).toContain("Advanced");
    expect(drawerHtml).toContain("Save theme");
  });

  it("renders expandable provider model catalogs with metadata, star, default, and custom model actions", () => {
    const html = renderEn(
      <ProvidersModelsSection
        models={{
          runtime: { version: "0.71.1", status: "healthy" },
          providers: [
            {
              id: "anthropic",
              name: "Anthropic",
              status: "connected",
              modelCount: 2,
              accountLabel: "API key",
              authKindLabel: "Key",
              models: [
                {
                  id: "claude-sonnet-4-6",
                  name: "Claude Sonnet 4.6",
                  contextWindow: "200K",
                  effortCount: 5,
                  supportsFastMode: true,
                  badge: "new",
                  visible: true,
                  favorite: true,
                },
                {
                  id: "claude-opus-4-6",
                  name: "Claude Opus 4.6",
                  contextWindow: "1M",
                  effortCount: 4,
                  visible: true,
                },
              ],
            },
            {
              id: "openai",
              name: "OpenAI",
              status: "needs_auth",
              modelCount: 12,
            },
          ],
          availableModels: [
            { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", providerName: "Anthropic" },
          ],
          defaultModelId: "claude-sonnet-4-6",
          reasoningEffort: "medium",
        }}
        onChangeDefaultModel={() => {}}
        onToggleModelVisibility={() => {}}
        onToggleModelFavorite={() => {}}
        onAddCustomModel={() => {}}
      />,
    );

    expect(html).toContain("Connected providers discover available models live through Pi.");
    expect(html).toContain('aria-label="Filter models"');
    expect(html).toContain('data-provider-mark="pi"');
    expect(html).toContain('data-provider-mark="anthropic"');
    expect(html).toContain('data-provider-mark="openai"');
    expect(html).toContain('data-slot="provider-status-dot"');
    expect(html).toContain('data-slot="provider-auth-badge">Key<');
    expect(html).toContain('data-default-model=""');
    expect(html).toContain("Claude Sonnet 4.6");
    expect(html).toContain("Claude Opus 4.6");
    expect(html).toContain("200K");
    expect(html).toContain("5 levels · Fast mode");
    expect(html).toContain("Use Claude Opus 4.6 for titles and Git text");
    expect(html).toContain("Add custom model");
    expect(html).toContain('aria-label="Remove Claude Sonnet 4.6 from favorites"');
    expect(html).not.toContain('data-variant="outline"');
  });

  it("keeps views free of unrelated Host settings while the capability panel still explains its own bundle", () => {
    const bundle = {
      label: "Studio",
      version: "0.1.3",
      apps: [{ id: "terminal", description: "Local terminal", access: ["files", "processes"] }],
    } as const;
    const views = renderEn(<SpacesSettingsSection spaces={{ spaces: [], hostBundle: bundle }} />);
    expect(views).not.toContain("Capabilities and access");
    expect(views).not.toContain("External MCP services");
    const html = renderEn(<BundledCapabilities bundle={bundle} />);
    expect(html).toContain("Built into Studio");
    expect(html).toContain("Included with host version 0.1.3");
    expect(html).toContain("cannot be removed separately");
    expect(html).toContain("do not grant access to neighbors");
    expect(html).toContain('aria-label="Search capabilities or access"');
    expect(html).toContain("May use: Files · Processes");
    expect(html).not.toContain('role="switch"');
  });

  it("reads fresh global skills even without Bots, not project scopes or stale lists", () => {
    const provider: ServerProvider = {
      instanceId: ProviderInstanceId.make("pi"),
      driver: PI_DRIVER_KIND,
      enabled: true,
      installed: true,
      status: "ready",
      version: "1.9.0",
      auth: { status: "authenticated" },
      displayName: "Studio provider",
      checkedAt: "2026-12-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [
        { name: "Reading guide", path: "/skills/read", enabled: true, scope: "user" },
        {
          name: "Private project guide",
          path: "/repo/skills/read",
          enabled: true,
          scope: "workspace",
        },
      ],
    };
    const skills = (current: ServerProvider) =>
      renderEn(
        <ConnectedBotSkillsSection
          state={emptyDomainProjectionState}
          providers={[current]}
          onManage={() => {}}
        />,
      );
    const html = skills(provider);
    expect(html).toContain("No Bots available");
    const readOnly = renderEn(
      <ConnectedBotSkillsSection
        managed={{ supported: true, installed: [] }}
        state={emptyDomainProjectionState}
        providers={[provider]}
        onManage={() => {}}
      />,
    );
    expect(readOnly).toContain("You can view these skills but cannot change them.");
    expect(readOnly).not.toContain("Install SKILL.md");
    const unsupported = renderEn(
      <ConnectedBotSkillsSection
        managed={{ supported: false, installed: [] }}
        state={emptyDomainProjectionState}
        providers={[provider]}
        onManage={() => {}}
      />,
    );
    expect(unsupported).toContain("This host cannot load local Markdown skills.");
    expect(unsupported).not.toContain("Install SKILL.md");
    expect(html).toContain("Reading guide");
    expect(html).toContain("Discovered by Studio provider");
    expect(html).not.toContain("Private project guide");
    expect(html).not.toContain("/skills/read");
    const stale = skills({ ...provider, catalogDigest: "new", loadedCatalogDigest: "old" });
    expect(stale).toContain("Catalog out of date");
    expect(stale).not.toContain("Reading guide");
    const unknown = renderEn(
      <ConnectedBotSkillsSection state={null} providers={[provider]} onManage={() => {}} />,
    );
    expect(unknown).toContain("Availability unknown");
    expect(unknown).not.toContain("Available to 0");
  });

  it("shows grant counts without destructive controls on collapsed folders", () => {
    const html = renderEn(
      <ProjectsSettingsSection
        projects={{
          folders: [
            {
              id: "proj-empty",
              name: "Empty Folder",
              path: "/work/empty",
              scopeLabel: "No Bots granted",
              activeGrantCount: 0,
            },
            {
              id: "proj-granted",
              name: "Granted Folder",
              path: "/work/granted",
              scopeLabel: "2 Bots granted",
              activeGrantCount: 2,
            },
          ],
        }}
        onRevokeProjectFolder={() => {}}
      />,
    );

    expect(html).toContain("No Bots granted");
    expect(html).toContain("2 Bots granted");
    expect(html).not.toContain(">Revoke<");
    expect(html).toContain('aria-description="/work/empty"');
  });
});
