import type { TextareaHTMLAttributes } from "react";

/** IME-safe composer field — composition events must not submit. */
export function TextArea(
  props: TextareaHTMLAttributes<HTMLTextAreaElement> & {
    onSubmitHotkey?: () => void;
  },
): React.ReactElement {
  const { onSubmitHotkey, ...rest } = props;
  return (
    <textarea
      {...rest}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.key === "Process") return;
        if (onSubmitHotkey && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          onSubmitHotkey();
          return;
        }
        rest.onKeyDown?.(e);
      }}
      style={{
        width: "100%",
        minHeight: 72,
        padding: "8px 10px",
        borderRadius: "var(--ex-radius-sm)",
        border: "1px solid var(--ex-color-border)",
        background: "var(--ex-color-surface)",
        color: "var(--ex-color-text)",
        resize: "vertical",
        ...((rest.style as object) ?? {}),
      }}
    />
  );
}
