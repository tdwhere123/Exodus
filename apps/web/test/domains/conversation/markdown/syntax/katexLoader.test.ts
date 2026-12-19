import { isKatexInstalled } from "@exodus/shared/markdownWebHast";
import { describe, expect, it } from "vite-plus/test";

import { katexRequirement } from "~/domains/conversation/markdown/syntax/katexLoader";

describe("katexRequirement", () => {
  it("leaves text without TeX markers alone and loads KaTeX once for a formula", async () => {
    expect(katexRequirement("Plain words only.")).toEqual({ missing: false, pending: null });
    expect(isKatexInstalled()).toBe(false);

    const first = katexRequirement("Area $\\pi r^2$");
    expect(first.missing).toBe(true);
    expect(first.pending).toBeInstanceOf(Promise);
    expect(katexRequirement("Then \\(x\\)").pending).toBe(first.pending);

    await first.pending;
    expect(isKatexInstalled()).toBe(true);
    expect(katexRequirement("Area $\\pi r^2$")).toEqual({ missing: false, pending: null });
  });
});
