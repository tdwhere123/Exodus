import { motion } from "motion/react";

import { ChatCircleDots, GitFork, UserCircle } from "~/ui/icons";

// Inter-component layer: a crisp frosted settle from the rail side, no overshoot.
const CARD_TRANSITION = { duration: 0.19, ease: [0.22, 0.61, 0.36, 1] } as const;
const CARD_HIDDEN = { opacity: 0, x: 10, scale: 0.96 } as const;
const CARD_SHOWN = { opacity: 1, x: 0, scale: 1 } as const;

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
  const RoleIcon = role === "user" ? UserCircle : ChatCircleDots;
  return (
    <motion.div
      aria-hidden
      data-slot="branch-rail-preview"
      data-branch-part="preview"
      data-ex-glass="dropdown"
      className="rounded-xl"
      style={{ top }}
      initial={CARD_HIDDEN}
      animate={CARD_SHOWN}
      exit={CARD_HIDDEN}
      transition={CARD_TRANSITION}
    >
      <div data-branch-part="preview-head">
        <RoleIcon aria-hidden size={14} weight={role === "user" ? "regular" : "duotone"} />
        <span data-branch-part="preview-author">{authorLabel}</span>
        <time data-branch-part="preview-time">{timestamp}</time>
      </div>
      <p data-branch-part="preview-excerpt">{excerpt}</p>
      {landmarkLabel && <span data-branch-part="preview-landmark">{landmarkLabel}</span>}
      {branchLabel ? (
        <span data-branch-part="preview-fork">
          <GitFork aria-hidden size={12} weight="duotone" />
          {branchLabel}
        </span>
      ) : null}
    </motion.div>
  );
}
