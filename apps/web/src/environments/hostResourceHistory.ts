import * as DateTime from "effect/DateTime";

export const HOST_RESOURCE_HISTORY_INPUT = { windowMs: 15 * 60_000, bucketMs: 30_000 } as const;

export interface HostResourceSeriesInput {
  readonly readAt: DateTime.Utc;
  readonly windowMs: number;
  readonly bucketMs: number;
  readonly retainedSampleCount: number;
  readonly nativeStatus: string | null;
  readonly buckets: ReadonlyArray<{
    readonly startedAt: DateTime.Utc;
    readonly endedAt: DateTime.Utc;
    readonly sampleCount?: number;
    readonly avgCpuPercent: number;
    readonly maxRssBytes: number;
  }>;
}

export interface HostRssBucket {
  readonly startMs: number;
  readonly endMs: number;
  readonly bytes: number | null;
}

export interface HostRssHistory {
  readonly readAtMs: number;
  readonly windowMs: number;
  readonly bucketMs: number;
  readonly buckets: readonly HostRssBucket[];
}

export const historyInput = (
  h:
    | (Omit<HostResourceSeriesInput, "nativeStatus"> & {
        readonly health?: { readonly native: { readonly status: string } };
      })
    | null,
): HostResourceSeriesInput | null =>
  h
    ? {
        readAt: h.readAt,
        windowMs: h.windowMs,
        bucketMs: h.bucketMs,
        retainedSampleCount: h.retainedSampleCount,
        nativeStatus: h.health?.native.status ?? null,
        buckets: h.buckets,
      }
    : null;

const finiteOrNull = (value: number | null) =>
  value !== null && Number.isFinite(value) && value >= 0 ? value : null;

export function seriesFromHistory(history: HostResourceSeriesInput | null, failed: boolean) {
  const unknown = { state: "unknown" as const, cpu: [], rss: null };
  if (failed || history === null || history.windowMs <= 0 || history.bucketMs <= 0) return unknown;
  const readAtMs = DateTime.toEpochMillis(history.readAt);
  const buckets = history.buckets.flatMap((b) => {
    const startMs = DateTime.toEpochMillis(b.startedAt);
    const endMs = DateTime.toEpochMillis(b.endedAt);
    if (startMs >= endMs || startMs < readAtMs - history.windowMs || endMs > readAtMs) return [];
    // Legacy peers used zero-filled buckets without sampleCount. Positive RSS
    // implies a sample; zero on its own does not.
    const seen = b.sampleCount === undefined ? b.maxRssBytes > 0 : b.sampleCount > 0;
    return [
      {
        startMs,
        endMs,
        bytes: seen ? finiteOrNull(b.maxRssBytes) : null,
        cpuPercent: seen ? finiteOrNull(b.avgCpuPercent) : null,
      },
    ];
  });
  if (history.retainedSampleCount === 0 || !buckets.some((bucket) => bucket.bytes !== null)) {
    return history.nativeStatus === "unavailable" || history.nativeStatus === "stopped"
      ? unknown
      : { state: "empty" as const, cpu: [], rss: null };
  }
  return {
    state: "ready" as const,
    cpu: buckets.map((b) => b.cpuPercent),
    rss: {
      readAtMs,
      windowMs: history.windowMs,
      bucketMs: history.bucketMs,
      buckets,
    },
  };
}
