import { type ServerSettingsPatch } from "@exodus/contracts/host";
import type { DeskPalette } from "~/appearance/deskPalette";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ReactNode } from "react";
import type { NavigationSlotLayout } from "~/space/spaceLayout";
import type { SpaceStore } from "~/space/spaceStore";
import type { CustomExodusTheme } from "~/appearance/themeEngine";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import type { ExodusThemeId, TypographyScale } from "~/ui/theme";
import type {
  SettingsNavSectionId,
  SettingsRowNavigation,
  SettingsSectionId,
} from "./navigation/settingsNavigation";
import type {
  ProviderAuthActions,
  ProviderModelTarget,
  UpstreamProviderAuthItem,
} from "./providers/providerAuthModel";
import type { BackupSettingsActions } from "./sections/storage/backupActions";
import type {
  ModelPreferenceSlot,
  ActivityHeatmapMode,
  BackgroundActivityProfilePreference,
  UsageWindowDays,
  GeneralSettingsData,
  UserProfileData,
  UserProfilePatch,
  AppearanceSettingsData,
  ModelsSettingsData,
  SpacesSettingsData,
  WorktreeDefaultsPatch,
  ProjectsSettingsData,
  UsageSettingsData,
  SpeechSettingsPatch,
  SettingsKeybindingRow,
  DevicesSettingsData,
  DiagnosticsSettingsData,
} from "./settingsTypes";
type KeybindingTarget = { readonly key: string; readonly command: string; readonly when?: string };

interface GeneralSectionProps {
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
}

interface AppearanceSectionProps {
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
}

interface ProfileSectionProps {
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
}

interface ModelSectionProps {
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
}

interface SpaceSectionProps {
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
}

interface ProjectSectionProps {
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
}

interface UsageSectionProps {
  readonly usage?: UsageSettingsData | undefined;
  readonly onChangeUsageWindow?: ((days: UsageWindowDays) => void) | undefined;
  readonly onRefreshUsage?: (() => void) | undefined;
  readonly onRefreshProviderQuotas?: (() => void) | undefined;
  readonly onRefreshUsageRates?: (() => void) | undefined;
}

interface DeviceSectionProps {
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
}

interface ShortcutSectionProps {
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
}

interface DiagnosticsSectionProps {
  readonly diagnostics: DiagnosticsSettingsData;
  readonly backupActions?: BackupSettingsActions | undefined;
  readonly hostResourcesSlot?: ReactNode | undefined;
  readonly admissionSlot?: ReactNode | undefined;
  readonly onCopyDiagnostics?: () => void;
  readonly diagnosticsCopied?: boolean | undefined;
  readonly onOpenLogs?: () => void;
  readonly onReclaimDatabase?: () => void;
  readonly onOpenLicenses?: () => void;
}

interface NavigationSectionProps {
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

export type SettingsSurfaceProps = GeneralSectionProps &
  AppearanceSectionProps &
  ProfileSectionProps &
  ModelSectionProps &
  SpaceSectionProps &
  ProjectSectionProps &
  UsageSectionProps &
  DeviceSectionProps &
  ShortcutSectionProps &
  DiagnosticsSectionProps &
  NavigationSectionProps;
