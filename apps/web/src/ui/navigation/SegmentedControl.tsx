import { motion, useReducedMotion } from "motion/react";
import { useId, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../cn";
import { INSTANT_TRANSITION } from "../motion/motionTokens";
import { resolveRovingIndex } from "./tabOverflow";
import "./navigation.css";

export interface SegmentedControlItem<T extends string> {
  readonly id: T;
  readonly label: ReactNode;
  readonly icon?: ReactNode;
  readonly count?: number;
  readonly disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  readonly items: ReadonlyArray<SegmentedControlItem<T>>;
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly size?: "sm" | "md";
  readonly ariaLabel: string;
  readonly className?: string;
}

/** Second-tier switch: one per panel header, an inset track with a raised selected pill. */
export function SegmentedControl<T extends string>({
  items,
  value,
  onValueChange,
  size = "sm",
  ariaLabel,
  className,
}: SegmentedControlProps<T>) {
  const groupId = useId();
  const reducedMotion = useReducedMotion() === true;
  const enabled = items.filter((item) => !item.disabled);
  const focusTarget = enabled.some((item) => item.id === value) ? value : enabled[0]?.id;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = enabled.findIndex((item) => item.id === value);
    const next = resolveRovingIndex(event.key, enabled.length, current);
    const target = next === null ? undefined : enabled[next];
    if (!target) return;
    event.preventDefault();
    if (target.id !== value) onValueChange(target.id);
    const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="tab"]:not(:disabled)',
    );
    tabs[next ?? 0]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      data-slot="segmented-control"
      data-size={size}
      className={cn(className)}
      onKeyDown={handleKeyDown}
    >
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={item.id === focusTarget ? 0 : -1}
            disabled={item.disabled}
            data-slot="segmented-control-item"
            data-selected={selected ? "" : undefined}
            onClick={() => {
              if (!selected) onValueChange(item.id);
            }}
          >
            {selected ? (
              <motion.span
                aria-hidden="true"
                layoutId={`segmented-thumb-${groupId}`}
                data-slot="segmented-control-thumb"
                transition={
                  reducedMotion
                    ? INSTANT_TRANSITION
                    : { type: "spring", stiffness: 520, damping: 38, mass: 0.8 }
                }
              />
            ) : null}
            {item.icon ? (
              <span data-slot="segmented-control-icon" aria-hidden="true">
                {item.icon}
              </span>
            ) : null}
            <span data-slot="segmented-control-label">{item.label}</span>
            {item.count === undefined ? null : (
              <span data-slot="segmented-control-count">{item.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
