import { MOCK_BANNER } from "../fixtures/snapshot";

export function MockBanner(): React.ReactElement {
  return (
    <div
      role="status"
      aria-label={MOCK_BANNER}
      style={{
        background: "var(--ex-color-warning)",
        color: "#1a1200",
        padding: "6px var(--ex-space-4)",
        fontWeight: 600,
        fontSize: 12,
        letterSpacing: "0.02em",
        textAlign: "center",
      }}
    >
      {MOCK_BANNER}
    </div>
  );
}
