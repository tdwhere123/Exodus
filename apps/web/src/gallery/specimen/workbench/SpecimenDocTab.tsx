import { parseDiffFromFile } from "@pierre/diffs";
import { DiffSurface } from "~/domains/git/diff-surface/DiffSurface";
import "./workbench.css";

import { FileWriterBanner } from "~/domains/files/writer-status/FileWriterBanner";
import { Fragment, type ReactNode, useState } from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { WorkspaceEntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { CaretRight, Check, Code, Copy, Eye } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import { type SpecimenContext } from "../specimenData";
import { pick } from "../i18n/localizedCopy";
import { NOTES_DOC_MARKDOWN, NOTES_DOC_PATH } from "./workbenchData";

function splitRelativePath(path: string): { readonly dir: string | null; readonly name: string } {
  const slash = path.lastIndexOf("/");
  if (slash < 0) return { dir: null, name: path };
  return { dir: path.slice(0, slash), name: path.slice(slash + 1) };
}

function WorkbenchFileBreadcrumb({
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

export function SpecimenDocTab({ context }: { context: SpecimenContext }) {
  const { appearance, locale } = context;
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const {
    fileDraft: { aiEditing, unlocked, conflict, contents, disk },
    updateFileDraft,
  } = context.git;
  const markdown = contents ?? disk ?? pick(NOTES_DOC_MARKDOWN, locale);
  const writable = unlocked || !aiEditing;
  const mira = context.directory.profiles.mira;
  const [comparing, setComparing] = useState(false);
  const difference =
    conflict && comparing && disk !== null
      ? parseDiffFromFile(
          { name: NOTES_DOC_PATH, contents: markdown },
          { name: NOTES_DOC_PATH, contents: disk },
        )
      : null;
  const bring = () =>
    context.activity.reference(
      context.draftKey,
      context.git.currentBranch + " · " + NOTES_DOC_PATH,
    );

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget(NOTES_DOC_PATH),
    onError: () => {},
  });

  return (
    <div data-sp="doc-tab">
      <div data-sp="file-head">
        <WorkbenchFileBreadcrumb path={NOTES_DOC_PATH} appearance={appearance} />

        <div data-sp="doc-actions">
          <button
            type="button"
            data-sp="icon-btn"
            className="w-auto!"
            onClick={() => {
              const external =
                (disk ?? pick(NOTES_DOC_MARKDOWN, locale)) +
                "\n\n" +
                pick(
                  { zh: "外部修订：已复核时间戳。", en: "External revision: timestamps verified." },
                  locale,
                );
              updateFileDraft({ disk: external, contents: markdown, conflict: true });
            }}
          >
            {pick({ zh: "模拟外部修改", en: "Simulate external edit" }, locale)}
          </button>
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

      <FileWriterBanner
        {...(aiEditing && {
          activeWriter: {
            kind: "bot" as const,
            name: mira?.name ?? "Mira",
            portraitSrc: mira?.portraitSrc ?? "",
          },
        })}
        editingUnlocked={unlocked}
        onStopWriter={() => {
          updateFileDraft({ aiEditing: false, unlocked: false });
        }}
        onUnlockEditing={() => {
          updateFileDraft({ unlocked: true });
          setViewMode("source");
        }}
        onRelockEditing={() => updateFileDraft({ unlocked: false })}
        {...(conflict && {
          conflict: {
            summary: pick(
              { zh: "磁盘上的版本已更新。", en: "The version on disk has changed." },
              locale,
            ),
          },
        })}
        onCompareDiff={() => setComparing(!comparing)}
        onReloadFile={() => {
          updateFileDraft({ contents: disk, conflict: false });
          setComparing(false);
        }}
        onOverwriteFile={() => {
          updateFileDraft({ disk: markdown, conflict: false });
          setComparing(false);
        }}
        onBringToConversation={bring}
      />
      {difference ? (
        <DiffSurface
          appearance={appearance}
          navigation="none"
          files={[
            {
              id: NOTES_DOC_PATH,
              path: NOTES_DOC_PATH,
              status: "modified",
              fileDiff: difference,
              additions: difference.hunks.reduce((n, h) => n + h.additionCount, 0),
              deletions: difference.hunks.reduce((n, h) => n + h.deletionCount, 0),
            },
          ]}
          onBringToConversation={bring}
        />
      ) : (
        <div data-sp="doc-stage" data-view-mode={viewMode}>
          <div data-sp="doc-scroll" data-source={viewMode === "source" || undefined}>
            {viewMode === "preview" ? (
              <article data-sp="doc-preview">
                <ChatMarkdown text={markdown} cwd={undefined} theme={appearance} />
              </article>
            ) : writable ? (
              <textarea
                className="h-full w-full p-3 font-mono text-sm"
                aria-label={NOTES_DOC_PATH}
                value={markdown}
                onChange={(event) => updateFileDraft({ contents: event.target.value })}
              />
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
        </div>
      )}
    </div>
  );
}
