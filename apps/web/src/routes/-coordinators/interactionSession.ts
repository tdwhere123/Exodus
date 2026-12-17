import { AuthOrchestrationOperateScope, sessionGrantsScope } from "@exodus/contracts/access";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "~/connection/catalog";
import { environmentSession } from "~/environments/access";
import { primaryEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  defaultInteractionTargetStore,
  type DraftSession,
} from "~/domains/interaction/target/interactionTargetStore";

const interactionSessionAtom = Atom.make((get): DraftSession => {
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return "unknown";
  const session = get(environmentSession.verifiedSessionAtom(environmentId));
  const connection = get(environmentCatalog.stateAtom(environmentId));
  if (connection._tag !== "Success") return "unknown";
  if (
    connection.value.phase === "blocked" &&
    connection.value.lastFailure?.reason === "authentication"
  )
    return "unauthenticated";
  if (connection.value.phase !== "connected") return "disconnected";
  if (session === "unauthenticated") return session;
  if (!session?.localSubjectId) return "unknown";
  return {
    environmentId,
    localSubjectId: session.localSubjectId,
    canSend: sessionGrantsScope(session, AuthOrchestrationOperateScope),
  };
});

export function startInteractionSession() {
  return appAtomRegistry.subscribe(
    interactionSessionAtom,
    defaultInteractionTargetStore.setSession,
    {
      immediate: true,
    },
  );
}
