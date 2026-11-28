import { useGT } from "gt-react";

import { formatCompactDiffCount } from "../core/diff/DiffStatLabel";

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
