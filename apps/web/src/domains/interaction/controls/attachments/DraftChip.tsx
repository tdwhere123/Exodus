import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { ArrowSquareOut, X } from "~/ui/icons";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import { InlineButton } from "~/ui/primitives/button";

/** Inspection never edits the draft. Removal is an independent keyboard stop. */
export function DraftChip({
  kind,
  name,
  removeLabel,
  disabled,
  onRemove,
  icon,
  source,
  children,
}: {
  readonly kind: "selection" | "attachment";
  readonly name: string;
  readonly removeLabel: string;
  readonly disabled: boolean;
  readonly onRemove: (button: HTMLButtonElement) => void;
  readonly icon: ReactNode;
  readonly source?: { readonly label: string; readonly open: () => boolean } | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [missed, setMissed] = useState(false);
  return (
    <div data-slot={kind === "selection" ? "composer-selection-chip" : "composer-attachment-chip"}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) setMissed(false);
          setOpen(next);
        }}
      >
        <PopoverTrigger
          data-slot="composer-chip-preview"
          aria-label={gt("Preview {name}", { name })}
        >
          {icon}
          <span data-slot="composer-chip-text">{name}</span>
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" width="md">
          <div data-slot="composer-chip-detail">
            <PopoverTitle>{name}</PopoverTitle>
            {children}
            {source && (
              <div>
                <InlineButton
                  onClick={() => {
                    if (source.open()) setOpen(false);
                    else setMissed(true);
                  }}
                >
                  {source.label}
                  <ArrowSquareOut size={13} aria-hidden />
                </InlineButton>
                {missed && (
                  <p role="status">
                    <T>Preview unavailable</T>
                  </p>
                )}
              </div>
            )}
          </div>
        </PopoverPopup>
      </Popover>
      <button
        type="button"
        data-slot="composer-chip-remove"
        aria-label={removeLabel}
        disabled={disabled}
        onClick={(event) => onRemove(event.currentTarget)}
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  );
}
