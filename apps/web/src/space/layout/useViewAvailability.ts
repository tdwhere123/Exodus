import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { useContext, useSyncExternalStore } from "react";

import { SpaceStoreContext } from "../spaceStore";

export function useViewAvailability(kind: ResourceRefKind) {
  const store = useContext(SpaceStoreContext);
  const enabled = useSyncExternalStore(
    store.subscribe,
    () => store.registry.isEnabled(kind),
    () => false,
  );
  return { enabled, enable: () => store.setViewKindEnabled(kind, true) };
}
