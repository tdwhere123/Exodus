import { motion } from "motion/react";

import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  SPRING_SNAP,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";

// Inter-component layer: a crisp frosted settle from the rail side, gliding smoothly across nodes.
const CARD_ENTER_EXIT_OFFSET = { opacity: 0, x: 10, scale: 0.96 } as const;

export function BranchRailPreviewCard({
  role,
  authorLabel,
  excerpt,
  timestamp,
  branchLabel,
  landmarkLabel,
  top,
}: {
  readonly role: "user" | "assistant";
  readonly authorLabel: string;
  readonly excerpt: string;
  readonly timestamp: string;
  readonly branchLabel: string | undefined;
  readonly landmarkLabel: string | undefined;
  readonly top: number;
}) {
  const reducedMotion = useExodusReducedMotion();

  return (
    <motion.div
      aria-hidden
      data-slot="branch-rail-preview"
      data-branch-part="preview"
      data-ex-glass="dropdown"
      className="rounded-xl"
      style={{ top: 0 }}
      initial={
        reducedMotion
          ? { opacity: 1, x: 0, scale: 1, y: top }
          : { ...CARD_ENTER_EXIT_OFFSET, y: top }
      }
      animate={{ opacity: 1, x: 0, scale: 1, y: top }}
      exit={reducedMotion ? { opacity: 0, y: top } : { ...CARD_ENTER_EXIT_OFFSET, y: top }}
      transition={
        reducedMotion
          ? INSTANT_TRANSITION
          : {
              ...CRISP_TRANSITION,
              y: SPRING_SNAP,
            }
      }
    >
      <div data-branch-part="preview-head">
        <span aria-hidden data-branch-part="preview-dot" data-role={role} />
        <span data-branch-part="preview-author">{authorLabel}</span>
        <time data-branch-part="preview-time">{timestamp}</time>
      </div>
      <p data-branch-part="preview-excerpt">{excerpt}</p>
      {landmarkLabel && <span data-branch-part="preview-landmark">{landmarkLabel}</span>}
      {branchLabel ? (
        <span data-branch-part="preview-fork">
          <span aria-hidden data-branch-part="preview-fork-dot" />
          {branchLabel}
        </span>
      ) : null}
    </motion.div>
  );
}
