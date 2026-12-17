import type { RoomMessage, TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { T } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { use, useState, type ReactNode } from "react";

import { ArrowBendUpLeft, ArrowDown } from "~/ui/icons";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";

import { DraftMessageJump } from "~/domains/interaction/selection/InlineSelectionRoot";
import type { SelectionReference } from "~/domains/interaction/target/interactionTargetStore";
import { useStableCallback } from "~/ui/hooks/useStableCallback";

import {
  MarkdownHostContext,
  type MarkdownHostValue,
} from "../../markdown/pipeline/markdownHostContext";
import { roomTimelineMessageKey } from "../../history/historyNavigationSignals";
import type { TimelineAnchorTarget } from "../timelineState";

export interface TimelineAnchorOptions {
  readonly revealLoaded?: true;
  readonly returnTo?: HistoryLinkTarget;
}

export interface TimelineAnchorControls {
  readonly openAnchor: (target: TimelineAnchorTarget, options?: TimelineAnchorOptions) => void;
  readonly items: readonly TimelineWindowItem[];
  readonly roomMessages?: readonly RoomMessage[] | undefined;
}

export type OpenTimelineHistory = (
  target: HistoryLinkTarget,
  openAnchor: TimelineAnchorControls["openAnchor"],
  origin?: HistoryLinkTarget,
) => void;

export function useCitationNavigation(
  navigate: OpenTimelineHistory | undefined,
  openAnchor: TimelineAnchorControls["openAnchor"],
  visible: boolean,
) {
  const [origin, setOrigin] = useState<HistoryLinkTarget>();
  if (!visible && origin) setOrigin(undefined);

  // Keep Markdown stable while reading the current window when the user clicks.
  const open = useStableCallback((target: HistoryLinkTarget, from?: HistoryLinkTarget) => {
    if (from) navigate?.(target, openAnchor, from);
    else navigate?.(target, openAnchor);
  });
  function goBack() {
    if (!origin) return;
    setOrigin(undefined);
    open(origin);
  }
  return {
    setOrigin,
    open: navigate ? open : undefined,
    goBack: navigate && origin ? goBack : undefined,
  };
}

/** Keep the capability value independent from row/slot children reconciled by the timeline. */
export function TimelineHistoryHost({
  onOpenHistoryLink,
  readHistoryPreview,
  children,
}: {
  readonly onOpenHistoryLink: MarkdownHostValue["onOpenHistoryLink"];
  readonly readHistoryPreview: MarkdownHostValue["readHistoryPreview"];
  readonly children: ReactNode;
}) {
  const inherited = use(MarkdownHostContext);
  const capabilities = { ...inherited, onOpenHistoryLink, readHistoryPreview };
  return <MarkdownHostContext value={capabilities}>{children}</MarkdownHostContext>;
}

export function TimelineReturn({
  showLatest,
  anchoring,
  disabled,
  onCitation,
  onLatest,
}: {
  readonly showLatest: boolean;
  readonly anchoring: boolean;
  readonly disabled: boolean;
  readonly onCitation: (() => void) | undefined;
  readonly onLatest: () => void;
}) {
  const reducedMotion = useExodusReducedMotion();
  return (
    <AnimatePresence>
      {(showLatest || onCitation) && !anchoring ? (
        <motion.button
          key="timeline-return"
          data-slot="conversation-timeline-return"
          data-ex-glass="dropdown"
          type="button"
          disabled={disabled}
          onClick={onCitation ?? onLatest}
          initial={reducedMotion ? false : { opacity: 0, y: 8, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
          transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
        >
          {onCitation ? (
            <>
              <ArrowBendUpLeft size={15} aria-hidden="true" />
              <T>Back to citation</T>
            </>
          ) : (
            <>
              <ArrowDown size={15} aria-hidden="true" />
              <T>Return to latest</T>
            </>
          )}
        </motion.button>
      ) : null}
    </AnimatePresence>
  );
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
