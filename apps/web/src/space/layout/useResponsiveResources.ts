import { useLayoutEffect, useState, type RefObject } from "react";
import { minimumDockWidth } from "../viewRegistry";
import { shouldUseSheetPresentation } from "../spaceLayout";
import type { SpaceStore, SpaceStoreSnapshot } from "../spaceStore";

// A small dead band keeps the dock from repeatedly opening at the fit boundary.
const RESTORE_MARGIN = 32;
type Mode = "dock" | "hidden" | "sheet";

export function useResponsiveResources(
  snapshot: SpaceStoreSnapshot,
  store: SpaceStore,
  size: { readonly width: number; readonly request: number | undefined },
  stage: RefObject<HTMLElement | null>,
  lastFocus: RefObject<HTMLElement | null>,
  onHidden?: (hidden: boolean) => void,
) {
  const { effectiveLayout, effectivePresentation, activeSpaceId, temporaryStack } = snapshot;
  const { resources } = effectiveLayout;
  const minimum = minimumDockWidth(resources.root, store.registry);
  const open = !resources.collapsed && effectivePresentation === "dock";
  const depth = temporaryStack.length;
  const request = snapshot.resourceOpenRequest;
  const [last, setLast] = useState({ activeSpaceId, depth, request, mode: "dock" as Mode });
  const sameSpace = activeSpaceId === last.activeSpaceId;
  const requested = request !== last.request;
  const previous = sameSpace && depth === last.depth ? last.mode : "dock";
  const margin = previous === "dock" ? 0 : RESTORE_MARGIN;
  let mode: Mode = "dock";
  if (shouldUseSheetPresentation(size.width, open, minimum + margin)) {
    mode = requested || previous === "sheet" ? "sheet" : "hidden";
  }
  if (
    size.request === request &&
    (!sameSpace || last.depth !== depth || requested || mode !== last.mode)
  ) {
    setLast({ activeSpaceId, depth, request, mode });
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- lend the existing toolbar toggle a transient reveal action, without touching the saved layout
  useLayoutEffect(() => {
    if (mode !== "hidden") return;
    if (snapshot.viewConversationId !== null) store.releaseResourceFocus();
    onHidden?.(true);
    const root = stage.current;
    const focused =
      document.activeElement === document.body ? lastFocus.current : document.activeElement;
    if (root && focused?.closest("[data-ex-resources-panel], [data-ex-panel-separator]")) {
      root
        .closest("[data-exodus-shell]")
        ?.querySelector<HTMLElement>("[data-ex-workbench-toggle]")
        ?.focus({ preventScroll: true });
    }
    return () => onHidden?.(false);
  }, [mode, onHidden, stage, lastFocus, store, snapshot.viewConversationId]);

  return {
    layout:
      mode === "hidden"
        ? { ...effectiveLayout, resources: { ...resources, collapsed: true } }
        : effectiveLayout,
    presentation: mode === "sheet" ? ("sheet" as const) : effectivePresentation,
  };
}
