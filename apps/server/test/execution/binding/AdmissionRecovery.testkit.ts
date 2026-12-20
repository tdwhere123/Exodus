import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ProviderCapabilities } from "@exodus/contracts/execution";
import type { ProviderRuntimeEntry } from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";

import * as TestProviderAdapterRegistry from "../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import * as ProviderReplayHarness from "../../testkit/provider/ProviderReplayHarness.ts";
import { admissionLayer, databaseLayer, instanceId } from "./Admission.testkit.ts";

const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  continuationKey: `test:instance:${instanceId}`,
  enabled: true,
  getCapabilities: () =>
    Effect.succeed({
      runtimePolicy: { enforcement: "client-boundary" },
      turns: { supportsQueuedMessages: true },
      sessions: {
        supportsMultipleProviderThreadsPerSession: false,
        supportsModelSwitchInSession: true,
        supportsProviderSwitchingViaHandoff: true,
        supportsRuntimeModeSwitchInSession: false,
        pendingRequestsSurviveRestart: false,
      },
    } as OrchestrationV2ProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("The recovery test stops at native command admission."),
} as ProviderRuntimeEntry;

export const recoveryLayer = (dbPath: string) => {
  const database = databaseLayer(dbPath);
  return Layer.merge(
    admissionLayer.pipe(Layer.provideMerge(database)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "exodus-admission-recovery" },
      TestProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: database, runEffectWorker: false },
    ),
  );
};
