import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { getExodusEnvironmentStreams, type ExodusEnvironmentStreams } from "./subscriptions.ts";

function bindQuery<K extends keyof ExodusEnvironmentStreams>(key: K) {
  return <R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) =>
    getExodusEnvironmentStreams(runtime)[key];
}

export const createExodusEvidenceQueryCommand = bindQuery("evidenceQuery");
export const createExodusRichContentListCommand = bindQuery("richContentList");
export const createExodusRichContentReplayCommand = bindQuery("richContentReplay");
export const createExodusObservationSnapshotCommand = bindQuery("observationSnapshot");
export const createExodusObservationSummaryCommand = bindQuery("observationSummary");
export const createExodusObservationHistoryCommand = bindQuery("observationHistory");
export const createExodusUsageQueryCommand = bindQuery("usageQuery");
export const createExodusArchiveImpactQueryCommand = bindQuery("lifecycleArchiveImpact");
export const createExodusDeletionJobQueryCommand = bindQuery("lifecycleDeletionJob");
export const createExodusPhysicalResourceSnapshotCommand = bindQuery("physicalResourceSnapshot");
