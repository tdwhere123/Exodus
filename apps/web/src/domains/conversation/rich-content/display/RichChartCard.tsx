import type { RichChartComponent, RichChartSeries } from "@exodus/contracts/content";
import { T, useGT } from "gt-react";
import { useId, useState, type CSSProperties } from "react";

import { cn } from "~/ui/cn";

import { UNKNOWN_DISPLAY_VALUE } from "./richDisplayFormat";
import "../rich-content.css";

export interface RichChartCardProps {
  readonly component: RichChartComponent;
  readonly className?: string | undefined;
}

const [SVG_WIDTH, SVG_HEIGHT] = [520, 184];
const [PAD_LEFT, PAD_RIGHT, PAD_TOP, PAD_BOTTOM] = [46, 14, 12, 26];
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

interface NiceAxisScale {
  readonly min: number;
  readonly max: number;
  readonly ticks: ReadonlyArray<number>;
}

interface KeyedLabelPoint {
  readonly index: number;
  readonly label: string;
  readonly pointKey: string;
}

interface VisibleSeriesEntry {
  readonly series: RichChartSeries;
  readonly seriesIndex: number;
  readonly seriesKey: string;
  readonly colorVar: string;
}

function seriesColorVar(index: number): string {
  return `var(--ex-graph-${(index % 6) + 1})`;
}

function buildKeyedLabels(labels: readonly string[]): ReadonlyArray<KeyedLabelPoint> {
  const counts = new Map<string, number>();
  return labels.map((label, index) => {
    const seen = (counts.get(label) ?? 0) + 1;
    counts.set(label, seen);
    return { index, label, pointKey: seen === 1 ? label : `${label}#${seen}` };
  });
}

function buildSeriesEntries(
  seriesList: readonly RichChartSeries[],
): ReadonlyArray<VisibleSeriesEntry> {
  const counts = new Map<string, number>();
  return seriesList.map((series, seriesIndex) => {
    const base = series.seriesId ?? series.label;
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return {
      series,
      seriesIndex,
      seriesKey: seen === 1 ? base : `${base}#${seen}`,
      colorVar: seriesColorVar(seriesIndex),
    };
  });
}

function buildDonutModel(
  points: ReadonlyArray<KeyedLabelPoint>,
  values: readonly (number | null)[],
  circumference: number,
) {
  let total = 0;
  let positiveCount = 0;
  for (const val of values) {
    if (val !== null && Number.isFinite(val) && val > 0) {
      total += val;
      positiveCount += 1;
    }
  }
  const gapPx = positiveCount > 1 ? 2.4 : 0;
  let cumulativeRatio = 0;
  const slices = points.map((pt) => {
    const val = values[pt.index] ?? null;
    const ratio = val !== null && Number.isFinite(val) && val > 0 && total > 0 ? val / total : 0;
    const dashOffset = -cumulativeRatio * circumference;
    cumulativeRatio += ratio;
    return {
      idx: pt.index,
      sliceKey: pt.pointKey,
      label: pt.label,
      val,
      ratio,
      arcLen: ratio > 0 ? Math.max(1.5, ratio * circumference - gapPx) : 0,
      dashOffset,
      colorVar: seriesColorVar(pt.index),
    };
  });
  return { total, slices };
}

function formatAxisTick(value: number): string {
  if (Object.is(value, -0) || Math.abs(value) < 1e-12) return "0";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`;
  if (abs >= 10_000) return `${Number((value / 1_000).toFixed(1))}k`;
  return Math.abs(value - Math.round(value)) < 1e-9
    ? String(Math.round(value))
    : String(Number(value.toFixed(2)));
}

function formatChartValue(value: number | null | undefined, unit?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return UNKNOWN_DISPLAY_VALUE;
  }
  const numText =
    Math.abs(value - Math.round(value)) < 1e-9
      ? String(Math.round(value))
      : String(Number(value.toFixed(2)));
  const trimmedUnit = unit?.trim() ?? "";
  if (trimmedUnit.length === 0) return numText;
  return /^[%°/]/u.test(trimmedUnit) ? `${numText}${trimmedUnit}` : `${numText} ${trimmedUnit}`;
}

function computeNiceScale(visibleSeries: ReadonlyArray<VisibleSeriesEntry>): NiceAxisScale {
  const finite: number[] = [];
  for (const entry of visibleSeries) {
    for (const v of entry.series.values) {
      if (v !== null && Number.isFinite(v)) finite.push(v);
    }
  }
  if (finite.length === 0) return { min: 0, max: 1, ticks: [0, 0.5, 1] };
  const rawMin = Math.min(...finite);
  const rawMax = Math.max(...finite);
  const domainMin = rawMin >= 0 ? 0 : rawMin;
  const domainMax = rawMax <= 0 ? 0 : rawMax > 0 ? rawMax : 1;
  const roughStep = (domainMax - domainMin || 1) / 3;
  const magnitude = 10 ** Math.floor(Math.log10(Math.abs(roughStep)));
  const residual = roughStep / magnitude;
  const mult =
    residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 2.5 ? 2.5 : residual <= 5 ? 5 : 10;
  const step = mult * magnitude;
  const niceMin = domainMin >= 0 ? 0 : Math.floor(domainMin / step) * step;
  const rawNiceMax = domainMax <= 0 ? 0 : Math.ceil(domainMax / step) * step;
  const niceMax = rawNiceMax === niceMin ? niceMin + step : rawNiceMax;
  const stepCount = Math.min(5, Math.max(1, Math.round((niceMax - niceMin) / step)));
  const ticks = Array.from({ length: stepCount + 1 }, (_, idx) =>
    Number((niceMin + idx * step).toFixed(8)),
  );
  return { min: niceMin, max: ticks[ticks.length - 1] ?? niceMax, ticks };
}

function selectSparseTickIndices(count: number, maxTicks = 6): ReadonlyArray<number> {
  if (count <= 0) return [];
  if (count <= maxTicks) return Array.from({ length: count }, (_, idx) => idx);
  const stride = Math.ceil((count - 1) / (maxTicks - 1));
  const indices: number[] = [];
  for (let idx = 0; idx < count; idx += stride) indices.push(idx);
  const last = indices[indices.length - 1];
  if (last !== count - 1) {
    if (last !== undefined && count - 1 - last < stride * 0.55) indices.pop();
    indices.push(count - 1);
  }
  return indices;
}

function CartesianPlot(props: {
  readonly component: RichChartComponent;
  readonly points: ReadonlyArray<KeyedLabelPoint>;
  readonly visibleSeries: ReadonlyArray<VisibleSeriesEntry>;
  readonly activeIndex: number | null;
  readonly onActiveIndexChange: (index: number | null) => void;
  readonly gradientPrefix: string;
}) {
  const { component, points, visibleSeries, activeIndex, onActiveIndexChange, gradientPrefix } =
    props;
  const gt = useGT();
  const isBar = component.chartType === "bar";
  const isArea = component.chartType === "area";
  const pointCount = points.length;
  const scale = computeNiceScale(visibleSeries);
  const scaleSpan = scale.max - scale.min || 1;
  const yAt = (val: number) =>
    PAD_TOP + PLOT_HEIGHT - ((val - scale.min) / scaleSpan) * PLOT_HEIGHT;
  const yZero = yAt(Math.max(scale.min, Math.min(scale.max, 0)));
  const bandWidth = PLOT_WIDTH / Math.max(1, pointCount);
  const xPointAt = (idx: number) =>
    isBar
      ? PAD_LEFT + (idx + 0.5) * bandWidth
      : pointCount <= 1
        ? PAD_LEFT + PLOT_WIDTH / 2
        : PAD_LEFT + (idx / (pointCount - 1)) * PLOT_WIDTH;
  const xTicks = selectSparseTickIndices(pointCount);
  const seriesCount = Math.max(1, visibleSeries.length);
  const barGap = seriesCount > 1 ? 2 : 0;
  const groupWidth = Math.min(bandWidth * 0.72, seriesCount * 28);
  const barWidth = Math.max(2, (groupWidth - barGap * (seriesCount - 1)) / seriesCount);

  return (
    <svg
      aria-label={component.title ?? gt("Chart")}
      data-slot="rich-chart-svg"
      onMouseLeave={() => onActiveIndexChange(null)}
      role="img"
      viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
      width="100%"
    >
      {isArea && (
        <defs>
          {visibleSeries.map((entry) => (
            <linearGradient
              id={`${gradientPrefix}-area-${entry.seriesIndex}`}
              key={entry.seriesKey}
              x1="0"
              x2="0"
              y1="0"
              y2="1"
            >
              <stop offset="0%" stopOpacity="0.22" style={{ stopColor: entry.colorVar }} />
              <stop offset="100%" stopOpacity="0.01" style={{ stopColor: entry.colorVar }} />
            </linearGradient>
          ))}
        </defs>
      )}
      {scale.ticks.map((tick) => {
        const y = yAt(tick);
        return (
          <g key={tick}>
            <line
              data-slot="rich-chart-gridline"
              strokeDasharray={tick === 0 && (isBar || scale.min < 0) ? undefined : "3 3"}
              strokeWidth={1}
              x1={PAD_LEFT}
              x2={SVG_WIDTH - PAD_RIGHT}
              y1={y}
              y2={y}
            />
            <text
              data-slot="rich-chart-axis-label"
              dominantBaseline="middle"
              textAnchor="end"
              x={PAD_LEFT - 7}
              y={y}
            >
              {formatAxisTick(tick)}
            </text>
          </g>
        );
      })}
      {!isBar && activeIndex !== null && activeIndex < pointCount && (
        <line
          data-slot="rich-chart-crosshair"
          strokeWidth={1}
          x1={xPointAt(activeIndex)}
          x2={xPointAt(activeIndex)}
          y1={PAD_TOP}
          y2={PAD_TOP + PLOT_HEIGHT}
        />
      )}

      {isBar
        ? points.map((pt) => {
            const bandStart = PAD_LEFT + pt.index * bandWidth;
            const groupStart = bandStart + (bandWidth - groupWidth) / 2;
            return (
              <g key={pt.pointKey}>
                {activeIndex === pt.index && (
                  <rect
                    data-slot="rich-chart-hover-band"
                    fill="var(--ex-well-bg)"
                    height={PLOT_HEIGHT}
                    rx={5}
                    width={Math.max(4, bandWidth - 4)}
                    x={bandStart + 2}
                    y={PAD_TOP}
                  />
                )}
                {visibleSeries.map((entry, sPos) => {
                  const val = entry.series.values[pt.index];
                  if (val === null || val === undefined || !Number.isFinite(val)) return null;
                  const valY = yAt(val);
                  const height = val === 0 ? 0 : Math.max(1.5, Math.abs(yZero - valY));
                  return (
                    <rect
                      data-series-index={entry.seriesIndex}
                      data-slot="rich-chart-bar"
                      height={height}
                      key={entry.seriesKey}
                      rx={Math.min(4, barWidth / 2)}
                      style={{ "--series-color": entry.colorVar } as CSSProperties}
                      width={barWidth}
                      x={groupStart + sPos * (barWidth + barGap)}
                      y={val >= 0 ? valY : yZero}
                    />
                  );
                })}
              </g>
            );
          })
        : visibleSeries.map((entry) => {
            const runs: Array<Array<{ index: number; pointKey: string; x: number; y: number }>> =
              [];
            let run: Array<{ index: number; pointKey: string; x: number; y: number }> = [];
            for (const pt of points) {
              const val = entry.series.values[pt.index];
              if (val === null || val === undefined || !Number.isFinite(val)) {
                if (run.length > 0) runs.push(run);
                run = [];
              } else {
                run.push({
                  index: pt.index,
                  pointKey: pt.pointKey,
                  x: xPointAt(pt.index),
                  y: yAt(val),
                });
              }
            }
            if (run.length > 0) runs.push(run);
            const multiRuns = runs.filter((seg) => seg.length >= 2);
            return (
              <g
                data-series-index={entry.seriesIndex}
                data-slot="rich-chart-series-group"
                key={entry.seriesKey}
                style={{ "--series-color": entry.colorVar } as CSSProperties}
              >
                {isArea &&
                  multiRuns.map((seg) => {
                    const coords = seg
                      .map((p) => `L ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
                      .join(" ");
                    return (
                      <path
                        d={`M ${seg[0]!.x.toFixed(2)} ${yZero.toFixed(2)} ${coords} L ${seg[seg.length - 1]!.x.toFixed(2)} ${yZero.toFixed(2)} Z`}
                        data-slot="rich-chart-area"
                        fill={`url(#${gradientPrefix}-area-${entry.seriesIndex})`}
                        key={`area-${seg[0]!.pointKey}`}
                      />
                    );
                  })}
                {multiRuns.map((seg) => (
                  <path
                    d={seg
                      .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
                      .join(" ")}
                    data-slot="rich-chart-line"
                    fill="none"
                    key={`line-${seg[0]!.pointKey}`}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2.2}
                  />
                ))}
                {runs.flatMap((seg) =>
                  seg.map((pt) => {
                    const isActive = activeIndex === pt.index;
                    if (!isActive && pointCount > 14 && seg.length > 1) return null;
                    return (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        data-active={isActive ? "true" : undefined}
                        data-slot="rich-chart-dot"
                        key={pt.pointKey}
                        r={isActive ? 4.5 : 3}
                        stroke="var(--ex-surface)"
                        strokeWidth={isActive ? 2 : 1.5}
                      />
                    );
                  }),
                )}
              </g>
            );
          })}
      {xTicks.map((tickIdx) => {
        const pt = points[tickIdx];
        if (!pt) return null;
        const anchor =
          !isBar && pointCount > 1 && tickIdx === 0
            ? "start"
            : !isBar && pointCount > 1 && tickIdx === pointCount - 1
              ? "end"
              : "middle";
        return (
          <text
            data-slot="rich-chart-axis-label"
            key={pt.pointKey}
            textAnchor={anchor}
            x={xPointAt(tickIdx)}
            y={SVG_HEIGHT - 6}
          >
            {pt.label}
          </text>
        );
      })}
      {points.map((pt) => {
        const hitX = isBar
          ? PAD_LEFT + pt.index * bandWidth
          : Math.max(PAD_LEFT, xPointAt(pt.index) - bandWidth / 2);
        const hitW = isBar
          ? bandWidth
          : Math.max(6, Math.min(SVG_WIDTH - PAD_RIGHT, xPointAt(pt.index) + bandWidth / 2) - hitX);
        return (
          <rect
            aria-label={pt.label}
            data-slot="rich-chart-hit-col"
            fill="transparent"
            height={PLOT_HEIGHT}
            key={pt.pointKey}
            onBlur={() => onActiveIndexChange(null)}
            onFocus={() => onActiveIndexChange(pt.index)}
            onMouseEnter={() => onActiveIndexChange(pt.index)}
            tabIndex={0}
            width={hitW}
            x={hitX}
            y={PAD_TOP}
          />
        );
      })}
    </svg>
  );
}

interface HorizontalBarScale {
  readonly magnitude: number;
  readonly normalizedSpan: number;
  readonly zeroPercent: number | null;
}

function HorizontalBarTrackRow(props: {
  readonly rowSlot: "rich-chart-hbar-row" | "rich-chart-hbar-subrow";
  readonly labelSlot: "rich-chart-hbar-label" | "rich-chart-hbar-series-name";
  readonly label: string;
  readonly raw: number | null;
  readonly scale: HorizontalBarScale;
  readonly colorVar: string;
  readonly unit?: string | undefined;
}) {
  const { rowSlot, labelSlot, label, raw, scale, colorVar, unit } = props;
  const isKnown = raw !== null && Number.isFinite(raw);
  const { magnitude, normalizedSpan, zeroPercent } = scale;
  const delta = isKnown && magnitude > 0 ? (raw / magnitude / normalizedSpan) * 100 : 0;
  const extent = Math.abs(delta);
  const fillStyle = {
    inlineSize: `${zeroPercent === null ? Math.round(extent * 10) / 10 : extent}%`,
    insetInlineStart:
      zeroPercent === null ? undefined : `${Math.max(0, zeroPercent + Math.min(0, delta))}%`,
    "--series-color": colorVar,
  } as CSSProperties;
  return (
    <div data-slot={rowSlot}>
      <span data-slot={labelSlot}>{label}</span>
      <div aria-hidden="true" data-slot="rich-chart-hbar-track">
        {isKnown && <div data-slot="rich-chart-hbar-fill" style={fillStyle} />}
      </div>
      <span
        data-ex-tabular=""
        data-slot="rich-chart-hbar-value"
        data-unknown={isKnown ? undefined : "true"}
      >
        {formatChartValue(raw, unit)}
      </span>
    </div>
  );
}

function HorizontalBarPlot({
  component,
  points,
  visibleSeries,
}: {
  readonly component: RichChartComponent;
  readonly points: ReadonlyArray<KeyedLabelPoint>;
  readonly visibleSeries: ReadonlyArray<VisibleSeriesEntry>;
}) {
  let min = 0;
  let max = 0;
  for (const entry of visibleSeries) {
    for (const value of entry.series.values) {
      if (value === null || !Number.isFinite(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  // Normalize before subtracting bounds so even large finite mixed-sign values share a scale.
  const magnitude = Math.max(-min, max);
  const lower = magnitude > 0 ? min / magnitude : 0;
  const normalizedSpan = magnitude > 0 ? max / magnitude - lower : 1;
  const zeroPercent = min < 0 ? (-lower / normalizedSpan) * 100 : null;
  const scale: HorizontalBarScale = { magnitude, normalizedSpan, zeroPercent };

  return (
    <div
      data-hbar-signed={zeroPercent === null ? undefined : "true"}
      data-slot="rich-chart-hbar-list"
      style={
        zeroPercent === null ? undefined : ({ "--hbar-zero": `${zeroPercent}%` } as CSSProperties)
      }
    >
      {points.map((pt) => {
        if (visibleSeries.length === 1) {
          const only = visibleSeries[0]!;
          return (
            <HorizontalBarTrackRow
              colorVar={only.colorVar}
              key={pt.pointKey}
              label={pt.label}
              labelSlot="rich-chart-hbar-label"
              raw={only.series.values[pt.index] ?? null}
              rowSlot="rich-chart-hbar-row"
              scale={scale}
              unit={component.unit}
            />
          );
        }
        return (
          <div data-slot="rich-chart-hbar-group" key={pt.pointKey}>
            <span data-slot="rich-chart-hbar-label">{pt.label}</span>
            <div data-slot="rich-chart-hbar-subrows">
              {visibleSeries.map((entry) => (
                <HorizontalBarTrackRow
                  colorVar={entry.colorVar}
                  key={entry.seriesKey}
                  label={entry.series.label}
                  labelSlot="rich-chart-hbar-series-name"
                  raw={entry.series.values[pt.index] ?? null}
                  rowSlot="rich-chart-hbar-subrow"
                  scale={scale}
                  unit={component.unit}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DonutPlot(props: {
  readonly component: RichChartComponent;
  readonly points: ReadonlyArray<KeyedLabelPoint>;
  readonly activeIndex: number | null;
  readonly onActiveIndexChange: (index: number | null) => void;
}) {
  const { component, points, activeIndex, onActiveIndexChange } = props;
  const gt = useGT();
  const radius = 48;
  const circumference = 2 * Math.PI * radius;
  const { total, slices } = buildDonutModel(
    points,
    component.series[0]?.values ?? [],
    circumference,
  );
  const activeSlice = activeIndex !== null ? slices[activeIndex] : undefined;

  return (
    <div data-slot="rich-chart-donut-layout" onMouseLeave={() => onActiveIndexChange(null)}>
      <div data-slot="rich-chart-donut-stage">
        <svg
          aria-label={component.title ?? gt("Chart")}
          data-slot="rich-chart-donut-svg"
          role="img"
          viewBox="0 0 132 132"
        >
          <circle
            cx={66}
            cy={66}
            data-slot="rich-chart-donut-track"
            fill="none"
            r={radius}
            stroke="var(--ex-well-bg)"
            strokeWidth={16}
          />
          <g transform="rotate(-90 66 66)">
            {slices.map((slice) => {
              if (slice.arcLen <= 0) return null;
              const isActive = activeIndex === slice.idx;
              return (
                <circle
                  cx={66}
                  cy={66}
                  data-active={isActive ? "true" : undefined}
                  data-slot="rich-chart-donut-slice"
                  fill="none"
                  key={slice.sliceKey}
                  onMouseEnter={() => onActiveIndexChange(slice.idx)}
                  r={radius}
                  strokeDasharray={`${slice.arcLen.toFixed(2)} ${circumference.toFixed(2)}`}
                  strokeDashoffset={slice.dashOffset.toFixed(2)}
                  strokeWidth={isActive ? 18 : 16}
                  style={{ "--series-color": slice.colorVar } as CSSProperties}
                />
              );
            })}
          </g>
        </svg>
        <div data-slot="rich-chart-donut-center">
          <span data-slot="rich-chart-donut-center-label">
            {activeSlice ? activeSlice.label : <T>Total</T>}
          </span>
          <span data-ex-tabular="" data-slot="rich-chart-donut-center-value">
            {formatChartValue(activeSlice ? activeSlice.val : total, component.unit)}
          </span>
        </div>
      </div>

      <div data-slot="rich-chart-donut-legend">
        {slices.map((slice) => {
          const isKnown = slice.val !== null && Number.isFinite(slice.val);
          const pctText = isKnown && total > 0 ? `${Math.round(slice.ratio * 100)}%` : null;
          return (
            <button
              data-active={activeIndex === slice.idx ? "true" : undefined}
              data-slot="rich-chart-donut-item"
              key={slice.sliceKey}
              onBlur={() => onActiveIndexChange(null)}
              onFocus={() => onActiveIndexChange(slice.idx)}
              onMouseEnter={() => onActiveIndexChange(slice.idx)}
              style={{ "--series-color": slice.colorVar } as CSSProperties}
              type="button"
            >
              <span aria-hidden="true" data-slot="rich-chart-swatch" />
              <span data-slot="rich-chart-donut-item-label">{slice.label}</span>
              <span data-ex-tabular="" data-slot="rich-chart-donut-item-value">
                {formatChartValue(slice.val, component.unit)}
              </span>
              {pctText !== null && (
                <span data-ex-tabular="" data-slot="rich-chart-donut-item-pct">
                  {pctText}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function RichChartCard({ component, className }: RichChartCardProps) {
  const gt = useGT();
  const gradientPrefix = useId().replace(/[^a-zA-Z0-9_-]/gu, "");
  const [hiddenSeriesIndices, setHiddenSeriesIndices] = useState<ReadonlyArray<number>>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const isDonut = component.chartType === "donut";
  const isCartesianSvg =
    component.chartType === "line" ||
    component.chartType === "area" ||
    component.chartType === "bar";
  const headingTitle = component.title ?? gt("Chart");
  const points = buildKeyedLabels(component.labels);
  const allSeriesEntries = buildSeriesEntries(component.series);
  const visibleSeries = isDonut
    ? allSeriesEntries
    : allSeriesEntries.filter((entry) => !hiddenSeriesIndices.includes(entry.seriesIndex));

  const toggleSeries = (seriesIndex: number) => {
    setHiddenSeriesIndices((current) => {
      if (current.includes(seriesIndex)) return current.filter((idx) => idx !== seriesIndex);
      if (component.series.length - current.length <= 1) return current;
      return [...current, seriesIndex];
    });
  };

  const activeLabel =
    activeIndex !== null && activeIndex >= 0 && activeIndex < component.labels.length
      ? component.labels[activeIndex]
      : null;

  return (
    <section
      aria-label={headingTitle}
      className={cn(className)}
      data-chart-type={component.chartType}
      data-component-id={component.componentId}
      data-component-kind="chart"
      data-slot="rich-display-card"
    >
      <div data-slot="rich-card-header">
        <div data-slot="rich-chart-heading-stack">
          <div data-slot="rich-card-heading">
            <h4 data-slot="rich-card-title">{headingTitle}</h4>
            {component.unit !== undefined && (
              <span data-slot="rich-chart-unit-pill">{component.unit}</span>
            )}
          </div>
          {component.subtitle !== undefined && (
            <p data-slot="rich-chart-subtitle">{component.subtitle}</p>
          )}
        </div>

        {!isDonut && component.series.length > 1 && (
          <div data-slot="rich-chart-legend">
            {allSeriesEntries.map((entry) => {
              const hidden = hiddenSeriesIndices.includes(entry.seriesIndex);
              return (
                <button
                  aria-pressed={!hidden}
                  data-hidden={hidden ? "true" : undefined}
                  data-slot="rich-chart-legend-item"
                  key={entry.seriesKey}
                  onClick={() => toggleSeries(entry.seriesIndex)}
                  style={{ "--series-color": entry.colorVar } as CSSProperties}
                  type="button"
                >
                  <span aria-hidden="true" data-slot="rich-chart-swatch" />
                  <span>{entry.series.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {isCartesianSvg && (
        <div data-ex-tabular="" data-slot="rich-chart-readout">
          {activeLabel !== null && activeIndex !== null ? (
            <>
              <span data-slot="rich-chart-readout-label">{activeLabel}</span>
              {visibleSeries.map((entry) => (
                <span
                  data-slot="rich-chart-readout-item"
                  key={entry.seriesKey}
                  style={{ "--series-color": entry.colorVar } as CSSProperties}
                >
                  <span aria-hidden="true" data-slot="rich-chart-swatch" />
                  {visibleSeries.length > 1 && <span>{entry.series.label}:</span>}
                  <span data-slot="rich-chart-readout-value">
                    {formatChartValue(entry.series.values[activeIndex], component.unit)}
                  </span>
                </span>
              ))}
            </>
          ) : (
            <span data-slot="rich-chart-readout-idle">
              {component.labels.length > 1
                ? `${component.labels[0]} - ${component.labels[component.labels.length - 1]}`
                : component.labels[0]}
            </span>
          )}
        </div>
      )}

      {isCartesianSvg && (
        <CartesianPlot
          activeIndex={activeIndex}
          component={component}
          gradientPrefix={gradientPrefix}
          onActiveIndexChange={setActiveIndex}
          points={points}
          visibleSeries={visibleSeries}
        />
      )}

      {component.chartType === "horizontal_bar" && (
        <HorizontalBarPlot component={component} points={points} visibleSeries={visibleSeries} />
      )}

      {isDonut && (
        <DonutPlot
          activeIndex={activeIndex}
          component={component}
          onActiveIndexChange={setActiveIndex}
          points={points}
        />
      )}

      <ul className="sr-only" data-slot="rich-chart-a11y-summary">
        {allSeriesEntries.map((entry) => (
          <li key={entry.seriesKey}>
            {entry.series.label}:{" "}
            {points
              .map(
                (pt) =>
                  `${pt.label} ${formatChartValue(entry.series.values[pt.index], component.unit)}`,
              )
              .join(", ")}
          </li>
        ))}
      </ul>
    </section>
  );
}
