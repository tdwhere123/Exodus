import { ConversationId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT, useMessages } from "gt-react";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { registerExodusViewManifests } from "./exodusViewManifests";
import type { ConnectedAddableView } from "./connected-panel/ConnectedTabBar";
import { ActivityTabsBar, buildResourcePaneChrome } from "./connected-panel/ResourcePaneStrip";
import { DockContextMenu } from "./dock/DockContextMenu";
import { type DockSourceLocation, getDockMoveActions } from "./dock/dockCommands";
import { DockGhost } from "./dock/DockGhost";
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
  getActiveResourceView,
  type LayoutEngine,
  type LayoutFrame,
  type LayoutOutletSlot,
  type ResourcePresentation,
  shouldUseSheetPresentation,
  type ViewRef,
} from "./spaceLayout";
import { defaultSpaceStore, type SpaceStore } from "./spaceStore";
import type { ViewRegistry } from "./viewRegistry";

export interface SpaceWorkspaceProps {
  readonly store?: SpaceStore;
  readonly layoutEngine?: LayoutEngine;
  readonly activeConversationId?: ConversationId | null | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly renderRailFooter?: (expanded: boolean) => ReactNode;
  readonly stageOverlay?: ReactNode;
  readonly suppressLayoutAnimation?: boolean;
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
const anchorViewRefCache = new Map<string, ViewRef>();

function getRuntimeAnchorViewRef(
  conversationId: ConversationId | null | undefined,
  registry: ViewRegistry,
): ViewRef | null {
  if (conversationId === null || !registry.get("conversation")) return null;
  const resolvedId = conversationId ?? DEFAULT_ANCHOR_CONVERSATION_ID;
  const cached = anchorViewRefCache.get(resolvedId);
  if (cached) return cached;
  const created = createViewRef({
    kind: "conversation",
    conversationId: resolvedId,
    presentation: "timeline",
  });
  anchorViewRefCache.set(resolvedId, created);
  return created;
}

export function SpaceWorkspace({
  store = defaultSpaceStore,
  layoutEngine,
  activeConversationId,
  addableViews,
  renderRailFooter,
  stageOverlay,
  suppressLayoutAnimation: externalSuppressLayoutAnimation = false,
  onPresentationChange,
}: SpaceWorkspaceProps) {
  const gt = useGT();
  const translate = useMessages();
  const idBase = useId();
  if (store === defaultSpaceStore) {
    registerExodusViewManifests(store);
  }
  const registry = store.registry;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const anchorViewRef = getRuntimeAnchorViewRef(activeConversationId, registry);
  const retainedKeepAliveKeys = useRetainedKeepAliveKeys(snapshot, registry, anchorViewRef);
  const [stageWidthPx, setStageWidthPx] = useState<number>(0);
  const [isDraggingResize, setIsDraggingResize] = useState<boolean>(false);
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);
  const [outlets, setOutlets] = useState<Record<LayoutOutletSlot, HTMLElement | null>>({
    navigation: null,
    activity: null,
    resources: null,
    "resources-pane-1": null,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const outletsRef = useRef<Record<LayoutOutletSlot, HTMLElement | null>>({
    navigation: null,
    activity: null,
    resources: null,
    "resources-pane-1": null,
  });
  const [keepAliveController] = useState(() => createKeepAliveController());
  const [internalEngine] = useState(() =>
    createPanelsLayoutEngineInstance(snapshot.effectiveLayout),
  );
  const activeEngine = layoutEngine ?? internalEngine;
  const effectiveLayout = snapshot.effectiveLayout;
  const dockDrag = useDockDrag({
    layout: effectiveLayout,
    revision: snapshot.revision,
    registry,
    onCommit: store.applyDockCommand,
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- derives the responsive presentation from the workspace body's measured width
  useLayoutEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    setStageWidthPx(stageEl.getBoundingClientRect().width);
    return observeResize(stageEl, (entries) => {
      const entry = entries[0];
      if (entry) setStageWidthPx(entry.contentRect.width);
    });
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to LayoutEngine resize, width-commit, and split-commit events
  useEffect(() => {
    return activeEngine.onChange((change) => {
      if (change.kind === "resize") setIsDraggingResize(change.active);
      else if (change.kind === "user-commit") {
        store.commitResourcesWidth(change.revision, change.preferredWidthPx);
      } else if (change.kind === "split-commit") {
        store.setResourcesSplitRatio(change.splitRatio, change.revision);
      }
    });
  }, [activeEngine, store]);

  const resourcesOpen = !effectiveLayout.resources.collapsed;
  const effectivePresentation: ResourcePresentation =
    snapshot.effectivePresentation !== "dock"
      ? snapshot.effectivePresentation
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
    const previous = outletsRef.current[slot];
    if (previous === element) return;
    if (slot !== "navigation") keepAliveController.evacuateOutlet(previous);
    outletsRef.current = { ...outletsRef.current, [slot]: element };
    setOutlets((prev) => (prev[slot] === element ? prev : { ...prev, [slot]: element }));
  };

  const activeExtraView =
    effectiveLayout.activity.extras.activeKey !== null
      ? (effectiveLayout.activity.extras.views.find(
          (view) => view.identityKey === effectiveLayout.activity.extras.activeKey,
        ) ?? null)
      : null;
  const activeActivityView = activeExtraView ?? anchorViewRef;
  const pane0 = effectiveLayout.resources.panes[0];
  const pane1 = effectiveLayout.resources.panes[1] ?? null;
  const placements = resolveKeepAlivePlacements({
    snapshot,
    anchorViewRef,
    activeActivityView,
    outlets,
    effectivePresentation,
    retainedKeepAliveKeys,
  });

  const suppressLayoutAnimation =
    externalSuppressLayoutAnimation || isDraggingResize || dockDrag.isDragging;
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

  const sharedPaneArgs = {
    idBase,
    presentation: effectivePresentation,
    activePane0View: getActiveResourceView(effectiveLayout.resources, 0),
    registry,
    store,
    dockDrag,
    suppressLayoutAnimation,
    addableViews,
    gt,
    translate,
    onContextMenu: openContextMenu,
  };
  const dockedPane0 = buildResourcePaneChrome({
    ...sharedPaneArgs,
    pane: pane0,
    paneIndex: 0,
    variant: "connected",
  });
  const dockedPane1 = pane1
    ? buildResourcePaneChrome({
        ...sharedPaneArgs,
        pane: pane1,
        paneIndex: 1,
        variant: "connected",
      })
    : null;
  const sheetPane0 = buildResourcePaneChrome({
    ...sharedPaneArgs,
    pane: pane0,
    paneIndex: 0,
    variant: "sheet",
  });
  const sheetPane1 =
    pane1 && effectivePresentation === "sheet"
      ? buildResourcePaneChrome({
          ...sharedPaneArgs,
          pane: pane1,
          paneIndex: 1,
          variant: "sheet",
        })
      : null;

  const activeGhostRect =
    dockDrag.dragState?.command && dockDrag.dragState.target
      ? dockDrag.dragState.target.previewRect
      : (dockDrag.settlingGhost?.rect ?? null);

  return (
    <div
      data-ex-space-workspace=""
      data-ex-presentation={effectivePresentation}
      data-ex-resize-active={isDraggingResize ? "true" : "false"}
      data-ex-dock-dragging={dockDrag.isDragging ? "true" : "false"}
      data-ex-layout-animation-suppressed={suppressLayoutAnimation ? "true" : "false"}
    >
      <aside
        data-ex-nav-rail=""
        data-expanded={effectiveLayout.navigation.expanded ? "true" : "false"}
        aria-label={gt("Navigation")}
      >
        <div data-ex-nav-rail-body="">
          <div data-ex-outlet="navigation" ref={(el) => bindOutlet("navigation", el)} />
          {!effectiveLayout.navigation.view ? (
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
        <div data-ex-workspace-stage-content="" inert={stageOverlay != null}>
          {layoutEngine ? (
            <ExternalLayoutHost engine={layoutEngine} bindOutlet={bindOutlet} />
          ) : (
            <PanelsLayoutSurface
              engine={internalEngine}
              frame={frame}
              availableWidthPx={stageWidthPx}
              bindOutlet={bindOutlet}
              tabPanelIdBase={idBase}
              activityHeader={
                <ActivityTabsBar
                  idBase={idBase}
                  anchorViewRef={anchorViewRef}
                  extraViews={effectiveLayout.activity.extras.views}
                  activeExtraKey={activeExtraView?.identityKey ?? null}
                  registry={registry}
                  store={store}
                  dockDrag={dockDrag}
                  addableViews={!resourcesOpen ? addableViews : undefined}
                  suppressLayoutAnimation={suppressLayoutAnimation}
                  onContextMenu={openContextMenu}
                />
              }
              activityDropRef={(el) => dockDrag.registerZone("activity-drop", el)}
              resourcesHeader={dockedPane0.header}
              resourcesPane0Subheader={dockedPane0.subheader}
              resourcesPane1Header={dockedPane1?.header}
              resourcesPane1Subheader={dockedPane1?.subheader}
              resourcesOverlay={
                dockDrag.isDragging ? (
                  <>
                    <div
                      data-dock="split-zone"
                      data-side="end"
                      ref={(el) => dockDrag.registerZone("resources-split-end", el)}
                    />
                    <div
                      data-dock="split-zone"
                      data-side="bottom"
                      ref={(el) => dockDrag.registerZone("resources-split-bottom", el)}
                    />
                  </>
                ) : null
              }
              sheetHeader={sheetPane0.header}
              sheetSubheader={sheetPane0.subheader}
              sheetPane1Header={sheetPane1?.header}
              sheetPane1Subheader={sheetPane1?.subheader}
              focusHeader={dockedPane0.header}
              focusSubheader={dockedPane0.subheader}
              onCloseSheet={() => store.setResourcesCollapsed(true)}
            />
          )}
          {dockDrag.isDragging && !resourcesOpen && (
            <div
              data-dock="collapsed-resources-zone"
              ref={(element) => dockDrag.registerZone("resources-drop", element)}
            />
          )}
          {!activeActivityView ? (
            <div data-ex-empty-slot="">
              <T>No active conversation in this Space.</T>
            </div>
          ) : null}
        </div>
        {stageOverlay != null ? <div data-ex-stage-overlay="">{stageOverlay}</div> : null}
      </div>

      <DockGhost
        rect={activeGhostRect}
        settling={!dockDrag.dragState && dockDrag.settlingGhost !== null}
        settleKey={dockDrag.settlingGhost?.id ?? 0}
      />

      {dockDrag.dragState ? (
        <DragChip
          title={dockDrag.dragState.title}
          icon={dockDrag.dragState.icon}
          pointer={dockDrag.dragState.pointer}
          targetKind={dockDrag.dragState.command ? (dockDrag.dragState.target?.kind ?? null) : null}
        />
      ) : null}

      {contextMenu?.revision === snapshot.revision ? (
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
          onSelect={(command) => store.applyDockCommand(command, contextMenu.revision)}
          onClose={(restoreFocus) => {
            if (restoreFocus) contextMenu.trigger?.focus();
            setContextMenu(null);
          }}
        />
      ) : null}

      <KeepAliveViewHost
        controller={keepAliveController}
        placements={placements}
        registry={registry}
        viewAvailabilityOverrides={snapshot.viewAvailabilityOverrides}
        onEnableKind={(kind: ResourceRefKind) => store.setViewKindEnabled(kind, true)}
      />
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
    if (!host) return;
    return engine.mount(host, bindOutlet);
  }, [bindOutlet, engine]);

  return <div ref={hostRef} data-ex-outlet="external-engine" />;
}
