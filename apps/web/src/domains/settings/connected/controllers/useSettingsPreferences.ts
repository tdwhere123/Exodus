import * as Duration from "effect/Duration";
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
} from "../googleSignInFeedback";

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
  p?.signedIn
    ? {
        signedIn: true,
        ...(p.email !== undefined ? { email: p.email } : {}),
        ...(p.displayName !== undefined ? { displayName: p.displayName } : {}),
        ...(p.photoUrl !== undefined ? { photoUrl: p.photoUrl } : {}),
        source: "local",
      }
    : null;

const GEN_CLIENT = [
  "sendShortcut",
  "followUpBehavior",
  "toolCallVisibility",
  "notificationMode",
  "inAppNotificationsEnabled",
  "confirmQuit",
  "confirmTerminalClose",
] as const;
const GEN_SERVER = [
  "responseStreamingMode",
  "promptSuggestionsEnabled",
  "keepAwakeWhileAgentsWork",
] as const;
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
  const [g, setG] = useState({
    dialogOpen: false,
    profile: null as GoogleProfile | null,
    phase: "idle" as GoogleSignInPhase,
    readFailed: false,
    waiting: false,
    notice: null as string | null,
  });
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

  const loadProfile = useEffectEvent((envId: EnvironmentId, isCancelled: () => boolean) => {
    if (o.localGoogleAuth !== undefined) return;
    const waitPoll = waitingRef.current;
    if (!waitPoll)
      setG((c) => ({ ...c, phase: "loading", notice: gt("Checking Google sign-in…") }));
    void getProfile({ environmentId: envId, input: {} }).then((res) => {
      if (isCancelled()) return;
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
      if (waitPoll && !res.value.signedIn)
        return setG((c) => ({ ...c, readFailed: false, profile: res.value }));
      setFb(updateProfile(res.value.signedIn, res.value), {
        readFailed: false,
        profile: res.value,
      });
      if (res.value.signedIn) waitingRef.current = false;
    });
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads selected host and discards reserved browser tab when host changes
  useEffect(() => {
    const envId = o.resolvedEnvId;
    if (!envId) return;
    let cancelled = false;
    loadProfile(envId, () => cancelled);
    return () => {
      cancelled = true;
      popupRef.current?.discard();
      popupRef.current = null;
    };
  }, [o.resolvedEnvId]);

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
  }, [g.waiting, o.resolvedEnvId]);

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
    ) => {
      ++preferenceWrite.current;
      try {
        apply();
        if (confirmed(loadPersistedExodusThemeState())) {
          o.markSaved();
          return;
        }
      } catch {
        // Applying to the live document is not a persistence receipt.
      }
      restorePersistedExodusAppearance();
      o.markError(gt("Could not save this setting on this device."));
    },
  );

  const startHostGoogleOAuth = async (
    input?: { readonly clientId?: string },
    popup?: GoogleSignInPopup,
  ) => {
    if (o.localGoogleAuth?.startSignIn)
      return (await o.localGoogleAuth.startSignIn(input)) ?? { ok: true };
    if (!o.resolvedEnvId)
      return { ok: false, error: gt("Connect to a workspace host before signing in with Google.") };
    const cid = input?.clientId?.trim();
    const res = await startSignIn({
      environmentId: o.resolvedEnvId,
      input: cid ? { clientId: cid } : {},
    });
    if (res._tag === "Failure")
      return { ok: false, error: errorFromCause(res.cause, gt("Could not start Google sign-in.")) };
    try {
      if (popup) {
        if (!popup.openAuthorization(res.value.authUrl))
          return { ok: false, error: gt("Could not open Google sign-in. Try again.") };
      } else {
        await openAuthUrl(res.value.authUrl);
        waitingRef.current = true;
        setG((c) => (c.waiting ? c : { ...c, waiting: true }));
      }
      return { ok: true };
    } catch {
      return { ok: false, error: gt("Could not start Google sign-in.") };
    }
  };

  const acct =
    o.localGoogleAuth !== undefined ? o.localGoogleAuth.account : toAccountState(g.profile);
  const googleAccount: GoogleAccountState = acct?.signedIn
    ? { ...acct, source: "local" }
    : { signedIn: false };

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
    if (popupRef.current) return;
    setG((c) => ({ ...c, notice: null }));
    if (o.localGoogleAuth?.startSignIn) {
      setFb({ phase: "waiting", notice: null });
      void Promise.resolve(o.localGoogleAuth.startSignIn()).then(
        (out) => out && out.ok === false && failGoogle(out.error, out.reason),
      );
      return;
    }
    if (!o.resolvedEnvId)
      return setFb({ phase: "unavailable", notice: gt("This build cannot sign in with Google.") });
    const started = feedbackForSignInStart({
      profileLoaded: g.profile !== null,
      profileFailed: g.readFailed,
      clientIdConfigured: g.profile?.clientIdConfigured === true,
      checking: gt("Checking Google sign-in…"),
      checkFailed: gt("Could not check Google sign-in. Try again."),
      unavailable: gt("This build cannot sign in with Google."),
    });
    if (started.phase !== "waiting") {
      setFb(started);
      if (g.readFailed) loadProfile(o.resolvedEnvId, () => false);
      return;
    }
    if (typeof window !== "undefined" && !window.desktopBridge) {
      const popup = reserveGoogleSignInPopup(window);
      if (!popup)
        return failGoogle(gt("Allow pop-ups for Exodus and try signing in with Google again."));
      popupRef.current = popup;
      setFb({ phase: "loading", notice: gt("Opening Google sign-in…") });
      const finish = (out: { ok: boolean; error?: string }) => {
        if (popupRef.current !== popup) return;
        popupRef.current = null;
        popup.discard();
        if (out.ok) setFb(started);
        else failGoogle(out.error);
      };
      void startHostGoogleOAuth(undefined, popup).then(finish, () => finish({ ok: false }));
      return;
    }
    setFb(started);
    void startHostGoogleOAuth().then((out) => !out.ok && failGoogle(out.error));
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
        waiting: false,
        profile: c.profile ? { ...c.profile, signedIn: false } : null,
      }));
      o.markSaved();
    });
  };

  const notice = googleAccount.signedIn ? null : g.notice;
  const phase = googleAccount.signedIn ? "idle" : g.phase;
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
      onSignInGoogle: handleSignInGoogle,
      onConfigureGoogleClient: () => setG((c) => ({ ...c, dialogOpen: true })),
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
      deskPalette: paletteControls(o.themeState.palettes, (palette) => {
        const expected = decodePalettePreferences(JSON.stringify(palette));
        saveAppearance(
          () => applyPalettePreferences(palette),
          (saved) =>
            expected !== null &&
            saved.activeCustomThemeId === null &&
            JSON.stringify(decodePalettePreferences(JSON.stringify(saved.palettes))) ===
              JSON.stringify(expected),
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
        if (patch.speechCustomWords !== undefined)
          cp.speechCustomWords = patch.speechCustomWords.map((term) => ({ term, aliases: [] }));
        applyPref(
          cp,
          pickDefined(patch, ["speechModelId", "speechAcceleration"]),
          gt("Could not update voice setting."),
        );
      },
    },
  };
}
