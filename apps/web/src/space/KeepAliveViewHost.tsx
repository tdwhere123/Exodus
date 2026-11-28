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

import { observeResize } from "~/lib/observeResize";
import { CircleNotch, WarningCircle } from "~/ui/icons";
import { GenericResourceCard } from "./GenericResourceCard";
import type { ViewRef } from "./spaceLayout";
import type { ContainerKind, ViewProps, ViewRegistry } from "./viewRegistry";

export interface KeepAlivePlacement {
  readonly viewRef: ViewRef;
  readonly outlet: HTMLElement | null;
  readonly container: ContainerKind;
  readonly visible: boolean;
}

export interface KeepAliveController {
  readonly getParkingHost: () => HTMLDivElement | null;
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
    if (record.portalElement.parentElement === destination) {
      if (target && isElementMeasurable(target)) {
        applyScrollPositions(record.savedScrolls);
      }
      return;
    }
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
    getParkingHost: () => parkingHost,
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
  readonly viewAvailabilityOverrides: Readonly<Partial<Record<ResourceRefKind, boolean>>>;
  readonly onEnableKind: (kind: ResourceRefKind) => void;
}

function ViewSlotContent({
  viewRef,
  container,
  visible,
  registry,
  viewAvailabilityOverrides,
  onEnableKind,
}: ViewSlotRendererProps) {
  const kind = viewRef.resource.kind;
  const manifest = registry.get(kind);
  const enabled = registry.isEnabled(kind, viewAvailabilityOverrides);
  const loadRecord = useSyncExternalStore(registry.subscribe, () => registry.getLoadState(kind));

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- triggers manifest.load() only when this registered view kind is enabled
  useEffect(() => {
    if (!manifest || !enabled) return;
    if (loadRecord.status === "idle") {
      void registry.loadView(kind, true);
    }
  }, [enabled, kind, loadRecord.status, manifest, registry]);

  if (!manifest) {
    return <GenericResourceCard resource={viewRef.resource} reason="unimplemented" />;
  }

  if (!enabled) {
    return (
      <GenericResourceCard
        resource={viewRef.resource}
        manifest={manifest}
        reason="disabled"
        onEnable={() => onEnableKind(kind)}
      />
    );
  }

  if (loadRecord.status === "error") {
    return (
      <div data-ex-empty-slot="" role="alert">
        <WarningCircle size={24} weight="thin" aria-hidden="true" />
        <span>
          <T>Failed to load component.</T>
        </span>
        <button type="button" data-ex-button="" onClick={() => void registry.loadView(kind, true)}>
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
  readonly viewAvailabilityOverrides: Readonly<Partial<Record<ResourceRefKind, boolean>>>;
  readonly onEnableKind: (kind: ResourceRefKind) => void;
}

function KeepAlivePortalEntry({
  placement,
  controller,
  registry,
  viewAvailabilityOverrides,
  onEnableKind,
}: KeepAlivePortalEntryProps) {
  const { viewRef, outlet, container, visible } = placement;
  const [portalEl] = useState(() => {
    const element = document.createElement("div");
    element.dataset.exKeepalivePortal = "";
    element.dataset.exViewIdentity = viewRef.identityKey;
    return element;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- registers and tears down the DOM portal node lifecycle for keep-alive views
  useLayoutEffect(() => {
    controller.registerPortal(viewRef.identityKey, portalEl);
    return () => {
      controller.unregisterPortal(viewRef.identityKey);
    };
  }, [controller, portalEl, viewRef.identityKey]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- moves the stable portal DOM node between outlets and inert parking while preserving scroll
  useLayoutEffect(() => {
    controller.registerPortal(viewRef.identityKey, portalEl);
    controller.moveToOutlet(viewRef.identityKey, outlet);
  }, [controller, outlet, portalEl, viewRef.identityKey]);

  return createPortal(
    <ViewSlotContent
      viewRef={viewRef}
      container={container}
      visible={visible}
      registry={registry}
      viewAvailabilityOverrides={viewAvailabilityOverrides}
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
          viewAvailabilityOverrides={viewAvailabilityOverrides}
          onEnableKind={onEnableKind}
        />
      ))}
    </>
  );
}
