import type { AnyEnvironmentSourceDefinition } from "@exodus/observation-core/source";

import { canonicalObservationSourceKind } from "../subscription/sourceKindSupport.ts";

export function lookupSourceDefinition(
  sourceKind: string,
  definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>,
): AnyEnvironmentSourceDefinition | undefined {
  const canonical = canonicalObservationSourceKind(sourceKind);
  return definitions.find((definition) => definition.kind === canonical);
}

/**
 * A host-local source that can replay its own history does not take an external restart gap.
 * Schedule is the built-in case: `host_local` plus `full_catchup`.
 */
export function excludesExternalRestartGap(definition: AnyEnvironmentSourceDefinition): boolean {
  return (
    definition.trustTier === "host_local" &&
    definition.supportedCoverageModes.includes("full_catchup")
  );
}

/**
 * A pollable snapshot can be read again after process loss. Push continuity cannot,
 * so `push_stream` keeps the restart gap even when a snapshot mode is also declared.
 */
export function latestSnapshotSurvivesRestart(definition: AnyEnvironmentSourceDefinition): boolean {
  return (
    definition.supportedCoverageModes.includes("latest_snapshot") &&
    !definition.supportedCoverageModes.includes("push_stream")
  );
}
