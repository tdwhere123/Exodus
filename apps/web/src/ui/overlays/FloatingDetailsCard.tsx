import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { T, useGT, Var } from "gt-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type Dispatch,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";

import { observeResize } from "../dom/observeResize";
import { cn } from "../cn";
import { CaretDown, CaretUp } from "../icons";
import { ScrollArea } from "../layout/scroll-area";
import {
  CARD_EXIT_TRANSITION,
  CARD_TRANSITION,
  INSTANT_TRANSITION,
  SPRING_SNAP,
  useExodusReducedMotion,
} from "../motion/motionTokens";
import { animatePanelSpring } from "../motion/panelSpring";
import { Button } from "../primitives/button";
import { AnimatedHeight } from "../surfaces/AnimatedHeight";
import { Popover, PopoverCreateHandle, PopoverPopup } from "./popover";

export const FLOATING_DETAILS_CARD_GAP = 12;
export const FLOATING_DETAILS_CARD_WIDTH = 280;
export const FLOATING_DETAILS_CLEARANCE = 16;
const DEFAULT_FLOATING_DETAILS_ALIGN_OFFSET = 0;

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
  width = FLOATING_DETAILS_CARD_WIDTH,
}: {
  readonly container: { readonly width: number; readonly height: number };
  readonly narrowestWidth?: number;
  readonly lane: { readonly padding: number; readonly minContentWidth: number };
  readonly blockedBottomY?: number | null;
  readonly topInset?: number;
  readonly width?: number;
}): FloatingDetailsCardPlacement | null {
  const gap = FLOATING_DETAILS_CARD_GAP;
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
  readonly portalContainer?: HTMLElement | null;
  readonly anchor?: RefObject<Element | null>;
  readonly handle?: ReturnType<typeof PopoverCreateHandle>;
  readonly topInset?: number;
  readonly popoverSideOffset?: number | undefined;
  readonly align?: "center" | "end";
  readonly alignOffset?: number;
  readonly contentKey?: string;
  readonly maxHeightPx?: number;
  /** Card width in px when no docked placement dictates it; defaults to the 280px slot. */
  readonly width?: number;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
  readonly dockedClassName?: string | undefined;
  readonly onContextMenu?: MouseEventHandler<HTMLDivElement>;
  readonly children: ReactNode | ((state: FloatingDetailsCardRenderState) => ReactNode);
}

export function FloatingDetailsCard({
  open,
  onOpenChange,
  mode: modeOverride,
  placement = null,
  portalContainer = null,
  anchor,
  handle,
  topInset = 0,
  popoverSideOffset,
  align = "end",
  alignOffset = DEFAULT_FLOATING_DETAILS_ALIGN_OFFSET,
  contentKey = "default",
  maxHeightPx,
  width,
  ariaLabel,
  className,
  dockedClassName,
  onContextMenu,
  children,
}: FloatingDetailsCardProps) {
  const mode: FloatingDetailsMode = modeOverride ?? (placement ? "docked" : "popover");
  const [contentElement, setContentElement] = useState<HTMLDivElement | null>(null);
  const cardWidth =
    placement?.width ??
    (mode === "docked" && placement === null ? undefined : (width ?? FLOATING_DETAILS_CARD_WIDTH));
  const measurementKey = `${mode}:${cardWidth}:${contentKey}`;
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
    let frameId: number | null = null;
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
    const scheduleMeasure = () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        measure();
      });
    };
    measure();
    const stopObserving = observeResize(element, scheduleMeasure);
    return () => {
      stopObserving();
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, [contentElement, density, measurementKey]);

  const content = typeof children === "function" ? children({ mode, density }) : children;

  const card = (
    <div
      className={cn(
        "isolate contain-paint grid max-h-full grid-rows-[minmax(0,1fr)] overflow-hidden",
        mode === "docked"
          ? "rounded-(--ex-radius-floating)"
          : "rounded-(--ex-radius-floating) border-0",
        className,
      )}
      style={{
        width: cardWidth,
        maxHeight:
          mode === "popover"
            ? `min(var(--available-height, 100dvh), ${availableHeight}px)`
            : (placement?.height ?? maxHeightPx),
        maxWidth: mode === "popover" ? "var(--available-width, 100vw)" : undefined,
      }}
      onContextMenu={onContextMenu}
      data-density={density}
      data-ex-glass={mode === "docked" ? "dropdown" : undefined}
      data-mode={mode}
      data-slot="floating-details-card"
    >
      <ScrollArea scrollFade className="min-h-0">
        <FloatingDetailsBody contentKey={contentKey} onElementChange={setContentElement}>
          {content}
        </FloatingDetailsBody>
      </ScrollArea>
    </div>
  );

  // Closing releases the activity column's portal immediately. Presence must
  // retain that portal and its last geometry to reverse a close in place.
  const docked = (
    <AnimatePresence initial={false}>
      {mode === "docked" && open ? (
        <FloatingDetailsDock
          key="floating-details-dock"
          portalContainer={portalContainer}
          ariaLabel={ariaLabel}
          placement={placement}
          topInset={topInset}
          density={density}
          className={dockedClassName}
        >
          {card}
        </FloatingDetailsDock>
      ) : null}
    </AnimatePresence>
  );

  if (mode === "docked" && !anchor) return docked;

  return (
    <Popover
      handle={handle}
      open={mode === "popover" && open}
      onOpenChange={(nextOpen) => onOpenChange?.(nextOpen)}
    >
      {docked}
      <PopoverPopup
        render={<FloatingDetailsPopup open={mode === "popover" && open} />}
        data-floating-details-motion=""
        anchor={anchor}
        align={align}
        alignOffset={alignOffset}
        collisionAvoidance={{ side: "shift", align: "shift", fallbackAxisSide: "none" }}
        side="bottom"
        sideOffset={popoverSideOffset ?? Math.max(12, topInset)}
        variant="panel"
        panelWidth={cardWidth}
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

function FloatingDetailsPopup({ open, ref, ...props }: ComponentProps<"div"> & { open: boolean }) {
  const popup = useRef<HTMLDivElement>(null);
  const travel = useRef({ position: open ? 0 : 1, velocity: 0 });
  const reducedMotion = useExodusReducedMotion();
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- start on the Base UI popup before it checks native animations for exit completion
  useLayoutEffect(() => {
    const element = popup.current;
    const to = open ? 1 : 0;
    const { position, velocity } = travel.current;
    if (reducedMotion || !element?.animate || (position === to && !velocity)) {
      travel.current = { position: to, velocity: 0 };
      return;
    }
    const spring = animatePanelSpring(element, position, to, velocity, (progress) => ({
      opacity: progress,
      transform: `translateY(${-6 * (1 - progress)}px)`,
    }));
    return () => {
      travel.current = spring.interrupt();
    };
  }, [open, reducedMotion]);

  return useRender({ ref: [popup, ref ?? null], props });
}

const DOCK_HIDDEN = { opacity: 0, x: 10, y: -3 } as const;
const DOCK_SHOWN = { opacity: 1, x: 0, y: 0 } as const;

function FloatingDetailsBody({
  contentKey,
  onElementChange,
  children,
}: {
  readonly contentKey: string;
  readonly onElementChange: Dispatch<SetStateAction<HTMLDivElement | null>>;
  readonly children: ReactNode;
}) {
  const reducedMotion = useExodusReducedMotion();
  return (
    <AnimatedHeight>
      <div className="relative">
        <AnimatePresence initial={false} mode="popLayout">
          <motion.div
            key={contentKey}
            // The outgoing body unmounts after the incoming one mounts; only clear our own element.
            ref={(element: HTMLDivElement) => {
              onElementChange(element);
              return () => onElementChange((current) => (current === element ? null : current));
            }}
            className="p-1.5"
            initial={reducedMotion ? false : { opacity: 0, y: 6 }}
            animate={{
              opacity: 1,
              y: 0,
              transition: reducedMotion ? INSTANT_TRANSITION : CARD_TRANSITION,
            }}
            exit={
              reducedMotion
                ? { opacity: 0, transition: INSTANT_TRANSITION }
                : { opacity: 0, y: -4, transition: CARD_EXIT_TRANSITION }
            }
            data-content-key={contentKey}
            data-slot="floating-details-body"
          >
            {children}
          </motion.div>
        </AnimatePresence>
      </div>
    </AnimatedHeight>
  );
}

function FloatingDetailsDock({
  portalContainer,
  ariaLabel,
  placement,
  topInset,
  density,
  className,
  children,
}: {
  readonly portalContainer: HTMLElement | null;
  readonly ariaLabel: string | undefined;
  readonly placement: FloatingDetailsCardPlacement | null;
  readonly topInset: number;
  readonly density: FloatingDetailsDensity;
  readonly className: string | undefined;
  readonly children: ReactNode;
}) {
  const reducedMotion = useExodusReducedMotion();
  const present = useIsPresent();
  // In-flow cards already occupy their full gutter at both widths.
  const hidden = placement ? DOCK_HIDDEN : { opacity: 0 };
  const panel = (
    <motion.aside
      inert={!present}
      aria-label={ariaLabel}
      className={cn(
        "z-20",
        placement && "absolute",
        topInset > 0 &&
          "transition-[top] duration-(--ex-duration-micro) ease-(--ex-ease-crisp) motion-reduce:transition-none",
        className,
      )}
      style={
        placement
          ? {
              right: placement.right,
              top: placement.y,
              width: placement.width,
              maxHeight: placement.height,
            }
          : {}
      }
      initial={reducedMotion ? false : hidden}
      animate={DOCK_SHOWN}
      exit={reducedMotion ? { opacity: 0 } : hidden}
      transition={reducedMotion ? INSTANT_TRANSITION : SPRING_SNAP}
      data-density={density}
      data-floating-details-panel="docked"
      data-slot="floating-details-dock"
    >
      {children}
    </motion.aside>
  );
  return portalContainer ? createPortal(panel, portalContainer) : panel;
}

/** Compact identity header: portrait, name, role/presence subtitle and a trailing overflow slot. */
export function FloatingDetailsHeader({
  portrait,
  title,
  subtitle,
  actions,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title" | "children"> & {
  readonly portrait?: ReactNode;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div
      data-slot="floating-details-header"
      className={cn("flex min-w-0 items-center gap-2.5 px-2 pt-1.5 pb-2", className)}
      {...props}
    >
      {portrait ? (
        <span
          data-slot="floating-details-portrait"
          className="relative flex size-10 shrink-0 items-end justify-center rounded-full [&>img]:size-full [&>img]:object-contain"
        >
          {portrait}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="truncate text-base leading-snug font-semibold tracking-tight text-(color:--ex-text)">
          {title}
        </div>
        {subtitle ? (
          <div className="flex min-w-0 items-center gap-1.5 truncate text-xs text-(color:--ex-text-muted) tabular-nums">
            {subtitle}
          </div>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-0.5 self-start">{actions}</div>
      ) : null}
    </div>
  );
}

/** Hairline that quiets at rest and firms up while the card is hovered or focused. */
export function FloatingDetailsDivider({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      data-slot="floating-details-divider"
      className={cn("mx-2 my-1 h-px bg-(--ex-border)", className)}
      {...props}
    />
  );
}

export function FloatingDetailsSection({
  label,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { readonly label?: ReactNode }) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={label ? labelId : undefined}
      data-slot="floating-details-section"
      className={cn("flex flex-col gap-px", className)}
      {...props}
    >
      {label ? (
        <div
          id={labelId}
          className="px-2.5 pt-1.5 pb-1 text-2xs leading-snug font-medium tracking-wide text-(color:--ex-text-muted)"
        >
          {label}
        </div>
      ) : null}
      {children}
    </div>
  );
}

const detailsControlPartClasses = {
  row: "h-8 w-full min-w-0 justify-start gap-2.5 px-2.5 text-left text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-normal hover:bg-(--ex-hover-fill) tabular-nums text-(color:--ex-text) rounded-(--ex-radius-row) [&>svg]:text-(color:--ex-text-muted)",
  title:
    "h-auto min-h-8 w-full min-w-0 justify-start items-start gap-2.5 px-2.5 pt-1.5 pb-0 text-left text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium text-(color:--ex-text) rounded-(--ex-radius-row) disabled:opacity-100 [&>svg]:mt-px [&>svg]:text-(color:--ex-text-muted)",
  icon: "size-7 justify-center rounded-(--ex-radius-row) p-0 text-(color:--ex-text-muted) hover:text-(color:--ex-text)",
  meta: "h-6 gap-1 rounded-(--ex-radius-control) px-1.5 text-xs font-medium tabular-nums text-(color:--ex-text-muted)",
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
            tone === "destructive" && "text-(color:--ex-error) [&>svg]:text-current",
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
