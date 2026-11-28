import "./workbench.css";

import { AnimatePresence, motion } from "motion/react";
import { Fragment, type ReactNode, useState } from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { WorkspaceEntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { CaretRight, Check, Code, Copy, Eye, GitDiff, PencilSimple, Stop } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import { neighbor, pick, type SpecimenContext } from "../specimenData";
import { NOTES_DOC_MARKDOWN, NOTES_DOC_PATH } from "../workbenchData";

const OVERLAY_TRANSITION = { duration: 0.24, ease: [0.32, 0.72, 0, 1] } as const;

function splitRelativePath(path: string): { readonly dir: string | null; readonly name: string } {
  const slash = path.lastIndexOf("/");
  if (slash < 0) return { dir: null, name: path };
  return { dir: path.slice(0, slash), name: path.slice(slash + 1) };
}

export function WorkbenchFileBreadcrumb({
  path,
  appearance,
}: {
  readonly path: string;
  readonly appearance: SpecimenContext["appearance"];
}) {
  const pathParts = splitRelativePath(path);
  return (
    <div data-sp="doc-breadcrumb">
      <WorkspaceEntryIcon path={path} theme={appearance} />
      <Tooltip>
        <TooltipTrigger
          render={
            <span data-sp="doc-crumb-path" tabIndex={0}>
              {pathParts.dir ? (
                <>
                  <span data-sp="doc-crumb-dir">{pathParts.dir}</span>
                  <CaretRight aria-hidden size={11} data-sp="doc-crumb-sep" />
                </>
              ) : null}
              <code data-sp="doc-crumb-file">{pathParts.name}</code>
            </span>
          }
        />
        <TooltipPopup side="bottom" sideOffset={6}>
          {path}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

function renderInlineMarkdownTokens(text: string): ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/gu);
  if (parts.length === 1) return text;
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        // oxlint-disable-next-line react/no-array-index-key -- tokenized spans within one line are positional
        <span key={index} data-md-token="code">
          {part}
        </span>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return (
        // oxlint-disable-next-line react/no-array-index-key -- tokenized spans within one line are positional
        <span key={index} data-md-token="strong">
          {part}
        </span>
      );
    }
    // oxlint-disable-next-line react/no-array-index-key -- tokenized spans within one line are positional
    return <Fragment key={index}>{part}</Fragment>;
  });
}

function renderMarkdownSourceLine(line: string): ReactNode {
  if (line.length === 0) return " ";

  const headingMatch = /^(#{1,6}\s+)(.*)$/u.exec(line);
  if (headingMatch) {
    return (
      <>
        <span data-md-token="sigil">{headingMatch[1]}</span>
        <span data-md-token="heading">{headingMatch[2]}</span>
      </>
    );
  }

  const quoteMatch = /^(>\s?)(.*)$/u.exec(line);
  if (quoteMatch) {
    return (
      <>
        <span data-md-token="sigil">{quoteMatch[1]}</span>
        <span data-md-token="quote">{renderInlineMarkdownTokens(quoteMatch[2] ?? "")}</span>
      </>
    );
  }

  if (/^\|(?:\s*:?-{3,}:?\s*\|)+$/u.test(line)) {
    return <span data-md-token="rule">{line}</span>;
  }

  if (line.startsWith("|")) {
    const cells = line.split("|");
    return cells.map((cell, index) => (
      // oxlint-disable-next-line react/no-array-index-key -- pipe cells within one line are positional
      <Fragment key={index}>
        {index > 0 ? <span data-md-token="sigil">|</span> : null}
        {renderInlineMarkdownTokens(cell)}
      </Fragment>
    ));
  }

  const listMatch = /^((?:\d+\.|-|\*)\s+)(.*)$/u.exec(line);
  if (listMatch) {
    return (
      <>
        <span data-md-token="sigil">{listMatch[1]}</span>
        {renderInlineMarkdownTokens(listMatch[2] ?? "")}
      </>
    );
  }

  return renderInlineMarkdownTokens(line);
}

export function SpecimenDocTab({
  context,
  onViewChanges,
}: {
  readonly context: SpecimenContext;
  readonly onViewChanges?: (() => void) | undefined;
}) {
  const { appearance, locale } = context;
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [aiEditing, setAiEditing] = useState(true);
  const markdown = pick(NOTES_DOC_MARKDOWN, locale);
  const mira = neighbor("mira");

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget(NOTES_DOC_PATH),
    onError: () => {},
  });

  const handleViewChanges = () => {
    if (onViewChanges) {
      onViewChanges();
      return;
    }
    setAiEditing(false);
  };

  return (
    <div data-sp="doc-tab">
      <div data-sp="file-head">
        <WorkbenchFileBreadcrumb path={NOTES_DOC_PATH} appearance={appearance} />

        <div data-sp="doc-actions">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-sp="doc-ai-toggle"
                  aria-pressed={aiEditing}
                  onClick={() => setAiEditing(!aiEditing)}
                >
                  {aiEditing ? (
                    <span aria-hidden data-sp="doc-ai-dot" />
                  ) : (
                    <PencilSimple aria-hidden size={12} />
                  )}
                  <span>
                    {pick(
                      aiEditing
                        ? { zh: "AI 编辑中", en: "Editing" }
                        : { zh: "演示 AI 编辑", en: "Simulate AI" },
                      locale,
                    )}
                  </span>
                </button>
              }
            />
            <TooltipPopup side="bottom" sideOffset={6}>
              {pick(
                aiEditing
                  ? { zh: "暂停并退出 AI 编辑蒙层", en: "Pause and clear AI editing veil" }
                  : { zh: "演示 AI 协同编辑光影蒙层", en: "Simulate AI editing frosted veil" },
                locale,
              )}
            </TooltipPopup>
          </Tooltip>

          <div
            data-sp="segmented"
            role="group"
            aria-label={pick({ zh: "查看模式", en: "View mode" }, locale)}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={pick({ zh: "预览", en: "Preview" }, locale)}
                    aria-pressed={viewMode === "preview"}
                    onClick={() => setViewMode("preview")}
                  >
                    <Eye
                      aria-hidden
                      size={12}
                      weight={viewMode === "preview" ? "duotone" : "regular"}
                    />
                    <span data-sp="doc-mode-label">
                      {pick({ zh: "预览", en: "Preview" }, locale)}
                    </span>
                  </button>
                }
              />
              <TooltipPopup side="bottom" sideOffset={6}>
                {pick({ zh: "显示渲染后的 Markdown", en: "Show rendered markdown" }, locale)}
              </TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={pick({ zh: "源代码", en: "Source" }, locale)}
                    aria-pressed={viewMode === "source"}
                    onClick={() => setViewMode("source")}
                  >
                    <Code
                      aria-hidden
                      size={12}
                      weight={viewMode === "source" ? "duotone" : "regular"}
                    />
                    <span data-sp="doc-mode-label">
                      {pick({ zh: "源代码", en: "Source" }, locale)}
                    </span>
                  </button>
                }
              />
              <TooltipPopup side="bottom" sideOffset={6}>
                {pick({ zh: "显示 Markdown 源代码", en: "Show markdown source" }, locale)}
              </TooltipPopup>
            </Tooltip>
          </div>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-sp="doc-copy-btn"
                  data-copied={isCopied || undefined}
                  aria-label={pick(
                    isCopied
                      ? { zh: "已复制文档内容", en: "Copied contents" }
                      : { zh: "复制文档内容", en: "Copy contents" },
                    locale,
                  )}
                  onClick={() => copyToClipboard(markdown, undefined)}
                >
                  {isCopied ? (
                    <Check aria-hidden size={13} weight="bold" />
                  ) : (
                    <Copy aria-hidden size={13} />
                  )}
                </button>
              }
            />
            <TooltipPopup side="bottom" sideOffset={6}>
              {pick(
                isCopied ? { zh: "已复制", en: "Copied" } : { zh: "复制内容", en: "Copy contents" },
                locale,
              )}
            </TooltipPopup>
          </Tooltip>
        </div>
      </div>

      <div data-sp="doc-stage" data-ai-editing={aiEditing || undefined} data-view-mode={viewMode}>
        <div data-sp="doc-scroll" data-source={viewMode === "source" || undefined}>
          {viewMode === "preview" ? (
            <article data-sp="doc-preview">
              <ChatMarkdown text={markdown} cwd={undefined} theme={appearance} />
            </article>
          ) : (
            <ol data-sp="doc-source-lines">
              {markdown.split("\n").map((line, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- source lines are positional
                <li key={index}>
                  <code>{renderMarkdownSourceLine(line)}</code>
                </li>
              ))}
            </ol>
          )}
        </div>

        <AnimatePresence>
          {aiEditing ? (
            <motion.div
              key="doc-takeover"
              data-sp="doc-takeover-layer"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={OVERLAY_TRANSITION}
            >
              <div aria-hidden data-sp="doc-mist-veil" />
              <div aria-hidden data-sp="doc-mist-cloud-a" />
              <div aria-hidden data-sp="doc-mist-cloud-b" />
              <div aria-hidden data-sp="doc-mist-rim" />

              <motion.div
                role="status"
                data-sp="doc-takeover-pill"
                data-ex-glass="dropdown"
                initial={{ opacity: 0, y: 10, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.97 }}
                transition={OVERLAY_TRANSITION}
              >
                <span data-sp="doc-pill-avatar" data-ex-avatar-stage="">
                  <img src={mira.headshot.src} alt="" />
                </span>
                <span aria-hidden data-sp="doc-pill-beacon" />
                <span data-sp="doc-pill-label">
                  {pick(
                    { zh: "Mira 正在润色这份文档…", en: "Mira is editing this document…" },
                    locale,
                  )}
                </span>
                <div data-sp="doc-pill-actions">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button type="button" data-sp="doc-pill-action" onClick={handleViewChanges}>
                          <GitDiff aria-hidden size={12} />
                          <span>{pick({ zh: "查看变更", en: "View changes" }, locale)}</span>
                        </button>
                      }
                    />
                    <TooltipPopup side="top" sideOffset={8}>
                      {pick({ zh: "在 Diff 中对比文档改动", en: "Inspect edits in Diff" }, locale)}
                    </TooltipPopup>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          data-sp="doc-pill-stop"
                          onClick={() => setAiEditing(false)}
                        >
                          <Stop aria-hidden size={10} weight="fill" />
                          <span>{pick({ zh: "停止", en: "Stop" }, locale)}</span>
                        </button>
                      }
                    />
                    <TooltipPopup side="top" sideOffset={8}>
                      {pick(
                        { zh: "停止协同编辑并恢复阅读", en: "Stop editing and return to view" },
                        locale,
                      )}
                    </TooltipPopup>
                  </Tooltip>
                </div>
              </motion.div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
