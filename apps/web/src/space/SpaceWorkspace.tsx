import { createEnvironmentSubscriptionAtomFamily } from "@exodus/client-runtime/transport/rpc";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import {
  createWorkspaceCollaborationCommands,
  subscribeSpaceLayout,
} from "@exodus/client-runtime/workspace";
import { ConversationId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import {
  SpaceLayoutConflictError,
  type SpaceLayoutDocument,
  type SpaceLayoutPutInput,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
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

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useAtomCommand } from "~/rpc/atomHooks";
import { observeResize } from "~/ui/dom/observeResize";
import { registerExodusViewManifests } from "./exodusViewManifests";
import type { ConnectedAddableView } from "./connected-panel/ConnectedTabBar";
import { ActivityTabsBar, buildResourcePaneChrome } from "./connected-panel/ResourcePaneStrip";
import { DockContextMenu } from "./dock/DockContextMenu";
import { type DockSourceLocation, getDockMoveActions } from "./dock/dockCommands";
import { FloatingPaneHost } from "./FloatingPaneHost";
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
  resourcePanes,
  type ResourcePresentation,
  shouldUseSheetPresentation,
  type ViewRef,
} from "./spaceLayout";
import { SpaceLayoutConflictNotice } from "./SpaceLayoutConflictNotice";
import { defaultSpaceStore, type SpaceLayoutServerPort, type SpaceStore } from "./spaceStore";
import type { ViewRegistry } from "./viewRegistry";

export interface SpaceWorkspaceProps {
  readonly store?: SpaceStore;
  readonly layoutEngine?: LayoutEngine;
  readonly activeConversationId?: ConversationId | null | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly renderRailFooter?: (expanded: boolean) => ReactNode;
  readonly stageOverlay?: ReactNode;
  readonly suppressLayoutAnimation?: boolean;
  readonly compactNavigation?:
    | {
        readonly hideRail: boolean;
        readonly open: boolean;
        readonly close: () => void;
      }
    | null
    | undefined;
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
  compactNavigation = null,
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
  const anchorViewRef = getRuntimeAnchorViewRef(activeConversationId, registry);
  const retainedKeepAliveKeys = useRetainedKeepAliveKeys(snapshot, registry, anchorViewRef);
  const [stageWidthPx, setStageWidthPx] = useState<number>(0);
  const [isDraggingResize, setIsDraggingResize] = useState<boolean>(false);
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);
  const [outlets, setOutlets] = useState<ReadonlyMap<LayoutOutletSlot, HTMLElement>>(
    () => new Map(),
  );
  const outletsRef = useRef(outlets);

  const stageRef = useRef<HTMLDivElement | null>(null);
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
        store.setSplitRatio(change.splitId, change.ratio, change.revision);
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

  const bindOutlet = (
    slot: LayoutOutletSlot,
    element: HTMLElement | null,
    released?: HTMLElement | null,
  ) => {
    const previous = outletsRef.current.get(slot) ?? null;
    if (element === null && released && previous !== released) {
      if (slot !== "navigation") keepAliveController.evacuateOutlet(released);
      return;
    }
    if (previous === element) return;
    if (slot !== "navigation") {
      const leaving = element === null ? (released ?? previous) : previous;
      if (leaving) keepAliveController.evacuateOutlet(leaving);
    }
    const next = new Map(outletsRef.current);
    if (element) next.set(slot, element);
    else next.delete(slot);
    outletsRef.current = next;
    setOutlets(next);
  };

  const activeExtraView =
    effectiveLayout.activity.extras.activeKey !== null
      ? (effectiveLayout.activity.extras.views.find(
          (view) => view.identityKey === effectiveLayout.activity.extras.activeKey,
        ) ?? null)
      : null;
  const activeActivityView = activeExtraView ?? anchorViewRef;
  const panes = resourcePanes(effectiveLayout.resources);
  const placements = resolveKeepAlivePlacements({
    snapshot,
    anchorViewRef,
    activeActivityView,
    outlets,
    effectivePresentation,
    retainedKeepAliveKeys,
    onFloatView: (identityKey) => {
      store.applyDockCommand({ kind: "float-view", identityKey });
    },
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
  const paneVariant = effectivePresentation === "sheet" ? "sheet" : "connected";
  const paneChrome = new Map(
    panes.map((pane, index) => [
      pane.id,
      buildResourcePaneChrome({
        ...sharedPaneArgs,
        pane,
        paneIndex: index,
        variant: paneVariant,
      }),
    ]),
  );
  const floatingChrome = new Map(
    effectiveLayout.floating.map((pane) => {
      const view =
        pane.viewGroup.views.find((entry) => entry.identityKey === pane.viewGroup.activeKey) ??
        pane.viewGroup.views[0];
      const manifest = view ? registry.get(view.resource.kind) : undefined;
      return [
        pane.paneId,
        {
          paneId: pane.paneId,
          title: view
            ? manifest
              ? manifest.title(view.resource as never, translate)
              : view.resource.kind
            : gt("Floating view"),
          header: null,
        },
      ] as const;
    }),
  );

  const activeGhostRect =
    dockDrag.dragState?.command && dockDrag.dragState.target
      ? dockDrag.dragState.target.previewRect
      : (dockDrag.settlingGhost?.rect ?? null);

  return (
    <div
      data-ex-space-workspace=""
      data-ex-presentation={effectivePresentation}
      data-ex-compact-nav={
        compactNavigation ? (compactNavigation.hideRail ? "hidden" : "rail") : undefined
      }
      data-ex-resize-active={isDraggingResize ? "true" : "false"}
      data-ex-dock-dragging={dockDrag.isDragging ? "true" : "false"}
      data-ex-layout-animation-suppressed={suppressLayoutAnimation ? "true" : "false"}
      data-ex-layout-sync={snapshot.layoutSync}
    >
      {compactNavigation?.open ? (
        <div data-ex-navigation-scrim="" onClick={compactNavigation.close} aria-hidden="true" />
      ) : null}
      <aside
        data-ex-nav-rail=""
        data-ex-navigation-drawer={compactNavigation?.open || undefined}
        inert={compactNavigation?.hideRail === true && !compactNavigation.open}
        data-expanded={
          (expandedNavigation ?? effectiveLayout.navigation.expanded) ? "true" : "false"
        }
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
            {renderRailFooter(expandedNavigation ?? effectiveLayout.navigation.expanded)}
          </div>
        ) : null}
      </aside>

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
                  suppressLayoutAnimation={suppressLayoutAnimation}
                  onContextMenu={openContextMenu}
                />
              }
              activityDropRef={(el) => dockDrag.registerZone("activity-drop", el)}
              paneChrome={paneChrome}
              showDockZones={dockDrag.isDragging}
              registerDockZone={dockDrag.registerZone}
              onCloseSheet={() => store.setResourcesCollapsed(true)}
            />
          )}
          {dockDrag.isDragging ? (
            <div
              data-dock="float-lane"
              ref={(element) => dockDrag.registerZone("workspace-float", element)}
            />
          ) : null}
          <FloatingPaneHost
            panes={effectiveLayout.floating}
            chrome={floatingChrome}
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
              if (identityKey.length > 0) store.closeView("resources", identityKey);
            }}
            onPin={(paneId, pinned) => store.setFloatingPinned(paneId, pinned)}
          />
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

      <SpaceLayoutServerSync store={store} />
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

const collaboration = createWorkspaceCollaborationCommands(connectionAtomRuntime);

const spaceLayoutSubscription = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:workspace:space-layout",
  subscribe: () => subscribeSpaceLayout(),
});

const isSpaceLayoutConflict = Schema.is(SpaceLayoutConflictError);

function asLayoutDocument(value: SpaceLayoutDocument) {
  return {
    revision: value.revision,
    layout: value.layout,
    viewOverrides: value.viewOverrides,
  };
}

function conflictDocument(error: unknown) {
  if (isSpaceLayoutConflict(error)) return asLayoutDocument(error.latest);
  return null;
}

type ReadLayout = (value: {
  readonly environmentId: EnvironmentId;
  readonly input: Record<string, never>;
}) => Promise<AtomCommandResult<SpaceLayoutDocument, unknown>>;

type PutLayout = (value: {
  readonly environmentId: EnvironmentId;
  readonly input: SpaceLayoutPutInput;
}) => Promise<AtomCommandResult<SpaceLayoutDocument, unknown>>;

/** Uploads the local cache when the server document is empty and adopts a newer revision. */
function SpaceLayoutServerSync({ store }: { readonly store: SpaceStore }) {
  const environmentId = usePrimaryEnvironmentId();
  const readLayout = useAtomCommand(collaboration.readSpaceLayout, { reportFailure: false });
  const putLayout = useAtomCommand(collaboration.putSpaceLayout, { reportFailure: false });
  const readRef = useRef(readLayout);
  const putRef = useRef(putLayout);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the latest layout commands for the attached server port
  useEffect(() => {
    readRef.current = readLayout;
    putRef.current = putLayout;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- attaches the environment layout document to the default Space store
  useEffect(() => {
    if (store !== defaultSpaceStore || environmentId === null) return;
    const read: ReadLayout = (value) => readRef.current(value);
    const put: PutLayout = (value) => putRef.current(value);
    return store.attachServer(createServerPort(environmentId, read, put));
  }, [environmentId, store]);

  return null;
}

function createServerPort(
  environmentId: EnvironmentId,
  readLayout: ReadLayout,
  putLayout: PutLayout,
): SpaceLayoutServerPort {
  return {
    read: async () => {
      const result = await readLayout({ environmentId, input: {} });
      return AsyncResult.isSuccess(result)
        ? asLayoutDocument(result.value)
        : { revision: 0, layout: {}, viewOverrides: {} };
    },
    subscribe: (onDocument) => {
      const atom = spaceLayoutSubscription({ environmentId, input: {} });
      return appAtomRegistry.subscribe(atom, (result) => {
        if (AsyncResult.isSuccess(result)) onDocument(asLayoutDocument(result.value));
      });
    },
    put: async (input) => {
      const result = await putLayout({
        environmentId,
        input: {
          expectedRevision: input.expectedRevision,
          layout: { ...input.layout },
          viewOverrides: { ...input.viewOverrides },
        },
      });
      if (AsyncResult.isSuccess(result))
        return { status: "ok", document: asLayoutDocument(result.value) };
      if (AsyncResult.isFailure(result)) {
        const latest = conflictDocument(Cause.squash(result.cause));
        if (latest) return { status: "conflict", latest };
      }
      return { status: "unavailable" };
    },
  };
}
