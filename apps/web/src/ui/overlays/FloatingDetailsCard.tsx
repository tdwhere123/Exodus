import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { T, useGT, Var } from "gt-react";
import {
  useLayoutEffect,
  useState,
  type ComponentProps,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
} from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../cn";
import { CaretDown, CaretUp } from "../icons";
import { ScrollArea } from "../layout/scroll-area";
import { Button } from "../primitives/button";
import { Popover, PopoverCreateHandle, PopoverPopup } from "./popover";

export const FLOATING_DETAILS_CARD_GAP = 12;
export const FLOATING_DETAILS_CARD_WIDTH = 280;
export const FLOATING_DETAILS_CLEARANCE = 16;

export type FloatingDetailsDensity = "full" | "compact" | "essential";
export type FloatingDetailsMode = "docked" | "popover";

export interface FloatingDetailsCardPlacement {
  readonly x: number;
  readonly right: number;
  readonly width: number;
  readonly y: number;
  readonly height: number;
}

export function resolveFloatingDetailsDensity(
  height: number,
  content: { readonly full: number; readonly compact: number },
): FloatingDetailsDensity {
  if (content.full === 0 || content.full <= height) return "full";
  if (content.compact === 0 || content.compact <= height) return "compact";
  return "essential";
}

export function resolveFloatingDetailsCardLayout({
  container,
  narrowestWidth = container.width,
  lane,
  blockedBottomY = null,
  topInset = 0,
}: {
  readonly container: { readonly width: number; readonly height: number };
  readonly narrowestWidth?: number;
  readonly lane: { readonly padding: number; readonly minContentWidth: number };
  readonly blockedBottomY?: number | null;
  readonly topInset?: number;
}): FloatingDetailsCardPlacement | null {
  const gap = FLOATING_DETAILS_CARD_GAP;
  const width = FLOATING_DETAILS_CARD_WIDTH;
  const fitWidth = Math.min(narrowestWidth, container.width);
  if (fitWidth - width - gap - FLOATING_DETAILS_CLEARANCE - lane.padding < lane.minContentWidth) {
    return null;
  }
  const y = gap + topInset;
  const maxAvailableBottom =
    blockedBottomY === null
      ? container.height - gap
      : Math.min(container.height - gap, blockedBottomY - gap);
  const height = maxAvailableBottom - y;
  if (height < 160) return null;
  return {
    x: container.width - width - gap,
    right: gap,
    width,
    y,
    height,
  } as const;
}

export interface FloatingDetailsCardRenderState {
  readonly mode: FloatingDetailsMode;
  readonly density: FloatingDetailsDensity;
}

export interface FloatingDetailsCardProps {
  readonly open: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly mode?: FloatingDetailsMode;
  readonly placement?: FloatingDetailsCardPlacement | null;
  readonly anchor?: RefObject<Element | null>;
  readonly handle?: ReturnType<typeof PopoverCreateHandle>;
  readonly topInset?: number;
  readonly alignOffset?: number;
  readonly contentKey?: string;
  readonly maxHeightPx?: number;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly dockedClassName?: string;
  readonly onContextMenu?: MouseEventHandler<HTMLDivElement>;
  readonly children: ReactNode | ((state: FloatingDetailsCardRenderState) => ReactNode);
}

export function FloatingDetailsCard({
  open,
  onOpenChange,
  mode: modeOverride,
  placement = null,
  anchor,
  handle,
  topInset = 0,
  alignOffset = FLOATING_DETAILS_CARD_GAP - 8,
  contentKey = "default",
  maxHeightPx,
  ariaLabel,
  className,
  dockedClassName,
  onContextMenu,
  children,
}: FloatingDetailsCardProps) {
  const mode: FloatingDetailsMode = modeOverride ?? (placement ? "docked" : "popover");
  const [contentElement, setContentElement] = useState<HTMLDivElement | null>(null);
  const measurementKey = `${mode}:${placement?.width ?? FLOATING_DETAILS_CARD_WIDTH}:${contentKey}`;
  const [measurements, setMeasurements] = useState({
    key: measurementKey,
    heights: { full: 0, compact: 0 },
  });
  const contentHeights =
    measurements.key === measurementKey ? measurements.heights : { full: 0, compact: 0 };
  const availableHeight = placement?.height ?? maxHeightPx ?? 560;
  const density = resolveFloatingDetailsDensity(availableHeight, contentHeights);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- measures card height via ResizeObserver to pick density without scrolling unnecessarily
  useLayoutEffect(() => {
    const element = contentElement;
    if (!element || density === "essential") return;
    const measure = () => {
      const frame = element.closest<HTMLElement>("[data-slot='floating-details-card']");
      const next = element.offsetHeight + (frame ? frame.offsetHeight - frame.clientHeight : 0);
      setMeasurements((current) => {
        const heights = current.key === measurementKey ? current.heights : { full: 0, compact: 0 };
        return current.key === measurementKey && heights[density] === next
          ? current
          : { key: measurementKey, heights: { ...heights, [density]: next } };
      });
    };
    measure();
    return observeResize(element, measure);
  }, [contentElement, density, measurementKey]);

  const content = typeof children === "function" ? children({ mode, density }) : children;

  const card = (
    <div
      className={cn(
        "isolate contain-paint grid max-h-full w-70 grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl border border-(--ex-border)",
        className,
      )}
      style={
        mode === "docked" && placement
          ? { maxHeight: placement.height }
          : maxHeightPx !== undefined
            ? { maxHeight: maxHeightPx }
            : undefined
      }
      onContextMenu={onContextMenu}
      data-density={density}
      data-mode={mode}
      data-slot="floating-details-card"
    >
      <ScrollArea scrollFade className="min-h-0">
        <div ref={setContentElement} className="p-2">
          {content}
        </div>
      </ScrollArea>
    </div>
  );

  if (mode === "docked" && !anchor) {
    if (!open) return null;
    return (
      <aside
        aria-label={ariaLabel}
        className={cn(
          "z-20",
          placement && "absolute",
          topInset > 0 && "transition-[top] duration-150 ease-out motion-reduce:transition-none",
          dockedClassName,
        )}
        style={
          placement
            ? {
                right: placement.right,
                top: placement.y,
                width: placement.width,
                maxHeight: placement.height,
              }
            : undefined
        }
        data-density={density}
        data-floating-details-panel="docked"
      >
        {card}
      </aside>
    );
  }

  return (
    <Popover
      handle={handle}
      open={mode === "popover" && open}
      onOpenChange={(nextOpen) => onOpenChange?.(nextOpen)}
    >
      {mode === "docked" && open ? (
        <aside
          aria-label={ariaLabel}
          className={cn(
            "z-20",
            placement && "absolute",
            topInset > 0 && "transition-[top] duration-150 ease-out motion-reduce:transition-none",
            dockedClassName,
          )}
          style={
            placement
              ? {
                  right: placement.right,
                  top: placement.y,
                  width: placement.width,
                  maxHeight: placement.height,
                }
              : undefined
          }
          data-density={density}
          data-floating-details-panel="docked"
        >
          {card}
        </aside>
      ) : null}
      <PopoverPopup
        anchor={anchor}
        align="end"
        alignOffset={alignOffset}
        collisionAvoidance={{ side: "shift", align: "shift", fallbackAxisSide: "none" }}
        side="bottom"
        sideOffset={topInset}
        variant="panel"
        padding="none"
        role="dialog"
        aria-label={ariaLabel}
      >
        {mode === "popover" ? (
          <div data-density={density} data-floating-details-panel="popover">
            {card}
          </div>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

const detailsControlPartClasses = {
  row: "h-8 w-full min-w-0 justify-start gap-2.5 px-2.5 text-left text-sm font-medium text-(color:--ex-text) rounded-(--ex-radius-row)",
  title:
    "h-auto min-h-8 w-full min-w-0 justify-start items-start gap-2.5 px-2.5 pt-1.5 pb-0 text-left text-sm font-medium text-(color:--ex-text) rounded-(--ex-radius-row) disabled:opacity-100 [&>svg]:mt-px",
  icon: "size-6 justify-center rounded-(--ex-radius-control) p-0",
  meta: "h-6 gap-1 rounded-(--ex-radius-control) px-1.5 text-xs font-medium text-(color:--ex-text-muted)",
} as const;

export function FloatingDetailsControl({
  part = "row",
  multiline = false,
  tone = "default",
  className,
  children,
  render,
  ...props
}: ComponentProps<typeof Button> & {
  part?: keyof typeof detailsControlPartClasses;
  multiline?: boolean;
  tone?: "default" | "muted" | "primary" | "destructive";
}) {
  return useRender({
    defaultTagName: "button",
    render,
    props: {
      "data-slot": "floating-details-control",
      ...mergeProps<"button">(
        {
          type: render ? undefined : "button",
          className: cn(
            "relative inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap border border-transparent bg-transparent shadow-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-64 aria-disabled:cursor-not-allowed aria-disabled:opacity-64 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
            detailsControlPartClasses[part],
            multiline && "h-auto min-h-8 py-1.5 whitespace-normal disabled:opacity-100",
            tone === "muted" && "text-(color:--ex-text-muted) hover:text-(color:--ex-text)",
            tone === "primary" && "bg-(--ex-hover-fill) text-(color:--ex-text)",
            tone === "destructive" && "text-(color:--ex-error)",
            className,
          ),
        },
        props,
        { children },
      ),
    } as Record<string, unknown>,
  });
}

export function FloatingDetailsMoreButton({
  expanded,
  remaining,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly remaining: number;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const Icon = expanded ? CaretUp : CaretDown;
  return (
    <FloatingDetailsControl
      aria-expanded={expanded}
      aria-label={expanded ? gt("Show less") : gt("Show {remaining} more", { remaining })}
      onClick={onToggle}
      tone="muted"
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      {expanded ? (
        <T>Show less</T>
      ) : (
        <T>
          Show <Var>{remaining}</Var> more
        </T>
      )}
    </FloatingDetailsControl>
  );
}
