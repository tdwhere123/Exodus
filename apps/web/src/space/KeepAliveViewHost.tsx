import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { T } from "gt-react";
import {
  type ComponentType,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { observeResize } from "~/ui/dom/observeResize";
import { WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Button } from "~/ui/primitives/button";
import { GenericResourceCard } from "./GenericResourceCard";
import {
  collectFloatingViews,
  floatingOutletSlot,
  getActivePaneView,
  getSelectedGroupView,
  resourceOutletSlot,
  resourcePanes,
  type LayoutOutletSlot,
  type PaneNode,
  type ResourcePresentation,
  type ViewRef,
} from "./spaceLayout";
import type { SpaceStoreSnapshot } from "./spaceStore";
import {
  isViewEnabled,
  type ContainerKind,
  type ViewProps,
  type ViewRegistry,
} from "./viewRegistry";

function collectAllKnownViews(
  snapshot: SpaceStoreSnapshot,
  anchorViewRef: ViewRef | null,
  effectivePanes: readonly PaneNode[],
): Map<string, ViewRef> {
  const known = new Map<string, ViewRef>();
  if (anchorViewRef) known.set(anchorViewRef.identityKey, anchorViewRef);
  const register = (layout: SpaceStoreSnapshot["effectiveLayout"]) => {
    if (layout.navigation.view)
      known.set(layout.navigation.view.identityKey, layout.navigation.view);
    for (const view of layout.activity.extras.views) known.set(view.identityKey, view);
    const panes =
      layout.resources === snapshot.effectiveLayout.resources
        ? effectivePanes
        : resourcePanes(layout.resources);
    for (const pane of panes) {
      for (const view of pane.views) known.set(view.identityKey, view);
    }
    for (const pane of layout.floating) {
      for (const view of pane.viewGroup.views) known.set(view.identityKey, view);
    }
  };
  for (const space of snapshot.spaces) register(space.saved);
  for (const stack of snapshot.temporaryStacksBySpaceId.values()) {
    for (const entry of stack) register(entry.layout);
  }
  return known;
}

function computeNextRetainedKeys(
  previous: ReadonlySet<string>,
  snapshot: SpaceStoreSnapshot,
  registry: ViewRegistry,
  anchorViewRef: ViewRef | null,
): ReadonlySet<string> {
  const layout = snapshot.effectiveLayout;
  const panes = resourcePanes(layout.resources);
  const known = collectAllKnownViews(snapshot, anchorViewRef, panes);
  const activeRefs: ViewRef[] = [];
  if (layout.navigation.view) activeRefs.push(layout.navigation.view);
  if (anchorViewRef) activeRefs.push(anchorViewRef);
  const activeExtra = getSelectedGroupView(layout.activity.extras);
  if (activeExtra) activeRefs.push(activeExtra);
  for (const pane of panes) {
    const activeResource = getActivePaneView(pane);
    if (activeResource) activeRefs.push(activeResource);
  }
  for (const view of collectFloatingViews(layout)) activeRefs.push(view);

  let changed = false;
  const next = new Set<string>();
  for (const key of previous) {
    if (known.has(key)) next.add(key);
    else changed = true;
  }
  for (const ref of activeRefs) {
    if (registry.get(ref.resource.kind)?.keepAlive && !next.has(ref.identityKey)) {
      next.add(ref.identityKey);
      changed = true;
    }
  }
  return changed ? next : previous;
}

export function useRetainedKeepAliveKeys(
  snapshot: SpaceStoreSnapshot,
  registry: ViewRegistry,
  anchor: ViewRef | null,
) {
  const [retained, setRetained] = useState(() => ({
    snapshot,
    registry,
    anchor,
    keys: computeNextRetainedKeys(new Set(), snapshot, registry, anchor),
  }));
  if (
    retained.snapshot === snapshot &&
    retained.anchor === anchor &&
    retained.registry === registry
  ) {
    return retained.keys;
  }
  const keys = computeNextRetainedKeys(retained.keys, snapshot, registry, anchor);
  setRetained({ snapshot, registry, anchor, keys });
  return keys;
}

export function resolveKeepAlivePlacements({
  snapshot,
  anchorViewRef,
  activeActivityView,
  outlets,
  effectivePresentation,
  retainedKeepAliveKeys,
  onFloatView,
}: {
  readonly snapshot: SpaceStoreSnapshot;
  readonly anchorViewRef: ViewRef | null;
  readonly activeActivityView: ViewRef | null;
  readonly outlets: ReadonlyMap<LayoutOutletSlot, HTMLElement | null>;
  readonly effectivePresentation: ResourcePresentation;
  readonly retainedKeepAliveKeys: ReadonlySet<string>;
  readonly onFloatView?: ((identityKey: string) => void) | undefined;
}): KeepAlivePlacement[] {
  const layout = snapshot.effectiveLayout;
  const navView = layout.navigation.view;
  const panes = resourcePanes(layout.resources);
  const focusPaneIndex = Math.max(
    0,
    panes.findIndex((pane) => pane.views.length > 0),
  );
  const floatingKeys = new Set<string>();
  for (const pane of layout.floating) {
    for (const view of pane.viewGroup.views) floatingKeys.add(view.identityKey);
  }
  const isActivityVisible = effectivePresentation !== "focus";
  const isResourcesVisible = effectivePresentation === "focus" || !layout.resources.collapsed;
  const resourcesContainer: ContainerKind =
    effectivePresentation === "focus"
      ? "focus"
      : effectivePresentation === "sheet"
        ? "sheet"
        : "resources";

  const activeByKey = new Map<string, KeepAlivePlacement>();
  const setIfVisible = (
    viewRef: ViewRef | null,
    outlet: HTMLElement | null,
    container: ContainerKind,
    visible: boolean,
    closingDock = false,
  ) => {
    if (!viewRef) return;
    if (visible || !activeByKey.get(viewRef.identityKey)?.visible) {
      const floating = floatingKeys.has(viewRef.identityKey);
      activeByKey.set(viewRef.identityKey, {
        viewRef,
        outlet: visible ? outlet : null,
        ...(closingDock && outlet ? { closingDockOutlet: outlet } : {}),
        container,
        visible,
        ...(!floating && onFloatView && container !== "navigation"
          ? { onFloat: () => onFloatView(viewRef.identityKey) }
          : {}),
      });
    }
  };

  setIfVisible(navView, outlets.get("navigation") ?? null, "navigation", true);
  setIfVisible(activeActivityView, outlets.get("activity") ?? null, "activity", isActivityVisible);
  for (let index = 0; index < panes.length; index += 1) {
    const pane = panes[index]!;
    const visible =
      isResourcesVisible && (effectivePresentation !== "focus" || index === focusPaneIndex);
    setIfVisible(
      getActivePaneView(pane),
      outlets.get(resourceOutletSlot(index, pane.id)) ?? null,
      resourcesContainer,
      visible,
      effectivePresentation === "dock" && !isResourcesVisible,
    );
  }
  for (const pane of layout.floating) {
    const active = getActivePaneView(pane.viewGroup);
    setIfVisible(
      active,
      pane.minimized ? null : (outlets.get(floatingOutletSlot(pane.paneId)) ?? null),
      "resources",
      !pane.minimized,
    );
  }

  const allKnown = collectAllKnownViews(snapshot, anchorViewRef, panes);
  const resourceKeys = new Set(floatingKeys);
  for (const pane of panes) {
    for (const view of pane.views) resourceKeys.add(view.identityKey);
  }
  const placements = [...activeByKey.values()];
  for (const identityKey of retainedKeepAliveKeys) {
    if (activeByKey.has(identityKey)) continue;
    const viewRef = allKnown.get(identityKey);
    if (!viewRef) continue;
    placements.push({
      viewRef,
      outlet: null,
      container: resourceKeys.has(identityKey) ? resourcesContainer : "activity",
      visible: false,
    });
  }
  return placements;
}

export interface KeepAlivePlacement {
  readonly viewRef: ViewRef;
  readonly outlet: HTMLElement | null;
  readonly closingDockOutlet?: HTMLElement;
  readonly container: ContainerKind;
  readonly visible: boolean;
  readonly onFloat?: () => void;
}

export interface KeepAliveController {
  readonly setParkingHost: (el: HTMLDivElement | null) => void;
  readonly registerPortal: (identityKey: string, portalEl: HTMLDivElement) => void;
  readonly unregisterPortal: (identityKey: string) => void;
  readonly moveToOutlet: (identityKey: string, outlet: HTMLElement | null) => void;
  readonly evacuateOutlet: (outlet: HTMLElement | null) => void;
}

interface SavedScrollPosition {
  readonly element: HTMLElement;
  readonly top: number;
  readonly left: number;
}

interface PortalRecord {
  readonly portalElement: HTMLDivElement;
  readonly liveScrolls: Map<HTMLElement, { top: number; left: number }>;
  readonly detachScrollListener: () => void;
  savedScrolls: SavedScrollPosition[];
  restoreCleanup: (() => void) | null;
  hasActiveScrollBaseline: boolean;
}

const NON_SCROLLABLE_TAGS = new Set([
  "SPAN",
  "A",
  "EM",
  "STRONG",
  "B",
  "I",
  "SMALL",
  "TIME",
  "BR",
  "HR",
  "IMG",
  "PICTURE",
  "SOURCE",
  "BUTTON",
  "LABEL",
  "WBR",
]);

function isElementMeasurable(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

// Moving a portal subtree resets descendant scroll offsets to (0, 0), so only non-zero
// scroll offsets require capture/restoration; skip SVG subtrees and inline leaf tags.
function collectScrollPositions(portalElement: HTMLDivElement): SavedScrollPosition[] {
  const positions: SavedScrollPosition[] = [];
  if (portalElement.scrollTop !== 0 || portalElement.scrollLeft !== 0) {
    positions.push({
      element: portalElement,
      top: portalElement.scrollTop,
      left: portalElement.scrollLeft,
    });
  }
  const walker = document.createTreeWalker(portalElement, NodeFilter.SHOW_ELEMENT, (node) =>
    node instanceof SVGElement ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  let current = walker.nextNode();
  while (current !== null) {
    if (current instanceof HTMLElement && !NON_SCROLLABLE_TAGS.has(current.tagName)) {
      const top = current.scrollTop;
      const left = current.scrollLeft;
      if (top !== 0 || left !== 0) {
        positions.push({ element: current, top, left });
      }
    }
    current = walker.nextNode();
  }
  return positions;
}

function applyScrollPositions(positions: readonly SavedScrollPosition[]) {
  for (const item of positions) {
    if (!item.element.isConnected) continue;
    item.element.scrollTop = item.top;
    item.element.scrollLeft = item.left;
  }
}

export function createKeepAliveController(): KeepAliveController {
  let parkingHost: HTMLDivElement | null = null;
  const records = new Map<string, PortalRecord>();

  const pruneDetachedLiveScrolls = (record: PortalRecord) => {
    for (const element of record.liveScrolls.keys()) {
      if (!record.portalElement.contains(element)) {
        record.liveScrolls.delete(element);
      }
    }
  };

  const captureFromVisible = (record: PortalRecord) => {
    const parent = record.portalElement.parentElement;
    if (!parent || parent === parkingHost) {
      return;
    }
    if (!isElementMeasurable(parent)) {
      pruneDetachedLiveScrolls(record);
      if (record.hasActiveScrollBaseline) {
        record.savedScrolls = [...record.liveScrolls.entries()].map(([element, offset]) => ({
          element,
          top: offset.top,
          left: offset.left,
        }));
        record.hasActiveScrollBaseline = false;
      }
      return;
    }
    const collected = collectScrollPositions(record.portalElement);
    record.savedScrolls = collected;
    record.liveScrolls.clear();
    for (const item of collected) {
      record.liveScrolls.set(item.element, { top: item.top, left: item.left });
    }
    record.hasActiveScrollBaseline = false;
  };

  const finalizeMeasurableOutletRestore = (record: PortalRecord) => {
    if (record.savedScrolls.length > 0) {
      applyScrollPositions(record.savedScrolls);
      record.liveScrolls.clear();
      for (const item of record.savedScrolls) {
        if (record.portalElement.contains(item.element)) {
          record.liveScrolls.set(item.element, { top: item.top, left: item.left });
        }
      }
      record.savedScrolls = [];
    }
    record.hasActiveScrollBaseline = true;
  };

  const restoreWhenMeasurable = (record: PortalRecord, outlet: HTMLElement) => {
    if (record.restoreCleanup) {
      record.restoreCleanup();
      record.restoreCleanup = null;
    }

    if (isElementMeasurable(outlet)) {
      finalizeMeasurableOutletRestore(record);
      return;
    }

    record.hasActiveScrollBaseline = false;
    const unobserve = observeResize(outlet, () => {
      if (!isElementMeasurable(outlet)) return;
      finalizeMeasurableOutletRestore(record);
      unobserve();
      record.restoreCleanup = null;
    });
    record.restoreCleanup = unobserve;
  };

  const moveRecordTo = (record: PortalRecord, target: HTMLElement | null) => {
    const destination = target ?? parkingHost;
    if (!destination) return;
    if (record.portalElement.parentElement === destination) return;
    captureFromVisible(record);
    destination.append(record.portalElement);
    if (target) {
      restoreWhenMeasurable(record, target);
    } else if (record.restoreCleanup) {
      record.restoreCleanup();
      record.restoreCleanup = null;
    }
  };

  return {
    setParkingHost: (el) => {
      parkingHost = el;
      if (el) {
        el.inert = true;
      }
    },
    registerPortal: (identityKey, portalEl) => {
      if (!records.has(identityKey)) {
        const liveScrolls = new Map<HTMLElement, { top: number; left: number }>();
        let recordRef: PortalRecord | null = null;
        const onScroll = (event: Event) => {
          const parent = portalEl.parentElement;
          if (!parent || parent === parkingHost) return;
          const target = event.target;
          if (!(target instanceof HTMLElement)) return;
          const top = target.scrollTop;
          const left = target.scrollLeft;
          if (top === 0 && left === 0) {
            if (!liveScrolls.has(target)) return;
            if (!isElementMeasurable(parent)) return;
            liveScrolls.delete(target);
          } else {
            if (recordRef) recordRef.hasActiveScrollBaseline = true;
            if (liveScrolls.size >= 32 && recordRef) {
              pruneDetachedLiveScrolls(recordRef);
            }
            liveScrolls.set(target, { top, left });
          }
        };
        portalEl.addEventListener("scroll", onScroll, { capture: true, passive: true });
        recordRef = {
          portalElement: portalEl,
          liveScrolls,
          detachScrollListener: () =>
            portalEl.removeEventListener("scroll", onScroll, { capture: true }),
          savedScrolls: [],
          restoreCleanup: null,
          hasActiveScrollBaseline: false,
        };
        records.set(identityKey, recordRef);
      }
    },
    unregisterPortal: (identityKey) => {
      const record = records.get(identityKey);
      if (!record) return;
      record.detachScrollListener();
      record.liveScrolls.clear();
      if (record.restoreCleanup) {
        record.restoreCleanup();
      }
      record.portalElement.remove();
      records.delete(identityKey);
    },
    moveToOutlet: (identityKey, outlet) => {
      const record = records.get(identityKey);
      if (!record) return;
      moveRecordTo(record, outlet);
    },
    evacuateOutlet: (outlet) => {
      if (!outlet || !parkingHost) return;
      for (const record of records.values()) {
        if (record.portalElement.parentElement === outlet) {
          moveRecordTo(record, null);
        }
      }
    },
  };
}

interface ViewSlotRendererProps {
  readonly viewRef: ViewRef;
  readonly container: ContainerKind;
  readonly visible: boolean;
  readonly onFloat?: (() => void) | undefined;
  readonly registry: ViewRegistry;
}

function ViewSlotContent({
  viewRef,
  registry,
  availabilityOverride,
  onEnableKind,
  ...placement
}: ViewSlotRendererProps & {
  readonly availabilityOverride: boolean | undefined;
  readonly onEnableKind: (kind: ResourceRefKind) => void;
}) {
  const kind = viewRef.resource.kind;
  const manifest = registry.get(kind);

  if (!manifest) {
    return <GenericResourceCard resource={viewRef.resource} reason="unimplemented" />;
  }

  if (!isViewEnabled(manifest, availabilityOverride)) {
    return (
      <GenericResourceCard
        resource={viewRef.resource}
        manifest={manifest}
        reason="disabled"
        onEnable={() => onEnableKind(kind)}
      />
    );
  }

  return <EnabledViewLoader viewRef={viewRef} registry={registry} {...placement} />;
}

function EnabledViewLoader({
  viewRef,
  container,
  visible,
  onFloat,
  registry,
}: ViewSlotRendererProps) {
  const kind = viewRef.resource.kind;
  const loadRecord = useSyncExternalStore(
    registry.subscribe,
    () => registry.getLoadState(kind),
    () => registry.getLoadState(kind),
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- starts lazy loading for a mounted enabled view
  useEffect(() => {
    if (loadRecord.status === "idle") void registry.loadView(kind);
  }, [kind, loadRecord.status, registry]);

  if (loadRecord.status === "error") {
    return (
      <div data-ex-empty-slot="" role="alert">
        <WarningCircle size={20} weight="regular" aria-hidden="true" />
        <span>
          <T>Could not load this view.</T>
        </span>
        <Button variant="secondary" size="sm" onClick={() => void registry.loadView(kind)}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }

  if (loadRecord.status !== "ready" || !loadRecord.component) {
    return (
      <div data-ex-empty-slot="" role="status">
        <Spinner size="md" tone="muted" aria-hidden="true" />
        <span>
          <T>Loading view…</T>
        </span>
      </div>
    );
  }

  const LoadedComponent = loadRecord.component as ComponentType<ViewProps>;
  return (
    <LoadedComponent
      resource={viewRef.resource}
      container={container}
      visible={visible}
      {...(onFloat ? { onFloat } : {})}
    />
  );
}

interface KeepAlivePortalEntryProps {
  readonly placement: KeepAlivePlacement;
  readonly controller: KeepAliveController;
  readonly registry: ViewRegistry;
  readonly availabilityOverride: boolean | undefined;
  readonly onEnableKind: (kind: ResourceRefKind) => void;
}

function KeepAlivePortalEntry({
  placement,
  controller,
  registry,
  availabilityOverride,
  onEnableKind,
}: KeepAlivePortalEntryProps) {
  const { viewRef, outlet, container, visible, onFloat } = placement;
  const [portalEl] = useState<HTMLDivElement | null>(() => {
    if (typeof document === "undefined") return null;
    const element = document.createElement("div");
    element.dataset.exKeepalivePortal = "";
    element.dataset.exViewIdentity = viewRef.identityKey;
    return element;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- registers and tears down the DOM portal node lifecycle for keep-alive views
  useLayoutEffect(() => {
    if (portalEl === null) return;
    controller.registerPortal(viewRef.identityKey, portalEl);
    return () => {
      controller.unregisterPortal(viewRef.identityKey);
    };
  }, [controller, portalEl, viewRef.identityKey]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- moves the stable portal DOM node between outlets and inert parking while preserving scroll
  useLayoutEffect(() => {
    if (portalEl === null) return;
    // Paint only an already attached view through its inert dock exit. Never
    // move an inactive view into a dock, nor defer parking for sheets or focus.
    const closing = placement.closingDockOutlet;
    const keepPainted =
      closing?.isConnected &&
      portalEl.parentElement === closing &&
      closing.closest("[data-ex-dock-exiting][inert]");
    const targetOutlet = outlet?.isConnected ? outlet : keepPainted ? closing : null;
    controller.moveToOutlet(viewRef.identityKey, targetOutlet);
  });

  if (portalEl === null) {
    return null;
  }

  return createPortal(
    <ViewSlotContent
      viewRef={viewRef}
      container={container}
      visible={visible}
      {...(onFloat ? { onFloat } : {})}
      registry={registry}
      availabilityOverride={availabilityOverride}
      onEnableKind={onEnableKind}
    />,
    portalEl,
  );
}

export interface KeepAliveViewHostProps {
  readonly controller: KeepAliveController;
  readonly placements: readonly KeepAlivePlacement[];
  readonly registry: ViewRegistry;
  readonly viewAvailabilityOverrides: Readonly<Partial<Record<ResourceRefKind, boolean>>>;
  readonly onEnableKind: (kind: ResourceRefKind) => void;
}

export function KeepAliveViewHost({
  controller,
  placements,
  registry,
  viewAvailabilityOverrides,
  onEnableKind,
}: KeepAliveViewHostProps) {
  return (
    <>
      <div
        ref={(el) => controller.setParkingHost(el)}
        data-ex-keepalive-parking=""
        aria-hidden="true"
      />
      {placements.map((placement) => (
        <KeepAlivePortalEntry
          key={placement.viewRef.identityKey}
          placement={placement}
          controller={controller}
          registry={registry}
          availabilityOverride={viewAvailabilityOverrides[placement.viewRef.resource.kind]}
          onEnableKind={onEnableKind}
        />
      ))}
    </>
  );
}
