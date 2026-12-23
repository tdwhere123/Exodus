interface MobileCodeMirrorSurfaceProps {
  readonly contents: string;
  readonly readOnly: boolean;
  readonly label?: string;
  readonly onChange?: (next: string) => void;
}

/** Keep each original line ending. A changed line keeps the ending that belonged to that line. */
export function applyFileNewlines(original: string, edited: string): string {
  const normalized = edited.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (original.includes("\r\n") && !original.replaceAll("\r\n", "").includes("\n")) {
    return normalized.replaceAll("\n", "\r\n");
  }
  return normalized;
}

/**
 * Lightweight mobile fallback for CodeMirrorSurface when VITE_APP_TARGET=mobile
 * strips @codemirror/* and @lezer/* from the bundle.
 */
export function CodeMirrorSurface({
  contents,
  readOnly,
  label,
  onChange,
}: MobileCodeMirrorSurfaceProps) {
  if (readOnly || !onChange) {
    return (
      <pre
        data-mobile-editor-stub="codemirror"
        aria-label={label}
        style={{
          margin: 0,
          padding: "12px",
          overflow: "auto",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          fontFamily: "var(--font-mono, monospace)",
          fontSize: "13px",
          lineHeight: 1.5,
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
      data-mobile-editor-stub="codemirror"
      aria-label={label}
      value={contents}
      onChange={(event) => onChange(applyFileNewlines(contents, event.currentTarget.value))}
      style={{
        margin: 0,
        padding: "12px",
        border: 0,
        outline: "none",
        resize: "none",
        background: "transparent",
        color: "inherit",
        fontFamily: "var(--font-mono, monospace)",
        fontSize: "14px",
        lineHeight: 1.5,
        height: "100%",
        width: "100%",
      }}
    />
  );
}
