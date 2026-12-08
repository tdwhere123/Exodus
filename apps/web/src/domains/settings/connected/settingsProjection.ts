import {
  isReasoningSelect,
  resolveProviderInstanceDisplayName,
  selectableProviderOptionChoices,
} from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type {
  KeybindingShortcut,
  KeybindingWhenNode,
  ResolvedKeybindingsConfig,
} from "@exodus/contracts/content";
import type { ClientSettings, ServerProvider, ServerSettings } from "@exodus/contracts/host";
import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { DEFAULT_KEYBINDINGS, parseKeybindingShortcut, parseKeybindingWhenExpression } from "@exodus/shared/keybindings";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { countSpaceViews, type SpaceLayout } from "~/space/spaceLayout";
import type { SpaceStoreSnapshot } from "~/space/spaceStore";
import { describeResourceKind, type ViewRegistry } from "~/space/viewRegistry";
import { extractModelContextWindow } from "../providers/providerAuthModel";
import {
  UNKNOWN_METRIC,
  type AppearanceSettingsData,
  type AuthorizedProjectItem,
  type DevicesSettingsData,
  type GeneralSettingsData,
  type HostConnectionStatus,
  type IdleCompactionPreference,
  type ModelOption,
  type ModelProviderItem,
  type ModelsSettingsData,
  type PairedDeviceItem,
  type ProjectBotGrantItem,
  type ProjectsSettingsData,
  type ProviderConnectionStatus,
  type ProviderModelEntry,
  type ReasoningEffortLevel,
  type RuntimeHealthStatus,
  type SettingsKeybindingRow,
  type SpaceSummaryItem,
  type SpacesSettingsData,
  type ViewCapabilityCategory,
  type ViewCapabilityIconId,
  type ViewCapabilityToggle,
  type WorktreeDefaultsData,
} from "../settingsTypes";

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
export {
  EMPTY_USAGE_ATTRIBUTION,
  botNamesFromProjection,
  loadingUsageAttribution,
  mapUsageFromSummary,
  resolveEnvironmentUsageSelection,
  runBotIdsFromAttribution,
  usageAttributionFromCommand,
} from "./usageProjection";

export interface SpaceViewCapabilityMetadata {
  readonly kind: ResourceRefKind;
  readonly disableable: boolean;
  readonly comingSoon: boolean;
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
  readonly serverSettings?: Partial<ServerSettings> | null | undefined;
  readonly translate?: MessageResolver | undefined;
}

export interface MapDevicesInput {
  readonly hostName?: string | null | undefined;
  readonly hostAddress?: string | null | undefined;
  readonly hostStatus?: HostConnectionStatus | undefined;
  readonly serverVersion?: string | null | undefined;
  readonly canPairClient?: boolean | undefined;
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

function normalizeIdleCompaction(value: unknown): IdleCompactionPreference {
  if (value === "onReturn" || value === "beforeCacheExpires" || value === "off") {
    return value;
  }
  return "onReturn";
}

export function mapGeneralFromSettings(input: {
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
  readonly serverSettings?: Partial<ServerSettings> | null | undefined;
  readonly isDesktop?: boolean | undefined;
}): GeneralSettingsData {
  const client = input.clientSettings;
  const server = input.serverSettings;
  return {
    sendShortcut: client?.sendShortcut ?? "enter",
    followUpBehavior: client?.followUpBehavior ?? "steer",
    toolCallVisibility: client?.toolCallVisibility ?? "showAll",
    promptSuggestionsEnabled: Boolean(server?.promptSuggestionsEnabled),
    notificationMode: client?.notificationMode ?? "off",
    inAppNotificationsEnabled: Boolean(client?.inAppNotificationsEnabled),
    confirmQuit: client?.confirmQuit ?? "hold",
    confirmTerminalClose: client?.confirmTerminalClose ?? true,
    keepAwakeWhileAgentsWork: server?.keepAwakeWhileAgentsWork ?? true,
    isDesktop: input.isDesktop,
  };
}

export function mapAppearanceFromSettings(input: {
  readonly base: Pick<AppearanceSettingsData, "theme" | "typographyScale" | "reducedMotion">;
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
}): AppearanceSettingsData {
  const client = input.clientSettings;
  return {
    ...input.base,
    chatWidth: client?.chatWidth ?? "comfortable",
    timestampFormat: client?.timestampFormat ?? "locale",
    mathRenderingEnabled: Boolean(client?.mathRenderingEnabled),
    fontSizeCode: client?.fontSizeCode ?? 13,
    fontSizeTerminal: client?.fontSizeTerminal ?? 12,
    wordWrap: client?.wordWrap ?? true,
    diffLayout: client?.diffLayout ?? "stacked",
    diffColorScheme: client?.diffColorScheme ?? "red-green",
    diffIgnoreWhitespace: client?.diffIgnoreWhitespace ?? true,
  };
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
      const contextWindow = extractModelContextWindow(model);
      modelEntries.push({
        id: model.slug,
        name: model.name,
        visible: isVisible,
        favorite: isFavorite,
        isCustom: model.isCustom === true,
        ...(contextWindow ? { contextWindow } : {}),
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
  const fallbackModelId = input.serverSettings?.fallbackModelSelection?.model ?? null;

  return {
    runtime: {
      version: input.runtimeVersion?.trim() || piProvider?.version?.trim() || "Pi",
      status: runtimeStatus,
      ...(runtimeStatus !== "healthy" && piProvider?.message ? { detail: piProvider.message } : {}),
    },
    providers,
    availableModels,
    defaultModelId,
    fallbackModelId,
    reasoningEffort: normalizeReasoningEffort(reasoningOption?.value),
    idleCompaction: normalizeIdleCompaction(input.serverSettings?.idleCompaction),
    enableProviderUpdateChecks: input.serverSettings?.enableProviderUpdateChecks ?? true,
  };
}

function countLayoutViews(layout: SpaceLayout): number {
  return countSpaceViews(layout);
}

interface CatalogPluginDescriptor {
  readonly name: string;
  readonly description: string;
  readonly category: ViewCapabilityCategory;
  readonly icon: ViewCapabilityIconId;
  readonly comingSoon?: boolean | undefined;
}

const PLANNED_VIEW_KINDS: ReadonlySet<string> = new Set();

function describeCatalogPlugin(
  kind: ResourceRefKind,
  fallbackLabel: string,
  translate: MessageResolver,
): CatalogPluginDescriptor {
  switch (kind) {
    case "file":
      return {
        name: translate(msg("Files Explorer & Editor")),
        description: translate(
          msg("Browse repository files, inspect code, and edit workspace documents."),
        ),
        category: "code-files",
        icon: "files",
      };
    case "diff":
      return {
        name: translate(msg("Diff Inspector")),
        description: translate(
          msg("Review uncommitted changes, branch diffs, and line-by-line patches."),
        ),
        category: "code-files",
        icon: "diff",
      };
    case "git":
      return {
        name: translate(msg("Git Workbench")),
        description: translate(
          msg(
            "Stage hunks and files, commit, amend, switch branches, cherry-pick, and manage worktrees.",
          ),
        ),
        category: "source-control",
        icon: "git",
      };
    case "pr":
      return {
        name: translate(msg("Pull Requests")),
        description: translate(msg("Inspect project PRs, CI checks, review threads, and diffs.")),
        category: "source-control",
        icon: "pr",
      };
    case "issue":
      return {
        name: translate(msg("Issues")),
        description: translate(
          msg("Browse project issue trackers, view threads, comment, and update status."),
        ),
        category: "source-control",
        icon: "issue",
      };
    case "terminal":
      return {
        name: translate(msg("Integrated Terminal")),
        description: translate(msg("Interactive host shell scoped to the active project.")),
        category: "runtime",
        icon: "terminal",
      };
    case "preview":
      return {
        name: translate(msg("Browser Preview")),
        description: translate(
          msg("Live interactive dev-server and web preview inside the workspace."),
        ),
        category: "runtime",
        icon: "browser",
      };
    case "workflow":
      return {
        name: translate(msg("Workflows")),
        description: translate(
          msg(
            "Turn this on to create a workflow file when the host folder is empty, start an authorized run, and answer a waiting question with an optional reason. The plugin stays unloaded until you enable it.",
          ),
        ),
        category: "workflow",
        icon: "workflow",
      };
    case "artifact":
      return {
        name: translate(msg("Artifacts")),
        description: translate(msg("Open a produced artifact from its source identity.")),
        category: "code-files",
        icon: "files",
      };
    case "observation":
      return {
        name: translate(msg("Observations")),
        description: translate(
          msg("See a subscription’s status and recent event titles. Connector history comes later."),
        ),
        category: "runtime",
        icon: "search",
      };
    case "device":
      return {
        name: translate(msg("Mobile Devices")),
        description: translate(
          msg("Discover devices on configured hosts and open interactive sessions."),
        ),
        category: "runtime",
        icon: "device",
      };
    default:
      return {
        name: fallbackLabel,
        description: translate(msg("Optional panel that loads on demand in your spaces.")),
        category: "runtime",
        icon: "files",
      };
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
  const viewCapabilities: Array<ViewCapabilityToggle & { readonly disableable: boolean }> = [];

  for (const manifest of manifests) {
    const enabled = registry.isEnabled(manifest.kind);
    const kindInfo = describeResourceKind(manifest.kind);
    const comingSoon = PLANNED_VIEW_KINDS.has(manifest.kind);
    const permissionNote = manifest.disableable
      ? translate(
          msg(
            "Disabling stops loading this view bundle and pauses its subscriptions without revoking Bot permissions.",
          ),
        )
      : translate(
          msg("Core workspace view stays enabled. View availability never alters Bot permissions."),
        );

    metadataByKind[manifest.kind] = {
      kind: manifest.kind,
      disableable: manifest.disableable,
      comingSoon,
      domain: manifest.domain,
      permissionNote,
    };

    // Core non-disableable views are part of the shell and never listed as optional plugins.
    if (!manifest.disableable) {
      continue;
    }

    const descriptor = describeCatalogPlugin(manifest.kind, kindInfo.label, translate);
    viewCapabilities.push({
      id: manifest.kind,
      name: descriptor.name,
      description: descriptor.description,
      enabled: comingSoon ? false : enabled,
      category: descriptor.category,
      icon: descriptor.icon,
      builtIn: true,
      disableable: true,
      ...(comingSoon ? { comingSoon: true } : {}),
    });
  }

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
  const activeBots = Object.values(input.domainProjection?.bots ?? {})
    .filter((bot) => bot.lifecycle === "active")
    .sort((left, right) => {
      if (left.isMain !== right.isMain) return left.isMain ? -1 : 1;
      return left.name.localeCompare(right.name);
    });

  const folders: AuthorizedProjectItem[] = projects
    .filter((project) => project.isScratch !== true)
    .map((project) => {
      const activeGrants = grants.filter(
        (grant) => grant.projectId === project.id && grant.status === "active",
      );
      const grantedBotIds = new Set(activeGrants.map((grant) => grant.botId));
      const scopeLabel =
        activeGrants.length === 1
          ? translate(msg("1 Bot granted"))
          : activeGrants.length > 1
            ? translate(msg("{count} Bots granted", { count: String(activeGrants.length) }))
            : translate(msg("No Bots granted"));
      const botGrants: ReadonlyArray<ProjectBotGrantItem> = activeBots.map((bot) => ({
        botId: bot.botId,
        botName: bot.name,
        granted: grantedBotIds.has(bot.botId),
      }));
      return {
        id: project.id,
        name: project.title,
        path: project.workspaceRoot,
        scopeLabel,
        activeGrantCount: activeGrants.length,
        ...(botGrants.length > 0 ? { botGrants } : {}),
      };
    });

  const server = input.serverSettings;
  const cleanup = server?.worktreeCleanup;
  const worktreeDefaults: WorktreeDefaultsData | undefined = server
    ? {
        worktreesDirectory: server.worktreesDirectory ?? "",
        worktreeCleanupEnabled: cleanup?.mode === "custom",
        worktreeCleanupAfterDays:
          (cleanup?.mode === "custom" ? cleanup.rules.worktreeAfterDays : null) ?? 14,
        defaultAutoPull: Boolean(server.defaultAutoPull),
        defaultThreadEnvMode:
          server.defaultThreadEnvMode === "local" || server.defaultThreadEnvMode === "worktree"
            ? server.defaultThreadEnvMode
            : "inherit",
      }
    : undefined;

  return {
    folders,
    ...(worktreeDefaults ? { worktreeDefaults } : {}),
  };
}

export function mapDevicesFromHost(input: MapDevicesInput): DevicesSettingsData {
  const translate = input.translate ?? m;
  const client = input.clientSettings;
  const server = input.serverSettings;
  const speechLanguage = client?.speechLanguage;
  const voiceMicrophone =
    client?.voiceMicrophones?.find((entry) => entry.kind === "device")?.deviceId ??
    client?.voiceMicrophone ??
    "";
  const speechCustomWords = (client?.speechCustomWords ?? []).map((entry) => entry.term);
  const bgProfile = server?.backgroundActivityProfile;

  return {
    hostName: input.hostName?.trim() || translate(msg("Local host")),
    hostAddress: input.hostAddress?.trim() || UNKNOWN_METRIC,
    hostStatus: input.hostStatus ?? "offline",
    ...(input.serverVersion !== undefined ? { serverVersion: input.serverVersion } : {}),
    ...(input.canPairClient !== undefined ? { canPairClient: input.canPairClient } : {}),
    pairedDevices: input.pairedDevices ?? [],
    ...(server !== undefined
      ? {
          requireConnectDeviceApproval: Boolean(server?.requireConnectDeviceApproval),
          backgroundActivityProfile:
            bgProfile === "performance" || bgProfile === "battery-saver" ? bgProfile : "balanced",
          speechModelId: server?.speechModelId,
          speechAcceleration: server?.speechAcceleration,
        }
      : {}),
    // Dictation state strictly follows the speech setting; never OR with unrelated enableDeviceSupport.
    speechEnabled: Boolean(client?.speechStreaming),
    ...(speechLanguage ? { speechLanguage } : {}),
    ...(client !== undefined
      ? {
          voiceMicrophone,
          voiceShortcutMode: client?.voiceShortcutMode ?? "auto",
          speechRemoveFillerWords: client?.speechRemoveFillerWords ?? true,
          speechCustomWords,
        }
      : {}),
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

function encodeShortcut(shortcut: KeybindingShortcut): string | null {
  const modifiers: string[] = [];
  if (shortcut.modKey) modifiers.push("mod");
  if (shortcut.metaKey) modifiers.push("meta");
  if (shortcut.ctrlKey) modifiers.push("ctrl");
  if (shortcut.altKey) modifiers.push("alt");
  if (shortcut.shiftKey) modifiers.push("shift");
  if (!shortcut.key) return null;
  if (shortcut.key !== "+" && shortcut.key.includes("+")) return null;
  const key = shortcut.key === " " ? "space" : shortcut.key;
  return [...modifiers, key].join("+");
}

function encodeWhen(node: KeybindingWhenNode): string {
  switch (node.type) {
    case "identifier":
      return node.name;
    case "not":
      return `!(${encodeWhen(node.node)})`;
    case "and":
      return `(${encodeWhen(node.left)} && ${encodeWhen(node.right)})`;
    case "or":
      return `(${encodeWhen(node.left)} || ${encodeWhen(node.right)})`;
  }
}

export function canonicalShortcut(value: string): string | null {
  const parsed = parseKeybindingShortcut(value);
  return parsed ? encodeShortcut(parsed) : null;
}

export function canonicalWhen(value: string): string | null {
  const parsed = parseKeybindingWhenExpression(value);
  return parsed ? encodeWhen(parsed) : null;
}

const defaultKeybindingIdentities = new Set(
  DEFAULT_KEYBINDINGS.map((rule) =>
    JSON.stringify([
      rule.command,
      canonicalShortcut(rule.key) ?? rule.key,
      rule.when ? canonicalWhen(rule.when) : null,
    ]),
  ),
);

export function keybindingRowsFromConfig(
  resolved: ResolvedKeybindingsConfig | null | undefined,
): ReadonlyArray<SettingsKeybindingRow> {
  if (resolved == null) {
    return DEFAULT_KEYBINDINGS.map((rule) => ({
      id: `default:${rule.command}:${rule.key}:${rule.when ?? ""}`,
      command: rule.command,
      key: rule.key,
      ...(rule.when ? { when: rule.when } : {}),
      source: "default",
    }));
  }
  // The host sends its effective configuration, including inherited defaults and any retained
  // sibling contexts. Preserve that exact resolved set instead of merging defaults again.
  return resolved.flatMap((rule): SettingsKeybindingRow[] => {
    const key = encodeShortcut(rule.shortcut);
    if (key === null) return [];
    const when = rule.whenAst ? encodeWhen(rule.whenAst) : undefined;
    const identity = JSON.stringify([rule.command, key, when ?? null]);
    const source = defaultKeybindingIdentities.has(identity) ? "default" : "custom";
    return [
      {
        id: `${source}:${rule.command}:${key}:${when ?? ""}`,
        command: rule.command,
        key,
        ...(when ? { when } : {}),
        source,
      },
    ];
  });
}
