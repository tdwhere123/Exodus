import { msg } from "gt-react";

import { cn } from "../cn";
import { WORDMARK_GEOMETRY } from "./wordmarkPaths";

export const EXODUS_WORDMARK_VARIANTS = ["l1", "l2", "l3", "a2"] as const;

export type ExodusWordmarkVariant = (typeof EXODUS_WORDMARK_VARIANTS)[number];

export type ExodusWordmarkSize = "compact" | "display";

/** Picker copy is marked with `msg()`; resolve it with `useMessages()` where it renders. */
export interface ExodusWordmarkMetadata {
  readonly label: string;
  readonly note: string;
  readonly slantDegrees: number;
}

export const EXODUS_WORDMARK_METADATA = {
  l1: {
    label: msg("Chancery italic"),
    note: msg("A broad nib gives the tilted e and the hooked x their sharp diagonal cuts."),
    slantDegrees: 11,
  },
  l2: {
    label: msg("Flowing Latin cursive"),
    note: msg("A pointed pen connects the open e, looped d and rising finish."),
    slantDegrees: 12,
  },
  l3: {
    label: msg("Humanist bookhand"),
    note: msg("A shallow lean, broad bowls and separate letters keep the small hand legible."),
    slantDegrees: 4,
  },
  a2: {
    label: msg("Flowing editorial script"),
    note: msg("Lively slant, spiral capital, strong thick-thin contrast and a warm upward finish."),
    slantDegrees: 12,
  },
} as const satisfies Record<ExodusWordmarkVariant, ExodusWordmarkMetadata>;

/** CSS pixel heights; `compact` sits beside the space switcher in the 40px top bar. */
export const EXODUS_WORDMARK_HEIGHTS = {
  compact: 17,
  display: 36,
} as const satisfies Record<ExodusWordmarkSize, number>;

const SIZE_CLASSES = {
  compact: "h-[17px] w-auto",
  display: "h-9 w-auto",
} as const satisfies Record<ExodusWordmarkSize, string>;

export interface ExodusWordmarkProps {
  readonly variant?: ExodusWordmarkVariant;
  readonly size?: ExodusWordmarkSize;
  readonly className?: string;
  readonly decorative?: boolean;
}

export function ExodusWordmark({
  variant = "l2",
  size = "compact",
  className,
  decorative = false,
}: ExodusWordmarkProps) {
  const resolvedVariant = EXODUS_WORDMARK_VARIANTS.includes(variant) ? variant : "l2";
  const geometry = WORDMARK_GEOMETRY[resolvedVariant];
  const height = EXODUS_WORDMARK_HEIGHTS[size];
  const width = Math.round((height * geometry.width) / geometry.height);
  const compactStroke = size === "compact" ? geometry.compactStroke : undefined;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${geometry.width} ${geometry.height}`}
      width={width}
      height={height}
      fill="currentColor"
      focusable="false"
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "Exodus"}
      aria-hidden={decorative ? true : undefined}
      data-slot="exodus-wordmark"
      data-variant={resolvedVariant}
      data-size={size}
      className={cn("block shrink-0 overflow-visible", SIZE_CLASSES[size], className)}
    >
      <path
        d={geometry.d}
        fillRule="nonzero"
        stroke={compactStroke === undefined ? undefined : "currentColor"}
        strokeWidth={compactStroke}
        strokeLinejoin={compactStroke === undefined ? undefined : "round"}
      />
    </svg>
  );
}
