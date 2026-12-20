import type { AgentRuntimeDriver } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  ProviderAdapterRegistryV2,
  ProviderAdapterRegistryLookupError,
  type ProviderRuntimeEntry,
} from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import {
  PI_PROVIDER_CAPABILITIES,
  turnScopedSelectionTransition,
} from "../../../src/execution/provider/piCapabilities.ts";
import { openAgentRuntimeSession } from "../../../src/execution/engine/sessions/bridge/openAgentRuntimeSession.ts";

export function makeRuntimeEntryFromDriver(driver: AgentRuntimeDriver): ProviderRuntimeEntry {
  const capabilities = PI_PROVIDER_CAPABILITIES;
  return {
    instanceId: driver.instanceId,
    driver: driver.driverKind,
    continuationKey: `test:instance:${driver.instanceId}`,
    enabled: true,
    runtimeDriver: driver,
    capabilities,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: (input) => Effect.succeed(turnScopedSelectionTransition(input)),
    openSession: (openInput, idAllocator) =>
      openAgentRuntimeSession({
        driver: driver.driverKind,
        instanceId: driver.instanceId,
        runtimeDriver: driver,
        openInput,
        idAllocator,
        capabilities,
      }),
  };
}

export function layerFromAdapters(
  entries: ReadonlyArray<ProviderRuntimeEntry>,
): Layer.Layer<ProviderAdapterRegistryV2> {
  return Layer.succeed(
    ProviderAdapterRegistryV2,
    ProviderAdapterRegistryV2.of({
      get: Effect.fn("TestProviderAdapterRegistry.get")(function* (instanceId) {
        const entry = entries.find((candidate) => candidate.instanceId === instanceId);
        if (!entry) {
          return yield* new ProviderAdapterRegistryLookupError({ instanceId });
        }
        return entry;
      }),
      list: () => Effect.succeed(entries.map((entry) => entry.instanceId)),
    }),
  );
}
