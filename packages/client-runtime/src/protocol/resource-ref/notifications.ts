import type { EnvironmentAuthorizationError } from "@exodus/contracts/access";
import { EXODUS_MILESTONE_DEEP_LINK_METHODS } from "@exodus/contracts/protocol/rpc";
import {
  MilestoneDeepLinkOpenRequest as MilestoneDeepLinkOpenRequestSchema,
  type MilestoneDeepLinkOpenRequest,
  type ResourceRef,
  type ResourceRefKind,
  type ResourceRefResolution,
} from "@exodus/contracts/protocol/resource-ref";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type * as Effect from "effect/Effect";
import type { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";

import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";

const decodeOpenRequest = Schema.decodeUnknownSync(MilestoneDeepLinkOpenRequestSchema);

export type ResourceRefQueryFailure = EnvironmentAuthorizationError | InternalFault;

export interface ResourceRefQueryTransport<E = ResourceRefQueryFailure> {
  readonly resolveResource: (target: ResourceRef) => Effect.Effect<ResourceRefResolution, E>;
}

const CLIENT_LOCAL_RESOURCE_KINDS: ReadonlySet<ResourceRefKind> = new Set<ResourceRefKind>([
  "contacts",
  "attention",
  "activity-feed",
  "matter",
  "daily-files",
  "terminal",
  "preview",
  "pr",
  "issue",
  "device",
]);

export function requiresServerResourceResolution(ref: ResourceRef): boolean {
  if (CLIENT_LOCAL_RESOURCE_KINDS.has(ref.kind)) return false;
  if (ref.kind === "background-work") return ref.filter.workItemId !== undefined;
  if (ref.kind === "automation") return ref.ruleId !== undefined;
  return true;
}

export function makeMilestoneDeepLinkOpenRequest(
  target: ResourceRef,
  includeObservationEvent = false,
): MilestoneDeepLinkOpenRequest {
  return decodeOpenRequest({
    target,
    ...(includeObservationEvent ? { includeObservationEvent: true } : {}),
  });
}

export function createResourceRefResolutionInvoker<E = ResourceRefQueryFailure>(
  request: <Req, Res>(method: string, payload: Req) => Effect.Effect<Res, E>,
): ResourceRefQueryTransport<E> {
  return {
    resolveResource: (target) =>
      request(EXODUS_MILESTONE_DEEP_LINK_METHODS.open, makeMilestoneDeepLinkOpenRequest(target)),
  };
}

export function createResolveResourceRefCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:resource-ref-open",
    tag: EXODUS_MILESTONE_DEEP_LINK_METHODS.open,
  });
}

function stableFilterKey(filter: Record<string, unknown>): string {
  const entries = Object.entries(filter)
    .filter(([, value]) => value !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify(entries);
}

export function resourceRefIdentityKey(ref: ResourceRef): string {
  switch (ref.kind) {
    case "conversation":
      return `conversation:${ref.conversationId}:${ref.presentation ?? "timeline"}`;
    case "contacts":
      return "contacts";
    case "bot-profile":
      return `bot-profile:${ref.botId}`;
    case "attention":
      return "attention";
    case "matter":
      return ref.matterId === undefined ? "matter" : `matter:${ref.matterId}`;
    case "daily-files":
      if (ref.delivery)
        return `daily-files:delivery:${JSON.stringify([ref.delivery.environmentId, ref.delivery.sourceId, ref.delivery.revision])}`;
      return ref.botId === undefined ? "daily-files" : `daily-files:${ref.botId}`;
    case "activity-feed":
      return `activity-feed:${stableFilterKey(ref.filter)}`;
    case "background-work":
      return `background-work:${stableFilterKey(ref.filter)}`;
    case "automation":
      return ref.ruleId === undefined ? "automation" : `automation:${ref.ruleId}`;
    case "file":
      return `file:${ref.projectId}:${ref.path}`;
    case "diff":
      return `diff:${ref.projectId}:${stableFilterKey(ref.scope)}`;
    case "git":
      return `git:${ref.projectId}`;
    case "terminal":
      return `terminal:${ref.terminalId}`;
    case "preview":
      return `preview:${ref.sessionId}`;
    case "artifact":
      if (ref.environmentId !== undefined)
        return `artifact:delivery:${JSON.stringify([ref.environmentId, ref.artifactId, ref.viewId, ref.sourceId, ref.revision, ref.workItemId])}`;
      return `artifact:${ref.artifactId}:${ref.viewId ?? ""}:${ref.sourceId ?? ""}:${ref.workItemId ?? ""}`;
    case "pr":
      return `pr:${ref.projectId}:${ref.host ?? ""}:${ref.repository}#${ref.number}`;
    case "issue":
      return `issue:${ref.projectId}:${ref.tracker}:${ref.host ?? ""}:${ref.scope}:${ref.key}`;
    case "workflow":
      return `workflow:${ref.runId}:${ref.workflow ?? ""}`;
    case "device":
      return `device:${ref.hostId}:${ref.deviceId}`;
    case "observation":
      return `observation:${ref.subscriptionId}:${ref.eventId ?? ""}:${ref.sourceId ?? ""}${ref.sourceRevision === undefined ? "" : `:${ref.sourceRevision}`}`;
  }
}
