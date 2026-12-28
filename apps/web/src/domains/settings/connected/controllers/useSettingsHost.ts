import { RegistryContext, useAtomValue } from "@effect/atom-react";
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
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { makeWindow } from "@exodus/shared/usageFormat";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { use, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  getAppearanceRuntimeServerSnapshot,
  getAppearanceRuntimeSnapshot,
  subscribeAppearanceRuntime,
} from "~/appearance/themeRuntime";
import { useEnvironmentScope } from "~/environments/access";
import { environmentProjects } from "~/environments/workspace/projects";
import { environmentPresentations, useEnvironments } from "~/environments/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/environments/server";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { getI18nSnapshot, subscribeI18n } from "~/i18n/runtime";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { useSettingsNavigation } from "../../SettingsSurface";
import type {
  SettingsNavSectionId,
  SettingsRowNavigation,
  SettingsSectionId,
  UsageWindowDays,
} from "../../settingsTypes";
import { useSettingsActions } from "./useSettingsActions";
import { useSettingsPreferences, type LocalGoogleAuthController } from "./useSettingsPreferences";
import { useAboutMeProfileController } from "../profileAutosave";
import {
  mapGeneralFromSettings,
  mapProfileFromProjection,
  mapProjectsFromState,
  resolveHostConnectionStatus,
} from "../settingsProjection";
import { type SpacesController } from "../spacesController";
import { isDesktopPlatform } from "~/platform/platformBridge";
const IDLE_READ = Atom.make(null);
const EMPTY_SERVER_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("web-connected-settings:empty-server-settings"),
);

export interface ConnectedSettingsOverlayProps {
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

export type HostProps = ConnectedSettingsOverlayProps & {
  readonly envId: EnvironmentId | null;
  readonly primaryEnvId: EnvironmentId | null;
};
export function useSettingsHost(props: HostProps) {
  const gt = useGT();
  const translate = useMessages();
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const { envId } = props;
  const navigation = useSettingsNavigation(
    props.activeSection,
    props.defaultSection,
    props.onManageSkills ? {} : undefined,
  );
  const { section } = navigation;
  const { environments } = useEnvironments();
  const connectedEnvs = environments.filter((e) => e.connection.phase === "connected");
  const activeEnv = connectedEnvs.find((e) => e.environmentId === envId);

  const store = props.spaceStore ?? defaultSpaceStore;
  const i18n = useSyncExternalStore(subscribeI18n, getI18nSnapshot);
  const themeState = useSyncExternalStore(
    subscribeAppearanceRuntime,
    getAppearanceRuntimeSnapshot,
    getAppearanceRuntimeServerSnapshot,
  );

  const clientSettings = useClientSettings();
  const activity = section === "profile" || section === "usage" || section === "diagnostics";
  const fields =
    section === "projects"
      ? (["bots", "grants", "projectGrantRequests", "workItems"] as const)
      : section === "extensions"
        ? (["bots", "managedSkills", "skillConfigs"] as const)
        : activity || section === "account"
          ? (["bots", "conversations"] as const)
          : null;
  const domainProjection = useExodusDomainProjection(fields ? envId : null, fields ?? undefined);
  const canReadOrch = useEnvironmentScope(envId, AuthOrchestrationReadScope);
  const providersByEnv = useAtomValue<Atom.Type<
    typeof environmentPresentations.providersByEnvironmentAtom
  > | null>(
    activity || section === "models" || section === "backup" || section === "extensions"
      ? environmentPresentations.providersByEnvironmentAtom
      : IDLE_READ,
  );
  const serverProviders = envId
    ? (providersByEnv?.get(envId) ?? EMPTY_SERVER_PROVIDERS)
    : EMPTY_SERVER_PROVIDERS;
  const loadedServerSettings = useAtomValue(
    envId ? serverEnvironment.settingsValueAtom(envId) : EMPTY_SERVER_SETTINGS_ATOM,
  );
  // Do not offer worktree cleanup or budget edits from a fabricated snapshot.
  const envSettings = loadedServerSettings ?? DEFAULT_SERVER_SETTINGS;
  const projectList = useAtomValue<Atom.Type<typeof environmentProjects.projectsAtom> | null>(
    section === "projects" ? environmentProjects.projectsAtom : IDLE_READ,
  );
  const projectSettings =
    projectList === null
      ? null
      : mapProjectsFromState({
          environmentId: envId,
          projects: projectList,
          domainProjection: domainProjection.state,
          serverSettings: loadedServerSettings,
          translate,
        });

  const [usageWindowDays, setUsageWindowDays] = useState<UsageWindowDays>(90);
  const [usageWindow, setUsageWindow] = useState(() => makeWindow(90, undefined, "day"));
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

  const canReadAccess = useEnvironmentScope(envId, AuthAccessReadScope);
  const canWriteSettings = useEnvironmentScope(envId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(envId, AuthProvidersManageScope);
  const general = mapGeneralFromSettings({
    clientSettings,
    serverSettings: loadedServerSettings,
    canWriteSettings,
    isDesktop: isDesktopPlatform(),
  });
  const prefs = useSettingsPreferences({
    googleHostAccess:
      section !== "account" || !activeEnv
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

  const profileInput = {
    domainProjection: domainProjection.state,
    personaAboutMe: effectiveAboutMeDoc,
    googleAccount: prefs.googleAccount,
    defaultDisplayName: defaults.displayName,
    defaultHandle: defaults.handle,
    defaultLanguage: defaults.language,
    translate,
  };
  const { profile } = mapProfileFromProjection(profileInput);
  const serverCfg = activeEnv?.serverConfig ?? null;
  const [canWriteAccess, canMaintain, canOperate] = [
    useEnvironmentScope(envId, AuthAccessWriteScope),
    useEnvironmentScope(envId, AuthEnvironmentMaintainScope),
    useEnvironmentScope(envId, AuthOrchestrationOperateScope),
  ];
  const hostStatus = resolveHostConnectionStatus(activeEnv?.connection.phase);
  const canPairClient = Boolean(envId && hostStatus === "online" && canWriteAccess && canReadOrch);
  const registry = use(RegistryContext);
  const actions = useSettingsActions({
    resolvedEnvId: envId,
    hostAddress: activeEnv?.displayUrl,
    serverConfig: serverCfg,
    projects: projectSettings?.hostProjects ?? [],
    bots: domainProjection.state.bots,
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
      if (envId)
        registry.refresh(serverEnvironment.databaseStorage({ environmentId: envId, input: {} }));
    },
  });

  return {
    profileInput,
    props,
    gt,
    translate,
    avatarInputRef,
    envId,
    navigation,
    activeEnv,
    store,
    i18n,
    themeState,
    clientSettings,
    domainProjection,
    canReadOrch,
    serverProviders,
    loadedServerSettings,
    envSettings,
    projectSettings,
    usageWindowDays,
    setUsageWindowDays,
    usageWindow,
    setUsageWindow,
    dispatchCommand,
    autosaveStatus,
    autosaveError,
    statusCallbacks,
    handleUpdateProfile,
    canReadAccess,
    canWriteSettings,
    canManageProviders,
    general,
    prefs,
    profile,
    serverCfg,
    canWriteAccess,
    canMaintain,
    canOperate,
    hostStatus,
    canPairClient,
    actions,
  };
}
export type SettingsHost = ReturnType<typeof useSettingsHost>;
