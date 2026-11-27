import { EXODUS_OBSERVATION_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";
import { getExodusEnvironmentStreams, type ExodusEnvironmentStreams } from "../projection/subscriptions.ts";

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

function bindObservationQuery<
  K extends "subscriptionGet" | "subscriptionList" | "ruleGet" | "ruleList",
>(key: K) {
  return <R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:${EXODUS_OBSERVATION_QUERY_METHODS[key]}`,
      tag: EXODUS_OBSERVATION_QUERY_METHODS[key],
    });
}

export const createExodusObservationSubscriptionGetCommand = bindObservationQuery("subscriptionGet");
export const createExodusObservationSubscriptionListCommand = bindObservationQuery("subscriptionList");
export const createExodusAutomationRuleGetCommand = bindObservationQuery("ruleGet");
export const createExodusAutomationRuleListCommand = bindObservationQuery("ruleList");
