import { describeStatus, type StatusTone } from "../lib/status";

const TONE_CSS: Record<StatusTone, string> = {
  available: "var(--ex-status-available)",
  busy: "var(--ex-status-busy)",
  offline: "var(--ex-status-offline)",
  error: "var(--ex-status-error)",
  pending: "var(--ex-status-pending)",
  success: "var(--ex-color-success)",
  warning: "var(--ex-color-warning)",
  info: "var(--ex-color-info)",
  neutral: "var(--ex-color-text-muted)",
};

type Props = { tone: StatusTone; label: string };

/** Color + glyph + text — non-color cue required (§18.7). */
export function StatusChip({ tone, label }: Props): React.ReactElement {
  const d = describeStatus(tone, label);
  return (
    <span
      role="status"
      aria-label={d.srLabel}
      title={d.srLabel}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "2px 8px",
        borderRadius: 999,
        border: `1px solid ${TONE_CSS[tone]}`,
        color: "var(--ex-color-text)",
        background: "var(--ex-color-surface-2)",
        fontSize: 12,
        lineHeight: 1.4,
      }}
    >
      <span aria-hidden="true" style={{ color: TONE_CSS[tone], fontWeight: 700 }}>
        {d.glyph}
      </span>
      <span>{d.label}</span>
    </span>
  );
}
