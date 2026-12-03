export type TriggerCoverageMode = "full_catchup" | "latest_snapshot" | "history_gap";
export interface TriggerCursorCoverage {
  readonly triggerId: string;
  readonly watermarkAt: string;
  readonly coverageMode: TriggerCoverageMode;
  readonly gapReason: string | null;
  readonly coveredFromAt: string | null;
  readonly coveredToAt: string | null;
  readonly gapFromAt: string | null;
  readonly gapToAt: string | null;
  readonly observedCount: number | null;
  readonly updatedAt: string;
}
export type TriggerCursorCoverageInput = Omit<TriggerCursorCoverage, "triggerId">;

export const encodeTriggerCursorState = (nextAt: string, coverage?: TriggerCursorCoverageInput) =>
  coverage === undefined ? nextAt : JSON.stringify({ at: nextAt, coverage });

export const decodeTriggerCursorState = (triggerId: string, raw: string) => {
  let at = raw;
  let parsed: Record<string, unknown> | undefined;
  if (raw.startsWith("{")) {
    try {
      const json = JSON.parse(raw) as { readonly at?: unknown; readonly coverage?: unknown };
      const c = json.coverage as Record<string, unknown> | undefined;
      if (
        typeof json.at === "string" &&
        c &&
        typeof c === "object" &&
        typeof c.watermarkAt === "string" &&
        typeof c.updatedAt === "string" &&
        (c.coverageMode === "full_catchup" ||
          c.coverageMode === "latest_snapshot" ||
          c.coverageMode === "history_gap")
      ) {
        at = json.at;
        parsed = c;
      }
    } catch {}
  }
  const str = (key: string, or: string | null = null) =>
    parsed && typeof parsed[key] === "string" ? (parsed[key] as string) : or;
  const coverage: TriggerCursorCoverage = {
    triggerId,
    watermarkAt: parsed ? (parsed.watermarkAt as string) : raw,
    coverageMode: (parsed?.coverageMode as TriggerCoverageMode | undefined) ?? "latest_snapshot",
    gapReason: str("gapReason"),
    coveredFromAt: str("coveredFromAt", parsed ? null : raw),
    coveredToAt: str("coveredToAt", parsed ? null : raw),
    gapFromAt: str("gapFromAt"),
    gapToAt: str("gapToAt"),
    observedCount: parsed && typeof parsed.observedCount === "number" ? parsed.observedCount : null,
    updatedAt: parsed ? (parsed.updatedAt as string) : raw,
  };
  return { at, coverage };
};
