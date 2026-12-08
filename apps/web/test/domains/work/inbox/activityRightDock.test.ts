import { describe, expect, it } from "vite-plus/test";

import { resolveActivityDockPlacement } from "~/domains/work/inbox/activityRightDock";
import { CENTER_ACTIVITY_MIN_WIDTH_PX } from "~/space/layout/layoutSizing";
import {
  FLOATING_DETAILS_CARD_GAP,
  FLOATING_DETAILS_CLEARANCE,
} from "~/ui/overlays/FloatingDetailsCard";

describe("resolveActivityDockPlacement", () => {
  it("returns no dock when the card would leave the conversation below its minimum width", () => {
    expect(
      resolveActivityDockPlacement({
        container: { width: 360, height: 760 },
        topInset: 48,
        blockedBottomY: null,
      }),
    ).toBeNull();
  });

  it("docks at the preferred width when the conversation keeps its minimum", () => {
    const placement = resolveActivityDockPlacement({
      container: { width: 1200, height: 760 },
      topInset: 0,
      blockedBottomY: null,
    });
    expect(placement?.width).toBe(300);
    const reserve = placement!.width + FLOATING_DETAILS_CARD_GAP + FLOATING_DETAILS_CLEARANCE;
    expect(1200 - reserve).toBeGreaterThanOrEqual(CENTER_ACTIVITY_MIN_WIDTH_PX);
  });
});
