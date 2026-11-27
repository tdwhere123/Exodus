import { PiAdapterV2Driver, PiDriver, type PiDriverEnv } from "@exodus/provider-pi/server";
import { resolvePiAgentDirectories } from "@exodus/provider-pi/server/usage";
import type {
  AnyProviderDriver,
  ProviderUsageReaderEnv,
} from "@exodus/provider-core/server/driver";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";

import { StrictForkCutProvider } from "../../execution/engine/continuity/StrictForkCutProvider.ts";
import {
  ProviderDriversRef,
  UsageDriversRef,
  registerDefaultProviderDrivers,
} from "../../execution/provider/registry/ProviderDrivers.ts";

function assertUniqueDriverKinds<T extends { readonly driverKind: string }>(
  drivers: ReadonlyArray<T>,
  label: string,
): ReadonlyArray<T> {
  const seen = new Set<string>();
  for (const driver of drivers) {
    if (seen.has(driver.driverKind)) {
      throw new Error(`${label} '${driver.driverKind}' is registered more than once.`);
    }
    seen.add(driver.driverKind);
  }
  return drivers;
}

export type BuiltInDriversEnv = PiDriverEnv;

export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> =
  assertUniqueDriverKinds([PiDriver], "Provider driver");

export type BuiltInUsageReadersEnv = ProviderUsageReaderEnv<typeof PiDriver>;

/** Order matters: aggregation keeps the first duplicate record. */
export const BUILT_IN_USAGE_DRIVERS: ReadonlyArray<
  AnyProviderDriver<BuiltInDriversEnv, BuiltInUsageReadersEnv>
> = assertUniqueDriverKinds([PiDriver], "Provider usage driver");

registerDefaultProviderDrivers(BUILT_IN_DRIVERS, BUILT_IN_USAGE_DRIVERS);

export const layerProviderDrivers = Layer.merge(
  Layer.succeed(ProviderDriversRef, BUILT_IN_DRIVERS),
  Layer.succeed(UsageDriversRef, BUILT_IN_USAGE_DRIVERS),
);

export function resolveManagedProviderSessionDirectories(
  baseDir: string,
  path: Pick<Path.Path, "join">,
): ReadonlyArray<string> {
  return [resolvePiAgentDirectories({}, baseDir, path).sessionDir];
}

export const layerStrictForkCutProvider = Layer.succeed(StrictForkCutProvider, {
  proveStrictForkCut: PiAdapterV2Driver.proveStrictForkCut,
});
