import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../cn";
import { CaretDown, X } from "../icons";
import { ScrollArea } from "../layout/scroll-area";
import {
  CARD_EXIT_TRANSITION,
  CARD_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "../motion/motionTokens";
import { Button } from "../primitives/button";

export type ComposerBannerVariant = "default" | "error" | "info" | "success" | "warning";

/**
 * An attached top-lip drawer tucks smoothly beneath the composer below it;
 * a detached card stands on its own.
 */
function Surface({
  variant = "default",
  detached = false,
  className,
  ...props
}: ComponentProps<"div"> & {
  variant?: ComposerBannerVariant;
  detached?: boolean;
}) {
  return (
    <div
      data-composer-banner-surface={detached ? "detached" : "attached"}
      data-slot="composer-banner"
      data-variant={variant}
      // `z-0` scopes `::before` (`-z-1`) behind banner text without creating a backdrop root.
      className={cn("relative z-0 border-0 bg-transparent shadow-none", className)}
      {...props}
    />
  );
}

function Attachment({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-banner-attachment"
      // Overlap 1px past the 1rem hard mask clip to prevent Chromium fractional-pixel seam gaps.
      className={cn("mx-auto -mb-[calc(1rem+1px)] w-full px-4", className)}
      {...props}
    />
  );
}

function Dock({ className, ...props }: ComponentProps<"div">) {
  return (
    <Attachment
      className={cn(
        "flex items-end gap-1 not-has-data-[composer-banner-surface=attached]:hidden",
        className,
      )}
      {...props}
    />
  );
}

function Column({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 flex-col empty:hidden [&>[data-slot=composer-banner-attachment]]:px-0 [&>[data-slot=composer-banner-attachment]:last-child]:mb-0",
        className,
      )}
      {...props}
    />
  );
}

function Root({
  className,
  density = "default",
  variant = "default",
  detached = false,
  width = "fill",
  ...props
}: ComponentProps<typeof Surface> & {
  density?: "default" | "comfortable" | "spacious";
  width?: "fill" | "content";
}) {
  return (
    <Surface
      className={cn(
        "min-w-0 px-2 text-xs text-(color:--ex-text)",
        detached ? "py-1.5" : "pt-1.5 pb-5.5",
        density === "comfortable" && "pt-2",
        density === "spacious" && "px-3 pt-3",
        width === "content" ? "w-fit max-w-full flex-none" : "w-full",
        className,
      )}
      data-composer-banner-width={width}
      detached={detached}
      variant={variant}
      {...props}
    />
  );
}

function Row({
  className,
  render,
  layout = "inline",
  ...props
}: useRender.ComponentProps<"div"> & {
  layout?: "inline" | "wrap-actions" | "approval";
}) {
  const rowProps = {
    className: cn(
      "group/banner-row grid min-h-6 w-full min-w-0 grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-1 text-start",
      "not-has-[>[data-slot=composer-banner-actions]]:grid-cols-[1.5rem_minmax(0,1fr)]",
      "[&:is(button)]:cursor-pointer [&:is(button)]:rounded-(--ex-radius-card) [&:is(button)]:hover:bg-(--ex-hover-fill) [&:is(button)]:focus-visible:outline-2 [&:is(button)]:focus-visible:-outline-offset-2 [&:is(button)]:focus-visible:outline-(--ex-focus-ring)",
      layout === "wrap-actions" && "flex flex-wrap gap-y-1",
      layout === "approval" && "items-start gap-x-2 gap-y-3",
      className,
    ),
    "data-composer-banner-row": "true",
    "data-composer-banner-layout": layout,
  };
  return useRender({
    defaultTagName: "div",
    render,
    props: mergeProps<"div">(rowProps, props),
  });
}

function Icon({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      aria-hidden
      data-slot="composer-banner-icon"
      className={cn(
        "col-start-1 row-start-1 flex w-7 min-w-0 flex-none items-center justify-center text-(color:--ex-text-muted) [&>svg]:size-3.5",
        "group-data-[composer-banner-layout=approval]/banner-row:pt-0.5 group-data-[composer-banner-layout=approval]/banner-row:text-(color:--ex-warning) group-data-[composer-banner-layout=approval]/banner-row:[&>svg]:size-4",
        className,
      )}
      {...props}
    />
  );
}

function Content({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="composer-banner-content"
      className={cn(
        "col-start-2 row-start-1 flex min-w-0 items-center gap-1 text-(color:--ex-text)",
        className,
      )}
      {...props}
    />
  );
}

function Separator() {
  return (
    <span
      aria-hidden
      data-slot="composer-banner-separator"
      className="mx-1 inline-block flex-none text-(color:--ex-text-muted)"
    >
      ·
    </span>
  );
}

function Actions({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="composer-banner-actions"
      className={cn(
        "col-start-3 row-start-1 flex flex-wrap items-center justify-end gap-1",
        "group-data-[composer-banner-layout=wrap-actions]/banner-row:ms-auto",
        className,
      )}
      {...props}
    />
  );
}

function Children({ className, render, ...props }: useRender.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    render,
    props: mergeProps<"div">(
      { className: cn("grid gap-px [&_[data-composer-banner-row]]:min-h-5", className) },
      props,
    ),
  });
}

function Scroll({ className, children, ...props }: ComponentProps<typeof ScrollArea>) {
  return (
    <ScrollArea radius="none" scrollFade className={cn("h-auto max-h-64", className)} {...props}>
      <div className="[[data-has-overflow-y]>&]:pe-2">{children}</div>
    </ScrollArea>
  );
}

function Count({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "inline-flex min-w-6 flex-none justify-center font-medium text-(color:--ex-text-muted) tabular-nums",
        className,
      )}
      {...props}
    />
  );
}

function Body({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("min-w-0 ps-7", className)} {...props} />;
}

function Dot({ className, ...props }: ComponentProps<"span">) {
  return (
    <span className={cn("size-1.5 flex-none rounded-full bg-current", className)} {...props} />
  );
}

function ToggleIcon({ expanded }: { expanded: boolean }) {
  return (
    <Button
      render={<span aria-hidden />}
      size="icon-xs"
      variant="ghost"
      tabIndex={-1}
      className="pointer-events-none"
    >
      <CaretDown
        aria-hidden
        className={cn(
          "size-3.5 transition-transform duration-(--ex-duration-micro) ease-(--ex-ease-crisp)",
          !expanded && "rotate-180",
        )}
      />
    </Button>
  );
}

function Dismiss({ className, children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button size="icon-xs" variant="ghost" className={className} {...props}>
      {children ?? <X aria-hidden className="size-3.5" />}
    </Button>
  );
}

export interface ComposerBannerStackItem {
  readonly id: string;
  readonly content: ReactNode;
}

const BANNER_DRAWER_HIDDEN = { opacity: 0, y: 12, scale: 0.99 } as const;
const BANNER_DRAWER_SHOWN = { opacity: 1, y: 0, scale: 1 } as const;

function StackBanner({
  item,
  reducedMotion,
}: {
  readonly item: ComposerBannerStackItem;
  readonly reducedMotion: boolean;
}) {
  const isPresent = useIsPresent();
  return (
    <motion.div
      data-slot="composer-banner-stack-item"
      aria-hidden={isPresent ? undefined : true}
      inert={!isPresent}
      initial={reducedMotion ? false : BANNER_DRAWER_HIDDEN}
      animate={{
        ...BANNER_DRAWER_SHOWN,
        transition: reducedMotion ? INSTANT_TRANSITION : CARD_TRANSITION,
      }}
      exit={
        reducedMotion
          ? { opacity: 0, transition: INSTANT_TRANSITION }
          : { ...BANNER_DRAWER_HIDDEN, transition: CARD_EXIT_TRANSITION }
      }
    >
      {item.content}
    </motion.div>
  );
}

/**
 * Ordered drawer of attached banners. Entries slide up from behind the composer
 * lip and tuck back under it on exit, animating only transform and opacity.
 */
function Stack({
  items,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children"> & { items: readonly ComposerBannerStackItem[] }) {
  const reducedMotion = useExodusReducedMotion();
  return (
    <div
      data-slot="composer-banner-stack"
      className={cn("relative flex w-full flex-col empty:hidden", className)}
      {...props}
    >
      <AnimatePresence initial={false}>
        {items.map((item) => (
          <StackBanner key={item.id} item={item} reducedMotion={reducedMotion} />
        ))}
      </AnimatePresence>
    </div>
  );
}

export const ComposerBanner = {
  Surface,
  Attachment,
  Dock,
  Column,
  Root,
  Row,
  Icon,
  Content,
  Separator,
  Actions,
  Children,
  Scroll,
  Count,
  Body,
  Dot,
  ToggleIcon,
  Dismiss,
  Stack,
};
