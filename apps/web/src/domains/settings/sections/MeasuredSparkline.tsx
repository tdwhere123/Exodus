import { formatDayShort } from "@exodus/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import { type ComponentProps, useState } from "react";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  formatTokenCount,
  UNKNOWN_METRIC,
  type UsageBreakdownRow,
  type UsageSettingsData,
} from "../settingsTypes";

// For equally spaced days the harmonic mean keeps each cubic between its
// samples. A change of direction gives the peak or valley a horizontal tangent.
function daySlope(before: number | undefined, current: number, after: number | undefined) {
  if (before === undefined) return (after ?? current) - current;
  if (after === undefined) return current - before;
  const left = current - before;
  const right = after - current;
  return left * right <= 0 ? 0 : (2 * left * right) / (left + right);
}

function segments(
  values: readonly (number | null)[],
  width: number,
  y: (value: number) => number,
  smooth: boolean,
) {
  const paths: { path: string; start: number; end: number }[] = [];
  const step = width / Math.max(1, values.length - 1);
  const point = (x: number, v: number) => x.toFixed(2) + "," + v.toFixed(2);
  let run: number[] = [];
  const flush = (until: number) => {
    if (!run.length) return;
    const start = (until - run.length) * step;
    const end = (until - 1) * step;
    if (run.length === 1) {
      const size = smooth ? 0.1 : 1.2;
      const left = Math.min(start, width - size);
      paths.push({
        path: "M" + point(left, run[0]!) + " L" + point(left + size, run[0]!),
        start: left,
        end: left + size,
      });
    } else {
      const slopes = smooth ? run.map((v, i) => daySlope(run[i - 1], v, run[i + 1])) : [];
      let path = "M" + point(start, run[0]!);
      for (let i = 1; i < run.length; i++) {
        const x = start + step * i;
        path += smooth
          ? " C" +
            point(x - (2 * step) / 3, run[i - 1]! + slopes[i - 1]! / 3) +
            " " +
            point(x - step / 3, run[i]! - slopes[i]! / 3) +
            " " +
            point(x, run[i]!)
          : " L" + point(x, run[i]!);
      }
      paths.push({ path, start, end });
    }
    run = [];
  };
  values.forEach((value, i) => {
    if (value === null || !Number.isFinite(value) || value < 0) flush(i);
    else run.push(y(value));
  });
  flush(values.length);
  return paths;
}

export function measuredSparklinePaths(values: readonly (number | null)[]): readonly string[] {
  const measured = values.filter(
    (value): value is number => value !== null && Number.isFinite(value) && value >= 0,
  );
  if (!measured.length) return [];
  const min = Math.min(...measured);
  const span = Math.max(...measured) - min || 1;
  return segments(values, 100, (v) => 30 - ((v - min) / span) * 28, false).map((s) => s.path);
}

export function UsageTrend({
  values,
  dates,
  label,
  format,
}: {
  values: readonly (number | null)[];
  dates: readonly string[];
  label: string;
  format: (v: number | null) => string;
}) {
  const [index, setIndex] = useState<number>();
  const max = Math.max(...values.map((v) => v ?? 0));
  const paths = segments(values, 100, (v) => 30 - (v / (max || 1)) * 28, true);
  const hover = index !== undefined && index < dates.length ? index : undefined;
  if (!paths.length) return null;
  return (
    <div data-slot="measured-sparkline" data-segments={paths.length}>
      <div data-scale="">
        <span>{format(max)}</span>
        {max > 0 && (
          <>
            <span>{format(max / 2)}</span>
            <span>{format(0)}</span>
          </>
        )}
      </div>
      <div
        data-plot=""
        onPointerLeave={() => setIndex(undefined)}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setIndex(
            Math.round(
              Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) *
                (values.length - 1),
            ),
          );
        }}
      >
        <svg role="img" aria-label={label} viewBox="0 0 100 32" preserveAspectRatio="none">
          {[2, 16, 30].map((y) => (
            <line
              key={y}
              x1={0}
              x2={100}
              y1={y}
              y2={y}
              stroke="var(--ex-border)"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {paths.map(({ path, start: x1, end: x2 }) => {
            return (
              <g key={path}>
                <path
                  d={path + " L" + x2 + ",30 L" + x1 + ",30 Z"}
                  fill="var(--ex-accent)"
                  fillOpacity=".1"
                />
                <path
                  d={path}
                  fill="none"
                  stroke="var(--ex-accent)"
                  strokeLinejoin="round"
                  strokeWidth="1.8"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          })}
        </svg>
        {hover !== undefined && (
          <div data-marker="" style={{ left: (hover / Math.max(1, dates.length - 1)) * 100 + "%" }}>
            <span style={hover >= dates.length / 2 ? { right: 3 } : { left: 3 }}>
              {dates[hover]} · {format(values[hover] ?? null)}
            </span>
          </div>
        )}
        <div data-dates="">
          <span>{dates[0]?.slice(-5)}</span>
          {dates.length > 1 && <span>{dates.at(-1)?.slice(-5)}</span>}
        </div>
      </div>
    </div>
  );
}
export function MeasuredSparkline({
  values,
  label,
}: {
  readonly values: ReadonlyArray<number | null>;
  readonly label: string;
}) {
  const paths = measuredSparklinePaths(values);
  if (paths.length === 0) return null;
  return (
    <svg
      className="h-12 w-full"
      data-slot="measured-sparkline"
      data-segments={paths.length}
      role="img"
      aria-label={label}
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
    >
      {paths.map((path) => (
        <path
          key={path}
          d={path}
          fill="none"
          stroke="var(--ex-accent)"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

const height = 202;

export function BotUsageTrend({
  rows,
  details,
  selected,
  active,
  controls,
}: {
  selected: string | null;
  active: string | null;
  controls: (id: string) => ComponentProps<"button">;
  rows: readonly UsageBreakdownRow[];
  details: UsageSettingsData["botDetails"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const [cursor, setCursor] = useState<number | null>(null);
  const series = rows.flatMap((row, index) => {
    const bot = details?.get(row.id);
    if (!bot?.daily?.length) return [];
    return [
      { ...row, points: bot.daily, avatar: bot.avatar, color: `var(--ex-graph-${index + 1})` },
    ];
  });
  const days = series[0]?.points;
  if (!days || days.length < 2) return null;
  const peak = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.tokens ?? 0)));
  const unit = 10 ** Math.floor(Math.log10(peak));
  const top = Math.ceil(peak / unit) * unit;
  const x = (i: number) => (i / (days.length - 1)) * 1000;
  const y = (value: number) => height * (1 - value / top);
  const current = cursor === null ? null : days[cursor];
  const date = (i: number) => formatDayShort(days[i]!.day, locale);
  const shown = selected ? series.filter((s) => s.id === selected) : series;
  return (
    <div data-bot-trend="" style={{ height }}>
      {[0, 0.5, 1].map((f) => (
        <div data-guide="" key={f} style={{ top: f * height }}>
          <span>{formatTokenCount(top * (1 - f))}</span>
        </div>
      ))}
      <svg viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" aria-hidden="true">
        {shown.map((s) => {
          const path = segments(
            s.points.map((p) => p.tokens),
            1000,
            y,
            true,
          )
            .map((s) => s.path)
            .join(" ");
          return (
            <path
              key={s.id}
              d={path}
              stroke={active && active !== s.id ? "var(--ex-text-muted)" : s.color}
              fill="none"
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={active === s.id ? 2 : 1.5}
              opacity={active ? (active === s.id ? 1 : 0.22) : 0.62}
            />
          );
        })}
      </svg>
      {shown.map((s) => {
        const index = s.points.findLastIndex((p) => p.tokens !== null);
        const last = s.points[index]?.tokens;
        if (last == null) return null;
        return (
          <button
            key={s.id}
            data-head=""
            type="button"
            aria-label={s.label}
            data-highlight={active === s.id ? "active" : active ? "muted" : undefined}
            style={{ top: y(last), left: x(index) / 10 + "%", color: s.color }}
            {...controls(s.id)}
          >
            <NeighborAvatar decorative size={26} name={s.label} avatar={s.avatar} />
          </button>
        );
      })}
      {[0, Math.floor(days.length / 2), days.length - 1].map((i) => (
        <span key={i} data-day="" style={{ left: x(i) / 10 + "%" }}>
          {date(i)}
        </span>
      ))}
      <input
        type="range"
        min={0}
        max={days.length - 1}
        value={cursor ?? days.length - 1}
        aria-label={gt("Tokens by Bot")}
        aria-valuetext={date(cursor ?? days.length - 1)}
        onFocus={(e) => setCursor(e.currentTarget.valueAsNumber)}
        onBlur={() => setCursor(null)}
        onChange={(e) => setCursor(e.currentTarget.valueAsNumber)}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setCursor(
            Math.max(
              0,
              Math.min(
                days.length - 1,
                Math.round(((e.clientX - rect.left) / rect.width) * (days.length - 1)),
              ),
            ),
          );
        }}
        onPointerLeave={() => setCursor(null)}
      />
      {cursor !== null && current && (
        <div data-cursor="" style={{ left: x(cursor) / 10 + "%" }}>
          <div
            role="status"
            data-readout=""
            style={cursor > days.length / 2 ? { right: 8 } : { left: 8 }}
          >
            {date(cursor)}
            {shown.map((s) => (
              <div key={s.id}>
                <span style={{ color: s.color }}>{s.label}</span>
                <strong>
                  {s.points[cursor]?.tokens?.toLocaleString(locale) ?? UNKNOWN_METRIC}
                </strong>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
