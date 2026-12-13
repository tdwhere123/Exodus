import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cn } from "../cn";
import { observeResize } from "../dom/observeResize";
import { useExodusReducedMotion } from "../motion/motionTokens";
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
  readonly variant?: "track" | "text";
  /** Set false when only the owner can confirm the selected value. */
  readonly optimistic?: boolean;
  readonly ariaLabel: string;
  readonly className?: string;
}

interface ThumbBox {
  readonly left: number;
  readonly width: number;
}

const OPTIMISTIC_ROLLBACK_MS = 2500;

/** Use text for panel navigation, track for compact form choices. */
export function SegmentedControl<T extends string>({
  items,
  value,
  onValueChange,
  size = "sm",
  variant = "track",
  optimistic = true,
  ariaLabel,
  className,
}: SegmentedControlProps<T>) {
  const reducedMotion = useExodusReducedMotion();
  const trackRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef(new Map<T, HTMLButtonElement>());
  const hasMeasuredRef = useRef(false);

  const [optimisticState, setOptimisticState] = useState<{
    readonly pending: T | null;
    readonly basePropValue: T;
  }>({ pending: null, basePropValue: value });
  const [thumb, setThumb] = useState<{ readonly box: ThumbBox | null; readonly animate: boolean }>({
    box: null,
    animate: false,
  });

  const activeOptimistic =
    optimistic &&
    optimisticState.pending !== null &&
    optimisticState.basePropValue === value &&
    optimisticState.pending !== value &&
    items.some((item) => item.id === optimisticState.pending && !item.disabled)
      ? optimisticState.pending
      : null;
  const effectiveValue = activeOptimistic ?? value;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- rolls back optimistic selection if an async command rejects
  useEffect(() => {
    if (activeOptimistic === null) return;
    const timeoutId = window.setTimeout(() => {
      setOptimisticState((current) =>
        current.pending === activeOptimistic ? { pending: null, basePropValue: value } : current,
      );
    }, OPTIMISTIC_ROLLBACK_MS);
    return () => window.clearTimeout(timeoutId);
  }, [activeOptimistic, value]);

  // Measure the selected tab locally inside the track so the pill glides via pure GPU transform
  // without Framer Motion viewport FLIP stutter inside scrolled or transformed containers.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- measures active tab offsetLeft/offsetWidth before paint
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || variant === "text") return;

    const syncThumb = (allowAnimate: boolean) => {
      const selectedButton = buttonRefs.current.get(effectiveValue);
      if (!selectedButton) {
        setThumb({ box: null, animate: false });
        return;
      }
      const nextBox: ThumbBox = {
        left: selectedButton.offsetLeft,
        width: selectedButton.offsetWidth,
      };
      if (nextBox.width <= 0) return;
      const shouldAnimate = allowAnimate && hasMeasuredRef.current && !reducedMotion;
      hasMeasuredRef.current = true;
      setThumb((current) => {
        if (
          current.box !== null &&
          current.box.left === nextBox.left &&
          current.box.width === nextBox.width
        ) {
          return current;
        }
        return { box: nextBox, animate: shouldAnimate };
      });
    };

    syncThumb(true);
    return observeResize(track, () => syncThumb(false));
  }, [effectiveValue, reducedMotion, variant]);

  const enabled = items.filter((item) => !item.disabled);
  const focusTarget = enabled.some((item) => item.id === effectiveValue)
    ? effectiveValue
    : enabled[0]?.id;

  const commitValue = (nextId: T) => {
    if (optimistic && nextId !== effectiveValue) {
      setOptimisticState({ pending: nextId, basePropValue: value });
    }
    if (nextId !== value) {
      onValueChange(nextId);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = enabled.findIndex((item) => item.id === effectiveValue);
    const next = resolveRovingIndex(event.key, enabled.length, current);
    const target = next === null ? undefined : enabled[next];
    if (!target) return;
    event.preventDefault();
    commitValue(target.id);
    const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="tab"]:not(:disabled)',
    );
    tabs[next ?? 0]?.focus();
  };

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      data-slot="segmented-control"
      data-variant={variant}
      data-size={size}
      data-thumb-ready={thumb.box !== null ? "true" : undefined}
      data-thumb-animate={thumb.animate ? "true" : undefined}
      className={cn(className)}
      onKeyDown={handleKeyDown}
    >
      {variant === "track" && thumb.box !== null ? (
        <span
          aria-hidden="true"
          data-slot="segmented-control-thumb"
          style={{
            width: `${thumb.box.width}px`,
            transform: `translate3d(${thumb.box.left}px, 0, 0)`,
          }}
        />
      ) : null}
      {items.map((item) => {
        const selected = item.id === effectiveValue;
        return (
          <button
            key={item.id}
            ref={(el) => {
              if (el) buttonRefs.current.set(item.id, el);
              else buttonRefs.current.delete(item.id);
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={item.id === focusTarget ? 0 : -1}
            disabled={item.disabled}
            data-slot="segmented-control-item"
            data-selected={selected ? "" : undefined}
            onClick={() => {
              if (!selected) commitValue(item.id);
            }}
          >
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
