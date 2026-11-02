import type { InputHTMLAttributes } from "react";

/** IME-friendly: uncontrolled-friendly defaults; no keydown preventDefault on composition. */
export function Input(props: InputHTMLAttributes<HTMLInputElement>): React.ReactElement {
  return (
    <input
      {...props}
      onKeyDown={(e) => {
        // Do not intercept during composition (Chinese IME).
        if (e.nativeEvent.isComposing || e.key === "Process") return;
        props.onKeyDown?.(e);
      }}
      style={{
        width: "100%",
        padding: "8px 10px",
        borderRadius: "var(--ex-radius-sm)",
        border: "1px solid var(--ex-color-border)",
        background: "var(--ex-color-surface)",
        color: "var(--ex-color-text)",
        ...((props.style as object) ?? {}),
      }}
    />
  );
}
