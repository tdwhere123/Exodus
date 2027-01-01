import {
  useSettingsActivity,
  useStorageDiagnostics,
  useHostSample,
} from "./controllers/settingsActivity";
import { createBackupCommands } from "@exodus/client-runtime/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import { makeWindow } from "@exodus/shared/usageFormat";
import { T } from "gt-react";
import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { AdmissionSettingsPanel } from "~/domains/environment/resources/AdmissionSettingsPanel";
import { WorkspaceMonitoringSettings } from "~/domains/work/automation/GlobalAutomationsList";
import { authEnvironment } from "~/environments/access";
import { shellEnvironment } from "~/environments/shell";
import { ensureLocalApi } from "~/host/localApi";
import { setActiveLocale } from "~/i18n/messages";
import { persistGTLocale } from "~/i18n/runtime";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { type SpaceStore } from "~/space/spaceStore";
import { FormSection } from "~/ui/form/FormSection";
import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { Button } from "~/ui/primitives/button";
import { DEFAULT_EXODUS_THEME_ID } from "~/ui/theme";
import { PartnerFilesSection } from "../sections/storage/PartnerFilesSection";
import { mapConnectDevicesFromAccess, mapPairedDevicesFromAccess } from "../hostBudgetControls";
import type { BackupSettingsActions } from "../sections/storage/backupActions";
import { HostResourcePanel } from "../sections/HostResourcePanel";
import { IssueTrackerSettingsSection } from "../sections/IssueTrackerSettingsSection";
import { AccountSettingsSection, PersonalCenterSection } from "../PersonalCenterSection";
import { GeneralSettingsSection } from "../GeneralSettingsSection";
import { AppearanceSection } from "../AppearanceSection";
import { KeyboardShortcutsSection } from "../fields/KeyboardShortcutsSection";
import { ProvidersModelsSection } from "../ProvidersModelsSection";
import {
  SpacesSettingsSection,
  DevicesSettingsSection,
  ProjectsSettingsSection,
  DiagnosticsSettingsSection,
} from "../WorkspaceSections";
import { BackupSettingsSection } from "../sections/BackupSettingsSection";
import { UsageSettingsSection } from "../UsageSettingsSection";
import { AutomationSettingsPane } from "../SettingsSurface";
import type { SettingsSectionId, UsageWindowDays } from "../settingsTypes";
import { useProviderAuthController } from "./useProviderAuthController";
import {
  keybindingRowsFromConfig,
  mapAppearanceFromSettings,
  mapDevicesFromHost,
  mapModelsFromProviders,
  mapProfileFromProjection,
  mapSpacesFromStore,
  runBotIdsFromAttribution,
} from "./settingsProjection";
import { createSpacesController } from "./spacesController";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import type { RemoteAccessStatus, UpdateRemoteAccessInput } from "@exodus/contracts/host";
import { remoteAccessEnvironment } from "~/environments/environments";
import { RemoteAccessConfigModal } from "../devices/RemoteAccessConfigModal";
import type { SettingsHost } from "./controllers/useSettingsHost";
import { isDesktopPlatform } from "~/platform/platformBridge";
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

const idleRemoteStatusAtom = Atom.make(AsyncResult.initial<RemoteAccessStatus>());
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
    ...(isDesktopPlatform()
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

type SectionProps = { readonly host: SettingsHost };
type NavigationProps = SectionProps & { readonly onOpen: (section: SettingsSectionId) => void };
function ConnectedModels({ host }: SectionProps) {
  const {
    actions,
    envId,
    serverProviders,
    loadedServerSettings,
    envSettings,
    statusCallbacks,
    canManageProviders,
  } = host;
  const { providerDirectory, providerAuth, onRefreshProviders } = useProviderAuthController({
    environmentId: envId,
    serverProviders,
    serverSettings: envSettings,
    onSaved: statusCallbacks.markSaved,
    onError: statusCallbacks.markError,
  });

  return (
    <ProvidersModelsSection
      {...actions.surfaceHandlers}
      models={mapModelsFromProviders({
        providers: serverProviders,
        serverSettings: loadedServerSettings,
      })}
      providerDirectory={providerDirectory}
      providerAuth={canManageProviders ? providerAuth : undefined}
      onRefreshRuntime={onRefreshProviders}
    />
  );
}

function ConnectedSpaces({ host }: SectionProps) {
  const { props, gt, translate, store, statusCallbacks } = host;
  const controller = props.spacesController ?? createSpacesController(store);
  const spaceSnapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return (
    <SpacesSettingsSection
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
    />
  );
}

function ConnectedDiagnostics({ host }: SectionProps) {
  const { actions, gt, envId, statusCallbacks } = host;
  const { hostBudgets, activeAttribution, botNames, physicalResource, usageResolution } =
    useSettingsActivity(host, "diagnostics");
  const diagnostics = useStorageDiagnostics(host, physicalResource, usageResolution);
  const { copyToClipboard: copyDiag, isCopied: diagnosticsCopied } = useCopyToClipboard({
    onError: () => statusCallbacks.markError(gt("Could not copy diagnostics to clipboard.")),
  });
  return (
    <DiagnosticsSettingsSection
      {...actions.surfaceHandlers}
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
      admissionSlot={<AdmissionSettingsPanel {...hostBudgets.admission} />}
      hostResourcesSlot={
        <HostResourcePanel
          environmentId={envId}
          botNames={botNames}
          runBotIds={runBotIdsFromAttribution(activeAttribution.response)}
        />
      }
    />
  );
}

function ConnectedDevices({ host }: SectionProps) {
  const {
    actions,
    props,
    gt,
    translate,
    envId,
    activeEnv,
    store,
    clientSettings,
    loadedServerSettings,
    canReadAccess,
    canWriteSettings,
    prefs,
    serverCfg,
    canWriteAccess,
    hostStatus,
    canPairClient,
  } = host;
  const accessQuery = useEnvironmentQuery(
    envId && canReadAccess
      ? authEnvironment.accessChanges({ environmentId: envId, input: null })
      : null,
  );
  const access =
    hostStatus === "online" && accessQuery.isSuccess && accessQuery.data?.type === "snapshot"
      ? accessQuery.data
      : null;
  const devices = mapDevicesFromHost({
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
  });
  const [remoteModalOpen, setRemoteModalOpen] = useState(false);
  const remoteStatusResult = useAtomValue(
    envId
      ? remoteAccessEnvironment.status({ environmentId: envId, input: {} })
      : idleRemoteStatusAtom,
  );
  const remoteAccessStatus: RemoteAccessStatus | null = AsyncResult.isSuccess(remoteStatusResult)
    ? remoteStatusResult.value
    : null;
  const configureRemoteAccess = useAtomCommand(remoteAccessEnvironment.configure, {
    reportFailure: false,
  });
  const handleSaveRemoteAccess = async (input: UpdateRemoteAccessInput) => {
    if (!envId) return { ok: false as const, message: gt("Connect to the host first.") };
    const res = await configureRemoteAccess({ environmentId: envId, input });
    if (res._tag === "Success") return { ok: true as const };
    return {
      ok: false as const,
      message: gt("Could not update remote access. Check the domain or token."),
    };
  };
  return (
    <>
      <DevicesSettingsSection
        remoteAccessStatus={remoteAccessStatus}
        onConfigureRemoteAccess={canWriteSettings ? () => setRemoteModalOpen(true) : undefined}
        {...prefs.surfaceHandlers}
        {...actions.surfaceHandlers}
        {...(loadedServerSettings && canWriteAccess ? prefs.deviceApprovalHandlers : {})}
        {...(loadedServerSettings && canWriteSettings ? prefs.backgroundHandlers : {})}
        devices={devices}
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
      />
      <RemoteAccessConfigModal
        open={remoteModalOpen}
        onOpenChange={setRemoteModalOpen}
        status={remoteAccessStatus}
        onSave={handleSaveRemoteAccess}
      />
    </>
  );
}

function ConnectedUsage({ host }: SectionProps) {
  const { envId, setUsageWindowDays, usageWindow, setUsageWindow } = host;
  const { usageState, quotas, refreshAttribution, refreshUsageRates, usage } = useSettingsActivity(
    host,
    "usage",
  );
  return (
    <UsageSettingsSection
      usage={usage}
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
    />
  );
}

function ConnectedBackup({ host, onOpen }: NavigationProps) {
  const { props, envId, activeEnv, canReadOrch, serverCfg, canMaintain, canOperate, actions } =
    host;
  const diagnostics = useStorageDiagnostics(host);
  const backupActions = useBackupSettingsActions(
    envId,
    canMaintain && canOperate && canReadOrch,
    serverCfg?.shellRevealInFileManager === true,
  );
  return (
    <BackupSettingsSection
      environmentLabel={activeEnv?.label}
      diagnostics={diagnostics}
      actions={
        backupActions && {
          ...backupActions,
          ...(envId &&
            envId === props.primaryEnvId &&
            canReadOrch && { openCompanionFiles: () => onOpen("projects") }),
        }
      }
      {...(actions.surfaceHandlers.onReclaimDatabase && {
        onReclaimDatabase: actions.surfaceHandlers.onReclaimDatabase,
      })}
    />
  );
}

export function ConnectedSection({
  host,
  onOpen,
  section,
}: NavigationProps & { readonly section: SettingsSectionId }) {
  const {
    props,
    gt,
    translate,
    avatarInputRef,
    envId,
    activeEnv,
    store,
    i18n,
    themeState,
    clientSettings,
    canReadOrch,
    loadedServerSettings,
    projectSettings,
    handleUpdateProfile,
    profileLoaded,
    profileLoadError,
    retryProfileLoad,
    profileSaveError,
    general,
    prefs,
    profile,
    serverCfg,
    canWriteAccess,
    hostStatus,
    canPairClient,
    actions,
  } = host;
  switch (section) {
    case "shortcuts":
      return (
        <KeyboardShortcutsSection
          {...actions.surfaceHandlers}
          environmentId={envId}
          keybindings={keybindingRowsFromConfig(serverCfg?.keybindings)}
        />
      );
    case "account":
      return (
        <AccountSettingsSection
          {...prefs.surfaceHandlers}
          {...actions.surfaceHandlers}
          profile={profile}
          onUpdateProfile={handleUpdateProfile}
          profileLoaded={profileLoaded}
          profileError={profileLoadError ?? profileSaveError}
          onRetryProfile={profileLoadError ? retryProfileLoad : () => handleUpdateProfile({})}
          onUploadAvatar={() => avatarInputRef.current?.click()}
        />
      );
    case "appearance":
      return (
        <AppearanceSection
          {...prefs.surfaceHandlers}
          locale={i18n.locale.startsWith("zh") ? "zh" : "en"}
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
        />
      );
    case "models":
      return <ConnectedModels host={host} />;
    case "spaces":
      return <ConnectedSpaces host={host} />;
    case "projects":
      if (!projectSettings) return null;
      return (
        <>
          {envId && envId === props.primaryEnvId && canReadOrch ? (
            <PartnerFilesSection
              key={envId}
              onOpen={(botId) => {
                if (store.addViewToResources({ kind: "daily-files", botId })) props.onClose();
              }}
            />
          ) : null}
          <ProjectsSettingsSection
            {...actions.surfaceHandlers}
            projects={projectSettings}
            issueTrackersSlot={
              envId === null ? null : <IssueTrackerSettingsSection environmentId={envId} />
            }
          />
        </>
      );
    case "devices":
      return <ConnectedDevices host={host} />;
    case "general":
      return (
        <GeneralSettingsSection
          {...prefs.surfaceHandlers}
          environmentId={envId}
          environmentLabel={activeEnv?.label}
          devices={mapDevicesFromHost({
            hostName: activeEnv?.label,
            hostAddress: activeEnv?.displayUrl,
            hostStatus,
            serverVersion: serverCfg?.environment.serverVersion ?? null,
            canPairClient,
            canRevoke: canWriteAccess,
            pairedDevices: mapPairedDevicesFromAccess(null, gt),

            clientSettings,
            serverSettings: loadedServerSettings,
            translate,
          })}
          general={general}
          sourceAlertsSlot={props.sourceAlertsSlot}
          locale={i18n.locale.startsWith("zh") ? "zh" : "en"}
          onLocaleChange={(nextLocale) => {
            persistGTLocale(nextLocale);
            setActiveLocale(nextLocale);
            prefs.updateClientPref({ language: nextLocale });
          }}
        />
      );
    case "backup":
      return <ConnectedBackup host={host} onOpen={onOpen} />;
    case "profile":
      return <ConnectedProfile host={host} onOpen={onOpen} />;
    case "usage":
      return <ConnectedUsage host={host} />;
    case "diagnostics":
      return <ConnectedDiagnostics host={host} />;
    case "observation":
    case "automations":
      return (
        <AutomationSettingsPane
          section={section}
          onOpen={onOpen}
          settings={{
            environmentId: envId,
            automationsSlot: props.automationsSlot,
            renderLocalMonitoring: (openHostDiagnostics) => (
              <ConnectedMonitoring host={host} open={openHostDiagnostics} />
            ),
          }}
        />
      );
  }
}
function ConnectedMonitoring({ host, open }: SectionProps & { readonly open: () => void }) {
  const sample = useHostSample(host);
  return (
    <WorkspaceMonitoringSettings
      environmentId={host.envId}
      onOpenHostDiagnostics={open}
      onOpenView={host.props.onClose}
      hostSnapshot={sample}
    />
  );
}
function ConnectedProfile({ host, onOpen }: NavigationProps) {
  const { gt, usageWindowDays, profileInput } = host;
  const { usage, activeAttribution, usageResolution, usageSummary } = useSettingsActivity(
    host,
    "profile",
  );
  const { profile } = mapProfileFromProjection({
    ...profileInput,
    activity: activeAttribution.response,
    usageSummary,
    ...(usageResolution.completeness !== "unavailable"
      ? { usageCompleteness: usageResolution.completeness }
      : {}),
  });
  return (
    <PersonalCenterSection
      profile={{
        ...profile,
        stats: {
          ...profile.stats,
          tokensWindowLabel: gt("Tokens ({days}d)", { days: String(usageWindowDays) }),
        },
      }}
      usage={usage}
      onOpenAccount={() => onOpen("account")}
      onOpenUsage={() => onOpen("usage")}
    />
  );
}
