import { AuthOrchestrationOperateScope, sessionGrantsScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { useEffect, useState } from "react";

import { environmentCatalog } from "~/connection/catalog";
import {
  defaultInteractionTargetStore,
  type DraftSession,
} from "~/domains/interaction/target/interactionTargetStore";
import { environmentSession } from "~/environments/access";
import { useProjects } from "~/environments/entities";
import {
  useEnvironment,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/environments/environments";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useAtomCommand } from "~/rpc/atomHooks";
import { selectMobileEnvironmentId } from "./mobileState";

const lastMobileOwners = new Map<EnvironmentId, Extract<DraftSession, object>>();

const mobileSessionAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): DraftSession => {
    const session = get(environmentSession.verifiedSessionAtom(environmentId));
    const connection = get(environmentCatalog.stateAtom(environmentId));
    if (connection._tag !== "Success") return "unknown";
    if (
      connection.value.phase === "blocked" &&
      connection.value.lastFailure?.reason === "authentication"
    ) {
      lastMobileOwners.delete(environmentId);
      return "unauthenticated";
    }
    if (session === "unauthenticated") {
      lastMobileOwners.delete(environmentId);
      return session;
    }
    if (connection.value.phase !== "connected" || !session?.localSubjectId) {
      const lastOwner = lastMobileOwners.get(environmentId);
      if (connection.value.phase !== "blocked" && lastOwner !== undefined) return lastOwner;
      return connection.value.phase !== "connected" ? "disconnected" : "unknown";
    }
    const owner: Extract<DraftSession, object> = {
      environmentId,
      localSubjectId: session.localSubjectId,
      canSend: sessionGrantsScope(session, AuthOrchestrationOperateScope),
    };
    lastMobileOwners.set(environmentId, owner);
    return owner;
  }).pipe(Atom.setIdleTTL(0)),
);

/**
 * Resolves the active mobile environment (primary host or paired remote host in Capacitor)
 * and keeps the shared InteractionTargetStore draft session synced for paired hosts.
 */
export function useMobileEnvironment() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const retry = useAtomCommand(environmentCatalog.retryNow);
  const { environments } = useEnvironments();
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(null);
  const environmentId = selectMobileEnvironmentId({
    primaryEnvironmentId,
    selectedEnvironmentId,
    savedEnvironments: environments.map((entry) => ({
      environmentId: entry.environmentId,
      connected: entry.connection.phase === "connected",
    })),
  });
  if (selectedEnvironmentId === null && environmentId !== null)
    setSelectedEnvironmentId(environmentId);
  const environment = useEnvironment(environmentId);
  const allProjects = useProjects();
  const envProjects = allProjects.filter(
    (project) =>
      project.isScratch !== true &&
      (environmentId === null || project.environmentId === environmentId),
  );
  const allEnvProjects = allProjects.filter(
    (project) => environmentId === null || project.environmentId === environmentId,
  );

  // Syncs InteractionTargetStore session for Capacitor paired hosts where primaryEnvironmentId is null.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes external InteractionTargetStore to the paired environment session
  useEffect(() => {
    if (primaryEnvironmentId !== null || environmentId === null) return;
    return appAtomRegistry.subscribe(
      mobileSessionAtomFamily(environmentId),
      defaultInteractionTargetStore.setSession,
      { immediate: true },
    );
  }, [environmentId, primaryEnvironmentId]);

  return {
    environmentId,
    primaryEnvironmentId,
    environment,
    envProjects,
    allEnvProjects,
    selectEnvironment: (id: EnvironmentId) => {
      if (
        primaryEnvironmentId !== null ||
        !environments.some((entry) => entry.environmentId === id)
      )
        return;
      defaultInteractionTargetStore.setExplicitTarget(null, "user-select");
      setSelectedEnvironmentId(id);
    },
    environments,
    retryConnection: environmentId
      ? () => {
          void retry(environmentId);
        }
      : undefined,
  };
}
