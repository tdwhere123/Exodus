import { useGT } from "gt-react";
import { useState, type ReactNode, type RefObject } from "react";

import {
  FloatingDetailsCard,
  type FloatingDetailsCardPlacement,
  type FloatingDetailsMode,
} from "~/ui/overlays/FloatingDetailsCard";
import type { PopoverCreateHandle } from "~/ui/overlays/popover";
import type { RightDockSlot } from "./inboxTypes";
import "./inbox.css";

export const RIGHT_DOCK_DEFAULT_WIDTH = 300;

export interface RightDockCardHostProps {
  readonly activeSlot: RightDockSlot;
  readonly companionContent: ReactNode;
  readonly inboxContent: ReactNode;
  readonly animateBodySwap?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly mode?: FloatingDetailsMode;
  readonly placement?: FloatingDetailsCardPlacement | null;
  readonly portalContainer?: HTMLElement | null;
  readonly anchor?: RefObject<Element | null>;
  readonly handle?: ReturnType<typeof PopoverCreateHandle>;
  readonly width?: number;
  readonly topInset?: number;
  readonly popoverSideOffset?: number | undefined;
  readonly alignOffset?: number;
  readonly maxHeightPx?: number;
  readonly companionAriaLabel?: string;
  readonly inboxAriaLabel?: string;
  readonly className?: string;
  readonly dockedClassName?: string;
}

/**
 * Single shared right-dock floating glass slot hosting Companion Card and Inbox Card
 * mutually exclusively so they never overlap and cross-fade inside one frame.
 */
export function RightDockCardHost({
  activeSlot,
  companionContent,
  inboxContent,
  animateBodySwap = true,
  width = RIGHT_DOCK_DEFAULT_WIDTH,
  mode,
  placement,
  portalContainer,
  companionAriaLabel,
  inboxAriaLabel,
  ...frameProps
}: RightDockCardHostProps) {
  const gt = useGT();
  const isOpen = activeSlot !== null && (placement != null || portalContainer != null);
  // Retain the last open slot while the card closes so Popover/Dock exit animations keep the
  // card content intact instead of collapsing to empty mid-exit.
  const [retainedSlot, setRetainedSlot] = useState<Exclude<RightDockSlot, null> | null>(activeSlot);
  if (activeSlot !== null && activeSlot !== retainedSlot) {
    setRetainedSlot(activeSlot);
  }
  const displaySlot = activeSlot ?? retainedSlot;
  const ariaLabel =
    displaySlot === "inbox"
      ? (inboxAriaLabel ?? gt("Inbox"))
      : (companionAriaLabel ?? gt("Companion details"));

  return (
    <FloatingDetailsCard
      {...frameProps}
      {...(mode !== undefined ? { mode } : {})}
      {...(placement !== undefined ? { placement } : {})}
      {...(portalContainer !== undefined ? { portalContainer } : {})}
      ariaLabel={ariaLabel}
      contentKey={animateBodySwap ? (displaySlot ?? "closed") : "right-dock"}
      open={isOpen}
      width={width}
    >
      {displaySlot ? (
        <div data-active-slot={displaySlot} data-slot="right-dock-slot">
          {displaySlot === "inbox" ? inboxContent : companionContent}
        </div>
      ) : null}
    </FloatingDetailsCard>
  );
}
