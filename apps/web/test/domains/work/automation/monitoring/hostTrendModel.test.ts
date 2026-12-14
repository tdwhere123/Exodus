import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHostTrend,
  hostTrendFormat,
} from "~/domains/work/automation/monitoring/hostTrendModel";
import { seriesFromHistory } from "~/environments/hostResourceHistory";

describe("retained Host resource plot", () => {
  it("does not connect explicit empty or absent buckets and keeps a real measured zero", () => {
    const bucket = (i: number, bytes: number, cpu: number, count?: number) => ({
      startedAt: DateTime.makeUnsafe(i * 30_000),
      endedAt: DateTime.makeUnsafe((i + 1) * 30_000),
      maxRssBytes: bytes,
      avgCpuPercent: cpu,
      ...(count === undefined ? {} : { sampleCount: count }),
    });
    const read = seriesFromHistory(
      {
        readAt: DateTime.makeUnsafe(8 * 30_000),
        windowMs: 8 * 30_000,
        bucketMs: 30_000,
        retainedSampleCount: 6,
        nativeStatus: "running",
        buckets: [
          bucket(0, 41, 68, 2),
          bucket(1, 51, 104, 2),
          bucket(2, 15, 67, 0),
          // Present but legacy zero without a reliable sample count.
          bucket(3, 0, 0),
          // Bucket 4 is absent altogether.
          bucket(5, 63, 147, 1),
          bucket(6, 0, 0, 1),
        ],
      },
      false,
    );
    expect(read.state).toBe("ready");
    const memory = buildHostTrend(read.rss!, read.cpu, "memory");
    expect(memory.segments.map((segment) => segment.map(({ value }) => value))).toEqual([
      [41, 51],
      [63, 0],
    ]);
    expect(memory.gaps).toEqual([
      { startMs: 60_000, endMs: 150_000 },
      { startMs: 210_000, endMs: 240_000 },
    ]);
    expect(memory.last?.value).toBe(0);
    expect(memory.peak).toBe(63);
    const cpu = buildHostTrend(read.rss!, read.cpu, "cpu");
    expect(cpu.segments.map((segment) => segment.map(({ value }) => value))).toEqual([
      [68, 104],
      [147, 0],
    ]);
    expect(cpu.peak).toBe(147);
    expect(hostTrendFormat("cpu", 147, "en").unit).toBe("%");
    expect(hostTrendFormat("memory", 63, "en").unit).toBe("B");
    expect(hostTrendFormat("memory", 2 * 1024 ** 3, "en").unit).toBe("GiB");
  });
});
