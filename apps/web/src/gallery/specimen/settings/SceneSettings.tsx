import { useEffect, useRef, useState } from "react";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { SettingsSurface } from "~/domains/settings/SettingsSurface";
import type {
  ViewCapabilityCategory,
  ViewCapabilityIconId,
} from "~/domains/settings/settingsTypes";
import { GlobalAutomationsList } from "~/domains/work/automation/GlobalAutomationsList";
import { countResourceViews } from "~/space/spaceLayout";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { SpecimenAutomationEditor } from "../SceneCompanionCard";
import { Input } from "~/ui/primitives/input";
import { Button } from "~/ui/primitives/button";
import { INITIAL_SPECIMEN_SUB_PROVIDERS, type SubProviderId } from "../composer/modelCatalog";

import { type SpecimenContext } from "../specimenData";
import { type Bilingual, pick } from "../i18n/localizedCopy";

import { STORAGE } from "./settingsData";

interface SpecimenViewCapability {
  readonly id: string;
  readonly kind: ResourceRefKind;
  readonly name: Bilingual;
  readonly description: Bilingual;
  readonly category: ViewCapabilityCategory;
  readonly icon: ViewCapabilityIconId;
  readonly versionLabel: string;
  readonly builtIn: boolean;
  readonly defaultEnabled: boolean;
}

const viewCapabilities: readonly SpecimenViewCapability[] = [
  {
    id: "git",
    kind: "git",
    name: { zh: "Git", en: "Git" },
    description: {
      zh: "查看本地变更、提交图谱与独立工作副本。",
      en: "Inspect local changes, commit graph history, and isolated workspace copies.",
    },
    category: "engineering",
    icon: "git",
    versionLabel: "v1.4",
    builtIn: true,
    defaultEnabled: true,
  },
  {
    id: "terminal",
    kind: "terminal",
    name: { zh: "终端", en: "Terminal" },
    description: {
      zh: "在关联项目目录中打开交互式终端会话。",
      en: "Run interactive shell sessions inside the attached project folder.",
    },
    category: "engineering",
    icon: "terminal",
    versionLabel: "v1.2",
    builtIn: true,
    defaultEnabled: true,
  },
  {
    id: "preview",
    kind: "preview",
    name: { zh: "浏览器预览", en: "Browser preview" },
    description: {
      zh: "在对话旁实时预览本地开发服务与网页。",
      en: "Preview local dev servers and web pages beside active conversations.",
    },
    category: "preview",
    icon: "browser",
    versionLabel: "v1.1",
    builtIn: true,
    defaultEnabled: true,
  },
  {
    id: "device",
    kind: "device",
    name: { zh: "设备", en: "Devices" },
    description: {
      zh: "查看并操控已连接的模拟器与移动设备。",
      en: "Inspect and control connected simulators and mobile devices.",
    },
    category: "preview",
    icon: "device",
    versionLabel: "v1.0",
    builtIn: false,
    defaultEnabled: true,
  },
  {
    id: "files",
    kind: "file",
    name: { zh: "文档与代码预览", en: "Document & Code Preview" },
    description: {
      zh: "在对话旁浏览项目文档、源码与 Markdown 批注。",
      en: "Browse project documents, source files, and Markdown notes beside chat.",
    },
    category: "reading",
    icon: "files",
    versionLabel: "v1.3",
    builtIn: true,
    defaultEnabled: true,
  },
  {
    id: "workflow",
    kind: "workflow",
    name: { zh: "工作流运行", en: "Workflow Runs" },
    description: {
      zh: "查看多步自动化运行轨迹、检查点与人工审批节点。",
      en: "Inspect multi-step workflow runs, checkpoints, and approval gates.",
    },
    category: "workflow",
    icon: "workflow",
    versionLabel: "v0.9",
    builtIn: false,
    defaultEnabled: false,
  },
];

function isSubProviderId(value: string): value is SubProviderId {
  return value === "anthropic" || value === "openai" || value === "google" || value === "custom";
}

export function SceneSettings({ context }: { context: SpecimenContext }) {
  const { fixtures, spaceStore, spaceSnapshot, models, locale } = context;
  const {
    scale,
    setScale,
    reduced,
    setReduced,
    speech,
    setSpeech,
    paired,
    setPaired,
    cache,
    setCache,
  } = fixtures;
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancel the transient save indicator when the settings surface closes
  useEffect(() => () => clearTimeout(savedTimer.current), []);
  const [saved, setSaved] = useState(false);
  const [form, setForm] = useState<"rule" | "subscription" | "project" | null>(null);
  const [value, setValue] = useState("");
  const pathLabel = pick({ zh: "项目文件夹路径", en: "Project folder path" }, locale);
  const automations = (
    <GlobalAutomationsList
      rules={fixtures.rules}
      onToggleEnabled={fixtures.toggleRule}
      onCreateRule={() => setForm("rule")}
      onCreateSubscription={() => setForm("subscription")}
      onReviewApproval={context.toggleInbox}
    />
  );
  return (
    <>
      <SettingsSurface
        activeSection={context.initialSettingsSection}
        onSelectSection={context.onOpenSettingsSection}
        onClose={() => context.onSceneChange("study-chat")}
        profile={fixtures.profile}
        onUpdateProfile={(patch) => {
          fixtures.updateProfile(patch);
          setSaved(true);
          clearTimeout(savedTimer.current);
          savedTimer.current = setTimeout(() => setSaved(false), 1100);
        }}
        autosaveStatus={saved ? "saved" : "idle"}
        onSignInGoogle={() => fixtures.setSignedIn(true)}
        onSignOutGoogle={() => fixtures.setSignedIn(false)}
        appearance={{ theme: context.theme, typographyScale: scale, reducedMotion: reduced }}
        onChangeTheme={context.onThemeChange}
        onChangeTypographyScale={setScale}
        onToggleReducedMotion={setReduced}
        locale={locale}
        onLocaleChange={context.onLocaleChange}
        effortDisplay={models.effortDisplay}
        onEffortDisplayChange={context.onEffortDisplayChange}
        models={{
          runtime: { version: "0.71.1", status: "healthy" },
          providers: INITIAL_SPECIMEN_SUB_PROVIDERS.map((p) => {
            const connected = models.providerConnected[p.id];
            const providerModels = models.catalog.filter((m) => m.subProvider === p.id);
            return {
              id: p.id,
              name: p.name,
              status: connected ? "connected" : "disconnected",
              modelCount: providerModels.length,
              authKindLabel: p.authKind[locale],
              accountLabel: connected
                ? p.id === "custom"
                  ? pick(
                      {
                        zh: "已连接 · http://localhost:11434/v1",
                        en: "Connected · http://localhost:11434/v1",
                      },
                      locale,
                    )
                  : p.accountSummary[locale]
                : pick({ zh: "未连接", en: "Not connected" }, locale),
              models: providerModels.map((m) => ({
                id: m.slug,
                name: m.name,
                contextWindow: m.contextWindow,
                effortCount: m.effortLevels.length,
                supportsFastMode: m.supportsFastMode,
                ...(m.badge ? { badge: m.badge } : {}),
                visible: !models.hiddenSlugs.includes(m.slug),
                favorite: models.favoriteSlugs.includes(m.slug),
                ...(m.isCustom ? { isCustom: true } : {}),
              })),
            };
          }),
          availableModels: models.catalog
            .filter((m) => !models.hiddenSlugs.includes(m.slug) || m.slug === models.activeSlug)
            .map((m) => ({ id: m.slug, label: m.name, providerName: m.subProvider })),
          defaultModelId: models.activeSlug,
          reasoningEffort:
            models.effortId === "max"
              ? "xhigh"
              : models.effortId === "off"
                ? "low"
                : models.effortId,
        }}
        onConfigureProvider={(providerId) => {
          if (isSubProviderId(providerId)) models.onToggleProviderConnection(providerId);
        }}
        onToggleModelVisibility={models.onToggleHidden}
        onToggleModelFavorite={models.onToggleFavorite}
        onAddCustomModel={(providerId, slug) => {
          models.onAddCustomModel(isSubProviderId(providerId) ? providerId : "custom", slug);
        }}
        onChangeDefaultModel={models.onSelectModel}
        onChangeReasoningEffort={(e) => models.onSelectEffort(e === "xhigh" ? "max" : e)}
        automationsSlot={automations}
        spaces={{
          spaces: spaceSnapshot.spaces.map((s) => ({
            id: s.id,
            name: s.isDefault ? pick({ zh: "默认空间", en: "Default" }, locale) : s.name,
            isDefault: s.isDefault,
            viewCount:
              countResourceViews(s.saved.resources.panes) + s.saved.activity.extras.views.length,
          })),
          viewCapabilities: viewCapabilities.map((view) => ({
            id: view.id,
            name: pick(view.name, locale),
            description: pick(view.description, locale),
            category: view.category,
            icon: view.icon,
            versionLabel: view.versionLabel,
            builtIn: view.builtIn,
            enabled: spaceSnapshot.viewAvailabilityOverrides[view.kind] ?? view.defaultEnabled,
          })),
        }}
        onToggleViewCapability={(id, enabled) => {
          const capability = viewCapabilities.find((view) => view.id === id);
          if (capability) spaceStore.setViewKindEnabled(capability.kind, enabled);
        }}
        onRestoreDefaultSpaces={spaceStore.restoreDefaultSpace}
        onDeleteSpace={spaceStore.deleteSpace}
        projects={{ folders: fixtures.projects }}
        onAddProjectFolder={() => {
          setValue("");
          setForm("project");
        }}
        onRevokeProjectFolder={(id) => {
          fixtures.setProjects((current) => current.filter((p) => p.id !== id));
          if (models.activeProjectId === id) models.onActiveProjectChange(null);
        }}
        devices={{
          hostName: pick({ zh: "阅读笔记本", en: "Field Notebook" }, locale),
          hostAddress: "127.0.0.1",
          hostStatus: "online",
          pairedDevices: paired
            ? [
                {
                  id: "tablet",
                  name: pick({ zh: "Lin 的 iPad", en: "Lin’s iPad" }, locale),
                  platform: "iPadOS",
                },
              ]
            : [],
          speechEnabled: speech,
        }}
        onRevokeDevice={() => setPaired(false)}
        onToggleSpeech={setSpeech}
        diagnostics={{
          sqlitePath: "workspace/reader.sqlite",
          sqliteSizeLabel: `${STORAGE.databaseMB} MB`,
          cacheSizeLabel: cache,
          logsSizeLabel: `${STORAGE.logsMB} MB`,
        }}
        onClearCache={() => setCache("0 MB")}
      />
      {(form === "rule" || form === "subscription") && (
        <SpecimenAutomationEditor context={context} kind={form} onClose={() => setForm(null)} />
      )}
      <Dialog
        open={form === "project"}
        onOpenChange={(open) => {
          if (!open) setForm(null);
        }}
      >
        <DialogPopup className="rounded-2xl" data-ex-glass="dropdown" bottomStickOnMobile={false}>
          <DialogHeader>
            <DialogTitle>{pick({ zh: "添加项目", en: "Add project" }, locale)}</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const path = value.trim();
              if (!path) return;
              const existing = fixtures.projects.find((p) => p.path === path);
              if (!existing)
                fixtures.setProjects((items) => [
                  ...items,
                  { id: path, name: path.split("/").filter(Boolean).at(-1) ?? path, path },
                ]);
              models.onActiveProjectChange(existing?.id ?? path);
              setForm(null);
            }}
          >
            <DialogPanel>
              <label className="grid gap-1 text-sm">
                {pathLabel}
                <Input value={value} onValueChange={setValue} placeholder="~/Projects/Exodus" />
              </label>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setForm(null)}>
                {pick({ zh: "取消", en: "Cancel" }, locale)}
              </Button>
              <Button type="submit" disabled={!value.trim()}>
                {pick({ zh: "添加", en: "Add" }, locale)}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}
