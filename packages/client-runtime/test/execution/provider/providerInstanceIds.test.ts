import { describe, expect, it } from "vite-plus/test";

import { deriveAvailableInstanceId } from "../../../src/execution/provider/providerInstanceIds.ts";

describe("deriveAvailableInstanceId", () => {
  it("derives a collision-free instance id without exceeding the slug limit", () => {
    const derive = (label: string) => `pi_${label}`;
    const existing = new Set(["pi_gemini", "pi_gemini_2"]);

    expect(deriveAvailableInstanceId(derive, "gemini", existing)).toBe("pi_gemini_3");

    const longBase = `pi_${"a".repeat(48)}`;
    expect(deriveAvailableInstanceId(() => longBase, "ignored", new Set([longBase]))).toHaveLength(
      53,
    );
  });
});
