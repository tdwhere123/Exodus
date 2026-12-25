import { useLayoutEffect, type RefObject } from "react";
import { getActivePaneView, resourcePanes, type ResourcePresentation } from "../spaceLayout";
import type { SpaceStore } from "../spaceStore";

export function dismissResourceOverlay(store: SpaceStore) {
  const snapshot = store.getSnapshot();
  if (
    snapshot.effectivePresentation !== "dock" ||
    snapshot.temporaryStack.at(-1)?.openedResourceKey
  ) {
    store.popTemporaryLayer();
  } else {
    store.setResourcesCollapsed(true);
  }
}

export function useResourceOverlayFocus(
  store: SpaceStore,
  overlay: ResourcePresentation,
  stageRef: RefObject<HTMLElement | null>,
  lastWorkspaceFocus: RefObject<HTMLElement | null>,
) {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the active panel owns keyboard focus until its outlet is parked or returned to the dock
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || overlay === "dock") return;
    const surface = stage.querySelector<HTMLElement>(
      overlay === "sheet" ? "[data-ex-sheet-panel]" : "[data-ex-focus-stage]",
    );
    if (!surface) return;
    const spaceId = store.getSnapshot().activeSpaceId;
    const focused = document.activeElement;
    const trigger =
      focused instanceof HTMLElement && focused !== document.body
        ? focused
        : lastWorkspaceFocus.current;
    const shell = stage.closest("[data-exodus-shell]");
    if (!surface.contains(focused) && (focused === document.body || shell?.contains(focused))) {
      const initial =
        surface.querySelector<HTMLElement>(
          '[role="tab"][aria-selected="true"], [data-connected="sheet-handle"]',
        ) ?? surface.querySelector("button");
      initial?.focus({ preventScroll: true });
    }
    // KeepAlive views are portals. Wait for their React handlers to consume the
    // event before deciding whether Escape belongs to the sheet or Focus itself.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat)
        return;
      if (
        !(event.target instanceof Element) ||
        event.target.closest('[role="dialog"], [data-ex-focus-stage]') !== surface
      )
        return;
      event.preventDefault();
      dismissResourceOverlay(store);
    };
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("keydown", onEscape);
      const focusedPane =
        document.activeElement?.closest<HTMLElement>("[data-pane-id]")?.dataset.paneId;
      // The old focus button is recreated with the dock. Wait for the portal transfer.
      requestAnimationFrame(() => {
        if (!stage.isConnected || store.getSnapshot().activeSpaceId !== spaceId) return;
        if (document.activeElement !== document.body && !surface.contains(document.activeElement))
          return;
        // Widening the sheet transfers its view to the dock. Focusing the old
        // activity editor here would also switch the active conversation.
        const { effectiveLayout, viewConversationId } = store.getSnapshot();
        const dock =
          overlay === "sheet" && !effectiveLayout.resources.collapsed
            ? stage.querySelector("[data-ex-resources-panel]:not([inert])")
            : null;
        const paneId =
          focusedPane ??
          (dock &&
            resourcePanes(effectiveLayout.resources).find((pane) => {
              const resource = getActivePaneView(pane)?.resource;
              return (
                resource?.kind === "conversation" && resource.conversationId === viewConversationId
              );
            })?.id);
        const dockTab = dock?.querySelector<HTMLElement>(
          `${paneId ? `[data-pane-id="${CSS.escape(paneId)}"] ` : ""}[role="tab"][aria-selected="true"]`,
        );
        const destination =
          dockTab ??
          (trigger?.isConnected
            ? trigger
            : trigger?.hasAttribute("data-ex-focus-trigger")
              ? stage.querySelector<HTMLElement>("[data-ex-focus-trigger]")
              : null);
        if (
          !destination ||
          !shell?.contains(destination) ||
          destination.closest("[inert]") ||
          !destination.getClientRects().length
        )
          return;
        destination.focus({ preventScroll: true });
      });
    };
  }, [overlay, store, stageRef, lastWorkspaceFocus]);
}
