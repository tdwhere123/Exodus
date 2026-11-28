import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import type { CSSProperties } from "react";

import { cn } from "../cn";

function getVirtualizedScrollFadeStyle({
  top,
  bottom,
}: {
  top: boolean;
  bottom: boolean;
}): CSSProperties | undefined {
  if (!top && !bottom) return undefined;
  const mask =
    top && bottom
      ? "linear-gradient(to bottom, transparent, var(--ex-text) 1.5rem, var(--ex-text) calc(100% - 1.5rem), transparent)"
      : top
        ? "linear-gradient(to bottom, transparent, var(--ex-text) 1.5rem)"
        : "linear-gradient(to bottom, var(--ex-text) calc(100% - 1.5rem), transparent)";
  return { maskImage: mask, WebkitMaskImage: mask };
}

function ScrollArea({
  className,
  children,
  scrollFade = false,
  scrollFadePadding = true,
  scrollbarGutter = false,
  hideScrollbars = false,
  chainVerticalScroll = false,
  observeContent = false,
  radius = "inherit",
  viewportTabIndex,
  ...props
}: ScrollAreaPrimitive.Root.Props & {
  scrollFade?: boolean;
  scrollFadePadding?: boolean;
  scrollbarGutter?: boolean;
  hideScrollbars?: boolean;
  chainVerticalScroll?: boolean;
  observeContent?: boolean;
  radius?: "inherit" | "none";
  viewportTabIndex?: number;
}) {
  return (
    <ScrollAreaPrimitive.Root
      className={cn(
        "relative size-full min-h-0 overflow-hidden",
        radius === "none" ? "rounded-none" : "rounded-[inherit]",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        {...(viewportTabIndex === undefined ? {} : { tabIndex: viewportTabIndex })}
        className={cn(
          "h-full max-h-[inherit] overflow-auto overscroll-contain rounded-[inherit] outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) data-has-overflow-x:overscroll-x-contain",
          chainVerticalScroll && "overscroll-y-auto",
          scrollFade && scrollFadePadding && "scroll-p-6",
          scrollbarGutter && "scrollbar-gutter-stable",
        )}
        data-hide-scrollbars={hideScrollbars ? "true" : undefined}
        data-scroll-fade={scrollFade ? "true" : undefined}
        data-slot="scroll-area-viewport"
      >
        {observeContent ? (
          <ScrollAreaPrimitive.Content style={{ minWidth: 0 }}>
            {children}
          </ScrollAreaPrimitive.Content>
        ) : (
          children
        )}
      </ScrollAreaPrimitive.Viewport>
      {!hideScrollbars && (
        <>
          <ScrollBar orientation="vertical" />
          <ScrollBar orientation="horizontal" />
          <ScrollAreaPrimitive.Corner data-slot="scroll-area-corner" />
        </>
      )}
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      className={cn(
        "flex opacity-0 transition-opacity delay-300 data-[orientation=horizontal]:mx-1 data-[orientation=horizontal]:mb-px data-[orientation=horizontal]:h-1.5 data-[orientation=vertical]:my-1 data-[orientation=vertical]:mr-px data-[orientation=vertical]:w-1.5 data-[orientation=horizontal]:flex-col data-hovering:opacity-100 data-scrolling:opacity-100 data-hovering:delay-0 data-scrolling:delay-0 data-hovering:duration-100 data-scrolling:duration-100",
        className,
      )}
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        className="relative flex-1 rounded-full bg-(--ex-text)/25 transition-colors hover:bg-(--ex-text)/40"
        data-slot="scroll-area-thumb"
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

export { getVirtualizedScrollFadeStyle, ScrollArea, ScrollBar };
