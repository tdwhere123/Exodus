import type {
  CustomModelSetting,
  ModelCapabilities,
  RuntimeMode,
  ServerProviderUsageLimits,
} from "@exodus/contracts/execution";
import type { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type {
  ServerProvider,
  ServerProviderAuth,
  ServerProviderModel,
  ServerProviderSkill,
  ServerProviderSlashCommand,
  ServerProviderState,
  ServerProviderUpdateRequiredModel,
  ServerProviderVersionAdvisory,
} from "@exodus/contracts/host";
import { scrubSubprocessEnvironment } from "@exodus/shared/host/env";
import { readCustomModelEntries } from "@exodus/shared/model";
import type { CommandResult } from "@exodus/shared/spawnAndCollect";

export const DEFAULT_TIMEOUT_MS = 4_000;

export const resolveProviderProbeTimeoutMs = (
  provider: string,
  defaultTimeoutMs: number,
  environment: NodeJS.ProcessEnv = process.env,
): number => {
  const timeoutMs = Number(environment[`EXODUS_${provider.toUpperCase()}_PROBE_TIMEOUT_MS`]);
  return Number.isInteger(timeoutMs) && timeoutMs > defaultTimeoutMs && timeoutMs <= 2_147_483_647
    ? timeoutMs
    : defaultTimeoutMs;
};

export interface ProviderProbeResult {
  readonly installed: boolean;
  readonly version: string | null;
  readonly status: Exclude<ServerProviderState, "disabled">;
  readonly auth: ServerProviderAuth;
  readonly message?: string;
  readonly usageLimits?: ServerProviderUsageLimits;
}

export interface ServerProviderPresentation {
  readonly displayName: string;
  readonly badgeLabel?: string;
  readonly showInteractionModeToggle?: boolean;
  readonly reportsContextWindow?: boolean;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  readonly supportsConversationRollback?: boolean;
}

export type ServerProviderDraft = Omit<ServerProvider, "instanceId" | "driver">;

/** Pinned runtime metadata: Pi is pinned to pins.json, so updates are manual-only. */
export interface ProviderMaintenanceCapabilities {
  readonly provider: ProviderDriverKind;
  readonly packageName: string | null;
  readonly update: null;
  readonly latestVersion?: string | null;
  readonly installPath?: string;
  readonly manualCommand?: string;
}

export const makeManualOnlyProviderMaintenanceCapabilities = (input: {
  readonly provider: ProviderDriverKind;
  readonly packageName: string | null;
  readonly latestVersion?: string | null;
  readonly installPath?: string;
  readonly manualCommand?: string;
}): ProviderMaintenanceCapabilities => ({
  provider: input.provider,
  packageName: input.packageName,
  update: null,
  ...(input.latestVersion !== undefined ? { latestVersion: input.latestVersion } : {}),
  ...(input.installPath !== undefined ? { installPath: input.installPath } : {}),
  ...(input.manualCommand !== undefined ? { manualCommand: input.manualCommand } : {}),
});

function createProviderVersionAdvisory(input: {
  readonly driver: ProviderDriverKind;
  readonly currentVersion: string | null;
  readonly latestVersion?: string | null;
  readonly updateCommand?: string | null;
  readonly canUpdate?: boolean;
  readonly checkedAt: string | null;
}): ServerProviderVersionAdvisory | undefined {
  if (input.currentVersion === null) return undefined;
  return {
    status: "current",
    currentVersion: input.currentVersion,
    latestVersion: input.latestVersion ?? null,
    updateCommand: input.updateCommand ?? null,
    canUpdate: input.canUpdate ?? false,
    checkedAt: input.checkedAt,
    message: null,
  };
}

export function providerProbeEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const scrubbed = scrubSubprocessEnvironment(environment);
  for (const key of Object.keys(scrubbed)) {
    if (key.toUpperCase() === "OSC7577_TOKEN") delete scrubbed[key];
  }
  return { ...scrubbed, MISE_OFFLINE: "1" };
}

export function parseGenericCliVersion(output: string): string | null {
  const match = output.match(/\bv?(\d+\.\d+\.\d+)\b/);
  return match?.[1] ?? null;
}

export function parseCliVersionResult(
  result: CommandResult,
  parse: (output: string) => string | null = parseGenericCliVersion,
): string | null {
  return result.code === 0 ? parse(result.stdout) : null;
}

export function providerModelsFromSettings(
  builtInModels: ReadonlyArray<ServerProviderModel>,
  customModels: ReadonlyArray<CustomModelSetting>,
  customModelCapabilities: ModelCapabilities | null,
): ReadonlyArray<ServerProviderModel> {
  const entries = readCustomModelEntries(customModels);
  if (entries.length === 0) return builtInModels;

  const nameOverrides = new Map(
    entries.filter((entry) => entry.name !== entry.slug).map((entry) => [entry.slug, entry.name]),
  );
  const resolvedBuiltInModels = builtInModels.map((model) => {
    const name = nameOverrides.get(model.slug);
    if (!name) return model;
    const { shortName: _shortName, ...rest } = model;
    return { ...rest, name };
  });
  const seen = new Set(resolvedBuiltInModels.map((model) => model.slug));
  const customEntries: ServerProviderModel[] = [];

  for (const entry of entries) {
    if (seen.has(entry.slug)) continue;
    seen.add(entry.slug);
    customEntries.push({
      slug: entry.slug,
      name: entry.name,
      isCustom: true,
      capabilities: entry.capabilities ?? customModelCapabilities,
    });
  }
  return [...resolvedBuiltInModels, ...customEntries];
}

export function buildServerProvider(input: {
  driver?: ProviderDriverKind;
  presentation: ServerProviderPresentation;
  enabled: boolean;
  checkedAt: string;
  models: ReadonlyArray<ServerProviderModel>;
  updateRequiredModels?: ReadonlyArray<ServerProviderUpdateRequiredModel>;
  slashCommands?: ReadonlyArray<ServerProviderSlashCommand>;
  skills?: ReadonlyArray<ServerProviderSkill>;
  probe: ProviderProbeResult;
}): ServerProviderDraft {
  const versionAdvisory = input.driver
    ? createProviderVersionAdvisory({
        driver: input.driver,
        currentVersion: input.probe.version,
        checkedAt: input.checkedAt,
      })
    : undefined;
  return {
    displayName: input.presentation.displayName,
    ...(typeof input.presentation.supportsConversationRollback === "boolean"
      ? { supportsConversationRollback: input.presentation.supportsConversationRollback }
      : {}),
    ...(input.presentation.badgeLabel ? { badgeLabel: input.presentation.badgeLabel } : {}),
    ...(typeof input.presentation.showInteractionModeToggle === "boolean"
      ? { showInteractionModeToggle: input.presentation.showInteractionModeToggle }
      : {}),
    ...(typeof input.presentation.reportsContextWindow === "boolean"
      ? { reportsContextWindow: input.presentation.reportsContextWindow }
      : {}),
    ...(input.presentation.supportedRuntimeModes === undefined
      ? {}
      : { supportedRuntimeModes: [...input.presentation.supportedRuntimeModes] }),
    enabled: input.enabled,
    installed: input.probe.installed,
    version: input.probe.version,
    status: input.enabled ? input.probe.status : "disabled",
    auth: input.probe.auth,
    setup: { canAuthenticate: false, canInstall: false },
    checkedAt: input.checkedAt,
    ...(input.probe.message ? { message: input.probe.message } : {}),
    models: input.models,
    ...(input.updateRequiredModels?.length
      ? { updateRequiredModels: input.updateRequiredModels }
      : {}),
    slashCommands: [...(input.slashCommands ?? [])],
    skills: [...(input.skills ?? [])],
    ...(input.probe.usageLimits ? { usageLimits: input.probe.usageLimits } : {}),
    ...(versionAdvisory ? { versionAdvisory } : {}),
  };
}
