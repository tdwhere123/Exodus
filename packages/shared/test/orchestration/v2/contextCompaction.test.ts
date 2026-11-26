import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_COMPACTION_RESERVE_TOKENS,
  effectiveCompactionThreshold,
  isCompactionThresholdMet,
} from "../../../src/orchestration/v2/contextCompaction.ts";

describe("effectiveCompactionThreshold", () => {
  it("subtracts the default Pi reserve from standard context windows", () => {
    expect(effectiveCompactionThreshold({ contextWindow: 200_000 })).toBe(
      200_000 - DEFAULT_COMPACTION_RESERVE_TOKENS,
    );
    expect(effectiveCompactionThreshold({ contextWindow: 128_000 })).toBe(
      128_000 - DEFAULT_COMPACTION_RESERVE_TOKENS,
    );
    expect(effectiveCompactionThreshold({ contextWindow: 32_768 })).toBe(16_384);
  });

  it("scales small context windows instead of producing non-positive thresholds", () => {
    expect(effectiveCompactionThreshold({ contextWindow: 8_000 })).toBe(6_000);
    expect(effectiveCompactionThreshold({ contextWindow: 16_384 })).toBe(12_288);
  });

  it("supports custom reserveTokens, thresholdRatio, and autoCompactThreshold", () => {
    expect(effectiveCompactionThreshold({ contextWindow: 100_000, reserveTokens: 20_000 })).toBe(
      80_000,
    );
    expect(effectiveCompactionThreshold({ contextWindow: 100_000, thresholdRatio: 0.75 })).toBe(
      75_000,
    );
    expect(
      effectiveCompactionThreshold({
        contextWindow: 100_000,
        reserveTokens: 15_000,
        thresholdRatio: 0.9,
      }),
    ).toBe(85_000);
    expect(
      effectiveCompactionThreshold({
        contextWindow: 200_000,
        autoCompactThreshold: 150_000,
      }),
    ).toBe(150_000);
    expect(
      effectiveCompactionThreshold({
        contextWindow: 100_000,
        autoCompactThreshold: 150_000,
      }),
    ).toBe(100_000);
  });

  it("returns null for unknown or invalid context windows and constraints", () => {
    expect(effectiveCompactionThreshold({ contextWindow: null })).toBeNull();
    expect(effectiveCompactionThreshold({ contextWindow: undefined })).toBeNull();
    expect(effectiveCompactionThreshold({ contextWindow: 0 })).toBeNull();
    expect(effectiveCompactionThreshold({ contextWindow: -1 })).toBeNull();
    expect(effectiveCompactionThreshold({ contextWindow: Number.NaN })).toBeNull();
    expect(
      effectiveCompactionThreshold({ contextWindow: 16_384, reserveTokens: 16_384 }),
    ).toBeNull();
    expect(effectiveCompactionThreshold({ contextWindow: 100_000, thresholdRatio: 0 })).toBeNull();
    expect(
      effectiveCompactionThreshold({ contextWindow: 100_000, thresholdRatio: 1.2 }),
    ).toBeNull();
    expect(
      effectiveCompactionThreshold({ contextWindow: 100_000, autoCompactThreshold: 0 }),
    ).toBeNull();
  });
});

describe("isCompactionThresholdMet", () => {
  it("evaluates eligibility relative to the model context window", () => {
    expect(isCompactionThresholdMet({ usedTokens: 183_615, contextWindow: 200_000 })).toBe(false);
    expect(isCompactionThresholdMet({ usedTokens: 183_616, contextWindow: 200_000 })).toBe(true);
    expect(isCompactionThresholdMet({ usedTokens: 112_000, contextWindow: 128_000 })).toBe(true);
    expect(isCompactionThresholdMet({ usedTokens: 20_000, contextWindow: 32_000 })).toBe(true);
  });

  it("returns false when usedTokens or contextWindow is unknown or invalid", () => {
    expect(isCompactionThresholdMet({ usedTokens: null, contextWindow: 200_000 })).toBe(false);
    expect(isCompactionThresholdMet({ usedTokens: undefined, contextWindow: 200_000 })).toBe(false);
    expect(isCompactionThresholdMet({ usedTokens: -5, contextWindow: 200_000 })).toBe(false);
    expect(isCompactionThresholdMet({ usedTokens: 250_000, contextWindow: null })).toBe(false);
    expect(isCompactionThresholdMet({ usedTokens: 250_000, contextWindow: undefined })).toBe(false);
  });
});
