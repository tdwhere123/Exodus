import type {
  ActivityHeatmapDay,
  AuthorizedProjectItem,
  UserProfileData,
} from "~/domains/settings/settingsTypes";
import type { AutomationRuleSummary } from "~/domains/work/automation/automationTypes";
import type { InboxPendingItem } from "~/domains/work/inbox/inboxTypes";
import { pick, type SpecimenLocale } from "../i18n/localizedCopy";

export const PROJECTS: readonly AuthorizedProjectItem[] = [
  { id: "exodus", name: "Exodus", path: "~/Projects/Exodus" },
  { id: "field-notes", name: "Field Notes", path: "~/Notes/field-notes" },
];

function buildActivityDays(): ActivityHeatmapDay[] {
  const days = 52 * 7;
  const streakStart = days - 9;
  let seed = 24301;
  let previousActive = false;
  const sample = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };

  return Array.from({ length: days }, (_, index) => {
    const day = new Date(Date.UTC(2025, 11, 1 + index));
    const weekday = day.getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const probability = (previousActive ? 0.77 : 0.5) - (weekend ? 0.21 : 0);
    const active = index >= streakStart || (index < streakStart - 1 && sample() < probability);
    previousActive = active;
    const count = active ? 1 + Math.floor(sample() * (weekend ? 6 : 11)) : 0;
    return {
      date: day.toISOString().slice(0, 10),
      count,
      tokens: count * 1832,
      level: count === 0 ? 0 : count < 3 ? 1 : count < 6 ? 2 : count < 9 ? 3 : 4,
    };
  });
}

const activityDays = buildActivityDays();

export function profileFixture(locale: SpecimenLocale): UserProfileData {
  return {
    displayName: "Lin",
    handle: "lin.writes",
    bio: pick(
      { zh: "读书、做批注，也写一点代码。", en: "Reading, annotating and writing a little code." },
      locale,
    ),
    googleAccount: { signedIn: true, email: "lin@example.com", displayName: "Lin" },
    stats: {
      joinedAt: "2025-12-01",
      daysTogether: activityDays.length,
      currentStreakDays: activityDays.length - 1 - activityDays.findLastIndex((day) => !day.count),
      conversationCount: activityDays.reduce((n, day) => n + day.count, 0),
      totalTokens: activityDays
        .slice(-90)
        .reduce<number | null>(
          (n, day) => (n === null || day.tokens == null ? null : n + day.tokens),
          0,
        ),
    },
    preferences: {
      language: pick({ zh: "中文", en: "English" }, locale),
      replyStyle: "balanced",
      workingHours: "09:00–17:00",
    },
    activityDays,
  };
}

export function automationFixtures(locale: SpecimenLocale): AutomationRuleSummary[] {
  return [
    {
      id: "digest",
      title: pick({ zh: "周末阅读回顾", en: "Weekend reading recap" }, locale),
      kind: "rule",
      responsibleBotId: "mira",
      responsibleBotName: "Mira",
      scheduleSummary: pick({ zh: "周日 20:00", en: "Sun 20:00" }, locale),
      enabled: true,
      lastRunStatus: "succeeded",
    },
    {
      id: "notes",
      title: pick({ zh: "整理新批注", en: "Collect new annotations" }, locale),
      kind: "rule",
      responsibleBotId: "mira",
      responsibleBotName: "Mira",
      scheduleSummary: pick({ zh: "每天 18:00", en: "Daily 18:00" }, locale),
      enabled: true,
      lastRunStatus: "never",
    },
    {
      id: "snapshot",
      title: pick({ zh: "备份笔记", en: "Back up notes" }, locale),
      kind: "rule",
      responsibleBotId: null,
      scheduleSummary: pick({ zh: "每天 23:00", en: "Daily 23:00" }, locale),
      enabled: true,
      lastRunStatus: "succeeded",
    },
    {
      id: "releases",
      title: pick({ zh: "版本发布", en: "Release notes" }, locale),
      kind: "subscription",
      responsibleBotId: null,
      scheduleSummary: pick({ zh: "发布时", en: "On release" }, locale),
      enabled: false,
      lastRunStatus: "skipped",
    },
  ];
}

export function pendingFixtures(locale: SpecimenLocale): InboxPendingItem[] {
  return [
    {
      id: "notes",
      kind: "approval",
      summary: pick(
        { zh: "允许 Mira 整理新批注？", en: "Allow Mira to collect new annotations?" },
        locale,
      ),
      sourceLabel: PROJECTS[0]!.name,
      timestampLabel: "09:28",
    },
    {
      id: "sync",
      kind: "decision",
      summary: pick({ zh: "保留两份离线批注？", en: "Keep both offline annotations?" }, locale),
      sourceLabel: PROJECTS[1]!.name,
      timestampLabel: "09:32",
    },
  ];
}

export const STORAGE = { databaseMB: 46, logsMB: 2 };
