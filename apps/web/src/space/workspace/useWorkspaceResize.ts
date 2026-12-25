import { useRef, useEffect, useLayoutEffect, type RefObject } from "react";
import { setWorkspaceResizeActive } from "~/ui/dom/workspaceResizeSignal";
import type { LayoutEngine } from "../spaceLayout";
import type { SpaceStore } from "../spaceStore";

export function useWorkspaceResize(
  activeEngine: LayoutEngine,
  store: SpaceStore,
  workspaceRef: RefObject<HTMLElement | null>,
  baseSuppressLayout: boolean,
) {
  const isDraggingResizeRef = useRef<boolean>(false);
  const baseSuppressLayoutRef = useRef<boolean>(false);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to LayoutEngine resize, width-commit, and split-commit events
  useEffect(() => {
    const syncResizeAttr = (active: boolean) => {
      isDraggingResizeRef.current = active;
      setWorkspaceResizeActive(active);
      const root = workspaceRef.current;
      if (!root) return;
      root.dataset.exResizeActive = active ? "true" : "false";
      root.dataset.exLayoutAnimationSuppressed =
        active || baseSuppressLayoutRef.current ? "true" : "false";
    };
    const unsubscribe = activeEngine.onChange((change) => {
      if (change.kind === "resize") syncResizeAttr(change.active);
      else if (change.kind === "user-commit")
        store.commitResourcesWidth(change.revision, change.preferredWidthPx);
      else if (change.kind === "collapse") {
        if (change.revision === store.getSnapshot().revision) store.setResourcesCollapsed(true);
      } else if (change.kind === "reset-width") store.resetResourcesWidth(change.revision);
      else if (change.kind === "split-commit")
        store.setSplitRatio(change.splitId, change.ratio, change.revision);
    });
    return () => {
      unsubscribe();
      if (isDraggingResizeRef.current) syncResizeAttr(false);
    };
  }, [activeEngine, store, workspaceRef]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps DOM resize/suppression flags synced without re-rendering the workspace tree on resize start/end
  useLayoutEffect(() => {
    baseSuppressLayoutRef.current = baseSuppressLayout;
    const root = workspaceRef.current;
    if (!root) return;
    const active = isDraggingResizeRef.current;
    root.dataset.exResizeActive = active ? "true" : "false";
    root.dataset.exLayoutAnimationSuppressed = active || baseSuppressLayout ? "true" : "false";
  }, [baseSuppressLayout, workspaceRef]);
}
