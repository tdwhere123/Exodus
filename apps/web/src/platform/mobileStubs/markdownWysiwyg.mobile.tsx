export interface EditorNode {
  readonly type: string;
}

interface MobileMarkdownWysiwygProps {
  readonly contents: string;
  readonly readOnly: boolean;
  readonly label: string;
  readonly onChange: (contents: string) => void;
}

/**
 * Lightweight mobile fallback for MarkdownWysiwyg when VITE_APP_TARGET=mobile
 * strips @tiptap/* from the bundle.
 */
export function MarkdownWysiwyg({
  contents,
  readOnly,
  label,
  onChange,
}: MobileMarkdownWysiwygProps) {
  if (readOnly) {
    return (
      <pre
        data-mobile-editor-stub="tiptap"
        aria-label={label}
        style={{
          margin: 0,
          padding: "12px",
          overflow: "auto",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          fontFamily: "var(--font-sans, sans-serif)",
          fontSize: "15px",
          lineHeight: 1.6,
          height: "100%",
          width: "100%",
        }}
      >
        {contents}
      </pre>
    );
  }

  return (
    <textarea
      data-mobile-editor-stub="tiptap"
      aria-label={label}
      value={contents}
      onChange={(event) => onChange(event.currentTarget.value)}
      style={{
        margin: 0,
        padding: "12px",
        border: 0,
        outline: "none",
        resize: "none",
        background: "transparent",
        color: "inherit",
        fontFamily: "var(--font-sans, sans-serif)",
        fontSize: "16px",
        lineHeight: 1.6,
        height: "100%",
        width: "100%",
      }}
    />
  );
}
