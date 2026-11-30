import { T, useGT, Var } from "gt-react";
import type { ComponentPropsWithRef, Ref } from "react";

import { cn } from "~/ui/cn";
import { Tray } from "~/ui/icons";
import { resolveInboxAnchorIndicator } from "./inboxTypes";
import "./inbox.css";

export interface InboxAnchorProps {
  readonly pendingCount: number;
  readonly runningCount: number;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly previewExpanded?: boolean;
  readonly ref?: Ref<HTMLButtonElement>;
  readonly className?: string;
  readonly buttonProps?: ComponentPropsWithRef<"button">;
}

export function InboxAnchor({
  pendingCount,
  runningCount,
  open,
  onToggle,
  previewExpanded = false,
  ref,
  className,
  buttonProps,
}: InboxAnchorProps) {
  const gt = useGT();
  const safePending = Math.max(0, Math.floor(pendingCount));
  const safeRunning = Math.max(0, Math.floor(runningCount));
  const indicator = resolveInboxAnchorIndicator(safePending, safeRunning);

  const ariaLabel =
    indicator === "pending"
      ? gt("Inbox, {count} waiting for you", { count: safePending })
      : indicator === "running"
        ? gt("Inbox, {count} running", { count: safeRunning })
        : gt("Inbox");

  return (
    <button
      {...buttonProps}
      aria-expanded={open}
      aria-label={ariaLabel}
      className={cn(className)}
      data-indicator={indicator}
      data-open={open ? "true" : undefined}
      data-preview-expanded={previewExpanded ? "true" : undefined}
      data-slot="inbox-anchor"
      onClick={onToggle}
      ref={buttonProps?.ref ?? ref}
      type="button"
    >
      <span aria-hidden="true" data-slot="inbox-anchor-face">
        <span data-slot="inbox-anchor-label-track">
          <span data-ex-tabular="" data-slot="inbox-anchor-label">
            {indicator === "pending" ? (
              <T>
                <Var>{safePending}</Var> waiting for you
              </T>
            ) : indicator === "running" ? (
              <T>
                <Var>{safeRunning}</Var> running
              </T>
            ) : (
              <T>Inbox</T>
            )}
          </span>
        </span>
        <span data-slot="inbox-anchor-icon-wrap">
          <Tray size={15} weight="regular" />
          {indicator === "pending" ? <span data-slot="inbox-anchor-dot" /> : null}
          {indicator === "running" ? <span data-slot="inbox-anchor-ring" /> : null}
        </span>
      </span>
    </button>
  );
}
