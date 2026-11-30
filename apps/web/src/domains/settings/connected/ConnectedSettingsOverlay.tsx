import { useAtomValue } from "@effect/atom-react";
import { Persona } from "@exodus/client-runtime/bot";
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
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { getI18nSnapshot, persistGTLocale, subscribeI18n } from "~/i18n/runtime";
import { m, setActiveLocale } from "~/i18n/messages";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { useProjects } from "~/state/entities";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import {
  exodusStreams,
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPhysicalResource,
} from "~/state/exodus";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useUsage } from "~/state/usage";
import { useAtomCommand } from "~/state/use-atom-command";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import { DEFAULT_EXODUS_THEME_ID, isExodusThemeId, type ExodusThemeId } from "~/ui/theme";
import { SettingsSurface } from "../SettingsSurface";
import {
  UNKNOWN_METRIC,
  type AppearanceSettingsData,
  type SettingsSectionId,
  type SettingsSurfaceProps,
  type TypographyScale,
  type UserProfilePatch,
} from "../settingsTypes";
import type { CustomExodusTheme } from "../theme-editor/exodusThemeEngine";
import {
  buildModelFavoritePatch,
  buildModelVisibilityPatch,
  mapDiagnosticsFromResources,
  mapDevicesFromHost,
  mapModelsFromProviders,
  mapProfileFromProjection,
  mapProjectsFromState,
  mapSpacesFromStore,
  resolveEnvironmentUsageSelection,
  resolveHostConnectionStatus,
  serializeAboutMePersonaDocument,
  type ResolvedUsageCompleteness,
} from "./settingsProjection";
import { createSpacesController, type SpacesController } from "./spacesController";
import {
  applyCustomExodusTheme,
  applyExodusPresetTheme,
  applyReducedMotionPreference,
  applyTypographyScalePreference,
  clearCustomExodusTheme,
  loadPersistedExodusThemeState,
  persistCustomExodusTheme,
  removePersistedCustomExodusTheme,
} from "./themePersistence";
import "./connected-settings.css";

const isResourceRefKind = Schema.is(ResourceRefKind);
const EMPTY_HIDDEN_PROVIDERS: ReadonlySet<UsageProviderKind> = new Set();
const NO_ENVIRONMENT_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("web-connected-settings:empty-server-settings"),
);

const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettingsData = {
  theme: DEFAULT_EXODUS_THEME_ID,
  typographyScale: "default",
  reducedMotion: false,
};

export interface ConnectedSettingsOverlayViewProps extends SettingsSurfaceProps {
  readonly onClose: () => void;
  readonly usageCompleteness?: ResolvedUsageCompleteness;
  readonly hostPressureStatus?: string;
}

function UsageCompletenessStrip({
  usageCompleteness,
  hostPressureStatus,
}: {
  readonly usageCompleteness?: ResolvedUsageCompleteness | undefined;
  readonly hostPressureStatus?: string | undefined;
}) {
  if (!usageCompleteness && !hostPressureStatus) return null;
  const completeness = usageCompleteness ?? "unavailable";
  return (
    <div data-slot="connected-settings-status-strip">
      <div data-slot="connected-settings-status-group">
        <span
          aria-hidden="true"
          data-slot="connected-settings-status-dot"
          data-completeness={completeness}
        />
        <span data-slot="connected-settings-usage-note">
          {completeness === "complete" ? (
            <T>Usage attribution verified complete</T>
          ) : completeness === "partial" ? (
            <T>Usage partial: exact totals unavailable ({UNKNOWN_METRIC})</T>
          ) : (
            <T>Usage unknown: metric withheld ({UNKNOWN_METRIC})</T>
          )}
        </span>
      </div>
      {hostPressureStatus ? (
        <span data-slot="connected-settings-usage-note">
          <T>Host status: {hostPressureStatus}</T>
        </span>
      ) : null}
    </div>
  );
}

/**
 * Pure presentation wrapper around `SettingsSurface` inside an overlay container.
 * Keeps the left navigation rail visible and leaves `InteractionTarget` unmutated on close.
 */
export function ConnectedSettingsOverlayView(props: ConnectedSettingsOverlayViewProps) {
  const gt = useGT();
  const { usageCompleteness, hostPressureStatus, ...surfaceProps } = props;
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      props.onClose();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={gt("Workspace settings")}
      data-slot="connected-settings-overlay"
      data-ex-text-scale={props.appearance.typographyScale}
      data-ex-reduced-motion={props.appearance.reducedMotion ? "true" : "false"}
      className={props.className}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <UsageCompletenessStrip
        usageCompleteness={usageCompleteness}
        hostPressureStatus={hostPressureStatus}
      />
      <SettingsSurface {...surfaceProps} />
    </div>
  );
}

export interface ConnectedSettingsOverlayProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly spaceStore?: SpaceStore | undefined;
  readonly spacesController?: SpacesController | undefined;
  readonly activeSection?: SettingsSectionId | undefined;
  readonly defaultSection?: SettingsSectionId | undefined;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
  readonly onClose: () => void;
  readonly automationsSlot?: ReactNode | undefined;
  readonly onAddProjectFolder?: (() => void) | undefined;
  readonly onOpenLogs?: (() => void) | undefined;
  readonly onConfigureProvider?: ((providerId: string) => void) | undefined;
}

interface ScopedAboutMeDoc {
  readonly environmentId: EnvironmentId;
  readonly doc: PersonaDocumentView;
}

export function ConnectedSettingsOverlay(props: ConnectedSettingsOverlayProps) {
  const gt = useGT();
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
  const environmentSettings =
    useAtomValue(
      resolvedEnvId
        ? serverEnvironment.settingsValueAtom(resolvedEnvId)
        : NO_ENVIRONMENT_SETTINGS_ATOM,
    ) ?? DEFAULT_SERVER_SETTINGS;

  const [usageWindow] = useState(() => makeWindow(90, undefined, "day"));
  const [envFilterState, setEnvFilterState] = useState<{
    readonly envId: EnvironmentId | null;
    readonly set: ReadonlySet<EnvironmentId> | null;
  }>(() => ({
    envId: resolvedEnvId,
    set: resolvedEnvId ? new Set([resolvedEnvId]) : null,
  }));
  if (envFilterState.envId !== resolvedEnvId) {
    setEnvFilterState({
      envId: resolvedEnvId,
      set: resolvedEnvId ? new Set([resolvedEnvId]) : null,
    });
  }
  const selectedEnvFilter = envFilterState.envId === resolvedEnvId ? envFilterState.set : null;
  const usageState = useUsage(usageWindow, selectedEnvFilter, EMPTY_HIDDEN_PROVIDERS);

  const dispatchCommand = useExodusDispatchCommand();
  const readPersonaCurrent = useAtomCommand(exodusStreams.personaCurrent, {
    reportFailure: false,
  });
  const refreshProvidersCmd = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const [aboutMeEntry, setAboutMeEntry] = useState<ScopedAboutMeDoc | null>(null);
  const [localAboutMeDoc, setLocalAboutMeDoc] = useState<PersonaDocumentView | null>(null);
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveState>("idle");
  const [autosaveError, setAutosaveError] = useState<string | undefined>(undefined);
  const [themeState, setThemeState] = useState(() => loadPersistedExodusThemeState());

  const aboutMeDoc = resolvedEnvId
    ? aboutMeEntry !== null && aboutMeEntry.environmentId === resolvedEnvId
      ? aboutMeEntry.doc
      : null
    : localAboutMeDoc;

  const loadAboutMeDoc = useEffectEvent((envId: EnvironmentId, signal: AbortSignal) => {
    void readPersonaCurrent(
      {
        environmentId: envId,
        input: { selector: { kind: "about_me" } },
      },
      { signal },
    )
      .then((result) => {
        if (!signal.aborted && result._tag === "Success" && "selector" in result.value) {
          setAboutMeEntry({ environmentId: envId, doc: result.value });
        }
      })
      .catch(() => {
        // Leave null so projection shows safe fallback without fabricating values.
      });
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Synchronize external Persona "about_me" document from environment RPC on mount or environment change.
  useEffect(() => {
    if (!resolvedEnvId) return;
    const abortController = new AbortController();
    loadAboutMeDoc(resolvedEnvId, abortController.signal);
    return () => {
      abortController.abort();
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

  const handleUpdateProfile = (patch: UserProfilePatch) => {
    const serialized = serializeAboutMePersonaDocument(aboutMeDoc, patch, {
      displayName: gt("Personal Workspace"),
      handle: "@local",
      language: i18nSnapshot.locale,
    });

    if (!resolvedEnvId) {
      setLocalAboutMeDoc({
        ...(aboutMeDoc ?? Persona.emptyPersonaDocument({ kind: "about_me" })),
        content: serialized,
        updatedAt: new Date().toISOString(),
      });
      markSaved();
      return;
    }

    setAutosaveStatus("saving");
    setAutosaveError(undefined);
    const envelope = Persona.makeEditAboutMeEnvelope({
      requestId: newExodusRequestId(),
      expectedRevision: aboutMeDoc?.revision ?? null,
      content: serialized,
    });
    void dispatchCommand(resolvedEnvId, envelope)
      .then(async (result) => {
        if (result._tag === "Failure") {
          const squashed = Cause.squash(result.cause);
          markError(
            squashed instanceof Error ? squashed.message : gt("Could not save profile changes."),
          );
          return;
        }
        const refreshed = await readPersonaCurrent({
          environmentId: resolvedEnvId,
          input: { selector: { kind: "about_me" } },
        }).catch(() => null);
        if (refreshed && refreshed._tag === "Success" && "selector" in refreshed.value) {
          setAboutMeEntry({ environmentId: resolvedEnvId, doc: refreshed.value });
        }
        markSaved();
      })
      .catch((error) => {
        markError(error instanceof Error ? error.message : gt("Could not save profile changes."));
      });
  };

  const updateThemeState = (patch: Partial<typeof themeState>) => {
    setThemeState((prev) => ({ ...prev, ...patch }));
    markSaved();
  };

  const updateClientPref = (patch: Parameters<typeof updateClientSettings>[0]) => {
    void updateClientSettings(patch);
    markSaved();
  };

  const handleChangeTheme = (themeId: ExodusThemeId) => {
    if (!isExodusThemeId(themeId)) return;
    applyExodusPresetTheme(themeId);
    updateThemeState({ presetThemeId: themeId, activeCustomThemeId: null });
  };

  const handleSelectCustomTheme = (themeId: string | null) => {
    if (themeId === null) {
      clearCustomExodusTheme(themeState.presetThemeId);
      updateThemeState({ activeCustomThemeId: null });
      return;
    }
    const found = themeState.customThemes.find((item) => item.id === themeId);
    if (!found) return;
    applyCustomExodusTheme(found);
    updateThemeState({ presetThemeId: found.basePreset, activeCustomThemeId: found.id });
  };

  const handleSaveCustomTheme = (theme: CustomExodusTheme) => {
    const nextThemes = persistCustomExodusTheme(theme, { activate: true });
    updateThemeState({
      customThemes: nextThemes,
      presetThemeId: theme.basePreset,
      activeCustomThemeId: theme.id,
    });
  };

  const handleDeleteCustomTheme = (themeId: string) => {
    const nextThemes = removePersistedCustomExodusTheme(themeId, themeState.presetThemeId);
    updateThemeState({
      customThemes: nextThemes,
      activeCustomThemeId:
        themeState.activeCustomThemeId === themeId ? null : themeState.activeCustomThemeId,
    });
  };

  const handleToggleModelVisibility = (modelId: string, visible: boolean) => {
    const patch = buildModelVisibilityPatch({
      modelId,
      visible,
      providers: serverProviders,
      serverSettings: environmentSettings,
      clientSettings,
    });
    if (patch) updateClientPref(patch);
  };

  const handleToggleModelFavorite = (modelId: string) => {
    const patch = buildModelFavoritePatch({
      modelId,
      providers: serverProviders,
      clientSettings,
    });
    if (patch) updateClientPref(patch);
  };

  const { usageSummary, usageResolution } = resolveEnvironmentUsageSelection({
    environmentId: resolvedEnvId,
    selectedEnvironments: usageState.selectedEnvironments,
    isPending: usageState.isPending,
    isPartial: usageState.isPartial,
  });
  const { profile } = mapProfileFromProjection({
    domainProjection: domainProjection.state,
    personaAboutMe: aboutMeDoc,
    usageSummary,
    ...(usageResolution.completeness !== "unavailable"
      ? { usageCompleteness: usageResolution.completeness }
      : {}),
    defaultDisplayName: gt("Personal Workspace"),
    defaultHandle: "@local",
    defaultLanguage: i18nSnapshot.locale,
    translate: m,
  });

  const models = mapModelsFromProviders({
    providers: serverProviders,
    serverSettings: environmentSettings,
    clientSettings,
  });
  const { spaces } = mapSpacesFromStore(spaceSnapshot, store.registry, m);
  const mappedProjects = mapProjectsFromState({
    projects,
    domainProjection: domainProjection.state,
    translate: m,
  });
  const activeEnv = connectedEnvs.find((env) => env.environmentId === resolvedEnvId);
  const devices = mapDevicesFromHost({
    hostName: activeEnv?.label,
    hostAddress: activeEnv?.displayUrl,
    hostStatus: resolveHostConnectionStatus(activeEnv?.connection.phase),
    clientSettings,
    serverSettings: environmentSettings,
    translate: m,
  });
  const diagnostics = mapDiagnosticsFromResources({
    physicalResource,
    serverConfig: activeEnv?.serverConfig ?? null,
    usage: usageResolution,
    translate: m,
  });

  const handleCopyDiagnostics = () => {
    const summaryText = diagnostics.extraMetrics
      ?.map((row) => `${row.label}: ${row.sizeLabel}${row.detail ? ` (${row.detail})` : ""}`)
      .join("\n");
    if (summaryText && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(summaryText).catch(() => {});
    }
  };

  return (
    <ConnectedSettingsOverlayView
      {...(props.activeSection !== undefined ? { activeSection: props.activeSection } : {})}
      {...(props.defaultSection !== undefined ? { defaultSection: props.defaultSection } : {})}
      {...(props.onSelectSection !== undefined ? { onSelectSection: props.onSelectSection } : {})}
      {...(autosaveError !== undefined ? { autosaveError } : {})}
      {...(props.onConfigureProvider !== undefined
        ? { onConfigureProvider: props.onConfigureProvider }
        : {})}
      {...(props.automationsSlot !== undefined ? { automationsSlot: props.automationsSlot } : {})}
      {...(props.onAddProjectFolder !== undefined
        ? { onAddProjectFolder: props.onAddProjectFolder }
        : {})}
      {...(props.onOpenLogs !== undefined ? { onOpenLogs: props.onOpenLogs } : {})}
      onClose={props.onClose}
      autosaveStatus={autosaveStatus}
      profile={profile}
      onUpdateProfile={handleUpdateProfile}
      appearance={{
        ...DEFAULT_APPEARANCE_SETTINGS,
        theme: themeState.presetThemeId,
        typographyScale: themeState.typographyScale,
        reducedMotion: themeState.reducedMotion,
      }}
      onChangeTheme={handleChangeTheme}
      customThemes={themeState.customThemes}
      activeCustomThemeId={themeState.activeCustomThemeId}
      onSelectCustomTheme={handleSelectCustomTheme}
      onSaveCustomTheme={handleSaveCustomTheme}
      onDeleteCustomTheme={handleDeleteCustomTheme}
      onChangeTypographyScale={(scale: TypographyScale) => {
        applyTypographyScalePreference(scale);
        updateThemeState({ typographyScale: scale });
      }}
      onToggleReducedMotion={(reduced: boolean) => {
        applyReducedMotionPreference(reduced);
        updateThemeState({ reducedMotion: reduced });
      }}
      locale={i18nSnapshot.locale.startsWith("zh") ? "zh" : "en"}
      onLocaleChange={(nextLocale) => {
        persistGTLocale(nextLocale);
        setActiveLocale(nextLocale);
        updateClientPref({ language: nextLocale });
      }}
      effortDisplay={clientSettings.effortDisplay === "bars" ? "dots" : "label"}
      onEffortDisplayChange={(display) => {
        updateClientPref({ effortDisplay: display === "dots" ? "bars" : "label" });
      }}
      models={models}
      onRefreshRuntime={() => {
        if (resolvedEnvId) void refreshProvidersCmd({ environmentId: resolvedEnvId, input: {} });
      }}
      onToggleModelVisibility={handleToggleModelVisibility}
      onToggleModelFavorite={handleToggleModelFavorite}
      spaces={spaces}
      onRestoreDefaultSpaces={() => {
        controller.resetDefaultSpace();
        markSaved();
      }}
      onDeleteSpace={(spaceId) => {
        if (controller.deleteSpace(spaceId)) markSaved();
      }}
      onToggleViewCapability={(capabilityId, enabled) => {
        if (isResourceRefKind(capabilityId) && controller.setViewEnabled(capabilityId, enabled)) {
          markSaved();
        }
      }}
      projects={mappedProjects}
      devices={devices}
      onToggleSpeech={(enabled) => updateClientPref({ speechStreaming: enabled })}
      diagnostics={diagnostics}
      onCopyDiagnostics={handleCopyDiagnostics}
      usageCompleteness={usageResolution.completeness}
      hostPressureStatus={physicalResource.waitSummary.status}
    />
  );
}
