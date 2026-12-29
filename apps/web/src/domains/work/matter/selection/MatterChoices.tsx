import type { MatterCard } from "@exodus/contracts/work";
import { T } from "gt-react";
import type { ReactNode } from "react";
import { Button } from "~/ui/primitives/button";

export function MatterChoices({
  choices,
  target,
  busy,
  onChoose,
  placeholder,
  onClear,
}: {
  choices: readonly MatterCard[];
  target: string | null;
  busy: boolean;
  onChoose: (id: string) => void;
  placeholder?: ReactNode;
  onClear?: () => void;
}) {
  const selected = choices.find((c) => c.matterId === target);
  const emptyLabel = placeholder === undefined ? <T>Add to an existing matter</T> : placeholder;
  const titles = new Set<string>();
  const duplicates = new Set<string>();
  for (const { title } of choices) {
    if (titles.has(title)) duplicates.add(title);
    titles.add(title);
  }
  const label = (card: MatterCard) =>
    duplicates.has(card.title) ? card.title + " · " + card.matterId : card.title;
  return (
    <details key={target} className="max-h-48 overflow-auto">
      <summary className="cursor-pointer wrap-anywhere">
        {selected ? label(selected) : emptyLabel}
      </summary>
      <div className="flex min-w-0 flex-col">
        {onClear && target !== null && (
          <Button type="button" disabled={busy} size="sm" variant="ghost-muted" onClick={onClear}>
            <T>No primary matter</T>
          </Button>
        )}
        {choices.map((c) => (
          <Button
            type="button"
            key={c.matterId}
            disabled={busy}
            size="sm-multiline"
            variant="ghost-muted"
            onClick={() => onChoose(c.matterId)}
          >
            <span className="min-w-0 wrap-anywhere">{label(c)}</span>
          </Button>
        ))}
      </div>
    </details>
  );
}
