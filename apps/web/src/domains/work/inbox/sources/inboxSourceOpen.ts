import {
  createResolveResourceRefCommand,
  makeMilestoneDeepLinkOpenRequest,
} from "@exodus/client-runtime/protocol/resource-ref";
import {
  environmentConnectionAtom,
  environmentSessionGenerationAtom,
} from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef, ResourceRefRoute } from "@exodus/contracts/protocol/resource-ref";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { RegistryContext } from "@effect/atom-react";
import { getOrNull } from "effect/Option";
import { useContext, useLayoutEffect, useRef } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { primaryEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { useAtomCommand } from "~/rpc/atomHooks";
import { openCurrentInboxSource } from "./inboxSourceAccess";
import { openWithVerifiedObservationFocus } from "~/environments/observationFocusReceipts";

const resolveSource = createResolveResourceRefCommand(connectionAtomRuntime);

export function useInboxSourceOpen(environmentId: EnvironmentId | null, generation: number) {
  const registry = useContext(RegistryContext);
  const runResolve = useAtomCommand(resolveSource, { reportFailure: false });
  const mountedScope = useRef<{
    readonly environmentId: EnvironmentId;
    readonly generation: number;
  } | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Tie the in-flight Host lookup to this mounted connection scope; a replaced Inbox must not navigate.
  useLayoutEffect(() => {
    mountedScope.current = environmentId === null ? null : { environmentId, generation };
    return () => {
      mountedScope.current = null;
    };
  }, [environmentId, generation]);
  return async (
    target: ResourceRef | undefined,
    expectedSource: SourceRevisionRef | undefined,
    open: (resource: ResourceRef) => boolean | void,
  ) => {
    const scope = mountedScope.current;
    if (!scope || scope.environmentId !== environmentId || generation === 0 || !target)
      return false;
    const sessions = environmentSessionGenerationAtom(connectionAtomRuntime, scope.environmentId);
    const connection = environmentConnectionAtom(connectionAtomRuntime, scope.environmentId);
    function establishedSession() {
      const result = registry.get(connection);
      const active = result._tag === "Success" ? result.value : null;
      return active?.[0].phase === "connected" ? getOrNull(active[1]) : null;
    }
    const session = establishedSession();
    if (session === null) return false;
    const includeEvent = target.kind === "observation" && expectedSource !== undefined;
    if (includeEvent && !target.eventId) return false;
    let summary: ResourceRefRoute["observationEvent"];
    return openCurrentInboxSource({
      target,
      expectedSource,
      isCurrent: () =>
        mountedScope.current === scope &&
        registry.get(primaryEnvironmentIdAtom) === environmentId &&
        registry.get(sessions) === generation &&
        establishedSession() === session,
      resolve: async () => {
        const result = await runResolve({
          environmentId: scope.environmentId,
          input: makeMilestoneDeepLinkOpenRequest(
            target.kind === "observation" && expectedSource
              ? { ...target, sourceRevision: expectedSource.revision }
              : target,
            includeEvent,
          ),
        });
        if (result._tag !== "Success") return undefined;
        if (includeEvent && result.value.status === "allowed") {
          summary = result.value.route.observationEvent;
          if (!summary || target.kind !== "observation" || summary.eventId !== target.eventId)
            return undefined;
        }
        return result.value;
      },
      open: (resource) =>
        summary && resource.kind === "observation"
          ? openWithVerifiedObservationFocus(
              registry,
              resource,
              { environmentId, generation, session, summary },
              () => open(resource),
            )
          : open(resource),
    });
  };
}
