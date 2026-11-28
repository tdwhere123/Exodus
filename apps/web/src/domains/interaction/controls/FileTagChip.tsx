import type { ReactNode } from "react";
import { File } from "~/ui/icons";

export function FileTagChipContent(props: { icon?: ReactNode; label: string }) {
  return (
    <>
      {props.icon ?? (
        <File aria-hidden className="size-3.5 shrink-0 text-(color:--ex-text-muted)" />
      )}
      <span
        dir="auto"
        data-slot="context-chip-label"
        className="block min-w-0 self-baseline overflow-x-clip text-ellipsis whitespace-nowrap underline decoration-transparent decoration-1 underline-offset-[0.2em] transition-colors motion-reduce:transition-none [:is(button:enabled,a):hover>&]:decoration-current"
      >
        {props.label}
      </span>
    </>
  );
}
