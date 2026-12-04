import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";

import { ConnectedTimelineLinkRequestCard } from "./ConnectedTimelineLinkRequestCard";
import { TimelineLinkRequestCard } from "./TimelineLinkRequestCard";
import {
  ConnectedTimelineSecretRequestCard,
  TimelineSecretRequestCard,
} from "./TimelineSecretRequestCard";

export function TimelinePrivateRequestCard({
  row,
  environmentId,
}: {
  readonly row: TimelineWindowItem;
  readonly environmentId: EnvironmentId | null;
}) {
  const { item } = row;
  const visibility = item.threadId === row.threadId ? "local" : "inherited";
  if (item.type === "secret_request") {
    return environmentId === null ? (
      <TimelineSecretRequestCard item={item} visibility={visibility} />
    ) : (
      <ConnectedTimelineSecretRequestCard
        item={item}
        environmentId={environmentId}
        visibility={visibility}
      />
    );
  }
  if (item.type !== "link_request") return null;
  return environmentId === null ? (
    <TimelineLinkRequestCard
      item={item}
      visibility={visibility}
      linkedEnvironmentsOffered={false}
    />
  ) : (
    <ConnectedTimelineLinkRequestCard
      item={item}
      environmentId={environmentId}
      visibility={visibility}
    />
  );
}
