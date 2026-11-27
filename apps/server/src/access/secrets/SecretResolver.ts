import * as SecretResolverCore from "@exodus/secret-provider-core/server/SecretResolver";
import type { ServerSettings } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BUILT_IN_SECRET_PROVIDER_DRIVER_LIST } from "../../composition/drivers/secretProviderDefinitions.ts";
import * as Settings from "../../host/settings/serverSettings.ts";

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const serverSettings = yield* Settings.ServerSettingsService;
    return SecretResolverCore.layer({
      drivers: BUILT_IN_SECRET_PROVIDER_DRIVER_LIST,
      secretProviders: serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.secretProviders),
        Effect.orElseSucceed((): ServerSettings["secretProviders"] => ({})),
      ),
    });
  }),
);
