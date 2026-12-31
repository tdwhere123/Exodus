import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  AttributedUsageQueryResponse,
  UsageBucket,
  UsageSummary,
} from "@exodus/contracts/execution";
import {
  DEFAULT_USER_AVATAR_PRESET,
  DEFAULT_USER_PROFILE,
  type UserProfile,
} from "@exodus/contracts/host";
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
  UserProfileData,
} from "../settingsTypes";

type ResolvedUsageCompleteness = UsageCompleteness | "unavailable";

export interface UsageProjectionResult {
  readonly totalTokens: number | null;
  readonly completeness: ResolvedUsageCompleteness;
  readonly knownRunCount: number | null;
  readonly partialRunCount: number | null;
  readonly unknownRunCount: number | null;
}

export interface MapProfileInput {
  readonly domainProjection?: DomainProjectionState | null | undefined;
  readonly userProfile?: UserProfile | null | undefined;
  readonly attributedUsage?: AttributedUsageSummary | null | undefined;
  readonly usageSummary?: UsageSummary | null | undefined;
  readonly usageCompleteness?: UsageCompleteness | undefined;
  readonly activityDays?: ReadonlyArray<ActivityHeatmapDay> | undefined;
  readonly activity?: AttributedUsageQueryResponse | null;
  readonly defaultDisplayName?: string | undefined;
  readonly defaultHandle?: string | undefined;
  readonly defaultLanguage?: string | undefined;
  readonly translate?: MessageResolver | undefined;
  readonly now?: Date | undefined;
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
} {
  const translate = input.translate ?? m;
  const stored = input.userProfile ?? DEFAULT_USER_PROFILE;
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
      displayName: stored.displayName || input.defaultDisplayName || "Personal Workspace",
      handle: stored.handle || input.defaultHandle || "@local",
      avatarUrl: stored.avatar || DEFAULT_USER_AVATAR_PRESET,
      bio: stored.bio,
      stats: {
        ...stats,
        conversationCount: input.domainProjection
          ? Object.keys(input.domainProjection.conversations).length
          : null,
        totalTokens: usage.totalTokens,
      },
      preferences: {
        language: stored.preferences.language || input.defaultLanguage || "English",
        replyStyle: stored.preferences.replyStyle,
        workingHours: stored.preferences.workingHours,
      },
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
  };
}
