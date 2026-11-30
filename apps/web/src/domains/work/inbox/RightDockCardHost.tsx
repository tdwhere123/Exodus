import { useGT } from "gt-react";
import type { ReactNode, RefObject } from "react";

import { cn } from "~/ui/cn";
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
  className,
  companionAriaLabel,
  inboxAriaLabel,
  ...frameProps
}: RightDockCardHostProps) {
  const gt = useGT();
  const isOpen = activeSlot !== null;
  const isDocked = (mode ?? (placement ? "docked" : "popover")) === "docked";
  const ariaLabel =
    activeSlot === "inbox"
      ? (inboxAriaLabel ?? gt("Inbox"))
      : (companionAriaLabel ?? gt("Companion details"));

  return (
    <FloatingDetailsCard
      {...frameProps}
      {...(mode !== undefined ? { mode } : {})}
      {...(placement !== undefined ? { placement } : {})}
      ariaLabel={ariaLabel}
      className={cn(isDocked && "bg-(--ex-canvas)/85 backdrop-blur-md", className)}
      contentKey={animateBodySwap ? (activeSlot ?? "closed") : "right-dock"}
      open={isOpen}
      width={width}
    >
      {activeSlot ? (
        <div data-active-slot={activeSlot} data-slot="right-dock-slot">
          {activeSlot === "inbox" ? inboxContent : companionContent}
        </div>
      ) : null}
    </FloatingDetailsCard>
  );
}
