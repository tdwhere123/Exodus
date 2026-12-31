import * as Duration from "effect/Duration";
import { typographyPreferences } from "~/appearance/deskTypography";
import { decodePalettePreferences, paletteControls } from "~/appearance/deskPalette";
import type { ClientSettings } from "@exodus/contracts/host";
import type { ClientSettingsPatch } from "@exodus/contracts/host/settings";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef } from "react";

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
import {
  persistClientSettingsUpdate,
  useUpdateEnvironmentSettings,
} from "~/environments/settings/clientSettings";
import { settlePreferenceWrites } from "./settingsWriteReceipt";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { isExodusThemeId, type ExodusThemeId, type TypographyScale } from "~/ui/theme";
import type {
  AppearanceSettingsData,
  BackgroundActivityProfilePreference,
  GeneralSettingsData,
  SpeechSettingsPatch,
} from "../../settingsTypes";
import type { UsagePreferencesPatch } from "../../fields/usagePreferences";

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

interface UseSettingsPreferencesOptions extends StatusCallbacks {
  readonly canEditGeneralHostSettings: boolean;
  readonly resolvedEnvId: EnvironmentId | null;
  readonly clientSettings: ClientSettings;
  readonly themeState: AppearanceRuntimeSnapshot;
}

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

  return {
    updateClientPref,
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
