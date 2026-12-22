import type { RichChartProps } from "@exodus/contracts/content";
import { useGT } from "gt-react";
import { useId, useState } from "react";

import {
  buildLineSegments,
  ChartCardHeading,
  ChartHeaderReadout,
  ChartLiveRegion,
  ChartPointTargets,
  computeChartExtent,
  formatChartNumber,
  nextChartPointIndex,
  toKeyedLabels,
  toKeyedSeries,
  toneOf,
  type KeyedChartLabel,
  type KeyedChartSeries,
} from "./ChartInspection";
import { DonutChart, HorizontalBarChart, SparklineChart } from "./ChartSummaryViews";

const WIDTH = 520;
const HEIGHT = 200;
const PAD = { top: 14, right: 18, bottom: 28, left: 52 };
const PLOT_W = WIDTH - PAD.left - PAD.right;
const PLOT_H = HEIGHT - PAD.top - PAD.bottom;
const LINE_INSET_X = 14;

function CartesianBarSeries({
  keyedLabels,
  keyedSeries,
  bandW,
  yFor,
  zeroY,
  activeIdx,
}: {
  readonly keyedLabels: ReadonlyArray<KeyedChartLabel>;
  readonly keyedSeries: ReadonlyArray<KeyedChartSeries>;
  readonly bandW: number;
  readonly yFor: (val: number) => number;
  readonly zeroY: number;
  readonly activeIdx: number | null;
}) {
  return (
    <>
      {keyedLabels.map(({ position: idx, key }) => {
        const slotW = bandW * 0.68;
        const singleW = slotW / Math.max(1, keyedSeries.length);
        const groupStart = PAD.left + idx * bandW + (bandW - slotW) / 2;
        const dimmed = activeIdx !== null && activeIdx !== idx;
        return (
          <g key={key} data-slot="rich-bar-group" opacity={dimmed ? 0.45 : 1}>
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
                  width={Math.max(3, singleW - 3)}
                  height={rectH}
                  rx="4"
                  ry="4"
                  fill={toneOf(sIdx)}
                />
              );
            })}
          </g>
        );
      })}
    </>
  );
}

function CartesianLineSeries({
  chartType,
  gradUid,
  keyedLabels,
  keyedSeries,
  xFor,
  yFor,
  zeroY,
  activeIdx,
}: {
  readonly chartType: "line" | "area";
  readonly gradUid: string;
  readonly keyedLabels: ReadonlyArray<KeyedChartLabel>;
  readonly keyedSeries: ReadonlyArray<KeyedChartSeries>;
  readonly xFor: (idx: number) => number;
  readonly yFor: (val: number) => number;
  readonly zeroY: number;
  readonly activeIdx: number | null;
}) {
  const fillOpacityTop = chartType === "area" ? "0.20" : "0.09";
  const fillOpacityBottom = chartType === "area" ? "0.01" : "0";

  return (
    <>
      <defs>
        {keyedSeries.map(({ position: sIdx, key: sKey }) => (
          <linearGradient key={sKey} id={`${gradUid}-area-${sIdx}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={toneOf(sIdx)} stopOpacity={fillOpacityTop} />
            <stop offset="100%" stopColor={toneOf(sIdx)} stopOpacity={fillOpacityBottom} />
          </linearGradient>
        ))}
      </defs>
      {keyedSeries.map(({ entry: s, position: sIdx, key: sKey }) => {
        const segments = buildLineSegments(s.values, keyedLabels, xFor, yFor);
        return (
          <g key={sKey} data-series-id={sKey}>
            {segments.map((seg) => {
              const pathD = seg.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
              const areaD = `${pathD} L${seg[seg.length - 1]!.x},${zeroY} L${seg[0]!.x},${zeroY} Z`;
              return (
                <g key={seg[0]!.labelKey}>
                  {seg.length > 1 && <path d={areaD} fill={`url(#${gradUid}-area-${sIdx})`} />}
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
                  {seg.map((pt) => {
                    const isPointActive = activeIdx === pt.idx;
                    return (
                      <circle
                        key={pt.labelKey}
                        cx={pt.x}
                        cy={pt.y}
                        r={isPointActive ? 5 : 2.75}
                        fill={toneOf(sIdx)}
                        stroke="var(--ex-surface)"
                        strokeWidth={isPointActive ? 2 : 0}
                      />
                    );
                  })}
                </g>
              );
            })}
          </g>
        );
      })}
    </>
  );
}

function ChartLegendStrip({
  allSeries,
  hiddenSeries,
  onToggleSeries,
}: {
  readonly allSeries: ReadonlyArray<KeyedChartSeries>;
  readonly hiddenSeries: ReadonlyArray<string>;
  readonly onToggleSeries: (key: string) => void;
}) {
  return (
    <ul data-slot="rich-chart-legend">
      {allSeries.map(({ entry: s, position: idx, key }) => {
        const isHidden = hiddenSeries.includes(key);
        return (
          <li key={key} data-slot="rich-legend-item">
            <button
              type="button"
              data-slot="rich-legend-toggle"
              aria-pressed={!isHidden}
              onClick={() => onToggleSeries(key)}
            >
              <span data-slot="rich-legend-swatch" style={{ background: toneOf(idx) }} />
              <span data-slot="rich-legend-name" data-hidden={isHidden ? "true" : undefined}>
                {s.name}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function CartesianAxes({
  extent,
  yFor,
  zeroY,
  keyedLabels,
  xForLabel,
}: {
  readonly extent: { readonly min: number; readonly max: number };
  readonly yFor: (val: number) => number;
  readonly zeroY: number;
  readonly keyedLabels: ReadonlyArray<KeyedChartLabel>;
  readonly xForLabel: (idx: number) => number;
}) {
  const midVal = (extent.min + extent.max) / 2;
  const count = keyedLabels.length;

  return (
    <>
      {(
        [
          ["max", extent.max],
          ["mid", midVal],
        ] as const
      ).map(([tickKey, tickVal]) => (
        <line
          key={tickKey}
          x1={PAD.left}
          x2={WIDTH - PAD.right}
          y1={yFor(tickVal)}
          y2={yFor(tickVal)}
          stroke="var(--ex-border)"
          strokeDasharray="2 3"
          strokeWidth="1"
        />
      ))}
      <line
        x1={PAD.left}
        x2={WIDTH - PAD.right}
        y1={zeroY}
        y2={zeroY}
        stroke="var(--ex-border)"
        strokeWidth="1"
      />
      {(
        [
          ["max", extent.max],
          ["mid", midVal],
          ["min", extent.min],
        ] as const
      ).map(([tickKey, tickVal]) => (
        <text
          key={tickKey}
          x={PAD.left - 10}
          y={yFor(tickVal)}
          dominantBaseline="middle"
          textAnchor="end"
          fill="var(--ex-text-muted)"
          fontSize="10"
          data-ex-tabular=""
        >
          {formatChartNumber(tickVal)}
        </text>
      ))}
      {keyedLabels.map(({ label, position: idx, key }) => {
        if (count > 8 && idx !== 0 && idx !== count - 1 && idx % Math.ceil(count / 6) !== 0) {
          return null;
        }
        return (
          <text
            key={`lbl:${key}`}
            x={xForLabel(idx)}
            y={HEIGHT - 8}
            textAnchor="middle"
            fill="var(--ex-text-muted)"
            fontSize="10"
          >
            {label}
          </text>
        );
      })}
    </>
  );
}

function CartesianPlotSvg({
  chartType,
  gradUid,
  extent,
  keyedLabels,
  keyedSeries,
  activeIdx,
  onHover,
  onPin,
}: {
  readonly chartType: "line" | "area" | "bar";
  readonly gradUid: string;
  readonly extent: { readonly min: number; readonly max: number };
  readonly keyedLabels: ReadonlyArray<KeyedChartLabel>;
  readonly keyedSeries: ReadonlyArray<KeyedChartSeries>;
  readonly activeIdx: number | null;
  readonly onHover: (idx: number) => void;
  readonly onPin: (idx: number) => void;
}) {
  const count = keyedLabels.length;
  const span = Math.max(1e-6, extent.max - extent.min);
  const bandW = count > 0 ? PLOT_W / count : PLOT_W;
  const xForLine = (idx: number) =>
    count <= 1
      ? PAD.left + PLOT_W / 2
      : PAD.left + LINE_INSET_X + (idx / (count - 1)) * (PLOT_W - LINE_INSET_X * 2);
  const xForTarget =
    chartType === "bar" ? (idx: number) => PAD.left + (idx + 0.5) * bandW : xForLine;
  const yFor = (val: number) => PAD.top + PLOT_H - ((val - extent.min) / span) * PLOT_H;
  const zeroY = yFor(Math.min(extent.max, Math.max(extent.min, 0)));

  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} data-slot="rich-chart-svg" aria-hidden="true">
      <CartesianAxes
        extent={extent}
        yFor={yFor}
        zeroY={zeroY}
        keyedLabels={keyedLabels}
        xForLabel={xForTarget}
      />
      {chartType === "bar" ? (
        <CartesianBarSeries
          keyedLabels={keyedLabels}
          keyedSeries={keyedSeries}
          bandW={bandW}
          yFor={yFor}
          zeroY={zeroY}
          activeIdx={activeIdx}
        />
      ) : (
        <CartesianLineSeries
          chartType={chartType}
          gradUid={gradUid}
          keyedLabels={keyedLabels}
          keyedSeries={keyedSeries}
          xFor={xForLine}
          yFor={yFor}
          zeroY={zeroY}
          activeIdx={activeIdx}
        />
      )}
      {keyedSeries.length > 0 && (
        <ChartPointTargets
          count={count}
          xFor={xForTarget}
          left={PAD.left}
          right={WIDTH - PAD.right}
          top={PAD.top}
          height={PLOT_H}
          active={activeIdx}
          onHover={onHover}
          onPin={onPin}
        />
      )}
    </svg>
  );
}

function CartesianChart({
  component,
  chartType,
}: {
  readonly component: RichChartProps;
  readonly chartType: "line" | "area" | "bar";
}) {
  const gt = useGT();
  const titleId = useId();
  const gradUid = useId();
  const statusId = useId();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);
  const [hiddenSeries, setHiddenSeries] = useState<ReadonlyArray<string>>([]);

  const allSeries = toKeyedSeries(component.series);
  const showLegend = component.showLegend ?? component.series.length > 1;
  const keyedSeries = allSeries.filter(({ key }) => !showLegend || !hiddenSeries.includes(key));
  const extent = computeChartExtent(
    keyedSeries.map(({ entry }) => entry),
    chartType === "bar",
  );
  const keyedLabels = toKeyedLabels(component.labels);
  const count = keyedLabels.length;
  const rawActive = hoveredIdx ?? pinnedIdx;
  const activeIdx = rawActive !== null && rawActive < count ? rawActive : null;
  const hasHeader = Boolean(component.title || component.subtitle || activeIdx !== null);

  return (
    <section
      data-slot="rich-chart-card"
      data-chart-type={chartType}
      data-component-id={component.id}
      aria-labelledby={component.title ? titleId : undefined}
    >
      {hasHeader && (
        <header data-slot="rich-chart-header">
          <ChartCardHeading
            titleId={titleId}
            title={component.title}
            subtitle={component.subtitle}
          />
          {keyedSeries.length > 0 && (
            <ChartHeaderReadout
              labels={component.labels}
              series={keyedSeries}
              unit={component.unit}
              active={activeIdx}
            />
          )}
        </header>
      )}
      {showLegend && (
        <ChartLegendStrip
          allSeries={allSeries}
          hiddenSeries={hiddenSeries}
          onToggleSeries={(key) => {
            setHoveredIdx(null);
            setPinnedIdx(null);
            setHiddenSeries((current) =>
              current.includes(key)
                ? current.filter((hidden) => hidden !== key)
                : [...current, key],
            );
          }}
        />
      )}
      <div
        data-slot="rich-chart-plot"
        tabIndex={count > 0 && keyedSeries.length > 0 ? 0 : undefined}
        role="group"
        aria-label={component.title ?? gt("Chart")}
        aria-describedby={count > 0 && keyedSeries.length > 0 ? statusId : undefined}
        onPointerLeave={() => setHoveredIdx(null)}
        onKeyDown={(event) => {
          const next = nextChartPointIndex(event.key, activeIdx, count);
          if (next === undefined) return;
          event.preventDefault();
          setHoveredIdx(null);
          setPinnedIdx(next);
        }}
      >
        <CartesianPlotSvg
          chartType={chartType}
          gradUid={gradUid}
          extent={extent}
          keyedLabels={keyedLabels}
          keyedSeries={keyedSeries}
          activeIdx={activeIdx}
          onHover={setHoveredIdx}
          onPin={(idx) => {
            setPinnedIdx(idx);
            setHoveredIdx(null);
          }}
        />
      </div>
      {keyedSeries.length > 0 && (
        <ChartLiveRegion
          statusId={statusId}
          labels={component.labels}
          series={keyedSeries}
          unit={component.unit}
          active={activeIdx}
        />
      )}
      {allSeries.length > 0 && keyedSeries.length === 0 && (
        <p data-slot="rich-chart-readout" role="status">
          {gt("Select a series to display.")}
        </p>
      )}
    </section>
  );
}

export function PrimitiveChart({ component }: { readonly component: RichChartProps }) {
  if (component.chartType === "horizontal_bar") {
    return <HorizontalBarChart component={component} />;
  }
  if (component.chartType === "donut") {
    return <DonutChart component={component} />;
  }
  if (component.chartType === "sparkline") {
    return <SparklineChart component={component} />;
  }
  return <CartesianChart component={component} chartType={component.chartType} />;
}
