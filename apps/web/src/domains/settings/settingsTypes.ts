import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type GoogleProfile,
  type ServerSettings,
  type ServerSettingsPatch,
  type WorktreeCleanupRules,
} from "@exodus/contracts/host";
import { resolveWorktreeCleanup } from "@exodus/shared/projectSettings";
import type { PairingLinkItem } from "./connected/controllers/pairing";
import type { DeskPalette } from "~/appearance/deskPalette";
import type {
  ProviderOptionChoice,
  UsagePeriodBudgetSettings,
  UsagePeriodSet,
  UsageWindowBudget,
} from "@exodus/contracts/execution";
import type { ServerConfig } from "@exodus/contracts/host";
import type { EnvironmentId, ProjectId, Revision } from "@exodus/contracts/protocol/identity";
import type { ReactNode } from "react";
import type { NavigationSlotLayout, SpaceLayout } from "~/space/spaceLayout";
import type { SpaceStore } from "~/space/spaceStore";

import type {
  CustomExodusTheme,
  CustomExodusThemeOverrides,
  ExodusThemePalette,
} from "~/appearance/themeEngine";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import type { ExodusThemeId, TypographyScale } from "~/ui/theme";
import type {
  SettingsNavSectionId,
  SettingsRowNavigation,
  SettingsSectionId,
} from "./navigation/settingsNavigation";
import type {
  ProviderAuthActions,
  ProviderConnectionStatus,
  ProviderModelEntry,
  ProviderModelTarget,
  UpstreamProviderAuthItem,
} from "./providers/providerAuthModel";
import type { BackupSettingsActions } from "./sections/storage/backupActions";
import type { UsagePreferences } from "./fields/usagePreferences";

export type {
  CustomExodusTheme,
  CustomExodusThemeOverrides,
  ExodusThemePalette,
  ProviderConnectionStatus,
  ProviderModelEntry,
  TypographyScale,
};
export {
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_IDS,
  type SettingsSectionId,
  type SettingsNavSectionId,
  type SettingsRowId,
  type SettingsRowNavigation,
} from "./navigation/settingsNavigation";
export { SETTINGS_SECTION_ICONS } from "./navigation/settingsSectionIcons";

export type ModelPreferenceSlot = "textGenerationModelSelection" | "fallbackModelSelection";
export type ReplyStylePreference = "concise" | "balanced" | "detailed";
export type ActivityLevel = 0 | 1 | 2 | 3 | 4;
export type ActivityHeatmapMode = "daily" | "weekly" | "cumulative";
export const DEFAULT_GENERAL: GeneralSettingsData = {
  sendShortcut: "enter",
  followUpBehavior: "steer",
  workLocationDisplay: DEFAULT_CLIENT_SETTINGS.workLocationDisplay,
  toolCallVisibility: "showAll",
  responseStreamingMode: "paragraph",
  notificationMode: "off",
  inAppNotificationsEnabled: false,
  confirmQuit: "hold",
  confirmTerminalClose: true,
  keepAwakeWhileAgentsWork: true,
};
export type RuntimeHealthStatus = "healthy" | "degraded" | "offline";
export type HostConnectionStatus = "online" | "starting" | "offline";
export type BackgroundActivityProfilePreference = "balanced" | "performance" | "battery-saver";
export type VoiceShortcutModePreference = "auto" | "hold" | "toggle";
export type UsageWindowDays = 7 | 30 | 90;
type UsageCompletenessState = "complete" | "partial" | "unknown" | "unavailable";

export interface GeneralSettingsData {
  readonly hostAccess?: "pending" | "readOnly" | "editable";
  readonly sendShortcut: "enter" | "mod-enter-multiline" | "mod-enter";
  readonly followUpBehavior: "steer" | "queue";
  readonly workLocationDisplay: ClientSettings["workLocationDisplay"];
  readonly toolCallVisibility: "showAll" | "hideSuccessful" | "hideAll" | "zen";
  readonly responseStreamingMode: "paragraph" | "turn";
  readonly notificationMode: "off" | "notifications" | "sound" | "notifications-and-sound";
  readonly inAppNotificationsEnabled: boolean;
  readonly notificationQuietHours?: ClientSettings["notificationQuietHours"];
  readonly confirmQuit: "direct" | "hold" | "double-click";
  readonly confirmTerminalClose: boolean;
  readonly keepAwakeWhileAgentsWork: boolean;
  readonly isDesktop?: boolean | undefined;
}

export interface GoogleAccountState {
  readonly linkState?: GoogleProfile["linkState"];
  readonly signedIn: boolean;
  readonly email?: string | null;
  readonly displayName?: string | null;
  readonly photoUrl?: string | null;
  readonly source?: "local" | undefined;
}

export interface ActivityHeatmapDay {
  readonly date: string;
  readonly level: ActivityLevel;
  readonly count: number;
}

export interface ActivityHeatmapWeek {
  readonly index: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly level: ActivityLevel;
  readonly totalCount: number;
  readonly days: ReadonlyArray<ActivityHeatmapDay>;
}

export interface UserProfileData {
  readonly displayName: string;
  readonly handle: string;
  readonly avatarUrl?: string | null;
  readonly bio: string;
  readonly googleAccount: GoogleAccountState;
  readonly stats: {
    readonly joinedAt: string | null;
    readonly daysTogether: number | null;
    readonly currentStreakDays: number | null;
    readonly conversationCount: number | null;
    readonly totalTokens: number | null;
    readonly tokensWindowLabel?: string | undefined;
  };
  readonly preferences: {
    readonly language: string;
    readonly replyStyle: ReplyStylePreference;
    readonly workingHours: string;
  };
  readonly activityDays: ReadonlyArray<ActivityHeatmapDay>;
  readonly activityTotalLabel?: string | null;
}

export interface UserProfilePatch {
  readonly displayName?: string;
  readonly handle?: string;
  readonly bio?: string;
  readonly avatarUrl?: string | null;
  readonly preferences?: Partial<UserProfileData["preferences"]>;
}

export interface AppearanceSettingsData {
  readonly theme: ExodusThemeId;
  readonly typographyScale: TypographyScale;
  readonly reducedMotion: boolean;
  readonly chatWidth?: "comfortable" | "wide" | "full" | undefined;
  readonly timestampFormat?: "locale" | "12-hour" | "24-hour" | undefined;
  readonly mathRenderingEnabled?: boolean | undefined;
  readonly fontFamilySans?: string | undefined;
  readonly fontFamilyCode?: string | undefined;
  readonly readingWeight?: "regular" | "medium" | undefined;
  readonly readingSpacing?: "standard" | "compact" | "relaxed" | undefined;
  readonly fontSizeInterface?: number | undefined;
  readonly fontSizeCode?: number | undefined;
  readonly fontSizeTerminal?: number | undefined;
  readonly wordWrap?: boolean | undefined;
  readonly diffLayout?: "stacked" | "split" | undefined;
  readonly diffColorScheme?: "red-green" | "blue-orange" | undefined;
  readonly diffIgnoreWhitespace?: boolean | undefined;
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

export interface ModelOption extends ProviderModelTarget {
  readonly thinkingChoices?: readonly ProviderOptionChoice[];
  readonly label: string;
  readonly providerName: string;
}

export interface ModelsSettingsData {
  readonly hostPending?: boolean;
  readonly runtime: {
    readonly version: string;
    readonly status: RuntimeHealthStatus;
    readonly detail?: string;
    readonly sourceLabel?: string | undefined;
  };
  readonly providers: ReadonlyArray<ModelProviderItem>;
  readonly providerDirectory?: ReadonlyArray<UpstreamProviderAuthItem> | undefined;
  readonly availableModels: ReadonlyArray<ModelOption>;
  readonly defaultModelId: string;
  readonly defaultInstanceId?: ProviderModelTarget["instanceId"];
  readonly fallbackInstanceId?: ProviderModelTarget["instanceId"];
  readonly fallbackModelId?: string | null | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly fallbackReasoningEffort?: string | undefined;
  readonly idleCompaction?: "onReturn" | "beforeCacheExpires" | "off" | undefined;
  readonly enableProviderUpdateChecks?: boolean | undefined;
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

export interface SpacesSettingsData {
  readonly spaces: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly isDefault: boolean;
    readonly isActive?: boolean;
    readonly viewNames?: readonly string[];
    readonly layout?: SpaceLayout;
    readonly viewCount: number;
  }>;
  readonly hostBundle?:
    | {
        readonly label: string;
        readonly version: string;
        readonly apps: NonNullable<ServerConfig["bundledApps"]>;
      }
    | undefined;
}

export interface ProjectPreferences {
  readonly projectId: ProjectId;
  readonly reply: "inherit" | ServerSettings["responseStreamingMode"];
  readonly hostReply: ServerSettings["responseStreamingMode"];
  readonly cleanup: "inherit" | "storage" | "off" | "custom";
  readonly hostCleanup: WorktreeDefaults["cleanupMode"];
  readonly rules: WorktreeCleanupRules;
}

export interface AuthorizedProjectItem {
  readonly preferences?: ProjectPreferences;
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly scopeLabel?: string;
  readonly activeGrantCount?: number;
  readonly botGrants?:
    | ReadonlyArray<{
        readonly botId: string;
        readonly botName: string;
        readonly access: "read" | "work" | null;
        readonly pending?: readonly { readonly id: string; readonly label: string }[];
      }>
    | undefined;
}

type WorktreeField =
  | "worktreesDirectory"
  | "defaultAutoPull"
  | "newWorktreesStartFromOrigin"
  | "worktreeSubmodules"
  | "defaultThreadEnvMode";

export type WorktreeDefaultsPatch = Pick<ServerSettingsPatch, WorktreeField | "worktreeCleanup">;
export type WorktreeDefaults = Pick<ServerSettings, WorktreeField> & {
  readonly cleanupMode: NonNullable<ServerSettings["worktreeCleanup"]>["mode"] | "inherit";
  readonly cleanupRules: WorktreeCleanupRules;
};

export function worktreeDefaultsFromHost(settings: ServerSettings): WorktreeDefaults {
  return {
    worktreesDirectory: settings.worktreesDirectory,
    defaultAutoPull: settings.defaultAutoPull,
    newWorktreesStartFromOrigin: settings.newWorktreesStartFromOrigin,
    worktreeSubmodules: settings.worktreeSubmodules,
    defaultThreadEnvMode: settings.defaultThreadEnvMode,
    cleanupMode: settings.worktreeCleanup?.mode ?? "inherit",
    cleanupRules: resolveWorktreeCleanup(settings, null),
  };
}

export interface ProjectsSettingsData {
  readonly folders: ReadonlyArray<AuthorizedProjectItem>;
  readonly worktreeDefaults?: WorktreeDefaults | undefined;
}

export interface UsageBreakdownRow {
  readonly id: string;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  readonly records: number | null;
  readonly completeness?: UsageCompletenessState | undefined;
  readonly workerAttempt?: boolean | undefined;
}

export interface UsageProviderQuota {
  readonly account?: { readonly id: string; readonly name: string; readonly period: string };
  readonly balance?: { readonly currency: "USD" | "CNY"; readonly amount: number };
  readonly id: string;
  readonly label: string;
  readonly usedPercent: number | null;
  readonly resetsAt?: string;
  readonly checkedAt?: string;
  readonly status:
    | "measured"
    | "unknown"
    | "unavailable"
    | "zero-cap"
    | "no-cap"
    | "unsupported"
    | "not-queried";
  readonly modelIds?: ReadonlyArray<string> | undefined;
  readonly detail?: string | undefined;
}

export interface UsagePeriodDraft {
  readonly maxCostUnits: string;
  readonly maxTokens: string;
  readonly enforcement: "hard" | "soft";
}

export type UsagePeriodSetDraft = Readonly<Record<"day" | "week" | "month", UsagePeriodDraft>>;
const EMPTY_WIN: UsagePeriodDraft = { maxCostUnits: "", maxTokens: "", enforcement: "soft" };
const winDraft = (w: UsageWindowBudget | null | undefined): UsagePeriodDraft =>
  w
    ? {
        maxCostUnits: w.maxCostUnits === null ? "" : String(w.maxCostUnits),
        maxTokens: w.maxTokens === null ? "" : String(w.maxTokens),
        enforcement: w.enforcement,
      }
    : EMPTY_WIN;
export const periodSetDraft = (set: UsagePeriodSet | null | undefined): UsagePeriodSetDraft => ({
  day: winDraft(set?.day),
  week: winDraft(set?.week),
  month: winDraft(set?.month),
});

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
  readonly baseline: string;
  readonly revision: Revision;
}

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
  readonly savedKey: string;
  readonly catalogKey?: string | undefined;
  readonly grantsKey?: string | undefined;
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

export interface UsageSettingsData {
  readonly botDetails?: ReadonlyMap<
    string,
    {
      readonly avatar: string | null;
      readonly name: string;
      readonly messages?: number;
      readonly channels: readonly UsageBreakdownRow[];
      readonly daily?: readonly { readonly day: string; readonly tokens: number | null }[];
    }
  >;
  readonly preferences?: UsagePreferences | null;
  readonly windowDays: UsageWindowDays;
  readonly completeness: UsageCompletenessState;
  readonly totalTokens: number | null;
  readonly estimatedCostUsd: number | null;
  readonly totalRecords: number | null;
  readonly totalSessions: number | null;
  readonly tokenParts?: Readonly<Record<"input" | "cached" | "cacheWrite" | "output", number>>;
  readonly byModel: ReadonlyArray<UsageBreakdownRow>;
  readonly byProvider: ReadonlyArray<UsageBreakdownRow>;
  readonly byBot: ReadonlyArray<UsageBreakdownRow>;
  readonly byRun: ReadonlyArray<UsageBreakdownRow>;
  readonly byAttempt: ReadonlyArray<UsageBreakdownRow>;
  readonly trend: ReadonlyArray<Pick<UsageBreakdownRow, "id" | "label" | "tokens" | "costUsd">>;
  readonly providerQuotas: ReadonlyArray<UsageProviderQuota>;
  readonly checkingProviderQuotas?: boolean | undefined;
  readonly pricing: {
    readonly status: "fresh" | "cached" | "unavailable" | "unknown";
    readonly source: string | null;
    readonly fetchedAt: string | null;
    readonly knownModels: number | null;
  };
  readonly botAttributionAvailable: boolean;
  readonly attributionStatus: "idle" | "loading" | "ready" | "unavailable";
  readonly isLoading?: boolean | undefined;
  readonly budgets?: UsageBudgetEditor | undefined;
}

export interface PairedDeviceItem {
  readonly permissions?: readonly string[] | undefined;
  readonly expiresAt?: string;
  readonly connected?: boolean;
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
  readonly speechCustomWords?: ClientSettings["speechCustomWords"] | undefined;
  readonly speechTranslateToEnglish?: boolean | undefined;
  readonly speechCorrectionWord?: string | undefined;
  readonly speechPostProcessingPrompt?:
    | { readonly mode: "default" | "custom"; readonly customInstructions: string }
    | undefined;
}

export interface SettingsKeybindingRow {
  readonly id: string;
  readonly command: string;
  readonly key: string;
  readonly when?: string;
  readonly source: "default" | "custom";
}

export interface DevicesSettingsData {
  readonly hostName: string;
  readonly hostAddress: string;
  readonly hostStatus: HostConnectionStatus;
  readonly serverVersion?: string | null | undefined;
  readonly pairedDevices: ReadonlyArray<PairedDeviceItem> | null;
  readonly pairingLinks?: readonly PairingLinkItem[];
  readonly canPairClient?: boolean | undefined;
  readonly canRevoke?: boolean | undefined;
  readonly requireConnectDeviceApproval?: boolean | undefined;
  readonly gitFetch?: { readonly intervalMs: number; readonly presetMs: number };
  readonly backgroundActivityProfile?: BackgroundActivityProfilePreference | undefined;
  readonly speechEnabled: boolean;
  readonly speechLanguage?: string;
  readonly voiceMicrophone?: string | undefined;
  readonly voiceShortcutMode?: VoiceShortcutModePreference | undefined;
  readonly speechModelId?: string | undefined;
  readonly speechAcceleration?: string | undefined;
  readonly speechRemoveFillerWords?: boolean | undefined;
  readonly speechCustomWords?: ClientSettings["speechCustomWords"] | undefined;
}

type StorageMetricRow = {
  readonly id: string;
  readonly label: string;
  readonly sizeLabel: string;
  readonly detail?: string;
};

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

type KeybindingTarget = { readonly key: string; readonly command: string; readonly when?: string };

export interface SettingsSurfaceProps {
  readonly extensionLibrary?:
    | {
        title: string;
        content: ReactNode;
        initiallySelected?: boolean;
      }
    | undefined;
  readonly sectionExample?: ReactNode;
  readonly locale?: "zh" | "en" | undefined;
  readonly onLocaleChange?: ((locale: "zh" | "en") => void) | undefined;
  readonly general?: GeneralSettingsData | undefined;
  readonly onChangeGeneral?: ((patch: Partial<GeneralSettingsData>) => void) | undefined;
  readonly appearance: AppearanceSettingsData;
  readonly onChangeTheme?: ((theme: ExodusThemeId) => void) | undefined;
  readonly customThemes?: ReadonlyArray<CustomExodusTheme> | undefined;
  readonly activeCustomThemeId?: string | null | undefined;
  readonly onSelectCustomTheme?: ((themeId: string | null) => void) | undefined;
  readonly onSaveCustomTheme?: ((theme: CustomExodusTheme) => void) | undefined;
  readonly onDeleteCustomTheme?: ((themeId: string) => void) | undefined;
  readonly onChangeTypographyScale?: ((scale: TypographyScale) => void) | undefined;
  readonly deskPalette?: DeskPalette | undefined;
  readonly appearanceSlot?: ReactNode;
  readonly onToggleReducedMotion?: ((reducedMotion: boolean) => void) | undefined;
  readonly onChangeAppearancePreference?:
    | ((patch: Partial<AppearanceSettingsData>) => void)
    | undefined;
  readonly effortDisplay?: "label" | "dots" | undefined;
  readonly onEffortDisplayChange?: ((mode: "label" | "dots") => void) | undefined;
  readonly profile: UserProfileData;
  readonly autosaveStatus?: AutosaveState | undefined;
  readonly autosaveError?: string | undefined;
  readonly defaultEditing?: boolean | undefined;
  readonly defaultHeatmapMode?: ActivityHeatmapMode | undefined;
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
    | "configure"
    | "idle"
    | "loading"
    | "unavailable"
    | "waiting"
    | "cancelled"
    | "error"
    | undefined;
  readonly googleSignInPending?: boolean | undefined;
  readonly models: ModelsSettingsData;
  readonly providerDirectory?: ReadonlyArray<UpstreamProviderAuthItem> | undefined;
  readonly providerAuth?: ProviderAuthActions | undefined;
  readonly initialExpandedProviderId?: string | null | undefined;
  readonly onRefreshRuntime?: () => void;
  readonly onConfigureProvider?: (providerId: string) => void;
  readonly onChangeDefaultModel?: (target: ProviderModelTarget) => void;
  readonly onChangeFallbackModel?: (target: ProviderModelTarget | null) => void;
  readonly onChangeReasoningEffort?: (
    slot: ModelPreferenceSlot,
    target: ProviderModelTarget,
    effort: string | null,
  ) => void;
  readonly onChangeIdleCompaction?: (
    mode: NonNullable<ModelsSettingsData["idleCompaction"]>,
  ) => void;
  readonly onToggleProviderUpdateChecks?: (enabled: boolean) => void;
  readonly onToggleModelVisibility?: (target: ProviderModelTarget, visible: boolean) => void;
  readonly onToggleModelFavorite?: (target: ProviderModelTarget) => void;
  readonly onAddCustomModel?: (providerId: string, slug: string) => void;
  readonly onDeleteCustomModel?: (providerId: string, modelId: string) => void;
  readonly spaces: SpacesSettingsData;
  readonly spaceNavigation?: {
    readonly sections: NavigationSlotLayout["sections"];
    readonly syncPending: boolean;
    readonly edit: SpaceStore["editNavigation"];
  };
  readonly onRestoreDefaultSpaces?: () => void;
  readonly onRenameSpace?: (spaceId: string, name: string) => void;
  readonly onDeleteSpace?: (spaceId: string) => void;
  readonly onManageViews?: (() => void) | undefined;
  readonly onMoveSpace?: (spaceId: string, direction: -1 | 1) => void;
  readonly projects: ProjectsSettingsData;
  readonly partnerFilesSlot?: ReactNode;
  readonly onAddProjectFolder?: () => void;
  readonly onToggleProjectBotGrant?: (
    projectId: string,
    botId: string,
    access: "read" | "work" | null,
    pendingId?: string,
  ) => void;
  readonly onRevokeProjectFolder?: (projectId: string) => void;
  readonly onDeleteProjectFolder?: (projectId: string) => void;
  readonly onUpdateProjectPreference?:
    | ((edit: NonNullable<ServerSettingsPatch["setProjectPreference"]>) => void)
    | undefined;
  readonly onUpdateWorktreeDefaults?: ((patch: WorktreeDefaultsPatch) => void) | undefined;
  readonly usage?: UsageSettingsData | undefined;
  readonly onChangeUsageWindow?: ((days: UsageWindowDays) => void) | undefined;
  readonly onRefreshUsage?: (() => void) | undefined;
  readonly onRefreshProviderQuotas?: (() => void) | undefined;
  readonly onRefreshUsageRates?: (() => void) | undefined;
  readonly devices: DevicesSettingsData;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly environmentLabel?: string | undefined;
  readonly deviceHostsSlot?: ReactNode;
  readonly onPairNewClient?: () => void;
  readonly onRevokeDevice?: (deviceId: string) => void;
  readonly onRevokePairingLink?: (id: string) => void;
  readonly onRevokeOtherClients?: () => void;
  readonly connectDevices?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly onRevokeConnectDevice?: (proofKeyThumbprint: string) => void;
  readonly keybindings?: ReadonlyArray<SettingsKeybindingRow>;
  readonly onUpsertKeybinding?: (
    input: KeybindingTarget & { readonly replace?: KeybindingTarget },
  ) => void;
  readonly onRestoreKeybinding?: (input: KeybindingTarget) => void;
  readonly onToggleConnectDeviceApproval?: (enabled: boolean) => void;
  readonly onChangeAutomaticGitFetch?: (intervalMs: number) => void;
  readonly onChangeBackgroundActivityProfile?: (
    profile: BackgroundActivityProfilePreference,
  ) => void;
  readonly onToggleSpeech?: (enabled: boolean) => void;
  readonly onChangeSpeechSettings?: (patch: SpeechSettingsPatch) => void;
  readonly diagnostics: DiagnosticsSettingsData;
  readonly backupActions?: BackupSettingsActions | undefined;
  readonly hostResourcesSlot?: ReactNode | undefined;
  readonly admissionSlot?: ReactNode | undefined;
  readonly onCopyDiagnostics?: () => void;
  readonly diagnosticsCopied?: boolean | undefined;
  readonly onOpenLogs?: () => void;
  readonly onReclaimDatabase?: () => void;
  readonly onOpenLicenses?: () => void;
  readonly activeSection?: SettingsNavSectionId | undefined;
  readonly rowNavigation?: SettingsRowNavigation | undefined;
  readonly defaultSection?: SettingsNavSectionId | undefined;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
  readonly onSelectNavSection?: ((section: SettingsNavSectionId) => void) | undefined;
  readonly onClose?: () => void;
  readonly dialog?: boolean | undefined;
  readonly dialogLabel?: string | undefined;
  readonly status?: "ready" | "loading" | "empty" | "error";
  readonly errorMessage?: string;
  readonly onRetry?: () => void;
  readonly className?: string;
  readonly automationsSlot?: ReactNode;
  readonly sourceAlertsSlot?: ReactNode;
  readonly renderLocalMonitoring?: ((openHostDiagnostics: () => void) => ReactNode) | undefined;
  readonly automationsError?: string | null | undefined;
  readonly onRetryAutomations?: (() => void) | undefined;
  readonly onDismissAutomationsError?: (() => void) | undefined;
  readonly issueTrackersSlot?: ReactNode;
}

// oxlint-disable-next-line exodus/no-em-dash-copy -- numeric unknown-metric placeholder, never prose
export const UNKNOWN_METRIC = "—";

export const formatTokenCount = (tokens: number | null | undefined): string => {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens < 0)
    return UNKNOWN_METRIC;
  const [unit, suffix] =
    tokens >= 1_000_000_000
      ? [1_000_000_000, "B"]
      : tokens >= 1_000_000
        ? [1_000_000, "M"]
        : tokens >= 1_000
          ? [1_000, "K"]
          : [1, ""];
  if (unit === 1) return `${Math.round(tokens)}`;
  const v = tokens / unit;
  return `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))}${suffix}`;
};

export const formatCountValue = (count: number | null | undefined): string =>
  count === null || count === undefined || !Number.isFinite(count) || count < 0
    ? UNKNOWN_METRIC
    : Math.round(count).toLocaleString("en-US");

export function resolveInitials(displayName: string, fallback = "U"): string {
  const t = displayName.trim();
  if (!t) return fallback;
  const p = t.split(/\s+/u).filter(Boolean);
  return (
    p.length >= 2
      ? `${Array.from(p[0]!)[0] ?? ""}${Array.from(p[1]!)[0] ?? ""}`
      : Array.from(t).slice(0, 2).join("")
  ).toUpperCase();
}

export const formatHandle = (handle: string) => {
  const t = handle.trim().replace(/^@+/u, "");
  return t ? `@${t}` : "";
};

export function buildHeatmapWeeks(
  days: ReadonlyArray<ActivityHeatmapDay>,
): ReadonlyArray<ActivityHeatmapWeek> {
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const first = ordered[0];
  if (!first) return [];
  const start = new Date(first.date);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const buckets = new Map<number, ActivityHeatmapDay[]>();
  for (const day of ordered) {
    const idx = Math.floor((Date.parse(day.date) - start.getTime()) / 86_400_000 / 7);
    buckets.set(idx, [...(buckets.get(idx) ?? []), day]);
  }
  const weeks = Array.from(buckets, ([index, entries]) => ({
    index,
    days: entries,
    startDate: entries[0]!.date,
    endDate: entries[entries.length - 1]!.date,
    totalCount: entries.reduce((sum, d) => sum + Math.max(0, d.count), 0),
  }));
  const peak = weeks.reduce((max, w) => Math.max(max, w.totalCount), 0);
  return weeks.map((w) => {
    const r = peak > 0 ? w.totalCount / peak : 0;
    const level: ActivityLevel =
      w.totalCount <= 0 || peak <= 0 ? 0 : r <= 0.25 ? 1 : r <= 0.5 ? 2 : r <= 0.78 ? 3 : 4;
    return { ...w, level };
  });
}

export function buildHeatmapMonthMarkers(weeks: ReadonlyArray<ActivityHeatmapWeek>) {
  const markers: Array<{ columnIndex: number; monthIndex: number; year: number }> = [];
  let lastKey = "";
  let lastCol = -4;
  for (const w of weeks) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(w.days[0]?.date ?? "");
    const year = m ? Number(m[1]) : NaN;
    const monthIndex = m ? Number(m[2]) - 1 : -1;
    const key = `${year}-${monthIndex}`;
    if (
      !Number.isInteger(year) ||
      monthIndex < 0 ||
      monthIndex > 11 ||
      key === lastKey ||
      w.index - lastCol < 3
    )
      continue;
    lastKey = key;
    lastCol = w.index;
    markers.push({ columnIndex: w.index, monthIndex, year });
  }
  return markers;
}
