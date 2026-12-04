import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import {
  publishActivityDockReserve,
  readActivityColumn,
  subscribeActivityColumn,
} from "~/space/layout/activityColumn";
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

/** Dock width that still leaves a gap, so a narrow column does not cover the conversation. */
export function resolveActivityDockPlacement(input: {
  readonly container: { readonly width: number; readonly height: number };
  readonly topInset: number;
  readonly blockedBottomY: number | null;
}): FloatingDetailsCardPlacement | null {
  const shared = {
    container: input.container,
    topInset: input.topInset,
    ...(input.blockedBottomY === null ? {} : { blockedBottomY: input.blockedBottomY }),
  };
  const preferred = resolveFloatingDetailsCardLayout({
    ...shared,
    lane: { padding: LANE_PADDING_PX, minContentWidth: CENTER_ACTIVITY_MIN_WIDTH_PX },
    width: RIGHT_DOCK_DEFAULT_WIDTH,
  });
  if (preferred) return preferred;
  const gap = FLOATING_DETAILS_CARD_GAP;
  const room = input.container.width - gap - FLOATING_DETAILS_CLEARANCE - LANE_PADDING_PX - gap;
  if (room < 1) return null;
  return resolveFloatingDetailsCardLayout({
    ...shared,
    lane: { padding: LANE_PADDING_PX, minContentWidth: gap },
    width: Math.min(RIGHT_DOCK_DEFAULT_WIDTH, room),
  });
}

export function useActivityRightDock(open: boolean): {
  readonly placement: FloatingDetailsCardPlacement | null;
  readonly portalContainer: HTMLElement | null;
} {
  const container = useSyncExternalStore(subscribeActivityColumn, readActivityColumn, () => null);
  const [measured, setMeasured] = useState<FloatingDetailsCardPlacement | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the activity column is a DOM node in another React root; this keeps the dock placement in step with its size and with the header and composer inside it
  useLayoutEffect(() => {
    if (!container || !open) {
      publishActivityDockReserve(null);
      return;
    }
    const measure = () => {
      const rect = container.getBoundingClientRect();
      const header = container.querySelector("[data-slot='conversation-header']");
      const composer = container.querySelector("[data-slot='conversation-timeline-composer']");
      const topInset =
        header instanceof HTMLElement
          ? Math.max(0, header.getBoundingClientRect().bottom - rect.top)
          : 0;
      const blockedBottomY =
        composer instanceof HTMLElement ? composer.getBoundingClientRect().top - rect.top : null;
      const next = resolveActivityDockPlacement({
        container: { width: container.clientWidth, height: container.clientHeight },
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
    };
  }, [container, open]);

  const placement = open && container ? measured : null;
  return { placement, portalContainer: placement ? container : null };
}
