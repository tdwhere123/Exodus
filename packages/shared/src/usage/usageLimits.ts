import {
  isProviderAvailable,
  type ServerProviderSlashCommand,
  type ServerProvider,
} from "@exodus/contracts/host";

export { exhaustedUsageWindow, resolveNewThreadModelSelection } from "./usageFallback.ts";

function providersWithLimits(providers: readonly ServerProvider[]): readonly ServerProvider[] {
  return providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      isProviderAvailable(provider) &&
      provider.usageLimits !== undefined,
  );
}

export const USAGE_LIMITS_COMMAND = {
  name: "usage-limits",
  description: "Show this provider's usage limits",
} satisfies ServerProviderSlashCommand;

export function isUsageLimitsCommand(prompt: string): boolean {
  return prompt.trim().toLowerCase() === "/usage-limits";
}

/** Advertise on workspace catalogs too, which replace the global command list. */
export function withUsageLimitsCommands(providers: readonly ServerProvider[]): ServerProvider[] {
  const supportedDrivers = new Set(
    providersWithLimits(providers).map((provider) => provider.driver),
  );
  return providers.map((provider) => {
    if (!supportedDrivers.has(provider.driver)) return provider;
    const commands = (items: readonly ServerProviderSlashCommand[]) => [
      ...items.filter((command) => command.name !== USAGE_LIMITS_COMMAND.name),
      USAGE_LIMITS_COMMAND,
    ];
    return {
      ...provider,
      slashCommands: commands(provider.slashCommands),
      ...(provider.workspaceSnapshots
        ? {
            workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
              ...snapshot,
              slashCommands: commands(snapshot.slashCommands),
            })),
          }
        : {}),
    };
  });
}
