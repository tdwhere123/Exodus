import {
  isReasoningSelect,
  resolveProviderInstanceDisplayName,
  selectableProviderOptionChoices,
} from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ClientSettings, ServerProvider, ServerSettings } from "@exodus/contracts/host";
import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import type { SpaceLayout } from "~/space/spaceLayout";
import type { SpaceStoreSnapshot } from "~/space/spaceStore";
import { describeResourceKind, type ViewRegistry } from "~/space/viewRegistry";
import {
  UNKNOWN_METRIC,
  type AuthorizedProjectItem,
  type DevicesSettingsData,
  type HostConnectionStatus,
  type ModelOption,
  type ModelProviderItem,
  type ModelsSettingsData,
  type PairedDeviceItem,
  type ProjectsSettingsData,
  type ProviderConnectionStatus,
  type ProviderModelEntry,
  type ReasoningEffortLevel,
  type RuntimeHealthStatus,
  type SpaceSummaryItem,
  type SpacesSettingsData,
  type ViewCapabilityCategory,
  type ViewCapabilityIconId,
  type ViewCapabilityToggle,
} from "../settingsTypes";
import { resolveUsageTotalsAndCompleteness } from "./personaProfileAdapter";

export {
  mapProfileFromProjection,
  parseAboutMePersonaDocument,
  resolveUsageTotalsAndCompleteness,
  serializeAboutMePersonaDocument,
  type MapProfileInput,
  type ParsedAboutMeDocument,
  type ProfileProjectionOutput,
  type ResolvedUsageCompleteness,
  type UsageProjectionResult,
} from "./personaProfileAdapter";
export { mapDiagnosticsFromResources, type MapDiagnosticsInput } from "./diagnosticsProjection";

export interface SpaceViewCapabilityMetadata {
  readonly kind: ResourceRefKind;
  readonly disableable: boolean;
  readonly domain: string;
  readonly permissionNote: string;
}

export interface MapSpacesOutput {
  readonly spaces: SpacesSettingsData;
  readonly viewCapabilities: ReadonlyArray<
    ViewCapabilityToggle & { readonly disableable: boolean }
  >;
  readonly metadataByKind: Readonly<Record<string, SpaceViewCapabilityMetadata>>;
}

export interface MapModelsInput {
  readonly providers?: ReadonlyArray<ServerProvider> | null | undefined;
  readonly serverSettings?: Partial<ServerSettings> | null | undefined;
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
  readonly runtimeVersion?: string | null | undefined;
}

export interface MapProjectsInput {
  readonly projects?: ReadonlyArray<EnvironmentProject> | null | undefined;
  readonly domainProjection?: DomainProjectionState | null | undefined;
  readonly translate?: MessageResolver | undefined;
}

export interface MapDevicesInput {
  readonly hostName?: string | null | undefined;
  readonly hostAddress?: string | null | undefined;
  readonly hostStatus?: HostConnectionStatus | undefined;
  readonly pairedDevices?: ReadonlyArray<PairedDeviceItem> | null | undefined;
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
  readonly serverSettings?: Partial<ServerSettings> | null | undefined;
  readonly translate?: MessageResolver | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mapProviderStatus(provider: ServerProvider): ProviderConnectionStatus {
  if (!provider.enabled || provider.status === "disabled") return "disconnected";
  if (provider.status === "error") return "error";
  if (provider.auth.status === "unauthenticated") return "needs_auth";
  if (provider.status === "ready") return "connected";
  return "disconnected";
}

export function readCustomModelsFromInstance(
  serverSettings: Partial<ServerSettings> | null | undefined,
  instanceId: ProviderInstanceId,
): ReadonlyArray<{ slug: string; name: string }> {
  const instance = serverSettings?.providerInstances?.[instanceId];
  if (!instance || !isRecord(instance.config)) return [];
  const raw = instance.config.customModels;
  if (!Array.isArray(raw)) return [];
  const entries: Array<{ slug: string; name: string }> = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim().length > 0) {
      const slug = item.trim();
      entries.push({ slug, name: slug });
    } else if (isRecord(item) && typeof item.slug === "string" && item.slug.trim().length > 0) {
      const slug = item.slug.trim();
      const name = typeof item.name === "string" && item.name.trim().length > 0 ? item.name : slug;
      entries.push({ slug, name });
    }
  }
  return entries;
}

function normalizeReasoningEffort(value: unknown): ReasoningEffortLevel {
  if (value === "low" || value === "medium" || value === "high" || value === "xhigh") {
    return value;
  }
  return "medium";
}

export function mapModelsFromProviders(input: MapModelsInput): ModelsSettingsData {
  const serverProviders = input.providers ?? [];
  const clientFavorites = input.clientSettings?.favorites ?? [];
  const favoriteSet = new Set(clientFavorites.map((entry) => `${entry.provider}:${entry.model}`));
  const providerModelPrefs = input.clientSettings?.providerModelPreferences ?? {};

  const providers: ModelProviderItem[] = [];
  const availableModels: ModelOption[] = [];

  for (const serverProvider of serverProviders) {
    const providerName = resolveProviderInstanceDisplayName(serverProvider);
    const hiddenSet = new Set(providerModelPrefs[serverProvider.instanceId]?.hiddenModels ?? []);
    const customEntries = readCustomModelsFromInstance(
      input.serverSettings,
      serverProvider.instanceId,
    );
    const seenSlugs = new Set<string>();
    const modelEntries: ProviderModelEntry[] = [];

    for (const model of serverProvider.models) {
      seenSlugs.add(model.slug);
      const isVisible = !hiddenSet.has(model.slug);
      const isFavorite = favoriteSet.has(`${serverProvider.instanceId}:${model.slug}`);
      const descriptors = model.capabilities?.optionDescriptors ?? [];
      const reasoningDescriptor = descriptors.find(isReasoningSelect);
      const effortCount = reasoningDescriptor
        ? selectableProviderOptionChoices(reasoningDescriptor).length
        : 0;
      const supportsFastMode = descriptors.some(
        (descriptor) =>
          descriptor.id === "fastMode" ||
          (descriptor.id === "serviceTier" &&
            descriptor.type === "select" &&
            descriptor.options.some((option) => option.id === "fast" || option.label === "Fast")),
      );
      modelEntries.push({
        id: model.slug,
        name: model.name,
        visible: isVisible,
        favorite: isFavorite,
        isCustom: model.isCustom === true,
        ...(effortCount > 0 ? { effortCount } : {}),
        ...(supportsFastMode ? { supportsFastMode: true } : {}),
      });
      if (isVisible) {
        availableModels.push({
          id: model.slug,
          label: model.name,
          providerName,
        });
      }
    }

    for (const custom of customEntries) {
      if (seenSlugs.has(custom.slug)) continue;
      seenSlugs.add(custom.slug);
      const isVisible = !hiddenSet.has(custom.slug);
      const isFavorite = favoriteSet.has(`${serverProvider.instanceId}:${custom.slug}`);
      modelEntries.push({
        id: custom.slug,
        name: custom.name,
        visible: isVisible,
        favorite: isFavorite,
        isCustom: true,
      });
      if (isVisible) {
        availableModels.push({
          id: custom.slug,
          label: custom.name,
          providerName,
        });
      }
    }

    providers.push({
      id: serverProvider.instanceId,
      name: providerName,
      status: mapProviderStatus(serverProvider),
      modelCount: modelEntries.length,
      models: modelEntries,
      ...(serverProvider.auth.label ? { authKindLabel: serverProvider.auth.label } : {}),
      ...(serverProvider.auth.type ? { accountLabel: serverProvider.auth.type } : {}),
    });
  }

  const piProvider = serverProviders.find((provider) => provider.driver === PI_DRIVER_KIND);
  const runtimeStatus: RuntimeHealthStatus =
    !piProvider?.installed || !piProvider.enabled || piProvider.status === "disabled"
      ? "offline"
      : piProvider.status === "error" ||
          (piProvider.status === "warning" && piProvider.auth.status !== "unauthenticated")
        ? "degraded"
        : "healthy";

  const selection = input.serverSettings?.textGenerationModelSelection;
  const reasoningOption = selection?.options?.find((opt) => opt.id === "reasoningEffort");
  const defaultModelId = selection?.model ?? availableModels[0]?.id ?? "";

  return {
    runtime: {
      version: input.runtimeVersion?.trim() || piProvider?.version?.trim() || "Pi",
      status: runtimeStatus,
      ...(runtimeStatus !== "healthy" && piProvider?.message ? { detail: piProvider.message } : {}),
    },
    providers,
    availableModels,
    defaultModelId,
    reasoningEffort: normalizeReasoningEffort(reasoningOption?.value),
  };
}

function countLayoutViews(layout: SpaceLayout): number {
  const navCount = layout.navigation.view ? 1 : 0;
  const activityExtras = layout.activity.extras.views.length;
  const resourceViews = layout.resources.panes.reduce((sum, pane) => sum + pane.views.length, 0);
  return navCount + activityExtras + resourceViews;
}

function mapDomainToCapabilityCategory(domain: string): ViewCapabilityCategory {
  switch (domain) {
    case "preview":
      return "preview";
    case "workflow":
    case "automation":
      return "workflow";
    case "reading":
    case "relations":
      return "reading";
    default:
      return "engineering";
  }
}

function mapKindToIconId(kind: string): ViewCapabilityIconId {
  switch (kind) {
    case "git":
    case "diff":
    case "pr":
      return "git";
    case "terminal":
      return "terminal";
    case "preview":
      return "browser";
    case "device":
      return "device";
    case "workflow":
    case "automation":
      return "workflow";
    default:
      return "files";
  }
}

export function mapSpacesFromStore(
  snapshot: SpaceStoreSnapshot,
  registry: ViewRegistry,
  translate: MessageResolver = m,
): MapSpacesOutput {
  const spaces: SpaceSummaryItem[] = snapshot.spaces.map((space) => ({
    id: space.id,
    name: space.name,
    isDefault: space.isDefault,
    viewCount: countLayoutViews(space.saved),
  }));

  const manifests = registry.list();
  const metadataByKind: Record<string, SpaceViewCapabilityMetadata> = {};
  const viewCapabilities: Array<ViewCapabilityToggle & { readonly disableable: boolean }> =
    manifests.map((manifest) => {
      const enabled = registry.isEnabled(manifest.kind);
      const kindInfo = describeResourceKind(manifest.kind);
      const permissionNote = manifest.disableable
        ? translate(
            msg(
              "Disabling stops loading this view bundle and pauses its subscriptions without revoking Bot permissions.",
            ),
          )
        : translate(
            msg(
              "Core workspace view stays enabled. View availability never alters Bot permissions.",
            ),
          );

      metadataByKind[manifest.kind] = {
        kind: manifest.kind,
        disableable: manifest.disableable,
        domain: manifest.domain,
        permissionNote,
      };

      return {
        id: manifest.kind,
        name: kindInfo.label,
        description: permissionNote,
        enabled,
        category: mapDomainToCapabilityCategory(manifest.domain),
        icon: mapKindToIconId(manifest.kind),
        builtIn: true,
        disableable: manifest.disableable,
      };
    });

  return {
    spaces: {
      spaces,
      viewCapabilities,
    },
    viewCapabilities,
    metadataByKind,
  };
}

export function mapProjectsFromState(input: MapProjectsInput): ProjectsSettingsData {
  const translate = input.translate ?? m;
  const projects = input.projects ?? [];
  const grants = Object.values(input.domainProjection?.grants ?? {});

  const folders: AuthorizedProjectItem[] = projects
    .filter((project) => project.isScratch !== true)
    .map((project) => {
      const activeGrants = grants.filter(
        (grant) => grant.projectId === project.id && grant.status === "active",
      );
      const scopeLabel =
        activeGrants.length === 1
          ? translate(msg("1 Bot granted"))
          : activeGrants.length > 1
            ? translate(msg("{count} Bots granted", { count: String(activeGrants.length) }))
            : translate(msg("No Bots granted"));
      return {
        id: project.id,
        name: project.title,
        path: project.workspaceRoot,
        scopeLabel,
        activeGrantCount: activeGrants.length,
      };
    });

  return { folders };
}

export function mapDevicesFromHost(input: MapDevicesInput): DevicesSettingsData {
  const translate = input.translate ?? m;
  const speechLanguage = input.clientSettings?.speechLanguage;
  return {
    hostName: input.hostName?.trim() || translate(msg("Local host")),
    hostAddress: input.hostAddress?.trim() || UNKNOWN_METRIC,
    hostStatus: input.hostStatus ?? "offline",
    pairedDevices: input.pairedDevices ?? [],
    speechEnabled:
      (input.serverSettings?.enableDeviceSupport ?? false) ||
      Boolean(input.clientSettings?.speechStreaming),
    ...(speechLanguage ? { speechLanguage } : {}),
  };
}

export function buildModelVisibilityPatch(input: {
  readonly modelId: string;
  readonly visible: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings: ServerSettings;
  readonly clientSettings: ClientSettings;
}): Pick<ClientSettings, "providerModelPreferences"> | null {
  const providerId = findModelProviderInstance(input)?.instanceId;
  if (!providerId) return null;
  const currentPrefs = input.clientSettings.providerModelPreferences[providerId] ?? {
    hiddenModels: [],
    modelOrder: [],
  };
  const nextHidden = input.visible
    ? currentPrefs.hiddenModels.filter((slug) => slug !== input.modelId)
    : Array.from(new Set([...currentPrefs.hiddenModels, input.modelId]));
  return {
    providerModelPreferences: {
      ...input.clientSettings.providerModelPreferences,
      [providerId]: { hiddenModels: nextHidden, modelOrder: [...currentPrefs.modelOrder] },
    },
  };
}

export function buildModelFavoritePatch(input: {
  readonly modelId: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings?: ServerSettings | undefined;
  readonly clientSettings: ClientSettings;
}): Pick<ClientSettings, "favorites"> | null {
  const providerId = findModelProviderInstance(input)?.instanceId;
  if (!providerId) return null;
  const isFavorite = input.clientSettings.favorites.some(
    (entry) => entry.provider === providerId && entry.model === input.modelId,
  );
  const filtered = input.clientSettings.favorites.filter(
    (entry) => !(entry.provider === providerId && entry.model === input.modelId),
  );
  return {
    favorites: isFavorite
      ? filtered
      : [...filtered, { provider: providerId, model: input.modelId }],
  };
}

export function findModelProviderInstance(input: {
  readonly modelId: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings?: ServerSettings | undefined;
}): ServerProvider | undefined {
  const { modelId, providers, serverSettings } = input;
  return (
    providers.find((provider) => provider.models.some((model) => model.slug === modelId)) ??
    providers.find((provider) =>
      readCustomModelsFromInstance(serverSettings, provider.instanceId).some(
        (model) => model.slug === modelId,
      ),
    )
  );
}

export function resolveHostConnectionStatus(phase: string | undefined): HostConnectionStatus {
  if (phase === "connected") return "online";
  if (phase === "connecting" || phase === "reconnecting") return "starting";
  return "offline";
}

export function resolveEnvironmentUsageSelection(input: {
  readonly environmentId: string | null;
  readonly selectedEnvironments: ReadonlyArray<{
    readonly environmentId: string;
    readonly error: string | null;
    readonly canReadDiagnostics: boolean;
    readonly summary: Parameters<typeof resolveUsageTotalsAndCompleteness>[0]["usageSummary"];
  }>;
  readonly isPending: boolean;
  readonly isPartial: boolean;
}) {
  const activeEnvUsage = input.environmentId
    ? (input.selectedEnvironments.find((env) => env.environmentId === input.environmentId) ?? null)
    : null;
  const usageSummary = activeEnvUsage?.summary ?? null;
  const derivedCompleteness =
    activeEnvUsage !== null &&
    (activeEnvUsage.error !== null || !activeEnvUsage.canReadDiagnostics || input.isPending)
      ? ("unknown" as const)
      : input.isPartial
        ? ("partial" as const)
        : undefined;
  return {
    usageSummary,
    usageResolution: resolveUsageTotalsAndCompleteness({
      usageSummary,
      ...(derivedCompleteness !== undefined ? { usageCompleteness: derivedCompleteness } : {}),
    }),
  };
}
