import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ProviderDriverKind } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { admissionLayer, databaseLayer, instanceId } from "./Admission.testkit.ts";

const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("The recovery test stops at native command admission."),
} as ProviderAdapter.ProviderAdapterV2["Service"];

export const recoveryLayer = (dbPath: string) => {
  const database = databaseLayer(dbPath);
  return Layer.merge(
    admissionLayer.pipe(Layer.provideMerge(database)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "exodus-admission-recovery" },
      ProviderAdapterRegistry.layerSingle(adapter),
      { databaseLayer: database, runEffectWorker: false },
    ),
  );
};
