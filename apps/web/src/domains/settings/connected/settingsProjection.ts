import { selectPendingProjectGrantRequests } from "@exodus/client-runtime/access";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@exodus/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";
import * as DateTime from "effect/DateTime";
import type { AuthPairingLink } from "@exodus/contracts/access";
import { resolveProviderInstanceDisplayName } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type {
  KeybindingShortcut,
  KeybindingWhenNode,
  ResolvedKeybindingsConfig,
} from "@exodus/contracts/content";
import type { ClientSettings, ServerProvider, ServerSettings } from "@exodus/contracts/host";
import { DEFAULT_CODE_FONT_SIZE } from "@exodus/contracts/host";
import type { EnvironmentId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import {
  DEFAULT_KEYBINDINGS,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
} from "@exodus/shared/keybindings";
import { resolveWorktreeCleanup } from "@exodus/shared/projectSettings";
import { modelThinkingChoices, savedThinkingLevel } from "@exodus/shared/model";
import { resolveModelPreferences } from "@exodus/shared/serverSettings";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { collectFloatingViews, collectResourcesViews, countSpaceViews } from "~/space/spaceLayout";
import type { SpaceStoreSnapshot } from "~/space/spaceStore";
import { describeResourceKind, type ViewRegistry } from "~/space/viewRegistry";
import { VIEW_CATALOG_SPECS } from "../navigation/settingsNavigation";
import { mapServerModelToEntry } from "../providers/providerAuthModel";
import {
  DEFAULT_GENERAL,
  UNKNOWN_METRIC,
  worktreeDefaultsFromHost,
  type AppearanceSettingsData,
  type AuthorizedProjectItem,
  type ProjectPreferences,
  type DevicesSettingsData,
  type GeneralSettingsData,
  type HostConnectionStatus,
  type ModelOption,
  type ModelProviderItem,
  type ModelsSettingsData,
  type PairedDeviceItem,
  type ProjectsSettingsData,
  type ProviderConnectionStatus,
  type ProviderModelEntry,
  type RuntimeHealthStatus,
  type SettingsKeybindingRow,
  type ViewCapabilityToggle,
} from "../settingsTypes";

export {
  mapProfileFromProjection,
  parseAboutMePersonaDocument,
  resolveUsageTotalsAndCompleteness,
  serializeAboutMePersonaDocument,
  type MapProfileInput,
} from "./personaProfileAdapter";
export { mapDiagnosticsFromResources, type MapDiagnosticsInput } from "./diagnosticsProjection";
export {
  botNamesFromProjection,
  mapUsageFromSummary,
  resolveEnvironmentUsageSelection,
  runBotIdsFromAttribution,
} from "./usageProjection";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const mapProviderStatus = (p: ServerProvider): ProviderConnectionStatus =>
  !p.enabled || p.status === "disabled"
    ? "disconnected"
    : p.status === "error"
      ? "error"
      : p.auth.status === "unauthenticated"
        ? "needs_auth"
        : "connected";

export function readCustomModelsFromInstance(
  serverSettings: Partial<ServerSettings> | null | undefined,
  instanceId: ProviderInstanceId,
): ReadonlyArray<{ readonly slug: string; readonly name: string }> {
  const cfg = serverSettings?.providerInstances?.[instanceId]?.config;
  const raw = isRecord(cfg) && Array.isArray(cfg.customModels) ? cfg.customModels : [];
  return raw.flatMap((item) => {
    if (typeof item === "string" && item.trim()) return [{ slug: item.trim(), name: item.trim() }];
    if (isRecord(item) && typeof item.slug === "string" && item.slug.trim()) {
      const slug = item.slug.trim();
      const n = typeof item.name === "string" ? item.name.trim() : "";
      return [{ slug, name: n || slug }];
    }
    return [];
  });
}

const normCompaction = (v: unknown): NonNullable<ModelsSettingsData["idleCompaction"]> =>
  v === "onReturn" || v === "beforeCacheExpires" || v === "off" ? v : "onReturn";

export const mapGeneralFromSettings = ({
  clientSettings: c,
  serverSettings: s,
  canWriteSettings,
  isDesktop,
}: {
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
  readonly serverSettings?: Partial<ServerSettings> | null | undefined;
  readonly canWriteSettings?: boolean;
  readonly isDesktop?: boolean | undefined;
}): GeneralSettingsData => ({
  hostAccess: !s ? "pending" : canWriteSettings ? "editable" : "readOnly",
  sendShortcut: c?.sendShortcut ?? DEFAULT_GENERAL.sendShortcut,
  followUpBehavior: c?.followUpBehavior ?? DEFAULT_GENERAL.followUpBehavior,
  workLocationDisplay: c?.workLocationDisplay ?? DEFAULT_GENERAL.workLocationDisplay,
  toolCallVisibility: c?.toolCallVisibility ?? DEFAULT_GENERAL.toolCallVisibility,
  responseStreamingMode: s?.responseStreamingMode ?? DEFAULT_GENERAL.responseStreamingMode,
  notificationMode: c?.notificationMode ?? DEFAULT_GENERAL.notificationMode,
  inAppNotificationsEnabled: Boolean(c?.inAppNotificationsEnabled),
  notificationQuietHours: c?.notificationQuietHours ?? null,
  confirmQuit: c?.confirmQuit ?? DEFAULT_GENERAL.confirmQuit,
  confirmTerminalClose: c?.confirmTerminalClose ?? DEFAULT_GENERAL.confirmTerminalClose,
  keepAwakeWhileAgentsWork: s?.keepAwakeWhileAgentsWork ?? DEFAULT_GENERAL.keepAwakeWhileAgentsWork,
  isDesktop,
});

export const mapAppearanceFromSettings = ({
  base,
  clientSettings: c,
}: {
  readonly base: Pick<AppearanceSettingsData, "theme" | "typographyScale" | "reducedMotion">;
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
}): AppearanceSettingsData => ({
  ...base,
  chatWidth: c?.chatWidth ?? "comfortable",
  timestampFormat: c?.timestampFormat ?? "locale",
  mathRenderingEnabled: Boolean(c?.mathRenderingEnabled),
  fontFamilySans: c?.fontFamilySans,
  fontFamilyCode: c?.fontFamilyCode,
  readingWeight: c?.readingWeight,
  readingSpacing: c?.readingSpacing,
  fontSizeInterface: c?.fontSizeInterface,
  fontSizeCode: c?.fontSizeCode ?? DEFAULT_CODE_FONT_SIZE,
  fontSizeTerminal: c?.fontSizeTerminal ?? 12,
  wordWrap: c?.wordWrap ?? true,
  diffLayout: c?.diffLayout ?? "stacked",
  diffColorScheme: c?.diffColorScheme ?? "red-green",
  diffIgnoreWhitespace: c?.diffIgnoreWhitespace ?? true,
});

/** The host is authoritative even when it explicitly cleared all preferences. */
export function preferencesForInstance(
  instanceId: ProviderInstanceId,
  settings?: Partial<ServerSettings> | null,
) {
  const { favorites, providerModelPreferences } = resolveModelPreferences({
    favorites: settings?.favorites ?? null,
    providerModelPreferences: settings?.providerModelPreferences ?? null,
  });
  return {
    hiddenModelSlugs: new Set(providerModelPreferences[instanceId]?.hiddenModels ?? []),
    favoriteModelSlugs: new Set(
      favorites.filter((f) => f.provider === instanceId).map((f) => f.model),
    ),
  };
}

export function mapModelsFromProviders(input: {
  readonly providers?: ReadonlyArray<ServerProvider> | null | undefined;
  readonly serverSettings?: Partial<ServerSettings> | null | undefined;
  readonly runtimeVersion?: string | null | undefined;
}): ModelsSettingsData {
  const list = input.providers ?? [];
  const providers: ModelProviderItem[] = [];
  const availableModels: ModelOption[] = [];

  for (const sp of list) {
    const providerName = resolveProviderInstanceDisplayName(sp);
    const { hiddenModelSlugs: hidden, favoriteModelSlugs: favs } = preferencesForInstance(
      sp.instanceId,
      input.serverSettings,
    );
    const models: ProviderModelEntry[] = [];
    const seen = new Set<string>();
    const push = (e: ProviderModelEntry, model?: ServerProvider["models"][number]) => {
      models.push(e);
      if (e.visible && model?.supportsTextGeneration !== false)
        availableModels.push({
          id: e.id,
          instanceId: sp.instanceId,
          label: e.name,
          providerName,
          thinkingChoices: modelThinkingChoices(model?.capabilities),
        });
    };
    for (const mEntry of sp.models) {
      seen.add(mEntry.slug);
      push(mapServerModelToEntry(mEntry, hidden, favs, sp.instanceId), mEntry);
    }
    for (const c of readCustomModelsFromInstance(input.serverSettings, sp.instanceId)) {
      if (seen.has(c.slug)) continue;
      seen.add(c.slug);
      push(
        mapServerModelToEntry(
          { ...c, isCustom: true, capabilities: null },
          hidden,
          favs,
          sp.instanceId,
        ),
      );
    }
    providers.push({
      id: sp.instanceId,
      name: providerName,
      status: mapProviderStatus(sp),
      modelCount: models.length,
      models,
      ...(sp.auth.label ? { authKindLabel: sp.auth.label } : {}),
      ...(sp.auth.type ? { accountLabel: sp.auth.type } : {}),
    });
  }

  const pi = list.find((p) => p.driver === PI_DRIVER_KIND);
  const runtimeStatus: RuntimeHealthStatus =
    !pi?.installed || !pi.enabled || pi.status === "disabled"
      ? "offline"
      : pi.status === "error" || (pi.status === "warning" && pi.auth.status !== "unauthenticated")
        ? "degraded"
        : "healthy";
  const sel = input.serverSettings?.textGenerationModelSelection;
  return {
    runtime: {
      version: input.runtimeVersion?.trim() || pi?.version?.trim() || "Pi",
      status: runtimeStatus,
      ...(runtimeStatus !== "healthy" && pi?.message ? { detail: pi.message } : {}),
    },
    providers,
    availableModels,
    hostPending: input.serverSettings === null,
    defaultModelId: sel?.model ?? "",
    defaultInstanceId: sel?.instanceId,
    fallbackInstanceId: input.serverSettings?.fallbackModelSelection?.instanceId,
    fallbackModelId: input.serverSettings?.fallbackModelSelection?.model ?? null,
    reasoningEffort: savedThinkingLevel(sel),
    fallbackReasoningEffort: savedThinkingLevel(input.serverSettings?.fallbackModelSelection),
    idleCompaction: normCompaction(input.serverSettings?.idleCompaction),
    enableProviderUpdateChecks: input.serverSettings?.enableProviderUpdateChecks ?? true,
  };
}

function mapConfigurableWorkspaceViews(
  registry: ViewRegistry,
  translate: MessageResolver = m,
): Array<ViewCapabilityToggle & { readonly id: ResourceRefKind; readonly disableable: true }> {
  return registry.list().flatMap((manifest) => {
    if (!manifest.disableable) return [];
    const spec = VIEW_CATALOG_SPECS[manifest.kind];
    return [
      {
        id: manifest.kind,
        name: translate(spec?.[0] ?? describeResourceKind(manifest.kind).label),
        description: spec
          ? translate(spec[1])
          : translate(msg("Optional panel that loads on demand in your spaces.")),
        enabled: registry.isEnabled(manifest.kind),
        category: spec?.[2] ?? "runtime",
        icon: spec?.[3] ?? "files",
        builtIn: true,
        disableable: true as const,
      },
    ];
  });
}

export function mapSpacesFromStore(
  snapshot: SpaceStoreSnapshot,
  registry: ViewRegistry,
  translate: MessageResolver = m,
) {
  const spaces = snapshot.spaces.map((s) => ({
    id: s.id,
    name: s.name,
    isDefault: s.isDefault,
    isActive: s.id === snapshot.activeSpaceId,
    viewNames: [
      ...new Set(
        [
          ...(s.saved.navigation.view ? [s.saved.navigation.view] : []),
          ...s.saved.activity.extras.views,
          ...collectResourcesViews(s.saved.resources),
          ...collectFloatingViews(s.saved),
        ].map(({ resource }) => translate(describeResourceKind(resource.kind).label)),
      ),
    ],
    viewCount: countSpaceViews(s.saved),
    layout: s.saved,
  }));
  const metadataByKind: Record<
    string,
    {
      readonly kind: string;
      readonly disableable: boolean;
      readonly comingSoon: boolean;
      readonly domain: string;
      readonly permissionNote: string;
    }
  > = {};

  for (const manifest of registry.list()) {
    metadataByKind[manifest.kind] = {
      kind: manifest.kind,
      disableable: manifest.disableable,
      comingSoon: false,
      domain: manifest.domain,
      permissionNote: translate(
        manifest.disableable
          ? msg(
              "Disabling stops loading this view bundle and pauses its subscriptions without revoking Bot permissions.",
            )
          : msg(
              "Core workspace view stays enabled. View availability never alters Bot permissions.",
            ),
      ),
    };
  }
  const viewCapabilities = mapConfigurableWorkspaceViews(registry, translate);
  return { spaces: { spaces }, viewCapabilities, metadataByKind };
}

export function mapProjectsFromState(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projects?: ReadonlyArray<EnvironmentProject> | null | undefined;
  readonly domainProjection?: DomainProjectionState | null | undefined;
  readonly serverSettings?: ServerSettings | null | undefined;
  readonly translate?: MessageResolver | undefined;
}): ProjectsSettingsData & { readonly hostProjects: ReadonlyArray<EnvironmentProject> } {
  const translate = input.translate ?? m;
  // IDs may repeat on different hosts. Resolve the list once for grants, dialogs and writes.
  const hostProjects = (input.projects ?? []).filter(
    (p) => p.environmentId === input.environmentId,
  );
  const grants = Object.values(input.domainProjection?.grants ?? {});
  const pending = input.domainProjection
    ? selectPendingProjectGrantRequests(input.domainProjection)
    : [];
  const bots = Object.values(input.domainProjection?.bots ?? {})
    .filter((b) => b.lifecycle === "active")
    .sort((l, r) => (l.isMain !== r.isMain ? (l.isMain ? -1 : 1) : l.name.localeCompare(r.name)));

  const server = input.environmentId ? input.serverSettings : null;
  const worktreeDefaults = server ? worktreeDefaultsFromHost(server) : undefined;
  const folders: AuthorizedProjectItem[] = hostProjects
    .filter((p) => p.isScratch !== true)
    .map((p) => {
      const granted = new Map(
        bots.flatMap((bot) => {
          const record = grants.find((g) => g.projectId === p.id && g.botId === bot.botId);
          return record?.status === "revoked"
            ? []
            : [[bot.botId, record?.access ?? "read"] as const];
        }),
      );
      const n = bots.length
        ? granted.size
        : grants.filter((g) => g.projectId === p.id && g.status === "active").length;
      const scopeLabel =
        n === 1
          ? translate(msg("1 Bot granted"))
          : n > 1
            ? translate(msg("{count} Bots granted", { count: String(n) }))
            : translate(msg("No Bots granted"));
      const botGrants = bots.map((b) => ({
        botId: b.botId,
        botName: b.name,
        access: granted.get(b.botId) ?? null,
        pending: pending
          .filter((r) => r.projectId === p.id && r.botId === b.botId)
          .map((r) => {
            const work = r.workItemId ? input.domainProjection?.workItems[r.workItemId] : null;
            const action =
              r.targetKind === "worker_dispatch"
                ? translate(msg("Approve and resume Worker"))
                : r.targetKind === "project_access"
                  ? translate(msg("Allow folder access"))
                  : translate(msg("Approve and switch project"));
            return {
              id: r.requestId,
              label: work ? `${action} · ${work.title ?? work.goal}` : action,
            };
          }),
      }));
      const stored = server?.projectSettingsOverrides[p.id];
      const preferences: ProjectPreferences | undefined =
        server && worktreeDefaults
          ? {
              projectId: p.id,
              reply: stored?.responseStreamingMode ?? "inherit",
              hostReply: server.responseStreamingMode,
              cleanup:
                stored?.worktreeCleanup === undefined
                  ? "inherit"
                  : (stored.worktreeCleanup?.mode ?? "storage"),
              hostCleanup: worktreeDefaults.cleanupMode,
              rules:
                stored?.worktreeCleanup === undefined
                  ? worktreeDefaults.cleanupRules
                  : resolveWorktreeCleanup(server, p.id),
            }
          : undefined;
      return {
        ...(preferences ? { preferences } : {}),
        id: p.id,
        name: p.title,
        path: p.workspaceRoot,
        scopeLabel,
        activeGrantCount: n,
        ...(botGrants.length > 0 ? { botGrants } : {}),
      };
    });

  return {
    hostProjects,
    folders,
    worktreeDefaults,
  };
}

export function mapDevicesFromHost(input: {
  readonly hostName?: string | null | undefined;
  readonly hostAddress?: string | null | undefined;
  readonly hostStatus?: HostConnectionStatus | undefined;
  readonly serverVersion?: string | null | undefined;
  readonly canPairClient?: boolean | undefined;
  readonly canRevoke?: boolean | undefined;
  readonly pairedDevices?: ReadonlyArray<PairedDeviceItem> | null | undefined;
  readonly pairingLinks?: readonly AuthPairingLink[] | undefined;
  readonly clientSettings?: Partial<ClientSettings> | null | undefined;
  readonly serverSettings?: ServerSettings | null | undefined;
  readonly translate?: MessageResolver | undefined;
}): DevicesSettingsData {
  const translate = input.translate ?? m;
  const { clientSettings: c, serverSettings: s } = input;
  const bg = s ? resolveServerBackgroundActivitySettings(s) : null;
  return {
    hostName: input.hostName?.trim() || translate(msg("Local host")),
    hostAddress: input.hostAddress?.trim() || UNKNOWN_METRIC,
    hostStatus: input.hostStatus ?? "offline",
    ...(input.serverVersion !== undefined ? { serverVersion: input.serverVersion } : {}),
    ...(input.canPairClient !== undefined ? { canPairClient: input.canPairClient } : {}),
    canRevoke: input.canRevoke,
    pairedDevices: input.pairedDevices ?? null,
    pairingLinks: (input.pairingLinks ?? []).map(
      ({ id, label, permissions, expiresAt, connectDeviceRequest }) => ({
        id,
        label: connectDeviceRequest?.verificationCode ?? label,
        permissions,
        expiresAt: new Date(DateTime.toEpochMillis(expiresAt)).toLocaleString(),
        connectRequest: connectDeviceRequest !== undefined,
      }),
    ),
    ...(s && bg
      ? {
          requireConnectDeviceApproval: Boolean(s.requireConnectDeviceApproval),
          backgroundActivityProfile: bg.profile,
          gitFetch: {
            intervalMs: Duration.toMillis(bg.automaticGitFetchInterval),
            presetMs: Duration.toMillis(
              getBackgroundActivityPresetSettings(bg.profile).automaticGitFetchInterval,
            ),
          },
          speechModelId: s.speechModelId,
          speechAcceleration: s.speechAcceleration,
        }
      : {}),
    // Dictation state strictly follows the speech setting; never OR with unrelated enableDeviceSupport.
    speechEnabled: Boolean(c?.speechStreaming),
    ...(c?.speechLanguage ? { speechLanguage: c.speechLanguage } : {}),
    ...(c !== undefined && c !== null
      ? {
          voiceMicrophone:
            c.voiceMicrophones?.find((e) => e.kind === "device")?.deviceId ??
            c.voiceMicrophone ??
            "",
          voiceShortcutMode: c.voiceShortcutMode ?? "auto",
          speechRemoveFillerWords: c.speechRemoveFillerWords ?? true,
          speechCustomWords: c.speechCustomWords ?? [],
        }
      : {}),
  };
}

export const resolveHostConnectionStatus = (phase: string | undefined): HostConnectionStatus =>
  phase === "connected"
    ? "online"
    : phase === "connecting" || phase === "reconnecting"
      ? "starting"
      : "offline";

function encodeShortcut(s: KeybindingShortcut): string | null {
  if (!s.key || (s.key !== "+" && s.key.includes("+"))) return null;
  const mods = [
    s.modKey && "mod",
    s.metaKey && "meta",
    s.ctrlKey && "ctrl",
    s.altKey && "alt",
    s.shiftKey && "shift",
  ].filter(Boolean) as string[];
  return [...mods, s.key === " " ? "space" : s.key].join("+");
}

function encodeWhen(n: KeybindingWhenNode): string {
  return n.type === "identifier"
    ? n.name
    : n.type === "not"
      ? `!(${encodeWhen(n.node)})`
      : n.type === "and"
        ? `(${encodeWhen(n.left)} && ${encodeWhen(n.right)})`
        : `(${encodeWhen(n.left)} || ${encodeWhen(n.right)})`;
}

export const canonicalShortcut = (value: string) => {
  const p = parseKeybindingShortcut(value);
  return p ? encodeShortcut(p) : null;
};

export const canonicalWhen = (value: string) => {
  const p = parseKeybindingWhenExpression(value);
  return p ? encodeWhen(p) : null;
};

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
