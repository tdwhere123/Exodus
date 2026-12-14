import { T, useGT, useLocale } from "gt-react";
import { useId, useState, type CSSProperties } from "react";

import { Button } from "~/ui/primitives/button";
import type { HostRssBucket, HostRssHistory } from "../connected/diagnosticsProjection";
import { UNKNOWN_METRIC } from "../settingsTypes";
import "./hostRssHistoryChart.css";

const WIDTH = 1000;
const HEIGHT = 178;
const DIVISIONS = 4;
const RANGES = [5, 15] as const;
const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

function chartBuckets(history: HostRssHistory, startMs: number): HostRssBucket[] {
  const buckets: HostRssBucket[] = [];
  let cursor = startMs;
  for (const bucket of history.buckets.toSorted((a, b) => a.startMs - b.startMs)) {
    if (bucket.endMs <= cursor) continue;
    if (bucket.startMs > cursor)
      buckets.push({ startMs: cursor, endMs: bucket.startMs, bytes: null });
    buckets.push({ ...bucket, startMs: Math.max(cursor, bucket.startMs) });
    cursor = bucket.endMs;
  }
  if (cursor < history.readAtMs)
    buckets.push({ startMs: cursor, endMs: history.readAtMs, bytes: null });
  return buckets;
}

function splitBuckets(buckets: readonly HostRssBucket[]) {
  const spans: HostRssBucket[][] = [];
  for (const bucket of buckets) {
    const prev = spans.at(-1);
    if (prev?.length && (prev[0]!.bytes === null) === (bucket.bytes === null)) prev.push(bucket);
    else spans.push([bucket]);
  }
  return spans;
}

const center = (bucket: HostRssBucket) => (bucket.startMs + bucket.endMs) / 2;

function chartScale(buckets: readonly HostRssBucket[]) {
  const peak = Math.max(0, ...buckets.map((b) => b.bytes ?? 0));
  const unitIndex = Math.min(UNITS.length - 1, Math.floor(Math.log2(Math.max(peak, 1)) / 10));
  const factor = 1024 ** unitIndex;
  const target = Math.max(1 / DIVISIONS, peak / factor / DIVISIONS);
  const mag = 10 ** Math.floor(Math.log10(target));
  const step = ([1, 2, 2.5, 5, 10].find((n) => n >= target / mag) ?? 10) * mag;
  return {
    factor,
    unit: UNITS[unitIndex]!,
    ticks: Array.from({ length: DIVISIONS + 1 }, (_, index) => step * (DIVISIONS - index)),
    maxBytes: step * DIVISIONS * factor,
  };
}

/** Shows a retained history read. Range and inspection never request or collect samples. */
export function HostRssHistoryChart({ history }: { readonly history: HostRssHistory }) {
  const gt = useGT();
  const locale = useLocale();
  const id = useId();
  const [minutes, setMinutes] = useState<(typeof RANGES)[number]>(15);
  const [pickedAt, setPickedAt] = useState<number | null>(null);
  const [hoveredAt, setHoveredAt] = useState<number | null>(null);
  const snapshot = history;
  const duration = Math.min(minutes * 60_000, snapshot.windowMs);
  const startMs = snapshot.readAtMs - duration;
  const buckets = chartBuckets(snapshot, startMs);
  const spans = splitBuckets(buckets);
  const scale = chartScale(buckets);
  const latest = buckets.findLast((bucket) => bucket.bytes !== null);
  const cursorTime = hoveredAt ?? pickedAt;
  const selectedAt =
    cursorTime !== null && cursorTime >= startMs && cursorTime < snapshot.readAtMs
      ? cursorTime
      : null;
  const index = Math.max(
    0,
    selectedAt === null
      ? buckets.lastIndexOf(latest ?? buckets.at(-1)!)
      : buckets.findIndex((bucket) => selectedAt < bucket.endMs),
  );
  const selected = buckets[index]!;
  const x = (ms: number) => ((ms - startMs) / duration) * WIDTH;
  const y = (bytes: number) => HEIGHT * (1 - bytes / scale.maxBytes);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  });
  const detailTime = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  });
  const metric = (b: HostRssBucket) =>
    b.bytes === null ? gt("No sample") : `${number.format(b.bytes / scale.factor)} ${scale.unit}`;
  const interval = (b: HostRssBucket) =>
    `${detailTime.format(b.startMs)}–${detailTime.format(b.endMs)} UTC`;
  const pointStyle = (b: HostRssBucket): CSSProperties =>
    ({
      "--rss-x": `${(x(center(b)) / WIDTH) * 100}%`,
      "--rss-y": `${(y(b.bytes ?? 0) / HEIGHT) * 100}%`,
    }) as CSSProperties;
  const pointerTime = (clientX: number, rect: DOMRect) =>
    startMs + Math.max(0, Math.min(0.999999, (clientX - rect.left) / rect.width)) * duration;
  const clearSelection = () => {
    setPickedAt(null);
    setHoveredAt(null);
  };
  const dots = spans.flatMap((span) =>
    span.length === 1 && span[0]!.bytes !== null && span[0] !== latest ? span : [],
  );

  return (
    <figure data-rss="chart" data-slot="host-rss-history">
      <div data-rss="summary">
        <div>
          <figcaption data-rss="title">
            <T>Peak resident memory (RSS)</T>
          </figcaption>
          <div data-rss="reading">
            <strong data-slot="rss-peak">
              {latest?.bytes != null ? number.format(latest.bytes / scale.factor) : UNKNOWN_METRIC}
            </strong>
            <span>{scale.unit}</span>
          </div>
          <div data-rss="muted">
            {latest ? (
              <>
                <T>Last sampled bucket</T> · <time>{interval(latest)}</time>
              </>
            ) : (
              <T>No samples in this range</T>
            )}
          </div>
        </div>
        <div data-rss="controls">
          <div data-rss="ranges" role="group" aria-label={gt("History range")}>
            {RANGES.map((range) => (
              <Button
                key={range}
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={minutes === range}
                onClick={() => {
                  clearSelection();
                  setMinutes(range);
                }}
              >
                {gt("{minutes} min", { minutes: range })}
              </Button>
            ))}
          </div>
        </div>
      </div>

      <div data-rss="frame">
        <div data-rss="ticks" aria-hidden="true">
          {scale.ticks.map((tick) => (
            <span key={tick}>{number.format(tick)}</span>
          ))}
        </div>
        <div data-rss="plot">
          <svg
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={gt("Peak resident memory history")}
          >
            <defs>
              <linearGradient id={`${id}-shade`} x2="0" y2="1">
                <stop offset="0%" stopColor="currentColor" stopOpacity=".22" />
                <stop offset="100%" stopColor="currentColor" stopOpacity=".02" />
              </linearGradient>
              <pattern
                id={`${id}-hatch`}
                width="14"
                height="7"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(35)"
              >
                <path data-rss="hatch" d="M0 0v7" vectorEffect="non-scaling-stroke" />
              </pattern>
            </defs>
            {scale.ticks.map((tick) => (
              <path
                key={tick}
                data-rss="gridline"
                d={`M0 ${y(tick * scale.factor)}H${WIDTH}`}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {spans.map((span) => {
              const first = span[0]!;
              const final = span.at(-1)!;
              if (first.bytes === null) {
                return (
                  <rect
                    key={first.startMs}
                    data-rss-gap=""
                    x={x(first.startMs)}
                    y="0"
                    width={x(final.endMs) - x(first.startMs)}
                    height={HEIGHT}
                    fill={`url(#${id}-hatch)`}
                  />
                );
              }
              const line = span
                .map(
                  (bucket, i) => `${i === 0 ? "M" : "L"}${x(center(bucket))},${y(bucket.bytes!)}`,
                )
                .join(" ");
              return (
                <g key={first.startMs} data-rss-segment="">
                  {span.length > 1 ? (
                    <path
                      d={`${line} L${x(center(final))},${HEIGHT} H${x(center(first))} Z`}
                      fill={`url(#${id}-shade)`}
                    />
                  ) : null}
                  <path data-rss="line" d={line} vectorEffect="non-scaling-stroke" />
                </g>
              );
            })}
          </svg>
          {dots.map((bucket) => (
            <i key={bucket.startMs} data-rss="dot" style={pointStyle(bucket)} />
          ))}
          {latest ? <i data-rss="dot" data-rss-latest="" style={pointStyle(latest)} /> : null}
          <input
            type="range"
            min="0"
            max={buckets.length - 1}
            value={index}
            aria-label={gt("Inspect memory samples")}
            aria-valuetext={`${interval(selected)}: ${metric(selected)}`}
            aria-describedby={`${id}-instructions`}
            onChange={(e) => {
              const bucket = buckets[Number(e.currentTarget.value)];
              if (bucket) setPickedAt(center(bucket));
              setHoveredAt(null);
            }}
            onFocus={() => setPickedAt((current) => current ?? center(selected))}
            onPointerDown={(e) =>
              setPickedAt(pointerTime(e.clientX, e.currentTarget.getBoundingClientRect()))
            }
            onPointerMove={(e) =>
              e.pointerType !== "touch" &&
              setHoveredAt(pointerTime(e.clientX, e.currentTarget.getBoundingClientRect()))
            }
            onPointerLeave={() => setHoveredAt(null)}
          />
          {selectedAt !== null ? (
            <div data-rss="cursor" style={pointStyle(selected)} aria-hidden="true">
              {selected.bytes === null ? null : <i data-rss="dot" />}
              <div data-rss="tooltip" role="presentation">
                <time>{interval(selected)}</time>
                <strong>{metric(selected)}</strong>
              </div>
            </div>
          ) : null}
        </div>
        <div data-rss="time" aria-hidden="true">
          {[startMs, startMs + duration / 2, snapshot.readAtMs].map((value) => (
            <span key={value}>{clock.format(value)}</span>
          ))}
        </div>
      </div>
      <div data-rss="meta">
        <span>
          {gt("History read at {time}", { time: `${detailTime.format(snapshot.readAtMs)} UTC` })}
        </span>
        <span>
          <T>Hatched spans have no sample</T>
        </span>
      </div>
      <p id={`${id}-instructions`} data-rss="muted">
        <T>Point or use the arrow keys to inspect a bucket.</T>
      </p>
    </figure>
  );
}
