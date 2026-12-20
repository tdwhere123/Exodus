/** Default reserve token budget matching Pi's built-in compaction settings. */
export const DEFAULT_COMPACTION_RESERVE_TOKENS = 16_384;

const DEFAULT_SMALL_WINDOW_THRESHOLD_RATIO = 0.75;

export interface CompactionThresholdInput {
  readonly contextWindow: number | null | undefined;
  readonly reserveTokens?: number | null | undefined;
  readonly thresholdRatio?: number | null | undefined;
  readonly autoCompactThreshold?: number | null | undefined;
}

export interface CompactionThresholdCheckInput extends CompactionThresholdInput {
  readonly usedTokens: number | null | undefined;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Computes the effective token threshold at which a model's context window becomes eligible for
 * compaction. Returns `null` when the model context window or explicit constraint is unknown or
 * invalid, never falling back to a hardcoded window size.
 */
export function effectiveCompactionThreshold(input: CompactionThresholdInput): number | null {
  if (!isFinitePositive(input.contextWindow)) {
    return null;
  }
  const contextWindow = Math.floor(input.contextWindow);

  if (input.autoCompactThreshold != null) {
    if (!isFinitePositive(input.autoCompactThreshold)) {
      return null;
    }
    return Math.min(Math.floor(input.autoCompactThreshold), contextWindow);
  }

  let ratioThreshold: number | null = null;
  if (input.thresholdRatio != null) {
    if (
      typeof input.thresholdRatio !== "number" ||
      !Number.isFinite(input.thresholdRatio) ||
      input.thresholdRatio <= 0 ||
      input.thresholdRatio > 1
    ) {
      return null;
    }
    ratioThreshold = Math.floor(contextWindow * input.thresholdRatio);
    if (ratioThreshold <= 0) {
      return null;
    }
  }

  let reserveThreshold: number | null = null;
  if (input.reserveTokens != null) {
    if (!isFiniteNonNegative(input.reserveTokens)) {
      return null;
    }
    const candidate = Math.floor(contextWindow - input.reserveTokens);
    if (candidate <= 0) {
      return null;
    }
    reserveThreshold = candidate;
  } else if (ratioThreshold === null) {
    const candidate = Math.floor(contextWindow - DEFAULT_COMPACTION_RESERVE_TOKENS);
    reserveThreshold =
      candidate > 0
        ? candidate
        : Math.max(1, Math.floor(contextWindow * DEFAULT_SMALL_WINDOW_THRESHOLD_RATIO));
  }

  if (reserveThreshold !== null && ratioThreshold !== null) {
    return Math.min(reserveThreshold, ratioThreshold);
  }
  return ratioThreshold ?? reserveThreshold;
}

/**
 * Returns `true` only when both `usedTokens` and `contextWindow` are known and `usedTokens` meets
 * the effective compaction threshold. Unknown usage is never coerced to `0`.
 */
export function isCompactionThresholdMet(input: CompactionThresholdCheckInput): boolean {
  if (!isFiniteNonNegative(input.usedTokens)) {
    return false;
  }
  const threshold = effectiveCompactionThreshold(input);
  return threshold !== null && input.usedTokens >= threshold;
}
