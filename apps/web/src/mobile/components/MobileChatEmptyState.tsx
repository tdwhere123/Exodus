import { useGT } from "gt-react";
import { useRef } from "react";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import {
  ConversationEmptyState,
  useWelcomePortraitHandoff,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import type {
  MobileHostConnectionState,
  MobileOverlay,
  MobileWorkspaceViewData,
} from "../mobileState";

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

/** The mobile welcome and accepted receipt use the same timeline motion owner as desktop. */
export function useMobileChatWelcome(data: MobileWorkspaceViewData, overlay: MobileOverlay) {
  const stageRef = useRef<HTMLElement>(null);
  const reduced = useExodusReducedMotion();
  const missingHandoffs = data.acceptedHandoffs?.missing ?? [];
  const emptyTimeline =
    (data.timelineRows?.length ?? data.timelineItems.length) === 0 &&
    data.timelineItems.length === 0 &&
    missingHandoffs.length === 0;
  const historyPending = Boolean(
    data.history?.loading || data.history?.failed || data.history?.hasOlder,
  );
  const main = data.activeConversation?.kind === "main";
  const connected = (data.hostConnectionState ?? "connected") === "connected";
  const showWelcome = main && connected && emptyTimeline && !historyPending;
  useWelcomePortraitHandoff(
    stageRef,
    showWelcome
      ? "valid-empty"
      : !emptyTimeline
        ? "ready"
        : data.history?.failed
          ? "error"
          : "loading",
    data.acceptedHandoffs?.accepted[0]?.messageId ?? null,
    main && connected && overlay === null && data.activeConversation?.conversationId != null,
    reduced,
    JSON.stringify([data.environmentId, data.activeConversation?.conversationId]),
  );
  return { stageRef, missingHandoffs, emptyTimeline, historyPending, showWelcome };
}
