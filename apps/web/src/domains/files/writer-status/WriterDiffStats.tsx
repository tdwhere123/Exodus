export function WriterDiffStats({
  added,
  removed,
}: {
  readonly added: number;
  readonly removed: number;
}) {
  if (added === 0 && removed === 0) return null;
  return (
    <span data-slot="writer-diff-stats">
      {added > 0 && <span data-kind="add">+{added}</span>}
      {removed > 0 && <span data-kind="del">−{removed}</span>}
    </span>
  );
}
