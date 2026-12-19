import { useAtomValue } from "@effect/atom-react";
import { useEnvironments } from "~/environments/environments";
import { primaryEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { EMPTY_SERVER_PROVIDERS } from "~/environments/server";
import { SettingsFocusBoundary } from "../focus/SettingsFocusBoundary";
import { SettingsLayout } from "../SettingsSurface";
import { ConnectedBotSkillsSection } from "./ConnectedBotSkillsSection";
import {
  useSettingsHost,
  type ConnectedSettingsOverlayProps,
  type HostProps,
} from "./controllers/useSettingsHost";
export type { LocalGoogleAuthController } from "./controllers/useSettingsPreferences";
import { AddProjectFolderDialog } from "../fields/WorkbenchFolderDialog";
import {
  LocalGoogleSignInDialog,
  PairNewClientDialog,
  ProviderConfigDialog,
} from "./SettingsActionDialogs";
import { ConnectedSection } from "./ConnectedSettingsSection";
export { ConnectedWorkspaceCapabilityDirectory } from "./ConnectedWorkspaceCapabilityDirectory";
export { saveAboutMeProfile, useWorkspaceAvatarUrl } from "./profileAutosave";
export function ConnectedSettingsOverlay(props: ConnectedSettingsOverlayProps) {
  const primaryEnvId = useAtomValue(primaryEnvironmentIdAtom);
  const { environments } = useEnvironments();
  const connectedEnvs = environments.filter((e) => e.connection.phase === "connected");
  const envId = props.environmentId ?? primaryEnvId ?? connectedEnvs[0]?.environmentId ?? null;
  return <EnvironmentSettings key={envId} {...props} envId={envId} primaryEnvId={primaryEnvId} />;
}

function EnvironmentSettings(props: HostProps) {
  const host = useSettingsHost(props);
  const {
    gt,
    avatarInputRef,
    envId,
    navigation,
    domainProjection,
    canReadOrch,
    serverProviders,
    loadedServerSettings,
    dispatchCommand,
    autosaveStatus,
    autosaveError,
    canWriteSettings,
    canManageProviders,
    prefs,
    profile,
    serverCfg,
    canOperate,
    canPairClient,
    actions,
  } = host;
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
      <SettingsLayout
        navigation={navigation}
        renderSection={(section, onOpen) => (
          <ConnectedSection host={host} section={section} onOpen={onOpen} />
        )}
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
        rowNavigation={props.rowNavigation}
        onSelectSection={props.onSelectSection}
        onSelectNavSection={props.onSelectNavSection}
        autosaveError={autosaveError}
        onClose={props.onClose}
        autosaveStatus={autosaveStatus}
        profile={profile}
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
