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
  --diffs-font-family: var(--ex-font-mono) !important;
  --diffs-header-font-family: var(--ex-font-sans) !important;
  --diffs-font-size: var(--font-size-code, 12px);
  --diffs-line-height: round(up, calc(var(--diffs-font-size) * 1.55), 1px);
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

/* The shared virtualizer reserves 24px per hunk separator. */
:is([data-separator="line-info"], [data-separator="line-info-basic"]) {
  box-sizing: border-box;
  background-color: var(--ex-diff-hunk-bg) !important;
  --diffs-bg-separator: var(--ex-diff-hunk-bg) !important;
  border-block: 1px solid var(--ex-border);
}

:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-separator-content] {
  color: var(--ex-text-muted) !important;
  font-family: var(--ex-font-mono) !important;
  font-size: var(--ex-text-micro) !important;
  font-variant-numeric: tabular-nums;
  text-decoration: none !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-expand-button] {
  color: var(--ex-text-muted) !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index]
  :is([data-separator-content], [data-expand-button]):hover {
  color: var(--ex-text) !important;
  background-color: var(--ex-hover-fill) !important;
}
`;
