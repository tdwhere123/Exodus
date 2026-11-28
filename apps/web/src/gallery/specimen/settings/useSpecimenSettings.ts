import { useState } from "react";
import type {
  UserProfilePatch,
  UserProfileData,
  TypographyScale,
} from "~/domains/settings/settingsTypes";
import type { AutomationRuleSummary } from "~/domains/work/automation/automationTypes";
import { automationFixtures, pendingFixtures, profileFixture, PROJECTS } from "./settingsData";
import { pick, type SpecimenLocale } from "../i18n/localizedCopy";

export function useSpecimenSettings(locale: SpecimenLocale, pending: boolean) {
  const [profilePatch, setProfilePatch] = useState<UserProfilePatch>({});
  const [scale, setScale] = useState<TypographyScale>("default");
  const [reduced, setReduced] = useState(false);
  const [speech, setSpeech] = useState(false);
  const [paired, setPaired] = useState(true);
  const [cache, setCache] = useState("18 MB");
  const [signedIn, setSignedIn] = useState(true);
  const [projects, setProjects] = useState(PROJECTS);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [createRuleFor, setCreateRuleFor] = useState<string | null>(null);
  const [added, setAdded] = useState<AutomationRuleSummary[]>([]);
  const [approved, setApproved] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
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
  const runningTasks = [
    {
      id: "sync-tests",
      botId: "ren",
      title: pick({ zh: "跑同步测试", en: "Run sync tests" }, locale),
      sourceLabel: pick({ zh: "Ren · 后台", en: "Ren · Background" }, locale),
      elapsedLabel: "42s",
    },
  ];
  if (approved) {
    runningTasks.push({
      id: "collect",
      botId: "mira",
      title: collection.title,
      sourceLabel: collection.responsibleBotName!,
      elapsedLabel: "0:01",
    });
  }
  function updateProfile(patch: UserProfilePatch) {
    setProfilePatch((current) => ({
      ...current,
      ...patch,
      preferences: { ...current.preferences, ...patch.preferences },
    }));
  }
  function addRule(kind: AutomationRuleSummary["kind"], title: string, botId: string | null) {
    setAdded((current) => [
      ...current,
      {
        id: `custom-${current.length + 1}`,
        kind,
        title,
        responsibleBotId: botId,
        responsibleBotName: botId === "mira" ? "Mira" : null,
        scheduleSummary: locale === "zh" ? "手动" : "Manual",
        enabled: true,
        lastRunStatus: "never",
      },
    ]);
  }
  return {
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
    profile,
    updateProfile,
    setSignedIn,
    projects,
    setProjects,
    rules,
    addRule,
    createRuleFor,
    setCreateRuleFor,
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
