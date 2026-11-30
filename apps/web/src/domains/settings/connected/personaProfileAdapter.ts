import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import type { UsageBucket, UsageSummary } from "@exodus/contracts/execution";
import type {
  AttributedUsageSummary,
  UsageCompleteness,
} from "@exodus/shared/exodusUsageAttribution";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import type {
  ActivityHeatmapDay,
  ActivityLevel,
  CommunicationPreferences,
  GoogleAccountState,
  ReplyStylePreference,
  UserProfileData,
  UserProfilePatch,
} from "../settingsTypes";

export type ResolvedUsageCompleteness = UsageCompleteness | "unavailable";

export interface UsageProjectionResult {
  readonly totalTokens: number | null;
  readonly completeness: ResolvedUsageCompleteness;
  readonly knownRunCount: number | null;
  readonly partialRunCount: number | null;
  readonly unknownRunCount: number | null;
}

export interface ParsedAboutMeDocument {
  readonly displayName: string;
  readonly handle: string;
  readonly avatarUrl?: string;
  readonly bio: string;
  readonly preferences: CommunicationPreferences;
  readonly format: "json" | "text" | "empty";
}

export interface MapProfileInput {
  readonly domainProjection?: DomainProjectionState | null | undefined;
  readonly personaAboutMe?: PersonaDocumentView | null | undefined;
  readonly attributedUsage?: AttributedUsageSummary | null | undefined;
  readonly usageSummary?: UsageSummary | null | undefined;
  readonly usageCompleteness?: UsageCompleteness | undefined;
  readonly googleAccount?: GoogleAccountState | null | undefined;
  readonly activityDays?: ReadonlyArray<ActivityHeatmapDay> | undefined;
  readonly defaultDisplayName?: string | undefined;
  readonly defaultHandle?: string | undefined;
  readonly defaultLanguage?: string | undefined;
  readonly translate?: MessageResolver | undefined;
  readonly now?: Date | undefined;
}

export interface ProfileProjectionOutput {
  readonly profile: UserProfileData;
  readonly usage: UsageProjectionResult;
  readonly revision: PersonaDocumentView["revision"];
}

const DEFAULT_REPLY_STYLE: ReplyStylePreference = "balanced";
const DEFAULT_WORKING_HOURS = "09:00 - 18:00";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function normalizeReplyStyle(value: unknown): ReplyStylePreference {
  if (value === "concise" || value === "balanced" || value === "detailed") {
    return value;
  }
  return DEFAULT_REPLY_STYLE;
}

export function parseAboutMePersonaDocument(
  document: PersonaDocumentView | null | undefined,
  defaults?: {
    readonly displayName?: string | undefined;
    readonly handle?: string | undefined;
    readonly language?: string | undefined;
  },
): ParsedAboutMeDocument {
  const fallbackDisplayName = defaults?.displayName ?? "Personal Workspace";
  const fallbackHandle = defaults?.handle ?? "@local";
  const fallbackLanguage = defaults?.language ?? "English";
  const trimmed = (document?.content ?? "").trim();

  const defaultPreferences: CommunicationPreferences = {
    language: fallbackLanguage,
    replyStyle: DEFAULT_REPLY_STYLE,
    workingHours: DEFAULT_WORKING_HOURS,
  };

  if (trimmed.length === 0) {
    return {
      displayName: fallbackDisplayName,
      handle: fallbackHandle,
      bio: "",
      preferences: defaultPreferences,
      format: "empty",
    };
  }

  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        const prefsRaw = isRecord(parsed.preferences) ? parsed.preferences : undefined;
        const avatarUrl = readOptionalString(parsed, "avatarUrl")?.trim();
        return {
          displayName: readOptionalString(parsed, "displayName")?.trim() || fallbackDisplayName,
          handle: readOptionalString(parsed, "handle")?.trim() || fallbackHandle,
          ...(avatarUrl ? { avatarUrl } : {}),
          bio: readOptionalString(parsed, "bio") ?? "",
          preferences: {
            language:
              (prefsRaw ? readOptionalString(prefsRaw, "language")?.trim() : undefined) ||
              fallbackLanguage,
            replyStyle: normalizeReplyStyle(prefsRaw?.replyStyle),
            workingHours:
              (prefsRaw ? readOptionalString(prefsRaw, "workingHours")?.trim() : undefined) ||
              DEFAULT_WORKING_HOURS,
          },
          format: "json",
        };
      }
    } catch {
      // Fall back to plain-text bio so existing hand-authored content stays editable.
    }
  }

  return {
    displayName: fallbackDisplayName,
    handle: fallbackHandle,
    bio: trimmed,
    preferences: defaultPreferences,
    format: "text",
  };
}

function parseRawAboutMeJsonObject(
  document: PersonaDocumentView | null | undefined,
): Record<string, unknown> | null {
  const trimmed = (document?.content ?? "").trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function serializeAboutMePersonaDocument(
  currentDocument: PersonaDocumentView | null | undefined,
  patch: UserProfilePatch,
  defaults?: {
    readonly displayName?: string | undefined;
    readonly handle?: string | undefined;
    readonly language?: string | undefined;
  },
): string {
  const rawRecord = parseRawAboutMeJsonObject(currentDocument);
  const current = parseAboutMePersonaDocument(currentDocument, defaults);

  if (rawRecord !== null) {
    const nextRecord: Record<string, unknown> = { ...rawRecord };
    if (patch.displayName !== undefined) {
      nextRecord.displayName = patch.displayName.trim() || current.displayName;
    }
    if (patch.handle !== undefined) {
      nextRecord.handle = patch.handle.trim() || current.handle;
    }
    if (patch.bio !== undefined) {
      nextRecord.bio = patch.bio;
    }
    if (patch.avatarUrl !== undefined) {
      const trimmedAvatar = patch.avatarUrl === null ? "" : patch.avatarUrl.trim();
      if (trimmedAvatar.length > 0) {
        nextRecord.avatarUrl = trimmedAvatar;
      } else {
        delete nextRecord.avatarUrl;
      }
    }
    if (patch.preferences !== undefined) {
      const rawPreferences = isRecord(rawRecord.preferences) ? rawRecord.preferences : undefined;
      const nextPreferences: Record<string, unknown> = { ...rawPreferences };
      if (patch.preferences.language !== undefined) {
        nextPreferences.language =
          patch.preferences.language.trim() || current.preferences.language;
      }
      if (patch.preferences.replyStyle !== undefined) {
        nextPreferences.replyStyle = patch.preferences.replyStyle;
      }
      if (patch.preferences.workingHours !== undefined) {
        nextPreferences.workingHours =
          patch.preferences.workingHours.trim() || current.preferences.workingHours;
      }
      nextRecord.preferences = nextPreferences;
    }
    return JSON.stringify(nextRecord, null, 2);
  }

  const nextPreferences: CommunicationPreferences = {
    language: patch.preferences?.language?.trim() || current.preferences.language,
    replyStyle: patch.preferences?.replyStyle ?? current.preferences.replyStyle,
    workingHours: patch.preferences?.workingHours?.trim() || current.preferences.workingHours,
  };
  const nextAvatarUrl =
    patch.avatarUrl === undefined
      ? current.avatarUrl
      : patch.avatarUrl === null
        ? undefined
        : patch.avatarUrl.trim() || undefined;
  const nextRecord: Record<string, unknown> = {
    displayName: patch.displayName?.trim() || current.displayName,
    handle: patch.handle?.trim() || current.handle,
    bio: patch.bio ?? current.bio,
    preferences: nextPreferences,
  };
  if (nextAvatarUrl !== undefined) {
    nextRecord.avatarUrl = nextAvatarUrl;
  }
  return JSON.stringify(nextRecord, null, 2);
}

function sumUsageBucketTokens(bucket: UsageBucket): number {
  // reasoningTokens is a subset of outputTokens and must not be added again.
  return (
    bucket.totals.uncachedInputTokens +
    bucket.totals.cachedInputTokens +
    bucket.totals.cacheCreationTokens +
    bucket.totals.outputTokens
  );
}

/**
 * Resolves total token count alongside explicit completeness semantics.
 * Any unknown, partial, or missing usage state resolves strictly to `null`, never `0`.
 */
export function resolveUsageTotalsAndCompleteness(input: {
  readonly attributedUsage?: AttributedUsageSummary | null | undefined;
  readonly usageSummary?: UsageSummary | null | undefined;
  readonly usageCompleteness?: UsageCompleteness | undefined;
}): UsageProjectionResult {
  const explicitCompleteness = input.usageCompleteness;
  const attributed = input.attributedUsage;

  if (attributed !== undefined && attributed !== null) {
    if (
      explicitCompleteness === "unknown" ||
      explicitCompleteness === "partial" ||
      attributed.completeness !== "complete" ||
      attributed.hasUnknownUsage ||
      attributed.partialRunCount > 0 ||
      attributed.unknownRunCount > 0 ||
      attributed.exactTotals === null
    ) {
      return {
        totalTokens: null,
        completeness:
          explicitCompleteness === "unknown" || attributed.completeness === "unknown"
            ? "unknown"
            : "partial",
        knownRunCount: attributed.knownRunCount,
        partialRunCount: attributed.partialRunCount,
        unknownRunCount: attributed.unknownRunCount,
      };
    }

    const total = attributed.exactTotals.inputTokens + attributed.exactTotals.outputTokens;
    const validComplete = Number.isFinite(total) && total >= 0;
    return {
      totalTokens: validComplete ? Math.trunc(total) : null,
      completeness: validComplete ? "complete" : "unknown",
      knownRunCount: attributed.knownRunCount,
      partialRunCount: attributed.partialRunCount,
      unknownRunCount: attributed.unknownRunCount,
    };
  }

  const summary = input.usageSummary;
  if (summary !== undefined && summary !== null) {
    const hasNonOkSource =
      summary.sources.length === 0 || summary.sources.some((source) => source.status !== "ok");
    const hasIncompleteBucket = summary.buckets.some(
      (bucket) => (bucket.incompleteRecords ?? 0) > 0,
    );
    if (
      explicitCompleteness === "unknown" ||
      explicitCompleteness === "partial" ||
      hasNonOkSource ||
      hasIncompleteBucket
    ) {
      const derivedCompleteness: ResolvedUsageCompleteness =
        explicitCompleteness === "unknown" || (hasNonOkSource && summary.buckets.length === 0)
          ? "unknown"
          : "partial";
      return {
        totalTokens: null,
        completeness: derivedCompleteness,
        knownRunCount: null,
        partialRunCount: null,
        unknownRunCount: null,
      };
    }

    const summedTokens = summary.buckets.reduce(
      (total, bucket) => total + sumUsageBucketTokens(bucket),
      0,
    );
    const validComplete = Number.isFinite(summedTokens) && summedTokens >= 0;
    return {
      totalTokens: validComplete ? Math.trunc(summedTokens) : null,
      completeness: validComplete ? "complete" : "unknown",
      knownRunCount: null,
      partialRunCount: null,
      unknownRunCount: null,
    };
  }

  return {
    totalTokens: null,
    completeness: explicitCompleteness ?? "unavailable",
    knownRunCount: null,
    partialRunCount: null,
    unknownRunCount: null,
  };
}

function toActivityLevel(tokens: number): ActivityLevel {
  if (tokens <= 0) return 0;
  if (tokens < 5_000) return 1;
  if (tokens < 25_000) return 2;
  if (tokens < 100_000) return 3;
  return 4;
}

function buildActivityDaysFromSummary(
  usageSummary: UsageSummary | null | undefined,
  usageIncomplete: boolean,
): ReadonlyArray<ActivityHeatmapDay> {
  if (!usageSummary) return [];
  const byDay = new Map<string, { turns: number; tokens: number; incomplete: boolean }>();
  for (const bucket of usageSummary.buckets) {
    const dayKey = bucket.day;
    const bucketTokens = sumUsageBucketTokens(bucket);
    const existing = byDay.get(dayKey);
    const bucketIncomplete = usageIncomplete || (bucket.incompleteRecords ?? 0) > 0;
    if (existing) {
      existing.turns += bucket.records;
      existing.tokens += bucketTokens;
      existing.incomplete = existing.incomplete || bucketIncomplete;
    } else {
      byDay.set(dayKey, {
        turns: bucket.records,
        tokens: bucketTokens,
        incomplete: bucketIncomplete,
      });
    }
  }
  return Array.from(byDay.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, entry]) => ({
      date,
      count: entry.turns,
      tokens: entry.incomplete ? null : entry.tokens,
      level: toActivityLevel(entry.tokens),
    }));
}

function computeStreakAndJoined(
  domainProjection: DomainProjectionState | null | undefined,
  activityDays: ReadonlyArray<ActivityHeatmapDay>,
  now: Date,
): {
  readonly joinedAt: string | null;
  readonly daysTogether: number | null;
  readonly currentStreakDays: number | null;
} {
  const timestamps: number[] = [];
  if (domainProjection) {
    for (const conversation of Object.values(domainProjection.conversations)) {
      const parsed = Date.parse(conversation.createdAt);
      if (Number.isFinite(parsed)) timestamps.push(parsed);
    }
    for (const bot of Object.values(domainProjection.bots)) {
      const parsed = Date.parse(bot.createdAt);
      if (Number.isFinite(parsed)) timestamps.push(parsed);
    }
  }
  for (const day of activityDays) {
    if (day.count > 0) {
      const parsed = Date.parse(`${day.date}T00:00:00Z`);
      if (Number.isFinite(parsed)) timestamps.push(parsed);
    }
  }

  let joinedAt: string | null = null;
  let daysTogether: number | null = null;
  if (timestamps.length > 0) {
    const earliest = Math.min(...timestamps);
    joinedAt = new Date(earliest).toISOString().slice(0, 10);
    daysTogether = Math.max(1, Math.floor((now.getTime() - earliest) / 86_400_000) + 1);
  }

  if (activityDays.length === 0) {
    return { joinedAt, daysTogether, currentStreakDays: null };
  }

  const activeDateSet = new Set(activityDays.filter((day) => day.count > 0).map((day) => day.date));
  let streak = 0;
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  while (activeDateSet.has(cursor.toISOString().slice(0, 10))) {
    streak += 1;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }

  return { joinedAt, daysTogether, currentStreakDays: streak };
}

export function mapProfileFromProjection(input: MapProfileInput): ProfileProjectionOutput {
  const translate = input.translate ?? m;
  const parsedAboutMe = parseAboutMePersonaDocument(input.personaAboutMe, {
    displayName: input.defaultDisplayName,
    handle: input.defaultHandle,
    language: input.defaultLanguage,
  });

  const usage = resolveUsageTotalsAndCompleteness({
    attributedUsage: input.attributedUsage,
    usageSummary: input.usageSummary,
    usageCompleteness: input.usageCompleteness,
  });

  const activityDays =
    input.activityDays ??
    buildActivityDaysFromSummary(input.usageSummary, usage.completeness !== "complete");
  const { joinedAt, daysTogether, currentStreakDays } = computeStreakAndJoined(
    input.domainProjection,
    activityDays,
    input.now ?? new Date(),
  );

  const conversationCount = input.domainProjection
    ? Object.keys(input.domainProjection.conversations).length
    : null;

  return {
    profile: {
      displayName: parsedAboutMe.displayName,
      handle: parsedAboutMe.handle,
      ...(parsedAboutMe.avatarUrl ? { avatarUrl: parsedAboutMe.avatarUrl } : {}),
      bio: parsedAboutMe.bio,
      googleAccount: input.googleAccount ?? { signedIn: false },
      stats: {
        joinedAt,
        daysTogether,
        currentStreakDays,
        conversationCount,
        totalTokens: usage.totalTokens,
      },
      preferences: parsedAboutMe.preferences,
      activityDays,
      activityTotalLabel:
        usage.totalTokens === null
          ? null
          : translate(msg("{count} tokens", { count: usage.totalTokens.toLocaleString() })),
    },
    usage,
    revision: input.personaAboutMe?.revision ?? null,
  };
}
