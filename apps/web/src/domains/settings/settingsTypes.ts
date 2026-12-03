import type { ReactNode } from "react";

import type {
  CustomExodusTheme,
  CustomExodusThemeOverrides,
  ExodusThemePalette,
} from "~/appearance/themeEngine";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import { EXODUS_THEME_IDS, type ExodusThemeId, type TypographyScale } from "~/ui/theme";
import type {
  ProviderAuthActions,
  ProviderConnectionStatus,
  ProviderModelEntry,
  UpstreamProviderAuthItem,
} from "./providers/providerAuthModel";

export type {
  CustomExodusTheme,
  CustomExodusThemeOverrides,
  ExodusThemePalette,
  ProviderConnectionStatus,
  ProviderModelEntry,
  TypographyScale,
};

export const SETTINGS_SECTION_IDS = [
  "profile",
  "appearance",
  "models",
  "automations",
  "spaces",
  "projects",
  "devices",
  "diagnostics",
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number];

export type SettingsSurfaceStatus = "ready" | "loading" | "empty" | "error";

export type ReasoningEffortLevel = "low" | "medium" | "high" | "xhigh";

export type ReplyStylePreference = "concise" | "balanced" | "detailed";

export type ActivityLevel = 0 | 1 | 2 | 3 | 4;

export type ActivityHeatmapMode = "daily" | "weekly";

export type RuntimeHealthStatus = "healthy" | "degraded" | "offline";

export type HostConnectionStatus = "online" | "starting" | "offline";

export interface GoogleAccountState {
  readonly signedIn: boolean;
  readonly email?: string | null;
  readonly displayName?: string | null;
  readonly photoUrl?: string | null;
}

export interface PersonalStats {
  readonly joinedAt: string | null;
  readonly daysTogether: number | null;
  readonly currentStreakDays: number | null;
  readonly conversationCount: number | null;
  /** Strictly `null` when unknown; never coerced to `0`. */
  readonly totalTokens: number | null;
}

export interface CommunicationPreferences {
  readonly language: string;
  readonly replyStyle: ReplyStylePreference;
  readonly workingHours: string;
}

export interface ActivityHeatmapDay {
  /** ISO calendar date (`YYYY-MM-DD`). */
  readonly date: string;
  readonly level: ActivityLevel;
  readonly count: number;
  readonly tokens?: number | null;
}

export interface ActivityHeatmapWeek {
  readonly index: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly level: ActivityLevel;
  readonly totalCount: number;
  readonly totalTokens: number | null;
  readonly days: ReadonlyArray<ActivityHeatmapDay>;
}

export interface ActivityMonthMarker {
  readonly columnIndex: number;
  readonly monthIndex: number;
  readonly year: number;
}

export interface UserProfileData {
  readonly displayName: string;
  readonly handle: string;
  readonly avatarUrl?: string | null;
  readonly bio: string;
  readonly googleAccount: GoogleAccountState;
  readonly stats: PersonalStats;
  readonly preferences: CommunicationPreferences;
  readonly activityDays: ReadonlyArray<ActivityHeatmapDay>;
  readonly activityTotalLabel?: string | null;
}

export interface UserProfilePatch {
  readonly displayName?: string;
  readonly handle?: string;
  readonly bio?: string;
  readonly avatarUrl?: string | null;
  readonly preferences?: Partial<CommunicationPreferences>;
}

export interface AppearanceSettingsData {
  readonly theme: ExodusThemeId;
  readonly typographyScale: TypographyScale;
  readonly reducedMotion: boolean;
}

export interface AppearanceSectionProps {
  readonly appearance: AppearanceSettingsData;
  readonly onChangeTheme?: ((theme: ExodusThemeId) => void) | undefined;
  readonly customThemes?: ReadonlyArray<CustomExodusTheme>;
  readonly activeCustomThemeId?: string | null;
  readonly onSelectCustomTheme?: (themeId: string | null) => void;
  readonly onSaveCustomTheme?: (theme: CustomExodusTheme) => void;
  readonly onDeleteCustomTheme?: (themeId: string) => void;
  readonly onChangeTypographyScale?: (scale: TypographyScale) => void;
  readonly onToggleReducedMotion?: (reducedMotion: boolean) => void;
  readonly locale?: "zh" | "en";
  readonly onLocaleChange?: (locale: "zh" | "en") => void;
  readonly effortDisplay?: "label" | "dots";
  readonly onEffortDisplayChange?: (mode: "label" | "dots") => void;
}

export interface PiRuntimeInfo {
  readonly version: string;
  readonly status: RuntimeHealthStatus;
  readonly detail?: string;
}

export interface ModelProviderItem {
  readonly id: string;
  readonly name: string;
  readonly status: ProviderConnectionStatus;
  readonly modelCount: number | null;
  readonly accountLabel?: string;
  readonly authKindLabel?: string;
  readonly models?: ReadonlyArray<ProviderModelEntry>;
}

export type ProviderSettingsItem = ModelProviderItem;

export interface ModelOption {
  readonly id: string;
  readonly label: string;
  readonly providerName: string;
}

export interface ModelsSettingsData {
  readonly runtime: PiRuntimeInfo;
  readonly providers: ReadonlyArray<ModelProviderItem>;
  readonly providerDirectory?: ReadonlyArray<UpstreamProviderAuthItem> | undefined;
  readonly availableModels: ReadonlyArray<ModelOption>;
  readonly defaultModelId: string;
  readonly reasoningEffort: ReasoningEffortLevel;
}

export interface SpaceSummaryItem {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly viewCount: number;
}

export type ViewCapabilityCategory = "engineering" | "preview" | "workflow" | "reading";

export type ViewCapabilityIconId =
  | "git"
  | "terminal"
  | "browser"
  | "device"
  | "files"
  | "workflow"
  | "search";

export interface ViewCapabilityToggle {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly enabled: boolean;
  readonly disableable?: boolean | undefined;
  readonly category?: ViewCapabilityCategory;
  readonly icon?: ViewCapabilityIconId;
  readonly versionLabel?: string;
  readonly builtIn?: boolean;
}

export type ViewCapabilityItem = ViewCapabilityToggle;

export interface SpacesSettingsData {
  readonly spaces: ReadonlyArray<SpaceSummaryItem>;
  readonly viewCapabilities: ReadonlyArray<ViewCapabilityToggle>;
}

export interface AuthorizedProjectItem {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly scopeLabel?: string;
  readonly activeGrantCount?: number;
}

export interface ProjectsSettingsData {
  readonly folders: ReadonlyArray<AuthorizedProjectItem>;
}

export interface PairedDeviceItem {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly lastSeen?: string;
  readonly current?: boolean;
}

export interface DevicesSettingsData {
  readonly hostName: string;
  readonly hostAddress: string;
  readonly hostStatus: HostConnectionStatus;
  readonly pairedDevices: ReadonlyArray<PairedDeviceItem>;
  readonly speechEnabled: boolean;
  readonly speechLanguage?: string;
}

export interface StorageMetricRow {
  readonly id: string;
  readonly label: string;
  readonly sizeLabel: string;
  readonly detail?: string;
}

export interface DiagnosticsSettingsData {
  readonly sqlitePath: string;
  readonly sqliteSizeLabel: string;
  readonly cacheSizeLabel: string;
  readonly logsSizeLabel: string;
  readonly extraMetrics?: ReadonlyArray<StorageMetricRow>;
}

export interface SettingsSurfaceProps extends AppearanceSectionProps {
  readonly activeSection?: SettingsSectionId;
  readonly defaultSection?: SettingsSectionId;
  readonly onSelectSection?: (section: SettingsSectionId) => void;
  readonly onClose?: () => void;
  readonly dialog?: boolean | undefined;
  readonly dialogLabel?: string | undefined;
  readonly status?: SettingsSurfaceStatus;
  readonly errorMessage?: string;
  readonly onRetry?: () => void;
  readonly autosaveStatus?: AutosaveState;
  readonly autosaveError?: string;
  readonly className?: string;
  /** Personal Center data and actions. */
  readonly profile: UserProfileData;
  readonly onUpdateProfile?: (patch: UserProfilePatch) => void;
  readonly onUploadAvatar?: () => void;
  readonly onSyncGoogleAvatar?: () => void;
  readonly onSignInGoogle?: () => void;
  readonly onSignOutGoogle?: () => void;
  /** Models and Pi runtime data and actions. */
  readonly models: ModelsSettingsData;
  readonly providerDirectory?: ReadonlyArray<UpstreamProviderAuthItem> | undefined;
  readonly providerAuth?: ProviderAuthActions | undefined;
  readonly initialExpandedProviderId?: string | null | undefined;
  readonly onRefreshRuntime?: () => void;
  readonly onConfigureProvider?: (providerId: string) => void;
  readonly onChangeDefaultModel?: (modelId: string) => void;
  readonly onChangeReasoningEffort?: (effort: ReasoningEffortLevel) => void;
  readonly onToggleModelVisibility?: (modelId: string, visible: boolean) => void;
  readonly onToggleModelFavorite?: (modelId: string) => void;
  readonly onAddCustomModel?: (providerId: string, slug: string) => void;
  /** Slot for global automations and subscriptions composition. */
  readonly automationsSlot?: ReactNode;
  /** Spaces and view capabilities data and actions. */
  readonly spaces: SpacesSettingsData;
  readonly onRestoreDefaultSpaces?: () => void;
  readonly onDeleteSpace?: (spaceId: string) => void;
  readonly onToggleViewCapability?: (capabilityId: string, enabled: boolean) => void;
  /** Projects and folder access data and actions. */
  readonly projects: ProjectsSettingsData;
  readonly onAddProjectFolder?: () => void;
  readonly onRevokeProjectFolder?: (projectId: string) => void;
  /** Host, paired clients, and speech data and actions. */
  readonly devices: DevicesSettingsData;
  readonly onRevokeDevice?: (deviceId: string) => void;
  readonly onToggleSpeech?: (enabled: boolean) => void;
  /** Storage and diagnostics data and actions. */
  readonly diagnostics: DiagnosticsSettingsData;
  readonly onCopyDiagnostics?: () => void;
  readonly onOpenLogs?: () => void;
  readonly onClearCache?: () => void;
}

// oxlint-disable-next-line exodus/no-em-dash-copy -- numeric unknown-metric placeholder, never prose
export const UNKNOWN_METRIC = "—";

export const SETTINGS_THEME_IDS: ReadonlyArray<ExodusThemeId> = EXODUS_THEME_IDS;

export function formatTokenCount(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens < 0) {
    return UNKNOWN_METRIC;
  }
  if (tokens < 1_000) return `${Math.round(tokens)}`;
  if (tokens < 1_000_000) {
    const value = tokens / 1_000;
    return `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))}K`;
  }
  if (tokens < 1_000_000_000) {
    const value = tokens / 1_000_000;
    return `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))}M`;
  }
  const value = tokens / 1_000_000_000;
  return `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))}B`;
}

export function formatCountValue(count: number | null | undefined): string {
  if (count === null || count === undefined || !Number.isFinite(count) || count < 0) {
    return UNKNOWN_METRIC;
  }
  return Math.round(count).toLocaleString("en-US");
}

export function resolveInitials(displayName: string, fallback = "U"): string {
  const trimmed = displayName.trim();
  if (!trimmed) return fallback;
  const parts = trimmed.split(/\s+/u).filter(Boolean);
  if (parts.length >= 2) {
    const first = Array.from(parts[0] ?? "")[0] ?? "";
    const second = Array.from(parts[1] ?? "")[0] ?? "";
    return `${first}${second}`.toUpperCase();
  }
  const chars = Array.from(trimmed);
  return chars.slice(0, Math.min(2, chars.length)).join("").toUpperCase();
}

export function formatHandle(handle: string): string {
  const trimmed = handle.trim().replace(/^@+/u, "");
  return trimmed ? `@${trimmed}` : "";
}

function parseIsoCalendarDate(isoDate: string): { year: number; monthIndex: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(isoDate);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (!Number.isInteger(year) || monthIndex < 0 || monthIndex > 11) return null;
  return { year, monthIndex };
}

function resolveWeeklyLevel(totalCount: number, peakWeekCount: number): ActivityLevel {
  if (totalCount <= 0 || peakWeekCount <= 0) return 0;
  const ratio = totalCount / peakWeekCount;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.78) return 3;
  return 4;
}

const DAY_MS = 86_400_000;

export function heatmapDayOffset(date: string, firstDate: string): number {
  return (Date.parse(date) - Date.parse(firstDate)) / DAY_MS;
}

export function buildHeatmapWeeks(
  days: ReadonlyArray<ActivityHeatmapDay>,
): ReadonlyArray<ActivityHeatmapWeek> {
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const first = ordered[0];
  if (!first) return [];
  // Preserve the reporting window's first day. Missing dates leave gaps in that window.
  const buckets = new Map<number, ActivityHeatmapDay[]>();
  for (const day of ordered) {
    const index = Math.floor(heatmapDayOffset(day.date, first.date) / 7);
    const bucket = buckets.get(index);
    if (bucket) bucket.push(day);
    else buckets.set(index, [day]);
  }
  const weeks = Array.from(buckets, ([index, entries]) => {
    const totalTokens = entries.reduce<number | null>(
      (sum, day) =>
        sum !== null &&
        typeof day.tokens === "number" &&
        Number.isFinite(day.tokens) &&
        day.tokens >= 0
          ? sum + day.tokens
          : null,
      0,
    );
    return {
      index,
      days: entries,
      startDate: entries[0]!.date,
      endDate: entries[entries.length - 1]!.date,
      totalCount: entries.reduce((sum, day) => sum + Math.max(0, day.count), 0),
      totalTokens,
    };
  });
  const peak = weeks.reduce((max, week) => Math.max(max, week.totalCount), 0);
  return weeks.map((week) => ({ ...week, level: resolveWeeklyLevel(week.totalCount, peak) }));
}

export function buildHeatmapMonthMarkers(
  weeks: ReadonlyArray<ActivityHeatmapWeek>,
): ReadonlyArray<ActivityMonthMarker> {
  const markers: ActivityMonthMarker[] = [];
  let lastMonthKey = "";
  let lastColumnIndex = -4;

  for (const week of weeks) {
    const anchor = week.days[0]?.date;
    if (!anchor) continue;
    const parsed = parseIsoCalendarDate(anchor);
    if (!parsed) continue;
    const monthKey = `${parsed.year}-${parsed.monthIndex}`;
    if (monthKey === lastMonthKey) continue;
    if (week.index - lastColumnIndex < 3) continue;
    lastMonthKey = monthKey;
    lastColumnIndex = week.index;
    markers.push({
      columnIndex: week.index,
      monthIndex: parsed.monthIndex,
      year: parsed.year,
    });
  }
  return markers;
}
