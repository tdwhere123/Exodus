import type { ClientSettings, ServerProvider, ServerSettings } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useState } from "react";

import type { CustomExodusTheme } from "~/appearance/themeEngine";
import {
  applyCustomExodusTheme,
  applyExodusPresetTheme,
  clearCustomExodusTheme,
  loadPersistedExodusThemeState,
  persistCustomExodusTheme,
  removePersistedCustomExodusTheme,
  type AppearanceRuntimeSnapshot,
} from "~/appearance/themeRuntime";
import { useCloudAccount } from "~/cloud/clerk/cloudAccountContext";
import {
  updateClientSettings,
  useUpdateEnvironmentSettings,
} from "~/state/settings/clientSettings";
import { isExodusThemeId, type ExodusThemeId } from "~/ui/theme";
import type {
  AppearanceSettingsData,
  BackgroundActivityProfilePreference,
  GeneralSettingsData,
  GoogleAccountState,
  SpeechSettingsPatch,
  UserProfilePatch,
} from "../settingsTypes";
import { buildModelFavoritePatch, buildModelVisibilityPatch } from "./settingsProjection";

/**
 * Modular local-first Google OAuth bridge for cloudless mode (ready for host `account.*` RPCs).
 */
export interface LocalGoogleAuthController {
  readonly account: GoogleAccountState | null;
  readonly startSignIn?: (input?: { readonly clientId?: string }) => Promise<{
    readonly ok: boolean;
    readonly error?: string;
  }> | void;
  readonly signOut?: () => Promise<void> | void;
}

export interface UseSettingsPreferencesOptions {
  readonly resolvedEnvId: EnvironmentId | null;
  readonly clientSettings: ClientSettings;
  readonly environmentSettings: ServerSettings;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly themeState: AppearanceRuntimeSnapshot;
  readonly localGoogleAuth?: LocalGoogleAuthController | undefined;
  readonly onUpdateProfile: (patch: UserProfilePatch) => void;
  readonly markSaved: () => void;
  readonly markError: (message: string) => void;
  readonly setSaving: () => void;
}

export function useSettingsPreferences(options: UseSettingsPreferencesOptions) {
  const gt = useGT();
  const cloudAccount = useCloudAccount();
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(options.resolvedEnvId);
  const [localGoogleDialogOpen, setLocalGoogleDialogOpen] = useState(false);

  const updateClientPref = (patch: Parameters<typeof updateClientSettings>[0]) => {
    void updateClientSettings(patch);
    options.markSaved();
  };

  const handleChangeGeneral = (patch: Partial<GeneralSettingsData>) => {
    const clientPatch: Record<string, unknown> = {};
    const serverPatch: Record<string, unknown> = {};

    if (patch.sendShortcut !== undefined) clientPatch.sendShortcut = patch.sendShortcut;
    if (patch.followUpBehavior !== undefined) clientPatch.followUpBehavior = patch.followUpBehavior;
    if (patch.toolCallVisibility !== undefined) {
      clientPatch.toolCallVisibility = patch.toolCallVisibility;
    }
    if (patch.notificationMode !== undefined) clientPatch.notificationMode = patch.notificationMode;
    if (patch.inAppNotificationsEnabled !== undefined) {
      clientPatch.inAppNotificationsEnabled = patch.inAppNotificationsEnabled;
    }
    if (patch.confirmQuit !== undefined) clientPatch.confirmQuit = patch.confirmQuit;
    if (patch.confirmTerminalClose !== undefined) {
      clientPatch.confirmTerminalClose = patch.confirmTerminalClose;
    }

    if (patch.promptSuggestionsEnabled !== undefined) {
      serverPatch.promptSuggestionsEnabled = patch.promptSuggestionsEnabled;
    }
    if (patch.keepAwakeWhileAgentsWork !== undefined) {
      serverPatch.keepAwakeWhileAgentsWork = patch.keepAwakeWhileAgentsWork;
    }

    if (Object.keys(clientPatch).length > 0) {
      updateClientPref(clientPatch as Parameters<typeof updateClientSettings>[0]);
    }
    if (Object.keys(serverPatch).length > 0 && options.resolvedEnvId) {
      options.setSaving();
      updateEnvironmentSettings(serverPatch, {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update host setting.")),
      });
    }
  };

  const handleChangeAppearancePreference = (patch: Partial<AppearanceSettingsData>) => {
    const clientPatch: Record<string, unknown> = {};
    if (patch.chatWidth !== undefined) clientPatch.chatWidth = patch.chatWidth;
    if (patch.timestampFormat !== undefined) clientPatch.timestampFormat = patch.timestampFormat;
    if (patch.mathRenderingEnabled !== undefined) {
      clientPatch.mathRenderingEnabled = patch.mathRenderingEnabled;
    }
    if (patch.fontSizeCode !== undefined) clientPatch.fontSizeCode = patch.fontSizeCode;
    if (patch.fontSizeTerminal !== undefined) clientPatch.fontSizeTerminal = patch.fontSizeTerminal;
    if (patch.wordWrap !== undefined) clientPatch.wordWrap = patch.wordWrap;
    if (patch.diffLayout !== undefined) clientPatch.diffLayout = patch.diffLayout;
    if (patch.diffColorScheme !== undefined) clientPatch.diffColorScheme = patch.diffColorScheme;
    if (patch.diffIgnoreWhitespace !== undefined) {
      clientPatch.diffIgnoreWhitespace = patch.diffIgnoreWhitespace;
    }
    if (Object.keys(clientPatch).length > 0) {
      updateClientPref(clientPatch as Parameters<typeof updateClientSettings>[0]);
    }
  };

  const handleChangeTheme = (themeId: ExodusThemeId) => {
    if (!isExodusThemeId(themeId)) return;
    applyExodusPresetTheme(themeId);
    options.markSaved();
  };

  const handleSelectCustomTheme = (themeId: string | null) => {
    if (themeId === null) {
      clearCustomExodusTheme(options.themeState.presetThemeId);
      options.markSaved();
      return;
    }
    const found =
      options.themeState.customThemes.find((item) => item.id === themeId) ??
      loadPersistedExodusThemeState().customThemes.find((item) => item.id === themeId);
    if (!found) return;
    applyCustomExodusTheme(found);
    options.markSaved();
  };

  const handleSaveCustomTheme = (theme: CustomExodusTheme) => {
    persistCustomExodusTheme(theme, { activate: true });
    options.markSaved();
  };

  const handleDeleteCustomTheme = (themeId: string) => {
    removePersistedCustomExodusTheme(themeId, options.themeState.presetThemeId);
    options.markSaved();
  };

  const handleToggleModelVisibility = (modelId: string, visible: boolean) => {
    const patch = buildModelVisibilityPatch({
      modelId,
      visible,
      providers: options.serverProviders,
      serverSettings: options.environmentSettings,
      clientSettings: options.clientSettings,
    });
    if (patch) updateClientPref(patch);
  };

  const handleToggleModelFavorite = (modelId: string) => {
    const patch = buildModelFavoritePatch({
      modelId,
      providers: options.serverProviders,
      serverSettings: options.environmentSettings,
      clientSettings: options.clientSettings,
    });
    if (patch) updateClientPref(patch);
  };

  const handleChangeSpeechSettings = (patch: SpeechSettingsPatch) => {
    const clientPatch: Record<string, unknown> = {};
    const serverPatch: Record<string, unknown> = {};
    if (patch.speechEnabled !== undefined) clientPatch.speechStreaming = patch.speechEnabled;
    if (patch.speechLanguage !== undefined) clientPatch.speechLanguage = patch.speechLanguage;
    if (patch.voiceMicrophone !== undefined) {
      clientPatch.voiceMicrophone = patch.voiceMicrophone;
      clientPatch.voiceMicrophones = patch.voiceMicrophone
        ? [{ kind: "device", deviceId: patch.voiceMicrophone, label: patch.voiceMicrophone }]
        : [{ kind: "default" }];
    }
    if (patch.voiceShortcutMode !== undefined) {
      clientPatch.voiceShortcutMode = patch.voiceShortcutMode;
    }
    if (patch.speechRemoveFillerWords !== undefined) {
      clientPatch.speechRemoveFillerWords = patch.speechRemoveFillerWords;
    }
    if (patch.speechCustomWords !== undefined) {
      clientPatch.speechCustomWords = patch.speechCustomWords.map((term) => ({
        term,
        aliases: [],
      }));
    }
    if (patch.speechModelId !== undefined) serverPatch.speechModelId = patch.speechModelId;
    if (patch.speechAcceleration !== undefined) {
      serverPatch.speechAcceleration = patch.speechAcceleration;
    }

    if (Object.keys(clientPatch).length > 0) {
      updateClientPref(clientPatch as Parameters<typeof updateClientSettings>[0]);
    }
    if (Object.keys(serverPatch).length > 0 && options.resolvedEnvId) {
      options.setSaving();
      updateEnvironmentSettings(serverPatch, {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update voice setting.")),
      });
    }
  };

  const handleToggleConnectDeviceApproval = (enabled: boolean) => {
    if (!options.resolvedEnvId) return;
    options.setSaving();
    updateEnvironmentSettings(
      { requireConnectDeviceApproval: enabled },
      {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update device approval setting.")),
      },
    );
  };

  const handleChangeBackgroundActivityProfile = (profile: BackgroundActivityProfilePreference) => {
    if (!options.resolvedEnvId) return;
    options.setSaving();
    updateEnvironmentSettings(
      { backgroundActivityProfile: profile },
      {
        onSaved: options.markSaved,
        onFailed: () => options.markError(gt("Could not update background activity profile.")),
      },
    );
  };

  const googleAccount: GoogleAccountState =
    cloudAccount.available && cloudAccount.signedIn
      ? {
          signedIn: true,
          email: cloudAccount.email,
          displayName: cloudAccount.displayName,
          photoUrl: cloudAccount.photoUrl,
          source: "clerk",
        }
      : options.localGoogleAuth?.account?.signedIn
        ? {
            ...options.localGoogleAuth.account,
            source: "local",
          }
        : { signedIn: false };

  const handleSignInGoogle = () => {
    if (cloudAccount.available && cloudAccount.signInWithGoogle) {
      cloudAccount.signInWithGoogle();
      return;
    }
    if (options.localGoogleAuth?.startSignIn) {
      void options.localGoogleAuth.startSignIn();
      return;
    }
    setLocalGoogleDialogOpen(true);
  };

  const handleSignOutGoogle = () => {
    if (googleAccount.source === "clerk" && cloudAccount.signOut) {
      void cloudAccount.signOut().catch(() => {
        options.markError(gt("Could not sign out of Google account."));
      });
      return;
    }
    if (options.localGoogleAuth?.signOut) {
      void Promise.resolve(options.localGoogleAuth.signOut()).catch(() => {
        options.markError(gt("Could not sign out of Google account."));
      });
    }
  };

  const handleSyncGoogleAvatar = () => {
    if (!googleAccount.signedIn || !googleAccount.photoUrl) return;
    options.onUpdateProfile({ avatarUrl: googleAccount.photoUrl });
  };

  return {
    localGoogleDialogOpen,
    setLocalGoogleDialogOpen,
    googleAccount,
    updateClientPref,
    handleChangeGeneral,
    handleChangeAppearancePreference,
    handleChangeTheme,
    handleSelectCustomTheme,
    handleSaveCustomTheme,
    handleDeleteCustomTheme,
    handleToggleModelVisibility,
    handleToggleModelFavorite,
    handleChangeSpeechSettings,
    handleToggleConnectDeviceApproval,
    handleChangeBackgroundActivityProfile,
    handleSignInGoogle,
    handleSignOutGoogle,
    handleSyncGoogleAvatar,
  };
}
