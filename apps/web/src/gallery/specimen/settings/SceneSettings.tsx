import { useEffect, useRef, useState, type ReactNode } from "react";
import { SettingsSurface, type SettingsSurfaceProps } from "~/domains/settings/SettingsSurface";

import { AutomationEditorModal } from "~/domains/work/automation/AutomationEditorModal";
import type { AutomationKind } from "~/domains/work/automation/automationTypes";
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
import { Input } from "~/ui/primitives/input";
import { Button } from "~/ui/primitives/button";

import { type SpecimenContext } from "../specimenData";
import { pick } from "../i18n/localizedCopy";

import { STORAGE } from "./settingsData";
import { usageFixture } from "./usageFixture";
import { useSpecimenProviderAuth } from "./useSpecimenProviderAuth";

function SpecimenAutomationEditor({
  context,
  kind,
  botId,
  onClose,
}: {
  context: Pick<SpecimenContext, "directory" | "fixtures">;
  kind: AutomationKind;
  botId?: string;
  onClose: () => void;
}) {
  const { directory, fixtures } = context;
  return (
    <AutomationEditorModal
      open
      initialKind={kind}
      initialResponsibleBotId={botId ?? null}
      bots={directory.bots
        .filter((bot) => bot.lifecycle !== "archived")
        .map((bot) => ({ id: bot.id, name: bot.displayName, portraitSrc: bot.portraitSrc ?? "" }))}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onSubmit={(draft) =>
        fixtures.addRule(
          draft,
          draft.responsibleBotId
            ? (directory.profiles[draft.responsibleBotId]?.name ?? null)
            : null,
        )
      }
    />
  );
}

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
  function setGrant(project: string, bot: string, access: "read" | "work" | null) {
    const profile = directory.profiles[bot];
    if (profile)
      directory.patch(bot, { grants: { ...profile.grants, [project]: access !== null } });
  }
  function revoke(project: string) {
    for (const bot of directory.bots)
      if (directory.profiles[bot.id]?.grants[project]) setGrant(project, bot.id, null);
  }
  const { providerDirectory, providerAuth, initialExpandedProviderId, onAddCustomModel } =
    useSpecimenProviderAuth(models, locale, fixtures.providerAuthState);
  const { scale, setScale, reduced, setReduced, speech, setSpeech, paired, setPaired } = fixtures;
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
        }}
        onMoveSpace={spaceStore.moveSpace}
        onRestoreDefaultSpaces={spaceStore.restoreDefaultSpace}
        onDeleteSpace={spaceStore.deleteSpace}
        projects={{
          folders: fixtures.projects.map((folder) => {
            const botGrants = directory.bots.map((bot) => ({
              botId: bot.id,
              botName: bot.displayName,
              access: directory.profiles[bot.id]?.grants[folder.id] ? ("read" as const) : null,
            }));
            return {
              ...folder,
              botGrants,
              activeGrantCount: botGrants.filter((grant) => grant.access !== null).length,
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
          cacheSizeLabel: `${STORAGE.cacheMB} MB`,
          logsSizeLabel: `${STORAGE.logsMB} MB`,
        }}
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
