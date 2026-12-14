import type { RoomMessage, TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { use, type ReactNode } from "react";

import { DraftMessageJump } from "~/domains/interaction/selection/InlineSelectionRoot";
import type { SelectionReference } from "~/domains/interaction/target/interactionTargetStore";
import { useStableCallback } from "~/ui/hooks/useStableCallback";

import { MarkdownHostContext } from "../../markdown/pipeline/markdownHostContext";
import { roomTimelineMessageKey } from "../../history/historyNavigationSignals";
import type { TimelineAnchorTarget } from "../timelineState";

export interface TimelineAnchorControls {
  readonly openAnchor: (
    target: TimelineAnchorTarget,
    options?: { readonly revealLoaded?: true },
  ) => void;
  readonly items: readonly TimelineWindowItem[];
  readonly roomMessages?: readonly RoomMessage[] | undefined;
}

/** Both quoted messages and in-flow history links navigate the owning timeline. */
export function TimelineNavigationHost({
  conversationId,
  canJump,
  controls: { items, roomMessages, openAnchor },
  onOpenHistoryLink,
  children,
}: {
  readonly conversationId: ConversationId;
  readonly canJump: boolean;
  readonly controls: TimelineAnchorControls;
  readonly onOpenHistoryLink: ((target: HistoryLinkTarget) => void) | undefined;
  readonly children: ReactNode;
}) {
  const inherited = use(MarkdownHostContext);
  const jumpToDraftMessage = useStableCallback((selection: SelectionReference) => {
    const { resource, messageAnchor, messageLocation } = selection;
    if (
      !canJump ||
      resource.kind !== "conversation" ||
      resource.conversationId !== conversationId ||
      !messageAnchor
    )
      return false;
    if (roomMessages !== undefined) {
      const message = roomMessages.find((row) => row.messageId === messageAnchor);
      if (!message) return false;
      openAnchor({ roomMessageKey: roomTimelineMessageKey(message.roomId, message.seq) });
      return true;
    }
    // Old drafts without a binding may be resolved only if unambiguous in this window.
    const loaded = messageLocation
      ? []
      : items.filter((row) => (row.messageId || row.turnItemId) === messageAnchor);
    const location = messageLocation ?? (loaded.length === 1 ? loaded[0] : null);
    if (!location) return false;
    openAnchor(
      { bindingId: location.bindingId, turnItemId: location.turnItemId },
      { revealLoaded: true },
    );
    return true;
  });

  return (
    <DraftMessageJump value={jumpToDraftMessage}>
      {onOpenHistoryLink ? (
        <MarkdownHostContext value={{ ...inherited, onOpenHistoryLink }}>
          {children}
        </MarkdownHostContext>
      ) : (
        children
      )}
    </DraftMessageJump>
  );
}
