import { createEnvironmentSubscriptionAtomFamily } from "@exodus/client-runtime/transport/rpc";
import {
  createWorkspaceCollaborationCommands,
  subscribeSpaceLayout,
} from "@exodus/client-runtime/workspace";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { AsyncResult } from "effect/reactivity";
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

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useAtomCommand } from "~/rpc/atomHooks";
import { observeResize } from "~/ui/dom/observeResize";
import { setWorkspaceResizeActive } from "~/ui/dom/workspaceResizeSignal";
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
import { createSpaceLayoutServerPort } from "./persistence/spaceLayoutServerPort";
import { defaultSpaceStore, SpaceStoreContext, type SpaceStore } from "./spaceStore";
import type { ViewRegistry } from "./viewRegistry";

export interface SpaceWorkspaceProps {
  readonly floatingDock?: HTMLElement | null;
  readonly topIslandHost?: HTMLElement | null;
  readonly store?: SpaceStore;
  readonly layoutEngine?: LayoutEngine;
  readonly activeConversationId?: ConversationId | null | undefined;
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

function dismissResourceOverlay(store: SpaceStore) {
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

export function SpaceWorkspace({
  floatingDock,
  topIslandHost,
  store = defaultSpaceStore,
  layoutEngine,
  activeConversationId,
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
  const [stageWidthPx, setStageWidthPx] = useState<number>(0);
  const isDraggingResizeRef = useRef<boolean>(false);
  const baseSuppressLayoutRef = useRef<boolean>(false);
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
    stageWidthPx,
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
    setStageWidthPx(stageEl.clientWidth);
    return observeResize(stageEl, (entries) => {
      const entry = entries[0];
      if (entry) setStageWidthPx(entry.contentRect.width);
    });
  }, []);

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
  }, [activeEngine, store]);

  const resourcesOpen = !effectiveLayout.resources.collapsed;

  const overlay =
    resourcesOpen || effectivePresentation === "focus" ? effectivePresentation : "dock";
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
  }, [overlay, store]);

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

  const navEdge = resolveNavigationEdge(effectiveLayout.navigation);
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
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps DOM resize/suppression flags synced without re-rendering the workspace tree on resize start/end
  useLayoutEffect(() => {
    baseSuppressLayoutRef.current = baseSuppressLayout;
    const root = workspaceRef.current;
    if (!root) return;
    const active = isDraggingResizeRef.current;
    root.dataset.exResizeActive = active ? "true" : "false";
    root.dataset.exLayoutAnimationSuppressed = active || baseSuppressLayout ? "true" : "false";
  }, [baseSuppressLayout]);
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
              availableWidthPx={stageWidthPx}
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

const collaboration = createWorkspaceCollaborationCommands(connectionAtomRuntime);
const spaceLayoutSubscription = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:workspace:space-layout",
  subscribe: () => subscribeSpaceLayout(),
});

/** Uploads the local cache when the server document is empty and adopts a newer revision. */
function SpaceLayoutServerSync() {
  const environmentId = usePrimaryEnvironmentId();
  const readLayout = useAtomCommand(collaboration.readSpaceLayout, { reportFailure: false });
  const putLayout = useAtomCommand(collaboration.putSpaceLayout, { reportFailure: false });
  const commandsRef = useRef({ readLayout, putLayout });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the latest layout commands for the attached server port
  useEffect(() => {
    commandsRef.current = { readLayout, putLayout };
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- attaches the environment layout document to the default Space store
  useEffect(() => {
    if (environmentId === null) return;
    return defaultSpaceStore.attachServer(
      createSpaceLayoutServerPort({
        read: () => commandsRef.current.readLayout({ environmentId, input: {} }),
        put: (input) => commandsRef.current.putLayout({ environmentId, input }),
        subscribe: (onDocument) =>
          appAtomRegistry.subscribe(spaceLayoutSubscription({ environmentId, input: {} }), (r) => {
            if (AsyncResult.isSuccess(r)) onDocument(r.value);
          }),
      }),
    );
  }, [environmentId]);
  return null;
}
