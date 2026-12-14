import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefOf, ResourceRefRoute } from "@exodus/contracts/protocol/resource-ref";
import type { AtomRegistry } from "effect/reactivity";

type VerifiedObservationFocus = {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly session: unknown;
  readonly summary: NonNullable<ResourceRefRoute["observationEvent"]>;
};
const focusReceipts = new WeakMap<
  AtomRegistry.AtomRegistry,
  Map<string, VerifiedObservationFocus>
>();

/** An opened detail may only display the receipt from this browser registry and the verified session.
 * Do not persist summaries in a ResourceRef, open a history page, or fetch again on mount. */
export function openWithVerifiedObservationFocus(
  registry: AtomRegistry.AtomRegistry,
  resource: ResourceRefOf<"observation">,
  focus: VerifiedObservationFocus,
  open: () => boolean | void,
) {
  const receipts = focusReceipts.get(registry) ?? new Map<string, VerifiedObservationFocus>();
  focusReceipts.set(registry, receipts);
  const key = resourceRefIdentityKey(resource);
  receipts.delete(key);
  receipts.set(key, focus);
  if (receipts.size > 32) receipts.delete(receipts.keys().next().value!);
  try {
    if (open() !== false) return true;
  } catch (error) {
    receipts.delete(key);
    throw error;
  }
  receipts.delete(key);
  return false;
}

export function readVerifiedObservationFocus(
  registry: AtomRegistry.AtomRegistry,
  resource: ResourceRefOf<"observation">,
  environmentId: EnvironmentId | null,
  generation: number,
  session: unknown,
) {
  const receipt = focusReceipts.get(registry)?.get(resourceRefIdentityKey(resource));
  return session !== null &&
    generation !== 0 &&
    receipt?.environmentId === environmentId &&
    receipt.session === session &&
    receipt.generation === generation &&
    receipt.summary.eventId === resource.eventId
    ? receipt.summary
    : undefined;
}
