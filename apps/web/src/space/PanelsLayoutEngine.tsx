import { useGT } from "gt-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Group,
  type GroupImperativeHandle,
  type Layout,
  type LayoutChangedMeta,
  Panel,
  type PanelImperativeHandle,
  Separator,
  useGroupRef,
  usePanelRef,
} from "react-resizable-panels";

import {
  CENTER_ACTIVITY_MIN_WIDTH_PX,
  clampResourcesWidth,
  createDefaultSpaceLayout,
  type LayoutChange,
  type LayoutEngine,
  type LayoutFrame,
  type LayoutOutletBinder,
  type LayoutOutletSlot,
  PANEL_SEPARATOR_WIDTH_PX,
  RESOURCES_MIN_WIDTH_PX,
  type SpaceLayout,
} from "./spaceLayout";

interface SurfaceBridge {
  readonly applyFrame: (frame: LayoutFrame) => void;
}

export interface PanelsLayoutEngineInternal extends LayoutEngine {
  readonly bindSurface: (surface: SurfaceBridge | null) => void;
  readonly emitSurfaceChange: (change: LayoutChange) => void;
  readonly getLatestRevision: () => number;
}

export function createPanelsLayoutEngineInstance(
  initialLayout?: SpaceLayout,
): PanelsLayoutEngineInternal {
  const initial = initialLayout ?? createDefaultSpaceLayout();
  let currentFrame: LayoutFrame = {
    revision: 0,
    layout: initial,
    resourcePresentation: "dock",
  };
  let boundSurface: SurfaceBridge | null = null;
  const listeners = new Set<(change: LayoutChange) => void>();

  const emitSurfaceChange = (change: LayoutChange) => {
    for (const listener of listeners) {
      listener(change);
    }
  };

  const engine: PanelsLayoutEngineInternal = {
    mount: (host, bindOutlet) => {
      if (boundSurface) {
        boundSurface.applyFrame(currentFrame);
        return () => {};
      }
      const root = createRoot(host);
      root.render(
        <PanelsLayoutSurface
          engine={engine}
          frame={currentFrame}
          availableWidthPx={host.getBoundingClientRect().width}
          bindOutlet={bindOutlet}
        />,
      );
      return () => {
        queueMicrotask(() => {
          root.unmount();
        });
      };
    },
    apply: (frame) => {
      currentFrame = frame;
      boundSurface?.applyFrame(frame);
    },
    read: () => currentFrame.layout,
    onChange: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    bindSurface: (surface) => {
      boundSurface = surface;
      if (surface) {
        surface.applyFrame(currentFrame);
      }
    },
    emitSurfaceChange,
    getLatestRevision: () => currentFrame.revision,
  };

  return engine;
}

export interface PanelsLayoutSurfaceProps {
  readonly engine: PanelsLayoutEngineInternal;
  readonly frame: LayoutFrame;
  readonly availableWidthPx: number;
  readonly bindOutlet: LayoutOutletBinder;
  readonly activityHeader?: ReactNode;
  readonly resourcesHeader?: ReactNode;
  readonly sheetHeader?: ReactNode;
  readonly focusHeader?: ReactNode;
  readonly onCloseSheet?: () => void;
}

interface LayoutOutletContainerProps {
  readonly slot: LayoutOutletSlot;
  readonly outletName: "activity" | "resources" | "sheet" | "focus";
  readonly bindOutlet: LayoutOutletBinder;
}

function LayoutOutletContainer({ slot, outletName, bindOutlet }: LayoutOutletContainerProps) {
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const latestBindRef = useRef(bindOutlet);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the outlet binder current without rebinding the DOM host
  useLayoutEffect(() => {
    latestBindRef.current = bindOutlet;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds outlet DOM host on mount and evacuates keep-alive portals before unmount
  useLayoutEffect(() => {
    const el = nodeRef.current;
    if (!el) return;
    latestBindRef.current(slot, el);
    return () => {
      latestBindRef.current(slot, null);
    };
  }, [slot]);

  return <div ref={nodeRef} data-ex-outlet={outletName} />;
}

export function PanelsLayoutSurface({
  engine,
  frame,
  availableWidthPx,
  bindOutlet,
  activityHeader,
  resourcesHeader,
  sheetHeader,
  focusHeader,
  onCloseSheet,
}: PanelsLayoutSurfaceProps) {
  const gt = useGT();
  const [appliedFrame, setAppliedFrame] = useState<LayoutFrame>(frame);
  const groupRef = useGroupRef();
  const resourcesPanelRef = usePanelRef();
  const separatorRef = useRef<HTMLDivElement | null>(null);
  const resizeRevisionRef = useRef<number | null>(null);
  const effectiveFrame = frame.revision >= appliedFrame.revision ? frame : appliedFrame;
  const resourcesOpen = !effectiveFrame.layout.resources.collapsed;
  const showDockedResources = resourcesOpen && effectiveFrame.resourcePresentation === "dock";
  const showSheetResources = resourcesOpen && effectiveFrame.resourcePresentation === "sheet";
  const showFocusOverlay = effectiveFrame.resourcePresentation === "focus";

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds LayoutEngine imperative apply() calls to this React surface
  useEffect(() => {
    engine.bindSurface({
      applyFrame: (nextFrame) => {
        setAppliedFrame((prev) =>
          prev.revision === nextFrame.revision &&
          prev.layout === nextFrame.layout &&
          prev.resourcePresentation === nextFrame.resourcePresentation
            ? prev
            : nextFrame,
        );
      },
    });
    return () => {
      engine.bindSurface(null);
    };
  }, [engine]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- observes the panel library's active hit region, including pointer presses outside the separator element
  useLayoutEffect(() => {
    if (!showDockedResources) return;
    const separator = separatorRef.current;
    if (!separator) return;
    const endResize = () => {
      const revision = resizeRevisionRef.current;
      if (revision === null) return;
      resizeRevisionRef.current = null;
      engine.emitSurfaceChange({ kind: "resize", revision, active: false });
      if (revision !== engine.getLatestRevision()) {
        resourcesPanelRef.current?.resize(engine.read().resources.preferredWidthPx);
      }
    };
    const observer = new MutationObserver(() => {
      if (separator.getAttribute("data-separator") !== "active") {
        endResize();
      } else if (resizeRevisionRef.current === null) {
        const revision = engine.getLatestRevision();
        resizeRevisionRef.current = revision;
        engine.emitSurfaceChange({ kind: "resize", revision, active: true });
      }
    });
    observer.observe(separator, { attributes: true, attributeFilter: ["data-separator"] });
    window.addEventListener("pointerup", endResize);
    window.addEventListener("pointercancel", endResize);
    window.addEventListener("blur", endResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("pointerup", endResize);
      window.removeEventListener("pointercancel", endResize);
      window.removeEventListener("blur", endResize);
      endResize();
    };
  }, [engine, resourcesPanelRef, showDockedResources]);

  const clampedResourcesWidth = clampResourcesWidth(
    effectiveFrame.layout.resources.preferredWidthPx,
    availableWidthPx,
  );
  const activityMinSize =
    availableWidthPx > 0 && availableWidthPx < CENTER_ACTIVITY_MIN_WIDTH_PX
      ? availableWidthPx
      : CENTER_ACTIVITY_MIN_WIDTH_PX;
  const resourcesMaxSize =
    availableWidthPx > 0
      ? Math.max(
          RESOURCES_MIN_WIDTH_PX,
          availableWidthPx - activityMinSize - PANEL_SEPARATOR_WIDTH_PX,
        )
      : undefined;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- applies preferred right-panel width imperatively to react-resizable-panels when frame changes externally
  useEffect(() => {
    if (!showDockedResources || resizeRevisionRef.current !== null) return;
    const group = groupRef.current;
    const panel = resourcesPanelRef.current;
    if (!group || !panel) return;
    const currentLayout = group.getLayout();
    if (currentLayout.resources === undefined) return;
    const currentPx = panel.getSize().inPixels;
    if (Math.abs(currentPx - clampedResourcesWidth) > 1) {
      panel.resize(clampedResourcesWidth);
    }
  }, [clampedResourcesWidth, groupRef, resourcesPanelRef, showDockedResources]);

  const handleLayoutChanged = (layout: Layout, meta: LayoutChangedMeta) => {
    if (!meta.isUserInteraction || !showDockedResources) return;
    const pct = meta.requestedLayout?.resources ?? layout.resources;
    if (typeof pct !== "number" || !Number.isFinite(pct)) return;
    const panelSpacePx =
      availableWidthPx > 0 ? Math.max(0, availableWidthPx - PANEL_SEPARATOR_WIDTH_PX) : 0;
    if (panelSpacePx <= 0) return;
    const nextWidthPx = clampResourcesWidth((pct / 100) * panelSpacePx, availableWidthPx);
    if (nextWidthPx === effectiveFrame.layout.resources.preferredWidthPx) return;
    engine.emitSurfaceChange({
      kind: "user-commit",
      revision: resizeRevisionRef.current ?? effectiveFrame.revision,
      preferredWidthPx: nextWidthPx,
    });
  };

  return (
    <>
      <Group
        orientation="horizontal"
        groupRef={groupRef as React.RefObject<GroupImperativeHandle | null>}
        data-ex-panel-group=""
        resizeTargetMinimumSize={{ fine: 10, coarse: 20 }}
        onLayoutChanged={handleLayoutChanged}
      >
        <Panel key="activity" id="activity" minSize={activityMinSize} data-ex-activity-panel="">
          <div data-ex-activity-column="">
            {activityHeader}
            <LayoutOutletContainer slot="activity" outletName="activity" bindOutlet={bindOutlet} />
          </div>
        </Panel>

        {showDockedResources ? (
          <Separator
            id="resources-separator"
            elementRef={separatorRef}
            data-ex-panel-separator=""
            aria-label={gt("Resize resource panel")}
          />
        ) : null}

        {showDockedResources ? (
          <Panel
            key="resources"
            id="resources"
            panelRef={resourcesPanelRef as React.RefObject<PanelImperativeHandle | null>}
            defaultSize={clampedResourcesWidth}
            minSize={RESOURCES_MIN_WIDTH_PX}
            maxSize={resourcesMaxSize}
            data-ex-resources-panel=""
          >
            <div data-ex-resources-column="">
              {resourcesHeader}
              <LayoutOutletContainer
                slot="resources"
                outletName="resources"
                bindOutlet={bindOutlet}
              />
            </div>
          </Panel>
        ) : null}
      </Group>

      {showSheetResources ? (
        <div
          data-ex-sheet-backdrop=""
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onCloseSheet?.();
            }
          }}
        >
          <div
            data-ex-sheet-panel=""
            role="dialog"
            aria-modal="false"
            aria-label={gt("Resource panel")}
          >
            {sheetHeader}
            <LayoutOutletContainer slot="resources" outletName="sheet" bindOutlet={bindOutlet} />
          </div>
        </div>
      ) : null}

      {showFocusOverlay ? (
        <div data-ex-focus-stage="" role="region" aria-label={gt("Focused resource view")}>
          {focusHeader}
          <LayoutOutletContainer slot="resources" outletName="focus" bindOutlet={bindOutlet} />
        </div>
      ) : null}
    </>
  );
}
