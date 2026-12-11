import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import {
  getExodusEnvironmentStreams,
  type ExodusEnvironmentStreams,
} from "../projection/subscriptions.ts";

function bindQuery<K extends keyof ExodusEnvironmentStreams>(key: K) {
  return <R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) =>
    getExodusEnvironmentStreams(runtime)[key];
}

export const createExodusEvidenceQueryCommand = bindQuery("evidenceQuery");
export const createExodusRichContentListCommand = bindQuery("richContentList");
export const createExodusRichContentReplayCommand = bindQuery("richContentReplay");
export const createExodusRichContentListSavedCommand = bindQuery("richContentListSaved");
export const createExodusRichContentSaveCommand = bindQuery("richContentSave");
export const createExodusRichContentReuseCommand = bindQuery("richContentReuse");
export const createExodusObservationSnapshotCommand = bindQuery("observationSnapshot");
export const createExodusObservationSummaryCommand = bindQuery("observationSummary");
export const createExodusObservationHistoryCommand = bindQuery("observationHistory");
export const createExodusUsageQueryCommand = bindQuery("usageQuery");
export const createExodusArchiveImpactQueryCommand = bindQuery("lifecycleArchiveImpact");
export const createExodusDeletionJobQueryCommand = bindQuery("lifecycleDeletionJob");
export const createExodusPhysicalResourceSnapshotCommand = bindQuery("physicalResourceSnapshot");
export const createExodusObservationSubscriptionGetCommand = bindQuery(
  "observationSubscriptionGet",
);
export const createExodusObservationSubscriptionListCommand = bindQuery(
  "observationSubscriptionList",
);
export const createExodusAutomationRuleGetCommand = bindQuery("automationRuleGet");
export const createExodusAutomationRuleListCommand = bindQuery("automationRuleList");
