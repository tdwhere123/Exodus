import * as ProviderRegistry from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import type { ServerProvider } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

const makeProviderRegistryMock = (
  providers: ReadonlyArray<ServerProvider> = [],
): ProviderRegistry.ProviderRegistry["Service"] => ({
  getProviders: Effect.succeed(providers),
  getProvidersAfterFirstCheck: () => Effect.succeed(providers),
  refresh: () => Effect.succeed(providers),
  refreshInstance: () => Effect.succeed(providers),
  reloadSecretsAndRefresh: () => Effect.succeed(providers),
  applySecretAndRefresh: () => Effect.succeed(providers),
  refreshWorkspaceSnapshot: () => Effect.succeed(providers),
  invalidateModelCaches: () => Effect.void,
  refreshModelCatalog: Effect.void,
  streamChanges: Stream.empty,
});

export const layer = (providers: ReadonlyArray<ServerProvider> = []) =>
  Layer.succeed(ProviderRegistry.ProviderRegistry, makeProviderRegistryMock(providers));
