import type { RichChartProps } from "@exodus/contracts/content";
import { useGT } from "gt-react";
import { useId, useState } from "react";

import {
  buildLineSegments,
  ChartCardHeading,
  computeChartExtent,
  formatChartNumber,
  toKeyedLabels,
  toKeyedSeries,
  toneOf,
  type KeyedChartLabel,
  type KeyedChartSeries,
} from "./ChartInspection";

interface DonutSlice {
  readonly key: string;
  readonly label: string;
  readonly position: number;
  readonly value: number | null;
  readonly dash: number;
  readonly offset: number;
}

export function HorizontalBarChart({ component }: { readonly component: RichChartProps }) {
  const titleId = useId();
  const [active, setActive] = useState<number | null>(null);
  const extent = computeChartExtent(component.series, true);
  const span = Math.max(1e-6, extent.max - extent.min);
  const hasNegative = extent.min < 0;
  const zeroPct = hasNegative ? (-extent.min / span) * 100 : 0;
  const keyedLabels = toKeyedLabels(component.labels);

  return (
    <section
      data-slot="rich-chart-card"
      data-chart-type="horizontal_bar"
      data-component-id={component.id}
      aria-labelledby={component.title ? titleId : undefined}
    >
      {(component.title || component.subtitle) && (
        <header data-slot="rich-chart-header">
          <ChartCardHeading
            titleId={titleId}
            title={component.title}
            subtitle={component.subtitle}
          />
        </header>
      )}
      <div data-slot="rich-hbar-list">
        {keyedLabels.map(({ label, position, key }) => {
          const value = component.series[0]?.values[position] ?? null;
          const leftPct =
            value === null ? zeroPct : value >= 0 ? zeroPct : ((value - extent.min) / span) * 100;
          const widthPct = value === null ? 0 : (Math.abs(value) / span) * 100;
          return (
            <button
              key={key}
              type="button"
              data-slot="rich-hbar-row"
              data-active={active === position ? "true" : undefined}
              onMouseEnter={() => setActive(position)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(position)}
              onBlur={() => setActive(null)}
            >
              <span data-slot="rich-hbar-label">{label}</span>
              <span data-slot="rich-hbar-track">
                {hasNegative && (
                  <span data-slot="rich-hbar-zero" style={{ insetInlineStart: `${zeroPct}%` }} />
                )}
                <span
                  data-slot="rich-hbar-fill"
                  style={{
                    insetInlineStart: `${leftPct}%`,
                    inlineSize: `${Math.max(value === null ? 0 : 2, widthPct)}%`,
                    background: toneOf(0),
                  }}
                />
              </span>
              <span data-slot="rich-hbar-value" data-ex-tabular="">
                {value === null ? "-" : formatChartNumber(value, component.unit)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function buildDonutSlices(
  keyedLabels: ReadonlyArray<KeyedChartLabel>,
  values: ReadonlyArray<number | null>,
  total: number,
  circumference: number,
): ReadonlyArray<DonutSlice> {
  let cumulative = 0;
  return keyedLabels.map(({ key, label, position }) => {
    const value = values[position] ?? null;
    if (value === null || value <= 0 || total <= 0) {
      return { key, label, position, value, dash: 0, offset: 0 };
    }
    const fraction = value / total;
    const offset = -cumulative * circumference;
    cumulative += fraction;
    return { key, label, position, value, dash: fraction * circumference, offset };
  });
}

function DonutLegend({
  slices,
  unit,
  active,
  onSetActive,
}: {
  readonly slices: ReadonlyArray<DonutSlice>;
  readonly unit: string | undefined;
  readonly active: number | null;
  readonly onSetActive: (next: number | null | ((curr: number | null) => number | null)) => void;
}) {
  return (
    <ul data-slot="rich-donut-legend">
      {slices.map((slice) => (
        <li key={slice.key} data-slot="rich-donut-legend-row">
          <button
            type="button"
            data-slot="rich-donut-legend-btn"
            data-active={active === slice.position ? "true" : undefined}
            onMouseEnter={() => onSetActive(slice.position)}
            onMouseLeave={() => onSetActive(null)}
            onFocus={() => onSetActive(slice.position)}
            onBlur={() => onSetActive(null)}
            onClick={() =>
              onSetActive((current) => (current === slice.position ? null : slice.position))
            }
          >
            <span data-slot="rich-legend-swatch" style={{ background: toneOf(slice.position) }} />
            <span data-slot="rich-legend-name">{slice.label}</span>
            <span data-slot="rich-legend-val" data-ex-tabular="">
              {slice.value == null ? "-" : formatChartNumber(slice.value, unit)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function DonutChart({ component }: { readonly component: RichChartProps }) {
  const gt = useGT();
  const titleId = useId();
  const [active, setActive] = useState<number | null>(null);
  const values = component.series[0]?.values ?? [];
  const total = values.reduce<number>((sum, v) => sum + (v !== null && v > 0 ? v : 0), 0);
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const slices = buildDonutSlices(toKeyedLabels(component.labels), values, total, circumference);
  const sliceGap = slices.filter((slice) => slice.dash > 0).length > 1 ? 2.5 : 0;
  const activeSlice =
    active !== null
      ? slices.find((slice) => slice.position === active && slice.value !== null)
      : null;
  const centerValue =
    activeSlice && activeSlice.value !== null
      ? formatChartNumber(activeSlice.value, component.unit)
      : formatChartNumber(total, component.unit);
  const centerCaption = activeSlice ? activeSlice.label : gt("Total");

  return (
    <section
      data-slot="rich-chart-card"
      data-chart-type="donut"
      data-component-id={component.id}
      aria-labelledby={component.title ? titleId : undefined}
    >
      {(component.title || component.subtitle) && (
        <header data-slot="rich-chart-header">
          <ChartCardHeading
            titleId={titleId}
            title={component.title}
            subtitle={component.subtitle}
          />
        </header>
      )}
      <div data-slot="rich-donut-layout" data-has-active={active !== null ? "true" : undefined}>
        <svg
          viewBox="0 0 140 140"
          data-slot="rich-donut-svg"
          role="img"
          aria-label={component.title ?? gt("Donut chart")}
        >
          <circle
            cx="70"
            cy="70"
            r={radius}
            fill="none"
            stroke="var(--ex-well-bg)"
            strokeWidth="13"
          />
          {slices.map((slice) => {
            if (slice.dash <= 0) return null;
            const visibleDash = Math.max(1.5, slice.dash - sliceGap);
            const isSelected = active === slice.position;
            return (
              <circle
                key={slice.key}
                data-slot="rich-donut-slice"
                cx="70"
                cy="70"
                r={radius}
                fill="none"
                stroke={toneOf(slice.position)}
                strokeWidth={isSelected ? 15 : 13}
                strokeDasharray={`${visibleDash} ${circumference - visibleDash}`}
                strokeDashoffset={slice.offset - sliceGap / 2}
                opacity={active !== null && !isSelected ? 0.38 : 1}
                transform="rotate(-90 70 70)"
                onMouseEnter={() => setActive(slice.position)}
                onMouseLeave={() => setActive(null)}
              />
            );
          })}
          <text
            x="70"
            y="67"
            textAnchor="middle"
            fill="var(--ex-text)"
            fontSize="15"
            fontWeight="600"
            data-ex-tabular=""
          >
            {centerValue}
          </text>
          <text x="70" y="84" textAnchor="middle" fill="var(--ex-text-muted)" fontSize="10">
            {centerCaption.length > 14 ? `${centerCaption.slice(0, 13)}…` : centerCaption}
          </text>
        </svg>
        <DonutLegend
          slices={slices}
          unit={component.unit}
          active={active}
          onSetActive={setActive}
        />
      </div>
    </section>
  );
}

function SparklineSvg({
  ariaLabel,
  gradUid,
  allSeries,
  keyedLabels,
  extent,
}: {
  readonly ariaLabel: string;
  readonly gradUid: string;
  readonly allSeries: ReadonlyArray<KeyedChartSeries>;
  readonly keyedLabels: ReadonlyArray<KeyedChartLabel>;
  readonly extent: { readonly min: number; readonly max: number };
}) {
  const sparkW = 320;
  const sparkH = 92;
  const padX = 8;
  const padY = 10;
  const count = keyedLabels.length;
  const span = Math.max(1e-6, extent.max - extent.min);
  const xFor = (idx: number) =>
    count <= 1 ? sparkW / 2 : padX + (idx / (count - 1)) * (sparkW - padX * 2);
  const yFor = (val: number) =>
    padY + (sparkH - padY * 2) - ((val - extent.min) / span) * (sparkH - padY * 2);

  return (
    <svg
      viewBox={`0 0 ${sparkW} ${sparkH}`}
      data-slot="rich-sparkline-svg"
      role="img"
      aria-label={ariaLabel}
    >
      <defs>
        {allSeries.map(({ position: sIdx, key: sKey }) => (
          <linearGradient key={sKey} id={`${gradUid}-spark-${sIdx}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={toneOf(sIdx)} stopOpacity="0.18" />
            <stop offset="100%" stopColor={toneOf(sIdx)} stopOpacity="0" />
          </linearGradient>
        ))}
      </defs>
      {allSeries.map(({ entry: s, position: sIdx, key: sKey }) => {
        const segments = buildLineSegments(s.values, keyedLabels, xFor, yFor);
        const endPt = segments[segments.length - 1]?.slice(-1)[0];
        return (
          <g key={sKey} data-series-id={sKey}>
            {segments.map((seg) => {
              const pathD = seg.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
              const areaD = `${pathD} L${seg[seg.length - 1]!.x},${sparkH - padY} L${seg[0]!.x},${sparkH - padY} Z`;
              return (
                <g key={seg[0]!.labelKey}>
                  {seg.length > 1 && <path d={areaD} fill={`url(#${gradUid}-spark-${sIdx})`} />}
                  {seg.length > 1 && (
                    <path
                      d={pathD}
                      fill="none"
                      stroke={toneOf(sIdx)}
                      strokeWidth="2.25"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                </g>
              );
            })}
            {endPt && (
              <>
                <circle cx={endPt.x} cy={endPt.y} r="7" fill={toneOf(sIdx)} fillOpacity="0.16" />
                <circle
                  cx={endPt.x}
                  cy={endPt.y}
                  r="3.5"
                  fill={toneOf(sIdx)}
                  stroke="var(--ex-surface)"
                  strokeWidth="2"
                />
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function SparklineChart({ component }: { readonly component: RichChartProps }) {
  const gt = useGT();
  const titleId = useId();
  const gradUid = useId();
  const allSeries = toKeyedSeries(component.series);
  const extent = computeChartExtent(
    allSeries.map(({ entry }) => entry),
    false,
  );
  const keyedLabels = toKeyedLabels(component.labels);
  const primaryValues = allSeries[0]?.entry.values ?? [];
  let latestIdx = -1;
  for (let i = primaryValues.length - 1; i >= 0; i -= 1) {
    if (primaryValues[i] !== null && primaryValues[i] !== undefined) {
      latestIdx = i;
      break;
    }
  }
  const latestVal = latestIdx >= 0 ? primaryValues[latestIdx]! : null;
  const latestLabel = latestIdx >= 0 ? component.labels[latestIdx] : undefined;

  return (
    <section
      data-slot="rich-chart-card"
      data-chart-type="sparkline"
      data-component-id={component.id}
      aria-labelledby={component.title ? titleId : undefined}
    >
      {(component.title || component.subtitle || latestVal !== null) && (
        <header data-slot="rich-chart-header">
          <ChartCardHeading
            titleId={titleId}
            title={component.title}
            subtitle={component.subtitle}
          />
          {latestVal !== null && (
            <div data-slot="rich-sparkline-latest">
              <span data-slot="rich-sparkline-value" data-ex-tabular="">
                {formatChartNumber(latestVal, component.unit)}
              </span>
              {latestLabel && <span data-slot="rich-sparkline-caption">{latestLabel}</span>}
            </div>
          )}
        </header>
      )}
      <div data-slot="rich-sparkline-body">
        <SparklineSvg
          ariaLabel={component.title ?? gt("Chart")}
          gradUid={gradUid}
          allSeries={allSeries}
          keyedLabels={keyedLabels}
          extent={extent}
        />
      </div>
    </section>
  );
}
