/* oxlint-disable eslint/no-restricted-imports -- This is the single styled adapter around Pierre's raw viewer. */
import {
  CodeView,
  type CodeViewHandle,
  type CodeViewProps,
  type ControlledCodeViewProps,
  type UncontrolledCodeViewProps,
} from "@pierre/diffs/react";
/* oxlint-enable eslint/no-restricted-imports */
import { i18n as diffI18n } from "@pierre/diffs";
import { useGT, useLocale } from "gt-react";
import { useLayoutEffect, useRef, type Ref } from "react";

import { DIFF_SURFACE_THEME_UNSAFE_CSS, resolveDiffThemeName } from "~/ui/code/diffRendering";
import { DiffWorkerPoolProvider } from "~/ui/code/DiffWorkerPoolProvider";
import { useFreezeWidthDuringWorkspaceResize } from "~/ui/dom/workspaceResizeSignal";

const DIFF_HEADER_HEIGHT = 32;
const DIFF_HUNK_HEIGHT = 24;

const DIFF_VIEW_UNSAFE_CSS = `${DIFF_SURFACE_THEME_UNSAFE_CSS}
/* A 1fr track's automatic minimum grows with the currently mounted lines. In split
   wrap mode that shifts width between columns, rewraps rows and makes the virtualizer
   repeatedly correct the scroll position. Keep both code columns at the same width. */
[data-diff-type="split"][data-overflow="wrap"] {
  --diffs-code-grid: var(--diffs-grid-number-column-width) minmax(0, 1fr);
}

:host {
  /* Pierre resolves the inherited line font on the host, before [data-diff]. */
  --diffs-font-size: var(--ex-text-code);
  --diffs-line-height: var(--ex-code-row-height);

  /* Translucent find matches keep the syntax colours under them. */
  --diffs-bg-search-match-override: color-mix(in srgb, var(--ex-warning) 45%, transparent);
  --diffs-bg-search-match-current-override: color-mix(
    in lab,
    var(--diffs-modified-base) 45%,
    transparent
  );
  --diffs-fg-search-match-override: currentColor;
}

:is(
  [data-line],
  [data-line-annotation],
  [data-merge-conflict],
  [data-merge-conflict-actions],
  [data-no-newline]
)[data-selected-line] {
  --diffs-line-bg: light-dark(
    color-mix(
      in lab,
      var(--code-background) 88%,
      color-mix(in srgb, var(--code-background) 50%, var(--diffs-modified-base))
    ),
    color-mix(
      in lab,
      var(--code-background) 80%,
      color-mix(in srgb, var(--code-background) 70%, var(--diffs-modified-base))
    )
  ) !important;
}

:is([data-gutter-buffer], [data-column-number])[data-selected-line] {
  --diffs-line-bg: light-dark(
    color-mix(
      in lab,
      var(--code-background) 91%,
      color-mix(in srgb, var(--code-background) 35%, var(--diffs-modified-base))
    ),
    color-mix(
      in lab,
      var(--code-background) 85%,
      color-mix(in srgb, var(--code-background) 60%, var(--diffs-modified-base))
    )
  ) !important;
}

[data-indicators="bars"]
  :is([data-column-number], [data-gutter-buffer="annotation"])[data-selected-line] {
  position: relative;
}

[data-indicators="bars"]
  :is([data-column-number], [data-gutter-buffer="annotation"])[data-selected-line]::before {
  position: absolute !important;
  inset-block: 0 !important;
  inset-inline-start: 0 !important;
  display: block !important;
  width: 4px !important;
  min-width: 4px !important;
  max-width: 4px !important;
  height: auto !important;
  padding: 0 !important;
  content: "" !important;
  background-color: var(--diffs-modified-base) !important;
  background-image: none !important;
}

[data-file-info] {
  background-color: var(--code-background) !important;
  border-block-color: transparent !important;
  color: var(--code-foreground) !important;
}

[data-diffs-header] {
  position: sticky !important;
  top: 0;
  z-index: 4;
  background-color: var(--code-background) !important;
  border-bottom-color: transparent !important;
  align-items: center !important;
  font-family: var(--ex-font-sans) !important;
  font-size: var(--ex-text-ui) !important;
  line-height: 1 !important;
  /* Collapsed items are never remeasured: the painted header must match diffHeaderHeight.
     Center controls in that height instead of adding padding to their intrinsic height. */
  height: ${DIFF_HEADER_HEIGHT}px !important;
  min-height: ${DIFF_HEADER_HEIGHT}px !important;
  padding-block: 0 !important;
  padding-inline: 8px 12px !important;
}

[data-diffs-header]:hover {
  /* A native scrollbar gutter cannot be painted by descendants. Use an inset edge cue instead
     of a full-width band that would look accidentally clipped at the gutter. */
  background-color: var(--code-background) !important;
  box-shadow: inset 3px 0 color-mix(in srgb, var(--code-foreground) 24%, transparent);
}

/* Hunk separators are the way to the unchanged lines between hunks. Keep them quiet:
   bare muted text on the code surface without a shaded horizontal bar. */
:is([data-separator="line-info"], [data-separator="line-info-basic"]) {
  /* Exact and margin-free: the virtualizer places rows from hunkSeparatorHeight below. */
  height: ${DIFF_HUNK_HEIGHT}px !important;
  margin-block: 0 !important;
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
  color: color-mix(in srgb, var(--code-foreground) 50%, var(--code-background)) !important;
  font-family: var(--ex-font-sans) !important;
  font-size: var(--ex-text-micro) !important;
  line-height: min(calc(1em * var(--ex-leading-micro)), ${DIFF_HUNK_HEIGHT - 2}px) !important;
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
  color: color-mix(in srgb, var(--code-foreground) 50%, var(--code-background)) !important;
  border-right-color: transparent !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index]:hover {
  background-color: color-mix(in srgb, var(--code-background) 96%, var(--code-foreground)) !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index]
  :is([data-separator-content], [data-expand-button]):hover {
  color: var(--code-foreground) !important;
  background-color: transparent !important;
}

[data-diffs-header] [data-header-content] {
  align-items: center !important;
  line-height: 1 !important;
}

/* Pierre clips file names with overflow: hidden for its start ellipsis. A 1em line box cuts off
   descenders; give the clipped names room inside the fixed-height header. */
[data-diffs-header] :is([data-title], [data-prev-name]) {
  line-height: var(--ex-leading-ui) !important;
}

[data-diffs-header] [data-metadata] {
  align-items: center !important;
  line-height: 1 !important;
  font-variant-numeric: tabular-nums;
}

[data-diffs-header] [data-additions-count],
[data-diffs-header] [data-deletions-count] {
  font-family: var(--ex-font-mono) !important;
  font-size: var(--ex-text-micro) !important;
  font-variant-numeric: tabular-nums;
  line-height: 1 !important;
}

[data-diffs-header] [data-change-icon],
[data-diffs-header] [data-rename-icon] {
  display: block;
  flex-shrink: 0;
}

[data-title] {
  cursor: pointer;
  transition: color 120ms ease;
  font-family: var(--ex-font-sans) !important;
}

[data-title]:hover {
  color: color-mix(in srgb, var(--code-foreground) 84%, var(--primary)) !important;
}

/* Expanding a file mounts its body all at once; easing it in matches the 200ms the app's
   collapsibles take. Appearance only: the viewer owns geometry, so height cannot animate.
   Departing content cuts, the same one-way rule the pull request chrome fold follows. */
[data-diff],
[data-file] {
  transition: opacity 200ms ease-out;
}

@starting-style {
  [data-diff],
  [data-file] {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  [data-diff],
  [data-file] {
    transition: none;
  }
}
`;

export type StyledDiffCodeViewOptions<LAnnotation> = Omit<
  NonNullable<CodeViewProps<LAnnotation, undefined>["options"]>,
  "unsafeCSS" | "itemMetrics" | "layout"
>;

type StyledDiffCodeViewProps<LAnnotation> = (
  | Omit<ControlledCodeViewProps<LAnnotation, undefined>, "options">
  | Omit<UncontrolledCodeViewProps<LAnnotation, undefined>, "options">
) & {
  readonly options?: StyledDiffCodeViewOptions<LAnnotation>;
  readonly viewerRef?: Ref<CodeViewHandle<LAnnotation, undefined>>;
  readonly unsafeCSSExtra?: string;
};

export function StyledDiffCodeView<LAnnotation = undefined>({
  options,
  viewerRef,
  className,
  unsafeCSSExtra,
  ...props
}: StyledDiffCodeViewProps<LAnnotation>) {
  const gt = useGT();
  const locale = useLocale();
  const hostRef = useRef<HTMLDivElement>(null);
  useFreezeWidthDuringWorkspaceResize(() =>
    hostRef.current?.querySelector<HTMLElement>(".diff-render-surface"),
  );
  // Keep Pierre's count placeholder for hunk expansion inside its own shadow DOM.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- synchronize the external viewer's message registry with the app locale before paint.
  useLayoutEffect(() => {
    diffI18n.set(
      locale === "en"
        ? {}
        : {
            locale,
            messages: {
              unmodifiedLines: gt("Unchanged lines: {count}", { count: "{count}" }),
              unknownUnmodifiedLines: gt("More unchanged context may be available"),
              expandAll: gt("Expand all"),
              noNewlineAtEndOfFile: gt("No newline at end of file"),
            },
          },
    );
  }, [gt, locale]);
  // The change bars are colour alone; this names each changed line for screen readers.
  const lineKindCss = `[data-indicators="bars"] [data-line][data-line-type="change-deletion"]::before {
  content: "" / ${JSON.stringify(gt("Removed", { $context: "diff line, read by screen readers" }))};
}
[data-indicators="bars"] [data-line][data-line-type="change-addition"]::before {
  content: "" / ${JSON.stringify(gt("Added", { $context: "diff line, read by screen readers" }))};
}`;
  const appearance =
    options?.themeType === "light" || options?.themeType === "dark"
      ? options.themeType
      : options?.theme === resolveDiffThemeName("dark")
        ? "dark"
        : options?.theme === resolveDiffThemeName("light")
          ? "light"
          : undefined;
  return (
    <DiffWorkerPoolProvider appearance={appearance}>
      <div ref={hostRef} className="contents">
        <CodeView<LAnnotation>
          {...props}
          {...(viewerRef ? { ref: viewerRef } : {})}
          className={
            className
              ? `diff-render-surface [--code-background:var(--background)] outline-none ${className}`
              : "diff-render-surface [--code-background:var(--background)] outline-none"
          }
          options={{
            ...options,
            unsafeCSS: unsafeCSSExtra
              ? `${DIFF_VIEW_UNSAFE_CSS}\n${lineKindCss}\n${unsafeCSSExtra}`
              : `${DIFF_VIEW_UNSAFE_CSS}\n${lineKindCss}`,
            itemMetrics: {
              diffHeaderHeight: DIFF_HEADER_HEIGHT,
              hunkSeparatorHeight: DIFF_HUNK_HEIGHT,
              // Zero both spacing and paddingTop; Pierre's expanded-file fallback otherwise adds an 8px header
              // gap.
              spacing: 0,
              paddingTop: 0,
              // Include Pierre's 8px --diffs-gap-fallback in metrics or each expanded file loses a scrollable
              // row.
              paddingBottom: 8,
            },
            layout: { paddingTop: 0, paddingBottom: 0, gap: 0 },
          }}
        />
      </div>
    </DiffWorkerPoolProvider>
  );
}
