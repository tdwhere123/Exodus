import type { RichChartProps, RichChartSeries } from "@exodus/contracts/content";
import { useGT } from "gt-react";

const GRAPH_TONES = [
  "var(--ex-graph-1)",
  "var(--ex-graph-2)",
  "var(--ex-graph-3)",
  "var(--ex-graph-4)",
  "var(--ex-graph-5)",
  "var(--ex-graph-6)",
] as const;

export interface KeyedChartSeries {
  readonly entry: RichChartSeries;
  readonly key: string;
  readonly position: number;
}

export interface KeyedChartLabel {
  readonly label: string;
  readonly position: number;
  readonly key: string;
}

export function toneOf(index: number): string {
  return GRAPH_TONES[index % GRAPH_TONES.length]!;
}

export function formatChartNumber(value: number, unit?: string): string {
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return unit ? `${rounded} ${unit}` : rounded;
}

export function computeChartExtent(series: RichChartProps["series"], includeZero: boolean) {
  let min = includeZero ? 0 : Number.POSITIVE_INFINITY;
  let max = includeZero ? 0 : Number.NEGATIVE_INFINITY;
  for (const s of series) {
    for (const v of s.values) {
      if (v === null) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  if (min === max) {
    return min === 0 ? { min: 0, max: 1 } : { min: Math.min(0, min), max: Math.max(0, max * 1.1) };
  }
  return { min, max };
}

export function toKeyedLabels(labels: ReadonlyArray<string>): ReadonlyArray<KeyedChartLabel> {
  const seen = new Map<string, number>();
  return labels.map((label, position) => {
    const count = seen.get(label) ?? 0;
    seen.set(label, count + 1);
    return { label, position, key: JSON.stringify([label, count]) };
  });
}

export function toKeyedSeries(series: RichChartProps["series"]): ReadonlyArray<KeyedChartSeries> {
  const seen = new Map<string, number>();
  return series.map((entry, position) => {
    const base = entry.seriesId ?? entry.name;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { entry, position, key: JSON.stringify([base, count]) };
  });
}

export function buildLineSegments(
  values: ReadonlyArray<number | null>,
  keyedLabels: ReadonlyArray<KeyedChartLabel>,
  xFor: (idx: number) => number,
  yFor: (val: number) => number,
) {
  const segments: Array<
    Array<{
      readonly labelKey: string;
      readonly idx: number;
      readonly x: number;
      readonly y: number;
    }>
  > = [];
  let current: Array<{
    readonly labelKey: string;
    readonly idx: number;
    readonly x: number;
    readonly y: number;
  }> = [];

  for (const { key: labelKey, position: idx } of keyedLabels) {
    const val = values[idx];
    if (val === null || val === undefined) {
      if (current.length > 0) segments.push(current);
      current = [];
    } else {
      current.push({ labelKey, idx, x: xFor(idx), y: yFor(val) });
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export function ChartCardHeading({
  titleId,
  title,
  subtitle,
}: {
  readonly titleId: string;
  readonly title: string | undefined;
  readonly subtitle: string | undefined;
}) {
  if (!title && !subtitle) return null;
  return (
    <div data-slot="rich-card-heading">
      {title && (
        <h4 id={titleId} data-slot="rich-card-title">
          {title}
        </h4>
      )}
      {subtitle && <p data-slot="rich-card-subtitle">{subtitle}</p>}
    </div>
  );
}

export function nextChartPointIndex(
  key: string,
  current: number | null,
  count: number,
): number | null | undefined {
  if (count <= 0) return undefined;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return current === null ? 0 : Math.min(count - 1, current + 1);
    case "ArrowLeft":
    case "ArrowUp":
      return current === null ? count - 1 : Math.max(0, current - 1);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "Escape":
      return null;
    default:
      return undefined;
  }
}

export function ChartPointTargets({
  count,
  xFor,
  left,
  right,
  top,
  height,
  active,
  onHover,
  onPin,
}: {
  readonly count: number;
  readonly xFor: (index: number) => number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly height: number;
  readonly active: number | null;
  readonly onHover: (index: number) => void;
  readonly onPin: (index: number) => void;
}) {
  return (
    <g aria-hidden="true">
      {active !== null && active < count && (
        <line
          data-slot="rich-chart-crosshair"
          x1={xFor(active)}
          x2={xFor(active)}
          y1={top}
          y2={top + height}
          stroke="var(--ex-text-muted)"
          strokeOpacity="0.45"
          strokeDasharray="3 3"
          strokeWidth="1"
          pointerEvents="none"
        />
      )}
      {Array.from({ length: count }, (_, index) => {
        const start = index === 0 ? left : (xFor(index - 1) + xFor(index)) / 2;
        const end = index === count - 1 ? right : (xFor(index) + xFor(index + 1)) / 2;
        return (
          <rect
            key={index}
            data-slot="rich-chart-point-target"
            data-point-index={index}
            x={start}
            y={top}
            width={Math.max(1, end - start)}
            height={height}
            fill="transparent"
            onPointerEnter={() => onHover(index)}
            onPointerDown={() => onPin(index)}
            onClick={() => onPin(index)}
          />
        );
      })}
    </g>
  );
}

export function ChartHeaderReadout({
  labels,
  series,
  unit,
  active,
}: {
  readonly labels: ReadonlyArray<string>;
  readonly series: ReadonlyArray<KeyedChartSeries>;
  readonly unit: string | undefined;
  readonly active: number | null;
}) {
  const gt = useGT();
  if (active === null || active >= labels.length) return null;

  return (
    <div data-slot="rich-chart-header-readout" aria-hidden="true">
      <span data-slot="rich-chart-readout-label">{labels[active]}</span>
      {series.map(({ entry, key, position }) => {
        const value = entry.values[active];
        return (
          <span key={key} data-slot="rich-chart-readout-item" data-ex-tabular="">
            <span data-slot="rich-legend-swatch" style={{ background: toneOf(position) }} />
            {series.length > 1 && <span data-slot="rich-chart-readout-series">{entry.name}</span>}
            <span data-slot="rich-chart-readout-value">
              {value == null ? gt("No data") : unit ? `${value} ${unit}` : String(value)}
            </span>
          </span>
        );
      })}
    </div>
  );
}

export function ChartLiveRegion({
  statusId,
  labels,
  series,
  unit,
  active,
}: {
  readonly statusId: string;
  readonly labels: ReadonlyArray<string>;
  readonly series: ReadonlyArray<KeyedChartSeries>;
  readonly unit: string | undefined;
  readonly active: number | null;
}) {
  const gt = useGT();
  if (labels.length === 0) return null;
  const selected = active !== null && active < labels.length ? active : null;

  return (
    <div
      id={statusId}
      data-slot="rich-chart-sr-status"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {selected === null ? (
        gt("Use arrow keys to inspect data points.")
      ) : (
        <>
          <span>{labels[selected]}</span>
          {series.map(({ entry, key }) => {
            const value = entry.values[selected];
            return (
              <span key={key}>
                {" "}
                {entry.name}
                {" · "}
                {value == null ? gt("No data") : unit ? `${value} ${unit}` : String(value)}
              </span>
            );
          })}
        </>
      )}
    </div>
  );
}
