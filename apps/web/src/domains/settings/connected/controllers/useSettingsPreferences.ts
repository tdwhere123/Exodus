import type {
  ClientSettings,
  GoogleProfile,
  ServerProvider,
  ServerSettings,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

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
import { readLocalApi } from "~/host/localApi";
import { serverEnvironment } from "~/state/server";
import {
  updateClientSettings,
  useUpdateEnvironmentSettings,
} from "~/state/settings/clientSettings";
import { useAtomCommand } from "~/state/use-atom-command";
import { isExodusThemeId, type ExodusThemeId } from "~/ui/theme";
import type {
  AppearanceSettingsData,
  BackgroundActivityProfilePreference,
  GeneralSettingsData,
  GoogleAccountState,
  SpeechSettingsPatch,
  UserProfilePatch,
} from "../../settingsTypes";
import {
  feedbackForProfileRead,
  feedbackForSignInOutcome,
  feedbackForSignInStart,
  feedbackForSignInTimeout,
  feedbackForWaitPollFailure,
  type GoogleSignInPhase,
} from "../googleSignInFeedback";
import { reserveGoogleSignInPopup, type GoogleSignInPopup } from "../googleSignIn/popup";
import { buildModelFavoritePatch, buildModelVisibilityPatch } from "../settingsProjection";

/**
 * Modular local-first Google OAuth bridge for cloudless mode (ready for host `account.*` RPCs).
 */
export interface LocalGoogleAuthController {
  readonly account: GoogleAccountState | null;
  readonly startSignIn?: (input?: { readonly clientId?: string }) => Promise<{
    readonly ok: boolean;
    readonly error?: string;
    readonly reason?: "cancelled" | "unavailable" | "error";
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

async function openExternalAuthUrl(url: string): Promise<void> {
  const localApi = readLocalApi();
  if (localApi) {
    await localApi.shell.openExternal(url);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function googleProfileToAccountState(profile: GoogleProfile | null): GoogleAccountState | null {
  if (!profile?.signedIn) return null;
  return {
    signedIn: true,
    ...(profile.email !== undefined ? { email: profile.email } : {}),
    ...(profile.displayName !== undefined ? { displayName: profile.displayName } : {}),
    ...(profile.photoUrl !== undefined ? { photoUrl: profile.photoUrl } : {}),
    source: "local",
  };
}

export function useSettingsPreferences(options: UseSettingsPreferencesOptions) {
  const gt = useGT();
  const cloudAccount = useCloudAccount();
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(options.resolvedEnvId);
  const [localGoogleDialogOpen, setLocalGoogleDialogOpen] = useState(false);
  const [hostGoogleProfile, setHostGoogleProfile] = useState<GoogleProfile | null>(null);
  const [googlePhase, setGooglePhase] = useState<GoogleSignInPhase>("idle");
  const [profileReadFailed, setProfileReadFailed] = useState(false);
  const [awaitingGoogleCallback, setAwaitingGoogleCallback] = useState(false);
  const awaitingGoogleCallbackRef = useRef(false);
  const reservedGooglePopup = useRef<GoogleSignInPopup | null>(null);
  const [googleSignInNotice, setGoogleSignInNotice] = useState<string | null>(null);

  const setGoogleWait = (waiting: boolean) => {
    awaitingGoogleCallbackRef.current = waiting;
    setAwaitingGoogleCallback(waiting);
  };

  const applyGoogleFeedback = (feedback: { phase: GoogleSignInPhase; notice: string | null }) => {
    setGooglePhase(feedback.phase);
    setGoogleSignInNotice(feedback.notice);
    setGoogleWait(feedback.phase === "waiting");
  };

  const getGoogleProfileCmd = useAtomCommand(serverEnvironment.getGoogleProfile, {
    reportFailure: false,
  });
  const startGoogleSignInCmd = useAtomCommand(serverEnvironment.startGoogleSignIn, {
    reportFailure: false,
  });
  const signOutGoogleCmd = useAtomCommand(serverEnvironment.signOutGoogle, {
    reportFailure: false,
  });

  const applyLoadedGoogleProfile = useEffectEvent((profile: GoogleProfile) => {
    setHostGoogleProfile(profile);
    if (profile.signedIn) setGoogleWait(false);
  });

  const loadHostGoogleProfile = useEffectEvent(
    (envId: EnvironmentId, isCancelled: () => boolean) => {
      if (options.localGoogleAuth !== undefined || cloudAccount.available) return;
      // A profile poll is not the browser flow. An unsigned result is normal until Google redirects back.
      const waitPoll = awaitingGoogleCallbackRef.current;
      if (!waitPoll) {
        setGooglePhase("loading");
        setGoogleSignInNotice(gt("Checking Google sign-in…"));
      }
      void getGoogleProfileCmd({ environmentId: envId, input: {} }).then((result) => {
        if (isCancelled()) return;
        if (result._tag !== "Success") {
          // An in-flight failure after cancel or timeout must not replace that ending.
          if (waitPoll) {
            if (awaitingGoogleCallbackRef.current) {
              applyGoogleFeedback(
                feedbackForWaitPollFailure(gt("Could not check Google sign-in. Try again.")),
              );
            }
            return;
          }
          setProfileReadFailed(true);
          setHostGoogleProfile(null);
          applyGoogleFeedback(
            feedbackForProfileRead({
              failed: true,
              signedIn: false,
              clientIdConfigured: false,
              checkFailed: gt("Could not check Google sign-in. Try again."),
            }),
          );
          return;
        }
        setProfileReadFailed(false);
        if (waitPoll && !result.value.signedIn) {
          setHostGoogleProfile(result.value);
          return;
        }
        applyLoadedGoogleProfile(result.value);
        applyGoogleFeedback(
          feedbackForProfileRead({
            failed: false,
            signedIn: result.value.signedIn,
            clientIdConfigured: result.value.clientIdConfigured,
            checkFailed: gt("Could not check Google sign-in. Try again."),
          }),
        );
      });
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads the selected host and disposes its reserved browser tab when this host is no longer selected.
  useEffect(() => {
    const envId = options.resolvedEnvId;
    if (!envId) return;
    let cancelled = false;
    loadHostGoogleProfile(envId, () => cancelled);
    return () => {
      cancelled = true;
      reservedGooglePopup.current?.discard();
      reservedGooglePopup.current = null;
    };
  }, [options.resolvedEnvId]);

  const reportGoogleSignInTimeout = useEffectEvent(() => {
    applyGoogleFeedback(
      feedbackForSignInTimeout(gt("Google sign-in timed out. You can try again.")),
    );
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- poll briefly and re-check on window focus while browser OAuth loopback completes
  useEffect(() => {
    if (!awaitingGoogleCallback || !options.resolvedEnvId) return;
    const envId = options.resolvedEnvId;
    let cancelled = false;
    const onFocus = () => {
      if (!awaitingGoogleCallbackRef.current) return;
      loadHostGoogleProfile(envId, () => cancelled);
    };
    window.addEventListener("focus", onFocus);
    const intervalId = window.setInterval(() => {
      if (!awaitingGoogleCallbackRef.current) return;
      loadHostGoogleProfile(envId, () => cancelled);
    }, 1500);
    const timeoutId = window.setTimeout(() => reportGoogleSignInTimeout(), 180_000);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(intervalId);
      window.clearTimeout(timeoutId);
    };
  }, [awaitingGoogleCallback, options.resolvedEnvId]);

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
    if (patch.speechTranslateToEnglish !== undefined) {
      clientPatch.speechTranslateToEnglish = patch.speechTranslateToEnglish;
    }
    if (patch.speechCorrectionWord !== undefined) {
      clientPatch.speechCorrectionWord = patch.speechCorrectionWord;
    }
    if (patch.speechPostProcessingPrompt !== undefined) {
      clientPatch.speechPostProcessingPrompt = patch.speechPostProcessingPrompt;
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

  const startHostGoogleOAuth = async (
    input?: { readonly clientId?: string },
    popup?: GoogleSignInPopup,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> => {
    if (options.localGoogleAuth?.startSignIn) {
      const outcome = await options.localGoogleAuth.startSignIn(input);
      return outcome ?? { ok: true };
    }
    const envId = options.resolvedEnvId;
    if (!envId) {
      return {
        ok: false,
        error: gt("Connect to a workspace host before signing in with Google."),
      };
    }
    const clientId = input?.clientId?.trim();
    const result = await startGoogleSignInCmd({
      environmentId: envId,
      input: clientId ? { clientId } : {},
    });
    if (result._tag === "Failure") {
      const err = Cause.squash(result.cause);
      return {
        ok: false,
        error: err instanceof Error ? err.message : gt("Could not start Google sign-in."),
      };
    }
    try {
      if (popup) {
        if (!popup.openAuthorization(result.value.authUrl)) {
          return { ok: false, error: gt("Could not open Google sign-in. Try again.") };
        }
      } else {
        await openExternalAuthUrl(result.value.authUrl);
        setGoogleWait(true);
      }
    } catch {
      return { ok: false, error: gt("Could not start Google sign-in.") };
    }
    return { ok: true };
  };

  const resolvedLocalAccount =
    options.localGoogleAuth !== undefined
      ? options.localGoogleAuth.account
      : googleProfileToAccountState(hostGoogleProfile);

  const googleAccount: GoogleAccountState =
    cloudAccount.available && cloudAccount.signedIn
      ? {
          signedIn: true,
          email: cloudAccount.email,
          displayName: cloudAccount.displayName,
          photoUrl: cloudAccount.photoUrl,
          source: "clerk",
        }
      : resolvedLocalAccount?.signedIn
        ? {
            ...resolvedLocalAccount,
            source: "local",
          }
        : { signedIn: false };

  const handleSignInGoogle = () => {
    if (reservedGooglePopup.current) return;
    setGoogleSignInNotice(null);
    if (cloudAccount.available && cloudAccount.signInWithGoogle) {
      cloudAccount.signInWithGoogle();
      return;
    }
    if (options.localGoogleAuth?.startSignIn) {
      applyGoogleFeedback({ phase: "waiting", notice: null });
      void Promise.resolve(options.localGoogleAuth.startSignIn()).then((outcome) => {
        if (outcome && outcome.ok === false) {
          applyGoogleFeedback(
            feedbackForSignInOutcome({
              ok: false,
              reason: outcome.reason,
              error: outcome.error,
              cancelled: gt("Google sign-in was cancelled."),
              unavailable: gt("This build cannot sign in with Google."),
              failed: gt("Could not sign in with Google. Try again."),
            }),
          );
        }
      });
      return;
    }
    if (!options.resolvedEnvId) {
      applyGoogleFeedback({
        phase: "unavailable",
        notice: gt("This build cannot sign in with Google."),
      });
      return;
    }
    const started = feedbackForSignInStart({
      profileLoaded: hostGoogleProfile !== null,
      profileFailed: profileReadFailed,
      clientIdConfigured: hostGoogleProfile?.clientIdConfigured === true,
      checking: gt("Checking Google sign-in…"),
      checkFailed: gt("Could not check Google sign-in. Try again."),
      unavailable: gt("This build cannot sign in with Google."),
    });
    if (started.phase !== "waiting") {
      applyGoogleFeedback(started);
      if (profileReadFailed) loadHostGoogleProfile(options.resolvedEnvId, () => false);
      return;
    }
    const reportFailure = (error?: string) =>
      applyGoogleFeedback(
        feedbackForSignInOutcome({
          ok: false,
          error,
          cancelled: gt("Google sign-in was cancelled."),
          unavailable: gt("This build cannot sign in with Google."),
          failed: gt("Could not sign in with Google. Try again."),
        }),
      );

    if (typeof window !== "undefined" && !window.desktopBridge) {
      const popup = reserveGoogleSignInPopup(window);
      if (!popup) {
        reportFailure(gt("Allow pop-ups for Exodus and try signing in with Google again."));
        return;
      }
      reservedGooglePopup.current = popup;
      applyGoogleFeedback({ phase: "loading", notice: gt("Opening Google sign-in…") });
      const finish = (outcome: { readonly ok: boolean; readonly error?: string }) => {
        if (reservedGooglePopup.current !== popup) return;
        reservedGooglePopup.current = null;
        popup.discard();
        if (outcome.ok) applyGoogleFeedback(started);
        else reportFailure(outcome.error);
      };
      void startHostGoogleOAuth(undefined, popup).then(finish, () => finish({ ok: false }));
      return;
    }

    applyGoogleFeedback(started);
    void startHostGoogleOAuth().then((outcome) => {
      if (!outcome.ok) reportFailure(outcome.error);
    });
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
      return;
    }
    const envId = options.resolvedEnvId;
    if (!envId) return;
    void signOutGoogleCmd({ environmentId: envId, input: {} }).then((result) => {
      if (result._tag === "Failure") {
        options.markError(gt("Could not sign out of Google account."));
        return;
      }
      setGoogleWait(false);
      setHostGoogleProfile((prev) =>
        prev
          ? {
              configured: prev.configured,
              clientIdConfigured: prev.clientIdConfigured,
              signedIn: false,
            }
          : null,
      );
      options.markSaved();
    });
  };

  const handleSyncGoogleAvatar = () => {
    if (!googleAccount.signedIn || !googleAccount.photoUrl) return;
    options.onUpdateProfile({ avatarUrl: googleAccount.photoUrl });
  };

  return {
    localGoogleDialogOpen,
    setLocalGoogleDialogOpen,
    googleAccount,
    googleSignInNotice: googleAccount.signedIn ? null : googleSignInNotice,
    googleSignInPhase: googleAccount.signedIn ? "idle" : googlePhase,
    googleSignInPending: googlePhase === "waiting" && !googleAccount.signedIn,
    startHostGoogleOAuth,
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
