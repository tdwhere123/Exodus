import { useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { Dialog, DialogPortal, DialogPortalPopup } from "~/ui/overlays/dialog";

const PALETTE = "[data-ex-command-palette-popup]";
const WORKSPACE_TRIGGERS = [
  '[data-testid="shell-cluster-settings"]',
  "[data-ex-navigation-toggle]",
];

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

export function SettingsFocusBoundary({
  onClose,
  children,
}: {
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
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
    for (const selector of WORKSPACE_TRIGGERS) {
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
            aria-label={gt("Workspace settings")}
            aria-modal="true"
            initialFocus={() =>
              popup.current?.querySelector<HTMLElement>("[data-settings-jump-active]") ??
              popup.current?.querySelector<HTMLElement>(
                '[data-slot="settings-nav-item"][aria-current="page"]',
              ) ??
              true
            }
            finalFocus={restoreFocus}
          >
            {children}
          </DialogPortalPopup>
        </DialogPortal>
      </div>
    </Dialog>
  );
}
