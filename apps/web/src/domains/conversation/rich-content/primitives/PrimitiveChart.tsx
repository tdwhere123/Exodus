import type { RichChartProps } from "@exodus/contracts/content";
import { useGT } from "gt-react";
import { useId, useState } from "react";

import { Button } from "~/ui/primitives/button";

const GRAPH_TONES = [
  "var(--ex-graph-1)",
  "var(--ex-graph-2)",
  "var(--ex-graph-3)",
  "var(--ex-graph-4)",
  "var(--ex-graph-5)",
  "var(--ex-graph-6)",
] as const;

const WIDTH = 520;
const HEIGHT = 188;
const PAD = { top: 14, right: 16, bottom: 28, left: 42 };
const PLOT_W = WIDTH - PAD.left - PAD.right;
const PLOT_H = HEIGHT - PAD.top - PAD.bottom;

function toneOf(index: number): string {
  return GRAPH_TONES[index % GRAPH_TONES.length]!;
}

function formatNumber(value: number, unit?: string): string {
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return unit ? `${rounded} ${unit}` : rounded;
}

function computeExtent(series: RichChartProps["series"], includeZero: boolean) {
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

function toKeyedLabels(labels: ReadonlyArray<string>) {
  const seen = new Map<string, number>();
  return labels.map((label, position) => {
    const count = seen.get(label) ?? 0;
    seen.set(label, count + 1);
    return { label, position, key: count === 0 ? label : `${label}#${count}` };
  });
}

function toKeyedSeries(series: RichChartProps["series"]) {
  const seen = new Map<string, number>();
  return series.map((entry, position) => {
    const base = entry.seriesId ?? entry.name;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { entry, position, key: count === 0 ? base : `${base}#${count}` };
  });
}

function HorizontalBarChart({ component }: { readonly component: RichChartProps }) {
  const [active, setActive] = useState<number | null>(null);
  const extent = computeExtent(component.series, true);
  const span = Math.max(1e-6, extent.max - extent.min);
  const hasNegative = extent.min < 0;
  const zeroPct = hasNegative ? (-extent.min / span) * 100 : 0;
  const keyedLabels = toKeyedLabels(component.labels);

  return (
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
              {value === null ? "-" : formatNumber(value, component.unit)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function buildDonutSlices(
  keyedLabels: ReturnType<typeof toKeyedLabels>,
  values: ReadonlyArray<number | null>,
  total: number,
  circumference: number,
) {
  let cumulative = 0;
  return keyedLabels.map(({ key, label, position }) => {
    const value = values[position] ?? null;
    if (value === null || value <= 0 || total <= 0) {
      return { key, label, position, value, dash: 0, offset: 0 };
    }
    const fraction = value / total;
    const offset = -cumulative * circumference;
    cumulative += fraction;
    return {
      key,
      label,
      position,
      value,
      dash: fraction * circumference,
      offset,
    };
  });
}

function DonutChart({ component }: { readonly component: RichChartProps }) {
  const gt = useGT();
  const [active, setActive] = useState<number | null>(null);
  const values = component.series[0]?.values ?? [];
  const total = values.reduce<number>((sum, v) => sum + (v !== null && v > 0 ? v : 0), 0);
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const slices = buildDonutSlices(toKeyedLabels(component.labels), values, total, circumference);

  return (
    <div data-slot="rich-donut-layout">
      <svg
        viewBox="0 0 140 140"
        data-slot="rich-donut-svg"
        role="img"
        aria-label={component.title ?? gt("Donut chart")}
      >
        <circle cx="70" cy="70" r={radius} fill="none" stroke="var(--ex-border)" strokeWidth="18" />
        {slices.map((slice) =>
          slice.dash <= 0 ? null : (
            <circle
              key={slice.key}
              cx="70"
              cy="70"
              r={radius}
              fill="none"
              stroke={toneOf(slice.position)}
              strokeWidth={active === slice.position ? 21 : 18}
              strokeDasharray={`${slice.dash} ${circumference - slice.dash}`}
              strokeDashoffset={slice.offset}
              transform="rotate(-90 70 70)"
              onMouseEnter={() => setActive(slice.position)}
              onMouseLeave={() => setActive(null)}
            />
          ),
        )}
        <text
          x="70"
          y="74"
          textAnchor="middle"
          fill="var(--ex-text)"
          fontSize="13"
          fontWeight="600"
        >
          {active !== null && values[active] != null
            ? formatNumber(values[active]!, component.unit)
            : formatNumber(total, component.unit)}
        </text>
      </svg>
      <ul data-slot="rich-donut-legend">
        {slices.map((slice) => (
          <li key={slice.key} data-slot="rich-legend-item">
            <span data-slot="rich-legend-swatch" style={{ background: toneOf(slice.position) }} />
            <span data-slot="rich-legend-name">{slice.label}</span>
            <span data-slot="rich-legend-val" data-ex-tabular="">
              {slice.value == null ? "-" : formatNumber(slice.value, component.unit)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PrimitiveChart({ component }: { readonly component: RichChartProps }) {
  const gt = useGT();
  const titleId = useId();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [hiddenSeries, setHiddenSeries] = useState<ReadonlyArray<string>>([]);
  const isSparkline = component.chartType === "sparkline";

  if (component.chartType === "horizontal_bar") {
    return (
      <section
        data-slot="rich-chart-card"
        data-chart-type="horizontal_bar"
        data-component-id={component.id}
      >
        {(component.title || component.subtitle) && (
          <header data-slot="rich-card-header">
            {component.title && (
              <h4 id={titleId} data-slot="rich-card-title">
                {component.title}
              </h4>
            )}
            {component.subtitle && <p data-slot="rich-card-subtitle">{component.subtitle}</p>}
          </header>
        )}
        <HorizontalBarChart component={component} />
      </section>
    );
  }

  if (component.chartType === "donut") {
    return (
      <section data-slot="rich-chart-card" data-chart-type="donut" data-component-id={component.id}>
        {(component.title || component.subtitle) && (
          <header data-slot="rich-card-header">
            {component.title && (
              <h4 id={titleId} data-slot="rich-card-title">
                {component.title}
              </h4>
            )}
            {component.subtitle && <p data-slot="rich-card-subtitle">{component.subtitle}</p>}
          </header>
        )}
        <DonutChart component={component} />
      </section>
    );
  }

  const allSeries = toKeyedSeries(component.series);
  const showLegend = (component.showLegend ?? component.series.length > 1) && !isSparkline;
  const keyedSeries = allSeries.filter(({ key }) => !showLegend || !hiddenSeries.includes(key));
  const extent = computeExtent(
    keyedSeries.map(({ entry }) => entry),
    component.chartType === "bar",
  );
  const span = Math.max(1e-6, extent.max - extent.min);
  const count = component.labels.length;
  const xFor = (idx: number) =>
    count <= 1 ? PAD.left + PLOT_W / 2 : PAD.left + (idx / (count - 1)) * PLOT_W;
  const yFor = (val: number) => PAD.top + PLOT_H - ((val - extent.min) / span) * PLOT_H;
  const zeroY = yFor(Math.min(extent.max, Math.max(extent.min, 0)));
  const svgH = isSparkline ? 64 : HEIGHT;
  const bandW = count > 0 ? PLOT_W / count : PLOT_W;
  const keyedLabels = toKeyedLabels(component.labels);

  return (
    <section
      data-slot="rich-chart-card"
      data-chart-type={component.chartType}
      data-component-id={component.id}
      aria-labelledby={component.title ? titleId : undefined}
    >
      {(component.title || component.subtitle || hoveredIdx !== null) && !isSparkline && (
        <header data-slot="rich-card-header">
          <div>
            {component.title && (
              <h4 id={titleId} data-slot="rich-card-title">
                {component.title}
              </h4>
            )}
            {component.subtitle && <p data-slot="rich-card-subtitle">{component.subtitle}</p>}
          </div>
          {hoveredIdx !== null && (
            <div data-slot="rich-chart-readout" role="status">
              <span>{component.labels[hoveredIdx]}</span>
              {keyedSeries.map(({ entry: s, key }) => (
                <span key={key} data-ex-tabular="">
                  {s.name}:{" "}
                  {s.values[hoveredIdx] == null
                    ? "-"
                    : formatNumber(s.values[hoveredIdx]!, component.unit)}
                </span>
              ))}
            </div>
          )}
        </header>
      )}
      <svg
        viewBox={`0 0 ${WIDTH} ${svgH}`}
        data-slot="rich-chart-svg"
        role="img"
        aria-label={component.title ?? gt("Chart")}
      >
        {!isSparkline && (
          <line
            x1={PAD.left}
            x2={WIDTH - PAD.right}
            y1={zeroY}
            y2={zeroY}
            stroke="var(--ex-border)"
            strokeWidth="1"
          />
        )}
        {!isSparkline && (
          <>
            <text
              x={PAD.left - 6}
              y={PAD.top + 8}
              textAnchor="end"
              fill="var(--ex-text-muted)"
              fontSize="10"
            >
              {formatNumber(extent.max)}
            </text>
            <text
              x={PAD.left - 6}
              y={PAD.top + PLOT_H}
              textAnchor="end"
              fill="var(--ex-text-muted)"
              fontSize="10"
            >
              {formatNumber(extent.min)}
            </text>
          </>
        )}
        {component.chartType === "bar" &&
          keyedLabels.map(({ position: idx, key }) => {
            const slotW = bandW * 0.72;
            const singleW = slotW / Math.max(1, keyedSeries.length);
            const groupStart = PAD.left + idx * bandW + (bandW - slotW) / 2;
            return (
              <g
                key={key}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                {keyedSeries.map(({ entry: s, position: sIdx, key: sKey }, visibleIdx) => {
                  const val = s.values[idx];
                  if (val === null || val === undefined) return null;
                  const yVal = yFor(val);
                  const rectY = Math.min(yVal, zeroY);
                  const rectH = Math.max(2, Math.abs(yVal - zeroY));
                  return (
                    <rect
                      key={sKey}
                      data-series-id={sKey}
                      x={groupStart + visibleIdx * singleW}
                      y={rectY}
                      width={Math.max(2, singleW - 2)}
                      height={rectH}
                      rx="2"
                      fill={toneOf(sIdx)}
                    />
                  );
                })}
              </g>
            );
          })}
        {component.chartType !== "bar" &&
          keyedSeries.map(({ entry: s, position: sIdx, key: sKey }) => {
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
            keyedLabels.forEach(({ key: labelKey, position: idx }) => {
              const val = s.values[idx];
              if (val === null || val === undefined) {
                if (current.length > 0) segments.push(current);
                current = [];
              } else {
                const y = isSparkline ? 8 + (48 - ((val - extent.min) / span) * 48) : yFor(val);
                current.push({ labelKey, idx, x: xFor(idx), y });
              }
            });
            if (current.length > 0) segments.push(current);

            return (
              <g key={sKey} data-series-id={sKey}>
                {segments.map((seg) => {
                  const segKey = seg[0]!.labelKey;
                  const pathD = seg.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
                  const areaBaseY = isSparkline ? 56 : zeroY;
                  const areaD = `${pathD} L${seg[seg.length - 1]!.x},${areaBaseY} L${seg[0]!.x},${areaBaseY} Z`;
                  return (
                    <g key={segKey}>
                      {component.chartType === "area" && (
                        <path d={areaD} fill={toneOf(sIdx)} fillOpacity="0.16" />
                      )}
                      {seg.length > 1 && (
                        <path
                          d={pathD}
                          fill="none"
                          stroke={toneOf(sIdx)}
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                      {!isSparkline &&
                        seg.map((pt) => (
                          <circle
                            key={pt.labelKey}
                            cx={pt.x}
                            cy={pt.y}
                            r="3"
                            fill={toneOf(sIdx)}
                            onMouseEnter={() => setHoveredIdx(pt.idx)}
                            onMouseLeave={() => setHoveredIdx(null)}
                          />
                        ))}
                    </g>
                  );
                })}
              </g>
            );
          })}
        {!isSparkline &&
          keyedLabels.map(({ label, position: idx, key }) => {
            if (count > 8 && idx !== 0 && idx !== count - 1 && idx % Math.ceil(count / 6) !== 0) {
              return null;
            }
            const x =
              component.chartType === "bar" ? PAD.left + idx * bandW + bandW / 2 : xFor(idx);
            return (
              <text
                key={`lbl:${key}`}
                x={x}
                y={HEIGHT - 8}
                textAnchor="middle"
                fill="var(--ex-text-muted)"
                fontSize="10"
              >
                {label}
              </text>
            );
          })}
      </svg>
      {allSeries.length > 0 && keyedSeries.length === 0 && (
        <p data-slot="rich-chart-readout" role="status">
          {gt("Select a series to display.")}
        </p>
      )}
      {showLegend && (
        <ul data-slot="rich-chart-legend">
          {allSeries.map(({ entry: s, position: idx, key }) => (
            <li key={key} data-slot="rich-legend-item">
              <Button
                variant="ghost-muted"
                size="xs"
                aria-pressed={!hiddenSeries.includes(key)}
                onClick={() => {
                  setHoveredIdx(null);
                  setHiddenSeries((current) =>
                    current.includes(key)
                      ? current.filter((hidden) => hidden !== key)
                      : [...current, key],
                  );
                }}
              >
                <span data-slot="rich-legend-swatch" style={{ background: toneOf(idx) }} />
                <span data-slot="rich-legend-name" data-hidden={hiddenSeries.includes(key)}>
                  {s.name}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
