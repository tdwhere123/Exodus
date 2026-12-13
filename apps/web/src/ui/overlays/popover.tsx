import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useState, type ComponentProps, type CSSProperties } from "react";

import { cn } from "../cn";

const PLACEMENT_KEYS = ["position", "top", "right", "bottom", "left", "transform"] as const;
type Placement = Pick<CSSProperties, (typeof PLACEMENT_KEYS)[number]>;

function ClosingPositioner({ open, style, ...props }: ComponentProps<"div"> & { open: boolean }) {
  const [openPlacement, setOpenPlacement] = useState<Placement>({});
  if (open && style && PLACEMENT_KEYS.some((key) => style[key] !== openPlacement[key])) {
    const { position, top, right, bottom, left, transform } = style;
    setOpenPlacement({ position, top, right, bottom, left, transform });
  }
  return <div {...props} style={open ? style : { ...style, ...openPlacement }} />;
}

export function renderClosingPositioner(props: ComponentProps<"div">, state: { open: boolean }) {
  return <ClosingPositioner {...props} open={state.open} />;
}

const PopoverCreateHandle = PopoverPrimitive.createHandle;
const Popover = PopoverPrimitive.Root;

function PopoverTrigger({ className, children, ...props }: PopoverPrimitive.Trigger.Props) {
  return (
    <PopoverPrimitive.Trigger className={className} data-slot="popover-trigger" {...props}>
      {children}
    </PopoverPrimitive.Trigger>
  );
}

const popoverPopupWidthClassName = {
  auto: "",
  sm: "w-64",
  md: "w-80",
  lg: "w-96",
} as const;

const popoverViewportPaddingClassName = {
  default: "px-4 py-4",
  compact: "px-3 py-2",
  none: "rounded-[inherit] p-0",
} as const;

function PopoverPopup({
  children,
  className,
  padding = "default",
  variant = "default",
  width = "auto",
  panelWidth,
  side = "bottom",
  align = "center",
  sideOffset = 4,
  alignOffset = 0,
  collisionAvoidance,
  tooltipStyle = false,
  keepMounted = false,
  anchor,
  touchBackdrop = false,
  ...props
}: PopoverPrimitive.Popup.Props & {
  padding?: keyof typeof popoverViewportPaddingClassName;
  variant?: "default" | "panel";
  side?: PopoverPrimitive.Positioner.Props["side"];
  align?: PopoverPrimitive.Positioner.Props["align"];
  sideOffset?: PopoverPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: PopoverPrimitive.Positioner.Props["alignOffset"];
  collisionAvoidance?: PopoverPrimitive.Positioner.Props["collisionAvoidance"];
  tooltipStyle?: boolean;
  keepMounted?: PopoverPrimitive.Portal.Props["keepMounted"];
  anchor?: PopoverPrimitive.Positioner.Props["anchor"];
  width?: keyof typeof popoverPopupWidthClassName;
  panelWidth?: number | undefined;
  touchBackdrop?: boolean;
}) {
  const Viewport = keepMounted ? "div" : PopoverPrimitive.Viewport;
  return (
    <PopoverPrimitive.Portal keepMounted={keepMounted}>
      {touchBackdrop ? (
        <PopoverPrimitive.Backdrop
          className="fixed inset-0 z-50 hidden pointer-coarse:block"
          data-slot="popover-backdrop"
        />
      ) : null}
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionAvoidance={collisionAvoidance}
        collisionPadding={variant === "panel" ? 0 : undefined}
        className={cn(
          "h-(--positioner-height) max-h-(--available-height) w-(--positioner-width) max-w-(--available-width)",
          variant === "panel"
            ? !keepMounted
              ? "transition-[transform,top] duration-(--ex-duration-card) ease-(--ex-ease-smooth) data-instant:transition-[top] motion-reduce:transition-none motion-reduce:data-instant:transition-none"
              : "transition-[top] duration-(--ex-duration-card) ease-(--ex-ease-smooth) data-instant:transition-[top] motion-reduce:transition-none motion-reduce:data-instant:transition-none"
            : !keepMounted &&
                "transition-transform duration-(--ex-duration-micro) ease-(--ex-ease-crisp) data-instant:transition-none motion-reduce:transition-none",
        )}
        data-slot="popover-positioner"
        style={variant === "panel" && panelWidth !== undefined ? { width: panelWidth } : undefined}
        render={renderClosingPositioner}
        side={side}
        sideOffset={sideOffset}
      >
        <PopoverPrimitive.Popup
          className={cn(
            "relative flex h-(--popup-height,auto) w-(--popup-width,auto) rounded-(--ex-radius-row) border text-(color:--ex-text) outline-none will-change-[scale]",
            tooltipStyle && "w-fit rounded-(--ex-radius-control) text-xs",
            width !== "auto" && ["max-w-full", popoverPopupWidthClassName[width]],
            variant === "panel" && "w-full overflow-visible rounded-none border-0 shadow-none",
            className,
          )}
          data-slot="popover-popup"
          data-variant={variant}
          {...props}
        >
          <Viewport
            className={cn(
              "relative size-full max-h-(--available-height) overflow-clip data-instant:transition-none",
              tooltipStyle && padding === "default"
                ? "px-2 py-1"
                : popoverViewportPaddingClassName[padding],
              !tooltipStyle && variant !== "panel" && "not-data-transitioning:overflow-y-auto",
              variant === "panel" && "overflow-visible p-0",
            )}
            data-slot="popover-viewport"
          >
            {children}
          </Viewport>
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

function PopoverClose({ ...props }: PopoverPrimitive.Close.Props) {
  return <PopoverPrimitive.Close data-slot="popover-close" {...props} />;
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      className={cn("font-semibold text-sm leading-none text-(color:--ex-text)", className)}
      data-slot="popover-title"
      {...props}
    />
  );
}

export {
  PopoverCreateHandle,
  Popover,
  PopoverTrigger,
  PopoverPopup,
  PopoverPopup as PopoverContent,
  PopoverTitle,
  PopoverClose,
};
