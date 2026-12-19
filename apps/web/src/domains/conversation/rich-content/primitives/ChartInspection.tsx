import type { RichChartSeries } from "@exodus/contracts/content";
import { useGT } from "gt-react";
import { useId } from "react";

export function ChartPointTargets({
  count,
  xFor,
  left,
  right,
  top,
  height,
  active,
  onSelect,
}: {
  count: number;
  xFor: (index: number) => number;
  left: number;
  right: number;
  top: number;
  height: number;
  active: number | null;
  onSelect: (index: number) => void;
}) {
  return (
    <g aria-hidden="true">
      {active !== null && active < count && (
        <line
          x1={xFor(active)}
          x2={xFor(active)}
          y1={top}
          y2={top + height}
          stroke="var(--ex-text-muted)"
          strokeDasharray="3 3"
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
            width={end - start}
            height={height}
            fill="transparent"
            onPointerEnter={() => onSelect(index)}
            onPointerDown={() => onSelect(index)}
            onClick={() => onSelect(index)}
          />
        );
      })}
    </g>
  );
}

export function ChartInspection({
  labels,
  series,
  unit,
  active,
  onSelect,
}: {
  labels: ReadonlyArray<string>;
  series: ReadonlyArray<{ entry: RichChartSeries; key: string; position: number }>;
  unit: string | undefined;
  active: number | null;
  onSelect: (index: number) => void;
}) {
  const gt = useGT();
  const selectId = useId();
  const statusId = useId();
  const selected = active !== null && active < labels.length ? active : null;
  if (labels.length === 0) return null;
  return (
    <div data-slot="rich-chart-inspection">
      <label htmlFor={selectId}>{gt("Inspect data point")}</label>
      <select
        id={selectId}
        data-slot="rich-native-select"
        value={selected ?? ""}
        aria-describedby={statusId}
        onChange={(event) => onSelect(Number(event.currentTarget.value))}
      >
        <option value="" disabled>
          {gt("Select a data point")}
        </option>
        {labels.map((label, index) => (
          <option key={JSON.stringify([label, index])} value={index}>
            {label} ({index + 1}/{labels.length})
          </option>
        ))}
      </select>
      <div id={statusId} data-slot="rich-chart-readout" role="status" aria-atomic="true">
        {selected === null ? (
          gt("Hover, tap, or select a data point to inspect its values.")
        ) : (
          <>
            <strong>{labels[selected]}</strong>
            {series.map(({ entry, key }) => {
              const value = entry.values[selected];
              return (
                <span key={key} data-ex-tabular="">
                  {entry.name}
                  {" · "}
                  {value == null ? gt("No data") : unit ? `${value} ${unit}` : String(value)}
                </span>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
