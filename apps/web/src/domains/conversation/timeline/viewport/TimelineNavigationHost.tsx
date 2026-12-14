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

/** Keep the capability value independent from row/slot children reconciled by the timeline. */
export function TimelineHistoryHost({
  onOpenHistoryLink,
  children,
}: {
  readonly onOpenHistoryLink: (target: HistoryLinkTarget) => void;
  readonly children: ReactNode;
}) {
  const inherited = use(MarkdownHostContext);
  const capabilities = { ...inherited, onOpenHistoryLink };
  return <MarkdownHostContext value={capabilities}>{children}</MarkdownHostContext>;
}

/** The same draft jump capability also reaches composers in a Fork's outer layout. */
export function TimelineDraftNavigationHost({
  conversationId,
  canJump,
  controls: { items, roomMessages, openAnchor },
  children,
}: {
  readonly conversationId: ConversationId;
  readonly canJump: boolean;
  readonly controls: TimelineAnchorControls;
  readonly children: ReactNode;
}) {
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

  return <DraftMessageJump value={jumpToDraftMessage}>{children}</DraftMessageJump>;
}
