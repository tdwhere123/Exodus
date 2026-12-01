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
import { CircleNotch, WarningCircle } from "~/ui/icons";
import { GenericResourceCard } from "./GenericResourceCard";
import {
  collectResourcesViews,
  getActiveResourceView,
  type LayoutOutletSlot,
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
): Map<string, ViewRef> {
  const known = new Map<string, ViewRef>();
  if (anchorViewRef) known.set(anchorViewRef.identityKey, anchorViewRef);
  const register = (layout: SpaceStoreSnapshot["effectiveLayout"]) => {
    if (layout.navigation.view)
      known.set(layout.navigation.view.identityKey, layout.navigation.view);
    for (const view of layout.activity.extras.views) known.set(view.identityKey, view);
    for (const pane of layout.resources.panes) {
      for (const view of pane.views) known.set(view.identityKey, view);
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
  const known = collectAllKnownViews(snapshot, anchorViewRef);
  const layout = snapshot.effectiveLayout;
  const activeRefs: ViewRef[] = [];
  if (layout.navigation.view) activeRefs.push(layout.navigation.view);
  if (anchorViewRef) activeRefs.push(anchorViewRef);
  const activeExtra = layout.activity.extras.views.find(
    (view) => view.identityKey === layout.activity.extras.activeKey,
  );
  if (activeExtra) activeRefs.push(activeExtra);
  for (let index = 0; index < layout.resources.panes.length; index += 1) {
    const activeResource = getActiveResourceView(layout.resources, index as 0 | 1);
    if (activeResource) activeRefs.push(activeResource);
  }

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
}: {
  readonly snapshot: SpaceStoreSnapshot;
  readonly anchorViewRef: ViewRef | null;
  readonly activeActivityView: ViewRef | null;
  readonly outlets: Readonly<Record<LayoutOutletSlot, HTMLElement | null>>;
  readonly effectivePresentation: ResourcePresentation;
  readonly retainedKeepAliveKeys: ReadonlySet<string>;
}): KeepAlivePlacement[] {
  const layout = snapshot.effectiveLayout;
  const navView = layout.navigation.view;
  const activePane0 = getActiveResourceView(layout.resources, 0);
  const activePane1 = layout.resources.panes[1] ? getActiveResourceView(layout.resources, 1) : null;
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
  ) => {
    if (!viewRef) return;
    if (visible || !activeByKey.get(viewRef.identityKey)?.visible) {
      activeByKey.set(viewRef.identityKey, {
        viewRef,
        outlet: visible ? outlet : null,
        container,
        visible,
      });
    }
  };

  setIfVisible(navView, outlets.navigation, "navigation", true);
  setIfVisible(activeActivityView, outlets.activity, "activity", isActivityVisible);
  setIfVisible(activePane0, outlets.resources, resourcesContainer, isResourcesVisible);
  if (effectivePresentation !== "focus") {
    setIfVisible(activePane1, outlets["resources-pane-1"], resourcesContainer, isResourcesVisible);
  }

  const allKnown = collectAllKnownViews(snapshot, anchorViewRef);
  const resourceKeys = new Set(
    collectResourcesViews(layout.resources).map((view) => view.identityKey),
  );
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
  readonly container: ContainerKind;
  readonly visible: boolean;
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
  savedScrolls: SavedScrollPosition[];
  restoreCleanup: (() => void) | null;
}

function isElementMeasurable(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function collectScrollPositions(portalElement: HTMLDivElement): SavedScrollPosition[] {
  const positions: SavedScrollPosition[] = [];
  const inspect = (node: HTMLElement) => {
    const canScrollY = node.scrollHeight > node.clientHeight || node.scrollTop !== 0;
    const canScrollX = node.scrollWidth > node.clientWidth || node.scrollLeft !== 0;
    if (canScrollY || canScrollX) {
      positions.push({ element: node, top: node.scrollTop, left: node.scrollLeft });
    }
  };
  inspect(portalElement);
  for (const child of portalElement.querySelectorAll("*")) {
    if (child instanceof HTMLElement) {
      inspect(child);
    }
  }
  return positions;
}

function applyScrollPositions(positions: readonly SavedScrollPosition[]) {
  for (const item of positions) {
    item.element.scrollTop = item.top;
    item.element.scrollLeft = item.left;
  }
}

export function createKeepAliveController(): KeepAliveController {
  let parkingHost: HTMLDivElement | null = null;
  const records = new Map<string, PortalRecord>();

  const captureFromVisible = (record: PortalRecord) => {
    const parent = record.portalElement.parentElement;
    if (!parent || parent === parkingHost || !isElementMeasurable(parent)) {
      return;
    }
    record.savedScrolls = collectScrollPositions(record.portalElement);
  };

  const restoreWhenMeasurable = (record: PortalRecord, outlet: HTMLElement) => {
    if (record.restoreCleanup) {
      record.restoreCleanup();
      record.restoreCleanup = null;
    }
    if (record.savedScrolls.length === 0) return;

    if (isElementMeasurable(outlet)) {
      applyScrollPositions(record.savedScrolls);
      return;
    }

    const unobserve = observeResize(outlet, () => {
      if (!isElementMeasurable(outlet)) return;
      applyScrollPositions(record.savedScrolls);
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
        records.set(identityKey, {
          portalElement: portalEl,
          savedScrolls: [],
          restoreCleanup: null,
        });
      }
    },
    unregisterPortal: (identityKey) => {
      const record = records.get(identityKey);
      if (!record) return;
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

function EnabledViewLoader({ viewRef, container, visible, registry }: ViewSlotRendererProps) {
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
        <WarningCircle size={24} weight="thin" aria-hidden="true" />
        <span>
          <T>Failed to load component.</T>
        </span>
        <button type="button" data-ex-button="" onClick={() => void registry.loadView(kind)}>
          <T>Retry</T>
        </button>
      </div>
    );
  }

  if (loadRecord.status !== "ready" || !loadRecord.component) {
    return (
      <div data-ex-empty-slot="" role="status">
        <CircleNotch size={20} weight="regular" aria-hidden="true" />
        <span>
          <T>Loading view...</T>
        </span>
      </div>
    );
  }

  const LoadedComponent = loadRecord.component as ComponentType<ViewProps>;
  return <LoadedComponent resource={viewRef.resource} container={container} visible={visible} />;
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
  const { viewRef, outlet, container, visible } = placement;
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
    const targetOutlet = outlet?.isConnected ? outlet : null;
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
