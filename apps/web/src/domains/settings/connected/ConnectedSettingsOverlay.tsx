import { useAtomValue } from "@effect/atom-react";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@exodus/contracts/host";
import {
  createBackupCommands,
  selectPhysicalResourceWaitSummary,
} from "@exodus/client-runtime/host";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import { mapUsagePreferences } from "../fields/usagePreferences";
import { makeWindow } from "@exodus/shared/usageFormat";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { lazy, Suspense, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import {
  getAppearanceRuntimeServerSnapshot,
  getAppearanceRuntimeSnapshot,
  subscribeAppearanceRuntime,
} from "~/appearance/themeRuntime";
import { connectionAtomRuntime } from "~/connection/runtime";
import { AdmissionSettingsPanel } from "~/domains/environment/resources/AdmissionSettingsPanel";
import {
  useSettingsUsageAttribution,
  useProviderQuotas,
  useUsage,
} from "~/domains/settings/connected/controllers/useSettingsUsage";
import { WorkspaceMonitoringSettings } from "~/domains/work/automation/GlobalAutomationsList";
import { authEnvironment, useEnvironmentScope } from "~/environments/access";
import { useProjects } from "~/environments/entities";
import { useEnvironmentProviders, useEnvironments } from "~/environments/environments";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  type ExodusPhysicalResourceState,
} from "~/environments/exodus";
import { primaryEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/environments/server";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { shellEnvironment } from "~/environments/shell";
import { ensureLocalApi } from "~/host/localApi";
import { setActiveLocale } from "~/i18n/messages";
import { getI18nSnapshot, persistGTLocale, subscribeI18n } from "~/i18n/runtime";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { FormSection } from "~/ui/form/FormSection";
import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { Button } from "~/ui/primitives/button";
import { DEFAULT_EXODUS_THEME_ID } from "~/ui/theme";
import { SettingsFocusBoundary } from "../focus/SettingsFocusBoundary";
import { PartnerFilesSection } from "../sections/storage/PartnerFilesSection";
import {
  mapConnectDevicesFromAccess,
  mapPairedDevicesFromAccess,
  useHostBudgetControls,
} from "../hostBudgetControls";
import type { BackupSettingsActions } from "../sections/storage/backupActions";
import { HostResourcePanel } from "../sections/HostResourcePanel";
import { IssueTrackerSettingsSection } from "../sections/IssueTrackerSettingsSection";
import { SettingsSurface } from "../SettingsSurface";
import { ConnectedBotSkillsSection } from "./ConnectedBotSkillsSection";
import type {
  SettingsNavSectionId,
  SettingsRowNavigation,
  SettingsSectionId,
  UsageWindowDays,
} from "../settingsTypes";
import { useProviderAuthController } from "./controllers/useProviderAuthController";
import { useSettingsActions } from "./controllers/useSettingsActions";
import {
  useSettingsPreferences,
  type LocalGoogleAuthController,
} from "./controllers/useSettingsPreferences";
import { useAboutMeProfileController } from "./profileAutosave";
import { AddProjectFolderDialog } from "../fields/WorkbenchFolderDialog";
import {
  LocalGoogleSignInDialog,
  PairNewClientDialog,
  ProviderConfigDialog,
} from "./SettingsActionDialogs";
import {
  botNamesFromProjection,
  keybindingRowsFromConfig,
  mapAppearanceFromSettings,
  mapDevicesFromHost,
  mapDiagnosticsFromResources,
  mapGeneralFromSettings,
  mapModelsFromProviders,
  mapProfileFromProjection,
  mapProjectsFromState,
  mapSpacesFromStore,
  mapUsageFromSummary,
  resolveEnvironmentUsageSelection,
  resolveHostConnectionStatus,
  runBotIdsFromAttribution,
} from "./settingsProjection";
import { createSpacesController, type SpacesController } from "./spacesController";

export { ConnectedWorkspaceCapabilityDirectory } from "./ConnectedWorkspaceCapabilityDirectory";
export { saveAboutMeProfile, useWorkspaceAvatarUrl } from "./profileAutosave";
export type { LocalGoogleAuthController };

const DeviceHostSettingsPanel = lazy(async () =>
  (await import("~/domains/environment/device/DeviceContainerView")).loadDeviceHostSettings(),
);

function DeviceHostsSettingsSection({
  environmentId,
  store,
  onOpenView,
}: {
  readonly environmentId: EnvironmentId;
  readonly store: SpaceStore;
  readonly onOpenView: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <FormSection
      title={<T>Device hosts</T>}
      action={
        <Button
          size="xs"
          variant="secondary"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <T>Hide device hosts</T> : <T>Manage device hosts</T>}
        </Button>
      }
    >
      {expanded ? (
        <Suspense
          fallback={
            <p role="status">
              <T>Loading device hosts…</T>
            </p>
          }
        >
          <DeviceHostSettingsPanel
            environmentId={environmentId}
            store={store}
            onOpenView={onOpenView}
          />
        </Suspense>
      ) : null}
    </FormSection>
  );
}

const backup = createBackupCommands(connectionAtomRuntime);
// These requests can include a passphrase. Never report their failure or payload to diagnostics.
const PRIVATE_CMD = { reportFailure: false, reportDefect: false };

function useBackupSettingsActions(
  envId: EnvironmentId | null,
  canMaintain: boolean,
  canReveal: boolean,
): BackupSettingsActions | undefined {
  const create = useAtomCommand(backup.createBackup, PRIVATE_CMD);
  const verify = useAtomCommand(backup.verifyBackup, PRIVATE_CMD);
  const manage = useAtomCommand(backup.manageBackup, PRIVATE_CMD);
  const reveal = useAtomCommand(shellEnvironment.openInEditor, PRIVATE_CMD);
  if (envId === null || !canMaintain) return undefined;
  const run = async <I, O>(
    fn: (arg: { environmentId: EnvironmentId; input: I }) => Promise<AtomCommandResult<O, unknown>>,
    input: I,
    err: string,
  ) => {
    const res = await fn({ environmentId: envId, input });
    if (res._tag === "Success") return res.value;
    throw new Error(err);
  };
  return {
    create: (i) => run(create, i, "Backup create failed."),
    verify: (i) => run(verify, i, "Backup verify failed."),
    manage: (i) => run(manage, i, "Backup management failed."),
    ...(typeof window !== "undefined" && window.desktopBridge
      ? { pickFolder: () => ensureLocalApi().dialogs.pickFolder({ targetEnvironmentId: envId }) }
      : {}),
    ...(canReveal && {
      revealArchive: async (cwd: string) => {
        const result = await reveal({
          environmentId: envId,
          input: { cwd, editor: "file-manager", reveal: true, position: {} },
        });
        if (result._tag === "Failure") throw new Error("Could not reveal backup.");
      },
    }),
  };
}

const EMPTY_SERVER_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("web-connected-settings:empty-server-settings"),
);

interface ConnectedSettingsOverlayProps {
  readonly onManageViews?: (() => void) | undefined;
  readonly onManageSkills?: ((botId: BotId) => void) | undefined;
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
  readonly sourceAlertsSlot?: ReactNode;
  readonly localGoogleAuth?: LocalGoogleAuthController | undefined;
  readonly onAddProjectFolder?: (() => void) | undefined;
  readonly onOpenLogs?: (() => void) | undefined;
  readonly onConfigureProvider?: ((providerId: string) => void) | undefined;
}

export function ConnectedSettingsOverlay(props: ConnectedSettingsOverlayProps) {
  const gt = useGT();
  const translate = useMessages();
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const primaryEnvId = useAtomValue(primaryEnvironmentIdAtom);
  const { environments } = useEnvironments();
  const connectedEnvs = environments.filter((e) => e.connection.phase === "connected");
  const envId = props.environmentId ?? primaryEnvId ?? connectedEnvs[0]?.environmentId ?? null;
  const activeEnv = connectedEnvs.find((e) => e.environmentId === envId);

  const store = props.spaceStore ?? defaultSpaceStore;
  const controller = props.spacesController ?? createSpacesController(store);
  const spaceSnapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const i18n = useSyncExternalStore(subscribeI18n, getI18nSnapshot);
  const themeState = useSyncExternalStore(
    subscribeAppearanceRuntime,
    getAppearanceRuntimeSnapshot,
    getAppearanceRuntimeServerSnapshot,
  );

  const clientSettings = useClientSettings();
  const domainProjection = useExodusDomainProjection(envId);
  const canReadOrch = useEnvironmentScope(envId, AuthOrchestrationReadScope);
  // This RPC returns the last retained sample. Do not mount live admission or telemetry
  // streams on every settings page: their subscriptions can wake the Host sampler.
  const hostRead = useEnvironmentQuery(
    activeEnv && envId && canReadOrch
      ? serverEnvironment.hostResources({ environmentId: envId, input: {} })
      : null,
    translate,
  );
  const hostSnapshot = hostRead.isSuccess ? hostRead.data : null;
  const physicalResource: ExodusPhysicalResourceState | null = hostSnapshot
    ? {
        admission: { status: "idle", state: null, error: null },
        telemetry: { status: "idle", state: null, error: null },
        hostResources: { status: "ready", state: hostSnapshot, error: null },
        waitSummary: selectPhysicalResourceWaitSummary(hostSnapshot, null),
      }
    : null;
  const providersByEnv = useEnvironmentProviders();
  const serverProviders = envId
    ? (providersByEnv.get(envId) ?? EMPTY_SERVER_PROVIDERS)
    : EMPTY_SERVER_PROVIDERS;
  const loadedServerSettings = useAtomValue(
    envId ? serverEnvironment.settingsValueAtom(envId) : EMPTY_SERVER_SETTINGS_ATOM,
  );
  // Do not offer worktree cleanup or budget edits from a fabricated snapshot.
  const envSettings = loadedServerSettings ?? DEFAULT_SERVER_SETTINGS;
  const { hostProjects: projects, ...projectSettings } = mapProjectsFromState({
    environmentId: envId,
    projects: useProjects(),
    domainProjection: domainProjection.state,
    serverSettings: loadedServerSettings,
    translate,
  });

  const [usageWindowDays, setUsageWindowDays] = useState<UsageWindowDays>(90);
  const [usageWindow, setUsageWindow] = useState(() => makeWindow(90, undefined, "day"));
  const usageState = useUsage(usageWindow, envId ? new Set([envId]) : null);
  const quotas = useProviderQuotas(
    usageState.selectedEnvironments.some(
      (env) => env.environmentId === envId && env.isConnected && env.canReadDiagnostics,
    )
      ? envId
      : null,
    serverProviders,
  );
  const { activeAttribution, refreshAttribution } = useSettingsUsageAttribution(envId, usageWindow);
  const refreshUsageRates = useAtomCommand(serverEnvironment.refreshUsageRates, {
    reportFailure: false,
  });
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });

  const defaults = {
    displayName: gt("Personal Workspace"),
    handle: "@local",
    language: i18n.locale,
  };
  const {
    effectiveAboutMeDoc,
    autosaveStatus,
    autosaveError,
    statusCallbacks,
    handleUpdateProfile,
  } = useAboutMeProfileController({ resolvedEnvId: envId, defaults, dispatchCommand });

  const { providerDirectory, providerAuth, onRefreshProviders } = useProviderAuthController({
    environmentId: envId,
    serverProviders,
    serverSettings: envSettings,
    clientSettings,
    onSaved: statusCallbacks.markSaved,
    onError: statusCallbacks.markError,
  });

  const canReadAccess = useEnvironmentScope(envId, AuthAccessReadScope);
  const canWriteSettings = useEnvironmentScope(envId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(envId, AuthProvidersManageScope);
  const general = mapGeneralFromSettings({
    clientSettings,
    serverSettings: loadedServerSettings,
    canWriteSettings,
    isDesktop: typeof window !== "undefined" && Boolean(window.desktopBridge),
  });
  const prefs = useSettingsPreferences({
    googleHostAccess: !activeEnv
      ? "disconnected"
      : canReadAccess && canWriteSettings
        ? "editable"
        : "restricted",
    canEditGeneralHostSettings: general.hostAccess === "editable",
    resolvedEnvId: envId,
    clientSettings,
    themeState,
    localGoogleAuth: props.localGoogleAuth,
    onUpdateProfile: handleUpdateProfile,
    ...statusCallbacks,
  });

  const { usageSummary, usageResolution } = resolveEnvironmentUsageSelection({
    environmentId: envId,
    selectedEnvironments: usageState.selectedEnvironments,
    isPending: usageState.isPending,
    isPartial: usageState.isPartial,
  });

  const { profile } = mapProfileFromProjection({
    activity: activeAttribution.response,
    domainProjection: domainProjection.state,
    personaAboutMe: effectiveAboutMeDoc,
    usageSummary,
    googleAccount: prefs.googleAccount,
    ...(usageResolution.completeness !== "unavailable"
      ? { usageCompleteness: usageResolution.completeness }
      : {}),
    defaultDisplayName: defaults.displayName,
    defaultHandle: defaults.handle,
    defaultLanguage: defaults.language,
    translate,
  });

  const serverCfg = activeEnv?.serverConfig ?? null;
  const hostBudgets = useHostBudgetControls({
    environmentId: envId,
    settings: loadedServerSettings,
    bots: domainProjection.state.bots,
    host: hostSnapshot,
    dispatchCommand,
    ...statusCallbacks,
  });

  const [canWriteAccess, canMaintain, canOperate] = [
    useEnvironmentScope(envId, AuthAccessWriteScope),
    useEnvironmentScope(envId, AuthEnvironmentMaintainScope),
    useEnvironmentScope(envId, AuthOrchestrationOperateScope),
  ];
  const backupActions = useBackupSettingsActions(
    envId,
    canMaintain && canOperate && canReadOrch,
    serverCfg?.shellRevealInFileManager === true,
  );
  const accessQuery = useEnvironmentQuery(
    envId && canReadAccess
      ? authEnvironment.accessChanges({ environmentId: envId, input: null })
      : null,
  );
  const hostStatus = resolveHostConnectionStatus(activeEnv?.connection.phase);
  const access =
    hostStatus === "online" && accessQuery.isSuccess && accessQuery.data?.type === "snapshot"
      ? accessQuery.data
      : null;
  const canPairClient = Boolean(envId && hostStatus === "online" && canWriteAccess && canReadOrch);
  const dbStorageQuery = useEnvironmentQuery(
    envId ? serverEnvironment.databaseStorage({ environmentId: envId, input: {} }) : null,
  );

  const actions = useSettingsActions({
    resolvedEnvId: envId,
    hostAddress: activeEnv?.displayUrl,
    serverConfig: serverCfg,
    projects,
    grants: domainProjection.state.grants,
    projectGrantRequests: domainProjection.state.projectGrantRequests,
    dispatchCommand,
    serverProviders,
    environmentSettings: envSettings,
    canWriteHostSettings: canWriteSettings && loadedServerSettings !== null,
    canManageProviders: canManageProviders && loadedServerSettings !== null,
    canManageProjects: envId !== null && canOperate,
    canWriteAccess,
    onUpdateProfile: handleUpdateProfile,
    ...statusCallbacks,
    onAddProjectFolderOverride: props.onAddProjectFolder,
    onOpenLogsOverride: props.onOpenLogs,
    onConfigureProviderOverride: props.onConfigureProvider,
    onRefreshStorage: () => {
      dbStorageQuery.refresh();
    },
  });

  const diagnostics = mapDiagnosticsFromResources({
    physicalResource,
    serverConfig: serverCfg,
    serverProviders,
    databaseStorage: dbStorageQuery.data,
    usage: usageResolution,
    translate,
  });
  const { copyToClipboard: copyDiag, isCopied: diagnosticsCopied } = useCopyToClipboard({
    onError: () => statusCallbacks.markError(gt("Could not copy diagnostics to clipboard.")),
  });
  const botNames = botNamesFromProjection(domainProjection.state.bots);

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
        extensionLibrary={
          props.onManageSkills
            ? {
                title: gt("Skills"),
                content: (
                  <ConnectedBotSkillsSection
                    state={
                      serverCfg && domainProjection.status === "ready"
                        ? domainProjection.state
                        : null
                    }
                    providers={serverCfg ? serverProviders : EMPTY_SERVER_PROVIDERS}
                    onManage={props.onManageSkills}
                    supported={serverCfg?.managedSkillsSupported}
                    writer={
                      envId && canWriteSettings && canOperate && canReadOrch
                        ? { environmentId: envId, dispatchCommand }
                        : undefined
                    }
                  />
                ),
              }
            : undefined
        }
        key={envId}
        {...prefs.surfaceHandlers}
        {...(loadedServerSettings && canWriteAccess ? prefs.deviceApprovalHandlers : {})}
        {...(loadedServerSettings && canWriteSettings ? prefs.backgroundHandlers : {})}
        {...actions.surfaceHandlers}
        rowNavigation={props.rowNavigation}
        activeSection={props.activeSection}
        defaultSection={props.defaultSection}
        onSelectSection={props.onSelectSection}
        onSelectNavSection={props.onSelectNavSection}
        autosaveError={autosaveError}
        renderLocalMonitoring={(openHostDiagnostics) => (
          <WorkspaceMonitoringSettings
            environmentId={envId}
            onOpenHostDiagnostics={openHostDiagnostics}
            hostSnapshot={hostSnapshot}
          />
        )}
        automationsSlot={props.automationsSlot}
        sourceAlertsSlot={props.sourceAlertsSlot}
        onClose={props.onClose}
        autosaveStatus={autosaveStatus}
        general={general}
        profile={{
          ...profile,
          stats: {
            ...profile.stats,
            tokensWindowLabel: gt("Tokens ({days}d)", { days: String(usageWindowDays) }),
          },
        }}
        onUpdateProfile={handleUpdateProfile}
        onUploadAvatar={() => avatarInputRef.current?.click()}
        appearance={mapAppearanceFromSettings({
          base: {
            theme: themeState.presetThemeId ?? DEFAULT_EXODUS_THEME_ID,
            typographyScale: themeState.typographyScale ?? "default",
            reducedMotion: themeState.reducedMotion ?? false,
          },
          clientSettings,
        })}
        customThemes={themeState.customThemes}
        activeCustomThemeId={themeState.activeCustomThemeId}
        locale={i18n.locale.startsWith("zh") ? "zh" : "en"}
        onLocaleChange={(nextLocale) => {
          persistGTLocale(nextLocale);
          setActiveLocale(nextLocale);
          prefs.updateClientPref({ language: nextLocale });
        }}
        models={mapModelsFromProviders({
          providers: serverProviders,
          serverSettings: loadedServerSettings,
          clientSettings,
        })}
        providerDirectory={providerDirectory}
        providerAuth={canManageProviders ? providerAuth : undefined}
        onRefreshRuntime={onRefreshProviders}
        spaces={mapSpacesFromStore(spaceSnapshot, store.registry, translate).spaces}
        onRestoreDefaultSpaces={() => {
          controller.resetDefaultSpace();
          statusCallbacks.markSaved();
        }}
        onRenameSpace={(spaceId, name) =>
          controller.renameSpace(spaceId, name) && statusCallbacks.markSaved()
        }
        onDeleteSpace={(spaceId) => {
          const t = spaceSnapshot.spaces.find((s) => s.id === spaceId);
          void ensureLocalApi()
            .dialogs.confirm(
              t
                ? gt("Remove space {name}? Saved layout for this space will be deleted.", {
                    name: t.name,
                  })
                : gt("Remove this space?"),
              { variant: "destructive" },
            )
            .then((ok) => ok && controller.deleteSpace(spaceId) && statusCallbacks.markSaved());
        }}
        spaceNavigation={{
          sections: spaceSnapshot.effectiveLayout.navigation.sections,
          syncPending: spaceSnapshot.layoutSync === "pending",
          edit: controller.editNavigation,
        }}
        onManageViews={props.onManageViews}
        onMoveSpace={(id, direction) =>
          controller.moveSpace(id, direction) && statusCallbacks.markSaved()
        }
        projects={projectSettings}
        partnerFilesSlot={
          envId && envId === primaryEnvId && canReadOrch ? (
            <PartnerFilesSection
              key={envId}
              onOpen={(botId) => {
                if (store.addViewToResources({ kind: "daily-files", botId })) props.onClose();
              }}
            />
          ) : null
        }
        issueTrackersSlot={
          envId === null ? null : <IssueTrackerSettingsSection environmentId={envId} />
        }
        usage={{
          ...mapUsageFromSummary({
            windowDays: usageWindowDays,
            usageSummary,
            usageResolution,
            isLoading: usageState.isPending,
            attribution: activeAttribution,
            botNames,
            bots: domainProjection.state.bots,
            providers: serverProviders,
            quotaProbe: quotas.probe,
          }),
          preferences: mapUsagePreferences(
            loadedServerSettings,
            canWriteSettings ? prefs.updateUsagePreferences : undefined,
          ),
          budgets: hostBudgets.budgets,
        }}
        onRefreshProviderQuotas={quotas.refresh}
        onChangeUsageWindow={(days: UsageWindowDays) => {
          setUsageWindowDays(days);
          setUsageWindow(makeWindow(days, undefined, "day"));
        }}
        onRefreshUsage={() => {
          refreshAttribution();
          void usageState.refresh(usageWindow);
        }}
        onRefreshUsageRates={() =>
          envId &&
          void refreshUsageRates({ environmentId: envId, input: {} }).then(
            (r) => r._tag === "Success" && void usageState.refresh(usageWindow),
          )
        }
        admissionSlot={<AdmissionSettingsPanel {...hostBudgets.admission} />}
        hostResourcesSlot={
          <HostResourcePanel
            environmentId={envId}
            botNames={botNames}
            runBotIds={runBotIdsFromAttribution(activeAttribution.response)}
          />
        }
        devices={mapDevicesFromHost({
          hostName: activeEnv?.label,
          hostAddress: activeEnv?.displayUrl,
          hostStatus,
          serverVersion: serverCfg?.environment.serverVersion ?? null,
          canPairClient,
          canRevoke: canWriteAccess,
          pairedDevices: mapPairedDevicesFromAccess(access, gt),
          pairingLinks: access?.payload.pairingLinks,
          clientSettings,
          serverSettings: loadedServerSettings,
          translate,
        })}
        environmentId={envId}
        environmentLabel={activeEnv?.label}
        backupActions={backupActions}
        deviceHostsSlot={
          envId ? (
            <DeviceHostsSettingsSection
              environmentId={envId}
              store={store}
              onOpenView={props.onClose}
            />
          ) : null
        }
        connectDevices={mapConnectDevicesFromAccess(access)}
        keybindings={keybindingRowsFromConfig(serverCfg?.keybindings)}
        diagnostics={diagnostics}
        onCopyDiagnostics={() => {
          const text =
            diagnostics.diagnosticsSummaryText ??
            diagnostics.extraMetrics
              ?.map((r) => `${r.label}: ${r.sizeLabel}${r.detail ? ` (${r.detail})` : ""}`)
              .join("\n");
          if (text) copyDiag(text, undefined);
        }}
        diagnosticsCopied={diagnosticsCopied}
      />
      <AddProjectFolderDialog
        key={`project-folder:${envId}`}
        open={canOperate && actions.addProjectOpen}
        onOpenChange={actions.setAddProjectOpen}
        environmentId={envId}
        onSubmit={actions.registerProjectFolder}
      />
      <ProviderConfigDialog
        key={JSON.stringify([envId, actions.configuringProvider?.instanceId])}
        open={
          canManageProviders &&
          loadedServerSettings !== null &&
          actions.configuringProvider !== null
        }
        onOpenChange={(nextOpen) => !nextOpen && actions.setConfiguringProviderId(null)}
        environmentId={envId}
        provider={actions.configuringProvider}
        idleCompactionOverride={actions.configuringIdleCompaction}
        onToggleEnabled={actions.handleToggleProviderEnabled}
        onChangeIdleCompaction={actions.handleChangeProviderIdleCompaction}
      />
      <PairNewClientDialog
        key={`${envId}:${canPairClient && actions.pairClientOpen}`}
        canOperate={canOperate}
        open={canPairClient && actions.pairClientOpen}
        onOpenChange={actions.setPairClientOpen}
        onIssueCredential={actions.handleCreatePairingCredential}
      />
      <LocalGoogleSignInDialog
        key={`google-sign-in:${envId}`}
        open={prefs.localGoogleDialogOpen}
        onOpenChange={prefs.setLocalGoogleDialogOpen}
        onSubmitOAuth={
          props.localGoogleAuth?.startSignIn || envId !== null
            ? ({ clientId }) => prefs.startHostGoogleOAuth({ clientId })
            : undefined
        }
      />
    </SettingsFocusBoundary>
  );
}
