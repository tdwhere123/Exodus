export function measuredSparklinePaths(values: ReadonlyArray<number | null>): readonly string[] {
  const finite = values.map((value) =>
    value !== null && Number.isFinite(value) && value >= 0 ? value : null,
  );
  const measured = finite.filter((value): value is number => value !== null);
  if (measured.length === 0) return [];
  const max = Math.max(...measured);
  const min = Math.min(...measured);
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
