import { useGT } from "gt-react";
import { useId, type ComponentProps, type ReactNode } from "react";

import { FormRow, type FormRowLayout } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { CaretLeft, CaretRight, Minus, Plus } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";
import { SettingsJumpTarget } from "../navigation/SettingsJumpTarget";
import type { SettingsRowId } from "../settingsTypes";

export function settingsPage(total: number, page: number, size: number) {
  const last = Math.max(0, Math.ceil(total / size) - 1);
  const current = Math.min(page, last);
  const start = current * size;
  return { current, last, start, end: Math.min(start + size, total), total };
}

export function SettingsPager({
  range: { current, last, start, end, total },
  onChange,
}: {
  readonly range: ReturnType<typeof settingsPage>;
  readonly onChange: (index: number) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-1">
      <span
        aria-live="polite"
        className="whitespace-nowrap text-(length:--ex-text-caption) text-(--ex-text-muted) tabular-nums"
      >
        {last > 0 ? `${start + 1}–${end} / ${total}` : total}
      </span>
      {last > 0 && (
        <>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Previous page")}
            disabled={!current}
            onClick={() => onChange(current - 1)}
          >
            <CaretLeft aria-hidden="true" />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Next page")}
            disabled={current === last}
            onClick={() => onChange(current + 1)}
          >
            <CaretRight aria-hidden="true" />
          </Button>
        </>
      )}
    </div>
  );
}

interface SettingsSelectOption<T extends string = string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly hint?: string;
  readonly disabled?: boolean;
}
type OptIn<T extends string> = SettingsSelectOption<T> | readonly [T, ReactNode];
type SegIn<T extends string> = SegmentedControlItem<T> | readonly [T, ReactNode];

interface RowBase {
  readonly label: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly rowKey?: SettingsRowId | undefined;
  readonly id?: string | undefined;
  readonly layout?: FormRowLayout | undefined;
  readonly className?: string | undefined;
}

const rowProps = (p: RowBase, htmlFor?: string) => ({
  label: p.rowKey ? <SettingsJumpTarget id={p.rowKey}>{p.label}</SettingsJumpTarget> : p.label,
  description: p.description,
  ...(htmlFor !== undefined ? { htmlFor } : {}),
  ...(p.layout !== undefined ? { layout: p.layout } : {}),
  ...(p.className !== undefined ? { className: p.className } : {}),
});

export function SettingsSelect<T extends string>(p: {
  readonly id?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly value: T;
  readonly options: ReadonlyArray<OptIn<T>>;
  readonly onValueChange: (value: T) => void;
  readonly disabled?: boolean | undefined;
  readonly size?: "sm" | "default" | "lg" | "xs" | "compact" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly selectedLabel?: ReactNode | undefined;
  readonly placeholder?: ReactNode | undefined;
  readonly triggerSlot?: string | undefined;
}) {
  const norm = p.options.map((o): SettingsSelectOption<T> =>
    Array.isArray(o) ? { value: o[0], label: o[1] } : (o as SettingsSelectOption<T>),
  );
  const items = norm.map((o) => ({
    value: o.value,
    label: typeof o.label === "string" ? o.label : o.value,
  }));
  const cur = norm.find((o) => o.value === p.value);
  return (
    <Select
      value={p.value}
      items={items}
      disabled={p.disabled}
      onValueChange={(next) => {
        const hit = norm.find((o) => o.value === next);
        if (hit) p.onValueChange(hit.value);
      }}
    >
      <SelectTrigger
        id={p.id}
        data-slot={p.triggerSlot ?? "settings-select-trigger"}
        aria-label={p.ariaLabel}
        size={p.size ?? "sm"}
      >
        <SelectValue>{p.selectedLabel ?? cur?.label ?? p.placeholder ?? p.value}</SelectValue>
      </SelectTrigger>
      <SelectPopup align={p.align ?? "start"}>
        {norm.map((o) => (
          <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
            {o.hint ? (
              <span className="flex flex-col gap-0.5">
                <span>{o.label}</span>
                <span className="text-(length:--ex-text-micro) text-(--ex-text-muted)">
                  {o.hint}
                </span>
              </span>
            ) : (
              o.label
            )}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export const SettingsGroup = (p: {
  readonly title: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly action?: ReactNode | undefined;
  readonly children: ReactNode;
}) => (
  <FormSection title={p.title} description={p.description} action={p.action}>
    <InsetGroup>{p.children}</InsetGroup>
  </FormSection>
);

export function SettingsSwitchRow(
  p: RowBase & {
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly switchAriaLabel?: string;
    readonly onCheckedChange: (checked: boolean) => void;
  },
) {
  const gen = useId();
  const id = p.id ?? gen;
  return (
    <FormRow
      {...rowProps(p, id)}
      control={
        <Switch
          id={id}
          aria-label={p.switchAriaLabel}
          checked={p.checked}
          disabled={p.disabled}
          onCheckedChange={p.onCheckedChange}
        />
      }
    />
  );
}

export function SettingsSelectRow<T extends string>(
  p: RowBase & ComponentProps<typeof SettingsSelect<T>>,
) {
  const { label, description, rowKey, id, layout, className, ariaLabel, ...rest } = p;
  const gen = useId();
  const cid = id ?? gen;
  return (
    <FormRow
      {...rowProps({ label, description, rowKey, layout, className }, cid)}
      control={
        <SettingsSelect
          {...rest}
          ariaLabel={ariaLabel ?? (typeof label === "string" ? label : undefined)}
          id={cid}
        />
      }
    />
  );
}

export function SettingsSegmentedRow<T extends string>(
  p: RowBase & {
    readonly ariaLabel?: string | undefined;
    readonly value: T;
    readonly items: ReadonlyArray<SegIn<T>>;
    readonly optimistic?: boolean;
    readonly onValueChange: (value: T) => void;
    readonly disabled?: boolean | undefined;
    readonly size?: "sm" | "md" | undefined;
  },
) {
  const segs = p.items.map((s): SegmentedControlItem<T> =>
    Array.isArray(s) ? { id: s[0], label: s[1] } : (s as SegmentedControlItem<T>),
  );
  const items = p.disabled ? segs.map((i) => ({ ...i, disabled: i.disabled ?? true })) : segs;
  return (
    <FormRow
      {...rowProps(p)}
      control={
        <SegmentedControl
          optimistic={p.optimistic ?? true}
          size={p.size ?? "sm"}
          ariaLabel={p.ariaLabel ?? (typeof p.label === "string" ? p.label : "")}
          value={p.value}
          items={items}
          onValueChange={p.onValueChange}
        />
      }
    />
  );
}

export function SettingsSliderRow(
  p: RowBase & {
    readonly ariaLabel: string;
    readonly decreaseLabel: string;
    readonly increaseLabel: string;
    readonly value: number;
    readonly min: number;
    readonly max: number;
    readonly step?: number;
    readonly unit?: string;
    readonly disabled?: boolean;
    readonly onValueChange: (next: number) => void;
  },
) {
  const step = p.step ?? 1;
  return (
    <FormRow
      {...rowProps(p)}
      control={
        <div data-slot="settings-stepper" aria-label={p.ariaLabel}>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={p.disabled || p.value <= p.min}
            aria-label={p.decreaseLabel}
            onClick={() => p.onValueChange(Math.max(p.min, p.value - step))}
          >
            <Minus size={12} weight="regular" aria-hidden="true" />
          </Button>
          <span data-slot="settings-mono-value">{`${p.value}${p.unit ?? ""}`}</span>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={p.disabled || p.value >= p.max}
            aria-label={p.increaseLabel}
            onClick={() => p.onValueChange(Math.min(p.max, p.value + step))}
          >
            <Plus size={12} weight="regular" aria-hidden="true" />
          </Button>
        </div>
      }
    />
  );
}

export const SettingsActionRow = (
  p: RowBase & {
    readonly actionLabel: ReactNode;
    readonly variant?: ComponentProps<typeof Button>["variant"];
    readonly disabled?: boolean | undefined;
    readonly onAction?: (() => void) | undefined;
    readonly icon?: ReactNode | undefined;
  },
) => (
  <FormRow
    {...rowProps(p)}
    control={
      <Button
        type="button"
        size="xs"
        variant={p.variant ?? "secondary"}
        disabled={p.disabled}
        onClick={p.onAction}
      >
        {p.icon}
        {p.actionLabel}
      </Button>
    }
  />
);

export const SettingsDisclosure = (p: {
  readonly summary: ReactNode;
  readonly children: ReactNode;
  readonly open?: boolean;
  readonly onToggle?: (open: boolean) => void;
  readonly slot?: string;
  readonly className?: string;
}) => (
  <details
    data-slot={p.slot ?? "settings-secondary-disclosure"}
    open={p.open}
    className={p.className}
    onToggle={p.onToggle ? (e) => p.onToggle!(e.currentTarget.open) : undefined}
  >
    <summary data-slot="settings-disclosure-summary">{p.summary}</summary>
    {p.children}
  </details>
);
