import { minimumDockWidth, type ViewRegistry } from "./viewRegistry";
import { useGT } from "gt-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
  INSTANT_TRANSITION,
  PANEL_TRANSITION,
  SPRING_SNAP,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { type DockZoneKind } from "./dock/dockZones";
import { useActivityColumn } from "./layout/activityColumn";
import { ResourceSplitTree, type PaneChrome } from "./ResourceSplitTree";
import { useDesktopDockEdge } from "./layout/useDesktopDockEdge";
import { useSeparatorResize } from "./layout/useSeparatorResize";
import {
  CENTER_ACTIVITY_MIN_WIDTH_PX,
  clampResourcesWidth,
  createDefaultSpaceLayout,
  type LayoutChange,
  type LayoutEngine,
  type LayoutFrame,
  type LayoutOutletBinder,
  MIN_DOCKED_WORKSPACE_WIDTH_PX,
  PANEL_GAP_PX,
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
  readonly registry?: ViewRegistry;
  readonly engine: PanelsLayoutEngineInternal;
  readonly frame: LayoutFrame;
  readonly availableWidthPx: number;
  readonly bindOutlet: LayoutOutletBinder;
  readonly tabPanelIdBase?: string;
  readonly activityHeader?: ReactNode;
  readonly activityDropRef?: ((element: HTMLDivElement | null) => void) | undefined;
  readonly paneChrome?: ReadonlyMap<string, PaneChrome>;
  readonly showDockZones?: boolean;
  readonly registerDockZone?:
    | ((kind: DockZoneKind, element: HTMLElement | null) => void)
    | undefined;
  readonly onCloseSheet?: () => void;
}

export function PanelsLayoutSurface({
  registry,
  engine,
  frame,
  availableWidthPx,
  bindOutlet,
  tabPanelIdBase,
  activityHeader,
  activityDropRef,
  paneChrome,
  showDockZones = false,
  registerDockZone,
  onCloseSheet,
}: PanelsLayoutSurfaceProps) {
  const gt = useGT();
  const {
    bindActivityCardHost,
    bindActivityColumn,
    readActivityDockReserve,
    subscribeActivityColumn,
  } = useActivityColumn();
  const rightDockReserve = useSyncExternalStore(
    subscribeActivityColumn,
    readActivityDockReserve,
    () => null,
  );
  const reducedMotion = useExodusReducedMotion();
  const [appliedFrame, setAppliedFrame] = useState<LayoutFrame>(frame);
  const groupRef = useGroupRef();
  const resourcesPanelRef = usePanelRef();
  const separatorRef = useRef<HTMLDivElement | null>(null);
  const activityColumnRef = useRef<HTMLDivElement | null>(null);
  const activityCardHostRef = useRef<HTMLDivElement | null>(null);
  const activityDropRefRef = useRef(activityDropRef);
  const effectiveFrame = frame.revision >= appliedFrame.revision ? frame : appliedFrame;
  const resources = effectiveFrame.layout.resources;
  const resourcesOpen = !resources.collapsed;
  const showDockedResources = resourcesOpen && effectiveFrame.resourcePresentation === "dock";
  const showSheetResources = resourcesOpen && effectiveFrame.resourcePresentation === "sheet";
  const showFocusOverlay = effectiveFrame.resourcePresentation === "focus";
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the activity drop callback current without clearing the column
  useLayoutEffect(() => {
    activityDropRefRef.current = activityDropRef;
    activityDropRefRef.current?.(activityColumnRef.current);
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- registers the activity column for the dock until this surface unmounts
  useLayoutEffect(() => {
    bindActivityColumn(activityColumnRef.current);
    bindActivityCardHost(activityCardHostRef.current);
    return () => {
      activityDropRefRef.current?.(null);
      bindActivityColumn(null);
      bindActivityCardHost(null);
    };
  }, [bindActivityCardHost, bindActivityColumn]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds the surface so the engine can push frames after mount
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

  // Budget the two gutters in the group, not inside the reading columns. They can
  // yield at the breakpoint; 420px of activity should mean 420px of visible content.
  const minWidth = minimumDockWidth(resources.root, registry);
  const gap = Math.max(
    0,
    Math.min(
      PANEL_GAP_PX,
      Math.floor(
        (availableWidthPx - MIN_DOCKED_WORKSPACE_WIDTH_PX - (minWidth - RESOURCES_MIN_WIDTH_PX)) /
          2,
      ),
    ),
  );
  const panelBudget = availableWidthPx - 2 * gap;
  const dockMinimum = clampResourcesWidth(minWidth, panelBudget);
  const clampedResourcesWidth = Math.max(
    dockMinimum,
    clampResourcesWidth(
      effectiveFrame.requestedResourcesWidthPx ?? resources.preferredWidthPx,
      panelBudget,
    ),
  );
  const resetWidth = () =>
    engine.emitSurfaceChange({ kind: "reset-width", revision: effectiveFrame.revision });
  const {
    panelRef: dockPanelRef,
    columnRef: dockColumnRef,
    mounted: dockMounted,
    moving: dockMoving,
  } = useDesktopDockEdge(
    effectiveFrame.resourcePresentation === "dock",
    showDockedResources,
    clampedResourcesWidth,
    reducedMotion || showDockZones,
  );
  const { revisionRef: resizeRevisionRef, collapsing } = useSeparatorResize({
    engine,
    separatorRef,
    enabled: showDockedResources && !dockMoving,
    collapseAt: dockMinimum + gap,
    restore: () => resourcesPanelRef.current?.resize(clampedResourcesWidth),
  });
  const activityMinSize =
    availableWidthPx > 0 && availableWidthPx < CENTER_ACTIVITY_MIN_WIDTH_PX
      ? availableWidthPx
      : CENTER_ACTIVITY_MIN_WIDTH_PX;
  const resourcesMaxSize =
    availableWidthPx > 0
      ? Math.max(RESOURCES_MIN_WIDTH_PX, panelBudget - activityMinSize - PANEL_SEPARATOR_WIDTH_PX)
      : undefined;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- applies a committed resource width after the panel group mounts
  useEffect(() => {
    if (!showDockedResources) return;
    // Resizing before the group refreshes minSize clamps a merged pane to its old split width.
    const frame = requestAnimationFrame(() => {
      const panel = resourcesPanelRef.current;
      if (
        !panel ||
        resizeRevisionRef.current !== null ||
        groupRef.current?.getLayout().resources === undefined
      )
        return;
      if (Math.abs(panel.getSize().inPixels - clampedResourcesWidth) > 1)
        panel.resize(clampedResourcesWidth);
    });
    return () => cancelAnimationFrame(frame);
  }, [clampedResourcesWidth, groupRef, resizeRevisionRef, resourcesPanelRef, showDockedResources]);

  const handleLayoutChanged = (layout: Layout, meta: LayoutChangedMeta) => {
    if (collapsing.current || !meta.isUserInteraction || !showDockedResources) return;
    const pct = meta.requestedLayout?.resources ?? layout.resources;
    if (typeof pct !== "number" || !Number.isFinite(pct)) return;
    const panelSpacePx = Math.max(0, panelBudget - PANEL_SEPARATOR_WIDTH_PX);
    if (panelSpacePx <= 0) return;
    const nextWidthPx = Math.max(
      dockMinimum,
      clampResourcesWidth((pct / 100) * panelSpacePx, panelBudget),
    );
    if (nextWidthPx === clampedResourcesWidth) return;
    engine.emitSurfaceChange({
      kind: "user-commit",
      revision: resizeRevisionRef.current ?? effectiveFrame.revision,
      preferredWidthPx: nextWidthPx,
    });
  };

  const tree = (
    <ResourceSplitTree
      resources={resources}
      presentation={effectiveFrame.resourcePresentation}
      chrome={paneChrome ?? new Map()}
      bindOutlet={bindOutlet}
      tabPanelIdBase={tabPanelIdBase}
      engine={{
        emitSurfaceChange: engine.emitSurfaceChange,
        getLatestRevision: engine.getLatestRevision,
        readRevision: () => effectiveFrame.revision,
        minimumWidth: (node) => minimumDockWidth(node, registry),
      }}
      showDockZones={showDockZones}
      registerDockZone={registerDockZone}
    />
  );

  return (
    <>
      <Group
        orientation="horizontal"
        groupRef={groupRef as RefObject<GroupImperativeHandle | null>}
        data-ex-panel-group=""
        style={{ columnGap: gap }}
        inert={showSheetResources || showFocusOverlay}
        resizeTargetMinimumSize={{ fine: 10, coarse: 20 }}
        onLayoutChanged={handleLayoutChanged}
      >
        <Panel key="activity" id="activity" minSize={activityMinSize} data-ex-activity-panel="">
          <div
            ref={activityColumnRef}
            data-ex-activity-column=""
            {...(rightDockReserve === null ? {} : { "data-right-dock": "open" })}
            style={
              rightDockReserve === null
                ? undefined
                : ({ "--ex-right-dock-reserve": rightDockReserve } as CSSProperties)
            }
          >
            {activityHeader}
            <div ref={activityCardHostRef} data-ex-activity-card-host="" />
            <ActivityOutlet
              bindOutlet={bindOutlet}
              tabPanelId={tabPanelIdBase ? `${tabPanelIdBase}-activity-panel` : undefined}
            />
          </div>
        </Panel>
        {dockMounted ? (
          <Separator
            id="resources-separator"
            elementRef={separatorRef}
            disabled={dockMoving || !showDockedResources}
            inert={!showDockedResources || dockMoving}
            data-ex-panel-separator=""
            aria-label={gt("Resize resource panel")}
            aria-keyshortcuts="Enter"
            aria-description={gt("Reset") + " · Enter"}
            disableDoubleClick
            onDoubleClick={resetWidth}
            onKeyDownCapture={(event) => {
              if (
                event.key !== "Enter" ||
                event.repeat ||
                event.defaultPrevented ||
                event.nativeEvent.isComposing
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              resetWidth();
            }}
          />
        ) : null}
        {dockMounted ? (
          <Panel
            key="resources"
            id="resources"
            panelRef={resourcesPanelRef as RefObject<PanelImperativeHandle | null>}
            defaultSize={clampedResourcesWidth}
            minSize={dockMinimum}
            maxSize={resourcesMaxSize}
            elementRef={dockPanelRef}
            inert={!showDockedResources}
            data-ex-dock-exiting={!showDockedResources || undefined}
            style={{ overflow: "clip" }}
            data-ex-resources-panel=""
          >
            <div data-ex-resources-column="" ref={dockColumnRef}>
              {tree}
            </div>
          </Panel>
        ) : null}
      </Group>
      <AnimatePresence initial={false}>
        {showSheetResources ? (
          <ResourceSheet key="sheet-backdrop" onClose={onCloseSheet}>
            {tree}
          </ResourceSheet>
        ) : null}
      </AnimatePresence>
      {/* The same pane outlets return to the dock immediately. An exiting copy would intercept input. */}
      {showFocusOverlay ? (
        <motion.div
          key="focus-stage"
          data-ex-focus-stage=""
          data-connected="panel"
          role="region"
          aria-label={gt("Focused resource view")}
          initial={reducedMotion ? false : { opacity: 0, scale: 0.985 }}
          animate={{
            opacity: 1,
            scale: 1,
            transition: reducedMotion ? INSTANT_TRANSITION : PANEL_TRANSITION,
          }}
        >
          {tree}
        </motion.div>
      ) : null}
    </>
  );
}

function ResourceSheet({
  onClose,
  children,
}: {
  readonly onClose: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const present = useIsPresent();
  const reducedMotion = useExodusReducedMotion();
  const transition = reducedMotion ? INSTANT_TRANSITION : SPRING_SNAP;
  return (
    <motion.div
      data-ex-sheet-backdrop=""
      inert={!present}
      role="presentation"
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={transition}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <motion.div
        data-ex-sheet-panel=""
        role="dialog"
        aria-modal="false"
        aria-label={gt("Resource panel")}
        initial={reducedMotion ? false : { y: "100%" }}
        animate={{ y: "0%" }}
        exit={reducedMotion ? { opacity: 0 } : { y: "100%" }}
        transition={transition}
      >
        <button
          type="button"
          data-connected="sheet-handle"
          aria-label={gt("Collapse panel")}
          onClick={() => onClose?.()}
        >
          <span aria-hidden="true" />
        </button>
        {children}
      </motion.div>
    </motion.div>
  );
}

function ActivityOutlet({
  bindOutlet,
  tabPanelId,
}: {
  readonly bindOutlet: LayoutOutletBinder;
  readonly tabPanelId: string | undefined;
}) {
  const isPresent = useIsPresent();
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const bindRef = useRef(bindOutlet);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the outlet binder current without rebinding the DOM host
  useLayoutEffect(() => {
    bindRef.current = bindOutlet;
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds the outlet host on mount and evacuates keep-alive portals before unmount
  useLayoutEffect(() => {
    const element = nodeRef.current;
    if (!isPresent || !element) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) bindRef.current("activity", element);
    });
    return () => {
      cancelled = true;
      bindRef.current("activity", null, element);
    };
  }, [isPresent]);
  return (
    <div
      ref={nodeRef}
      data-ex-outlet="activity"
      tabIndex={-1}
      id={tabPanelId}
      role={tabPanelId ? "tabpanel" : undefined}
    />
  );
}
