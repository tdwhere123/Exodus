import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { T } from "gt-react";
import {
  type ComponentType,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Button } from "~/ui/primitives/button";
import { GenericResourceCard } from "./GenericResourceCard";
import {
  rememberScrollSnapshot,
  trackKeepAliveScroll,
  type SavedScrollDescriptor,
} from "./layout/keepAliveScroll";
import {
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

export type ViewLifecycleState =
  | "disabled"
  | "visible"
  | "hidden-warm"
  | "unmounted-snapshotted"
  | "background-alive";

export const KEEP_ALIVE_WARM_LRU_LIMITS: Readonly<Partial<Record<ResourceRefKind, number>>> = {
  conversation: 3,
  terminal: 2,
  preview: 1,
};

export const DEFAULT_KEEP_ALIVE_WARM_LRU_LIMIT = 2;
export const KEEP_ALIVE_IDLE_TTL_MS = 5 * 60 * 1000;

export function resolveViewLifecycleState(input: {
  readonly disabled: boolean;
  readonly mounted: boolean;
  readonly visible: boolean;
  readonly backgroundAlive: boolean;
}): ViewLifecycleState {
  if (input.disabled) return "disabled";
  if (input.mounted) return input.visible ? "visible" : "hidden-warm";
  return input.backgroundAlive ? "background-alive" : "unmounted-snapshotted";
}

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
    for (const pane of panes) for (const view of pane.views) known.set(view.identityKey, view);
    for (const pane of layout.floating)
      for (const view of pane.viewGroup.views) known.set(view.identityKey, view);
  };
  for (const space of snapshot.spaces) register(space.saved);
  for (const stack of snapshot.temporaryStacksBySpaceId.values())
    for (const entry of stack) register(entry.layout);
  return known;
}

function computeNextRetainedOrder(
  previousOrder: readonly string[],
  snapshot: SpaceStoreSnapshot,
  registry: ViewRegistry,
  anchorViewRef: ViewRef | null,
  expiredKeys: ReadonlySet<string>,
) {
  const layout = snapshot.effectiveLayout;
  const panes = resourcePanes(layout.resources);
  const known = collectAllKnownViews(snapshot, anchorViewRef, panes);
  const activeRefs: ViewRef[] = [];
  if (layout.navigation.view) activeRefs.push(layout.navigation.view);
  if (anchorViewRef) activeRefs.push(anchorViewRef);
  const activeExtra = getSelectedGroupView(layout.activity.extras);
  if (activeExtra) activeRefs.push(activeExtra);
  for (const pane of panes) {
    const active = getActivePaneView(pane);
    if (active) activeRefs.push(active);
  }
  for (const pane of layout.floating) {
    const active = pane.minimized ? null : getActivePaneView(pane.viewGroup);
    if (active) activeRefs.push(active);
  }
  const isRetainable = (ref: ViewRef) => {
    const manifest = registry.get(ref.resource.kind);
    return (
      Boolean(manifest?.keepAlive) &&
      isViewEnabled(manifest!, snapshot.viewAvailabilityOverrides[ref.resource.kind])
    );
  };
  const activeKeys = new Set<string>();
  const activeOrder: string[] = [];
  for (const ref of activeRefs) {
    if (isRetainable(ref) && !activeKeys.has(ref.identityKey)) {
      activeKeys.add(ref.identityKey);
      activeOrder.push(ref.identityKey);
    }
  }
  const parkedByKind = new Map<ResourceRefKind, string[]>();
  const survived: string[] = [];
  for (const key of previousOrder) {
    if (activeKeys.has(key) || expiredKeys.has(key)) continue;
    const ref = known.get(key);
    if (!ref || !isRetainable(ref)) continue;
    survived.push(key);
    const bucket = parkedByKind.get(ref.resource.kind) ?? [];
    bucket.push(key);
    parkedByKind.set(ref.resource.kind, bucket);
  }
  const evicted = new Set<string>();
  for (const [kind, keys] of parkedByKind) {
    const limit = KEEP_ALIVE_WARM_LRU_LIMITS[kind] ?? DEFAULT_KEEP_ALIVE_WARM_LRU_LIMIT;
    for (let i = 0; i < keys.length - limit; i += 1) evicted.add(keys[i]!);
  }
  const orderedKeys = survived.filter((key) => !evicted.has(key)).concat(activeOrder);
  return { orderedKeys, activeKeys, retainedSet: new Set(orderedKeys) };
}

export interface KeepAliveRetentionOptions {
  readonly idleTtlMs?: number;
  readonly now?: () => number;
}

export function useRetainedKeepAliveKeys(
  snapshot: SpaceStoreSnapshot,
  registry: ViewRegistry,
  anchor: ViewRef | null,
  options?: KeepAliveRetentionOptions,
) {
  const idleTtlMs = options?.idleTtlMs ?? KEEP_ALIVE_IDLE_TTL_MS;
  const getNow = options?.now ?? Date.now;
  const [state, setState] = useState(() => ({
    snapshot,
    registry,
    anchor,
    expiredKeys: new Set<string>(),
    ...computeNextRetainedOrder([], snapshot, registry, anchor, new Set()),
  }));
  const parkedSinceRef = useRef<Map<string, number> | null>(null);

  let current = state;
  if (
    state.snapshot !== snapshot ||
    state.anchor?.identityKey !== anchor?.identityKey ||
    state.registry !== registry
  ) {
    const nextExpired = new Set(state.expiredKeys);
    const computed = computeNextRetainedOrder(
      state.orderedKeys,
      snapshot,
      registry,
      anchor,
      nextExpired,
    );
    for (const key of computed.activeKeys) nextExpired.delete(key);
    current = { snapshot, registry, anchor, expiredKeys: nextExpired, ...computed };
    setState(current);
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- evicts parked hidden-warm views after their 5-minute idle TTL via scheduled timer
  useEffect(() => {
    const parkedSince = parkedSinceRef.current ?? new Map();
    if (!parkedSinceRef.current) parkedSinceRef.current = parkedSince;
    const nowMs = getNow();
    for (const key of parkedSince.keys()) {
      if (!current.retainedSet.has(key) || current.activeKeys.has(key)) parkedSince.delete(key);
    }
    let earliestRemaining = Number.POSITIVE_INFINITY;
    for (const key of current.orderedKeys) {
      if (current.activeKeys.has(key)) continue;
      let startedAt = parkedSince.get(key);
      if (startedAt === undefined) {
        startedAt = nowMs;
        parkedSince.set(key, startedAt);
      }
      earliestRemaining = Math.min(earliestRemaining, startedAt + idleTtlMs - nowMs);
    }
    if (!Number.isFinite(earliestRemaining)) return;
    const timeoutId = window.setTimeout(
      () => {
        const expireAtMs = getNow();
        setState((previous) => {
          const nextExpired = new Set(previous.expiredKeys);
          let changed = false;
          for (const key of previous.orderedKeys) {
            if (previous.activeKeys.has(key)) continue;
            const startedAt = parkedSince.get(key);
            if (startedAt !== undefined && expireAtMs - startedAt >= idleTtlMs) {
              nextExpired.add(key);
              changed = true;
            }
          }
          return changed
            ? {
                ...previous,
                expiredKeys: nextExpired,
                ...computeNextRetainedOrder(
                  previous.orderedKeys,
                  previous.snapshot,
                  previous.registry,
                  previous.anchor,
                  nextExpired,
                ),
              }
            : previous;
        });
      },
      Math.max(0, earliestRemaining),
    );
    return () => window.clearTimeout(timeoutId);
  }, [current, getNow, idleTtlMs]);

  return current.retainedSet;
}

export function resolveKeepAlivePlacements({
  snapshot,
  anchorViewRef,
  activeActivityView,
  outlets,
  effectivePresentation,
  retainedKeepAliveKeys,
  onFloatView,
  compactViews,
}: {
  readonly snapshot: SpaceStoreSnapshot;
  readonly anchorViewRef: ViewRef | null;
  readonly activeActivityView: ViewRef | null;
  readonly outlets: ReadonlyMap<LayoutOutletSlot, HTMLElement | null>;
  readonly effectivePresentation: ResourcePresentation;
  readonly retainedKeepAliveKeys: ReadonlySet<string>;
  readonly onFloatView?: ((identityKey: string) => void) | undefined;
  readonly compactViews?: ReadonlyMap<string, NonNullable<ViewProps["compact"]>>;
}): KeepAlivePlacement[] {
  const layout = snapshot.effectiveLayout;
  const panes = resourcePanes(layout.resources);
  const focusPaneIndex = Math.max(
    0,
    panes.findIndex((p) => p.views.length > 0),
  );
  const floatingKeys = new Set(
    layout.floating.flatMap((p) => p.viewGroup.views.map((v) => v.identityKey)),
  );
  const isActivityVisible = effectivePresentation !== "focus";
  const isResourcesVisible = effectivePresentation === "focus" || !layout.resources.collapsed;
  const resourcesContainer: ContainerKind =
    effectivePresentation === "focus"
      ? "focus"
      : effectivePresentation === "sheet"
        ? "sheet"
        : "resources";

  const activeByKey = new Map<string, KeepAlivePlacement>();
  const setPlacement = (
    viewRef: ViewRef | null,
    outlet: HTMLElement | null,
    container: ContainerKind,
    visible: boolean,
    tabs?: readonly ViewRef[],
    closingDock = false,
  ) => {
    if (!viewRef || (!visible && activeByKey.get(viewRef.identityKey)?.visible)) return;
    activeByKey.set(viewRef.identityKey, {
      viewRef,
      tabs,
      outlet: visible ? outlet : null,
      ...(closingDock && outlet ? { closingDockOutlet: outlet } : {}),
      container,
      visible,
      ...(compactViews?.has(viewRef.identityKey)
        ? { compact: compactViews.get(viewRef.identityKey) }
        : {}),
      ...(!floatingKeys.has(viewRef.identityKey) && onFloatView && container !== "navigation"
        ? { onFloat: () => onFloatView(viewRef.identityKey) }
        : {}),
    });
  };

  setPlacement(layout.navigation.view, outlets.get("navigation") ?? null, "navigation", true);
  setPlacement(
    activeActivityView,
    outlets.get("activity") ?? null,
    "activity",
    isActivityVisible,
    layout.activity.extras.views,
  );
  for (let i = 0; i < panes.length; i += 1) {
    const pane = panes[i]!;
    setPlacement(
      getActivePaneView(pane),
      outlets.get(resourceOutletSlot(i, pane.id)) ?? null,
      resourcesContainer,
      isResourcesVisible && (effectivePresentation !== "focus" || i === focusPaneIndex),
      pane.views,
      effectivePresentation === "dock" && !isResourcesVisible,
    );
  }
  for (const pane of layout.floating) {
    setPlacement(
      getActivePaneView(pane.viewGroup),
      pane.minimized ? null : (outlets.get(floatingOutletSlot(pane.paneId)) ?? null),
      "resources",
      !pane.minimized,
      pane.viewGroup.views,
    );
  }

  const allKnown = collectAllKnownViews(snapshot, anchorViewRef, panes);
  const resourceKeys = new Set(floatingKeys);
  for (const pane of panes) for (const view of pane.views) resourceKeys.add(view.identityKey);
  const placements = [...activeByKey.values()];
  for (const identityKey of retainedKeepAliveKeys) {
    if (activeByKey.has(identityKey)) continue;
    const viewRef = allKnown.get(identityKey);
    if (viewRef)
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
  readonly tabs?: readonly ViewRef[] | undefined;
  readonly outlet: HTMLElement | null;
  readonly closingDockOutlet?: HTMLElement;
  readonly container: ContainerKind;
  readonly visible: boolean;
  readonly onFloat?: () => void;
  readonly compact?: ViewProps["compact"];
}

export type { SavedScrollDescriptor };

export interface KeepAliveController {
  readonly setParkingHost: (el: HTMLDivElement | null) => void;
  readonly registerPortal: (identityKey: string, portalEl: HTMLDivElement) => void;
  readonly unregisterPortal: (identityKey: string) => void;
  readonly moveToOutlet: (
    identityKey: string,
    outlet: HTMLElement | null,
    disabled?: boolean,
  ) => void;
  readonly evacuateOutlet: (outlet: HTMLElement | null) => void;
  readonly setBackgroundAliveKeys?: (keys: ReadonlySet<string>) => void;
  readonly getLifecycleState?: (identityKey: string, disabled?: boolean) => ViewLifecycleState;
  readonly getScrollSnapshot?: (identityKey: string) => readonly SavedScrollDescriptor[];
}

interface PortalRecord {
  readonly portalElement: HTMLDivElement;
  readonly scroll: ReturnType<typeof trackKeepAliveScroll>;
}

export function createKeepAliveController(): KeepAliveController {
  let parkingHost: HTMLDivElement | null = null;
  const records = new Map<string, PortalRecord>();
  const outletOwners = new Map<HTMLElement, PortalRecord>();
  const unmountedSnapshots = new Map<string, SavedScrollDescriptor[]>();
  let backgroundAliveKeys: ReadonlySet<string> = new Set();

  const moveRecordTo = (record: PortalRecord, target: HTMLElement | null, disabled = false) => {
    const destination = target ?? parkingHost;
    if (!destination) return;
    const lifecycle: ViewLifecycleState = disabled
      ? "disabled"
      : target
        ? "visible"
        : "hidden-warm";
    record.portalElement.dataset.exViewLifecycle = lifecycle;
    if (record.portalElement.parentElement === destination) {
      if (target) record.portalElement.style.contentVisibility = "";
      return;
    }
    if (target) {
      const prior = outletOwners.get(target);
      // The incoming React layout effect can run before the outgoing one. Capture
      // the prior view before two portals share and resize the same outlet.
      if (prior && prior !== record) moveRecordTo(prior, null);
    }
    record.scroll.capture();
    const previousOutlet = record.portalElement.parentElement;
    if (previousOutlet && outletOwners.get(previousOutlet) === record) {
      outletOwners.delete(previousOutlet);
    }
    record.portalElement.style.contentVisibility = target ? "" : "hidden";
    destination.append(record.portalElement);
    if (target) {
      outletOwners.set(target, record);
      record.scroll.restore(target);
    } else {
      record.scroll.cancelRestore();
    }
  };

  return {
    setParkingHost: (el) => {
      parkingHost = el;
      if (el) el.inert = true;
    },
    registerPortal: (identityKey, portalEl) => {
      if (records.has(identityKey)) return;
      const pendingDescriptors = unmountedSnapshots.get(identityKey) ?? [];
      unmountedSnapshots.delete(identityKey);
      records.set(identityKey, {
        portalElement: portalEl,
        scroll: trackKeepAliveScroll(portalEl, pendingDescriptors, () => parkingHost),
      });
    },
    unregisterPortal: (identityKey) => {
      const record = records.get(identityKey);
      if (!record) return;
      record.scroll.capture();
      rememberScrollSnapshot(unmountedSnapshots, identityKey, record.scroll.snapshot());
      record.scroll.dispose();
      const outlet = record.portalElement.parentElement;
      if (outlet && outletOwners.get(outlet) === record) outletOwners.delete(outlet);
      record.portalElement.remove();
      records.delete(identityKey);
    },
    moveToOutlet: (identityKey, outlet, disabled) => {
      const record = records.get(identityKey);
      if (record) moveRecordTo(record, outlet, disabled);
    },
    evacuateOutlet: (outlet) => {
      if (!outlet || !parkingHost) return;
      const record = outletOwners.get(outlet);
      if (record) moveRecordTo(record, null);
    },
    setBackgroundAliveKeys: (keys) => {
      backgroundAliveKeys = keys;
    },
    getLifecycleState: (identityKey, disabled = false) => {
      const record = records.get(identityKey);
      const mounted = record !== undefined;
      return resolveViewLifecycleState({
        disabled,
        mounted,
        visible:
          mounted &&
          record.portalElement.parentElement !== null &&
          record.portalElement.parentElement !== parkingHost,
        backgroundAlive: backgroundAliveKeys.has(identityKey),
      });
    },
    getScrollSnapshot: (identityKey) => unmountedSnapshots.get(identityKey) ?? [],
  };
}

interface ViewSlotProps {
  readonly viewRef: ViewRef;
  readonly tabs?: readonly ViewRef[] | undefined;
  readonly container: ContainerKind;
  readonly visible: boolean;
  readonly onFloat?: (() => void) | undefined;
  readonly compact?: ViewProps["compact"];
  readonly registry: ViewRegistry;
}

export function ViewSlotContent({
  viewRef,
  registry,
  availabilityOverride,
  onEnableKind,
  ...placement
}: ViewSlotProps & {
  readonly availabilityOverride: boolean | undefined;
  readonly onEnableKind: (kind: ResourceRefKind) => void;
}) {
  const kind = viewRef.resource.kind;
  const manifest = registry.get(kind);
  if (!manifest) return <GenericResourceCard resource={viewRef.resource} reason="unimplemented" />;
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
  tabs,
  container,
  visible,
  onFloat,
  compact,
  registry,
}: ViewSlotProps) {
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
      tabs={tabs}
      container={container}
      visible={visible}
      {...(onFloat ? { onFloat } : {})}
      compact={compact}
    />
  );
}

function KeepAlivePortalEntry({
  placement,
  controller,
  registry,
  availabilityOverride,
  onEnableKind,
}: {
  readonly placement: KeepAlivePlacement;
  readonly controller: KeepAliveController;
  readonly registry: ViewRegistry;
  readonly availabilityOverride: boolean | undefined;
  readonly onEnableKind: (kind: ResourceRefKind) => void;
}) {
  const { viewRef, outlet, container, visible, onFloat } = placement;
  const callbacksRef = useRef({ onFloat, onEnableKind });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps latest portal callbacks without breaking memoization of mounted keep-alive views
  useLayoutEffect(() => {
    callbacksRef.current = { onFloat, onEnableKind };
  });
  const [stableCallbacks] = useState(() => ({
    onFloat: () => callbacksRef.current.onFloat?.(),
    onEnableKind: (kind: ResourceRefKind) => callbacksRef.current.onEnableKind(kind),
  }));
  const [portalEl] = useState<HTMLDivElement | null>(() => {
    if (typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.dataset.exKeepalivePortal = "";
    el.dataset.exViewIdentity = viewRef.identityKey;
    return el;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- registers and tears down the DOM portal node lifecycle for keep-alive views
  useLayoutEffect(() => {
    if (portalEl === null) return;
    controller.registerPortal(viewRef.identityKey, portalEl);
    return () => controller.unregisterPortal(viewRef.identityKey);
  }, [controller, portalEl, viewRef.identityKey]);

  const manifest = registry.get(viewRef.resource.kind);
  const disabled = !manifest || !isViewEnabled(manifest, availabilityOverride);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- moves the stable portal DOM node between outlets and inert parking while preserving scroll
  useLayoutEffect(() => {
    if (portalEl === null) return;
    const closing = placement.closingDockOutlet;
    const keepPainted =
      closing?.isConnected &&
      portalEl.parentElement === closing &&
      closing.closest("[data-ex-dock-exiting][inert]");
    controller.moveToOutlet(
      viewRef.identityKey,
      outlet?.isConnected ? outlet : keepPainted ? closing : null,
      disabled,
    );
  }, [controller, disabled, outlet, placement.closingDockOutlet, portalEl, viewRef.identityKey]);

  if (portalEl === null) return null;
  return createPortal(
    <ViewSlotContent
      compact={placement.compact}
      viewRef={viewRef}
      tabs={placement.tabs}
      container={container}
      visible={visible}
      {...(onFloat ? { onFloat: stableCallbacks.onFloat } : {})}
      registry={registry}
      availabilityOverride={availabilityOverride}
      onEnableKind={stableCallbacks.onEnableKind}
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

const PARKING_HOST_STYLE = {
  position: "fixed",
  insetBlockStart: 0,
  insetInlineStart: 0,
  width: 0,
  height: 0,
  overflow: "hidden",
  pointerEvents: "none",
  contain: "strict",
  contentVisibility: "hidden",
  opacity: 0,
} as const;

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
        style={PARKING_HOST_STYLE}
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
