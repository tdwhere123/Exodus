import {
  WS_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_WS_METHODS,
} from "@exodus/contracts/protocol/rpc";
import type { BotId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "../../transport/rpc/runtime.ts";
import { requestGuarded } from "../../transport/rpc/client.ts";
import { createExodusDispatchCommand } from "../command/command.ts";
import { subscribeObservationProjection } from "../../observation/feed/subscription.ts";
import { subscribePhysicalResourceAdmission } from "../../host/admission/subscription.ts";
import { subscribeDomainProjection } from "./projectionSubscription.ts";

export interface ExodusEnvironmentStreamsOptions {
  /** Defaults to `0` so last viewer unmounting drops WS subscriptions without stopping server collection. */
  readonly idleTtlMs?: number;
}

export function createExodusEnvironmentStreams<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options?: ExodusEnvironmentStreamsOptions,
) {
  const idleTtlMs = options?.idleTtlMs ?? 0;

  return {
    domainProjection: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:exodus:projection",
      idleTtlMs,
      subscribe: (_input: Record<string, never>) => subscribeDomainProjection(),
    }),
    observationProjection: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:exodus:observation-subscribe",
      idleTtlMs,
      subscribe: (input: {
        readonly subscriptionId?: ObservationSubscriptionId;
        readonly botId?: BotId;
      }) => subscribeObservationProjection(input),
    }),
    physicalResource: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:exodus:physical-resource-subscribe",
      idleTtlMs,
      subscribe: (_input: Record<string, never>) => subscribePhysicalResourceAdmission(),
    }),
    physicalResourceSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:physical-resource-snapshot",
      tag: EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot,
    }),
    physicalResourceSnapshotQuery: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:exodus:physical-resource-snapshot-read",
      idleTtlMs,
      execute: (input: Record<string, never>) =>
        requestGuarded(EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot, input),
    }),
    hostResources: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exodus:host-resources",
      tag: WS_METHODS.serverGetHostResources,
      staleTimeMs: 5_000,
      idleTtlMs,
    }),
    resourceTelemetry: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:exodus:resource-telemetry",
      tag: WS_METHODS.subscribeResourceTelemetry,
      idleTtlMs,
    }),
    dispatchCommand: createExodusDispatchCommand(runtime),
    observationSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:observation-snapshot",
      tag: EXODUS_OBSERVATION_QUERY_METHODS.snapshot,
    }),
    observationSummary: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:observation-summary",
      tag: EXODUS_OBSERVATION_QUERY_METHODS.summary,
    }),
    observationHistory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:observation-history",
      tag: EXODUS_OBSERVATION_QUERY_METHODS.history,
    }),
    observationSubscriptionGet: createEnvironmentRpcCommand(runtime, {
      label: `environment-data:${EXODUS_OBSERVATION_QUERY_METHODS.subscriptionGet}`,
      tag: EXODUS_OBSERVATION_QUERY_METHODS.subscriptionGet,
    }),
    observationSubscriptionList: createEnvironmentRpcCommand(runtime, {
      label: `environment-data:${EXODUS_OBSERVATION_QUERY_METHODS.subscriptionList}`,
      tag: EXODUS_OBSERVATION_QUERY_METHODS.subscriptionList,
    }),
    automationRuleGet: createEnvironmentRpcCommand(runtime, {
      label: `environment-data:${EXODUS_OBSERVATION_QUERY_METHODS.ruleGet}`,
      tag: EXODUS_OBSERVATION_QUERY_METHODS.ruleGet,
    }),
    automationRuleList: createEnvironmentRpcCommand(runtime, {
      label: `environment-data:${EXODUS_OBSERVATION_QUERY_METHODS.ruleList}`,
      tag: EXODUS_OBSERVATION_QUERY_METHODS.ruleList,
    }),
    richContentList: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:rich-content-list",
      tag: EXODUS_RICH_CONTENT_QUERY_METHODS.list,
    }),
    richContentReplay: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:rich-content-replay",
      tag: EXODUS_RICH_CONTENT_QUERY_METHODS.replay,
    }),
    richContentListSaved: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:rich-content-list-saved",
      tag: EXODUS_RICH_CONTENT_QUERY_METHODS.listSaved,
    }),
    richContentSave: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:rich-content-save",
      tag: EXODUS_RICH_CONTENT_QUERY_METHODS.save,
    }),
    richContentReuse: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:rich-content-reuse",
      tag: EXODUS_RICH_CONTENT_QUERY_METHODS.reuse,
    }),
    editorMaterialSummary: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:editor-material-summary",
      tag: EXODUS_TIMELINE_QUERY_METHODS.editorMaterialSummary,
    }),
    sourceRead: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:fork-conclusion-source",
      tag: EXODUS_TIMELINE_QUERY_METHODS.sourceRead,
    }),
    documentExtensions: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:document-extensions",
      tag: EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions,
    }),
    matterQuery: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:matter-query",
      tag: EXODUS_MATTER_METHODS.query,
    }),
    matterChange: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:matter-change",
      tag: EXODUS_MATTER_METHODS.change,
    }),
    usageQuery: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:usage-query",
      tag: EXODUS_USAGE_QUERY_METHODS.query,
    }),
    lifecycleArchiveImpact: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:lifecycle-archive-impact",
      tag: EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact,
    }),
    lifecycleDeletionJob: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:lifecycle-deletion-job",
      tag: EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob,
    }),
    evidenceQuery: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:evidence-query",
      tag: EXODUS_WS_METHODS.queryEvidence,
    }),
    personaCurrent: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:persona-current",
      tag: EXODUS_PERSONA_QUERY_METHODS.current,
    }),
    personaHistory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:persona-history",
      tag: EXODUS_PERSONA_QUERY_METHODS.history,
    }),
    openDeepLink: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exodus:deep-link-open",
      tag: EXODUS_MILESTONE_DEEP_LINK_METHODS.open,
    }),
  } as const;
}

export type ExodusEnvironmentStreams<R = never, E = never> = ReturnType<
  typeof createExodusEnvironmentStreams<R, E>
>;

const sharedStreamsCache = new WeakMap<Atom.AtomRuntime<any, any>, unknown>();

export function getExodusEnvironmentStreams<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
): ExodusEnvironmentStreams<R, E> {
  let cached = sharedStreamsCache.get(runtime);
  if (cached === undefined) {
    cached = createExodusEnvironmentStreams(runtime);
    sharedStreamsCache.set(runtime, cached);
  }
  return cached as ExodusEnvironmentStreams<R, E>;
}
