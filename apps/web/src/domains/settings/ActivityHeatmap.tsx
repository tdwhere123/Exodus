import { T, useGT } from "gt-react";
import { useState, type CSSProperties, type KeyboardEvent } from "react";

import { Skeleton } from "~/ui/layout/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import {
  buildHeatmapMonthMarkers,
  buildHeatmapWeeks,
  formatCountValue,
  formatTokenCount,
  type ActivityHeatmapDay,
  type ActivityHeatmapMode,
  type ActivityHeatmapWeek,
  type ActivityLevel,
} from "./settingsTypes";
import "./settings.css";

interface ActivityHeatmapProps {
  readonly days: ReadonlyArray<ActivityHeatmapDay>;
  readonly totalLabel?: string | null | undefined;
  readonly mode?: ActivityHeatmapMode;
  readonly defaultMode?: ActivityHeatmapMode | undefined;
  readonly onModeChange?: (mode: ActivityHeatmapMode) => void;
  readonly loading?: boolean;
  readonly errorMessage?: string;
}

interface ActivityPoint {
  column: number;
  row: number;
  date: string;
  count: number;
  tokens?: number | null;
  level: ActivityLevel;
}

function navigateMarks(event: KeyboardEvent<HTMLDivElement>, weekly: boolean) {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !(event.target instanceof HTMLButtonElement)
  )
    return;
  const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
  const index = buttons.indexOf(event.target);
  if (index < 0) return;
  let next = index;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const forward =
      (event.key === "ArrowRight") !== (getComputedStyle(event.currentTarget).direction === "rtl");
    const cur = buttons[index]!;
    const candidates = forward ? buttons.slice(index + 1) : buttons.slice(0, index).reverse();
    const adjacent = candidates.find((b) => b.dataset.column !== cur.dataset.column);
    if (adjacent) {
      const col = candidates.filter((b) => b.dataset.column === adjacent.dataset.column);
      const dist = (b: HTMLButtonElement) =>
        Math.abs(Number(b.dataset.row) - Number(cur.dataset.row));
      next = buttons.indexOf(col.reduce((best, b) => (dist(b) < dist(best) ? b : best), adjacent));
    }
  } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    if (weekly) return;
    const adj = index + (event.key === "ArrowDown" ? 1 : -1);
    if (buttons[adj]?.dataset.column === event.target.dataset.column) next = adj;
  } else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = buttons.length - 1;
  else return;
  event.preventDefault();
  buttons[Math.min(buttons.length - 1, Math.max(0, next))]?.focus();
}

function plotPoints(
  weeks: readonly ActivityHeatmapWeek[],
  weekly: boolean,
): readonly ActivityPoint[] {
  const start = weeks[0]?.startDate;
  if (!start) return [];
  if (weekly) {
    return weeks.map((w) => ({
      column: w.index + 1,
      row: 1,
      date: w.startDate === w.endDate ? w.startDate : `${w.startDate} / ${w.endDate}`,
      count: w.totalCount,
      tokens: w.totalTokens,
      level: w.level,
    }));
  }
  return weeks.flatMap((w) =>
    w.days.map((d) => ({
      ...d,
      column: w.index + 1,
      row: (Math.round((Date.parse(d.date) - Date.parse(start)) / 86_400_000) % 7) + 1,
    })),
  );
}

export function ActivityHeatmap({
  days,
  totalLabel,
  mode,
  defaultMode = "daily",
  onModeChange,
  loading = false,
  errorMessage,
}: ActivityHeatmapProps) {
  const gt = useGT();
  const [selection, setSelection] = useState(defaultMode);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const current = mode ?? selection;
  const weekly = current === "weekly";
  const ready = !loading && !errorMessage && days.length > 0;
  const weeks = ready ? buildHeatmapWeeks(days) : [];
  const points = plotPoints(weeks, weekly);
  const months = [
    gt("Jan"),
    gt("Feb"),
    gt("Mar"),
    gt("Apr"),
    gt("May"),
    gt("Jun"),
    gt("Jul"),
    gt("Aug"),
    gt("Sep"),
    gt("Oct"),
    gt("Nov"),
    gt("Dec"),
  ];

  return (
    <section
      aria-label={gt("Activity")}
      className="grid min-w-0 gap-2.5"
      data-slot="activity-heatmap"
      data-mode={current}
      aria-busy={loading || undefined}
    >
      <header
        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
        data-slot="personal-section-header"
      >
        <h2
          className="m-0 text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium"
          data-slot="personal-section-title"
        >
          <T>Activity</T>
        </h2>
        <div
          className="inline-flex flex-wrap items-center gap-2.5 text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted) tabular-nums"
          data-slot="heatmap-controls"
        >
          <div
            className="inline-flex items-center gap-0.5 rounded-(--ex-radius-pill) border-0 bg-(--ex-well-bg) p-0.5"
            role="group"
            aria-label={gt("Activity granularity")}
            data-slot="heatmap-mode-track"
          >
            {(["daily", "weekly"] as const).map((opt) => (
              <button
                type="button"
                key={opt}
                className={[
                  "relative inline-flex h-5.5 items-center justify-center rounded-(--ex-radius-pill) px-2.5",
                  "text-(length:--ex-text-caption) leading-none font-medium whitespace-nowrap text-(--ex-text-muted)",
                  "enabled:not-aria-pressed:hover:text-(--ex-text) disabled:cursor-default disabled:opacity-45",
                  "aria-pressed:bg-(--ex-segmented-thumb,var(--ex-surface)) aria-pressed:text-(--ex-text)",
                  "aria-pressed:shadow-(--ex-pill-lift-shadow,var(--ex-shadow-subtle))",
                ].join(" ")}
                aria-pressed={current === opt}
                data-slot="heatmap-mode-button"
                disabled={!ready || (mode !== undefined && !onModeChange)}
                onClick={() => {
                  if (current === opt) return;
                  if (mode === undefined) setSelection(opt);
                  onModeChange?.(opt);
                }}
              >
                {opt === "daily" ? <T>Daily</T> : <T>Weekly</T>}
              </button>
            ))}
          </div>
          {ready ? (
            <span className="text-(--ex-text-muted)" data-slot="heatmap-total">
              {totalLabel ??
                gt("{count} turns", {
                  count: formatCountValue(weeks.reduce((s, w) => s + w.totalCount, 0)),
                })}
            </span>
          ) : null}
        </div>
      </header>

      {loading ? (
        <Skeleton className="h-24 w-full" shape="card" />
      ) : errorMessage ? (
        <p className="m-0" role="alert" data-slot="settings-state-description">
          {errorMessage}
        </p>
      ) : !ready ? (
        <p className="m-0" data-slot="settings-state-description">
          <T>No activity yet</T>
        </p>
      ) : (
        <div className="min-w-0 overflow-x-auto" data-slot="heatmap-scroll">
          <div
            data-slot="heatmap-canvas"
            style={{ "--week-count": (weeks.at(-1)?.index ?? 0) + 1 } as CSSProperties}
          >
            <div
              role="group"
              aria-label={weekly ? gt("Weekly activity") : gt("Daily activity")}
              data-slot={weekly ? "heatmap-weekly-grid" : "heatmap-daily-grid"}
              onKeyDown={(e) => navigateMarks(e, weekly)}
              onFocus={(e) => {
                if (e.target instanceof HTMLButtonElement) {
                  setFocusedIndex(
                    Array.from(e.currentTarget.querySelectorAll("button")).indexOf(e.target),
                  );
                }
              }}
            >
              {points.map((pt, i) => {
                const summary =
                  pt.tokens !== undefined
                    ? gt("{count} turns, {tokens} tokens", {
                        count: formatCountValue(pt.count),
                        tokens: formatTokenCount(pt.tokens),
                      })
                    : pt.count > 0
                      ? gt("{count} turns", { count: formatCountValue(pt.count) })
                      : gt("No recorded activity");
                return (
                  <Tooltip key={pt.date}>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          tabIndex={i === Math.min(focusedIndex, points.length - 1) ? 0 : -1}
                          data-column={pt.column}
                          data-row={pt.row}
                          style={{ gridColumnStart: pt.column, gridRowStart: pt.row }}
                          data-slot={weekly ? "heatmap-week-trigger" : "heatmap-dot"}
                          data-level={pt.level}
                          aria-label={gt("{date}: {summary}", { date: pt.date, summary })}
                        >
                          {weekly &&
                            [4, 3, 2, 1].map((tier) => (
                              <span
                                key={tier}
                                aria-hidden="true"
                                data-slot="heatmap-dot"
                                data-level={pt.level >= tier ? pt.level : 0}
                              />
                            ))}
                        </button>
                      }
                    />
                    <TooltipPopup>
                      <div className="grid gap-0.5 tabular-nums" data-slot="heatmap-tooltip">
                        <span>{pt.date}</span>
                        <span className="text-(--ex-text-muted)" data-slot="heatmap-tooltip-detail">
                          {summary}
                        </span>
                      </div>
                    </TooltipPopup>
                  </Tooltip>
                );
              })}
            </div>
            <div
              className="mt-1.75 grid text-(length:--ex-text-micro) leading-(--ex-leading-micro) whitespace-nowrap text-(--ex-text-muted)"
              aria-hidden="true"
              data-slot="heatmap-months"
            >
              {buildHeatmapMonthMarkers(weeks).map((mEntry) => (
                <span
                  key={mEntry.columnIndex}
                  data-slot="heatmap-month-label"
                  style={{ "--month-column": mEntry.columnIndex } as CSSProperties}
                >
                  {months[mEntry.monthIndex]}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
