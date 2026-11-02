/** Status presentation: color + non-color cue (icon glyph + text). §18.7 */

export type StatusTone =
  | "available"
  | "busy"
  | "offline"
  | "error"
  | "pending"
  | "success"
  | "warning"
  | "info"
  | "neutral";

export type StatusDescriptor = {
  tone: StatusTone;
  /** Short Chinese/English label shown next to the cue */
  label: string;
  /** Non-color glyph (not emoji-only meaning) */
  glyph: string;
  /** Screen-reader full phrase */
  srLabel: string;
};

const TABLE: Record<StatusTone, Pick<StatusDescriptor, "glyph">> = {
  available: { glyph: "●" },
  busy: { glyph: "◐" },
  offline: { glyph: "○" },
  error: { glyph: "✖" },
  pending: { glyph: "…" },
  success: { glyph: "✔" },
  warning: { glyph: "▲" },
  info: { glyph: "ℹ" },
  neutral: { glyph: "■" },
};

export function describeStatus(tone: StatusTone, label: string): StatusDescriptor {
  const glyph = TABLE[tone].glyph;
  return {
    tone,
    label,
    glyph,
    srLabel: `${label}（${tone}）`,
  };
}

/** Separate axes per §18.5 — never collapse into one “working”. */
export type PresenceAxes = {
  agentAvailability: StatusTone;
  chatGenerating: boolean;
  workItemActive: boolean;
  workerBusy: boolean;
  serviceConnected: boolean;
};
