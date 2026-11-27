import { builtInSecretProviderDefinitions } from "@exodus/secret-provider-definitions/registry";
import * as OnePasswordDriver from "@exodus/secret-provider-onepassword/server/driver";
import * as Layer from "effect/Layer";

import {
  registerDefaultSecretProviderDrivers,
  SecretProviderDriversRef,
} from "../../access/secrets/SecretResolver.ts";

function assertUniqueSecretProviders<T extends { readonly kind: string }>(
  providers: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const seen = new Set<string>();
  for (const provider of providers) {
    if (seen.has(provider.kind)) {
      throw new Error(`Secret provider '${provider.kind}' is registered more than once.`);
    }
    seen.add(provider.kind);
  }
  return providers;
}

/** In the shared registry's order. */
export const BUILT_IN_SECRET_PROVIDER_DRIVER_LIST = assertUniqueSecretProviders([
  OnePasswordDriver.driver,
]) as readonly [typeof OnePasswordDriver.driver];

export const secretProviderDefinitions = builtInSecretProviderDefinitions;

registerDefaultSecretProviderDrivers(BUILT_IN_SECRET_PROVIDER_DRIVER_LIST);

export const layerSecretProviderDrivers = Layer.succeed(
  SecretProviderDriversRef,
  BUILT_IN_SECRET_PROVIDER_DRIVER_LIST,
);
