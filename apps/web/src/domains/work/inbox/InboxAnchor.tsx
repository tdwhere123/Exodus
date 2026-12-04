import { T, useGT, Var } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useLayoutEffect, useRef, type ComponentPropsWithRef, type Ref } from "react";

import { cn } from "~/ui/cn";
import { observeResize } from "~/ui/dom/observeResize";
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
  const faceRef = useRef<HTMLSpanElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const safePending = Math.max(0, Math.floor(pendingCount));
  const safeRunning = Math.max(0, Math.floor(runningCount));
  const indicator = resolveInboxAnchorIndicator(safePending, safeRunning);
  const badgeTransition = reducedMotion ? INSTANT_TRANSITION : SPRING_RING;

  // Measure the label's exact natural width so CSS can interpolate 0px <-> Npx smoothly
  // without intrinsic grid-fr snapping or asymmetric hover delays.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- syncs measured DOM width into CSS custom property before paint
  useLayoutEffect(() => {
    const face = faceRef.current;
    const label = labelRef.current;
    if (!face || !label) return;
    const updateWidth = () => {
      const measured = Math.ceil(
        label.offsetWidth || label.scrollWidth || label.getBoundingClientRect().width,
      );
      if (measured > 0) {
        face.style.setProperty("--inbox-label-width", `${measured}px`);
      }
    };
    updateWidth();
    return observeResize(label, updateWidth);
  }, []);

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
      <span aria-hidden="true" data-slot="inbox-anchor-face" ref={faceRef}>
        <span data-slot="inbox-anchor-label-track">
          <span data-ex-tabular="" data-slot="inbox-anchor-label" ref={labelRef}>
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
          <span data-slot="inbox-anchor-icon-glyph">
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
      </span>
    </button>
  );
}
