import { useRef, useState, type ReactNode } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { Dialog, DialogPortal, DialogPortalPopup } from "./dialog";

const PALETTE = "[data-ex-command-palette-popup]";

function canRestoreFocus(node: Element | null): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    node.isConnected &&
    node.tabIndex >= 0 &&
    node.getClientRects().length > 0 &&
    !node.matches(':disabled,[aria-disabled="true"]') &&
    !node.closest(`[inert], ${PALETTE}`)
  );
}

export function WorkspaceSurfaceFocusBoundary({
  label,
  initialFocusSelectors,
  returnFocusSelectors,
  onClose,
  children,
}: {
  readonly label: string;
  readonly initialFocusSelectors: readonly string[];
  readonly returnFocusSelectors: readonly string[];
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const shellScope = useRef<Element | null>(null);
  const assignHost = useStableCallback((node: HTMLDivElement | null) => {
    if (node === null) return;
    shellScope.current = node.closest("[data-exodus-shell]");
    setHost(node);
  });
  const [returnTarget] = useState(() =>
    typeof document === "undefined" ? null : document.activeElement,
  );

  const restoreFocus = () => {
    if (canRestoreFocus(returnTarget)) return returnTarget;
    const shell = shellScope.current;
    for (const selector of returnFocusSelectors) {
      const replacement = shell?.querySelector(selector) ?? null;
      if (canRestoreFocus(replacement)) return replacement;
    }
    return true;
  };

  return (
    <Dialog
      open
      modal="trap-focus"
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div ref={assignHost} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <DialogPortal container={host}>
          <DialogPortalPopup
            ref={popup}
            className="absolute inset-0 flex min-h-0 min-w-0 flex-col"
            aria-label={label}
            aria-modal="true"
            initialFocus={() => {
              for (const selector of initialFocusSelectors) {
                const target = popup.current?.querySelector<HTMLElement>(selector);
                if (target) return target;
              }
              return true;
            }}
            finalFocus={restoreFocus}
          >
            {children}
          </DialogPortalPopup>
        </DialogPortal>
      </div>
    </Dialog>
  );
}
