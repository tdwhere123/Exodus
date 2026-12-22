export const CURSOR_MINIMAL_DIFF_UNSAFE_CSS = `
/* These selectors mirror the shared shadow stylesheet. Its important declarations
   for surface fonts, backgrounds, selected lines and bars require equal priority. */
:host,
[data-diffs-header],
[data-diff],
[data-file],
[data-error-wrapper],
[data-virtualizer-buffer] {
  --code-background: var(--ex-code-bg);
  --code-foreground: var(--ex-text);
  --diffs-bg: var(--ex-code-bg) !important;
  --diffs-light-bg: var(--ex-code-bg) !important;
  --diffs-dark-bg: var(--ex-code-bg) !important;
  --diffs-fg: var(--ex-text);
  --diffs-fg-number: var(--ex-diff-gutter-fg);
  --diffs-fg-number-override: var(--ex-diff-gutter-fg);
  --diffs-fg-number-addition-override: var(--ex-diff-gutter-fg);
  --diffs-fg-number-deletion-override: var(--ex-diff-gutter-fg);
  --diffs-bg-addition-override: var(--ex-diff-add-bg);
  --diffs-bg-addition-number-override: transparent;
  --diffs-bg-addition-hover-override: var(--ex-diff-add-bg);
  --diffs-bg-addition-emphasis: var(--ex-diff-add-emph);
  --diffs-bg-addition-emphasis-override: var(--ex-diff-add-emph);
  --diffs-bg-deletion-override: var(--ex-diff-del-bg);
  --diffs-bg-deletion-number-override: transparent;
  --diffs-bg-deletion-hover-override: var(--ex-diff-del-bg);
  --diffs-bg-deletion-emphasis: var(--ex-diff-del-emph);
  --diffs-bg-deletion-emphasis-override: var(--ex-diff-del-emph);
  --diffs-bg-separator-override: var(--ex-diff-hunk-bg);
  --diffs-bg-context-override: var(--ex-code-bg);
  --diffs-bg-context-gutter-override: transparent;
  --diffs-bg-hover-override: var(--ex-hover-fill);
  --diffs-bg-buffer-override: var(--ex-code-bg);
  --diffs-addition-color-override: var(--ex-diff-add-bar);
  --diffs-deletion-color-override: var(--ex-diff-del-bar);
  --diffs-modified-color-override: var(--ex-accent);
  --diffs-bg-search-match-override: var(--ex-highlight-inactive);
  --diffs-bg-search-match-current-override: var(--ex-highlight-active);
  --diffs-fg-search-match-override: currentColor;
  background-color: var(--ex-code-bg) !important;
  color: var(--ex-text) !important;
}

[data-diffs-header],
[data-change-icon] {
  display: none !important;
}

/* Line-number gutters stay completely uncolored: zero green or red tint on numbers. */
[data-gutter] {
  background-color: var(--ex-code-bg) !important;
}

[data-gutter] :is([data-column-number], [data-gutter-buffer]),
:is([data-column-number], [data-gutter-buffer])[data-line-type],
:is([data-column-number], [data-gutter-buffer])[data-selected-line] {
  --diffs-line-bg: transparent !important;
  background: transparent !important;
  color: var(--ex-diff-gutter-fg) !important;
  font-variant-numeric: tabular-nums;
}

:is([data-line], [data-line-annotation], [data-merge-conflict],
    [data-merge-conflict-actions], [data-no-newline])[data-selected-line] {
  --diffs-line-bg: var(--ex-selected-fill) !important;
}

[data-line][data-line-type="change-addition"],
[data-no-newline][data-line-type="change-addition"] {
  --diffs-line-bg: var(--ex-diff-add-bg) !important;
  background-color: var(--ex-diff-add-bg) !important;
}

[data-line][data-line-type="change-deletion"],
[data-no-newline][data-line-type="change-deletion"] {
  --diffs-line-bg: var(--ex-diff-del-bg) !important;
  background-color: var(--ex-diff-del-bg) !important;
}

[data-line][data-line-type="change-addition"] [data-diff-span] {
  background-color: var(--ex-diff-add-emph) !important;
  border-radius: 2px;
}

[data-line][data-line-type="change-deletion"] [data-diff-span] {
  background-color: var(--ex-diff-del-emph) !important;
  border-radius: 2px;
}

/* Crisp 2px solid edge bars replace Pierre's 4px bars and striped deletion bar. */
[data-indicators="bars"] [data-column-number][data-line-type="change-addition"]::before,
[data-indicators="bars"] [data-column-number][data-line-type="change-deletion"]::before,
[data-indicators="bars"] [data-column-number][data-selected-line]::before,
[data-indicators="bars"] [data-gutter-buffer="annotation"][data-selected-line]::before {
  width: 2px !important;
  min-width: 2px !important;
  max-width: 2px !important;
  background-image: none !important;
}

[data-indicators="bars"] [data-column-number][data-line-type="change-addition"]::before {
  background-color: var(--ex-diff-add-bar) !important;
}

[data-indicators="bars"] [data-column-number][data-line-type="change-deletion"]::before {
  background-color: var(--ex-diff-del-bar) !important;
}

[data-indicators="bars"] [data-column-number][data-selected-line]::before,
[data-indicators="bars"] [data-gutter-buffer="annotation"][data-selected-line]::before {
  background-color: var(--ex-accent) !important;
}

/* The shared virtualizer reserves 24px per hunk separator. Keep it quiet: bare muted text
   on the code surface without a shaded horizontal bar or top/bottom rules. */
:is([data-separator="line-info"], [data-separator="line-info-basic"]) {
  box-sizing: border-box;
  background-color: transparent !important;
  --diffs-bg-separator: transparent !important;
  border-block: 0 !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-separator-wrapper],
:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-separator-content],
:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-expand-button] {
  background-color: transparent !important;
  overflow: visible !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-separator-content] {
  display: inline-flex !important;
  align-items: center !important;
  gap: 6px !important;
  white-space: nowrap !important;
  color: var(--ex-text-muted) !important;
  font-family: var(--ex-font-sans) !important;
  font-size: var(--ex-text-micro) !important;
  font-variant-numeric: tabular-nums;
  text-decoration: none !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"]):not([data-expand-index])
  [data-separator-content]::before {
  content: "";
  display: inline-block;
  flex: none;
  width: 12px;
  height: 12px;
  background-color: currentColor;
  opacity: 0.72;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 6L8 3l3 3'/%3E%3Cpath d='M5 10L8 13l3-3'/%3E%3C/svg%3E")
    center / contain no-repeat;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-expand-button] {
  color: var(--ex-text-muted) !important;
  border-right-color: transparent !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index]:hover {
  background-color: color-mix(in srgb, var(--ex-text) 3.5%, var(--ex-code-bg)) !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index]
  :is([data-separator-content], [data-expand-button]):hover {
  color: var(--ex-text) !important;
  background-color: transparent !important;
}
`;
