import { type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

export interface EditorSelectOption {
  readonly value: string;
  readonly label: string;
}

export function EditorSelectRow({
  label,
  description,
  ariaLabel,
  value,
  onValueChange,
  items,
  disabled,
}: {
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly ariaLabel: string;
  readonly value: string;
  readonly onValueChange: (next: string) => void;
  readonly items: ReadonlyArray<EditorSelectOption>;
  readonly disabled: boolean;
}) {
  return (
    <FormRow
      label={label}
      description={description}
      control={
        <Select<string>
          value={value}
          onValueChange={(next) => {
            if (next !== null) onValueChange(next);
          }}
          items={items}
          disabled={disabled}
        >
          <SelectTrigger size="sm" aria-label={ariaLabel}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
