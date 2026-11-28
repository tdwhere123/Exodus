import type { ComponentProps } from "react";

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
      className={cn("group/composer-surface relative isolate mx-auto w-full", className)}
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
        "relative z-10 w-full rounded-2xl border border-(--ex-border) text-(color:--ex-text)",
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
      className={cn("group relative z-10 rounded-2xl p-px", className)}
      {...props}
    />
  );
}

/** Secondary strip below the composer card showing target context without heavy chrome. */
function ContextStrip({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-context-strip"
      className={cn(
        "relative flex w-full items-center gap-2 overflow-x-clip px-2 pt-2 text-(color:--ex-text-muted)",
        className,
      )}
      {...props}
    />
  );
}

export const ComposerSurface = { Shell, Host, Main, ContextStrip };
