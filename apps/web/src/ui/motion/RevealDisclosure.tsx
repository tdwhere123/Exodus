import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";

import { cn } from "../cn";
import {
  CARD_EXIT_TRANSITION,
  CARD_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "./motionTokens";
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
  const reducedMotion = useExodusReducedMotion();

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
            transition: reducedMotion ? INSTANT_TRANSITION : CARD_TRANSITION,
            transitionEnd: { overflow: "visible" },
          }}
          exit={{
            height: 0,
            opacity: 0,
            overflow: "hidden",
            transition: reducedMotion ? INSTANT_TRANSITION : CARD_EXIT_TRANSITION,
          }}
        >
          <div data-slot="reveal-disclosure-content" className={cn(contentClassName)}>
            {children}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
