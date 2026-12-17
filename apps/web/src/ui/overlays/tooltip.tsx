import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type RefObject,
} from "react";

import { cn } from "../cn";

const COLLISION_PADDING = 5;

function readTitlebarCollisionInset(): number {
  if (typeof navigator === "undefined") return 0;
  const wco = (
    navigator as Navigator & {
      windowControlsOverlay?: { visible?: boolean; getTitlebarAreaRect?: () => DOMRect };
    }
  ).windowControlsOverlay;
  if (!wco?.visible || typeof wco.getTitlebarAreaRect !== "function") return 0;
  const rect = wco.getTitlebarAreaRect();
  return Number.isFinite(rect.height) && rect.height > 0 ? Math.round(rect.height) : 0;
}

const TooltipProvider = TooltipPrimitive.Provider;

type TooltipActionsRef = RefObject<TooltipPrimitive.Root.Actions | null>;

function createTooltipHoverTracker() {
  let hovered: { trigger: HTMLElement; owner: object; close: () => void } | null = null;
  return {
    hover(trigger: HTMLElement, owner: object, close: () => void) {
      hovered = { trigger, owner, close };
    },
    release(owner: object) {
      if (hovered?.owner === owner) hovered = null;
    },
    dismissUnfocused() {
      const tooltip = hovered;
      if (!tooltip) return;
      const focused = tooltip.trigger.ownerDocument.activeElement;
      if (focused && tooltip.trigger.contains(focused) && focused.matches(":focus-visible")) {
        return;
      }
      hovered = null;
      tooltip.close();
    },
  };
}

type TooltipHoverTracker = ReturnType<typeof createTooltipHoverTracker>;
const TooltipHoverContext = createContext<TooltipActionsRef | null>(null);
const TooltipScrollContext = createContext<TooltipHoverTracker | null>(null);

function TooltipScrollDismissArea({ onScrollCapture, ...props }: ComponentProps<"div">) {
  const [tracker] = useState(createTooltipHoverTracker);
  return (
    <TooltipScrollContext value={tracker}>
      <div
        {...props}
        onScrollCapture={(event) => {
          onScrollCapture?.(event);
          tracker.dismissUnfocused();
        }}
      />
    </TooltipScrollContext>
  );
}

function Tooltip<Payload>(props: TooltipPrimitive.Root.Props<Payload>) {
  const tracker = use(TooltipScrollContext);
  const localActionsRef = useRef<TooltipPrimitive.Root.Actions | null>(null);
  const actionsRef = props.actionsRef ?? localActionsRef;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- releases tooltip registration from the scroll-dismiss tracker on unmount
  useEffect(() => () => tracker?.release(actionsRef), [actionsRef, tracker]);

  if (!tracker) return <TooltipPrimitive.Root {...props} />;
  return (
    <TooltipHoverContext value={actionsRef}>
      <TooltipPrimitive.Root
        {...props}
        actionsRef={actionsRef}
        onOpenChange={(open, details) => {
          props.onOpenChange?.(open, details);
          if (!open && !details.isCanceled) tracker.release(actionsRef);
        }}
      />
    </TooltipHoverContext>
  );
}

function TooltipTrigger(props: TooltipPrimitive.Trigger.Props) {
  const tracker = use(TooltipScrollContext);
  const actionsRef = use(TooltipHoverContext);
  if (!tracker || !actionsRef) {
    return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
  }
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      {...props}
      onMouseEnter={(event) => {
        props.onMouseEnter?.(event);
        tracker.hover(event.currentTarget, actionsRef, () => actionsRef.current?.close());
      }}
    />
  );
}

function TooltipPositioner(props: TooltipPrimitive.Positioner.Props) {
  const titlebarInset = readTitlebarCollisionInset();
  return (
    <TooltipPrimitive.Positioner
      className="pointer-events-none z-50 max-w-(--available-width) transition-[top,left,right,bottom,transform] data-instant:transition-none"
      collisionPadding={{
        top: COLLISION_PADDING + titlebarInset,
        right: COLLISION_PADDING,
        bottom: COLLISION_PADDING,
        left: COLLISION_PADDING,
      }}
      data-slot="tooltip-positioner"
      {...props}
    />
  );
}

function TooltipPopup({
  className,
  align = "center",
  sideOffset = 4,
  side = "top",
  variant = "default",
  anchor,
  children,
  ...props
}: TooltipPrimitive.Popup.Props & {
  align?: TooltipPrimitive.Positioner.Props["align"];
  side?: TooltipPrimitive.Positioner.Props["side"];
  sideOffset?: TooltipPrimitive.Positioner.Props["sideOffset"];
  variant?: "default" | "glass" | "code" | "inverse" | "unframed";
  anchor?: TooltipPrimitive.Positioner.Props["anchor"];
}) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPositioner align={align} anchor={anchor} side={side} sideOffset={sideOffset}>
        <TooltipPrimitive.Popup
          className={
            variant === "unframed"
              ? className
              : cn(
                  "relative flex rounded-(--ex-radius-control) border border-(--ex-border) text-(color:--ex-text) text-xs shadow-(--ex-shadow-subtle) data-instant:duration-0",
                  variant === "glass"
                    ? "shadow-(--ex-shadow-floating)"
                    : variant === "inverse"
                      ? "rounded-(--ex-radius-card) border-transparent bg-(--ex-text) text-(color:--ex-canvas) shadow-(--ex-shadow-floating)"
                      : "bg-(--ex-surface)",
                  variant === "code"
                    ? "max-w-96 wrap-anywhere text-left font-mono text-xs leading-relaxed"
                    : "max-w-80 wrap-anywhere whitespace-normal leading-snug",
                  className,
                )
          }
          data-slot="tooltip-popup"
          data-variant={variant}
          {...props}
        >
          {variant === "unframed" ? (
            children
          ) : (
            <div className="min-w-0 px-2 py-1" data-slot="tooltip-viewport">
              {children}
            </div>
          )}
        </TooltipPrimitive.Popup>
      </TooltipPositioner>
    </TooltipPrimitive.Portal>
  );
}

const useTooltipScrollTracker = () => use(TooltipScrollContext);

export {
  TooltipProvider,
  Tooltip,
  TooltipTrigger,
  TooltipPopup,
  TooltipScrollDismissArea,
  useTooltipScrollTracker,
};
