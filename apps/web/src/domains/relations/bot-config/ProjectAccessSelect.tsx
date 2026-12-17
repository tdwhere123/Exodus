import { T, useGT } from "gt-react";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

type Access = "read" | "work";

export function ProjectAccessSelect({
  label,
  value,
  disabled,
  placeholder,
  onChange,
  onRemove,
}: {
  readonly label: string;
  readonly value: Access | null;
  readonly disabled: boolean;
  readonly placeholder?: string;
  readonly onChange: (next: Access) => void;
  readonly onRemove?: () => void;
}) {
  const gt = useGT();
  const items = [
    { value: "read" as const, label: gt("Read only") },
    { value: "work" as const, label: gt("Can work") },
  ];
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Select<Access | null>
        value={value}
        items={items}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger size="sm" aria-label={label}>
          <SelectValue placeholder={placeholder ?? gt("No access")} />
        </SelectTrigger>
        <SelectPopup align="end">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {value && onRemove ? (
        <Button size="xs" variant="ghost-muted" disabled={disabled} onClick={onRemove}>
          <T>Remove access</T>
        </Button>
      ) : null}
    </div>
  );
}
