import type { UsagePeriodBudgetSettings } from "@exodus/contracts/execution";
import type { EnvironmentId, Revision } from "@exodus/contracts/protocol/identity";
import type { ReactNode } from "react";

import type {
  CustomExodusTheme,
  CustomExodusThemeOverrides,
  ExodusThemePalette,
} from "~/appearance/themeEngine";
import type { BackupSettingsActions } from "./sections/BackupSettingsSection";
import { SETTINGS_NAVIGATION } from "./navigation/settingsNavigation";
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

export { SETTINGS_NAVIGATION };

type SettingsSectionDescriptor = (typeof SETTINGS_NAVIGATION)[number]["sections"][number];
type SectionWithRows = Extract<SettingsSectionDescriptor, { rows: readonly unknown[] }>;
export type SettingsRowId = SectionWithRows["rows"][number]["id"];
export type SettingsSectionId = SettingsSectionDescriptor["id"];
export type SettingsRowNavigation = {
  readonly section: SettingsSectionId;
  readonly row: SettingsRowId;
};
export type SettingsNavSectionId = SettingsSectionId;

export const SETTINGS_SECTIONS = SETTINGS_NAVIGATION.flatMap<SettingsSectionDescriptor>(
  ({ sections }) => sections,
);
export const SETTINGS_SECTION_IDS = SETTINGS_SECTIONS.map(({ id }) => id);
export const SETTINGS_NAV_SECTION_IDS = SETTINGS_SECTION_IDS;

const SETTINGS_SECTION_SET: ReadonlySet<string> = new Set(SETTINGS_SECTION_IDS);

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return SETTINGS_SECTION_SET.has(value);
}

export type SettingsSurfaceStatus = "ready" | "loading" | "empty" | "error";

export type ReasoningEffortLevel = "low" | "medium" | "high" | "xhigh";

export type ReplyStylePreference = "concise" | "balanced" | "detailed";

export type ActivityLevel = 0 | 1 | 2 | 3 | 4;

export type ActivityHeatmapMode = "daily" | "weekly";

export type RuntimeHealthStatus = "healthy" | "degraded" | "offline";

export type HostConnectionStatus = "online" | "starting" | "offline";

export type SendShortcutPreference = "enter" | "mod-enter-multiline" | "mod-enter";
export type FollowUpBehaviorPreference = "steer" | "queue";
export type ToolCallVisibilityPreference = "showAll" | "hideSuccessful" | "hideAll" | "zen";
export type NotificationModePreference =
  | "off"
  | "notifications"
  | "sound"
  | "notifications-and-sound";
export type QuitConfirmationPreference = "direct" | "hold" | "double-click";
export type ChatWidthPreference = "comfortable" | "wide" | "full";
export type TimestampFormatPreference = "locale" | "12-hour" | "24-hour";
export type DiffLayoutPreference = "stacked" | "split";
export type DiffColorSchemePreference = "red-green" | "blue-orange";
export type IdleCompactionPreference = "onReturn" | "beforeCacheExpires" | "off";
export type BackgroundActivityProfilePreference = "balanced" | "performance" | "battery-saver";
export type VoiceShortcutModePreference = "auto" | "hold" | "toggle";
export type ThreadEnvModePreference = "local" | "worktree" | "inherit";
export type UsageWindowDays = 7 | 30 | 90;
export type UsageCompletenessState = "complete" | "partial" | "unknown" | "unavailable";

export interface GeneralSettingsData {
  readonly sendShortcut: SendShortcutPreference;
  readonly followUpBehavior: FollowUpBehaviorPreference;
  readonly toolCallVisibility: ToolCallVisibilityPreference;
  readonly promptSuggestionsEnabled: boolean;
  readonly notificationMode: NotificationModePreference;
  readonly inAppNotificationsEnabled: boolean;
  readonly confirmQuit: QuitConfirmationPreference;
  readonly confirmTerminalClose: boolean;
  readonly keepAwakeWhileAgentsWork: boolean;
  readonly isDesktop?: boolean | undefined;
}

export interface GoogleAccountState {
  readonly signedIn: boolean;
  readonly email?: string | null;
  readonly displayName?: string | null;
  readonly photoUrl?: string | null;
  readonly source?: "clerk" | "local" | undefined;
}

export interface PersonalStats {
  readonly joinedAt: string | null;
  readonly daysTogether: number | null;
  readonly currentStreakDays: number | null;
  readonly conversationCount: number | null;
  /** Strictly `null` when unknown; never coerced to `0`. */
  readonly totalTokens: number | null;
  /** Honest reporting window label for `totalTokens` (defaults to `Tokens (90d)`). */
  readonly tokensWindowLabel?: string | undefined;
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
  readonly chatWidth?: ChatWidthPreference | undefined;
  readonly timestampFormat?: TimestampFormatPreference | undefined;
  readonly mathRenderingEnabled?: boolean | undefined;
  readonly fontSizeCode?: number | undefined;
  readonly fontSizeTerminal?: number | undefined;
  readonly wordWrap?: boolean | undefined;
  readonly diffLayout?: DiffLayoutPreference | undefined;
  readonly diffColorScheme?: DiffColorSchemePreference | undefined;
  readonly diffIgnoreWhitespace?: boolean | undefined;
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
  readonly onChangeAppearancePreference?:
    | ((patch: Partial<AppearanceSettingsData>) => void)
    | undefined;
  readonly locale?: "zh" | "en";
  readonly onLocaleChange?: (locale: "zh" | "en") => void;
  readonly effortDisplay?: "label" | "dots";
  readonly onEffortDisplayChange?: (mode: "label" | "dots") => void;
}

export interface PiRuntimeInfo {
  readonly version: string;
  readonly status: RuntimeHealthStatus;
  readonly detail?: string;
  readonly sourceLabel?: string | undefined;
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
  readonly fallbackModelId?: string | null | undefined;
  readonly reasoningEffort: ReasoningEffortLevel;
  readonly idleCompaction?: IdleCompactionPreference | undefined;
  readonly enableProviderUpdateChecks?: boolean | undefined;
}

export interface SpaceSummaryItem {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly viewCount: number;
}

export type ViewCapabilityCategory =
  | "code-files"
  | "source-control"
  | "runtime"
  | "engineering"
  | "preview"
  | "workflow"
  | "reading";

export type ViewCapabilityIconId =
  | "git"
  | "diff"
  | "pr"
  | "issue"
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
  readonly comingSoon?: boolean | undefined;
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

export interface ProjectBotGrantItem {
  readonly botId: string;
  readonly botName: string;
  readonly granted: boolean;
}

export interface AuthorizedProjectItem {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly scopeLabel?: string;
  readonly activeGrantCount?: number;
  readonly botGrants?: ReadonlyArray<ProjectBotGrantItem> | undefined;
}

export interface WorktreeDefaultsData {
  readonly worktreesDirectory: string;
  readonly worktreeCleanupEnabled: boolean;
  readonly worktreeCleanupAfterDays: number;
  readonly defaultAutoPull: boolean;
  readonly defaultThreadEnvMode: ThreadEnvModePreference;
}

export interface ProjectsSettingsData {
  readonly folders: ReadonlyArray<AuthorizedProjectItem>;
  readonly worktreeDefaults?: WorktreeDefaultsData | undefined;
}

export interface UsageBreakdownRow {
  readonly id: string;
  readonly label: string;
  readonly detail?: string | undefined;
  /** Null withholds an unknown or partial total. A measured zero stays `0`. */
  readonly tokens: number | null;
  readonly costUsd: number | null;
  readonly records: number | null;
  readonly completeness?: UsageCompletenessState | undefined;
  readonly workerAttempt?: boolean | undefined;
}

export interface UsageTrendPoint {
  readonly id: string;
  readonly label: string;
  readonly tokens: number | null;
  readonly costUsd: number | null;
}

export type UsageQuotaStatus = "measured" | "unknown" | "unavailable" | "zero-cap";

export interface UsageProviderQuota {
  readonly id: string;
  readonly label: string;
  /** Null unless `status` is `measured`. A measured `0` is real usage, not a missing probe. */
  readonly usedPercent: number | null;
  readonly status: UsageQuotaStatus;
  readonly detail?: string | undefined;
}

export interface UsagePricingState {
  readonly status: "fresh" | "cached" | "unavailable" | "unknown";
  readonly source: string | null;
  readonly fetchedAt: string | null;
  /** Null when rates were not measured. A fresh catalog with zero models stays `0`. */
  readonly knownModels: number | null;
}

export interface UsagePeriodDraft {
  readonly maxCostUnits: string;
  readonly maxTokens: string;
  readonly enforcement: "hard" | "soft";
}

export interface UsagePeriodSetDraft {
  readonly day: UsagePeriodDraft;
  readonly week: UsagePeriodDraft;
  readonly month: UsagePeriodDraft;
}

export interface UsageBotBudgetDraft {
  readonly botId: string;
  readonly label: string;
  readonly periods: UsagePeriodSetDraft;
}

export interface AutomationCeilingDraft {
  readonly grantId: string;
  readonly label: string;
  readonly windowMs: number;
  readonly maxCostUnits: string;
  /** Server ceiling this row last followed. A difference means the user edited it. */
  readonly baseline: string;
  /** Revision from when this row last followed the server. An edit keeps it. */
  readonly revision: Revision;
}

/** A stop reported by the server. `measured` stays null so an unknown cost is never shown as zero. */
export interface UsageBudgetReminder {
  readonly id: string;
  readonly scope: "global" | "bot" | "automation";
  readonly period: "day" | "week" | "month" | "sliding";
  readonly limit: "cost" | "tokens";
  readonly kind: "unknown" | "exceeded";
  readonly ceiling: number | null;
  readonly measured: null;
  readonly detail?: string | undefined;
}

export type AutomationCeilingSave = "saved" | "stale" | "conflict" | "failed";

export interface UsageBudgetEditor {
  /** Host and the last read budget snapshot. A catalog change does not use this key. */
  readonly savedKey: string;
  /** Current host Bot ids and names. Row merges follow this, not `savedKey`. */
  readonly catalogKey?: string | undefined;
  /** Active Automation grants. An unedited ceiling follows the server; an edit keeps its revision. */
  readonly grantsKey?: string | undefined;
  /** False until this host's settings snapshot has been read. Unread is not an empty budget. */
  readonly settingsRead?: boolean | undefined;
  readonly global: UsagePeriodSetDraft;
  readonly bots: readonly UsageBotBudgetDraft[];
  readonly automations: readonly AutomationCeilingDraft[];
  readonly reminders: readonly UsageBudgetReminder[];
  readonly canSave: boolean;
  readonly onSavePeriods?: ((value: UsagePeriodBudgetSettings) => void) | undefined;
  readonly onSaveAutomationCeiling?:
    | ((
        grantId: string,
        maxCostUnits: number | null,
        revision: Revision,
      ) => Promise<AutomationCeilingSave>)
    | undefined;
}

export type UsageAttributionStatus = "idle" | "loading" | "ready" | "unavailable";

export interface UsageSettingsData {
  readonly windowDays: UsageWindowDays;
  readonly completeness: UsageCompletenessState;
  /** Strictly `null` when unknown or partial; never coerced to `0`. */
  readonly totalTokens: number | null;
  readonly estimatedCostUsd: number | null;
  readonly totalRecords: number | null;
  readonly totalSessions: number | null;
  readonly byModel: ReadonlyArray<UsageBreakdownRow>;
  readonly byProvider: ReadonlyArray<UsageBreakdownRow>;
  readonly byBot: ReadonlyArray<UsageBreakdownRow>;
  readonly byRun: ReadonlyArray<UsageBreakdownRow>;
  readonly byAttempt: ReadonlyArray<UsageBreakdownRow>;
  readonly trend: ReadonlyArray<UsageTrendPoint>;
  readonly providerQuotas: ReadonlyArray<UsageProviderQuota>;
  readonly pricing: UsagePricingState;
  readonly botAttributionAvailable: boolean;
  readonly attributionStatus: UsageAttributionStatus;
  readonly isLoading?: boolean | undefined;
  readonly budgets?: UsageBudgetEditor | undefined;
}

export interface PairedDeviceItem {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly lastSeen?: string;
  readonly current?: boolean;
}

export interface SpeechSettingsPatch {
  readonly speechEnabled?: boolean | undefined;
  readonly speechLanguage?: string | undefined;
  readonly voiceMicrophone?: string | undefined;
  readonly voiceShortcutMode?: VoiceShortcutModePreference | undefined;
  readonly speechModelId?: string | undefined;
  readonly speechAcceleration?: "auto" | "cpu" | undefined;
  readonly speechRemoveFillerWords?: boolean | undefined;
  readonly speechCustomWords?: ReadonlyArray<string> | undefined;
  readonly speechTranslateToEnglish?: boolean | undefined;
  readonly speechCorrectionWord?: string | undefined;
  readonly speechPostProcessingPrompt?:
    | {
        readonly mode: "default" | "custom";
        readonly customInstructions: string;
      }
    | undefined;
}

export interface SettingsKeybindingRow {
  readonly id: string;
  readonly command: string;
  readonly key: string;
  readonly when?: string;
  readonly source: "default" | "custom";
}

export interface SettingsKeybindingTarget {
  readonly key: string;
  readonly command: string;
  readonly when?: string;
}

export interface SettingsConnectDevice {
  readonly id: string;
  readonly label: string;
}

export interface DevicesSettingsData {
  readonly hostName: string;
  readonly hostAddress: string;
  readonly hostStatus: HostConnectionStatus;
  readonly serverVersion?: string | null | undefined;
  readonly pairedDevices: ReadonlyArray<PairedDeviceItem>;
  readonly canPairClient?: boolean | undefined;
  readonly requireConnectDeviceApproval?: boolean | undefined;
  readonly backgroundActivityProfile?: BackgroundActivityProfilePreference | undefined;
  readonly speechEnabled: boolean;
  readonly speechLanguage?: string;
  readonly voiceMicrophone?: string | undefined;
  readonly voiceShortcutMode?: VoiceShortcutModePreference | undefined;
  readonly speechModelId?: string | undefined;
  readonly speechAcceleration?: string | undefined;
  readonly speechRemoveFillerWords?: boolean | undefined;
  readonly speechCustomWords?: ReadonlyArray<string> | undefined;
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
  readonly reclaimableSizeLabel?: string | null | undefined;
  readonly canReclaimDatabase?: boolean | undefined;
  readonly cacheSizeLabel: string;
  readonly logsSizeLabel: string;
  readonly logsDirectoryPath?: string | null | undefined;
  readonly appDisplayName?: string | undefined;
  readonly appVersion?: string | undefined;
  readonly serverVersion?: string | null | undefined;
  readonly telemetryMetrics?: ReadonlyArray<StorageMetricRow> | undefined;
  readonly extraMetrics?: ReadonlyArray<StorageMetricRow>;
  readonly diagnosticsSummaryText?: string | undefined;
}

export interface SettingsSurfaceProps extends AppearanceSectionProps {
  readonly activeSection?: SettingsNavSectionId;
  readonly rowNavigation?: SettingsRowNavigation | undefined;
  readonly defaultSection?: SettingsNavSectionId;
  readonly onSelectSection?: (section: SettingsSectionId) => void;
  readonly onSelectNavSection?: (section: SettingsNavSectionId) => void;
  readonly onClose?: () => void;
  readonly dialog?: boolean | undefined;
  readonly dialogLabel?: string | undefined;
  readonly status?: SettingsSurfaceStatus;
  readonly errorMessage?: string;
  readonly onRetry?: () => void;
  readonly autosaveStatus?: AutosaveState;
  readonly autosaveError?: string;
  readonly className?: string;
  /** General workspace preferences. */
  readonly general?: GeneralSettingsData | undefined;
  readonly onChangeGeneral?: ((patch: Partial<GeneralSettingsData>) => void) | undefined;
  /** Personal Center data and actions. */
  readonly profile: UserProfileData;
  readonly onUpdateProfile?: (patch: UserProfilePatch) => void;
  readonly onUploadAvatar?: () => void;
  readonly avatarUploading?: boolean | undefined;
  readonly avatarError?: string | null | undefined;
  readonly onSyncGoogleAvatar?: (() => void) | undefined;
  readonly onSignInGoogle?: (() => void) | undefined;
  readonly onSignOutGoogle?: (() => void) | undefined;
  readonly onConfigureGoogleClient?: (() => void) | undefined;
  readonly googleSignInNotice?: string | null | undefined;
  readonly googleSignInPhase?:
    | "idle"
    | "loading"
    | "unavailable"
    | "waiting"
    | "cancelled"
    | "error"
    | undefined;
  readonly googleSignInPending?: boolean | undefined;
  /** Models and Pi runtime data and actions. */
  readonly models: ModelsSettingsData;
  readonly providerDirectory?: ReadonlyArray<UpstreamProviderAuthItem> | undefined;
  readonly providerAuth?: ProviderAuthActions | undefined;
  readonly initialExpandedProviderId?: string | null | undefined;
  readonly onRefreshRuntime?: () => void;
  readonly onConfigureProvider?: (providerId: string) => void;
  readonly onChangeDefaultModel?: (modelId: string) => void;
  readonly onChangeFallbackModel?: (modelId: string | null) => void;
  readonly onChangeReasoningEffort?: (effort: ReasoningEffortLevel) => void;
  readonly onChangeIdleCompaction?: (mode: IdleCompactionPreference) => void;
  readonly onToggleProviderUpdateChecks?: (enabled: boolean) => void;
  readonly onToggleModelVisibility?: (modelId: string, visible: boolean) => void;
  readonly onToggleModelFavorite?: (modelId: string) => void;
  readonly onAddCustomModel?: (providerId: string, slug: string) => void;
  readonly onDeleteCustomModel?: (providerId: string, modelId: string) => void;
  /** Slot for global automations and subscriptions composition. */
  readonly automationsSlot?: ReactNode;
  readonly automationsError?: string | null | undefined;
  readonly onRetryAutomations?: (() => void) | undefined;
  readonly onDismissAutomationsError?: (() => void) | undefined;
  /** Spaces and view capabilities data and actions. */
  readonly spaces: SpacesSettingsData;
  readonly onRestoreDefaultSpaces?: () => void;
  readonly onRenameSpace?: (spaceId: string, name: string) => void;
  readonly onDeleteSpace?: (spaceId: string) => void;
  readonly onToggleViewCapability?: (capabilityId: string, enabled: boolean) => void;
  /** Projects and folder access data and actions. */
  readonly projects: ProjectsSettingsData;
  readonly issueTrackersSlot?: ReactNode;
  readonly onAddProjectFolder?: () => void;
  readonly onToggleProjectBotGrant?: (projectId: string, botId: string, granted: boolean) => void;
  readonly onRevokeProjectFolder?: (projectId: string) => void;
  readonly onDeleteProjectFolder?: (projectId: string) => void;
  readonly onUpdateWorktreeDefaults?: (patch: Partial<WorktreeDefaultsData>) => void;
  /** Usage breakdown data and timeframe controls. */
  readonly usage?: UsageSettingsData | undefined;
  readonly onChangeUsageWindow?: ((days: UsageWindowDays) => void) | undefined;
  readonly onRefreshUsage?: (() => void) | undefined;
  readonly onRefreshUsageRates?: (() => void) | undefined;
  /** On-demand host resource panel. Mounted only by the diagnostics section. */
  readonly hostResourcesSlot?: ReactNode | undefined;
  /** Admission watermark, heavy slots, and disk/GPU readout. */
  readonly admissionSlot?: ReactNode | undefined;
  /** Host, paired clients, and speech data and actions. */
  readonly devices: DevicesSettingsData;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly environmentLabel?: string | undefined;
  readonly deviceHostsSlot?: ReactNode;
  readonly onPairNewClient?: () => void;
  readonly onRevokeDevice?: (deviceId: string) => void;
  readonly onRevokeOtherClients?: () => void;
  readonly connectDevices?: ReadonlyArray<SettingsConnectDevice>;
  readonly onRevokeConnectDevice?: (proofKeyThumbprint: string) => void;
  readonly keybindings?: ReadonlyArray<SettingsKeybindingRow>;
  readonly onUpsertKeybinding?: (
    input: SettingsKeybindingTarget & { readonly replace?: SettingsKeybindingTarget },
  ) => void;
  readonly onRestoreKeybinding?: (input: SettingsKeybindingTarget) => void;
  readonly onToggleConnectDeviceApproval?: (enabled: boolean) => void;
  readonly onChangeBackgroundActivityProfile?: (
    profile: BackgroundActivityProfilePreference,
  ) => void;
  readonly onToggleSpeech?: (enabled: boolean) => void;
  readonly onChangeSpeechSettings?: (patch: SpeechSettingsPatch) => void;
  /** Storage and diagnostics data and actions. */
  readonly diagnostics: DiagnosticsSettingsData;
  readonly backupActions?: BackupSettingsActions | undefined;
  readonly onCopyDiagnostics?: () => void;
  readonly diagnosticsCopied?: boolean | undefined;
  readonly onOpenLogs?: () => void;
  readonly onClearCache?: () => void;
  readonly onReclaimDatabase?: () => void;
  readonly onOpenLicenses?: () => void;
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

export function formatUsdAmount(costUsd: number | null | undefined): string {
  if (costUsd === null || costUsd === undefined || !Number.isFinite(costUsd) || costUsd < 0) {
    return UNKNOWN_METRIC;
  }
  if (costUsd === 0) return "$0.00";
  if (costUsd < 0.01) return "<$0.01";
  return `$${costUsd.toFixed(2)}`;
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
