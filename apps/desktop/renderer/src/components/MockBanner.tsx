import { getRuntimeClient } from "../cache/runtimeClient";
import { MOCK_BANNER } from "../fixtures/snapshot";

const HTTP_BANNER =
  "Runtime HTTP · 真源 biz.sqlite · Pi deliveryDeps 未接（尚无真实模型回答）";

export function MockBanner(): React.ReactElement {
  const mode = getRuntimeClient().mode;
  const text = mode === "http" ? HTTP_BANNER : MOCK_BANNER;
  const http = mode === "http";
  return (
    <div
      role="status"
      aria-label={text}
      data-runtime-mode={mode}
      style={{
        background: http ? "var(--ex-color-info)" : "var(--ex-color-warning)",
        color: http ? "#041018" : "#1a1200",
        padding: "6px var(--ex-space-4)",
        fontWeight: 600,
        fontSize: 12,
        letterSpacing: "0.02em",
        textAlign: "center",
      }}
    >
      {text}
    </div>
  );
}
