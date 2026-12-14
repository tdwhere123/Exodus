import type { HostRssHistory } from "~/environments/hostResourceHistory";

export type TrendMetric = "memory" | "cpu" | "gpu";
export type HistoryMetric = Exclude<TrendMetric, "gpu">;

type Interval = { readonly startMs: number; readonly endMs: number };
type TrendPoint = Interval & { readonly value: number; readonly centerMs: number };

export const TREND_WIDTH = 600;
export const TREND_HEIGHT = 86;

/** Empty or absent buckets are both gaps. A measured zero is a point, not a gap. */
export function buildHostTrend(
  history: HostRssHistory,
  cpu: readonly (number | null)[],
  metric: HistoryMetric,
) {
  const startMs = history.readAtMs - history.windowMs;
  let cursor = startMs;
  const gaps: Interval[] = [];
  const segments: TrendPoint[][] = [];
  let active: TrendPoint[] | null = null;
  const gap = (endMs: number) => {
    if (endMs <= cursor) return;
    const prev = gaps.at(-1);
    if (prev?.endMs === cursor) gaps[gaps.length - 1] = { startMs: prev.startMs, endMs };
    else gaps.push({ startMs: cursor, endMs });
    cursor = endMs;
    active = null;
  };

  const buckets = history.buckets
    .map((bucket, i) => ({ ...bucket, value: metric === "cpu" ? (cpu[i] ?? null) : bucket.bytes }))
    .sort((a, b) => a.startMs - b.startMs);

  for (const bucket of buckets) {
    if (bucket.endMs <= cursor) continue;
    gap(bucket.startMs);
    if (bucket.value === null) {
      gap(bucket.endMs);
      continue;
    }
    const start = cursor;
    const end = bucket.endMs;
    const point = { startMs: start, endMs: end, centerMs: (start + end) / 2, value: bucket.value };
    if (active === null) {
      active = [];
      segments.push(active);
    }
    active.push(point);
    cursor = end;
  }
  gap(history.readAtMs);
  const last = segments.at(-1)?.at(-1) ?? null;
  const peak = last
    ? segments.reduce((max, span) => span.reduce((n, point) => Math.max(n, point.value), max), 0)
    : null;
  const scale = Math.max(peak ?? 0, 1);
  const x = (ms: number) => ((ms - startMs) / history.windowMs) * TREND_WIDTH;
  const y = (value: number) => 3 + (1 - value / scale) * (TREND_HEIGHT - 7);
  return { startMs, endMs: history.readAtMs, last, peak, gaps, segments, x, y };
}

export function hostTrendFormat(
  metric: HistoryMetric,
  peak: number,
  locale: string | undefined,
): { readonly format: (value: number) => string; readonly unit: string } {
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: metric === "cpu" ? 1 : 2 });
  if (metric === "cpu") return { format: (value) => format.format(value), unit: "%" };
  const units = ["B", "KiB", "MiB", "GiB", "TiB"] as const;
  const index = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(peak, 1)) / 10));
  const unit = units[index]!;
  const factor = 1024 ** index;
  return { format: (value) => format.format(value / factor), unit };
}
