import { useAtomValue } from "@effect/atom-react";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import type { UsageProviderKind } from "@exodus/contracts/execution";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerProvider,
  type ServerSettings,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { makeWindow } from "@exodus/shared/usageFormat";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  applyReducedMotionPreference,
  applyTypographyScalePreference,
  getAppearanceRuntimeServerSnapshot,
  getAppearanceRuntimeSnapshot,
  subscribeAppearanceRuntime,
} from "~/appearance/themeRuntime";
import { ensureLocalApi } from "~/host/localApi";
import { setActiveLocale } from "~/i18n/messages";
import { getI18nSnapshot, persistGTLocale, subscribeI18n } from "~/i18n/runtime";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { keybindingRowsFromConfig } from "./settingsProjection";
import { useBackupSettingsActions } from "./backupCommands";
import { AdmissionSettingsPanel } from "~/domains/environment/resources/AdmissionSettingsPanel";
import {
  mapConnectDevicesFromAccess,
  mapPairedDevicesFromAccess,
  useHostBudgetControls,
} from "../hostBudgetControls";
import { authEnvironment } from "~/state/auth";
import { useProjects } from "~/state/entities";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import {
  exodusStreams,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPhysicalResource,
} from "~/state/exodus";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useClientSettings } from "~/state/settings/clientSettings";
import { useUsage } from "~/state/usage";
import { useAtomCommand } from "~/state/use-atom-command";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { DEFAULT_EXODUS_THEME_ID } from "~/ui/theme";
import { SettingsSurface } from "../SettingsSurface";
import { DeviceHostsSettingsSection } from "../sections/DeviceHostsSettingsSection";
import { HostResourcePanel } from "../sections/HostResourcePanel";
import { IssueTrackerSettingsSection } from "../sections/IssueTrackerSettingsSection";
import type {
  AppearanceSettingsData,
  SettingsNavSectionId,
  SettingsRowNavigation,
  SettingsSectionId,
  TypographyScale,
  UsageWindowDays,
  UserProfilePatch,
} from "../settingsTypes";
import {
  AddProjectFolderDialog,
  LocalGoogleSignInDialog,
  PairNewClientDialog,
  ProviderConfigDialog,
} from "./SettingsActionDialogs";
import { SettingsFocusBoundary } from "../focus/SettingsFocusBoundary";
import {
  defaultProfileAutosaveRegistry,
  saveAboutMeProfile,
  type EnvironmentAutosaveSnapshot,
} from "./profileAutosave";
import {
  mapAppearanceFromSettings,
  mapDevicesFromHost,
  mapDiagnosticsFromResources,
  mapGeneralFromSettings,
  mapModelsFromProviders,
  mapProfileFromProjection,
  mapProjectsFromState,
  mapSpacesFromStore,
  EMPTY_USAGE_ATTRIBUTION,
  botNamesFromProjection,
  loadingUsageAttribution,
  mapUsageFromSummary,
  resolveEnvironmentUsageSelection,
  resolveHostConnectionStatus,
  runBotIdsFromAttribution,
  usageAttributionFromCommand,
  serializeAboutMePersonaDocument,
} from "./settingsProjection";
import { createSpacesController, type SpacesController } from "./spacesController";
import { useProviderAuthController } from "./controllers/useProviderAuthController";
import { buildLocalAboutMeDoc, useSettingsActions } from "./controllers/useSettingsActions";
import {
  useSettingsPreferences,
  type LocalGoogleAuthController,
} from "./controllers/useSettingsPreferences";

export { saveAboutMeProfile } from "./profileAutosave";
export type { LocalGoogleAuthController };

const isResourceRefKind = Schema.is(ResourceRefKind);
const EMPTY_HIDDEN_PROVIDERS: ReadonlySet<UsageProviderKind> = new Set();
const NO_ENVIRONMENT_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("web-connected-settings:empty-server-settings"),
);

const DEFAULT_APPEARANCE_SETTINGS: Pick<
  AppearanceSettingsData,
  "theme" | "typographyScale" | "reducedMotion"
> = {
  theme: DEFAULT_EXODUS_THEME_ID,
  typographyScale: "default",
  reducedMotion: false,
};

export interface ConnectedSettingsOverlayProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly spaceStore?: SpaceStore | undefined;
  readonly spacesController?: SpacesController | undefined;
  readonly activeSection?: SettingsNavSectionId | undefined;
  readonly rowNavigation?: SettingsRowNavigation | undefined;
  readonly defaultSection?: SettingsNavSectionId | undefined;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
  readonly onSelectNavSection?: ((section: SettingsNavSectionId) => void) | undefined;
  readonly onClose: () => void;
  readonly automationsSlot?: ReactNode | undefined;
  readonly localGoogleAuth?: LocalGoogleAuthController | undefined;
  readonly onAddProjectFolder?: (() => void) | undefined;
  readonly onOpenLogs?: (() => void) | undefined;
  readonly onConfigureProvider?: ((providerId: string) => void) | undefined;
}

interface ScopedAboutMeDoc {
  readonly environmentId: EnvironmentId;
  readonly doc: PersonaDocumentView;
}

interface UnsavedProfileEdit {
  readonly environmentId: EnvironmentId;
  readonly content: string;
}

function toScopedAboutMeEntry(snapshot: EnvironmentAutosaveSnapshot): ScopedAboutMeDoc | null {
  return snapshot.acknowledgedDoc
    ? { environmentId: snapshot.environmentId, doc: snapshot.acknowledgedDoc }
    : null;
}

function toUnsavedProfileEdit(snapshot: EnvironmentAutosaveSnapshot): UnsavedProfileEdit | null {
  return snapshot.effectiveDraftContent !== null
    ? { environmentId: snapshot.environmentId, content: snapshot.effectiveDraftContent }
    : null;
}

export function ConnectedSettingsOverlay(props: ConnectedSettingsOverlayProps) {
  const gt = useGT();
  const translate = useMessages();
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const primaryEnvId = useAtomValue(primaryEnvironmentIdAtom);
  const { environments } = useEnvironments();
  const connectedEnvs = environments.filter((env) => env.connection.phase === "connected");
  const resolvedEnvId =
    props.environmentId ?? primaryEnvId ?? connectedEnvs[0]?.environmentId ?? null;

  const store = props.spaceStore ?? defaultSpaceStore;
  const controller = props.spacesController ?? createSpacesController(store);
  const spaceSnapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const i18nSnapshot = useSyncExternalStore(subscribeI18n, getI18nSnapshot);

  const clientSettings = useClientSettings();
  const projects = useProjects();
  const domainProjection = useExodusDomainProjection(resolvedEnvId);
  const physicalResource = useExodusPhysicalResource(resolvedEnvId);
  const providersByEnv = useEnvironmentProviders();
  const serverProviders: ReadonlyArray<ServerProvider> = resolvedEnvId
    ? (providersByEnv.get(resolvedEnvId) ?? EMPTY_SERVER_PROVIDERS)
    : EMPTY_SERVER_PROVIDERS;
  const loadedServerSettings = useAtomValue(
    resolvedEnvId
      ? serverEnvironment.settingsValueAtom(resolvedEnvId)
      : NO_ENVIRONMENT_SETTINGS_ATOM,
  );
  // Other sections still use the defaults while the host snapshot is unread. Budgets must not.
  const environmentSettings = loadedServerSettings ?? DEFAULT_SERVER_SETTINGS;

  const [usageWindowDays, setUsageWindowDays] = useState<UsageWindowDays>(90);
  const [usageWindow, setUsageWindow] = useState(() => makeWindow(90, undefined, "day"));
  const [envFilterState, setEnvFilterState] = useState<{
    readonly envId: EnvironmentId | null;
    readonly set: ReadonlySet<EnvironmentId> | null;
  }>(() => ({
    envId: resolvedEnvId,
    set: resolvedEnvId ? new Set([resolvedEnvId]) : null,
  }));
  const initialSnapshot = resolvedEnvId
    ? defaultProfileAutosaveRegistry.getSnapshot(resolvedEnvId)
    : null;
  const [aboutMeEntry, setAboutMeEntry] = useState<ScopedAboutMeDoc | null>(() =>
    initialSnapshot ? toScopedAboutMeEntry(initialSnapshot) : null,
  );
  const [localAboutMeDoc, setLocalAboutMeDoc] = useState<PersonaDocumentView | null>(null);
  const [unsavedProfileEdit, setUnsavedProfileEdit] = useState<UnsavedProfileEdit | null>(() =>
    initialSnapshot ? toUnsavedProfileEdit(initialSnapshot) : null,
  );
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveState>(
    () => initialSnapshot?.status ?? "idle",
  );
  const [autosaveError, setAutosaveError] = useState<string | undefined>(
    () => initialSnapshot?.error,
  );
  if (envFilterState.envId !== resolvedEnvId) {
    setEnvFilterState({
      envId: resolvedEnvId,
      set: resolvedEnvId ? new Set([resolvedEnvId]) : null,
    });
    if (initialSnapshot) {
      setAboutMeEntry(toScopedAboutMeEntry(initialSnapshot));
      setUnsavedProfileEdit(toUnsavedProfileEdit(initialSnapshot));
      setAutosaveStatus(initialSnapshot.status);
      setAutosaveError(initialSnapshot.error);
    } else {
      setAboutMeEntry(null);
      setUnsavedProfileEdit(null);
      setAutosaveStatus("idle");
      setAutosaveError(undefined);
    }
  }
  const selectedEnvFilter = envFilterState.envId === resolvedEnvId ? envFilterState.set : null;
  const usageState = useUsage(usageWindow, selectedEnvFilter, EMPTY_HIDDEN_PROVIDERS);
  const [attributionRefresh, setAttributionRefresh] = useState(0);
  const attributionKey = JSON.stringify([
    resolvedEnvId,
    usageWindow.sinceDay,
    usageWindow.untilDay,
    usageWindow.timeZone,
    attributionRefresh,
  ]);
  const [usageAttribution, setUsageAttribution] = useState<{
    readonly key: string;
    readonly value: typeof EMPTY_USAGE_ATTRIBUTION;
  } | null>(null);
  const readUsageAttribution = useAtomCommand(exodusStreams.usageQuery, { reportFailure: false });
  const refreshUsageRates = useAtomCommand(serverEnvironment.refreshUsageRates, {
    reportFailure: false,
  });

  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const readPersonaCurrent = useAtomCommand(exodusStreams.personaCurrent, {
    reportFailure: false,
  });
  const themeState = useSyncExternalStore(
    subscribeAppearanceRuntime,
    getAppearanceRuntimeSnapshot,
    getAppearanceRuntimeServerSnapshot,
  );

  const aboutMeDoc = resolvedEnvId
    ? aboutMeEntry !== null && aboutMeEntry.environmentId === resolvedEnvId
      ? aboutMeEntry.doc
      : null
    : localAboutMeDoc;

  const activeUnsavedContent =
    resolvedEnvId !== null && unsavedProfileEdit?.environmentId === resolvedEnvId
      ? unsavedProfileEdit.content
      : null;
  const effectiveAboutMeDoc =
    activeUnsavedContent !== null
      ? buildLocalAboutMeDoc(aboutMeDoc, activeUnsavedContent)
      : aboutMeDoc;

  const onEnvEffectMount = useEffectEvent((envId: EnvironmentId | null, signal: AbortSignal) => {
    if (!envId) return () => {};
    let hydrated = false;
    let lastSlotStatus: AutosaveState | null = null;
    const detach = defaultProfileAutosaveRegistry.attach(
      envId,
      (snapshot: EnvironmentAutosaveSnapshot) => {
        if (signal.aborted) return;
        setAboutMeEntry(toScopedAboutMeEntry(snapshot));
        setUnsavedProfileEdit(toUnsavedProfileEdit(snapshot));
        if (!hydrated || snapshot.status !== "idle" || lastSlotStatus !== "idle") {
          setAutosaveError(snapshot.error);
          setAutosaveStatus(snapshot.status);
        }
        hydrated = true;
        lastSlotStatus = snapshot.status;
      },
    );
    void readPersonaCurrent(
      {
        environmentId: envId,
        input: { selector: { kind: "about_me" } },
      },
      { signal },
    )
      .then((result) => {
        if (!signal.aborted && result._tag === "Success" && "selector" in result.value) {
          defaultProfileAutosaveRegistry.applyLoadedDocument(envId, result.value);
        }
      })
      .catch(() => {
        // Leave null so projection shows safe fallback without fabricating values.
      });
    return detach;
  });

  const loadUsageAttribution = useEffectEvent(
    (envId: EnvironmentId, key: string, signal: AbortSignal) => {
      const { sinceDay, untilDay, timeZone } = usageWindow;
      void readUsageAttribution(
        { environmentId: envId, input: { window: { sinceDay, untilDay, timeZone } } },
        { signal },
      ).then((result) => {
        if (signal.aborted) return;
        // An older Host may ignore the new filter; do not label an unscoped reply as dated.
        const window = result._tag === "Success" ? result.value.window : undefined;
        const scoped =
          window?.sinceDay === sinceDay &&
          window.untilDay === untilDay &&
          window.timeZone === timeZone;
        setUsageAttribution({
          key,
          value: usageAttributionFromCommand(envId, scoped ? result : { _tag: "Failure" }),
        });
      });
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Requery the external ledger on amount-window, environment, or refresh changes.
  useEffect(() => {
    if (!resolvedEnvId) return;
    const controller = new AbortController();
    loadUsageAttribution(resolvedEnvId, attributionKey, controller.signal);
    return () => controller.abort();
  }, [resolvedEnvId, attributionKey]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Synchronize external Persona "about_me" document and attach persistent autosave listener on mount or environment change.
  useEffect(() => {
    const abortController = new AbortController();
    const detach = onEnvEffectMount(resolvedEnvId, abortController.signal);
    return () => {
      abortController.abort();
      detach();
    };
  }, [resolvedEnvId]);

  const markSaved = () => {
    setAutosaveError(undefined);
    setAutosaveStatus("saved");
  };

  const markError = (message: string) => {
    setAutosaveError(message);
    setAutosaveStatus("error");
  };

  const setSaving = () => {
    setAutosaveError(undefined);
    setAutosaveStatus("saving");
  };

  const { providerDirectory, providerAuth, onRefreshProviders } = useProviderAuthController({
    environmentId: resolvedEnvId,
    serverProviders,
    serverSettings: environmentSettings,
    clientSettings,
    onSaved: markSaved,
    onError: markError,
  });

  const handleUpdateProfile = (patch: UserProfilePatch) => {
    const defaults = {
      displayName: gt("Personal Workspace"),
      handle: "@local",
      language: i18nSnapshot.locale,
    };

    if (!resolvedEnvId) {
      const serialized = serializeAboutMePersonaDocument(effectiveAboutMeDoc, patch, defaults);
      setLocalAboutMeDoc(buildLocalAboutMeDoc(aboutMeDoc, serialized));
      markSaved();
      return;
    }

    defaultProfileAutosaveRegistry.enqueuePatch({
      environmentId: resolvedEnvId,
      patch,
      defaults,
      saveProfile: (saveInput) =>
        saveAboutMeProfile({
          ...saveInput,
          dispatchCommand,
          readPersonaCurrent,
        }),
    });
  };

  const prefs = useSettingsPreferences({
    resolvedEnvId,
    clientSettings,
    environmentSettings,
    serverProviders,
    themeState,
    localGoogleAuth: props.localGoogleAuth,
    onUpdateProfile: handleUpdateProfile,
    markSaved,
    markError,
    setSaving,
  });

  const { usageSummary, usageResolution } = resolveEnvironmentUsageSelection({
    environmentId: resolvedEnvId,
    selectedEnvironments: usageState.selectedEnvironments,
    isPending: usageState.isPending,
    isPartial: usageState.isPartial,
  });

  const { profile: mappedProfile } = mapProfileFromProjection({
    domainProjection: domainProjection.state,
    personaAboutMe: effectiveAboutMeDoc,
    usageSummary,
    googleAccount: prefs.googleAccount,
    ...(usageResolution.completeness !== "unavailable"
      ? { usageCompleteness: usageResolution.completeness }
      : {}),
    defaultDisplayName: gt("Personal Workspace"),
    defaultHandle: "@local",
    defaultLanguage: i18nSnapshot.locale,
    translate,
  });

  const profile = {
    ...mappedProfile,
    stats: {
      ...mappedProfile.stats,
      tokensWindowLabel: gt("Tokens ({days}d)", { days: String(usageWindowDays) }),
    },
  };

  const activeAttribution =
    usageAttribution?.key === attributionKey
      ? usageAttribution.value
      : resolvedEnvId
        ? loadingUsageAttribution(resolvedEnvId)
        : EMPTY_USAGE_ATTRIBUTION;
  const hostBudgets = useHostBudgetControls({
    environmentId: resolvedEnvId,
    settings: loadedServerSettings,
    bots: domainProjection.state.bots,
    host: physicalResource.hostResources.state,
    dispatchCommand,
    markSaved,
    markError,
    setSaving,
  });
  const usage = {
    ...mapUsageFromSummary({
      windowDays: usageWindowDays,
      usageSummary,
      usageResolution,
      isLoading: usageState.isPending,
      attribution: activeAttribution,
      botNames: botNamesFromProjection(domainProjection.state.bots),
      providers: serverProviders,
    }),
    budgets: hostBudgets.budgets,
  };

  const isDesktop = typeof window !== "undefined" && Boolean(window.desktopBridge);
  const general = mapGeneralFromSettings({
    clientSettings,
    serverSettings: environmentSettings,
    isDesktop,
  });
  const appearance = mapAppearanceFromSettings({
    base: {
      ...DEFAULT_APPEARANCE_SETTINGS,
      theme: themeState.presetThemeId,
      typographyScale: themeState.typographyScale,
      reducedMotion: themeState.reducedMotion,
    },
    clientSettings,
  });

  const models = mapModelsFromProviders({
    providers: serverProviders,
    serverSettings: environmentSettings,
    clientSettings,
  });
  const { spaces } = mapSpacesFromStore(spaceSnapshot, store.registry, translate);
  const mappedProjects = mapProjectsFromState({
    projects,
    domainProjection: domainProjection.state,
    serverSettings: environmentSettings,
    translate,
  });
  const activeEnv = connectedEnvs.find((env) => env.environmentId === resolvedEnvId);
  const canReadAccess = useEnvironmentScope(resolvedEnvId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(resolvedEnvId, AuthAccessWriteScope);
  const canMaintain = useEnvironmentScope(resolvedEnvId, AuthEnvironmentMaintainScope);
  const canOperate = useEnvironmentScope(resolvedEnvId, AuthOrchestrationOperateScope);
  const canReadOrchestration = useEnvironmentScope(resolvedEnvId, AuthOrchestrationReadScope);
  const backupActions = useBackupSettingsActions(
    resolvedEnvId,
    canMaintain && canOperate && canReadOrchestration,
  );
  const accessQuery = useEnvironmentQuery(
    resolvedEnvId && canReadAccess
      ? authEnvironment.accessChanges({ environmentId: resolvedEnvId, input: null })
      : null,
  );
  const databaseStorageQuery = useEnvironmentQuery(
    resolvedEnvId
      ? serverEnvironment.databaseStorage({ environmentId: resolvedEnvId, input: {} })
      : null,
  );
  const storageCleanupReportQuery = useEnvironmentQuery(
    resolvedEnvId
      ? serverEnvironment.storageCleanupReport({ environmentId: resolvedEnvId, input: {} })
      : null,
  );

  const actions = useSettingsActions({
    resolvedEnvId,
    hostAddress: activeEnv?.displayUrl,
    serverConfig: activeEnv?.serverConfig ?? null,
    projects,
    grants: domainProjection.state.grants,
    dispatchCommand,
    serverProviders,
    environmentSettings,
    canWriteAccess,
    onUpdateProfile: handleUpdateProfile,
    markSaved,
    markError,
    setSaving,
    onAddProjectFolderOverride: props.onAddProjectFolder,
    onOpenLogsOverride: props.onOpenLogs,
    onConfigureProviderOverride: props.onConfigureProvider,
    onRefreshStorage: () => {
      databaseStorageQuery.refresh();
      storageCleanupReportQuery.refresh();
    },
  });

  const devices = mapDevicesFromHost({
    hostName: activeEnv?.label,
    hostAddress: activeEnv?.displayUrl,
    hostStatus: resolveHostConnectionStatus(activeEnv?.connection.phase),
    serverVersion: activeEnv?.serverConfig?.environment.serverVersion ?? null,
    canPairClient: Boolean(resolvedEnvId && canWriteAccess),
    pairedDevices: mapPairedDevicesFromAccess(accessQuery.data, gt),
    clientSettings,
    serverSettings: environmentSettings,
    translate,
  });
  const diagnostics = mapDiagnosticsFromResources({
    physicalResource,
    serverConfig: activeEnv?.serverConfig ?? null,
    serverProviders,
    databaseStorage: databaseStorageQuery.data,
    storageCleanupReport: storageCleanupReportQuery.data,
    usage: usageResolution,
    translate,
  });

  const { copyToClipboard: copyDiagnosticsText, isCopied: diagnosticsCopied } = useCopyToClipboard({
    onError: () => markError(gt("Could not copy diagnostics to clipboard.")),
  });

  const handleCopyDiagnostics = () => {
    const summaryText =
      diagnostics.diagnosticsSummaryText ??
      diagnostics.extraMetrics
        ?.map((row) => `${row.label}: ${row.sizeLabel}${row.detail ? ` (${row.detail})` : ""}`)
        .join("\n");
    if (summaryText) {
      copyDiagnosticsText(summaryText, undefined);
    }
  };

  const handleChangeUsageWindow = (days: UsageWindowDays) => {
    setUsageWindowDays(days);
    setUsageWindow(makeWindow(days, undefined, "day"));
  };

  return (
    <SettingsFocusBoundary onClose={props.onClose}>
      <input
        ref={avatarInputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-hidden="true"
        tabIndex={-1}
        onChange={actions.handleAvatarFileChange}
      />
      <SettingsSurface
        key={resolvedEnvId}
        rowNavigation={props.rowNavigation}
        {...(props.activeSection !== undefined ? { activeSection: props.activeSection } : {})}
        {...(props.defaultSection !== undefined ? { defaultSection: props.defaultSection } : {})}
        {...(props.onSelectSection !== undefined ? { onSelectSection: props.onSelectSection } : {})}
        {...(props.onSelectNavSection !== undefined
          ? { onSelectNavSection: props.onSelectNavSection }
          : {})}
        {...(autosaveError !== undefined ? { autosaveError } : {})}
        {...(props.automationsSlot !== undefined ? { automationsSlot: props.automationsSlot } : {})}
        onClose={props.onClose}
        autosaveStatus={autosaveStatus}
        general={general}
        onChangeGeneral={prefs.handleChangeGeneral}
        profile={profile}
        onUpdateProfile={handleUpdateProfile}
        onUploadAvatar={() => avatarInputRef.current?.click()}
        avatarUploading={actions.avatarUploading}
        avatarError={actions.avatarError}
        onSignInGoogle={prefs.handleSignInGoogle}
        onConfigureGoogleClient={() => prefs.setLocalGoogleDialogOpen(true)}
        googleSignInNotice={prefs.googleSignInNotice}
        googleSignInPhase={prefs.googleSignInPhase}
        googleSignInPending={prefs.googleSignInPending}
        onSignOutGoogle={prefs.googleAccount.signedIn ? prefs.handleSignOutGoogle : undefined}
        onSyncGoogleAvatar={
          prefs.googleAccount.signedIn && prefs.googleAccount.photoUrl
            ? prefs.handleSyncGoogleAvatar
            : undefined
        }
        appearance={appearance}
        onChangeTheme={prefs.handleChangeTheme}
        customThemes={themeState.customThemes}
        activeCustomThemeId={themeState.activeCustomThemeId}
        onSelectCustomTheme={prefs.handleSelectCustomTheme}
        onSaveCustomTheme={prefs.handleSaveCustomTheme}
        onDeleteCustomTheme={prefs.handleDeleteCustomTheme}
        onChangeTypographyScale={(scale: TypographyScale) => {
          applyTypographyScalePreference(scale);
          markSaved();
        }}
        onToggleReducedMotion={(reduced: boolean) => {
          applyReducedMotionPreference(reduced);
          markSaved();
        }}
        onChangeAppearancePreference={prefs.handleChangeAppearancePreference}
        locale={i18nSnapshot.locale.startsWith("zh") ? "zh" : "en"}
        onLocaleChange={(nextLocale) => {
          persistGTLocale(nextLocale);
          setActiveLocale(nextLocale);
          prefs.updateClientPref({ language: nextLocale });
        }}
        effortDisplay={clientSettings.effortDisplay === "bars" ? "dots" : "label"}
        onEffortDisplayChange={(display) => {
          prefs.updateClientPref({ effortDisplay: display === "dots" ? "bars" : "label" });
        }}
        models={models}
        providerDirectory={providerDirectory}
        providerAuth={providerAuth}
        onRefreshRuntime={onRefreshProviders}
        onConfigureProvider={actions.handleConfigureProvider}
        onChangeDefaultModel={actions.handleChangeDefaultModel}
        onChangeFallbackModel={actions.handleChangeFallbackModel}
        onChangeReasoningEffort={actions.handleChangeReasoningEffort}
        onChangeIdleCompaction={actions.handleChangeIdleCompaction}
        onToggleProviderUpdateChecks={actions.handleToggleProviderUpdateChecks}
        onAddCustomModel={actions.handleAddCustomModel}
        onDeleteCustomModel={actions.handleDeleteCustomModel}
        onToggleModelVisibility={prefs.handleToggleModelVisibility}
        onToggleModelFavorite={prefs.handleToggleModelFavorite}
        spaces={spaces}
        onRestoreDefaultSpaces={() => {
          controller.resetDefaultSpace();
          markSaved();
        }}
        onRenameSpace={(spaceId, name) => {
          if (controller.renameSpace(spaceId, name)) markSaved();
        }}
        onDeleteSpace={(spaceId) => {
          const target = spaceSnapshot.spaces.find((space) => space.id === spaceId);
          const message = target
            ? gt("Remove space {name}? Saved layout for this space will be deleted.", {
                name: target.name,
              })
            : gt("Remove this space?");
          void ensureLocalApi()
            .dialogs.confirm(message, { variant: "destructive" })
            .then((confirmed) => {
              if (confirmed && controller.deleteSpace(spaceId)) markSaved();
            });
        }}
        onToggleViewCapability={(capabilityId, enabled) => {
          if (isResourceRefKind(capabilityId) && controller.setViewEnabled(capabilityId, enabled)) {
            markSaved();
          }
        }}
        projects={mappedProjects}
        issueTrackersSlot={
          resolvedEnvId === null ? null : (
            <IssueTrackerSettingsSection environmentId={resolvedEnvId} />
          )
        }
        onAddProjectFolder={actions.handleAddProjectFolder}
        onToggleProjectBotGrant={actions.handleToggleProjectBotGrant}
        onRevokeProjectFolder={actions.handleRevokeProjectFolder}
        onDeleteProjectFolder={actions.handleDeleteProjectFolder}
        onUpdateWorktreeDefaults={actions.handleUpdateWorktreeDefaults}
        usage={usage}
        onChangeUsageWindow={handleChangeUsageWindow}
        onRefreshUsage={() => {
          setAttributionRefresh((value) => value + 1);
          void usageState.refresh(usageWindow);
        }}
        onRefreshUsageRates={() => {
          if (!resolvedEnvId) return;
          void refreshUsageRates({ environmentId: resolvedEnvId, input: {} }).then((result) => {
            if (result._tag === "Success") void usageState.refresh(usageWindow);
          });
        }}
        admissionSlot={
          <AdmissionSettingsPanel
            savedKey={hostBudgets.admission.savedKey}
            disk={hostBudgets.admission.disk}
            gpu={hostBudgets.admission.gpu}
            safetyWatermarkMiB={hostBudgets.admission.safetyWatermarkMiB}
            maxConcurrentHeavy={hostBudgets.admission.maxConcurrentHeavy}
            maxQueue={hostBudgets.admission.maxQueue}
            savedWatermarkBytes={hostBudgets.admission.savedWatermarkBytes}
            settingsRead={hostBudgets.admission.settingsRead}
            canSave={hostBudgets.admission.canSave}
            onSave={hostBudgets.admission.onSave}
          />
        }
        hostResourcesSlot={
          <HostResourcePanel
            environmentId={resolvedEnvId}
            botNames={botNamesFromProjection(domainProjection.state.bots)}
            runBotIds={runBotIdsFromAttribution(activeAttribution.response)}
          />
        }
        devices={devices}
        environmentId={resolvedEnvId}
        environmentLabel={activeEnv?.label}
        backupActions={backupActions}
        deviceHostsSlot={
          resolvedEnvId ? (
            <DeviceHostsSettingsSection
              environmentId={resolvedEnvId}
              store={store}
              onOpenView={props.onClose}
            />
          ) : null
        }
        onPairNewClient={() => actions.setPairClientOpen(true)}
        onRevokeDevice={actions.handleRevokeDevice}
        onRevokeOtherClients={actions.handleRevokeOtherClients}
        connectDevices={mapConnectDevicesFromAccess(accessQuery.data)}
        onRevokeConnectDevice={actions.handleRevokeConnectDevice}
        keybindings={keybindingRowsFromConfig(activeEnv?.serverConfig?.keybindings)}
        onUpsertKeybinding={actions.handleUpsertKeybinding}
        onRestoreKeybinding={actions.handleRestoreKeybinding}
        onToggleConnectDeviceApproval={prefs.handleToggleConnectDeviceApproval}
        onChangeBackgroundActivityProfile={prefs.handleChangeBackgroundActivityProfile}
        onToggleSpeech={(enabled) => prefs.updateClientPref({ speechStreaming: enabled })}
        onChangeSpeechSettings={prefs.handleChangeSpeechSettings}
        diagnostics={diagnostics}
        onCopyDiagnostics={handleCopyDiagnostics}
        diagnosticsCopied={diagnosticsCopied}
        onOpenLogs={actions.handleOpenLogs}
        onClearCache={actions.handleClearCache}
        onReclaimDatabase={actions.handleReclaimDatabase}
      />
      <AddProjectFolderDialog
        open={actions.addProjectOpen}
        onOpenChange={actions.setAddProjectOpen}
        existingProjects={projects}
        environmentId={resolvedEnvId}
        submitting={actions.projectSubmitting}
        error={actions.projectDialogError}
        onSubmit={(workspaceRoot) => void actions.registerProjectFolder(workspaceRoot)}
      />
      <ProviderConfigDialog
        key={JSON.stringify([resolvedEnvId, actions.configuringProvider?.instanceId])}
        open={actions.configuringProvider !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) actions.setConfiguringProviderId(null);
        }}
        environmentId={resolvedEnvId}
        provider={actions.configuringProvider}
        idleCompactionOverride={actions.configuringIdleCompaction}
        onToggleEnabled={actions.handleToggleProviderEnabled}
        onChangeIdleCompaction={actions.handleChangeProviderIdleCompaction}
      />
      <PairNewClientDialog
        open={actions.pairClientOpen}
        onOpenChange={actions.setPairClientOpen}
        onIssueCredential={actions.handleCreatePairingCredential}
      />
      <LocalGoogleSignInDialog
        open={prefs.localGoogleDialogOpen}
        onOpenChange={prefs.setLocalGoogleDialogOpen}
        onSubmitOAuth={
          props.localGoogleAuth?.startSignIn || resolvedEnvId !== null
            ? ({ clientId }) => prefs.startHostGoogleOAuth({ clientId })
            : undefined
        }
      />
    </SettingsFocusBoundary>
  );
}
