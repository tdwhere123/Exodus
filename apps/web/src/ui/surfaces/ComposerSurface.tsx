import { type ComponentProps } from "react";

import { useGT } from "gt-react";
import { ThinkingDots } from "../motion/ActivityShimmer";
import { cn } from "../cn";

function Shell({
  contextRow = false,
  className,
  ...props
}: ComponentProps<"div"> & { contextRow?: boolean }) {
  return (
    <div
      data-slot="composer-shell"
      data-context-row={contextRow || undefined}
      // Deliberately omit `isolate`: a backdrop root on Shell blocks Host/Banner from blurring timeline prose.
      className={cn("group/composer-surface relative mx-auto w-full", className)}
      {...props}
    />
  );
}

function Host({
  contextRow = false,
  className,
  ...props
}: ComponentProps<"div"> & { contextRow?: boolean }) {
  return (
    <div
      data-slot={contextRow ? "composer-host" : "composer-surface"}
      data-context-row={contextRow ? "true" : undefined}
      className={cn(
        "relative z-10 w-full rounded-(--ex-radius-floating) border border-(--ex-border) text-(color:--ex-text)",
        className,
      )}
      {...props}
    />
  );
}

function Main({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-main"
      className={cn("group relative z-10 rounded-(--ex-radius-floating) p-px", className)}
      {...props}
    />
  );
}

function ContextStrip({ className, children, ...props }: ComponentProps<"div">) {
  if (children == null) return null;
  return (
    <div
      data-slot="composer-context-strip"
      className={cn(
        "relative flex w-full items-center gap-2 overflow-x-clip px-2 pt-2 text-(color:--ex-text-muted)",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * Bottom veil that softens timeline prose as it scrolls beneath the floating island.
 * Mount it inside the positioned scroll frame, behind the composer shell.
 */
function Veil({ className, ...props }: Omit<ComponentProps<"div">, "children">) {
  return (
    <div
      aria-hidden
      data-slot="composer-veil"
      className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-28", className)}
      {...props}
    />
  );
}

function Activity({
  names = [],
  surface = "composer",
}: {
  readonly names?: readonly string[];
  readonly surface?: "composer" | "timeline";
}) {
  const gt = useGT();
  return (
    <div
      data-slot={surface === "timeline" ? "timeline-thinking" : "composer-activity"}
      role="status"
      className={cn(
        "flex min-h-7 items-center gap-1.5 text-(length:--ex-text-caption) text-(color:--ex-text-muted)",
        surface === "composer" && "px-3 pb-1.5",
      )}
    >
      <ThinkingDots floating />
      <span className="min-w-0 wrap-anywhere">
        {names.length > 0 ? names.join(" · ") + " " : null}
        {gt("Thinking")}…
      </span>
    </div>
  );
}

export const ComposerSurface = { Shell, Host, Main, ContextStrip, Veil, Activity };
