import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import { useActivityColumn } from "~/space/layout/activityColumn";
import { CENTER_ACTIVITY_MIN_WIDTH_PX } from "~/space/layout/layoutSizing";
import { observeResize } from "~/ui/dom/observeResize";
import {
  FLOATING_DETAILS_CARD_GAP,
  FLOATING_DETAILS_CLEARANCE,
  resolveFloatingDetailsCardLayout,
  type FloatingDetailsCardPlacement,
} from "~/ui/overlays/FloatingDetailsCard";

import { RIGHT_DOCK_DEFAULT_WIDTH } from "./RightDockCardHost";

const LANE_PADDING_PX = 32;
const FLOW_TIMELINE_MIN_VISIBLE_PX = 48;

/** Dock beside the conversation only when the card and the minimum center width both fit. */
export function resolveActivityDockPlacement(input: {
  readonly container: { readonly width: number; readonly height: number };
  readonly topInset: number;
  readonly blockedBottomY: number | null;
}): FloatingDetailsCardPlacement | null {
  return resolveFloatingDetailsCardLayout({
    container: input.container,
    lane: { padding: LANE_PADDING_PX, minContentWidth: CENTER_ACTIVITY_MIN_WIDTH_PX },
    width: RIGHT_DOCK_DEFAULT_WIDTH,
    topInset: input.topInset,
    ...(input.blockedBottomY === null ? {} : { blockedBottomY: input.blockedBottomY }),
  });
}

export function useActivityRightDock(open: boolean): {
  readonly placement: FloatingDetailsCardPlacement | null;
  readonly portalContainer: HTMLElement | null;
  readonly flowContainer: HTMLElement | null;
} {
  const {
    publishActivityDockReserve,
    readActivityCardHost,
    readActivityColumn,
    subscribeActivityColumn,
  } = useActivityColumn();
  const container = useSyncExternalStore(subscribeActivityColumn, readActivityColumn, () => null);
  const flowHost = useSyncExternalStore(subscribeActivityColumn, readActivityCardHost, () => null);
  const [measured, setMeasured] = useState<FloatingDetailsCardPlacement | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the activity column is a DOM node in another React root; this keeps the dock placement in step with its size and with the header and composer inside it
  useLayoutEffect(() => {
    if (!container || !open) {
      publishActivityDockReserve(null);
      return;
    }
    const host = container.querySelector<HTMLElement>("[data-ex-activity-card-host]");
    const measure = () => {
      const containerWidth = container.clientWidth;
      const containerHeight = container.clientHeight;
      const rect = container.getBoundingClientRect();
      const header = container.querySelector("[data-slot='conversation-header']");
      const composer = container.querySelector("[data-slot='conversation-timeline-composer']");
      // Docking removes the in-flow card, so its current height is not part of the header inset.
      const hostShift =
        host instanceof HTMLElement && host.childElementCount > 0 ? host.offsetHeight : 0;
      const topInset =
        header instanceof HTMLElement
          ? Math.max(0, header.getBoundingClientRect().bottom - rect.top - hostShift)
          : 0;
      const blockedBottomY =
        composer instanceof HTMLElement ? composer.getBoundingClientRect().top - rect.top : null;
      const stage = container.querySelector<HTMLElement>(
        "[data-slot='conversation-timeline-stage']",
      );
      const maxHeight =
        stage && host && composer instanceof HTMLElement
          ? Math.max(
              0,
              Math.floor(
                stage.getBoundingClientRect().height +
                  hostShift -
                  composer.getBoundingClientRect().height -
                  FLOW_TIMELINE_MIN_VISIBLE_PX,
              ),
            )
          : null;
      if (maxHeight !== null && host) {
        // The absolute composer does not reserve height. Budget the card against
        // the stage without that card, leaving room for both input and messages.
        host.style.setProperty("--ex-activity-card-max-height", `${maxHeight}px`);
      } else {
        host?.style.removeProperty("--ex-activity-card-max-height");
      }
      const next = resolveActivityDockPlacement({
        container: { width: containerWidth, height: containerHeight },
        topInset,
        blockedBottomY,
      });
      setMeasured(next);
      publishActivityDockReserve(
        next === null
          ? null
          : `${next.width + FLOATING_DETAILS_CARD_GAP + FLOATING_DETAILS_CLEARANCE}px`,
      );
    };
    let header: HTMLElement | null = null;
    let composer: HTMLElement | null = null;
    let bound = false;
    let stopResize = () => {};
    const syncTargets = () => {
      const nextHeader = container.querySelector("[data-slot='conversation-header']");
      const nextComposer = container.querySelector("[data-slot='conversation-timeline-composer']");
      const headerElement = nextHeader instanceof HTMLElement ? nextHeader : null;
      const composerElement = nextComposer instanceof HTMLElement ? nextComposer : null;
      if (bound && headerElement === header && composerElement === composer) return;
      bound = true;
      header = headerElement;
      composer = composerElement;
      stopResize();
      const targets = [container, header, composer].filter(
        (element): element is HTMLElement => element !== null,
      );
      stopResize = observeResize(targets, measure);
      measure();
    };
    syncTargets();
    // A multiline draft changes the composer height without resizing the column, and the
    // composer can mount after the dock is already open.
    const mutations = new MutationObserver(syncTargets);
    mutations.observe(container, { childList: true, subtree: true });
    return () => {
      mutations.disconnect();
      stopResize();
      publishActivityDockReserve(null);
      host?.style.removeProperty("--ex-activity-card-max-height");
    };
  }, [container, open, publishActivityDockReserve]);

  const placement = open && container ? measured : null;
  return {
    placement,
    portalContainer: placement ? container : null,
    flowContainer: open && placement === null ? flowHost : null,
  };
}

export function bindActivityDock(dock: ReturnType<typeof useActivityRightDock>) {
  return {
    placement: dock.placement,
    portalContainer: dock.placement ? dock.portalContainer : dock.flowContainer,
    mode: "docked" as const,
  };
}
