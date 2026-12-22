import { useGT } from "gt-react";
import { motion } from "motion/react";
import { Children, isValidElement, useState, type FocusEvent, type ReactNode } from "react";

import { cn } from "../cn";
import { INSTANT_TRANSITION, SCATTER_TRANSITION, useExodusReducedMotion } from "./motionTokens";
import "./motion.css";

export interface HoverScatterStackProps {
  readonly items: readonly ReactNode[];
  readonly overlapPx?: number;
  readonly scatterGapPx?: number;
  readonly maxVisible?: number;
  readonly overflowLabel?: string;
  readonly className?: string;
}

export interface PartitionedScatterStack<T> {
  readonly visible: readonly T[];
  readonly overflowCount: number;
}

export function partitionScatterStackItems<T>(
  items: readonly T[],
  maxVisible: number,
): PartitionedScatterStack<T> {
  const limit = Math.max(0, Math.floor(maxVisible));
  const visible = items.slice(0, limit);
  return {
    visible,
    overflowCount: Math.max(0, items.length - visible.length),
  };
}

export function HoverScatterStack({
  items,
  overlapPx = 8,
  scatterGapPx = 4,
  maxVisible = 4,
  overflowLabel,
  className,
}: HoverScatterStackProps) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const [engaged, setEngaged] = useState(false);

  const { visible, overflowCount } = partitionScatterStackItems(items, maxVisible);
  const isScattered = engaged && !reducedMotion;
  const transition = reducedMotion ? INSTANT_TRANSITION : SCATTER_TRANSITION;
  const scatterStep = overlapPx + scatterGapPx;

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    const nextFocused = event.relatedTarget;
    if (nextFocused instanceof Node && event.currentTarget.contains(nextFocused)) return;
    setEngaged(false);
  };

  if (visible.length === 0 && overflowCount === 0) return null;

  return (
    <div
      data-slot="hover-scatter-stack"
      data-scattered={isScattered ? "" : undefined}
      className={cn(className)}
      onMouseEnter={() => setEngaged(true)}
      onMouseLeave={() => setEngaged(false)}
      onFocus={() => setEngaged(true)}
      onBlur={handleBlur}
    >
      {Children.toArray(visible).map((item, index) => (
        <motion.span
          key={isValidElement(item) && item.key !== null ? item.key : String(item)}
          data-slot="hover-scatter-stack-item"
          initial={false}
          animate={{ x: isScattered ? index * scatterStep : 0 }}
          transition={transition}
          style={{ marginLeft: index === 0 ? 0 : -overlapPx, zIndex: index + 1 }}
        >
          {item}
        </motion.span>
      ))}
      {overflowCount > 0 ? (
        <motion.span
          data-slot="hover-scatter-stack-overflow"
          aria-label={overflowLabel ?? gt("+{count} more", { count: overflowCount })}
          initial={false}
          animate={{ x: isScattered ? visible.length * scatterStep : 0 }}
          transition={transition}
          style={{
            marginLeft: visible.length === 0 ? 0 : -overlapPx,
            zIndex: visible.length + 1,
          }}
        >
          +{overflowCount}
        </motion.span>
      ) : null}
    </div>
  );
}
