/**
 * Soft budget hooks for CodingProfile tool use.
 * Does not replace Policy admission (EX-012); layers a per-profile call ceiling.
 */

export type CodingBudgetLimits = {
  /** Max structured/coding tool invocations for this profile instance. */
  readonly maxToolCalls?: number;
  /** Optional per-tool ceilings. */
  readonly maxCallsPerTool?: Readonly<Record<string, number>>;
};

export class CodingBudgetExceededError extends Error {
  readonly code = "coding_budget_exceeded" as const;
  readonly toolName: string;
  constructor(toolName: string, detail: string) {
    super(detail);
    this.name = "CodingBudgetExceededError";
    this.toolName = toolName;
  }
}

export type CodingBudgetTracker = {
  readonly limits: CodingBudgetLimits;
  readonly counts: Readonly<Record<string, number>>;
  totalCalls(): number;
  recordToolCall(toolName: string): void;
  assertWithinBudget(toolName: string): void;
};

export function createCodingBudgetTracker(
  limits: CodingBudgetLimits = {},
): CodingBudgetTracker {
  const counts: Record<string, number> = Object.create(null) as Record<string, number>;
  const tracker: CodingBudgetTracker = {
    limits,
    get counts() {
      return { ...counts };
    },
    totalCalls() {
      return Object.values(counts).reduce((a, b) => a + b, 0);
    },
    assertWithinBudget(toolName: string) {
      const total = tracker.totalCalls();
      if (limits.maxToolCalls !== undefined && total >= limits.maxToolCalls) {
        throw new CodingBudgetExceededError(
          toolName,
          `coding budget: maxToolCalls ${limits.maxToolCalls} reached`,
        );
      }
      const per = limits.maxCallsPerTool?.[toolName];
      const used = counts[toolName] ?? 0;
      if (per !== undefined && used >= per) {
        throw new CodingBudgetExceededError(
          toolName,
          `coding budget: maxCallsPerTool[${toolName}]=${per} reached`,
        );
      }
    },
    recordToolCall(toolName: string) {
      counts[toolName] = (counts[toolName] ?? 0) + 1;
    },
  };
  return tracker;
}
