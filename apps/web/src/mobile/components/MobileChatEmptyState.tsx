import { useGT } from "gt-react";
import { ConversationEmptyState } from "~/domains/conversation/timeline/ConversationTimelineView";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import type { MobileHostConnectionState } from "../mobileState";

export function MobileChatEmptyState({
  hostConnectionState,
  historyPending,
  kind,
  botName,
  avatar,
}: {
  readonly hostConnectionState: MobileHostConnectionState;
  readonly historyPending: boolean;
  readonly kind: "main" | "room";
  readonly botName: string;
  readonly avatar: string | null;
}) {
  const gt = useGT();
  if (hostConnectionState === "connected") {
    if (historyPending) return null;
    return (
      <ConversationEmptyState
        kind={kind}
        botName={botName}
        portrait={
          kind === "room" ? undefined : (
            <NeighborAvatar
              name={botName}
              avatar={avatar}
              variant="half-body"
              surface="welcome"
              size={132}
              decorative
            />
          )
        }
      />
    );
  }
  return (
    <div data-mobile-slot="paper-card" data-mobile-part="mt-md">
      <div data-mobile-slot="title" data-mobile-part="mb-sm">
        {hostConnectionState === "unpaired"
          ? gt("Primary host not paired")
          : hostConnectionState === "connecting"
            ? gt("Connecting to the primary host")
            : gt("Primary host is offline")}
      </div>
      <div data-mobile-slot="body" data-mobile-part="body-compact">
        {hostConnectionState === "unpaired"
          ? gt(
              "Connect to the desktop primary host from Menu → Settings → Devices & connection by scanning or entering a pairing key.",
            )
          : hostConnectionState === "connecting"
            ? gt(
                "Connecting securely to the primary host. Assistants and messages will sync when connected.",
              )
            : gt(
                "The desktop primary host is unreachable. Conversations will sync after it reconnects.",
              )}
      </div>
    </div>
  );
}
