import { describe, expect, it } from "vite-plus/test";

import {
  desktopPreviewTakeover,
  previewStreamPhase,
} from "~/domains/environment/preview/previewTakeover";

const control = {
  canOperate: true,
  generation: 1,
  dialog: null,
} as const;

describe("preview takeover phases", () => {
  it("maps stream control onto the shared bar", () => {
    expect(previewStreamPhase(null)).toBe("unknown");
    expect(previewStreamPhase({ ...control, controller: "agent" })).toBe("agent");
    expect(previewStreamPhase({ ...control, controller: "you" })).toBe("you");
    expect(previewStreamPhase({ ...control, controller: "another-viewer" })).toBe("another");
    expect(previewStreamPhase({ ...control, controller: "unclaimed" })).toBe("idle");
  });

  it("describes a desktop page without pretending this view seized it", () => {
    expect(
      desktopPreviewTakeover({
        automationOwner: "Ada",
        navigating: true,
        pageTitle: "Docs",
      }),
    ).toEqual({ phase: "agent", actor: "Ada", step: "Docs" });
    expect(
      desktopPreviewTakeover({ automationOwner: "  ", navigating: false, pageTitle: null }),
    ).toBeNull();
  });
});
