import { Fragment, type ReactNode, useLayoutEffect, useRef, useState } from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { WorkspaceEntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";
import { namedClipboardTarget, useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { observeResize } from "~/ui/dom/observeResize";
import { CaretRight, ChatCircle, Check, Copy, SidebarSimple } from "~/ui/icons";
import { DocumentBreadcrumb } from "~/ui/navigation/DocumentBreadcrumb";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

import { pick } from "../i18n/localizedCopy";
import type { SpecimenContext } from "../specimenData";
import {
  DEFAULT_EXPANDED_FOLDERS,
  PROJECT_FILE_TREE,
  type ProjectTreeNode,
  resolveProjectFile,
} from "./projectFiles";
import { SpecimenDocTab } from "./SpecimenDocTab";
import { NOTES_DOC_PATH } from "./workbenchData";

const CODE_TOKEN_RE =
  /(\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:import|export|from|type|interface|function|return|const|let|if|else|for|of|new|readonly|true|false|null)\b|\b(?:Annotation|MergeResult|VectorClock|ClockOrder|Contact|ContactOrder|ContactRailRow|Intl|Collator|Object|Set|Record|Pick)\b|\b\d+\b)/g;

const KEYWORDS = new Set([
  "import",
  "export",
  "from",
  "type",
  "interface",
  "function",
  "return",
  "const",
  "let",
  "if",
  "else",
  "for",
  "of",
  "new",
  "readonly",
  "true",
  "false",
  "null",
]);

const TYPES = new Set([
  "Annotation",
  "MergeResult",
  "VectorClock",
  "ClockOrder",
  "Contact",
  "ContactOrder",
  "ContactRailRow",
  "Intl",
  "Collator",
  "Object",
  "Set",
  "Record",
  "Pick",
]);

function classifyCodeToken(
  token: string,
): "comment" | "string" | "keyword" | "type" | "number" | null {
  if (token.startsWith("//")) return "comment";
  if (
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'")) ||
    (token.startsWith("`") && token.endsWith("`"))
  ) {
    return "string";
  }
  if (KEYWORDS.has(token)) return "keyword";
  if (TYPES.has(token)) return "type";
  if (/^\d+$/.test(token)) return "number";
  return null;
}

function renderCodeLine(line: string): ReactNode {
  if (line.length === 0) return " ";
  const parts = line.split(CODE_TOKEN_RE);
  if (parts.length === 1) return line;
  return parts.map((part, index) => {
    if (!part) return null;
    const token = classifyCodeToken(part);
    if (!token) {
      // oxlint-disable-next-line react/no-array-index-key -- tokenized spans within one source line are positional
      return <Fragment key={index}>{part}</Fragment>;
    }
    return (
      // oxlint-disable-next-line react/no-array-index-key -- tokenized spans within one source line are positional
      <span key={index} data-code-token={token}>
        {part}
      </span>
    );
  });
}

function FileHeaderBar({
  path,
  contents,
  context,
  leadingAction,
}: {
  readonly path: string;
  readonly contents: string;
  readonly context: SpecimenContext;
  readonly leadingAction?: ReactNode;
}) {
  const { appearance, locale } = context;
  const referenceLabel = pick({ zh: "带入当前对话", en: "Reference in chat" }, locale);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget(path),
    onError: () => {},
  });
  const bring = () =>
    context.activity.reference(context.draftKey, `${context.git.currentBranch} · ${path}`);

  return (
    <div data-sp="file-head">
      <div data-sp="file-head-lead">
        {leadingAction}
        <DocumentBreadcrumb
          path={path}
          icon={<WorkspaceEntryIcon path={path} theme={appearance} />}
        />
      </div>
      <div data-sp="doc-actions">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-sp="doc-reference-btn"
                aria-label={referenceLabel}
                onClick={bring}
              >
                <ChatCircle size={14} aria-hidden />
              </button>
            }
          />
          <TooltipPopup side="bottom">{referenceLabel}</TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-sp="doc-copy-btn"
                data-copied={isCopied || undefined}
                aria-label={pick(
                  isCopied
                    ? { zh: "已复制文件内容", en: "Copied contents" }
                    : { zh: "复制文件内容", en: "Copy contents" },
                  locale,
                )}
                onClick={() => copyToClipboard(contents, undefined)}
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
  );
}

function SpecimenCodeTab({
  path,
  contents,
  context,
  leadingAction,
}: {
  readonly path: string;
  readonly contents: string;
  readonly context: SpecimenContext;
  readonly leadingAction?: ReactNode;
}) {
  const lines = contents.replace(/\n$/u, "").split("\n");
  return (
    <div data-sp="doc-tab" data-file-kind="code">
      <FileHeaderBar
        path={path}
        contents={contents}
        context={context}
        leadingAction={leadingAction}
      />
      <div data-sp="code-scroll">
        <ol data-sp="code-lines" aria-label={path}>
          {lines.map((line, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- source lines are positional
            <li key={index} data-sp="code-line">
              <span data-sp="code-lineno" aria-hidden="true">
                {index + 1}
              </span>
              <code data-sp="code-text">{renderCodeLine(line)}</code>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function SpecimenMarkdownTab({
  path,
  contents,
  context,
  leadingAction,
}: {
  readonly path: string;
  readonly contents: string;
  readonly context: SpecimenContext;
  readonly leadingAction?: ReactNode;
}) {
  return (
    <div data-sp="doc-tab" data-file-kind="markdown">
      <FileHeaderBar
        path={path}
        contents={contents}
        context={context}
        leadingAction={leadingAction}
      />
      <div data-sp="doc-stage">
        <div data-sp="doc-scroll">
          <article data-sp="doc-preview">
            <ChatMarkdown text={contents} cwd={undefined} theme={context.appearance} />
          </article>
        </div>
      </div>
    </div>
  );
}

function FolderTreeNodes({
  nodes,
  depth,
  activePath,
  expandedFolders,
  appearance,
  notesAiEditing,
  aiWriterName,
  onToggleFolder,
  onOpenFile,
}: {
  readonly nodes: readonly ProjectTreeNode[];
  readonly depth: number;
  readonly activePath: string | null;
  readonly expandedFolders: ReadonlySet<string>;
  readonly appearance: "light" | "dark";
  readonly notesAiEditing: boolean;
  readonly aiWriterName: string;
  readonly onToggleFolder: (folderPath: string) => void;
  readonly onOpenFile: (filePath: string) => void;
}) {
  return (
    <>
      {nodes.map((node) => {
        const indent = { paddingInlineStart: `${8 + depth * 12}px` };
        if (node.kind === "folder") {
          const expanded = expandedFolders.has(node.path);
          return (
            <div key={node.path} role="treeitem" aria-expanded={expanded}>
              <button
                type="button"
                data-sp="files-tree-folder"
                data-expanded={expanded || undefined}
                style={indent}
                onClick={() => onToggleFolder(node.path)}
              >
                <CaretRight size={11} data-sp="files-tree-caret" aria-hidden="true" />
                <span data-sp="files-tree-name">{node.name}</span>
              </button>
              {expanded && (
                <div role="group">
                  <FolderTreeNodes
                    nodes={node.children}
                    depth={depth + 1}
                    activePath={activePath}
                    expandedFolders={expandedFolders}
                    appearance={appearance}
                    notesAiEditing={notesAiEditing}
                    aiWriterName={aiWriterName}
                    onToggleFolder={onToggleFolder}
                    onOpenFile={onOpenFile}
                  />
                </div>
              )}
            </div>
          );
        }

        const active = activePath === node.path;
        const showWriterDot = notesAiEditing && node.path === NOTES_DOC_PATH;
        return (
          <div key={node.path} role="treeitem" aria-selected={active}>
            <button
              type="button"
              data-sp="files-tree-file"
              data-active={active || undefined}
              aria-current={active ? "page" : undefined}
              style={indent}
              onClick={() => onOpenFile(node.path)}
            >
              <span data-sp="files-tree-icon" aria-hidden="true">
                <WorkspaceEntryIcon path={node.path} theme={appearance} />
              </span>
              <span data-sp="files-tree-name">{node.name}</span>
              {showWriterDot && <span data-sp="files-tree-writer-dot" aria-label={aiWriterName} />}
            </button>
          </div>
        );
      })}
    </>
  );
}

export function SpecimenFilesExplorer({
  context,
  activePath,
  narrow,
  tabStrip,
  fallbackPatch,
  onOpenFile,
}: {
  readonly context: SpecimenContext;
  readonly activePath: string | null;
  readonly narrow: boolean;
  readonly tabStrip?: ReactNode;
  readonly fallbackPatch?: string | undefined;
  readonly onOpenFile: (path: string) => void;
}) {
  const { appearance, locale, git } = context;
  const explorerRef = useRef<HTMLDivElement>(null);
  const [paneNarrow, setPaneNarrow] = useState(narrow);
  const [treeOverride, setTreeOverride] = useState<boolean | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<ReadonlySet<string>>(
    () => new Set(DEFAULT_EXPANDED_FOLDERS),
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- auto-hides the folder tree rail when the files pane itself shrinks below 520px
  useLayoutEffect(() => {
    const el = explorerRef.current;
    if (!el) return;
    const measure = () => setPaneNarrow(el.clientWidth > 0 && el.clientWidth < 520);
    measure();
    return observeResize(el, measure);
  }, []);

  const autoCollapsed = narrow || paneNarrow;
  const treeOpen = treeOverride ?? !autoCollapsed;
  const toggleTree = () => setTreeOverride(!treeOpen);
  const toggleTreeLabel = pick(
    treeOpen
      ? { zh: "收起项目文件树", en: "Hide project files" }
      : { zh: "展开项目文件树", en: "Show project files" },
    locale,
  );

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((current) => {
      const next = new Set(current);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const treeToggleButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-sp="file-tree-toggle"
            aria-label={toggleTreeLabel}
            aria-pressed={treeOpen}
            onClick={toggleTree}
          >
            <SidebarSimple size={14} aria-hidden="true" />
          </button>
        }
      />
      <TooltipPopup side="bottom">{toggleTreeLabel}</TooltipPopup>
    </Tooltip>
  );

  const resolved =
    activePath && activePath !== NOTES_DOC_PATH
      ? resolveProjectFile(activePath, locale, fallbackPatch)
      : null;

  const miraName = context.directory.profiles.mira?.name ?? "Mira";

  return (
    <div ref={explorerRef} data-sp="files-explorer">
      {treeOpen && (
        <aside
          data-sp="files-tree-rail"
          aria-label={pick({ zh: "项目文件树", en: "Project files" }, locale)}
        >
          <div data-sp="files-tree-head">
            <span data-sp="files-tree-title">Exodus</span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-sp="files-tree-collapse"
                    aria-label={pick({ zh: "收起项目文件树", en: "Hide project files" }, locale)}
                    onClick={() => setTreeOverride(false)}
                  >
                    <SidebarSimple size={13} aria-hidden="true" />
                  </button>
                }
              />
              <TooltipPopup side="bottom">
                {pick({ zh: "收起项目文件树", en: "Hide project files" }, locale)}
              </TooltipPopup>
            </Tooltip>
          </div>
          <div
            data-sp="files-tree-scroll"
            role="tree"
            aria-label={pick({ zh: "项目文件", en: "Project files" }, locale)}
          >
            <FolderTreeNodes
              nodes={PROJECT_FILE_TREE}
              depth={0}
              activePath={activePath}
              expandedFolders={expandedFolders}
              appearance={appearance}
              notesAiEditing={git.fileDraft.aiEditing}
              aiWriterName={miraName}
              onToggleFolder={toggleFolder}
              onOpenFile={onOpenFile}
            />
          </div>
        </aside>
      )}
      <div data-sp="files-main">
        {tabStrip}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!activePath ? (
            <div data-sp="files-empty">
              <p>
                {pick(
                  {
                    zh: "从左侧文件树选择一个文件查看。",
                    en: "Select a file from the folder tree.",
                  },
                  locale,
                )}
              </p>
            </div>
          ) : activePath === NOTES_DOC_PATH ? (
            <SpecimenDocTab
              key={git.activeWorkspaceCopyId}
              context={context}
              leadingAction={treeOpen ? undefined : treeToggleButton}
            />
          ) : resolved?.kind === "markdown" ? (
            <SpecimenMarkdownTab
              path={resolved.path}
              contents={resolved.contents}
              context={context}
              leadingAction={treeOpen ? undefined : treeToggleButton}
            />
          ) : resolved ? (
            <SpecimenCodeTab
              path={resolved.path}
              contents={resolved.contents}
              context={context}
              leadingAction={treeOpen ? undefined : treeToggleButton}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
