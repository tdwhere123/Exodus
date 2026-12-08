import { T, useGT } from "gt-react";
import { useState, type CSSProperties, type KeyboardEvent } from "react";

import { Skeleton } from "~/ui/layout/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import {
  buildHeatmapMonthMarkers,
  buildHeatmapWeeks,
  formatCountValue,
  formatTokenCount,
  heatmapDayOffset,
  type ActivityHeatmapDay,
  type ActivityHeatmapMode,
  type ActivityHeatmapWeek,
  type ActivityLevel,
} from "./settingsTypes";
import "./personalCenter.css";

export interface ActivityHeatmapProps {
  readonly days: ReadonlyArray<ActivityHeatmapDay>;
  readonly totalLabel?: string | null | undefined;
  readonly mode?: ActivityHeatmapMode;
  readonly defaultMode?: ActivityHeatmapMode | undefined;
  readonly onModeChange?: (mode: ActivityHeatmapMode) => void;
  readonly loading?: boolean;
  readonly errorMessage?: string;
}

function MonthLabels({ weeks }: { weeks: readonly ActivityHeatmapWeek[] }) {
  const gt = useGT();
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
    <div aria-hidden="true" data-slot="heatmap-months">
      {buildHeatmapMonthMarkers(weeks).map((marker) => (
        <span
          key={marker.columnIndex}
          data-slot="heatmap-month-label"
          style={{ "--month-column": marker.columnIndex } as CSSProperties}
        >
          {months[marker.monthIndex]}
        </span>
      ))}
    </div>
  );
}

interface ActivityPoint {
  column: number;
  row: number;
  date: string;
  count: number;
  tokens?: number | null;
  level: ActivityLevel;
}

function ActivityMark({
  point,
  weekly,
  active,
}: {
  point: ActivityPoint;
  weekly: boolean;
  active: boolean;
}) {
  const gt = useGT();
  const summary =
    point.tokens !== undefined
      ? gt("{count} turns, {tokens} tokens", {
          count: formatCountValue(point.count),
          tokens: formatTokenCount(point.tokens),
        })
      : point.count > 0
        ? gt("{count} turns", { count: formatCountValue(point.count) })
        : gt("No recorded activity");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            tabIndex={active ? 0 : -1}
            data-column={point.column}
            data-row={point.row}
            style={{ gridColumnStart: point.column, gridRowStart: point.row }}
            data-slot={weekly ? "heatmap-week-trigger" : "heatmap-dot"}
            data-level={point.level}
            aria-label={gt("{date}: {summary}", { date: point.date, summary })}
          >
            {weekly &&
              [4, 3, 2, 1].map((tier) => (
                <span
                  key={tier}
                  aria-hidden="true"
                  data-slot="heatmap-dot"
                  data-level={point.level >= tier ? point.level : 0}
                />
              ))}
          </button>
        }
      />
      <TooltipPopup>
        <div data-slot="heatmap-tooltip">
          <span>{point.date}</span>
          <span data-slot="heatmap-tooltip-detail">{summary}</span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function navigateMarks(event: KeyboardEvent<HTMLDivElement>, weekly: boolean) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (!(event.target instanceof HTMLButtonElement)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
  const index = buttons.indexOf(event.target);
  if (index < 0) return;
  let next = index;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const forward = (event.key === "ArrowRight") !== rtl;
    const current = buttons[index]!;
    const candidates = forward ? buttons.slice(index + 1) : buttons.slice(0, index).reverse();
    const adjacent = candidates.find((button) => button.dataset.column !== current.dataset.column);
    if (adjacent) {
      const column = candidates.filter(
        (button) => button.dataset.column === adjacent.dataset.column,
      );
      const distance = (button: HTMLButtonElement) =>
        Math.abs(Number(button.dataset.row) - Number(current.dataset.row));
      next = buttons.indexOf(
        column.reduce(
          (best, button) => (distance(button) < distance(best) ? button : best),
          adjacent,
        ),
      );
    }
  } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    if (weekly) return;
    const adjacent = index + (event.key === "ArrowDown" ? 1 : -1);
    if (buttons[adjacent]?.dataset.column === event.target.dataset.column) next = adjacent;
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
  if (weekly)
    return weeks.map((week) => ({
      column: week.index + 1,
      row: 1,
      date:
        week.startDate === week.endDate ? week.startDate : `${week.startDate} / ${week.endDate}`,
      count: week.totalCount,
      tokens: week.totalTokens,
      level: week.level,
    }));
  return weeks.flatMap((week) =>
    week.days.map((day) => ({
      ...day,
      column: week.index + 1,
      row: (heatmapDayOffset(day.date, start) % 7) + 1,
    })),
  );
}

function ActivityPlot({
  weeks,
  mode,
}: {
  weeks: readonly ActivityHeatmapWeek[];
  mode: ActivityHeatmapMode;
}) {
  const gt = useGT();
  const weekly = mode === "weekly";
  const points = plotPoints(weeks, weekly);
  const [focusedIndex, setFocusedIndex] = useState(0);
  return (
    <div data-slot="heatmap-scroll">
      <div
        data-slot="heatmap-canvas"
        style={{ "--week-count": (weeks.at(-1)?.index ?? 0) + 1 } as CSSProperties}
      >
        <div
          role="group"
          aria-label={weekly ? gt("Weekly activity") : gt("Daily activity")}
          data-slot={weekly ? "heatmap-weekly-grid" : "heatmap-daily-grid"}
          onKeyDown={(event) => navigateMarks(event, weekly)}
          onFocus={(event) => {
            if (!(event.target instanceof HTMLButtonElement)) return;
            setFocusedIndex(
              Array.from(event.currentTarget.querySelectorAll("button")).indexOf(event.target),
            );
          }}
        >
          {points.map((point, index) => (
            <ActivityMark
              key={point.date}
              point={point}
              weekly={weekly}
              active={index === Math.min(focusedIndex, points.length - 1)}
            />
          ))}
        </div>
        <MonthLabels weeks={weeks} />
      </div>
    </div>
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
  const current = mode ?? selection;
  const ready = !loading && !errorMessage && days.length > 0;
  const weeks = ready ? buildHeatmapWeeks(days) : [];
  return (
    <section
      aria-label={gt("Activity")}
      data-slot="activity-heatmap"
      data-mode={current}
      aria-busy={loading || undefined}
    >
      <header data-slot="personal-section-header">
        <h2 data-slot="personal-section-title">
          <T>Activity</T>
        </h2>
        <div data-slot="heatmap-controls">
          <div role="group" aria-label={gt("Activity granularity")} data-slot="heatmap-mode-track">
            {(["daily", "weekly"] as const).map((option) => (
              <button
                type="button"
                key={option}
                aria-pressed={current === option}
                data-slot="heatmap-mode-button"
                disabled={!ready || (mode !== undefined && !onModeChange)}
                onClick={() => {
                  if (current === option) return;
                  if (mode === undefined) setSelection(option);
                  onModeChange?.(option);
                }}
              >
                {option === "daily" ? <T>Daily</T> : <T>Weekly</T>}
              </button>
            ))}
          </div>
          {ready && (
            <span data-slot="heatmap-total">
              {totalLabel ??
                gt("{count} turns", {
                  count: formatCountValue(weeks.reduce((sum, week) => sum + week.totalCount, 0)),
                })}
            </span>
          )}
        </div>
      </header>
      {loading ? (
        <Skeleton className="h-24 w-full" shape="card" />
      ) : errorMessage ? (
        <p role="alert" data-slot="settings-state-description">
          {errorMessage}
        </p>
      ) : !ready ? (
        <p data-slot="settings-state-description">
          <T>No activity yet</T>
        </p>
      ) : (
        <ActivityPlot weeks={weeks} mode={current} />
      )}
    </section>
  );
}
