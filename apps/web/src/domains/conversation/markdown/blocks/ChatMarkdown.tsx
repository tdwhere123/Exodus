import {
  artifactTemplateFromHastProperties,
  type CodexArtifactTemplate,
} from "@exodus/shared/codexArtifactTemplates";
import type { ScopedThreadRef, ServerProviderSkill } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { Element as HastElement } from "hast";
import { inlineCodeFilePathCandidate, isMarkdownFileLinkLabel } from "@exodus/shared/markdownLinks";
import { taskListMarkerOffset } from "@exodus/shared/markdownTaskEdits";
import { mayContainStandaloneIssueLink } from "@exodus/client-runtime/workspace/source-control";
import { useGT } from "gt-react";
import React, {
  memo,
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { handleChatMarkdownCopyEvent } from "../syntax/markdown-clipboard";
import {
  resolveInlineCodeFileLinkMeta,
  resolveMarkdownFileLinkMeta,
  type MarkdownFileLinkMeta,
} from "../syntax/markdown-links";
import type { MarkdownExtensions, MarkdownHastOptions } from "../syntax/markdownHast";
import { cn } from "~/ui/cn";
import { resolveDiffThemeName } from "~/ui/code/diffRendering";
import { stackedThreadToast, toastManager } from "~/ui/layout/toast";

import "../markdown.css";
import { SharedTooltipProvider } from "../sharedTooltip";
import { CodexArtifactTemplateCard } from "../markdownCalloutAndTemplate";
import { hastPlainTextDeep } from "../pipeline/markdownFragments";
import {
  detectFallbackAppearance,
  fileLinkSourcesKey,
  markdownUrlTransform,
  normalizeMarkdownLinkHrefKey,
  orderedListGutterStyle,
  resolveFileLinkSources,
} from "../pipeline/markdownHast.logic";
import { MarkdownHostContext } from "../pipeline/markdownHostContext";
import {
  markdownImageGallery,
  type ConversationImagePreview,
} from "../pipeline/markdownImageGallery";
import {
  buildChatMarkdownIslandOptions,
  renderHastWithIslands,
  type MarkdownIslandOptions,
} from "../pipeline/markdownIslands";
import { getCachedMarkdownRenderer, resolveMarkdownOptions } from "../pipeline/markdownRenderer";
import { splitMarkdownBlocks } from "../pipeline/markdownStreamBlocks";
import { DefaultMarkdownImageDialog, MarkdownMediaElement } from "./ChatMarkdownMedia";
import {
  MarkdownCodeBlock,
  MarkdownErrorBoundary,
  SuspenseShikiCodeBlock,
} from "./MarkdownCodeBlock";
import {
  extractCodeBlock,
  extractFenceLanguage,
  extractFenceTitle,
  extractPreCodeMeta,
  isClosedCodeFence,
  nodeToPlainText,
} from "./MarkdownCodeBlock.logic";
import { MarkdownDetails } from "./MarkdownDetails";
import { MarkdownExternalAnchor } from "./MarkdownExternalLink";
import { MarkdownFileLinkChip } from "./MarkdownFileLink";
import { MarkdownMermaidCodeBlock } from "./MarkdownMermaidCodeBlock";
import { MarkdownTable } from "./MarkdownTable";
import {
  MarkdownBlockquoteRenderer,
  renderMarkdownSpecialHref,
  type ChatMarkdownContextReference,
} from "./MarkdownHistoryLink";

export type { ChatMarkdownContextReference };

export interface ChatMarkdownProps {
  rootRef?: React.RefObject<HTMLElement | null> | undefined;
  renderInsights?: boolean | undefined;
  /** Compact markdown transforms remove blocks before rendering inside a label. */
  inline?: boolean | undefined;
  text: string;
  cwd: string | undefined;
  /** Folders the agent worked in before writing `text`, the latest first; read when a link opens. */
  agentDirectories?: (() => ReadonlyArray<string>) | undefined;
  threadRef?: ScopedThreadRef | undefined;
  pullRequestPanelRef?: ScopedThreadRef | undefined;
  environmentId?: EnvironmentId | undefined;
  theme?: "light" | "dark" | undefined;
  onTaskListChange?: ((input: { markerOffset: number; checked: boolean }) => void) | undefined;
  isStreaming?: boolean | undefined;
  skills?: ReadonlyArray<ServerProviderSkill> | undefined;
  className?: string | undefined;
  lineBreaks?: boolean | undefined;
  parseRawHtml?: boolean | undefined;
  onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  onRunShellCommand?: ((command: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  workspaceMutationId?: string | null | undefined;
  onImageExpand?: ((preview: ConversationImagePreview) => void) | undefined;
  /** Keep one object per configuration (a module constant): it keys the shared parse cache. */
  extensions?: MarkdownExtensions | undefined;
  renderContextReference?: ((reference: ChatMarkdownContextReference) => ReactNode) | undefined;
  sourceControlMedia?: boolean | undefined;
  sourceControlMediaRepository?: string | undefined;
  headingLevelOffset?: number | undefined;
}

const EMPTY_MARKDOWN_SKILLS: ReadonlyArray<ServerProviderSkill> = [];
const NO_EXTENSIONS: MarkdownExtensions = {};

type MarkdownComponents = {
  [Tag in keyof React.JSX.IntrinsicElements]?: React.ComponentType<
    React.JSX.IntrinsicElements[Tag] & { node?: HastElement | undefined }
  >;
};

function useChatMarkdownState(
  {
    text,
    inline = false,
    cwd,
    agentDirectories,
    threadRef,
    pullRequestPanelRef,
    environmentId: explicitEnvironmentId,
    theme: explicitTheme,
    onTaskListChange,
    isStreaming = false,
    skills = EMPTY_MARKDOWN_SKILLS,
    onUseArtifactTemplate,
    onRunShellCommand,
    imageBaseDir,
    workspaceMutationId,
    onImageExpand,
    renderContextReference,
    headingLevelOffset = 0,
    sourceControlMedia = false,
    sourceControlMediaRepository,
  }: ChatMarkdownProps,
  streamingBlocks: ReadonlyArray<string> | null,
) {
  const gt = useGT();
  const latestGtRef = useRef(gt);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps async error toast translator fresh without invalidating stabilized markdown renderer context
  useEffect(() => {
    latestGtRef.current = gt;
  });
  const host = use(MarkdownHostContext);
  const resolvedTheme = explicitTheme ?? host?.theme ?? detectFallbackAppearance();
  const diffThemeName = host?.diffThemeName ?? resolveDiffThemeName(resolvedTheme);
  const markdownRef = useRef<HTMLElement>(null);
  const mediaRequestId = useRef(0);
  const environmentId = threadRef?.environmentId ?? explicitEnvironmentId ?? null;
  const mediaScopeKey = [
    threadRef?.environmentId,
    threadRef?.threadId,
    explicitEnvironmentId,
    cwd,
    imageBaseDir,
  ].join("\u0000");
  // Hide requests from an old scope even if they resolve before effect cleanup.
  const [localMedia, setLocalMedia] = useState<{
    scope: string;
    preview: ConversationImagePreview;
  } | null>(null);
  const localMediaPreview = localMedia?.scope === mediaScopeKey ? localMedia.preview : null;
  const closeLocalMediaPreview = () => setLocalMedia(null);
  const [mediaScope, setMediaScope] = useState(mediaScopeKey);
  if (mediaScope !== mediaScopeKey) {
    setMediaScope(mediaScopeKey);
    setLocalMedia(null);
  }
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- layout cleanup invalidates media requests still loading for the old scope before paint
  useLayoutEffect(
    () => () => {
      mediaRequestId.current += 1;
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Leaving the scope invalidates media requests still loading for it.
    [mediaScopeKey],
  );

  const mathEnabled = host?.mathEnabled ?? true;
  // Keyed by the file links found, not the text, so streamed text that adds none keeps the
  // renderer context, and every block reading it, unchanged.
  const fileLinksKey = `${fileLinkSourcesKey(text, cwd, imageBaseDir, isStreaming ? (streamingBlocks ?? splitMarkdownBlocks(text) ?? [text]) : null)}`;
  const { markdownFileLinkMetaByHref, inlineCodeFileLinkMetaByText, fileLinkParentSuffixByPath } =
    resolveFileLinkSources(fileLinksKey, cwd, imageBaseDir);
  const textHasIssueHint = mayContainStandaloneIssueLink(text);

  const buildComponentState = () => {
    const expandMedia =
      onImageExpand ??
      ((preview: ConversationImagePreview) => setLocalMedia({ scope: mediaScopeKey, preview }));

    const openMarkdownMedia = (
      source: string,
      resolvedFilePath?: string,
      clickedImage?: HTMLImageElement | null,
    ) => {
      if (!host?.resolveMediaPreview) return;
      const requestId = ++mediaRequestId.current;
      void host
        .resolveMediaPreview({ source, resolvedFilePath, cwd, threadRef, environmentId })
        .then(
          (preview) => {
            if (!preview || mediaRequestId.current !== requestId) return;
            const selected = preview.images[preview.index];
            expandMedia(
              selected && selected.type !== "video" && markdownRef.current
                ? markdownImageGallery(clickedImage ?? markdownRef.current, selected)
                : preview,
            );
          },
          (error: unknown) => {
            if (mediaRequestId.current !== requestId) return;
            const description =
              host.formatMediaUnavailableError?.(error, environmentId) ??
              (error instanceof Error && error.message.trim().length > 0
                ? error.message
                : undefined);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: latestGtRef.current("Unable to open media"),
                ...(description ? { description } : {}),
              }),
            );
          },
        );
    };
    const fileLinkChip = (
      fileLinkMeta: MarkdownFileLinkMeta,
      copyMarkdown: string,
      mediaSource?: string,
    ) => (
      <MarkdownFileLinkChip
        fileLinkMeta={fileLinkMeta}
        copyMarkdown={copyMarkdown}
        mediaSource={mediaSource}
        cwd={cwd}
        agentDirectories={agentDirectories}
        imageBaseDir={imageBaseDir}
        threadRef={threadRef}
        environmentId={environmentId}
        theme={resolvedTheme}
        fileLinkParentSuffixByPath={fileLinkParentSuffixByPath}
        openMarkdownMedia={openMarkdownMedia}
      />
    );
    return {
      cwd,
      diffThemeName,
      environmentId,
      expandMedia,
      fileLinkChip,
      sourceControlMedia,
      sourceControlMediaRepository,
      renderContextReference,
      headingLevelOffset,
      host,
      imageBaseDir,
      workspaceMutationId,
      inlineCodeFileLinkMetaByText,
      inline,
      mathEnabled,
      isStreaming,
      markdownFileLinkMetaByHref,
      onTaskListChange,
      onUseArtifactTemplate,
      onRunShellCommand,
      openMarkdownMedia,
      pullRequestPanelRef,
      resolvedTheme,
      skills,
      textHasIssueHint,
      threadRef,
    };
  };

  const handleCopy = (event: React.ClipboardEvent<HTMLElement>) =>
    handleChatMarkdownCopyEvent(event.nativeEvent, event.clipboardData, host?.handleClipboardCopy);

  // Stabilize renderer context identity across streaming text deltas so completed blocks
  // skip re-rendering and HAST island re-walks whenever non-text inputs are unchanged.
  const rendererDeps = [
    cwd,
    diffThemeName,
    environmentId,
    sourceControlMedia,
    sourceControlMediaRepository,
    renderContextReference,
    headingLevelOffset,
    host,
    imageBaseDir,
    workspaceMutationId,
    inline,
    mathEnabled,
    isStreaming,
    onTaskListChange,
    onUseArtifactTemplate,
    onRunShellCommand,
    onImageExpand,
    agentDirectories,
    pullRequestPanelRef,
    resolvedTheme,
    skills,
    textHasIssueHint,
    threadRef,
    mediaScopeKey,
    markdownFileLinkMetaByHref,
    inlineCodeFileLinkMetaByText,
    fileLinkParentSuffixByPath,
  ] as const;

  const [cachedComponentState, setCachedComponentState] = useState(() => ({
    deps: rendererDeps,
    value: buildComponentState(),
  }));
  const componentStateChanged = cachedComponentState.deps.some(
    (dep, index) => !Object.is(dep, rendererDeps[index]),
  );
  const componentState = componentStateChanged
    ? (() => {
        const next = buildComponentState();
        setCachedComponentState({ deps: rendererDeps, value: next });
        return next;
      })()
    : cachedComponentState.value;

  const hasTaskListChange = onTaskListChange !== undefined;
  const hasParagraphChip = host?.hasParagraphChip;
  const islandDeps = [
    headingLevelOffset,
    cwd,
    imageBaseDir,
    hasTaskListChange,
    hasParagraphChip,
    skills,
  ] as const;
  const buildIslandOptions = (): MarkdownIslandOptions =>
    buildChatMarkdownIslandOptions({
      components: CHAT_MARKDOWN_COMPONENTS,
      headingLevelOffset,
      cwd,
      imageBaseDir,
      hasTaskListChange,
      hasParagraphChip: hasParagraphChip
        ? (paragraphText) => hasParagraphChip(paragraphText, skills)
        : undefined,
    });
  const [cachedIslandOptions, setCachedIslandOptions] = useState(() => ({
    deps: islandDeps,
    value: buildIslandOptions(),
  }));
  const islandOptionsChanged = cachedIslandOptions.deps.some(
    (dep, index) => !Object.is(dep, islandDeps[index]),
  );
  const islandOptions = islandOptionsChanged
    ? (() => {
        const next = buildIslandOptions();
        setCachedIslandOptions({ deps: islandDeps, value: next });
        return next;
      })()
    : cachedIslandOptions.value;

  return {
    componentState,
    islandOptions,
    host,
    handleCopy,
    markdownRef,
    localMediaPreview,
    closeLocalMediaPreview,
  };
}

type ChatMarkdownComponentState = ReturnType<typeof useChatMarkdownState>["componentState"];
const ChatMarkdownRendererContext = React.createContext<ChatMarkdownComponentState>(null!);
const ChatMarkdownIslandContext = React.createContext<MarkdownIslandOptions | null>(null);
const ChatMarkdownTextContext = React.createContext("");

function markdownHeadingRenderer(level: 1 | 2 | 3 | 4 | 5 | 6) {
  const Tag = `h${level}` as const;
  return function MarkdownHeading({
    node: _node,
    ...props
  }: ComponentProps<typeof Tag> & { node?: HastElement | undefined }) {
    const { headingLevelOffset } = use(ChatMarkdownRendererContext);
    return (
      <Tag
        {...props}
        aria-level={headingLevelOffset > 0 ? Math.min(level + headingLevelOffset, 6) : undefined}
      />
    );
  };
}

const CHAT_MARKDOWN_COMPONENTS = {
  h1: markdownHeadingRenderer(1),
  h2: markdownHeadingRenderer(2),
  h3: markdownHeadingRenderer(3),
  h4: markdownHeadingRenderer(4),
  h5: markdownHeadingRenderer(5),
  h6: markdownHeadingRenderer(6),
  div: function MarkdownDiv({ node, children, ...props }) {
    const { onUseArtifactTemplate } = use(ChatMarkdownRendererContext);
    const artifactTemplate = artifactTemplateFromHastProperties(node?.properties);
    return artifactTemplate ? (
      <CodexArtifactTemplateCard template={artifactTemplate} onUse={onUseArtifactTemplate} />
    ) : (
      <div {...props}>{children}</div>
    );
  },
  p: function MarkdownParagraph({ node: _node, children, ...props }) {
    const { skills, threadRef, environmentId, host } = use(ChatMarkdownRendererContext);
    return (
      <p {...props}>
        {host?.renderParagraphChildren
          ? host.renderParagraphChildren({ children, skills, threadRef, environmentId })
          : children}
      </p>
    );
  },
  blockquote: function MarkdownBlockquote({ node: _node, ...props }) {
    return <MarkdownBlockquoteRenderer {...props} />;
  },
  ol: function MarkdownOrderedList({ node, start, style, ...props }) {
    const itemValues =
      node?.children?.flatMap((child) =>
        child.type === "element" && child.tagName === "li" ? [child.properties.value] : [],
      ) ?? [];
    const gutterStyle = orderedListGutterStyle(itemValues, start);
    return (
      <ol {...props} start={start} style={gutterStyle ? { ...style, ...gutterStyle } : style} />
    );
  },
  li: function MarkdownListItem({ node, children, ...props }) {
    const { skills, threadRef, environmentId, host } = use(ChatMarkdownRendererContext);
    // Resolve checkbox markers by offset to avoid rerendering list items on every streamed token.
    const isTaskItem = String(props.className ?? "").includes("task-list-item");
    return (
      <li {...props} data-list-item-offset={isTaskItem ? node?.position?.start.offset : undefined}>
        {host?.renderParagraphChildren
          ? host.renderParagraphChildren({ children, skills, threadRef, environmentId })
          : children}
      </li>
    );
  },
  input: function MarkdownInput({ node: _node, type, checked, disabled: _disabled, ...props }) {
    const gt = useGT();
    const { onTaskListChange } = use(ChatMarkdownRendererContext);
    const text = use(ChatMarkdownTextContext);
    if (type !== "checkbox" || !onTaskListChange) {
      return (
        <input
          {...props}
          type={type}
          checked={type === "checkbox" ? checked === true : checked}
          disabled={_disabled}
          readOnly={type === "checkbox"}
        />
      );
    }
    return (
      <input
        {...props}
        type="checkbox"
        name="markdown-task"
        aria-label={gt("Toggle task")}
        checked={checked === true}
        onChange={(event) => {
          const listItemStart = Number(event.currentTarget.closest("li")?.dataset.listItemOffset);
          if (!Number.isSafeInteger(listItemStart)) return;
          const markerOffset = taskListMarkerOffset(text, listItemStart);
          if (markerOffset === null) return;
          onTaskListChange({ markerOffset, checked: event.currentTarget.checked });
        }}
      />
    );
  },
  a: function MarkdownAnchor({ node, href, children, title: _title, ...props }) {
    const {
      cwd,
      environmentId,
      host,
      imageBaseDir,
      markdownFileLinkMetaByHref,
      pullRequestPanelRef,
      threadRef,
      textHasIssueHint,
      openMarkdownMedia,
      fileLinkChip,
      renderContextReference,
    } = use(ChatMarkdownRendererContext);
    const text = use(ChatMarkdownTextContext);
    const specialHref = renderMarkdownSpecialHref({
      href,
      plainLabel: hastPlainTextDeep(node),
      text,
      before: node?.position?.start.offset,
      after: node?.position?.end.offset,
      host,
      environmentId,
      threadRef,
      renderContextReference,
    });
    if (specialHref !== null) return specialHref;
    const normalizedHref = href ? normalizeMarkdownLinkHrefKey(href) : "";
    const fileLinkMeta = normalizedHref
      ? (markdownFileLinkMetaByHref.get(normalizedHref) ??
        resolveMarkdownFileLinkMeta(normalizedHref, cwd, imageBaseDir ?? cwd))
      : null;
    if (!fileLinkMeta) {
      return (
        <MarkdownExternalAnchor
          {...props}
          node={node}
          href={href}
          environmentId={environmentId}
          threadRef={threadRef}
          pullRequestPanelRef={pullRequestPanelRef}
          textHasIssueHint={textHasIssueHint}
          openMarkdownMedia={openMarkdownMedia}
        >
          {children}
        </MarkdownExternalAnchor>
      );
    }

    const label = nodeToPlainText(children);
    const start = node?.position?.start.offset;
    const end = node?.position?.end.offset;
    const source = start !== undefined && end !== undefined ? text.slice(start, end) : "";
    const copyMarkdown =
      source.startsWith("[") && source.includes("](")
        ? source
        : `[${(label || fileLinkMeta.basename).replace(/[\\[\]]/g, "\\$&")}](${normalizedHref})`;
    const chip = fileLinkChip(fileLinkMeta, copyMarkdown, normalizedHref);
    return isMarkdownFileLinkLabel(label, normalizedHref) ? (
      chip
    ) : (
      <span data-markdown-copy={copyMarkdown}>
        <span className="whitespace-normal">{children} </span>
        {chip}
      </span>
    );
  },
  code: function MarkdownCode({ node, children, className, ...props }) {
    const { cwd, imageBaseDir, inlineCodeFileLinkMetaByText, fileLinkChip } = use(
      ChatMarkdownRendererContext,
    );
    if (node?.properties?.dataInlineCode != null) {
      const codeText = nodeToPlainText(children);
      const fileLinkMeta =
        inlineCodeFileLinkMetaByText.get(codeText.trim()) ??
        resolveInlineCodeFileLinkMeta(codeText, cwd, imageBaseDir ?? cwd);
      if (fileLinkMeta) {
        return fileLinkChip(
          fileLinkMeta,
          `\`${codeText}\``,
          inlineCodeFilePathCandidate(codeText) ?? codeText.trim(),
        );
      }
    }
    return (
      <code {...props} className={className}>
        {children}
      </code>
    );
  },
  img: function MarkdownImage(props) {
    const state = use(ChatMarkdownRendererContext);
    return (
      <MarkdownMediaElement
        {...props}
        cwd={state.cwd}
        environmentId={state.environmentId}
        imageBaseDir={state.imageBaseDir}
        threadRef={state.threadRef}
        workspaceMutationId={state.workspaceMutationId}
        resolvedTheme={state.resolvedTheme}
        sourceControlMedia={state.sourceControlMedia}
        sourceControlMediaRepository={state.sourceControlMediaRepository}
        expandMedia={state.expandMedia}
        renderContextReference={state.renderContextReference}
        renderFileLinkFromSource={(srcString, copyMarkdown) => {
          const meta = resolveMarkdownFileLinkMeta(
            srcString,
            state.cwd,
            state.imageBaseDir ?? state.cwd,
          );
          return meta ? state.fileLinkChip(meta, copyMarkdown, srcString) : null;
        }}
      />
    );
  },
  table: function MarkdownTableRenderer({ node: _node, ...props }) {
    return <MarkdownTable {...props} />;
  },
  details: function MarkdownDetailsRenderer({ node: _node, children, open: detailsOpen, dir }) {
    return (
      <MarkdownDetails open={detailsOpen} dir={dir}>
        {children}
      </MarkdownDetails>
    );
  },
  pre: function MarkdownPre({ node, children, ...props }) {
    const gt = useGT();
    const { resolvedTheme, diffThemeName, expandMedia, isStreaming, onRunShellCommand } = use(
      ChatMarkdownRendererContext,
    );
    const text = use(ChatMarkdownTextContext);
    const codeBlock = extractCodeBlock(children);
    if (!codeBlock) return <pre {...props}>{children}</pre>;

    const language = extractFenceLanguage(codeBlock.className);
    const fenceTitle = extractFenceTitle(extractPreCodeMeta(node));
    const highlightedCode = (
      <MarkdownErrorBoundary
        resetKeys={[codeBlock.code, language, diffThemeName, isStreaming]}
        fallback={<pre {...props}>{children}</pre>}
      >
        <Suspense
          fallback={
            <pre {...props} className="invisible" aria-hidden>
              {children}
            </pre>
          }
        >
          <SuspenseShikiCodeBlock
            className={codeBlock.className}
            code={codeBlock.code}
            themeName={diffThemeName}
            isStreaming={isStreaming}
          />
        </Suspense>
      </MarkdownErrorBoundary>
    );
    if (language === "mermaid") {
      return (
        <MarkdownMermaidCodeBlock
          code={codeBlock.code}
          fenceTitle={fenceTitle}
          theme={resolvedTheme}
          isStreaming={isStreaming && !isClosedCodeFence(node, text, codeBlock.code)}
          onExpand={(src) =>
            expandMedia({
              images: [{ src, name: gt("Mermaid diagram"), mimeType: "image/svg+xml" }],
              index: 0,
            })
          }
        >
          {highlightedCode}
        </MarkdownMermaidCodeBlock>
      );
    }
    return (
      <MarkdownCodeBlock
        code={codeBlock.code}
        language={language}
        fenceTitle={fenceTitle}
        theme={resolvedTheme}
        onRunShellCommand={
          onRunShellCommand && !isStreaming && isClosedCodeFence(node, text, codeBlock.code)
            ? onRunShellCommand
            : undefined
        }
        isStreaming={isStreaming}
      >
        {highlightedCode}
      </MarkdownCodeBlock>
    );
  },
} satisfies MarkdownComponents;

const MarkdownSource = memo(function MarkdownSource({
  text,
  markdown,
  cache,
}: {
  text: string;
  markdown: MarkdownHastOptions;
  /** The text will not change again; streamed text would only fill the cache with prefixes. */
  cache: boolean;
}) {
  const render = getCachedMarkdownRenderer({
    markdown,
    components: CHAT_MARKDOWN_COMPONENTS,
    urlTransform: markdownUrlTransform,
  });
  const entry = render.parse(text);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Caching during render would make React Compiler rebuild the element when `cache` flips.
  useEffect(() => {
    if (cache) render.remember(text, entry);
  }, [render, text, entry, cache]);
  const islandOptions = use(ChatMarkdownIslandContext);
  return (
    <ChatMarkdownTextContext value={text}>
      {islandOptions ? renderHastWithIslands(entry.tree, islandOptions) : render.element(entry)}
    </ChatMarkdownTextContext>
  );
});

function ChatMarkdown({
  text,
  rootRef,
  className,
  inline = false,
  lineBreaks = false,
  parseRawHtml = true,
  extensions = NO_EXTENSIONS,
  renderInsights = false,
  ...props
}: ChatMarkdownProps) {
  // Keep timeline block identity when a reply settles. Task edit offsets and
  // document-wide syntax still need the whole message.
  const streamingBlocks =
    props.isStreaming !== undefined &&
    !inline &&
    extensions === NO_EXTENSIONS &&
    !props.onTaskListChange
      ? (splitMarkdownBlocks(text) ?? [text])
      : null;
  const {
    componentState,
    islandOptions,
    host,
    handleCopy,
    markdownRef,
    localMediaPreview,
    closeLocalMediaPreview,
  } = useChatMarkdownState({ text, inline, ...props }, streamingBlocks);
  const Root = inline ? "span" : "div";
  const bindMarkdownRef = (node: HTMLElement | null) => {
    markdownRef.current = node;
    if (rootRef) rootRef.current = node;
  };
  const markdown = resolveMarkdownOptions(extensions, {
    math: componentState.mathEnabled,
    breaks: lineBreaks,
    escapeHtml: !parseRawHtml,
    insights: renderInsights && text.includes("★ Insight"),
  });
  const blocks = streamingBlocks ?? [text];

  return (
    <Root
      ref={bindMarkdownRef}
      className={cn(
        "chat-markdown w-full min-w-0 [overflow-wrap:anywhere] [word-break:break-word]",
        !inline && "text-sm leading-relaxed text-(color:--ex-text)",
        className,
      )}
      data-streaming={componentState.isStreaming ? "" : undefined}
      onCopy={handleCopy}
    >
      <ChatMarkdownRendererContext value={componentState}>
        <ChatMarkdownIslandContext value={islandOptions}>
          <SharedTooltipProvider delay={300}>
            {blocks.map((source, index) => (
              <MarkdownSource
                // oxlint-disable-next-line react/no-array-index-key -- streamed blocks only change at the end
                key={index}
                text={source}
                markdown={markdown}
                // Every block before the last is finished, so its parse can be reused.
                cache={!props.isStreaming || index < blocks.length - 1}
              />
            ))}
          </SharedTooltipProvider>
        </ChatMarkdownIslandContext>
      </ChatMarkdownRendererContext>
      {localMediaPreview ? (
        host?.renderExpandedImageDialog ? (
          host.renderExpandedImageDialog({
            preview: localMediaPreview,
            onClose: closeLocalMediaPreview,
          })
        ) : (
          <DefaultMarkdownImageDialog
            preview={localMediaPreview}
            onClose={closeLocalMediaPreview}
          />
        )
      ) : null}
    </Root>
  );
}

export default memo(ChatMarkdown);
