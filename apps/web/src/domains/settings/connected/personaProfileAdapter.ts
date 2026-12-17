import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import type {
  AttributedUsageQueryResponse,
  UsageBucket,
  UsageSummary,
} from "@exodus/contracts/execution";
import { enumerateDays } from "@exodus/shared/usageFormat";
import type {
  AttributedUsageSummary,
  UsageCompleteness,
} from "@exodus/shared/exodusUsageAttribution";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import type {
  ActivityHeatmapDay,
  ActivityLevel,
  GoogleAccountState,
  ReplyStylePreference,
  UserProfileData,
  UserProfilePatch,
} from "../settingsTypes";

type ResolvedUsageCompleteness = UsageCompleteness | "unavailable";
type CommunicationPreferences = UserProfileData["preferences"];

export interface UsageProjectionResult {
  readonly totalTokens: number | null;
  readonly completeness: ResolvedUsageCompleteness;
  readonly knownRunCount: number | null;
  readonly partialRunCount: number | null;
  readonly unknownRunCount: number | null;
}

export interface MapProfileInput {
  readonly domainProjection?: DomainProjectionState | null | undefined;
  readonly personaAboutMe?: PersonaDocumentView | null | undefined;
  readonly attributedUsage?: AttributedUsageSummary | null | undefined;
  readonly usageSummary?: UsageSummary | null | undefined;
  readonly usageCompleteness?: UsageCompleteness | undefined;
  readonly googleAccount?: GoogleAccountState | null | undefined;
  readonly activityDays?: ReadonlyArray<ActivityHeatmapDay> | undefined;
  readonly activity?: AttributedUsageQueryResponse | null;
  readonly defaultDisplayName?: string | undefined;
  readonly defaultHandle?: string | undefined;
  readonly defaultLanguage?: string | undefined;
  readonly translate?: MessageResolver | undefined;
  readonly now?: Date | undefined;
}

const DEFAULT_HOURS = "09:00 - 18:00";
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const str = (r: Record<string, unknown>, k: string) =>
  typeof r[k] === "string" ? r[k] : undefined;
const normStyle = (v: unknown): ReplyStylePreference =>
  v === "concise" || v === "balanced" || v === "detailed" ? v : "balanced";

function parseJsonDoc(doc: PersonaDocumentView | null | undefined) {
  const t = (doc?.content ?? "").trim();
  if (!t.startsWith("{")) return null;
  try {
    const p: unknown = JSON.parse(t);
    return isRecord(p) ? p : null;
  } catch {
    return null;
  }
}

type ProfileDefaults = {
  displayName?: string | undefined;
  handle?: string | undefined;
  language?: string | undefined;
};

export function parseAboutMePersonaDocument(
  document: PersonaDocumentView | null | undefined,
  defaults?: ProfileDefaults,
): {
  readonly displayName: string;
  readonly handle: string;
  readonly avatarUrl?: string;
  readonly bio: string;
  readonly preferences: CommunicationPreferences;
  readonly format: "json" | "text" | "empty";
} {
  const [displayName, handle, language] = [
    defaults?.displayName ?? "Personal Workspace",
    defaults?.handle ?? "@local",
    defaults?.language ?? "English",
  ];
  const t = (document?.content ?? "").trim();
  const basePrefs: CommunicationPreferences = {
    language,
    replyStyle: "balanced",
    workingHours: DEFAULT_HOURS,
  };
  if (!t) return { displayName, handle, bio: "", preferences: basePrefs, format: "empty" };
  const parsed = parseJsonDoc(document);
  if (!parsed) return { displayName, handle, bio: t, preferences: basePrefs, format: "text" };
  const pr = isRecord(parsed.preferences) ? parsed.preferences : undefined;
  const avatarUrl = str(parsed, "avatarUrl")?.trim();
  return {
    displayName: str(parsed, "displayName")?.trim() || displayName,
    handle: str(parsed, "handle")?.trim() || handle,
    ...(avatarUrl ? { avatarUrl } : {}),
    bio: str(parsed, "bio") ?? "",
    preferences: {
      language: (pr ? str(pr, "language")?.trim() : undefined) || language,
      replyStyle: normStyle(pr?.replyStyle),
      workingHours: (pr ? str(pr, "workingHours")?.trim() : undefined) || DEFAULT_HOURS,
    },
    format: "json",
  };
}

export function serializeAboutMePersonaDocument(
  currentDocument: PersonaDocumentView | null | undefined,
  patch: UserProfilePatch,
  defaults?: ProfileDefaults,
): string {
  const raw = parseJsonDoc(currentDocument);
  const cur = parseAboutMePersonaDocument(currentDocument, defaults);
  if (raw !== null) {
    const next: Record<string, unknown> = { ...raw };
    if (patch.displayName !== undefined)
      next.displayName = patch.displayName.trim() || cur.displayName;
    if (patch.handle !== undefined) next.handle = patch.handle.trim() || cur.handle;
    if (patch.bio !== undefined) next.bio = patch.bio;
    if (patch.avatarUrl !== undefined) {
      const t = patch.avatarUrl === null ? "" : patch.avatarUrl.trim();
      if (t) next.avatarUrl = t;
      else delete next.avatarUrl;
    }
    if (patch.preferences !== undefined) {
      const rawPrefs = isRecord(raw.preferences) ? raw.preferences : undefined;
      next.preferences = {
        ...rawPrefs,
        ...(patch.preferences.language !== undefined
          ? { language: patch.preferences.language.trim() || cur.preferences.language }
          : {}),
        ...(patch.preferences.replyStyle !== undefined
          ? { replyStyle: patch.preferences.replyStyle }
          : {}),
        ...(patch.preferences.workingHours !== undefined
          ? { workingHours: patch.preferences.workingHours.trim() || cur.preferences.workingHours }
          : {}),
      };
    }
    return JSON.stringify(next, null, 2);
  }
  const next: Record<string, unknown> = {
    displayName: patch.displayName?.trim() || cur.displayName,
    handle: patch.handle?.trim() || cur.handle,
    bio: patch.bio ?? cur.bio,
    preferences: {
      language: patch.preferences?.language?.trim() || cur.preferences.language,
      replyStyle: patch.preferences?.replyStyle ?? cur.preferences.replyStyle,
      workingHours: patch.preferences?.workingHours?.trim() || cur.preferences.workingHours,
    },
  };
  const avatar =
    patch.avatarUrl === undefined
      ? cur.avatarUrl
      : patch.avatarUrl === null
        ? undefined
        : patch.avatarUrl.trim() || undefined;
  if (avatar !== undefined) next.avatarUrl = avatar;
  return JSON.stringify(next, null, 2);
}

// reasoningTokens is a subset of outputTokens and must not be added again.
export const sumUsageBucketTokens = (b: UsageBucket) =>
  b.totals.uncachedInputTokens +
  b.totals.cachedInputTokens +
  b.totals.cacheCreationTokens +
  b.totals.outputTokens;

const usageRes = (
  completeness: ResolvedUsageCompleteness,
  totalTokens: number | null = null,
  attr?: AttributedUsageSummary,
): UsageProjectionResult => ({
  totalTokens,
  completeness,
  knownRunCount: attr?.knownRunCount ?? null,
  partialRunCount: attr?.partialRunCount ?? null,
  unknownRunCount: attr?.unknownRunCount ?? null,
});

/** Resolves total token count with explicit completeness semantics. Unknown/partial stays `null`. */
export function resolveUsageTotalsAndCompleteness(input: {
  readonly attributedUsage?: AttributedUsageSummary | null | undefined;
  readonly usageSummary?: UsageSummary | null | undefined;
  readonly usageCompleteness?: UsageCompleteness | undefined;
}): UsageProjectionResult {
  const { usageCompleteness: exp, attributedUsage: attr, usageSummary: sum } = input;
  const totalFrom = (raw: number, a?: AttributedUsageSummary) => {
    const ok = Number.isFinite(raw) && raw >= 0;
    return usageRes(ok ? "complete" : "unknown", ok ? Math.trunc(raw) : null, a);
  };
  if (attr) {
    if (
      exp === "unknown" ||
      exp === "partial" ||
      attr.completeness !== "complete" ||
      attr.hasUnknownUsage ||
      attr.partialRunCount > 0 ||
      attr.unknownRunCount > 0 ||
      attr.exactTotals === null
    )
      return usageRes(
        exp === "unknown" || attr.completeness === "unknown" ? "unknown" : "partial",
        null,
        attr,
      );
    return totalFrom(attr.exactTotals.inputTokens + attr.exactTotals.outputTokens, attr);
  }
  if (sum) {
    const badSrc = sum.sources.length === 0 || sum.sources.some((s) => s.status !== "ok");
    if (
      exp === "unknown" ||
      exp === "partial" ||
      badSrc ||
      sum.buckets.some((b) => (b.incompleteRecords ?? 0) > 0)
    )
      return usageRes(
        exp === "unknown" || (badSrc && sum.buckets.length === 0) ? "unknown" : "partial",
      );
    return totalFrom(sum.buckets.reduce((t, b) => t + sumUsageBucketTokens(b), 0));
  }
  return usageRes(exp ?? "unavailable");
}

function buildActivityDays(activity: MapProfileInput["activity"]): readonly ActivityHeatmapDay[] {
  if (!activity?.window || !activity.sentByDay) return [];
  const counts = new Map(activity.sentByDay.map(({ day, count }) => [String(day), count]));
  const { activitySinceDay, sinceDay, untilDay } = activity.window;
  return enumerateDays(activitySinceDay ?? sinceDay, untilDay).map((date) => {
    const count = counts.get(date) ?? 0;
    const level: ActivityLevel =
      count === 0 ? 0 : count <= 3 ? 1 : count <= 10 ? 2 : count <= 25 ? 3 : 4;
    return { date, count, level };
  });
}

function streakAndJoined(
  dp: DomainProjectionState | null | undefined,
  days: ReadonlyArray<ActivityHeatmapDay>,
  now: Date,
  timeZone: string,
) {
  const ts: number[] = [];
  for (const item of dp ? [...Object.values(dp.conversations), ...Object.values(dp.bots)] : []) {
    const p = Date.parse(item.createdAt);
    if (Number.isFinite(p)) ts.push(p);
  }
  for (const d of days) {
    if (d.count > 0) {
      const p = Date.parse(`${d.date}T00:00:00Z`);
      if (Number.isFinite(p)) ts.push(p);
    }
  }
  const earliest = ts.length > 0 ? Math.min(...ts) : null;
  const joinedAt = earliest !== null ? new Date(earliest).toISOString().slice(0, 10) : null;
  const daysTogether =
    earliest !== null ? Math.max(1, Math.floor((now.getTime() - earliest) / 86_400_000) + 1) : null;
  if (days.length === 0) return { joinedAt, daysTogether, currentStreakDays: null };
  const active = new Set(days.filter((d) => d.count > 0).map((d) => d.date));
  let streak = 0;
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const cur = new Date(today + "T00:00:00Z");
  while (active.has(cur.toISOString().slice(0, 10))) {
    streak += 1;
    cur.setUTCDate(cur.getUTCDate() - 1);
  }
  return { joinedAt, daysTogether, currentStreakDays: streak };
}

export function mapProfileFromProjection(input: MapProfileInput): {
  readonly profile: UserProfileData;
  readonly usage: UsageProjectionResult;
  readonly revision: PersonaDocumentView["revision"];
} {
  const translate = input.translate ?? m;
  const about = parseAboutMePersonaDocument(input.personaAboutMe, {
    displayName: input.defaultDisplayName,
    handle: input.defaultHandle,
    language: input.defaultLanguage,
  });
  const usage = resolveUsageTotalsAndCompleteness({
    attributedUsage: input.attributedUsage,
    usageSummary: input.usageSummary,
    usageCompleteness: input.usageCompleteness,
  });
  const activityDays = input.activityDays ?? buildActivityDays(input.activity);
  const stats = streakAndJoined(
    input.domainProjection,
    activityDays,
    input.now ?? new Date(),
    input.activity?.window?.timeZone ?? "UTC",
  );
  return {
    profile: {
      displayName: about.displayName,
      handle: about.handle,
      ...(about.avatarUrl ? { avatarUrl: about.avatarUrl } : {}),
      bio: about.bio,
      googleAccount: input.googleAccount ?? { signedIn: false },
      stats: {
        ...stats,
        conversationCount: input.domainProjection
          ? Object.keys(input.domainProjection.conversations).length
          : null,
        totalTokens: usage.totalTokens,
      },
      preferences: about.preferences,
      activityDays,
      activityTotalLabel: !activityDays.length
        ? null
        : translate(
            msg("{count} messages sent", {
              count: activityDays.reduce((total, day) => total + day.count, 0).toLocaleString(),
            }),
          ),
    },
    usage,
    revision: input.personaAboutMe?.revision ?? null,
  };
}
