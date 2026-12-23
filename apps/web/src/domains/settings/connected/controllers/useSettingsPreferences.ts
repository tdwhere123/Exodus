import * as Duration from "effect/Duration";
import { typographyPreferences } from "~/appearance/deskTypography";
import { decodePalettePreferences, paletteControls } from "~/appearance/deskPalette";
import type { ClientSettings, GoogleProfile } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import type { CustomExodusTheme } from "~/appearance/themeEngine";
import {
  applyCustomExodusTheme,
  applyPalettePreferences,
  applyExodusPresetTheme,
  applyReducedMotionPreference,
  applyTypographyScalePreference,
  clearCustomExodusTheme,
  loadPersistedExodusThemeState,
  persistCustomExodusTheme,
  removePersistedCustomExodusTheme,
  restorePersistedExodusAppearance,
  type AppearanceRuntimeSnapshot,
} from "~/appearance/themeRuntime";
import { serverEnvironment } from "~/environments/server";
import {
  persistClientSettingsUpdate,
  useUpdateEnvironmentSettings,
} from "~/environments/settings/clientSettings";
import type { ClientSettingsPatch } from "@exodus/contracts/host/settings";
import { settlePreferenceWrites } from "./settingsWriteReceipt";
import { readLocalApi } from "~/host/localApi";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { isExodusThemeId, type ExodusThemeId, type TypographyScale } from "~/ui/theme";
import type {
  AppearanceSettingsData,
  BackgroundActivityProfilePreference,
  GeneralSettingsData,
  GoogleAccountState,
  SpeechSettingsPatch,
  UserProfilePatch,
} from "../../settingsTypes";
import type { UsagePreferencesPatch } from "../../fields/usagePreferences";
import {
  reserveGoogleSignInPopup,
  type GoogleSignInPopup,
} from "~/host/identity/googleAuthorizationPopup";
import {
  feedbackForProfileRead,
  feedbackForSignInOutcome,
  feedbackForSignInStart,
  feedbackForSignInTimeout,
  feedbackForWaitPollFailure,
  type GoogleSignInPhase,
} from "./googleSignInFeedback";
import { isDesktopPlatform } from "~/platform/platformBridge";

export interface StatusCallbacks {
  readonly setSaving: () => void;
  readonly markSaved: () => void;
  readonly markError: (message: string) => void;
}

export const errorFromCause = (cause: Cause.Cause<unknown>, fallback: string) => {
  const err = Cause.squash(cause);
  return err instanceof Error ? err.message : fallback;
};

const pickDefined = <T extends object>(source: T, keys: ReadonlyArray<keyof T>) =>
  Object.fromEntries(
    keys.flatMap((k) => (source[k] === undefined ? [] : [[k, source[k]]])),
  ) as Record<string, unknown>;

export function saveEnvPatch(
  envId: EnvironmentId | null,
  patch: Record<string, unknown>,
  failedMessage: string,
  callbacks: StatusCallbacks,
  updateEnv: (
    patch: Record<string, unknown>,
    hooks?: { readonly onSaved?: () => void; readonly onFailed?: () => void },
  ) => void,
) {
  if (!envId || Object.keys(patch).length === 0) return;
  callbacks.setSaving();
  updateEnv(patch, {
    onSaved: callbacks.markSaved,
    onFailed: () => callbacks.markError(failedMessage),
  });
}

/** Modular local-first Google OAuth bridge for cloudless mode (ready for host `account.*` RPCs). */
export interface LocalGoogleAuthController {
  readonly account: GoogleAccountState | null;
  readonly startSignIn?: (input?: { readonly clientId?: string }) => Promise<{
    readonly ok: boolean;
    readonly error?: string;
    readonly reason?: "cancelled" | "unavailable" | "error";
  }> | void;
  readonly signOut?: () => Promise<void> | void;
}

interface UseSettingsPreferencesOptions extends StatusCallbacks {
  readonly canEditGeneralHostSettings: boolean;
  readonly googleHostAccess: "disconnected" | "restricted" | "editable";
  readonly resolvedEnvId: EnvironmentId | null;
  readonly clientSettings: ClientSettings;
  readonly themeState: AppearanceRuntimeSnapshot;
  readonly localGoogleAuth?: LocalGoogleAuthController | undefined;
  readonly onUpdateProfile: (patch: UserProfilePatch) => void;
}

const openAuthUrl = async (url: string) => {
  const api = readLocalApi();
  if (api) return void (await api.shell.openExternal(url));
  if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
};

const toAccountState = (p: GoogleProfile | null): GoogleAccountState | null =>
  p
    ? {
        signedIn: p.signedIn,
        linkState: p.linkState,
        ...(p.email !== undefined ? { email: p.email } : {}),
        ...(p.displayName !== undefined ? { displayName: p.displayName } : {}),
        ...(p.photoUrl !== undefined ? { photoUrl: p.photoUrl } : {}),
        source: "local",
      }
    : null;

const GEN_CLIENT = [
  "sendShortcut",
  "followUpBehavior",
  "workLocationDisplay",
  "toolCallVisibility",
  "notificationMode",
  "notificationQuietHours",
  "inAppNotificationsEnabled",
  "confirmQuit",
  "confirmTerminalClose",
] as const;
const GEN_SERVER = ["responseStreamingMode", "keepAwakeWhileAgentsWork"] as const;
const APP_CLIENT = [
  "chatWidth",
  "timestampFormat",
  "mathRenderingEnabled",
  "fontFamilySans",
  "fontFamilyCode",
  "readingWeight",
  "readingSpacing",
  "fontSizeInterface",
  "fontSizeCode",
  "fontSizeTerminal",
  "wordWrap",
  "diffLayout",
  "diffColorScheme",
  "diffIgnoreWhitespace",
] as const;
const SPEECH_CLIENT = [
  "speechCustomWords",
  "speechLanguage",
  "voiceShortcutMode",
  "speechRemoveFillerWords",
  "speechTranslateToEnglish",
  "speechCorrectionWord",
  "speechPostProcessingPrompt",
] as const;

export function useSettingsPreferences(o: UseSettingsPreferencesOptions) {
  const gt = useGT();
  const updateEnv = useUpdateEnvironmentSettings(o.resolvedEnvId);
  const googleAccessError = o.localGoogleAuth?.startSignIn
    ? null
    : !o.resolvedEnvId || o.googleHostAccess === "disconnected"
      ? gt("Connect to a workspace host before signing in with Google.")
      : o.googleHostAccess === "restricted"
        ? gt("Google sign-in requires account read and settings write access on this host.")
        : null;
  const initialGoogleState = {
    environmentId: o.resolvedEnvId,
    hostAccess: o.googleHostAccess,
    dialogOpen: false,
    profile: null as GoogleProfile | null,
    phase: "idle" as GoogleSignInPhase,
    readFailed: false,
    waiting: false,
    notice: null as string | null,
  };
  const [g, setG] = useState(initialGoogleState);
  // Do not paint another Host's cached identity or consent dialog, even for one frame.
  if (g.environmentId !== o.resolvedEnvId || g.hostAccess !== o.googleHostAccess)
    setG(initialGoogleState);
  const preferenceWrite = useRef(0);
  const preferenceReceiptScope = useRef<{
    readonly environmentId: EnvironmentId | null;
    readonly lifetime: AbortController;
  } | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Shut off externally pending persistence receipts when this Host scope closes or unmounts.
  useLayoutEffect(() => {
    const scope = { environmentId: o.resolvedEnvId, lifetime: new AbortController() };
    preferenceReceiptScope.current = scope;
    return () => scope.lifetime.abort();
  }, [o.resolvedEnvId]);
  const waitingRef = useRef(false);
  const sessionRef = useRef<string | null>(null);
  const googleScope = useRef<AbortController | null>(null);
  const popupRef = useRef<GoogleSignInPopup | null>(null);

  const setFb = (
    fb: { phase: GoogleSignInPhase; notice: string | null },
    extra?: Partial<typeof g>,
  ) => {
    waitingRef.current = fb.phase === "waiting";
    setG((c) => ({
      ...c,
      ...extra,
      phase: fb.phase,
      notice: fb.notice,
      waiting: fb.phase === "waiting",
    }));
  };

  const quiet = { reportFailure: false };
  const getProfile = useAtomCommand(serverEnvironment.getGoogleProfile, quiet);
  const startSignIn = useAtomCommand(serverEnvironment.startGoogleSignIn, quiet);
  const signOutGoogle = useAtomCommand(serverEnvironment.signOutGoogle, quiet);

  const loadProfile = useStableCallback((envId: EnvironmentId, isCancelled: () => boolean) => {
    if (o.localGoogleAuth !== undefined) return;
    const waitPoll = waitingRef.current;
    const session = sessionRef.current;
    if (!waitPoll)
      setG((c) => ({ ...c, phase: "loading", notice: gt("Checking Google sign-in…") }));
    void getProfile({ environmentId: envId, input: {} }).then((res) => {
      if (isCancelled() || (waitPoll && (sessionRef.current !== session || !waitingRef.current)))
        return;
      const checkFailed = gt("Could not check Google sign-in. Try again.");
      const updateProfile = (signedIn: boolean, resValue?: GoogleProfile | null) =>
        feedbackForProfileRead({
          failed: resValue === undefined,
          signedIn,
          clientIdConfigured: resValue?.clientIdConfigured ?? false,
          checkFailed,
        });
      if (res._tag !== "Success") {
        if (waitPoll) {
          if (waitingRef.current) setFb(feedbackForWaitPollFailure(checkFailed));
          return;
        }
        return setFb(updateProfile(false), { readFailed: true, profile: null });
      }
      if (waitPoll && !res.value.signedIn) {
        const failure = res.value.signInFailure;
        if (failure && failure.sessionId === session) {
          const extra = { readFailed: false, profile: res.value };
          if (failure.reason === "declined")
            return setFb(
              { phase: "cancelled", notice: gt("Google sign-in was cancelled.") },
              extra,
            );
          if (failure.reason === "timeout")
            return setFb(
              feedbackForSignInTimeout(gt("Google sign-in timed out. You can try again.")),
              extra,
            );
          return setFb(
            {
              phase: "error",
              notice:
                failure.reason === "storage"
                  ? gt("This host could not save your Google profile. Try again.")
                  : gt(
                      "Google returned to Exodus, but the host could not finish sign-in. Check the client ID and network, then retry.",
                    ),
            },
            extra,
          );
        }
        return setG((c) => ({ ...c, readFailed: false, notice: null, profile: res.value }));
      }
      setFb(updateProfile(res.value.signedIn, res.value), {
        readFailed: false,
        profile: res.value,
      });
      if (res.value.signedIn) waitingRef.current = false;
    });
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads selected host and discards reserved browser tab when host changes
  useEffect(() => {
    const scope = new AbortController();
    googleScope.current = scope;
    sessionRef.current = null;
    waitingRef.current = false;
    if (o.resolvedEnvId && o.googleHostAccess === "editable")
      loadProfile(o.resolvedEnvId, () => scope.signal.aborted);
    return () => {
      scope.abort();
      popupRef.current?.discard();
      popupRef.current = null;
    };
  }, [o.resolvedEnvId, o.googleHostAccess, loadProfile]);

  const onTimeout = useEffectEvent(() =>
    setFb(feedbackForSignInTimeout(gt("Google sign-in timed out. You can try again."))),
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- poll briefly and re-check on window focus while browser OAuth loopback completes
  useEffect(() => {
    if (!g.waiting || !o.resolvedEnvId) return;
    const envId = o.resolvedEnvId;
    let cancelled = false;
    const check = () => waitingRef.current && loadProfile(envId, () => cancelled);
    window.addEventListener("focus", check);
    const iv = window.setInterval(check, 1500);
    const to = window.setTimeout(() => onTimeout(), 180_000);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", check);
      window.clearInterval(iv);
      window.clearTimeout(to);
    };
  }, [g.waiting, o.resolvedEnvId, loadProfile]);

  const applyPref = (cp: ClientSettingsPatch, sp: Record<string, unknown>, failMsg: string) => {
    const writes: Parameters<typeof settlePreferenceWrites>[0][number][] = [];
    if (Object.keys(cp).length > 0) {
      writes.push({
        save: () => persistClientSettingsUpdate((current) => ({ ...current, ...cp })),
        failureMessage: gt("Could not save this setting on this device."),
      });
    }
    if (o.resolvedEnvId && Object.keys(sp).length > 0) {
      writes.push({
        save: () =>
          new Promise<void>((resolve, reject) =>
            updateEnv(sp, { onSaved: resolve, onFailed: reject }),
          ),
        failureMessage: failMsg,
      });
    }
    const scope = preferenceReceiptScope.current;
    if (writes.length === 0 || scope?.environmentId !== o.resolvedEnvId) return;
    const attempt = ++preferenceWrite.current;
    void settlePreferenceWrites(
      writes,
      o,
      () => !scope.lifetime.signal.aborted && preferenceWrite.current === attempt,
    );
  };
  const updateClientPref = (patch: ClientSettingsPatch) => applyPref(patch, {}, "");
  const saveAppearance = useStableCallback(
    (
      apply: () => void,
      confirmed: (saved: ReturnType<typeof loadPersistedExodusThemeState>) => boolean,
      reading?: ClientSettingsPatch,
    ) => {
      ++preferenceWrite.current;
      try {
        apply();
        if (confirmed(loadPersistedExodusThemeState())) {
          if (reading) updateClientPref(reading);
          else o.markSaved();
          return;
        }
      } catch {
        // Applying to the live document is not a persistence receipt.
      }
      restorePersistedExodusAppearance();
      o.markError(gt("Could not save this setting on this device."));
    },
  );

  const startHostGoogleOAuth = async (input?: { readonly clientId?: string }) => {
    if (o.localGoogleAuth?.startSignIn) {
      const result = await o.localGoogleAuth.startSignIn(input);
      return result?.ok === false
        ? { ok: false, error: gt("Could not start Google sign-in.") }
        : { ok: true };
    }
    const scope = googleScope.current;
    if (googleAccessError || !o.resolvedEnvId || !scope || scope.signal.aborted)
      return {
        ok: false,
        error:
          googleAccessError ?? gt("Connect to a workspace host before signing in with Google."),
      };
    const web = typeof window !== "undefined" && !isDesktopPlatform();
    // Both the ordinary CTA and manual ID submission need the initiating click.
    const popup = web ? reserveGoogleSignInPopup(window) : null;
    if (web && !popup)
      return {
        ok: false,
        error: gt("Allow pop-ups for Exodus and try signing in with Google again."),
      };
    popupRef.current = popup;
    const environmentId = o.resolvedEnvId;
    const authorize = async () => {
      const res = await startSignIn({
        environmentId,
        input: input ?? {},
      });
      if (scope.signal.aborted) return { ok: false };
      if (res._tag === "Failure")
        return {
          ok: false,
          error: gt("Could not start Google sign-in."),
        };
      if (popup) {
        if (!popup.openAuthorization(res.value.authUrl))
          return { ok: false, error: gt("Could not open Google sign-in. Try again.") };
      } else {
        await openAuthUrl(res.value.authUrl);
      }
      if (scope.signal.aborted) return { ok: false };
      sessionRef.current = res.value.sessionId;
      setFb({ phase: "waiting", notice: null });
      return { ok: true };
    };
    return authorize()
      .catch(() => ({ ok: false, error: gt("Could not start Google sign-in.") }))
      .finally(() => {
        popup?.discard();
        if (popupRef.current === popup) popupRef.current = null;
      });
  };

  const acct =
    o.localGoogleAuth !== undefined ? o.localGoogleAuth.account : toAccountState(g.profile);
  const googleAccount: GoogleAccountState = acct ?? { signedIn: false };

  const failGoogle = (error?: string, reason?: "cancelled" | "unavailable" | "error") =>
    setFb(
      feedbackForSignInOutcome({
        ok: false,
        reason,
        error,
        cancelled: gt("Google sign-in was cancelled."),
        unavailable: gt("This build cannot sign in with Google."),
        failed: gt("Could not sign in with Google. Try again."),
      }),
    );

  const handleSignInGoogle = () => {
    if (popupRef.current || waitingRef.current || g.phase === "loading" || googleAccessError)
      return;
    const scope = googleScope.current;
    if (o.localGoogleAuth?.startSignIn) {
      setFb({ phase: "waiting", notice: null });
      void Promise.resolve(o.localGoogleAuth.startSignIn()).then(
        (out) => out && out.ok === false && failGoogle(undefined, out.reason),
        () => failGoogle(),
      );
      return;
    }
    if (!o.resolvedEnvId || !scope) return;
    const started = feedbackForSignInStart({
      profileLoaded: g.profile !== null,
      profileFailed: g.readFailed,
      clientIdConfigured: g.profile?.clientIdConfigured === true,
      checking: gt("Checking Google sign-in…"),
      checkFailed: gt("Could not check Google sign-in. Try again."),
    });
    if (started.phase !== "waiting") {
      setFb(started, { dialogOpen: started.phase === "configure" });
      if (g.readFailed) loadProfile(o.resolvedEnvId, () => scope.signal.aborted);
      return;
    }
    setFb({ phase: "loading", notice: gt("Opening Google sign-in…") });
    void startHostGoogleOAuth().then((out) => {
      if (!scope.signal.aborted && !out.ok) failGoogle(out.error);
    });
  };

  const handleSignOutGoogle = () => {
    if (o.localGoogleAuth?.signOut) {
      return void Promise.resolve(o.localGoogleAuth.signOut()).catch(() =>
        o.markError(gt("Could not sign out of Google account.")),
      );
    }
    if (!o.resolvedEnvId) return;
    void signOutGoogle({ environmentId: o.resolvedEnvId, input: {} }).then((res) => {
      if (res._tag === "Failure") return o.markError(gt("Could not sign out of Google account."));
      waitingRef.current = false;
      setG((c) => ({
        ...c,
        phase: "idle",
        notice: null,
        waiting: false,
        profile: c.profile ? { ...c.profile, signedIn: false, linkState: "unlinked" } : null,
      }));
      o.markSaved();
    });
  };

  const notice = googleAccount.signedIn ? null : (googleAccessError ?? g.notice);
  const phase = googleAccount.signedIn ? "idle" : googleAccessError ? "unavailable" : g.phase;
  const pending = g.phase === "waiting" && !googleAccount.signedIn;

  return {
    localGoogleDialogOpen: g.dialogOpen,
    setLocalGoogleDialogOpen: (dialogOpen: boolean) => setG((c) => ({ ...c, dialogOpen })),
    googleAccount,
    googleSignInNotice: notice,
    googleSignInPhase: phase,
    googleSignInPending: pending,
    startHostGoogleOAuth,
    updateClientPref,
    handleSignInGoogle,
    updateUsagePreferences: (patch: UsagePreferencesPatch) =>
      applyPref({}, patch, gt("Could not update usage settings.")),
    deviceApprovalHandlers: {
      onToggleConnectDeviceApproval: (enabled: boolean) =>
        applyPref(
          {},
          { requireConnectDeviceApproval: enabled },
          gt("Could not update device approval setting."),
        ),
    },
    backgroundHandlers: {
      onChangeBackgroundActivityProfile: (profile: BackgroundActivityProfilePreference) =>
        applyPref(
          {},
          { backgroundActivity: { profile: "custom", baseProfile: profile } },
          gt("Could not update background activity profile."),
        ),
      onChangeAutomaticGitFetch: (intervalMs: number) =>
        applyPref(
          {},
          { automaticGitFetchInterval: Duration.millis(intervalMs) },
          gt("Could not update automatic Git fetch."),
        ),
    },
    surfaceHandlers: {
      onSignInGoogle: googleAccessError ? undefined : handleSignInGoogle,
      onConfigureGoogleClient: googleAccessError
        ? undefined
        : () => setG((c) => ({ ...c, dialogOpen: true })),
      googleSignInNotice: notice,
      googleSignInPhase: phase,
      googleSignInPending: pending,
      onSignOutGoogle: googleAccount.signedIn ? handleSignOutGoogle : undefined,
      onSyncGoogleAvatar:
        googleAccount.signedIn && googleAccount.photoUrl
          ? () => o.onUpdateProfile({ avatarUrl: googleAccount.photoUrl ?? null })
          : undefined,
      onChangeGeneral: (p: Partial<GeneralSettingsData>) =>
        applyPref(
          pickDefined(p, GEN_CLIENT),
          o.canEditGeneralHostSettings ? pickDefined(p, GEN_SERVER) : {},
          gt("Could not update host setting."),
        ),
      onChangeAppearancePreference: (p: Partial<AppearanceSettingsData>) =>
        updateClientPref(pickDefined(p, APP_CLIENT)),
      onChangeTypographyScale: (scale: TypographyScale) =>
        saveAppearance(
          () => applyTypographyScalePreference(scale),
          (saved) => saved.typographyScale === scale,
        ),
      onToggleReducedMotion: (reduced: boolean) =>
        saveAppearance(
          () => applyReducedMotionPreference(reduced),
          (saved) => saved.reducedMotion === reduced,
        ),
      effortDisplay: (o.clientSettings.effortDisplay === "bars" ? "dots" : "label") as
        | "dots"
        | "label",
      onEffortDisplayChange: (d: "dots" | "label") =>
        updateClientPref({ effortDisplay: d === "dots" ? "bars" : "label" }),
      deskPalette: paletteControls(o.themeState.palettes, (palette, typography) => {
        const expected = decodePalettePreferences(JSON.stringify(palette));
        saveAppearance(
          () => applyPalettePreferences(palette),
          (saved) =>
            expected !== null &&
            saved.activeCustomThemeId === null &&
            JSON.stringify(decodePalettePreferences(JSON.stringify(saved.palettes))) ===
              JSON.stringify(expected),
          typography ? typographyPreferences(typography) : undefined,
        );
      }),
      onChangeTheme: (id: ExodusThemeId) =>
        isExodusThemeId(id) &&
        saveAppearance(
          () => applyExodusPresetTheme(id),
          (saved) =>
            saved.activeCustomThemeId === null &&
            saved.palettes.mode === (id === "dark" ? "dark" : "light") &&
            saved.presetThemeId === id,
        ),
      onSelectCustomTheme: (id: string | null) => {
        if (id === null)
          return saveAppearance(
            () => clearCustomExodusTheme(o.themeState.presetThemeId),
            (saved) => saved.activeCustomThemeId === null,
          );
        const hit =
          o.themeState.customThemes.find((t) => t.id === id) ??
          loadPersistedExodusThemeState().customThemes.find((t) => t.id === id);
        if (hit)
          saveAppearance(
            () => applyCustomExodusTheme(hit),
            (saved) => saved.activeCustomThemeId === id,
          );
      },
      onSaveCustomTheme: (t: CustomExodusTheme) =>
        saveAppearance(
          () => persistCustomExodusTheme(t, { activate: true }),
          (saved) =>
            saved.activeCustomThemeId === t.id &&
            JSON.stringify(saved.customThemes.find(({ id }) => id === t.id)) === JSON.stringify(t),
        ),
      onDeleteCustomTheme: (id: string) =>
        saveAppearance(
          () => removePersistedCustomExodusTheme(id, o.themeState.presetThemeId),
          (saved) =>
            saved.activeCustomThemeId !== id && !saved.customThemes.some((t) => t.id === id),
        ),
      onToggleSpeech: (enabled: boolean) => updateClientPref({ speechStreaming: enabled }),
      onChangeSpeechSettings: (patch: SpeechSettingsPatch) => {
        const cp = pickDefined(patch, SPEECH_CLIENT);
        if (patch.speechEnabled !== undefined) cp.speechStreaming = patch.speechEnabled;
        if (patch.voiceMicrophone !== undefined) {
          cp.voiceMicrophone = patch.voiceMicrophone;
          cp.voiceMicrophones = patch.voiceMicrophone
            ? [{ kind: "device", deviceId: patch.voiceMicrophone, label: patch.voiceMicrophone }]
            : [{ kind: "default" }];
        }
        applyPref(
          cp,
          pickDefined(patch, ["speechModelId", "speechAcceleration"]),
          gt("Could not update voice setting."),
        );
      },
    },
  };
}
