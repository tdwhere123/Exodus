import { useGT } from "gt-react";
import { toHtml } from "hast-util-to-html";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import React, {
  cloneElement,
  Component,
  isValidElement,
  memo,
  use,
  useEffect,
  useState,
  type DOMAttributes,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import type { DiffThemeName } from "~/ui/code/diffRendering";
import {
  createIncrementalHighlightedDocument,
  highlightCodeToHast,
} from "~/ui/code/incrementalHighlighting";
import { LRUCache } from "~/ui/code/lruCache";
import { getSyntaxHighlighterPromise } from "~/ui/code/syntaxHighlighting";
import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import {
  hasSpecificPierreIconForFileName,
  syntheticFileNameForLanguageId,
} from "~/ui/file-tree/pierre-icons";
import { cn } from "~/ui/cn";
import { ArrowUDownLeft, Check, Copy, FileText, Play } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import { reportMarkdownActionFailure } from "../pipeline/markdownActionFailure";
import { MarkdownHostContext } from "../pipeline/markdownHostContext";
import { SharedTooltipTrigger } from "../sharedTooltip";
import {
  createHighlightCacheKey,
  estimateHighlightedSize,
  extractFenceLanguage,
} from "./MarkdownCodeBlock.logic";

const MAX_HIGHLIGHT_CACHE_ENTRIES = 500;
const MAX_HIGHLIGHT_CACHE_MEMORY_BYTES = 50 * 1024 * 1024;

const highlightedCodeCache = new LRUCache<string>(
  MAX_HIGHLIGHT_CACHE_ENTRIES,
  MAX_HIGHLIGHT_CACHE_MEMORY_BYTES,
);

const THREAD_FIND_IGNORE_PROPS = {
  "data-thread-find-ignore": "",
} as React.HTMLAttributes<HTMLDivElement>;

interface ErrorBoundaryProps {
  readonly fallback: ReactNode;
  readonly resetKeys?: ReadonlyArray<unknown>;
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly resetKeys: ReadonlyArray<unknown> | undefined;
}

function resetKeysMatch(
  left: ReadonlyArray<unknown> | undefined,
  right: ReadonlyArray<unknown> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((value, index) => Object.is(value, right[index]));
}

export class MarkdownErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false, resetKeys: this.props.resetKeys };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState,
  ): Partial<ErrorBoundaryState> | null {
    if (state.hasError && !resetKeysMatch(state.resetKeys, props.resetKeys)) {
      return { hasError: false, resetKeys: props.resetKeys };
    }
    if (props.resetKeys !== state.resetKeys) {
      return { resetKeys: props.resetKeys };
    }
    return null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Markdown block render error:", error, info);
  }

  override render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

type HighlightedRoot = ReturnType<typeof highlightCodeToHast>;
type HighlightedNode = HighlightedRoot["children"][number];
const hastRuntime = { Fragment, jsx, jsxs };

function elementShell(node: Extract<HighlightedNode, { type: "element" }>) {
  const element = toJsxRuntime({ ...node, children: [] }, hastRuntime);
  if (!isValidElement<DOMAttributes<HTMLElement>>(element)) {
    throw new Error("Expected a highlighted code element");
  }
  return element;
}

const HighlightedLine = memo(function HighlightedLine({ node }: { node: HighlightedNode }) {
  if (node.type !== "element") return toJsxRuntime(node, hastRuntime);
  return cloneElement(elementShell(node), {
    dangerouslySetInnerHTML: { __html: toHtml({ type: "root", children: node.children }) },
  });
});

function HighlightedCodeLines({ root }: { root: HighlightedRoot }) {
  const pre = root.children[0];
  if (pre?.type !== "element" || pre.tagName !== "pre") {
    return toJsxRuntime(root, hastRuntime);
  }
  const code = pre.children[0];
  if (code?.type !== "element" || code.tagName !== "code") {
    return toJsxRuntime(root, hastRuntime);
  }
  return cloneElement(
    elementShell(pre),
    undefined,
    cloneElement(
      elementShell(code),
      undefined,
      code.children.map((node, index) => (
        // Appending tokens and lines preserves line positions.
        // oxlint-disable-next-line react/no-array-index-key
        <HighlightedLine key={index} node={node} />
      )),
    ),
  );
}

function MarkdownCodeBlockFrame({
  as: Wrapper = "div",
  language,
  fenceTitle,
  theme,
  wrapped = true,
  title,
  actions,
  headerProps,
  renderLanguageIcon,
  children,
}: {
  as?: React.ElementType;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  wrapped?: boolean;
  title?: React.ReactNode;
  actions?: React.ReactNode;
  headerProps?: React.HTMLAttributes<HTMLDivElement>;
  renderLanguageIcon?: (props: {
    readonly pathValue: string;
    readonly kind: "file" | "folder";
    readonly theme: "light" | "dark";
    readonly className?: string | undefined;
  }) => ReactNode;
  children: React.ReactNode;
}) {
  const host = use(MarkdownHostContext);
  const iconRenderer = renderLanguageIcon ?? host?.renderLanguageIcon;
  return (
    <Wrapper
      dir="ltr"
      // oxlint-disable-next-line shadcn/no-unknown-classes -- semantic hook styled in markdown.css
      className="chat-markdown-codeblock my-[0.65rem] overflow-hidden rounded-(--ex-radius-row) border border-(--ex-border) bg-(--ex-code-bg) text-start leading-snug"
      data-language={language}
      data-wrap={wrapped ? "true" : "false"}
    >
      <div
        {...headerProps}
        className={cn(
          // oxlint-disable-next-line shadcn/no-unknown-classes -- semantic hook styled in markdown.css and queried by composerExtensions.ts
          "chat-markdown-codeblock-header flex select-none items-center justify-between gap-2 pt-1.5 pr-1.5 pb-0 pl-3",
          headerProps?.className,
        )}
      >
        {title ?? (
          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-2xs">
            <MarkdownCodeBlockTitleContent
              fenceTitle={fenceTitle}
              language={language}
              theme={theme}
              renderLanguageIcon={iconRenderer}
            />
          </span>
        )}
        {actions}
      </div>
      {children}
    </Wrapper>
  );
}

function MarkdownCodeBlockTitleContent({
  fenceTitle,
  language,
  theme,
  renderLanguageIcon,
}: {
  fenceTitle: string | null;
  language: string;
  theme: "light" | "dark";
  renderLanguageIcon?:
    | ((props: {
        readonly pathValue: string;
        readonly kind: "file" | "folder";
        readonly theme: "light" | "dark";
        readonly className?: string | undefined;
      }) => ReactNode)
    | undefined;
}) {
  const gt = useGT();
  const renderIcon = (pathValue: string) =>
    renderLanguageIcon ? (
      renderLanguageIcon({ pathValue, kind: "file", theme, className: "size-3.5" })
    ) : (
      <FileText className="size-3.5 text-(color:--ex-text-muted)" aria-hidden />
    );

  if (fenceTitle) {
    return (
      <>
        {renderIcon(fenceTitle)}
        <span className="truncate">{fenceTitle}</span>
      </>
    );
  }

  const fileName = syntheticFileNameForLanguageId(language);
  if (!hasSpecificPierreIconForFileName(fileName)) {
    return <span className="truncate">{language}</span>;
  }
  return (
    <SharedTooltipTrigger
      side="top"
      label={language}
      render={
        <span
          className="inline-flex shrink-0 rounded-(--ex-radius-control)"
          aria-label={gt("Language: {language}", { language })}
        />
      }
    >
      {renderIcon(fileName)}
    </SharedTooltipTrigger>
  );
}

export function MarkdownCodeBlock({
  code,
  language,
  fenceTitle,
  theme,
  defaultWrapped,
  onRunShellCommand,
  isStreaming,
  viewToggle,
  canWrap = true,
  diagram = false,
  children,
}: {
  code: string;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  defaultWrapped?: boolean | undefined;
  onRunShellCommand?: ((command: string) => void) | undefined;
  isStreaming: boolean;
  viewToggle?: ReactNode;
  canWrap?: boolean;
  diagram?: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const host = use(MarkdownHostContext);
  const { copyToClipboard, isCopied: copied } = useCopyToClipboard({
    timeout: 1200,
    onError: (cause) =>
      reportMarkdownActionFailure(
        {
          operation: "copy-code-block",
          language,
          ...(fenceTitle ? { fenceTitle } : {}),
        },
        cause,
      ),
  });

  const resolvedDefaultWrapped = defaultWrapped ?? host?.defaultCodeWrap ?? true;
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null);
  const wrapped = wrapOverride ?? resolvedDefaultWrapped;
  const wrapLabel = wrapped ? gt("Disable line wrap") : gt("Wrap lines");
  const copyLabel = copied ? gt("Copied") : gt("Copy code");
  const command = code.trim();
  const canRun =
    onRunShellCommand !== undefined &&
    !isStreaming &&
    /^(?:sh|bash|zsh|fish|shell|powershell|pwsh)$/.test(language) &&
    code.endsWith("\n") &&
    command.length > 0 &&
    !command.endsWith("\\") &&
    // Control and invisible format characters (bidi overrides, zero-width) can
    // make the rendered command differ from what the terminal would receive.
    !/[\p{Cc}\p{Cf}]/u.test(code.slice(0, -1));

  const handleCopy = () =>
    copyToClipboard(code.endsWith("\n") ? code.slice(0, -1) : code, undefined);

  const copyButton = (
    <SharedTooltipTrigger
      side="top"
      label={copyLabel}
      render={
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          onClick={handleCopy}
          aria-label={copyLabel}
        />
      }
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </SharedTooltipTrigger>
  );

  if (diagram) {
    return (
      <div className="my-[0.65rem] border border-transparent" data-language={language}>
        <div className="flex select-none items-center justify-end gap-0.5 pt-1.5 pr-1.5">
          {viewToggle}
          {copyButton}
        </div>
        {children}
      </div>
    );
  }

  return (
    <MarkdownCodeBlockFrame
      language={language}
      fenceTitle={fenceTitle}
      theme={theme}
      wrapped={wrapped}
      headerProps={THREAD_FIND_IGNORE_PROPS}
      actions={
        <span
          className="flex items-center gap-0.5"
          role="toolbar"
          aria-label={gt("Code block actions")}
        >
          {canWrap ? (
            <SharedTooltipTrigger
              side="top"
              label={wrapLabel}
              render={
                <Button
                  type="button"
                  variant={wrapped ? "secondary" : "ghost-muted"}
                  size="icon-xs"
                  aria-pressed={wrapped}
                  onClick={() => setWrapOverride(!wrapped)}
                  aria-label={wrapLabel}
                />
              }
            >
              <ArrowUDownLeft className="size-3" />
            </SharedTooltipTrigger>
          ) : null}
          {canRun ? (
            <SharedTooltipTrigger
              side="top"
              label={gt("Run in terminal")}
              render={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  onClick={() => onRunShellCommand(command)}
                  aria-label={gt("Run in terminal")}
                />
              }
            >
              <Play className="size-3" />
            </SharedTooltipTrigger>
          ) : null}
          {viewToggle}
          {copyButton}
        </span>
      }
    >
      {children}
    </MarkdownCodeBlockFrame>
  );
}

interface SuspenseShikiCodeBlockProps {
  className: string | undefined;
  code: string;
  themeName: DiffThemeName;
  isStreaming: boolean;
}

export function SuspenseShikiCodeBlock({
  className,
  code,
  themeName,
  isStreaming,
}: SuspenseShikiCodeBlockProps) {
  const [hasStreamed, setHasStreamed] = useState(isStreaming);
  if (isStreaming && !hasStreamed) setHasStreamed(true);
  const language = extractFenceLanguage(className);
  const cacheKey = createHighlightCacheKey(code, language, themeName);
  // Once lines are mounted individually, keep that renderer when streaming
  // finishes so switching to cached HTML cannot clear an existing selection.
  const cachedHighlightedHtml =
    !isStreaming && !hasStreamed ? highlightedCodeCache.get(cacheKey) : null;

  if (cachedHighlightedHtml != null) {
    return (
      <div
        // oxlint-disable-next-line shadcn/no-unknown-classes -- semantic hook styled in markdown.css
        className="chat-markdown-shiki"
        dangerouslySetInnerHTML={{ __html: cachedHighlightedHtml }}
      />
    );
  }

  return (
    <UncachedShikiCodeBlock
      code={code}
      language={language}
      themeName={themeName}
      cacheKey={cacheKey}
      isStreaming={isStreaming}
      preserveLines={isStreaming || hasStreamed}
    />
  );
}

interface UncachedShikiCodeBlockProps {
  code: string;
  language: string;
  themeName: DiffThemeName;
  cacheKey: string;
  isStreaming: boolean;
  preserveLines: boolean;
}

function UncachedShikiCodeBlock({
  code,
  language,
  themeName,
  cacheKey,
  isStreaming,
  preserveLines,
}: UncachedShikiCodeBlockProps) {
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const incrementalHighlight = preserveLines
    ? createIncrementalHighlightedDocument(highlighter, language, themeName)
    : null;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- disposes the incremental Shiki highlighter when it is replaced or the block unmounts
  useEffect(() => () => incrementalHighlight?.dispose(), [incrementalHighlight]);
  const highlighted = (() => {
    const result = (() => {
      try {
        if (incrementalHighlight) return incrementalHighlight(code);
        return preserveLines
          ? highlightCodeToHast(highlighter, code, language, themeName)
          : highlighter.codeToHtml(code, { lang: language, theme: themeName });
      } catch (error) {
        console.warn(
          `Code highlighting failed for language "${language}", falling back to plain text.`,
          error instanceof Error ? error.message : error,
        );
        return preserveLines
          ? highlightCodeToHast(highlighter, code, "text", themeName)
          : highlighter.codeToHtml(code, { lang: "text", theme: themeName });
      }
    })();
    // A finished block is cached for the next mount; a streaming one is still changing.
    if (!isStreaming) {
      const highlightedHtml = typeof result === "string" ? result : toHtml(result);
      highlightedCodeCache.set(
        cacheKey,
        highlightedHtml,
        estimateHighlightedSize(highlightedHtml, cacheKey),
      );
    }
    return result;
  })();

  return typeof highlighted === "string" ? (
    // oxlint-disable-next-line shadcn/no-unknown-classes -- semantic hook styled in markdown.css
    <div className="chat-markdown-shiki" dangerouslySetInnerHTML={{ __html: highlighted }} />
  ) : (
    // oxlint-disable-next-line shadcn/no-unknown-classes -- semantic hook styled in markdown.css
    <div className="chat-markdown-shiki">
      <HighlightedCodeLines root={highlighted} />
    </div>
  );
}
