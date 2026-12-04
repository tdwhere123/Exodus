import { describe, expect, it } from "vite-plus/test";

import { resolveActivityDockPlacement } from "~/domains/work/inbox/activityRightDock";

describe("resolveActivityDockPlacement", () => {
  it("shrinks the card so a narrow column still leaves a gap", () => {
    const placement = resolveActivityDockPlacement({
      container: { width: 360, height: 760 },
      topInset: 48,
      blockedBottomY: null,
    });
    expect(placement).not.toBeNull();
    expect(placement!.width).toBeGreaterThan(0);
    expect(360 - placement!.width - placement!.right).toBeGreaterThan(0);
  });

  it("keeps the preferred width when the conversation still has room", () => {
    const placement = resolveActivityDockPlacement({
      container: { width: 1200, height: 760 },
      topInset: 0,
      blockedBottomY: null,
    });
    expect(placement?.width).toBe(300);
  });
});
