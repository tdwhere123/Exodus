import { AuthOrchestrationOperateScope, sessionGrantsScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "~/connection/catalog";
import { environmentSession } from "~/environments/access";
import { primaryEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  defaultInteractionTargetStore,
  type DraftSession,
} from "~/domains/interaction/target/interactionTargetStore";

// Last verified draft owner per environment. A dropped connection clears the verified session
// before the connection phase leaves "connected", so the previous atom value is already
// "unknown" by the time the phase reports the drop.
const lastOwners = new Map<EnvironmentId, Extract<DraftSession, object>>();

const interactionSessionAtom = Atom.make((get): DraftSession => {
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return "unknown";
  const session = get(environmentSession.verifiedSessionAtom(environmentId));
  const connection = get(environmentCatalog.stateAtom(environmentId));
  if (connection._tag !== "Success") return "unknown";
  if (
    connection.value.phase === "blocked" &&
    connection.value.lastFailure?.reason === "authentication"
  ) {
    lastOwners.delete(environmentId);
    return "unauthenticated";
  }
  if (session === "unauthenticated") {
    lastOwners.delete(environmentId);
    return session;
  }
  if (connection.value.phase !== "connected" || !session?.localSubjectId) {
    // E35: while the connection is down or being verified again, keep the composer's last
    // verified draft owner so the input and its draft stay on screen.
    const lastOwner = lastOwners.get(environmentId);
    if (connection.value.phase !== "blocked" && lastOwner !== undefined) return lastOwner;
    return connection.value.phase !== "connected" ? "disconnected" : "unknown";
  }
  const owner = {
    environmentId,
    localSubjectId: session.localSubjectId,
    canSend: sessionGrantsScope(session, AuthOrchestrationOperateScope),
  };
  lastOwners.set(environmentId, owner);
  return owner;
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
