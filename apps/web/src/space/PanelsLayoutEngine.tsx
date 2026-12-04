import { useGT } from "gt-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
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

import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import {
  CARD_EXIT_TRANSITION,
  CARD_TRANSITION,
  INSTANT_TRANSITION,
  PANEL_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import {
  bindActivityCardHost,
  bindActivityColumn,
  readActivityDockReserve,
  subscribeActivityColumn,
} from "./layout/activityColumn";
import { useSeparatorResize } from "./layout/useSeparatorResize";
import {
  CENTER_ACTIVITY_MIN_WIDTH_PX,
  clampResourcesWidth,
  clampSplitRatio,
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
  readonly tabPanelIdBase?: string;
  readonly activityHeader?: ReactNode;
  readonly activityDropRef?: ((element: HTMLDivElement | null) => void) | undefined;
  readonly resourcesHeader?: ReactNode;
  readonly resourcesPane0Subheader?: ReactNode;
  readonly resourcesPane1Header?: ReactNode;
  readonly resourcesPane1Subheader?: ReactNode;
  readonly resourcesOverlay?: ReactNode;
  readonly sheetHeader?: ReactNode;
  readonly sheetSubheader?: ReactNode;
  readonly sheetPane1Header?: ReactNode;
  readonly sheetPane1Subheader?: ReactNode;
  readonly focusHeader?: ReactNode;
  readonly focusSubheader?: ReactNode;
  readonly onCloseSheet?: () => void;
}

interface LayoutOutletContainerProps {
  readonly slot: LayoutOutletSlot;
  readonly outletName: "activity" | "resources" | "resources-pane-1" | "sheet" | "focus";
  readonly bindOutlet: LayoutOutletBinder;
  readonly tabPanelId?: string | undefined;
}

function LayoutOutletContainer({
  slot,
  outletName,
  bindOutlet,
  tabPanelId,
}: LayoutOutletContainerProps) {
  const isPresent = useIsPresent();
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const latestBindRef = useRef(bindOutlet);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the outlet binder current without rebinding the DOM host
  useLayoutEffect(() => {
    latestBindRef.current = bindOutlet;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds outlet DOM host on mount and evacuates keep-alive portals before unmount or exit
  useLayoutEffect(() => {
    const el = nodeRef.current;
    if (!isPresent || !el) return;
    latestBindRef.current(slot, el);
    return () => {
      latestBindRef.current(slot, null);
    };
  }, [isPresent, slot]);

  return (
    <div
      ref={nodeRef}
      data-ex-outlet={outletName}
      id={tabPanelId}
      role={tabPanelId ? "tabpanel" : undefined}
    />
  );
}

export function PanelsLayoutSurface({
  engine,
  frame,
  availableWidthPx,
  bindOutlet,
  tabPanelIdBase,
  activityHeader,
  activityDropRef,
  resourcesHeader,
  resourcesPane0Subheader,
  resourcesPane1Header,
  resourcesPane1Subheader,
  resourcesOverlay,
  sheetHeader,
  sheetSubheader,
  sheetPane1Header,
  sheetPane1Subheader,
  focusHeader,
  focusSubheader,
  onCloseSheet,
}: PanelsLayoutSurfaceProps) {
  const gt = useGT();
  const rightDockReserve = useSyncExternalStore(
    subscribeActivityColumn,
    readActivityDockReserve,
    () => null,
  );
  const reducedMotion = useExodusReducedMotion();
  const [appliedFrame, setAppliedFrame] = useState<LayoutFrame>(frame);
  const groupRef = useGroupRef();
  const splitGroupRef = useGroupRef();
  const resourcesPanelRef = usePanelRef();
  const separatorRef = useRef<HTMLDivElement | null>(null);
  const activityColumnRef = useRef<HTMLDivElement | null>(null);
  const activityCardHostRef = useRef<HTMLDivElement | null>(null);
  const activityDropRefRef = useRef(activityDropRef);
  const splitSeparatorRef = useRef<HTMLDivElement | null>(null);
  const effectiveFrame = frame.revision >= appliedFrame.revision ? frame : appliedFrame;
  const resources = effectiveFrame.layout.resources;
  const resourcesOpen = !resources.collapsed;
  const hasSplitPanes = resources.panes.length === 2;
  const splitOrientation = resources.splitOrientation ?? "horizontal";
  const splitRatio = clampSplitRatio(resources.splitRatio);
  const showDockedResources = resourcesOpen && effectiveFrame.resourcePresentation === "dock";
  const showSheetResources = resourcesOpen && effectiveFrame.resourcePresentation === "sheet";
  const showFocusOverlay = effectiveFrame.resourcePresentation === "focus";
  const activityPanelId = tabPanelIdBase && `${tabPanelIdBase}-activity-panel`;
  const pane0PanelId = tabPanelIdBase && `${tabPanelIdBase}-resources-panel-0`;
  const pane1PanelId = tabPanelIdBase && `${tabPanelIdBase}-resources-panel-1`;
  const resizeRevisionRef = useSeparatorResize({
    engine,
    separatorRef,
    enabled: showDockedResources,
    restore: () => resourcesPanelRef.current?.resize(engine.read().resources.preferredWidthPx),
  });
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
  }, []);

  const splitResizeRevisionRef = useSeparatorResize({
    engine,
    separatorRef: splitSeparatorRef,
    enabled: showDockedResources && hasSplitPanes,
    orientation: splitOrientation,
    restore: () => {
      const latest = engine.read().resources;
      if (latest.panes.length === 2) {
        const pct = latest.splitRatio * 100;
        splitGroupRef.current?.setLayout({
          "resources-pane-0": pct,
          "resources-pane-1": 100 - pct,
        });
      }
    },
  });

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

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- replays ratios from restored or switched Spaces into the mounted split group
  useLayoutEffect(() => {
    if (!showDockedResources || !hasSplitPanes || splitResizeRevisionRef.current !== null) return;
    const group = splitGroupRef.current;
    const current = group?.getLayout()["resources-pane-0"];
    const pct = splitRatio * 100;
    if (typeof current === "number" && Math.abs(current - pct) >= 0.5) {
      group?.setLayout({ "resources-pane-0": pct, "resources-pane-1": 100 - pct });
    }
  }, [hasSplitPanes, showDockedResources, splitGroupRef, splitRatio, splitResizeRevisionRef]);

  const clampedResourcesWidth = clampResourcesWidth(resources.preferredWidthPx, availableWidthPx);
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
  }, [clampedResourcesWidth, groupRef, resizeRevisionRef, resourcesPanelRef, showDockedResources]);

  const handleLayoutChanged = (layout: Layout, meta: LayoutChangedMeta) => {
    if (!meta.isUserInteraction || !showDockedResources) return;
    const pct = meta.requestedLayout?.resources ?? layout.resources;
    if (typeof pct !== "number" || !Number.isFinite(pct)) return;
    const panelSpacePx =
      availableWidthPx > 0 ? Math.max(0, availableWidthPx - PANEL_SEPARATOR_WIDTH_PX) : 0;
    if (panelSpacePx <= 0) return;
    const nextWidthPx = clampResourcesWidth((pct / 100) * panelSpacePx, availableWidthPx);
    if (nextWidthPx === resources.preferredWidthPx) return;
    engine.emitSurfaceChange({
      kind: "user-commit",
      revision: resizeRevisionRef.current ?? effectiveFrame.revision,
      preferredWidthPx: nextWidthPx,
    });
  };

  const handleSplitLayoutChanged = (layout: Layout, meta: LayoutChangedMeta) => {
    if (!meta.isUserInteraction || !hasSplitPanes) return;
    const pane0Pct = layout["resources-pane-0"];
    if (typeof pane0Pct !== "number" || !Number.isFinite(pane0Pct)) return;
    const nextRatio = clampSplitRatio(pane0Pct / 100);
    if (Math.abs(nextRatio - splitRatio) < 0.005) return;
    engine.emitSurfaceChange({
      kind: "split-commit",
      revision: splitResizeRevisionRef.current ?? effectiveFrame.revision,
      splitRatio: nextRatio,
    });
  };

  const renderDockedPane = (
    slot: "resources" | "resources-pane-1",
    header: ReactNode,
    subheader: ReactNode,
  ) => (
    <div data-connected="panel">
      <div data-connected="strip">{header}</div>
      <div data-connected="card" className="rounded-tl-xl">
        <RevealDisclosure open={subheader != null}>{subheader}</RevealDisclosure>
        <LayoutOutletContainer
          slot={slot}
          outletName={slot}
          bindOutlet={bindOutlet}
          tabPanelId={slot === "resources" ? pane0PanelId : pane1PanelId}
        />
      </div>
    </div>
  );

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
            <LayoutOutletContainer
              slot="activity"
              outletName="activity"
              bindOutlet={bindOutlet}
              tabPanelId={activityHeader ? activityPanelId : undefined}
            />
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
            <motion.div
              data-ex-resources-column=""
              initial={reducedMotion ? false : { opacity: 0, x: 20 }}
              animate={{
                opacity: 1,
                x: 0,
                transition: reducedMotion ? INSTANT_TRANSITION : PANEL_TRANSITION,
              }}
            >
              {hasSplitPanes ? (
                <Group
                  key={`split-${splitOrientation}`}
                  orientation={splitOrientation}
                  groupRef={splitGroupRef}
                  data-ex-split-group=""
                  onLayoutChanged={handleSplitLayoutChanged}
                >
                  <Panel
                    id="resources-pane-0"
                    defaultSize={`${Math.round(splitRatio * 100)}%`}
                    minSize="25%"
                  >
                    {renderDockedPane("resources", resourcesHeader, resourcesPane0Subheader)}
                  </Panel>
                  <Separator
                    id="resources-split-separator"
                    elementRef={splitSeparatorRef}
                    data-ex-split-separator=""
                    data-orientation={splitOrientation}
                    aria-label={gt("Resize split resource panes")}
                  />
                  <Panel id="resources-pane-1" minSize="25%">
                    {renderDockedPane(
                      "resources-pane-1",
                      resourcesPane1Header,
                      resourcesPane1Subheader,
                    )}
                  </Panel>
                </Group>
              ) : (
                renderDockedPane("resources", resourcesHeader, resourcesPane0Subheader)
              )}
              {resourcesOverlay}
            </motion.div>
          </Panel>
        ) : null}
      </Group>

      <AnimatePresence initial={false}>
        {showSheetResources ? (
          <motion.div
            key="sheet-backdrop"
            data-ex-sheet-backdrop=""
            role="presentation"
            initial={reducedMotion ? false : { opacity: 0 }}
            animate={{
              opacity: 1,
              transition: reducedMotion ? INSTANT_TRANSITION : CARD_TRANSITION,
            }}
            exit={{
              opacity: 0,
              pointerEvents: "none",
              transition: reducedMotion ? INSTANT_TRANSITION : CARD_EXIT_TRANSITION,
            }}
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                onCloseSheet?.();
              }
            }}
          >
            <motion.div
              data-ex-sheet-panel=""
              role="dialog"
              aria-modal="false"
              aria-label={gt("Resource panel")}
              initial={reducedMotion ? false : { y: "100%", opacity: 0.92 }}
              animate={{
                y: 0,
                opacity: 1,
                transition: reducedMotion ? INSTANT_TRANSITION : PANEL_TRANSITION,
              }}
              exit={
                reducedMotion
                  ? { opacity: 0, transition: INSTANT_TRANSITION }
                  : { y: "100%", opacity: 0.92, transition: CARD_EXIT_TRANSITION }
              }
              onKeyDown={(event) => {
                if (event.key === "Escape") onCloseSheet?.();
              }}
            >
              <button
                type="button"
                data-connected="sheet-handle"
                aria-label={gt("Collapse panel")}
                onClick={() => onCloseSheet?.()}
              >
                <span aria-hidden="true" />
              </button>
              <div data-ex-sheet-pane="" style={{ flexGrow: hasSplitPanes ? splitRatio : 1 }}>
                <div data-connected="sheet-tabs">{sheetHeader}</div>
                <RevealDisclosure open={sheetSubheader != null}>{sheetSubheader}</RevealDisclosure>
                <LayoutOutletContainer
                  slot="resources"
                  outletName="sheet"
                  bindOutlet={bindOutlet}
                  tabPanelId={pane0PanelId}
                />
              </div>
              {hasSplitPanes ? (
                <div data-ex-sheet-pane="" style={{ flexGrow: 1 - splitRatio }}>
                  <div data-connected="sheet-tabs">{sheetPane1Header}</div>
                  <RevealDisclosure open={sheetPane1Subheader != null}>
                    {sheetPane1Subheader}
                  </RevealDisclosure>
                  <LayoutOutletContainer
                    slot="resources-pane-1"
                    outletName="resources-pane-1"
                    bindOutlet={bindOutlet}
                    tabPanelId={pane1PanelId}
                  />
                </div>
              ) : null}
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence initial={false}>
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
            exit={
              reducedMotion
                ? { opacity: 0, transition: INSTANT_TRANSITION }
                : { opacity: 0, scale: 0.985, transition: CARD_EXIT_TRANSITION }
            }
          >
            <div data-connected="strip">{focusHeader}</div>
            <div data-connected="focus-body">
              <RevealDisclosure open={focusSubheader != null}>{focusSubheader}</RevealDisclosure>
              <LayoutOutletContainer
                slot="resources"
                outletName="focus"
                bindOutlet={bindOutlet}
                tabPanelId={pane0PanelId}
              />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
