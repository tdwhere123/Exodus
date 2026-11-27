import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { ModelSelection } from "@exodus/contracts/execution";

export const PI_DRIVER_KIND = ProviderDriverKind.make("pi");

export function isPiRuntimeDriver(driver: string | null | undefined): boolean {
  return driver === "pi";
}

export function filterPiRuntimeProviders<T extends { readonly driver: string }>(
  providers: ReadonlyArray<T> | null | undefined,
): ReadonlyArray<T> {
  return (providers ?? []).filter((provider) => provider.driver === "pi");
}

export function coercePiRuntimeModelSelection<
  T extends { readonly instanceId: string; readonly driver: string },
>(
  providers: ReadonlyArray<T>,
  selection: ModelSelection | null | undefined,
): ModelSelection | null {
  if (!selection) return null;
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return provider?.driver === "pi" ? selection : null;
}
