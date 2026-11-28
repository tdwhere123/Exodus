import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT } from "gt-react";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { ArrowsInSimple, ArrowsOutSimple, SidebarSimple, X } from "~/ui/icons";
import {
  createKeepAliveController,
  type KeepAlivePlacement,
  KeepAliveViewHost,
} from "./KeepAliveViewHost";
import { createPanelsLayoutEngineInstance, PanelsLayoutSurface } from "./PanelsLayoutEngine";
import {
  collectSpaceIdentityKeys,
  type LayoutEngine,
  type LayoutFrame,
  type LayoutOutletSlot,
  type ResourcePresentation,
  shouldUseSheetPresentation,
  type ViewRef,
} from "./spaceLayout";
import { defaultSpaceStore, type SpaceStore, type SpaceStoreSnapshot } from "./spaceStore";
import {
  type ContainerKind,
  defaultViewRegistry,
  describeResourceKind,
  describeResourceTitle,
  type ViewRegistry,
} from "./viewRegistry";

export interface SpaceWorkspaceProps {
  readonly store?: SpaceStore;
  readonly registry?: ViewRegistry;
  readonly layoutEngine?: LayoutEngine;
  readonly renderRailFooter?: (expanded: boolean) => ReactNode;
  readonly suppressLayoutAnimation?: boolean;
  readonly onPresentationChange?: (presentation: ResourcePresentation) => void;
}

function resolveTabTitle(viewRef: ViewRef, registry: ViewRegistry): string {
  const manifest = registry.get(viewRef.resource.kind);
  return manifest
    ? manifest.title(viewRef.resource as never)
    : describeResourceTitle(viewRef.resource);
}

function resolveTabIcon(viewRef: ViewRef, registry: ViewRegistry) {
  const manifest = registry.get(viewRef.resource.kind);
  return manifest?.icon ?? describeResourceKind(viewRef.resource.kind).icon;
}

interface TabStripProps {
  readonly group: "activity" | "resources";
  readonly views: readonly ViewRef[];
  readonly activeKey: string | null;
  readonly registry: ViewRegistry;
  readonly suppressLayoutAnimation: boolean;
  readonly indicatorId: string;
  readonly onActivate: (identityKey: string) => void;
  readonly onClose: (identityKey: string) => void;
  readonly trailingActions?: ReactNode;
}

function ViewTabStrip({
  group,
  views,
  activeKey,
  registry,
  suppressLayoutAnimation,
  indicatorId,
  onActivate,
  onClose,
  trailingActions,
}: TabStripProps) {
  const gt = useGT();
  return (
    <div data-ex-tab-strip="" data-ex-tab-group={group}>
      <div data-ex-tab-list="" role="tablist">
        {views.map((viewRef) => {
          const isActive = viewRef.identityKey === activeKey;
          const label = resolveTabTitle(viewRef, registry);
          const TabIcon = resolveTabIcon(viewRef, registry);
          return (
            <div
              key={viewRef.identityKey}
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              data-ex-tab-item=""
              data-active={isActive ? "true" : "false"}
              data-testid={`space-tab-${group}-${viewRef.identityKey}`}
              onClick={() => onActivate(viewRef.identityKey)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onActivate(viewRef.identityKey);
                }
              }}
            >
              <TabIcon size={14} weight={isActive ? "duotone" : "regular"} aria-hidden="true" />
              <span>{label}</span>
              <button
                type="button"
                data-ex-tab-close=""
                aria-label={gt("Close {label}", { label })}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(viewRef.identityKey);
                }}
              >
                <X size={12} weight="regular" aria-hidden="true" />
              </button>
              {isActive ? (
                <motion.span
                  {...(suppressLayoutAnimation ? {} : { layoutId: indicatorId })}
                  transition={
                    suppressLayoutAnimation
                      ? { duration: 0 }
                      : { duration: 0.2, ease: [0.22, 0.61, 0.36, 1] }
                  }
                  data-ex-tab-indicator=""
                />
              ) : null}
            </div>
          );
        })}
      </div>
      {trailingActions ? <div data-ex-tab-actions="">{trailingActions}</div> : null}
    </div>
  );
}

function collectAllKnownViews(snapshot: SpaceStoreSnapshot): Map<string, ViewRef> {
  const known = new Map<string, ViewRef>();
  const registerFromLayout = (layout: SpaceStoreSnapshot["effectiveLayout"]) => {
    if (layout.navigation.view) {
      known.set(layout.navigation.view.identityKey, layout.navigation.view);
    }
    for (const view of layout.activity.views) {
      known.set(view.identityKey, view);
    }
    for (const view of layout.resources.views) {
      known.set(view.identityKey, view);
    }
  };
  for (const space of snapshot.spaces) {
    registerFromLayout(space.saved);
  }
  for (const entry of snapshot.temporaryStack) {
    registerFromLayout(entry.layout);
  }
  return known;
}

function computeNextRetainedKeys(
  previous: ReadonlySet<string>,
  snapshot: SpaceStoreSnapshot,
  registry: ViewRegistry,
): ReadonlySet<string> {
  const known = collectAllKnownViews(snapshot);
  const activeLayout = snapshot.effectiveLayout;
  const activeRefs: ViewRef[] = [];
  if (activeLayout.navigation.view) activeRefs.push(activeLayout.navigation.view);
  const activeActivity = activeLayout.activity.views.find(
    (view) => view.identityKey === activeLayout.activity.activeKey,
  );
  if (activeActivity) activeRefs.push(activeActivity);
  const activeResource = activeLayout.resources.views.find(
    (view) => view.identityKey === activeLayout.resources.activeKey,
  );
  if (activeResource) activeRefs.push(activeResource);

  let changed = false;
  const next = new Set<string>();
  for (const key of previous) {
    if (known.has(key)) {
      next.add(key);
    } else {
      changed = true;
    }
  }
  for (const ref of activeRefs) {
    const manifest = registry.get(ref.resource.kind);
    if (manifest?.keepAlive && !next.has(ref.identityKey)) {
      next.add(ref.identityKey);
      changed = true;
    }
  }
  return changed ? next : previous;
}

export function SpaceWorkspace({
  store = defaultSpaceStore,
  registry = defaultViewRegistry,
  layoutEngine,
  renderRailFooter,
  suppressLayoutAnimation: externalSuppressLayoutAnimation = false,
  onPresentationChange,
}: SpaceWorkspaceProps) {
  const gt = useGT();
  const [snapshot, setSnapshot] = useState<SpaceStoreSnapshot>(() => store.getSnapshot());
  const [retainedKeepAliveKeys, setRetainedKeepAliveKeys] = useState<ReadonlySet<string>>(() =>
    computeNextRetainedKeys(new Set(), store.getSnapshot(), registry),
  );
  const [stageWidthPx, setStageWidthPx] = useState<number>(0);
  const [isDraggingResize, setIsDraggingResize] = useState<boolean>(false);
  const [outlets, setOutlets] = useState<Record<LayoutOutletSlot, HTMLElement | null>>({
    navigation: null,
    activity: null,
    resources: null,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const outletsRef = useRef<Record<LayoutOutletSlot, HTMLElement | null>>({
    navigation: null,
    activity: null,
    resources: null,
  });
  const [keepAliveController] = useState(() => createKeepAliveController());
  const [internalEngine] = useState(() =>
    createPanelsLayoutEngineInstance(snapshot.effectiveLayout),
  );
  const activeEngine = layoutEngine ?? internalEngine;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to SpaceStore updates and evacuates keep-alive portals before split panel unmount
  useEffect(() => {
    return store.subscribe(() => {
      const next = store.getSnapshot();
      const resourcesClosing =
        next.effectiveLayout.resources.collapsed ||
        next.effectivePresentation === "focus" ||
        shouldUseSheetPresentation(stageWidthPx, !next.effectiveLayout.resources.collapsed);
      if (resourcesClosing) {
        keepAliveController.evacuateOutlet(outletsRef.current.resources);
      }
      if (next.effectivePresentation === "focus") {
        keepAliveController.evacuateOutlet(outletsRef.current.activity);
      }
      setRetainedKeepAliveKeys((previous) => computeNextRetainedKeys(previous, next, registry));
      setSnapshot(next);
    });
  }, [keepAliveController, registry, stageWidthPx, store]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- synchronizes workspace body width via observeResize and evacuates portals prior to dock/sheet split changes
  useLayoutEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    let previousWidth = 0;
    const syncWidth = (nextWidth: number) => {
      const currentSnapshot = store.getSnapshot();
      const resourcesOpen = !currentSnapshot.effectiveLayout.resources.collapsed;
      const wasSheet = shouldUseSheetPresentation(previousWidth, resourcesOpen);
      const willBeSheet = shouldUseSheetPresentation(nextWidth, resourcesOpen);
      if (wasSheet !== willBeSheet || willBeSheet) {
        keepAliveController.evacuateOutlet(outletsRef.current.resources);
      }
      previousWidth = nextWidth;
      setStageWidthPx(nextWidth);
    };
    syncWidth(stageEl.getBoundingClientRect().width);
    return observeResize(stageEl, (entries) => {
      const entry = entries[0];
      if (entry) {
        syncWidth(entry.contentRect.width);
      }
    });
  }, [keepAliveController, store]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to LayoutEngine user-commit and active-resize events
  useEffect(() => {
    return activeEngine.onChange((change) => {
      if (change.kind === "resize") {
        setIsDraggingResize(change.active);
      } else if (change.kind === "user-commit") {
        store.applyLayoutCommit(change.layout);
      }
    });
  }, [activeEngine, store]);

  const effectiveLayout = snapshot.effectiveLayout;
  const resourcesOpen = !effectiveLayout.resources.collapsed;
  const effectivePresentation: ResourcePresentation =
    snapshot.effectivePresentation === "focus"
      ? "focus"
      : shouldUseSheetPresentation(stageWidthPx, resourcesOpen)
        ? "sheet"
        : "dock";

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- notifies parent host when derived presentation mode changes
  useEffect(() => {
    onPresentationChange?.(effectivePresentation);
  }, [effectivePresentation, onPresentationChange]);

  const frame: LayoutFrame = {
    revision: snapshot.revision,
    layout: effectiveLayout,
    resourcePresentation: effectivePresentation,
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- pushes latest LayoutFrame into LayoutEngine adapter when frame changes
  useEffect(() => {
    activeEngine.apply({
      revision: snapshot.revision,
      layout: effectiveLayout,
      resourcePresentation: effectivePresentation,
    });
  }, [activeEngine, effectiveLayout, effectivePresentation, snapshot.revision]);

  const bindOutlet = (slot: LayoutOutletSlot, element: HTMLElement | null) => {
    if (outletsRef.current[slot] === element) return;
    outletsRef.current = { ...outletsRef.current, [slot]: element };
    setOutlets((prev) => (prev[slot] === element ? prev : { ...prev, [slot]: element }));
  };

  const navView = effectiveLayout.navigation.view;
  const activeActivityView =
    effectiveLayout.activity.views.find(
      (view) => view.identityKey === effectiveLayout.activity.activeKey,
    ) ?? null;
  const activeResourceView =
    effectiveLayout.resources.views.find(
      (view) => view.identityKey === effectiveLayout.resources.activeKey,
    ) ?? null;

  const isActivityVisible = effectivePresentation !== "focus";
  const isResourcesVisible =
    effectivePresentation === "focus" || !effectiveLayout.resources.collapsed;
  const resourcesContainerKind: ContainerKind =
    effectivePresentation === "focus"
      ? "focus"
      : effectivePresentation === "sheet"
        ? "sheet"
        : "resources";

  const activePlacementByKey = new Map<string, KeepAlivePlacement>();
  if (navView) {
    activePlacementByKey.set(navView.identityKey, {
      viewRef: navView,
      outlet: outlets.navigation,
      container: "navigation",
      visible: true,
    });
  }
  if (activeActivityView) {
    activePlacementByKey.set(activeActivityView.identityKey, {
      viewRef: activeActivityView,
      outlet: isActivityVisible ? outlets.activity : null,
      container: "activity",
      visible: isActivityVisible,
    });
  }
  if (activeResourceView) {
    activePlacementByKey.set(activeResourceView.identityKey, {
      viewRef: activeResourceView,
      outlet: isResourcesVisible ? outlets.resources : null,
      container: resourcesContainerKind,
      visible: isResourcesVisible,
    });
  }

  const allKnownViews = collectAllKnownViews(snapshot);
  const activeIdentityKeys = collectSpaceIdentityKeys(effectiveLayout);
  const placements: KeepAlivePlacement[] = [];
  const emittedKeys = new Set<string>();

  for (const placement of activePlacementByKey.values()) {
    emittedKeys.add(placement.viewRef.identityKey);
    placements.push(placement);
  }

  for (const identityKey of retainedKeepAliveKeys) {
    if (emittedKeys.has(identityKey)) continue;
    const retainedViewRef = allKnownViews.get(identityKey);
    if (!retainedViewRef) continue;
    const container: ContainerKind = activeIdentityKeys.has(identityKey)
      ? effectiveLayout.resources.views.some((view) => view.identityKey === identityKey)
        ? resourcesContainerKind
        : "activity"
      : "activity";
    placements.push({
      viewRef: retainedViewRef,
      outlet: null,
      container,
      visible: false,
    });
  }

  const suppressLayoutAnimation = externalSuppressLayoutAnimation || isDraggingResize;

  const activityHeader =
    effectiveLayout.activity.views.length > 0 ? (
      <ViewTabStrip
        group="activity"
        views={effectiveLayout.activity.views}
        activeKey={effectiveLayout.activity.activeKey}
        registry={registry}
        suppressLayoutAnimation={suppressLayoutAnimation}
        indicatorId="ex-activity-tab-indicator"
        onActivate={(identityKey) => store.activateView("activity", identityKey)}
        onClose={(identityKey) => store.closeView("activity", identityKey)}
      />
    ) : null;

  const resourcesHeader = (
    <ViewTabStrip
      group="resources"
      views={effectiveLayout.resources.views}
      activeKey={effectiveLayout.resources.activeKey}
      registry={registry}
      suppressLayoutAnimation={suppressLayoutAnimation}
      indicatorId="ex-resources-tab-indicator"
      onActivate={(identityKey) => store.activateView("resources", identityKey)}
      onClose={(identityKey) => store.closeView("resources", identityKey)}
      trailingActions={
        <>
          {effectivePresentation === "focus" ? (
            <button
              type="button"
              data-ex-icon-btn=""
              aria-label={gt("Exit focus mode")}
              onClick={() => store.popTemporaryLayer()}
            >
              <ArrowsInSimple size={14} weight="regular" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              data-ex-icon-btn=""
              aria-label={gt("Focus mode")}
              onClick={() => store.openFocusMode()}
            >
              <ArrowsOutSimple size={14} weight="regular" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            data-ex-icon-btn=""
            aria-label={gt("Collapse resources")}
            onClick={() => {
              keepAliveController.evacuateOutlet(outletsRef.current.resources);
              if (effectivePresentation === "focus") {
                store.popTemporaryLayer();
              }
              store.setResourcesCollapsed(true);
            }}
          >
            <X size={14} weight="regular" aria-hidden="true" />
          </button>
        </>
      }
    />
  );

  const handleEnableKind = (kind: ResourceRefKind) => {
    const manifest = registry.get(kind);
    store.setViewKindEnabled(kind, true, manifest?.disableable ?? true);
  };

  return (
    <div
      data-ex-space-workspace=""
      data-ex-presentation={effectivePresentation}
      data-ex-resize-active={isDraggingResize ? "true" : "false"}
    >
      <aside
        data-ex-nav-rail=""
        data-expanded={effectiveLayout.navigation.expanded ? "true" : "false"}
        aria-label={gt("Navigation")}
      >
        <div data-ex-nav-rail-header="">
          {effectiveLayout.navigation.expanded ? (
            <span data-ex-nav-rail-label="">
              <T>Contacts</T>
            </span>
          ) : null}
          <button
            type="button"
            data-ex-icon-btn=""
            aria-label={
              effectiveLayout.navigation.expanded
                ? gt("Collapse navigation")
                : gt("Expand navigation")
            }
            onClick={() => store.toggleNavigationExpanded()}
          >
            <SidebarSimple size={16} weight="regular" aria-hidden="true" />
          </button>
        </div>
        <div data-ex-nav-rail-body="">
          <div data-ex-outlet="navigation" ref={(el) => bindOutlet("navigation", el)} />
          {!navView ? (
            <div data-ex-empty-slot="">
              <T>No navigation view</T>
            </div>
          ) : null}
        </div>
        {renderRailFooter ? (
          <div data-ex-nav-rail-footer="">
            {renderRailFooter(effectiveLayout.navigation.expanded)}
          </div>
        ) : null}
      </aside>

      <div ref={stageRef} data-ex-workspace-stage="">
        {layoutEngine ? (
          <ExternalLayoutHost engine={layoutEngine} bindOutlet={bindOutlet} frame={frame} />
        ) : (
          <PanelsLayoutSurface
            engine={internalEngine}
            frame={frame}
            availableWidthPx={stageWidthPx}
            bindOutlet={bindOutlet}
            activityHeader={activityHeader}
            resourcesHeader={resourcesHeader}
            sheetHeader={resourcesHeader}
            focusHeader={resourcesHeader}
            onBeforeResourcesDetach={(el) => keepAliveController.evacuateOutlet(el)}
            onCloseSheet={() => {
              keepAliveController.evacuateOutlet(outletsRef.current.resources);
              store.setResourcesCollapsed(true);
            }}
          />
        )}
        {effectiveLayout.activity.views.length === 0 ? (
          <div data-ex-empty-slot="">
            <T>No active conversation in this Space.</T>
          </div>
        ) : null}
      </div>

      <KeepAliveViewHost
        controller={keepAliveController}
        placements={placements}
        registry={registry}
        viewAvailabilityOverrides={snapshot.viewAvailabilityOverrides}
        onEnableKind={handleEnableKind}
      />
    </div>
  );
}

function ExternalLayoutHost({
  engine,
  bindOutlet,
  frame,
}: {
  readonly engine: LayoutEngine;
  readonly bindOutlet: (slot: LayoutOutletSlot, el: HTMLElement | null) => void;
  readonly frame: LayoutFrame;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mounts external LayoutEngine instance into its host container
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    return engine.mount(host, bindOutlet);
  }, [bindOutlet, engine]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- applies LayoutFrame updates to external LayoutEngine instance
  useEffect(() => {
    engine.apply(frame);
  }, [engine, frame]);

  return <div ref={hostRef} data-ex-outlet="external-engine" />;
}
