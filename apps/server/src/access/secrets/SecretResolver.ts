import type { ServerSettings } from "@exodus/contracts/host";
import type { SecretProviderDriver } from "@exodus/secret-provider-core/server/driver";
import * as SecretResolverCore from "@exodus/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

let defaultSecretProviderDrivers: ReadonlyArray<SecretProviderDriver> = [];

export function registerDefaultSecretProviderDrivers(
  drivers: ReadonlyArray<SecretProviderDriver>,
): void {
  defaultSecretProviderDrivers = drivers;
}

export class SecretProviderDriversRef extends Context.Reference<
  ReadonlyArray<SecretProviderDriver>
>("@exodus/server/access/secrets/SecretResolver/SecretProviderDriversRef", {
  defaultValue: () => defaultSecretProviderDrivers,
}) {}

export class SecretProviderSettingsRef extends Context.Reference<
  Effect.Effect<ServerSettings["secretProviders"]>
>("@exodus/server/access/secrets/SecretResolver/SecretProviderSettingsRef", {
  defaultValue: () => Effect.succeed({}),
}) {}

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const drivers = yield* SecretProviderDriversRef;
    const secretProviders = yield* SecretProviderSettingsRef;
    return SecretResolverCore.layer({
      drivers,
      secretProviders,
    });
  }),
);
