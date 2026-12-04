import { T, useGT, Var } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import type { ComponentPropsWithRef, Ref } from "react";

import { cn } from "~/ui/cn";
import { Tray } from "~/ui/icons";
import { INSTANT_TRANSITION, SPRING_RING, useExodusReducedMotion } from "~/ui/motion/motionTokens";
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
  const reducedMotion = useExodusReducedMotion();
  const safePending = Math.max(0, Math.floor(pendingCount));
  const safeRunning = Math.max(0, Math.floor(runningCount));
  const indicator = resolveInboxAnchorIndicator(safePending, safeRunning);
  const badgeTransition = reducedMotion ? INSTANT_TRANSITION : SPRING_RING;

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
          <AnimatePresence initial={false}>
            {indicator === "pending" ? (
              <motion.span
                key="pending"
                data-slot="inbox-anchor-dot"
                initial={reducedMotion ? false : { opacity: 0, scale: 0.45 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.45 }}
                transition={badgeTransition}
              />
            ) : null}
            {indicator === "running" ? (
              <motion.span
                key="running"
                data-slot="inbox-anchor-ring"
                initial={reducedMotion ? false : { opacity: 0, scale: 0.55 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.55 }}
                transition={badgeTransition}
              />
            ) : null}
          </AnimatePresence>
        </span>
      </span>
    </button>
  );
}
