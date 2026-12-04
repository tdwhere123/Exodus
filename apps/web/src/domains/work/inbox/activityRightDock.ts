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

export function useActivityRightDock(open: boolean): {
  readonly placement: FloatingDetailsCardPlacement | null;
  readonly portalContainer: HTMLElement | null;
} {
  const container = useSyncExternalStore(subscribeActivityColumn, readActivityColumn, () => null);
  const [measured, setMeasured] = useState<FloatingDetailsCardPlacement | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the activity column is a DOM node in another React root; this keeps the dock placement in step with its size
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
      const next = resolveFloatingDetailsCardLayout({
        container: { width: container.clientWidth, height: container.clientHeight },
        lane: { padding: LANE_PADDING_PX, minContentWidth: CENTER_ACTIVITY_MIN_WIDTH_PX },
        width: RIGHT_DOCK_DEFAULT_WIDTH,
        topInset,
        ...(blockedBottomY === null ? {} : { blockedBottomY }),
      });
      setMeasured(next);
      publishActivityDockReserve(
        next === null
          ? null
          : `${next.width + FLOATING_DETAILS_CARD_GAP + FLOATING_DETAILS_CLEARANCE}px`,
      );
    };
    const stop = observeResize(container, measure);
    return () => {
      stop();
      publishActivityDockReserve(null);
    };
  }, [container, open]);

  const placement = open && container ? measured : null;
  return { placement, portalContainer: placement ? container : null };
}
