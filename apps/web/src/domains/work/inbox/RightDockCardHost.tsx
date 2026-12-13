import { useGT } from "gt-react";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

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
  readonly onDismissDock?: () => void;
  readonly onOpenChange?: (open: boolean) => void;
  readonly mode?: FloatingDetailsMode;
  readonly placement?: FloatingDetailsCardPlacement | null;
  readonly portalContainer?: HTMLElement | null;
  readonly anchor?: RefObject<Element | null>;
  readonly handle?: ReturnType<typeof PopoverCreateHandle>;
  readonly width?: number;
  readonly topInset?: number;
  readonly popoverSideOffset?: number | undefined;
  readonly align?: "center" | "end";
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
  onDismissDock,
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
  const docked = mode ? mode === "docked" : placement != null;
  const isOpen = activeSlot !== null && (!docked || placement != null || portalContainer != null);
  const contentRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const dismiss = useEffectEvent(() => onDismissDock?.());
  const hasDismiss = onDismissDock !== undefined;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- link the non-modal portal and its external opener to the native keyboard focus sequence
  useLayoutEffect(() => {
    if (activeSlot === null || !docked || !isOpen || !hasDismiss) {
      openerRef.current = null;
      return;
    }
    const doc = contentRef.current?.ownerDocument;
    if (!doc) return;
    const active = doc.activeElement;
    // The shared card can be opened from the top bar or the conversation itself.
    // Keep that exact opener when the user switches tabs inside the card.
    if (active instanceof HTMLButtonElement && !contentRef.current?.contains(active)) {
      openerRef.current = active.matches('[aria-pressed="true"],[aria-expanded="true"]')
        ? active
        : null;
    }
    let entered = false;
    const onKey = (event: KeyboardEvent) => {
      const opener = openerRef.current;
      const target = event.target;
      const card = contentRef.current;
      if (
        !card ||
        !(target instanceof HTMLElement) ||
        event.defaultPrevented ||
        event.isComposing
      ) {
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const inside = card.contains(target);
      if (!inside && target !== opener) return;
      // A nested menu/dialog owns the first Escape. The non-modal card never
      // intercepts the composer, pointer navigation, or Tab past its contents.
      if (target.closest('[role="menu"],[role="dialog"],[role="listbox"],[role="alertdialog"]'))
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss();
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      } else if (event.key === "Tab" && !event.shiftKey && target === opener && !entered) {
        const first = [
          ...card.querySelectorAll<HTMLElement>(
            'button:not(:disabled),a[href],input:not(:disabled),[tabindex="0"]',
          ),
        ].find(
          (element) =>
            element.tabIndex >= 0 &&
            !element.closest("[inert],[hidden]") &&
            element.checkVisibility({ visibilityProperty: true }),
        );
        if (!first) return;
        event.preventDefault();
        first.focus();
        entered = true;
      }
    };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, [activeSlot, docked, hasDismiss, isOpen]);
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
        <div ref={contentRef} data-active-slot={displaySlot} data-slot="right-dock-slot">
          {displaySlot === "inbox" ? inboxContent : companionContent}
        </div>
      ) : null}
    </FloatingDetailsCard>
  );
}
