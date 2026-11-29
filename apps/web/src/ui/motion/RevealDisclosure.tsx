import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

import { cn } from "../cn";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "./motionTokens";
import "./motion.css";

export interface RevealDisclosureProps {
  readonly open: boolean;
  readonly children: ReactNode;
  readonly className?: string;
  readonly contentClassName?: string;
  readonly id?: string;
}

export function RevealDisclosure({
  open,
  children,
  className,
  contentClassName,
  id,
}: RevealDisclosureProps) {
  const reducedMotion = useReducedMotion() === true;

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="reveal-disclosure"
          id={id}
          data-slot="reveal-disclosure"
          className={cn(className)}
          initial={reducedMotion ? false : { height: 0, opacity: 0, overflow: "hidden" }}
          animate={{
            height: "auto",
            opacity: 1,
            transitionEnd: { overflow: "visible" },
          }}
          exit={
            reducedMotion
              ? { height: 0, opacity: 0, overflow: "hidden" }
              : { height: 0, opacity: 0, overflow: "hidden" }
          }
          transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
        >
          <div data-slot="reveal-disclosure-content" className={cn(contentClassName)}>
            {children}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
