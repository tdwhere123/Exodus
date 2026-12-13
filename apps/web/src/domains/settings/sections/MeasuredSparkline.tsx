import { useState } from "react";
export function measuredSparklinePaths(
  values: ReadonlyArray<number | null>,
  fromZero = false,
): readonly string[] {
  const finite = values.map((value) =>
    value !== null && Number.isFinite(value) && value >= 0 ? value : null,
  );
  const measured = finite.filter((value): value is number => value !== null);
  if (measured.length === 0) return [];
  const max = Math.max(...measured);
  const min = fromZero ? 0 : Math.min(...measured);
  const span = max - min || 1;
  const width = 100;
  const height = 32;
  const step = finite.length <= 1 ? 0 : width / (finite.length - 1);
  const paths: string[] = [];
  let commands: string[] = [];
  const flush = () => {
    if (commands.length === 1) {
      const [move] = commands;
      const coords = move?.slice(1).split(",") ?? [];
      const x = Number(coords[0]);
      const y = coords[1];
      if (Number.isFinite(x) && y) {
        const left = Math.min(x, width - 1.2);
        commands[0] = `M${left.toFixed(2)},${y}`;
        commands.push(`L${(left + 1.2).toFixed(2)},${y}`);
      }
    }
    if (commands.length > 0) paths.push(commands.join(" "));
    commands = [];
  };
  finite.forEach((value, index) => {
    if (value === null) {
      flush();
      return;
    }
    const x = (index * step).toFixed(2);
    const y = (height - ((value - min) / span) * (height - 4) - 2).toFixed(2);
    commands.push(`${commands.length === 0 ? "M" : "L"}${x},${y}`);
  });
  flush();
  return paths;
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
  const paths = measuredSparklinePaths(values, true);
  const max = Math.max(...values.map((v) => v ?? 0));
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
          {paths.map((path) => {
            const x1 = path.slice(1, path.indexOf(","));
            const x2 = path.slice(path.lastIndexOf("L") + 1, path.lastIndexOf(","));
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
