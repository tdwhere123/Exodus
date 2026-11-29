import { useEffect, useRef, useState } from "react";
import { SettingsSurface } from "~/domains/settings/SettingsSurface";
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
import { INITIAL_SPECIMEN_SUB_PROVIDERS } from "../composer/modelCatalog";

import { type SpecimenContext } from "../specimenData";
import { pick } from "../i18n/localizedCopy";

import { STORAGE } from "./settingsData";

const viewCapabilities = [
  { id: "git", zh: "Git", en: "Git" },
  { id: "terminal", zh: "终端", en: "Terminal" },
  { id: "preview", zh: "浏览器预览", en: "Browser preview" },
  { id: "device", zh: "设备", en: "Devices" },
] as const;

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
          providers: INITIAL_SPECIMEN_SUB_PROVIDERS.map((p) => ({
            id: p.id,
            name: p.name,
            status: p.connected ? "connected" : "disconnected",
            modelCount: models.catalog.filter((m) => m.subProvider === p.id).length,
            accountLabel: p.accountSummary[locale],
          })),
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
            name: pick(view, locale),
            enabled: spaceSnapshot.viewAvailabilityOverrides[view.id] ?? true,
          })),
        }}
        onToggleViewCapability={(id, enabled) => {
          const capability = viewCapabilities.find((view) => view.id === id);
          if (capability) spaceStore.setViewKindEnabled(capability.id, enabled);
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
