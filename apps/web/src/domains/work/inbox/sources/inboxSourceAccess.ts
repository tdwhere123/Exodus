import type { ResourceRef, ResourceRefResolution } from "@exodus/contracts/protocol/resource-ref";
import type { SourceRevisionRef } from "@exodus/contracts/source";

import type { InboxActivityEntry, InboxSourceResult } from "../inboxTypes";

export function hasExactObservation(
  activity: Pick<InboxActivityEntry, "inboxObservationTarget" | "inboxNotification">,
): boolean {
  const target = activity.inboxObservationTarget;
  const ref = activity.inboxNotification;
  return (
    !!target?.eventId &&
    !!target.sourceId &&
    target.sourceRevision !== undefined &&
    (!ref ||
      (ref.eventId === target.eventId &&
        ref.sourceRef.sourceId === target.sourceId &&
        ref.sourceRef.revision === target.sourceRevision))
  );
}

function sameInboxResource(requested: ResourceRef, returned: ResourceRef) {
  if (requested.kind === "observation" && returned.kind === "observation") {
    return (
      requested.subscriptionId === returned.subscriptionId &&
      requested.eventId === returned.eventId &&
      requested.sourceId === returned.sourceId
    );
  }
  return (
    requested.kind === "background-work" &&
    returned.kind === "background-work" &&
    requested.filter.workItemId !== undefined &&
    requested.filter.workItemId === returned.filter.workItemId
  );
}

export async function openCurrentInboxSource({
  target,
  expectedSource,
  isCurrent,
  resolve,
  open,
}: {
  readonly target: ResourceRef;
  readonly expectedSource: SourceRevisionRef | undefined;
  readonly isCurrent: () => boolean;
  readonly resolve: () => Promise<ResourceRefResolution | undefined>;
  readonly open: (resource: ResourceRef) => boolean | void;
}): Promise<InboxSourceResult> {
  if (!isCurrent()) return "superseded";
  if (
    target.kind === "observation" &&
    (!target.eventId ||
      !expectedSource ||
      target.sourceId !== expectedSource.sourceId ||
      (target.sourceRevision !== undefined && target.sourceRevision !== expectedSource.revision))
  )
    return false;
  const reply = await resolve().catch(() => undefined);
  if (!isCurrent()) return "superseded";
  if (reply?.status !== "allowed") return false;
  const { route } = reply;
  if (!sameInboxResource(target, route.resource)) return false;
  if (
    expectedSource &&
    (route.sourceId !== expectedSource.sourceId ||
      route.revision !== expectedSource.revision ||
      (route.resource.kind === "observation" &&
        route.resource.sourceRevision !== undefined &&
        route.resource.sourceRevision !== expectedSource.revision))
  )
    return false;
  const resource =
    route.resource.kind === "observation" && expectedSource
      ? { ...route.resource, sourceRevision: expectedSource.revision }
      : route.resource;
  return open(resource) !== false;
}
