import type { ResourceRef, ResourceRefResolution } from "@exodus/contracts/protocol/resource-ref";
import type { SourceRevisionRef } from "@exodus/contracts/source";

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
}) {
  if (!isCurrent()) return false;
  const reply = await resolve();
  if (!isCurrent() || reply?.status !== "allowed") return false;
  const { route } = reply;
  if (!sameInboxResource(target, route.resource)) return false;
  if (
    expectedSource &&
    (route.sourceId !== expectedSource.sourceId || route.revision !== expectedSource.revision)
  )
    return false;
  const resource =
    route.resource.kind === "observation" && expectedSource
      ? { ...route.resource, sourceRevision: expectedSource.revision }
      : route.resource;
  return open(resource) !== false;
}
