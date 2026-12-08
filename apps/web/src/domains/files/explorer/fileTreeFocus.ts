const FOCUS_HANDOFF_MS = 1_000;

/** Retargeting a saved tab replaces its keep-alive portal, not the owning pane. */
export function followNarrowFileTreeFocus(disclosure: HTMLButtonElement, resourceKey: string) {
  const doc = disclosure.ownerDocument;
  const win = doc.defaultView;
  const previous = disclosure.closest<HTMLElement>(
    "[data-ex-keepalive-portal][data-ex-view-identity]",
  );
  const outlet = previous?.parentElement;
  const originalFocus = doc.activeElement;
  if (
    !win ||
    !previous ||
    !outlet?.matches("[data-ex-outlet][data-pane-id]") ||
    !previous.contains(originalFocus)
  )
    return;

  const stop = () => {
    changes.disconnect();
    win.clearTimeout(timeout);
    doc.removeEventListener("focusin", onFocus);
    doc.removeEventListener("pointerdown", stop, true);
    doc.removeEventListener("keydown", stop, true);
  };
  const onFocus = (event: FocusEvent) => {
    if (
      event.target !== disclosure &&
      event.target !== originalFocus &&
      event.target !== doc.body
    ) {
      stop();
    }
  };

  const changes = new win.MutationObserver(() => {
    if (!outlet.isConnected || outlet.closest("[inert]")) return stop();
    if (previous.parentElement === outlet) return;
    const active = doc.activeElement;
    if (active && active !== doc.body && active !== disclosure && active !== originalFocus)
      return stop();
    const incoming = Array.from(outlet.children).find(
      (child) =>
        child.hasAttribute("data-ex-keepalive-portal") &&
        child.getAttribute("data-ex-view-identity") === resourceKey,
    );
    const target = incoming?.querySelector<HTMLButtonElement>(
      'button[data-slot="file-explorer-tree-toggle"][aria-expanded="false"]',
    );
    if (!target || !target.getClientRects().length || target.closest("[inert]")) return;
    stop();
    target.focus({ preventScroll: true });
  });
  const timeout = win.setTimeout(stop, FOCUS_HANDOFF_MS);
  doc.addEventListener("focusin", onFocus);
  doc.addEventListener("pointerdown", stop, true);
  doc.addEventListener("keydown", stop, true);
  changes.observe(outlet, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-expanded"],
  });
}
