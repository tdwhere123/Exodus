import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type { ServerProviderUsageLimits } from "@exodus/contracts/execution";
import { collectProviderUsageLimits } from "@exodus/shared/usageLimits";

export type ThreadDetailsLimits = {
  readonly kind: "instance";
  readonly limits: ServerProviderUsageLimits;
};

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  providers: readonly ServerProvider[],
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const report = collectProviderUsageLimits(provider.instanceId, providers, now);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    provider.usageLimits;
  return own ? { kind: "instance", limits: own } : null;
}
