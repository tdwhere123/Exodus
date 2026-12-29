import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefOf, ResourceRefRoute } from "@exodus/contracts/protocol/resource-ref";
import { Atom, type AtomRegistry } from "effect/reactivity";

type VerifiedObservationFocus = {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly session: unknown;
  readonly summary: NonNullable<ResourceRefRoute["observationEvent"]>;
};
export const observationFocusReceipts = Atom.make<ReadonlyMap<string, VerifiedObservationFocus>>(
  new Map(),
).pipe(Atom.keepAlive);

/** An opened detail may only display the receipt from this browser registry and the verified session.
 * Do not persist summaries in a ResourceRef, open a history page, or fetch again on mount. */
export function openWithVerifiedObservationFocus(
  registry: AtomRegistry.AtomRegistry,
  resource: ResourceRefOf<"observation">,
  focus: VerifiedObservationFocus,
  open: () => boolean | void,
) {
  const receipts = new Map(registry.get(observationFocusReceipts));
  const key = resourceRefIdentityKey(resource);
  receipts.delete(key);
  receipts.set(key, focus);
  if (receipts.size > 32) receipts.delete(receipts.keys().next().value!);
  registry.set(observationFocusReceipts, receipts);
  try {
    if (open() !== false) return true;
  } catch (error) {
    discardObservationFocus(registry, key, focus);
    throw error;
  }
  discardObservationFocus(registry, key, focus);
  return false;
}

export function discardObservationFocus(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  receipt: VerifiedObservationFocus,
) {
  const current = registry.get(observationFocusReceipts);
  if (current.get(key) !== receipt) return;
  const next = new Map(current);
  next.delete(key);
  registry.set(observationFocusReceipts, next);
}
