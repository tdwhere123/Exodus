import { ConversationId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT, useMessages } from "gt-react";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { observeResize } from "~/ui/dom/observeResize";
import { useWorkspaceResize } from "./workspace/useWorkspaceResize";
import { SpaceLayoutServerSync } from "./persistence/SpaceLayoutServerSync";
import {
  useResourceOverlayFocus,
  dismissResourceOverlay,
} from "./workspace/useResourceOverlayFocus";
import { useResponsiveResources } from "./layout/useResponsiveResources";
import { registerExodusViewManifests } from "./exodusViewManifests";
import type { ConnectedAddableView } from "./connected-panel/ConnectedTabBar";
import { ActivityTabsBar, buildResourcePaneChrome } from "./connected-panel/ResourcePaneStrip";
import { buildPaneMenu, type FreeformDocking } from "./connected-panel/FreeformPaneActions";
import { resolveViewTitle } from "./connected-panel/groupResourceTabs";
import { useSpaceViewCloseConfirmation } from "./connected-panel/terminalCloseConfirmation";
import { DockContextMenu } from "./dock/DockContextMenu";
import { type DockSourceLocation, getDockMoveActions } from "./dock/dockCommands";
import { FloatingPaneHost, type FloatingPaneChrome } from "./FloatingPaneHost";
import { DockGhost, DockFusion } from "./dock/DockGhost";
import { DragChip } from "./dock/DragChip";
import { useDockDrag } from "./dock/useDockDrag";
import {
  createKeepAliveController,
  KeepAliveViewHost,
  resolveKeepAlivePlacements,
  useRetainedKeepAliveKeys,
} from "./KeepAliveViewHost";
import { createPanelsLayoutEngineInstance, PanelsLayoutSurface } from "./PanelsLayoutEngine";
import {
  createViewRef,
  findViewLocation,
  getActivePaneView,
  getSelectedGroupView,
  type LayoutEngine,
  type LayoutFrame,
  type LayoutOutletSlot,
  resolveNavigationEdge,
  resourcePanes,
  type ResourcePresentation,
  type ViewRef,
} from "./spaceLayout";
import { NavigationSlotHost } from "./navigation/NavigationSlotHost";
import { useNavigationEdgeDrag } from "./navigation/useNavigationEdgeDrag";
import { SpaceLayoutConflictNotice } from "./SpaceLayoutConflictNotice";
import { defaultSpaceStore, SpaceStoreContext, type SpaceStore } from "./spaceStore";
import type { ViewRegistry } from "./viewRegistry";

export interface SpaceWorkspaceProps {
  readonly floatingDock?: HTMLElement | null;
  readonly topIslandHost?: HTMLElement | null;
  readonly store?: SpaceStore;
  readonly layoutEngine?: LayoutEngine;
  readonly activeConversationId?: ConversationId | null | undefined;
  readonly hiddenForOnboarding?: boolean | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly freeformDocking?: FreeformDocking | undefined;
  readonly renderRailFooter?: (expanded: boolean) => ReactNode;
  readonly navigationIslandSummary?: ReactNode;
  readonly stageOverlay?: ReactNode;
  readonly suppressLayoutAnimation?: boolean;
  readonly fullscreenMode?: "off" | "activity" | "resource" | undefined;
  readonly islandNavigation?:
    | {
        readonly open: boolean;
        readonly toggle: () => void;
        readonly close: () => void;
      }
    | null
    | undefined;
  readonly compactNavigation?:
    | {
        readonly hideRail: boolean;
        readonly open: boolean;
        readonly close: () => void;
      }
    | null
    | undefined;
  readonly onWorkbenchHidden?: (hidden: boolean) => void;
  readonly onPresentationChange?: (presentation: ResourcePresentation) => void;
}

interface TabContextMenuState {
  readonly viewRef: ViewRef;
  readonly source: DockSourceLocation;
  readonly x: number;
  readonly y: number;
  readonly revision: number;
  readonly trigger: HTMLElement | null;
}

const DEFAULT_ANCHOR_CONVERSATION_ID = ConversationId.make("main");

function getRuntimeAnchorViewRef(
  conversationId: ConversationId | null | undefined,
  registry: ViewRegistry,
): ViewRef | null {
  if (conversationId === null || !registry.get("conversation")) return null;
  const resolvedId = conversationId ?? DEFAULT_ANCHOR_CONVERSATION_ID;
  return createViewRef({
    kind: "conversation",
    conversationId: resolvedId,
    presentation: "timeline",
  });
}

export function SpaceWorkspace({
  floatingDock,
  topIslandHost,
  store = defaultSpaceStore,
  layoutEngine,
  activeConversationId,
  hiddenForOnboarding = false,
  addableViews,
  freeformDocking,
  renderRailFooter,
  navigationIslandSummary,
  stageOverlay,
  suppressLayoutAnimation: externalSuppressLayoutAnimation = false,
  fullscreenMode = "off",
  islandNavigation = null,
  compactNavigation = null,
  onWorkbenchHidden,
  onPresentationChange,
}: SpaceWorkspaceProps) {
  const expandedNavigation = compactNavigation?.open;
  const gt = useGT();
  const translate = useMessages();
  const idBase = useId();
  if (store === defaultSpaceStore) {
    registerExodusViewManifests(store);
  }
  const registry = store.registry;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const anchor = getRuntimeAnchorViewRef(activeConversationId, registry);
  // An explicit placement owns the only tab and portal until it is closed.
  const anchorViewRef =
    anchor && !findViewLocation(snapshot.effectiveLayout, anchor.identityKey) ? anchor : null;
  const retainedKeepAliveKeys = useRetainedKeepAliveKeys(snapshot, registry, anchorViewRef);
  const resourceOpenRequest = snapshot.resourceOpenRequest;
  const navigation = snapshot.effectiveLayout.navigation;
  const navEdge = resolveNavigationEdge(navigation);
  const stageLayout = `${navEdge}:${navigation.expanded}:${compactNavigation?.open}:${compactNavigation?.hideRail}:${fullscreenMode}`;
  const [stageSize, setStageSize] = useState({
    width: 0,
    request: resourceOpenRequest,
    layout: stageLayout,
  });
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);
  const [outlets, setOutlets] = useState<ReadonlyMap<LayoutOutletSlot, HTMLElement>>(
    () => new Map(),
  );

  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const lastWorkspaceFocus = useRef<HTMLElement | null>(null);
  const [keepAliveController] = useState(() => createKeepAliveController());
  const [internalEngine] = useState(() =>
    createPanelsLayoutEngineInstance(snapshot.effectiveLayout),
  );
  const activeEngine = layoutEngine ?? internalEngine;
  const { layout: effectiveLayout, presentation: effectivePresentation } = useResponsiveResources(
    snapshot,
    store,
    stageSize,
    stageRef,
    lastWorkspaceFocus,
    onWorkbenchHidden,
  );
  const reducedMotion = useExodusReducedMotion();
  const dockDrag = useDockDrag({
    reducedMotion,
    anchorKey: anchorViewRef?.identityKey,
    freeformStage: freeformDocking ? stageRef : undefined,
    layout: effectiveLayout,
    revision: snapshot.revision,
    registry,
    onCommit: store.applyDockCommand,
  });
  useImperativeHandle(freeformDocking?.startDragRef, () => dockDrag.startTabDrag);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- derives the responsive presentation from the workspace body's measured width
  useLayoutEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    return observeResize(stageEl, () => {
      const width = stageEl.clientWidth;
      setStageSize((previous) => (previous.width === width ? previous : { ...previous, width }));
    });
  }, []);

  // Shell-driven rail changes and explicit opens can reflow before an observer
  // delivery. If the width returns to its previous value in that frame, the
  // native observer won't report it, so measure on those commits as well.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- pair shell and resource-open changes with the committed DOM width
  useLayoutEffect(() => {
    const width = stageRef.current?.clientWidth ?? 0;
    setStageSize((previous) =>
      previous.width === width &&
      previous.request === resourceOpenRequest &&
      previous.layout === stageLayout
        ? previous
        : { width, request: resourceOpenRequest, layout: stageLayout },
    );
  }, [resourceOpenRequest, stageLayout]);

  const resourcesOpen = !effectiveLayout.resources.collapsed;

  const overlay =
    resourcesOpen || effectivePresentation === "focus" ? effectivePresentation : "dock";
  useResourceOverlayFocus(store, overlay, stageRef, lastWorkspaceFocus);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- notifies parent host when derived presentation mode changes
  useEffect(() => {
    onPresentationChange?.(effectivePresentation);
  }, [effectivePresentation, onPresentationChange]);

  const frame: LayoutFrame = {
    revision: snapshot.revision,
    layout: effectiveLayout,
    resourcePresentation: effectivePresentation,
    requestedResourcesWidthPx: snapshot.requestedResourcesWidthPx,
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- pushes latest LayoutFrame into LayoutEngine adapter when frame changes
  useEffect(() => {
    activeEngine.apply({
      revision: snapshot.revision,
      layout: effectiveLayout,
      resourcePresentation: effectivePresentation,
      requestedResourcesWidthPx: snapshot.requestedResourcesWidthPx,
    });
  }, [
    activeEngine,
    effectiveLayout,
    effectivePresentation,
    snapshot.revision,
    snapshot.requestedResourcesWidthPx,
  ]);

  // Ref callbacks and the external layout engine share a mount lifetime. A fresh
  // navigation ref would detach and reattach on every outlet state update.
  const [{ bindOutlet, bindNavigation }] = useState(() => {
    let current = outlets;
    const bindOutlet = (
      slot: LayoutOutletSlot,
      element: HTMLElement | null,
      released?: HTMLElement | null,
    ) => {
      const previous = current.get(slot) ?? null;
      if (element === null && released && previous !== released) {
        if (slot !== "navigation") keepAliveController.evacuateOutlet(released);
        return;
      }
      if (previous === element) return;
      if (slot !== "navigation") {
        const leaving = element === null ? (released ?? previous) : previous;
        if (leaving) keepAliveController.evacuateOutlet(leaving);
      }
      const next = new Map(current);
      if (element) next.set(slot, element);
      else next.delete(slot);
      current = next;
      setOutlets(next);
    };
    return {
      bindOutlet,
      bindNavigation: (element: HTMLDivElement | null) => bindOutlet("navigation", element),
    };
  });

  const selectedExtra = getSelectedGroupView(effectiveLayout.activity.extras);
  // When the anchor moves away, expose the next tab without changing the saved anchor selection.
  const activeExtraView =
    selectedExtra ??
    (anchor && !anchorViewRef ? getActivePaneView(effectiveLayout.activity.extras) : null);
  const activeActivityView = activeExtraView ?? anchorViewRef;
  const panes = resourcePanes(effectiveLayout.resources);
  const [expandedWidget, setExpandedWidget] = useState<string | null>(null);
  const compactViews = new Map<string, { expand: () => void }>();
  const widgets = new Map<string, NonNullable<FloatingPaneChrome["widget"]>>();
  for (const pane of effectiveLayout.floating) {
    const view = getActivePaneView(pane.viewGroup);
    if (!view || !registry.get(view.resource.kind)?.compactSize) continue;
    const key = JSON.stringify([snapshot.activeSpaceId, pane.paneId, view.identityKey]);
    const expanded = !pane.minimized && expandedWidget === key;
    const toggle = () => setExpandedWidget(expanded ? null : key);
    widgets.set(pane.paneId, { expanded, toggle });
    if (!expanded) compactViews.set(view.identityKey, { expand: toggle });
  }
  if (expandedWidget && ![...widgets.values()].some((widget) => widget.expanded)) {
    setExpandedWidget(null);
  }
  const placements = resolveKeepAlivePlacements({
    compactViews,
    snapshot:
      effectiveLayout === snapshot.effectiveLayout ? snapshot : { ...snapshot, effectiveLayout },
    anchorViewRef,
    activeActivityView,
    outlets,
    effectivePresentation,
    retainedKeepAliveKeys,
    onFloatView: (identityKey) => {
      store.applyDockCommand({ kind: "float-view", identityKey });
    },
  });

  function focusConversation(event: { target: EventTarget }) {
    if (!(event.target instanceof Element)) return;
    const key =
      event.target.closest<HTMLElement>("[data-ex-view-identity]")?.dataset.exViewIdentity;
    if (!key) return;
    const view = placements.find(
      (item) => item.visible && item.viewRef.identityKey === key,
    )?.viewRef;
    if (view?.resource.kind !== "conversation") return;
    if (view === activeExtraView && !selectedExtra) {
      store.activateView("activity", key);
      return;
    }
    store.focusConversationView(view === anchorViewRef ? null : key);
  }

  const isIslandMode = !compactNavigation && (navEdge === "top" || navEdge === "bottom");
  const navDrag = useNavigationEdgeDrag({
    workspaceRef,
    currentEdge: navEdge,
    expanded: expandedNavigation ?? effectiveLayout.navigation.expanded,
    disabled: compactNavigation !== null || fullscreenMode !== "off",
    onCommitEdge: (edge) => {
      islandNavigation?.close();
      store.setNavigationEdge(edge);
    },
  });

  const baseSuppressLayout =
    externalSuppressLayoutAnimation || dockDrag.isDragging || navDrag.active;
  useWorkspaceResize(activeEngine, store, workspaceRef, baseSuppressLayout);
  const suppressLayoutAnimation = baseSuppressLayout;
  const openContextMenu = (
    viewRef: ViewRef,
    source: DockSourceLocation,
    event: ReactMouseEvent<HTMLElement>,
  ) =>
    setContextMenu({
      viewRef,
      source,
      x: event.clientX,
      y: event.clientY,
      revision: snapshot.revision,
      trigger: event.currentTarget.querySelector<HTMLElement>('[role="tab"]'),
    });

  const closeConfirm = useSpaceViewCloseConfirmation({ store, freeformDocking, translate });
  const sharedPaneArgs = {
    freeformDocking,
    idBase,
    presentation: effectivePresentation,
    registry,
    store,
    dockDrag,
    suppressLayoutAnimation,
    gt,
    translate,
    onCloseViews: closeConfirm.requestCloseViews,
    onContextMenu: openContextMenu,
  };
  const paneVariant = effectivePresentation === "sheet" ? "sheet" : "connected";
  const paneMenu = (paneId?: string) =>
    freeformDocking && effectivePresentation !== "focus"
      ? buildPaneMenu(freeformDocking, effectiveLayout, store, anchorViewRef, addableViews, paneId)
      : undefined;
  const paneChrome = new Map(
    panes.map((pane, index) => [
      pane.id,
      buildResourcePaneChrome({
        ...sharedPaneArgs,
        addableViews: freeformDocking ? paneMenu(pane.id) : index === 0 ? addableViews : undefined,
        pane,
        paneIndex: index,
        variant: paneVariant,
      }),
    ]),
  );
  const moving = dockDrag.dragState?.moving;
  const floatingChrome = new Map<string, FloatingPaneChrome>(
    effectiveLayout.floating.map((pane) => {
      const view = getActivePaneView(pane.viewGroup);
      const manifest = view ? registry.get(view.resource.kind) : undefined;
      const title = view
        ? resolveViewTitle(view, registry, translate, freeformDocking)
        : gt("Floating view");
      const onTitleDrag: FloatingPaneChrome["onTitleDrag"] =
        freeformDocking && view && manifest
          ? (event, floatingBounds) =>
              dockDrag.startTabDrag(
                {
                  source: { container: "floating", paneId: pane.paneId },
                  viewRef: view,
                  title,
                  icon: manifest.icon,
                  floatingBounds,
                },
                event,
                store.getSnapshot().revision,
              )
          : undefined;
      return [
        pane.paneId,
        {
          paneId: pane.paneId,
          title,
          widget: widgets.get(pane.paneId),
          ...(onTitleDrag ? { onTitleDrag } : {}),
          ...(moving?.paneId === pane.paneId ? { movingBounds: moving.bounds } : {}),
          header: null,
        },
      ] as const;
    }),
  );

  const activeGhostRect =
    moving && dockDrag.dragState?.command?.kind === "float-view"
      ? null
      : dockDrag.dragState?.command && dockDrag.dragState.target
        ? dockDrag.dragState.target.previewRect
        : (dockDrag.settlingGhost?.rect ?? null);

  return (
    <div
      ref={workspaceRef}
      data-ex-space-workspace=""
      data-ex-onboarding-preparing={hiddenForOnboarding || undefined}
      inert={hiddenForOnboarding || undefined}
      aria-hidden={hiddenForOnboarding || undefined}
      onPointerDownCapture={focusConversation}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement) lastWorkspaceFocus.current = event.target;
        focusConversation(event);
      }}
      data-ex-presentation={effectivePresentation}
      data-ex-nav-edge={compactNavigation ? "left" : navEdge}
      data-ex-nav-dragging={navDrag.active ? "true" : undefined}
      data-ex-compact-nav={
        compactNavigation ? (compactNavigation.hideRail ? "hidden" : "rail") : undefined
      }
      data-ex-resize-active="false"
      data-ex-dock-dragging={dockDrag.isDragging ? "true" : "false"}
      data-ex-fullscreen={fullscreenMode && fullscreenMode !== "off" ? fullscreenMode : undefined}
      data-ex-layout-animation-suppressed={suppressLayoutAnimation ? "true" : "false"}
      data-ex-layout-sync={snapshot.layoutSync}
    >
      <NavigationSlotHost
        edge={navEdge}
        isIslandMode={isIslandMode}
        islandOpen={islandNavigation?.open === true}
        onToggleIsland={() => islandNavigation?.toggle()}
        onCloseIsland={() => islandNavigation?.close()}
        topIslandHost={fullscreenMode === "off" ? topIslandHost : null}
        islandSummary={navigationIslandSummary}
        compactNavigation={compactNavigation}
        expanded={expandedNavigation ?? effectiveLayout.navigation.expanded}
        hasNavigationView={effectiveLayout.navigation.view !== null}
        dragging={navDrag.active}
        wasRecentlyDragging={navDrag.wasRecentlyDragging}
        onStartDrag={navDrag.startDrag}
        onSelectEdge={(edge) => {
          islandNavigation?.close();
          store.setNavigationEdge(edge);
        }}
        bindNavigation={bindNavigation}
        renderRailFooter={renderRailFooter}
      />

      <div ref={stageRef} data-ex-workspace-stage="">
        <SpaceLayoutConflictNotice store={store} />
        <div
          data-ex-workspace-stage-content=""
          inert={stageOverlay != null || compactNavigation?.open === true}
        >
          {layoutEngine ? (
            <ExternalLayoutHost engine={layoutEngine} bindOutlet={bindOutlet} />
          ) : (
            <PanelsLayoutSurface
              engine={internalEngine}
              registry={registry}
              frame={frame}
              availableWidthPx={stageSize.width}
              bindOutlet={bindOutlet}
              tabPanelIdBase={idBase}
              activityHeader={
                <ActivityTabsBar
                  idBase={idBase}
                  anchorViewRef={anchorViewRef}
                  addableViews={paneMenu()}
                  freeformDocking={freeformDocking}
                  extraViews={effectiveLayout.activity.extras.views}
                  activeExtraKey={activeExtraView?.identityKey ?? null}
                  registry={registry}
                  store={store}
                  dockDrag={dockDrag}
                  suppressLayoutAnimation={suppressLayoutAnimation}
                  onCloseViews={closeConfirm.requestCloseViews}
                  onContextMenu={openContextMenu}
                />
              }
              activityDropRef={(el) =>
                dockDrag.registerZone(
                  "activity-drop",
                  freeformDocking && activeActivityView ? null : el,
                )
              }
              paneChrome={paneChrome}
              showDockZones={dockDrag.isDragging}
              registerDockZone={dockDrag.registerZone}
              onCloseSheet={() => dismissResourceOverlay(store)}
            />
          )}
          {dockDrag.isDragging ? (
            <div
              data-dock="float-lane"
              ref={(element) => dockDrag.registerZone("workspace-float", element)}
            />
          ) : null}
          {dockDrag.dragState?.fusionSource && activeGhostRect && (
            <DockFusion
              source={dockDrag.dragState.fusionSource}
              slot={activeGhostRect}
              subscribeDragFrame={dockDrag.subscribeDragFrame}
            />
          )}
          <FloatingPaneHost
            dockHost={floatingDock}
            key={snapshot.activeSpace.id}
            panes={effectiveLayout.floating}
            chrome={floatingChrome}
            subscribeDragFrame={dockDrag.subscribeDragFrame}
            bindOutlet={bindOutlet}
            onFocus={(paneId) => store.focusFloating(paneId)}
            onBounds={(paneId, bounds) => store.updateFloatingBounds(paneId, bounds)}
            onMinimize={(paneId) => store.setFloatingMinimized(paneId, true)}
            onDock={(paneId) => {
              const target = effectiveLayout.floating.find((pane) => pane.paneId === paneId);
              const identityKey =
                target?.viewGroup.activeKey ?? target?.viewGroup.views[0]?.identityKey;
              if (identityKey) store.applyDockCommand({ kind: "dock-back", identityKey });
            }}
            onClose={(paneId) => {
              const target = effectiveLayout.floating.find((pane) => pane.paneId === paneId);
              const identityKey = target?.viewGroup.views.map((view) => view.identityKey) ?? [];
              if (identityKey.length > 0) closeConfirm.requestCloseViews("resources", identityKey);
            }}
            onPin={(paneId, pinned) => store.setFloatingPinned(paneId, pinned)}
          />
          {dockDrag.isDragging && !resourcesOpen && (
            <div
              data-dock="collapsed-resources-zone"
              ref={(element) => dockDrag.registerZone("resources-drop", element)}
            />
          )}
          {!activeActivityView && !freeformDocking ? (
            <div data-ex-empty-slot="">
              <T>No active conversation in this Space.</T>
            </div>
          ) : null}
        </div>
        {stageOverlay != null ? <div data-ex-stage-overlay="">{stageOverlay}</div> : null}
      </div>

      <DockGhost
        rect={navDrag.ghostRect ?? (dockDrag.dragState?.fusionSource ? null : activeGhostRect)}
        settling={!navDrag.active && !dockDrag.dragState && dockDrag.settlingGhost !== null}
        settleKey={dockDrag.settlingGhost?.id ?? 0}
        subscribeDragFrame={navDrag.active ? undefined : dockDrag.subscribeDragFrame}
      />

      {dockDrag.dragState && !moving ? (
        <DragChip
          title={dockDrag.dragState.title}
          icon={dockDrag.dragState.icon}
          pointer={dockDrag.dragState.pointer}
          subscribeDragFrame={dockDrag.subscribeDragFrame}
          snapped={dockDrag.dragState.fusionSource}
          targetKind={dockDrag.dragState.command ? (dockDrag.dragState.target?.kind ?? null) : null}
        />
      ) : null}

      {contextMenu?.revision === snapshot.revision &&
      !(
        contextMenu.source.container === "activity" &&
        contextMenu.source.anchor &&
        contextMenu.viewRef.identityKey !== anchorViewRef?.identityKey
      ) ? (
        <DockContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          resource={
            registry.get(contextMenu.viewRef.resource.kind)?.containers.includes("resources")
              ? contextMenu.viewRef.resource
              : undefined
          }
          actions={getDockMoveActions(
            contextMenu.viewRef,
            contextMenu.source,
            effectiveLayout,
            registry,
            translate,
          )}
          onSelect={(command) => closeConfirm.requestDockCommand(command, contextMenu.revision)}
          onClose={(restoreFocus) => {
            if (restoreFocus) contextMenu.trigger?.focus();
            setContextMenu(null);
          }}
        />
      ) : null}

      {closeConfirm.dialog}
      {store === defaultSpaceStore && <SpaceLayoutServerSync />}
      <SpaceStoreContext value={store}>
        <KeepAliveViewHost
          controller={keepAliveController}
          placements={placements}
          registry={registry}
          viewAvailabilityOverrides={snapshot.viewAvailabilityOverrides}
          onEnableKind={(kind: ResourceRefKind) => store.setViewKindEnabled(kind, true)}
        />
      </SpaceStoreContext>
    </div>
  );
}

function ExternalLayoutHost({
  engine,
  bindOutlet,
}: {
  readonly engine: LayoutEngine;
  readonly bindOutlet: (slot: LayoutOutletSlot, el: HTMLElement | null) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mounts external LayoutEngine instance into its host container
  useLayoutEffect(() => {
    const host = hostRef.current;
    return host ? engine.mount(host, bindOutlet) : undefined;
  }, [bindOutlet, engine]);
  return <div ref={hostRef} data-ex-outlet="external-engine" />;
}
