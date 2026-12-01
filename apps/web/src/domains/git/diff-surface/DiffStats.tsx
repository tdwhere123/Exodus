import { useGT } from "gt-react";

export function formatCompactDiffCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 999_500) {
    const k = value / 1000;
    return `${k < 10 ? k.toFixed(1).replace(/\.0$/, "") : Math.round(k)}k`;
  }
  if (value < 999_500_000) {
    const m = value / 1_000_000;
    return `${m < 10 ? m.toFixed(1).replace(/\.0$/, "") : Math.round(m)}m`;
  }
  const b = value / 1_000_000_000;
  return `${b < 10 ? b.toFixed(1).replace(/\.0$/, "") : Math.round(b)}b`;
}

export function DiffStats({ additions, deletions }: { additions: number; deletions: number }) {
  const gt = useGT();
  if (!additions && !deletions) return null;
  return (
    <span
      role="group"
      data-slot="diff-file-stats"
      aria-label={gt("{additions} additions, {deletions} deletions", { additions, deletions })}
    >
      {additions > 0 && (
        <span data-slot="diff-stat-add" aria-hidden="true">
          +{formatCompactDiffCount(additions)}
        </span>
      )}
      {deletions > 0 && (
        <span data-slot="diff-stat-del" aria-hidden="true">
          -{formatCompactDiffCount(deletions)}
        </span>
      )}
    </span>
  );
}
