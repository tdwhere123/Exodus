import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { SettingsSurface } from "~/domains/settings/SettingsSurface";
import type {
  SettingsSurfaceProps,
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

import { type SpecimenContext } from "../specimenData";
import { type Bilingual, pick } from "../i18n/localizedCopy";

import { STORAGE } from "./settingsData";
import { usageFixture } from "./usageFixture";
import { useSpecimenProviderAuth } from "./useSpecimenProviderAuth";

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

type SettingsContext = Pick<
  SpecimenContext,
  | "fixtures"
  | "directory"
  | "spaceStore"
  | "spaceSnapshot"
  | "models"
  | "locale"
  | "toggleInbox"
  | "initialSettingsSection"
  | "onOpenSettingsSection"
  | "onLocaleChange"
  | "theme"
  | "onThemeChange"
  | "onEffortDisplayChange"
>;

export function SceneSettings({
  context,
  onClose,
  appearanceSlot,
  sectionExample,
  extensionLibrary,
}: {
  context: SettingsContext;
  onClose: () => void;
  appearanceSlot?: ReactNode;
  sectionExample?: ReactNode;
  extensionLibrary?: SettingsSurfaceProps["extensionLibrary"];
}) {
  const { fixtures, spaceStore, spaceSnapshot, models, locale, directory } = context;
  const { available, defaultModel } = fixtures.modelDefaults(models);
  const [titleEffort, setTitleEffort] = useState<string | null>(null);
  function setGrant(project: string, bot: string, granted: boolean) {
    const profile = directory.profiles[bot];
    if (profile) directory.patch(bot, { grants: { ...profile.grants, [project]: granted } });
  }
  function revoke(project: string) {
    for (const bot of directory.bots)
      if (directory.profiles[bot.id]?.grants[project]) setGrant(project, bot.id, false);
  }
  const { providerDirectory, providerAuth, initialExpandedProviderId, onAddCustomModel } =
    useSpecimenProviderAuth(models, locale, fixtures.providerAuthState);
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
        onClose={onClose}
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
        appearanceSlot={appearanceSlot}
        sectionExample={sectionExample}
        extensionLibrary={extensionLibrary}
        general={fixtures.general}
        onChangeGeneral={(patch) => fixtures.setGeneral((current) => ({ ...current, ...patch }))}
        usage={context.initialSettingsSection === "usage" ? usageFixture(context) : undefined}
        onChangeUsageWindow={fixtures.setWindowDays}
        onToggleReducedMotion={setReduced}
        locale={locale}
        onLocaleChange={context.onLocaleChange}
        effortDisplay={models.effortDisplay}
        onEffortDisplayChange={context.onEffortDisplayChange}
        models={{
          idleCompaction: fixtures.idleCompaction,
          runtime: { version: "0.71.1", status: "healthy" },
          providers: [],
          providerDirectory,
          availableModels: available.map((m) => ({
            id: m.slug,
            label: m.name,
            providerName: m.subProvider,
            thinkingChoices: m.effortLevels.map((e) => ({ id: e.id, label: pick(e.name, locale) })),
          })),
          defaultModelId: defaultModel?.slug ?? "",
          reasoningEffort: titleEffort ?? undefined,
        }}
        providerAuth={providerAuth}
        onChangeIdleCompaction={fixtures.setIdleCompaction}
        initialExpandedProviderId={initialExpandedProviderId}
        onToggleModelVisibility={({ id }, visible) => models.onToggleHidden(id, visible)}
        onToggleModelFavorite={({ id }) => models.onToggleFavorite(id)}
        onAddCustomModel={onAddCustomModel}
        onChangeDefaultModel={({ id }) => {
          if (available.some((m) => m.slug === id)) {
            fixtures.setDefaultModelId(id);
            setTitleEffort(null);
          }
        }}
        onChangeReasoningEffort={(_slot, _target, e) => setTitleEffort(e)}
        automationsSlot={automations}
        spaces={{
          spaces: spaceSnapshot.spaces.map((s) => ({
            id: s.id,
            name: s.isDefault ? pick({ zh: "默认空间", en: "Default" }, locale) : s.name,
            isDefault: s.isDefault,
            viewCount: countResourceViews(s.saved.resources) + s.saved.activity.extras.views.length,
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
        projects={{
          folders: fixtures.projects.map((folder) => {
            const botGrants = directory.bots.map((bot) => ({
              botId: bot.id,
              botName: bot.displayName,
              granted: !!directory.profiles[bot.id]?.grants[folder.id],
            }));
            return {
              ...folder,
              botGrants,
              activeGrantCount: botGrants.filter((grant) => grant.granted).length,
            };
          }),
          worktreeDefaults: fixtures.worktreeDefaults,
        }}
        onToggleProjectBotGrant={setGrant}
        onUpdateWorktreeDefaults={fixtures.updateWorktreeDefaults}
        onAddProjectFolder={() => {
          setValue("");
          setForm("project");
        }}
        onRevokeProjectFolder={revoke}
        onDeleteProjectFolder={(id) => {
          revoke(id);
          fixtures.setProjects((current) => current.filter((p) => p.id !== id));
          if (models.activeProjectId === id) models.onActiveProjectChange(null);
        }}
        devices={{
          ...fixtures.devicePreferences,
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
        onChangeSpeechSettings={({ speechEnabled, speechLanguage, ...patch }) => {
          if (speechEnabled !== undefined) setSpeech(speechEnabled);
          fixtures.setDevicePreferences((current) => ({
            ...current,
            ...patch,
            ...(speechLanguage === undefined ? {} : { speechLanguage }),
          }));
        }}
        onToggleConnectDeviceApproval={(requireConnectDeviceApproval) =>
          fixtures.setDevicePreferences((current) => ({ ...current, requireConnectDeviceApproval }))
        }
        onChangeBackgroundActivityProfile={(backgroundActivityProfile) =>
          fixtures.setDevicePreferences((current) => ({ ...current, backgroundActivityProfile }))
        }
        diagnostics={{
          sqlitePath: "workspace/statev2.sqlite",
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
        <DialogPopup data-ex-glass="dropdown" bottomStickOnMobile={false}>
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
