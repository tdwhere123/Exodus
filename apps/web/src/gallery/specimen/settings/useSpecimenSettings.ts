import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import { applyServerSettingsPatch } from "@exodus/shared/serverSettings";
import { useState } from "react";
import {
  worktreeDefaultsFromHost,
  type WorktreeDefaultsPatch,
} from "~/domains/settings/worktreePreferences";
import { DEFAULT_GENERAL } from "~/domains/settings/settingsTypes";
import { extensionCatalog, initialInstallations } from "./extensionCatalog";
import type { UsagePeriodBudgetSettings } from "@exodus/contracts/execution";
import type {
  ModelsSettingsData,
  DevicesSettingsData,
  UsageWindowDays,
  UserProfilePatch,
  UserProfileData,
  TypographyScale,
} from "~/domains/settings/settingsTypes";
import type {
  AutomationEditorDraft,
  AutomationRuleSummary,
} from "~/domains/work/automation/automationTypes";
import { automationFixtures, pendingFixtures, profileFixture, PROJECTS } from "./settingsData";
import { useSpecimenProviderAuthState } from "./useSpecimenProviderAuth";
import type { SpecimenModelStore } from "../composer/modelCatalog";
import type { SpecimenLocale } from "../i18n/localizedCopy";

export function useSpecimenSettings(
  locale: SpecimenLocale,
  pending: boolean,
  workers: readonly {
    id: string;
    botId: string;
    title: string;
    sourceLabel: string;
    elapsedLabel: string;
  }[],
) {
  const [profilePatch, setProfilePatch] = useState<UserProfilePatch>({});
  const [installations, setInstallations] = useState(initialInstallations);
  const [general, setGeneral] = useState(DEFAULT_GENERAL);
  const [windowDays, setWindowDays] = useState<UsageWindowDays>(7);
  const [budgets, setBudgets] = useState<UsagePeriodBudgetSettings>();
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null);
  const [idleCompaction, setIdleCompaction] =
    useState<NonNullable<ModelsSettingsData["idleCompaction"]>>("onReturn");
  const [worktreeSettings, setWorktreeSettings] = useState(DEFAULT_SERVER_SETTINGS);
  const [devicePreferences, setDevicePreferences] = useState<Partial<DevicesSettingsData>>({
    requireConnectDeviceApproval: true,
    backgroundActivityProfile: "balanced",
    voiceShortcutMode: "auto",
    speechLanguage: "auto",
    speechRemoveFillerWords: false,
  });
  const [scale, setScale] = useState<TypographyScale>("default");
  const [reduced, setReduced] = useState(false);
  const [speech, setSpeech] = useState(false);
  const [paired, setPaired] = useState(true);
  const [cache, setCache] = useState("18 MB");
  const [signedIn, setSignedIn] = useState(true);
  const [projects, setProjects] = useState(PROJECTS);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [added, setAdded] = useState<AutomationRuleSummary[]>([]);
  const [approved, setApproved] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const providerAuthState = useSpecimenProviderAuthState();
  const pendingItems = pending
    ? pendingFixtures(locale).filter((item) => !dismissed.includes(item.id))
    : [];
  const base = profileFixture(locale);
  const profile: UserProfileData = {
    ...base,
    ...profilePatch,
    googleAccount: { ...base.googleAccount, signedIn },
    preferences: { ...base.preferences, ...profilePatch.preferences },
  };
  const rules = [...automationFixtures(locale), ...added].map((rule) => ({
    ...rule,
    enabled: enabled[rule.id] ?? rule.enabled,
    pendingApprovalId: pendingItems.find((item) => item.id === rule.id)?.id ?? null,
  }));
  const collection = rules.find((rule) => rule.id === "notes")!;
  const runningTasks = [...workers];
  if (approved) {
    runningTasks.push({
      id: "collect",
      botId: "mira",
      title: collection.title,
      sourceLabel: collection.responsibleBotName!,
      elapsedLabel: "0:01",
    });
  }
  function modelDefaults(models: SpecimenModelStore) {
    const available = models.catalog.filter(
      (m) => models.providerConnected[m.subProvider] && !models.hiddenSlugs.includes(m.slug),
    );
    return {
      available,
      defaultModel: available.find((m) => m.slug === defaultModelId) ?? available[0],
    };
  }
  function updateProfile(patch: UserProfilePatch) {
    setProfilePatch((current) => ({
      ...current,
      ...patch,
      preferences: { ...current.preferences, ...patch.preferences },
    }));
  }
  function addRule(draft: AutomationEditorDraft, responsibleBotName: string | null) {
    setAdded((current) => [
      ...current,
      {
        id: `custom-${current.length + 1}`,
        ...draft,
        responsibleBotName,
        enabled: true,
        lastRunStatus: "never",
      },
    ]);
  }
  return {
    modelDefaults,
    setDefaultModelId,
    installations,
    setInstallations,
    installedSkills: extensionCatalog.filter(
      (item) => item.kind === "skill" && Object.hasOwn(installations, item.id),
    ),
    general,
    setGeneral,
    windowDays,
    setWindowDays,
    budgets,
    setBudgets,
    idleCompaction,
    setIdleCompaction,
    worktreeDefaults: worktreeDefaultsFromHost(worktreeSettings),
    updateWorktreeDefaults: (patch: WorktreeDefaultsPatch) =>
      setWorktreeSettings((settings) => applyServerSettingsPatch(settings, patch)),
    devicePreferences,
    setDevicePreferences,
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
    providerAuthState,
    profile,
    updateProfile,
    setSignedIn,
    projects,
    setProjects,
    rules,
    addRule,
    toggleRule: (id: string, next: boolean) =>
      setEnabled((current) => ({ ...current, [id]: next })),
    pendingItems,
    runningTasks,
    approve: (id: string) => {
      setDismissed((current) => [...current, id]);
      setApproved(true);
    },
    dismiss: (id: string) => setDismissed((current) => [...current, id]),
    resetPending: () => {
      setDismissed([]);
      setApproved(false);
    },
  };
}
