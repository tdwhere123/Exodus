import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ProjectEntry } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { DraftProposal } from "@exodus/contracts/workspace";
import {
  FormatConversionButton,
  FormatConversionDialog,
} from "~/domains/editing/ProjectFileEditor";
import { createProjectFileEditorIo } from "~/domains/editing/projectFileEditorIo";
import type { ProjectFileEditorIo } from "~/domains/editing/editingTypes";
import type {
  RenderDocumentFrame,
  RenderExpandedImage,
  RenderMermaid,
  RenderPreviewMarkdown,
} from "~/domains/files/preview-core/previewRenderers";
import type { ActiveFileWriter } from "~/domains/files/writer-status/FileWriterBanner";
import { observeResize } from "~/ui/dom/observeResize";
import { PierreEntryIcon } from "~/ui/file-tree/PierreEntryIcon";
import { middleTruncateAttachmentName } from "~/ui/file-tree/attachmentName";
import {
  areAllDirectoriesExpanded,
  setAllDirectoriesExpanded,
} from "~/ui/file-tree/fileTreeExpansion";
import {
  ArrowsInSimple,
  ArrowsOutSimple,
  CaretDown,
  CaretRight,
  ChatCircle,
  Eye,
  Folder,
  FolderOpen,
  MagnifyingGlass,
  PencilSimple,
  SidebarSimple,
} from "~/ui/icons";
import { DocumentBreadcrumb } from "~/ui/navigation/DocumentBreadcrumb";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";
import {
  FileExplorerPreviewStage,
  type FileExplorerPreviewContent,
} from "./FileExplorerPreviewStage";
import {
  buildChatFileReference,
  buildFileExplorerTree,
  collectDirectoryPaths,
  createFileTreeExpansionModel,
  flattenFileExplorerTree,
  normalizeExplorerPath,
  resolveFilePreviewMode,
  type ChatFileReferencePayload,
  type FileAvailabilityStatus,
  type FlattenedFileTreeRow,
} from "./fileExplorerProjection";
import "./file-explorer.css";

export type { FileExplorerPreviewContent };

export interface FilesExplorerWorkspaceProps {
  readonly entries: ReadonlyArray<ProjectEntry>;
  readonly entriesLoading?: boolean;
  readonly entriesError?: string | null;
  readonly selectedPath: string | null;
  readonly fileStatus: FileAvailabilityStatus;
  readonly fileLoading?: boolean;
  readonly fileError?: string | null;
  readonly projectName?: string | null;
  readonly environmentId?: EnvironmentId | null;
  readonly projectId?: ProjectId | null;
  readonly cwd?: string | null;
  readonly previewContent?: FileExplorerPreviewContent | null;
  readonly activeWriter?: ActiveFileWriter | null;
  readonly activeWriterId?: string;
  readonly revealLine?: number;
  readonly defaultEditing?: boolean;
  readonly editing?: boolean;
  readonly onEditingChange?: (editing: boolean) => void;
  readonly editorIo?: ProjectFileEditorIo;
  readonly renderMarkdown?: RenderPreviewMarkdown;
  readonly renderMermaid?: RenderMermaid;
  readonly renderDocumentFrame?: RenderDocumentFrame;
  readonly renderExpandedImage?: RenderExpandedImage;
  readonly onSelectFile: (path: string, narrowDisclosure?: HTMLButtonElement) => void;
  readonly onOpenInNewTab?: (path: string) => void;
  readonly onRefresh?: () => void;
  readonly onReloadFile?: () => void;
  readonly onReferenceInChat?: (payload: ChatFileReferencePayload) => void;
  readonly onStopWriter?: (writer: ActiveFileWriter) => void;
  readonly onTakeover?: () => Promise<boolean>;
  readonly leasedPaths?: ReadonlySet<string>;
  readonly reloadToken?: number;
  readonly draftProposal?: DraftProposal | null;
  readonly onReviewDraft?: (proposalId: string, decision: "apply" | "reject") => void;
  readonly sidebarExtra?: ReactNode;
}

function FileTreeRowItem({
  row,
  isSelected,
  leased,
  theme,
  onToggleDirectory,
  onSelectFile,
  onOpenFileMenu,
}: {
  readonly row: FlattenedFileTreeRow;
  readonly isSelected: boolean;
  readonly leased: boolean;
  readonly theme: "light" | "dark";
  readonly onToggleDirectory: (path: string) => void;
  readonly onSelectFile: (path: string) => void;
  readonly onOpenFileMenu?: ((path: string, x: number, y: number) => void) | undefined;
}) {
  const { node, depth, expanded } = row;
  const paddingInlineStart = 8 + depth * 12;

  if (node.kind === "directory") {
    const ChevronIcon = expanded ? CaretDown : CaretRight;
    const FolderIcon = expanded ? FolderOpen : Folder;
    return (
      <button
        type="button"
        role="treeitem"
        aria-level={depth + 1}
        aria-description={node.path}
        aria-label={node.name}
        aria-expanded={expanded}
        data-slot="file-explorer-directory-row"
        data-ignored={node.ignored ? "true" : undefined}
        style={{ paddingInlineStart }}
        onClick={() => onToggleDirectory(node.path)}
      >
        <span data-slot="file-explorer-tree-chevron" aria-hidden="true">
          <ChevronIcon size={12} />
        </span>
        <FolderIcon
          size={14}
          className="shrink-0 text-(color:--ex-text-muted)"
          aria-hidden="true"
        />
        <span data-slot="file-explorer-tree-label">
          {middleTruncateAttachmentName(node.name, 34)}
        </span>
      </button>
    );
  }

  const letters = Array.from(node.name);
  const suffix =
    letters.length > 12
      ? letters.splice(-Math.min(10, Math.floor(letters.length / 2))).join("")
      : "";
  return (
    <button
      type="button"
      role="treeitem"
      aria-level={depth + 1}
      aria-description={node.path}
      aria-label={node.name}
      aria-selected={isSelected}
      aria-current={isSelected ? "true" : undefined}
      data-slot="file-explorer-file-row"
      data-selected={isSelected ? "true" : undefined}
      data-ignored={node.ignored ? "true" : undefined}
      style={{ paddingInlineStart: paddingInlineStart + 18 }}
      onClick={() => onSelectFile(node.path)}
      onContextMenu={(event) => {
        if (!onOpenFileMenu) return;
        event.preventDefault();
        onOpenFileMenu(node.path, event.clientX, event.clientY);
      }}
      onKeyDown={(event) => {
        if (
          !onOpenFileMenu ||
          (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
        )
          return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        onOpenFileMenu(node.path, rect.left + 12, rect.bottom);
      }}
    >
      <PierreEntryIcon pathValue={node.path} kind="file" theme={theme} className="size-3.5" />
      <span data-slot="file-explorer-tree-label" data-file-name="">
        <span>{letters.join("")}</span>
        {suffix && <span>{suffix}</span>}
      </span>
      {leased ? <span data-slot="file-writer-badge" aria-hidden="true" /> : null}
    </button>
  );
}

export function FilesExplorerWorkspace(props: FilesExplorerWorkspaceProps) {
  const gt = useGT();
  const {
    theme: { appearance: resolvedTheme },
    attachTheme,
  } = useSurfaceTheme();

  const normalizedSelectedPath = props.selectedPath
    ? normalizeExplorerPath(props.selectedPath)
    : null;
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedPaths, setCollapsedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [sidebarMode, setSidebarMode] = useState<"auto" | "open" | "closed">("auto");
  const [narrowTree, setNarrowTree] = useState(false);
  const [treeWidth, setTreeWidth] = useState(256);
  const [toolsMounted, setToolsMounted] = useState(false);
  const resizeTree = (width: number) =>
    setTreeWidth(Math.min(320, Math.max(210, Math.round(width))));
  const bodyRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLElement>(null);
  const treeToggleRef = useRef<HTMLButtonElement>(null);
  const treeId = useId();

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keep disclosure state in sync with the resource pane's CSS container query before paint
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () =>
      setNarrowTree(
        getComputedStyle(body).getPropertyValue("--file-explorer-narrow-tree").trim() === "1",
      );
    measure();
    return observeResize(body, measure);
  }, []);

  const treeOpen = sidebarMode === "open" || (sidebarMode === "auto" && !narrowTree);
  const editorScope = JSON.stringify([
    props.environmentId,
    props.projectId,
    props.cwd,
    normalizedSelectedPath,
  ]);
  const [editState, setEditState] = useState(() => ({
    scope: editorScope,
    active: Boolean(props.defaultEditing),
    retained: false,
  }));
  if (editState.scope !== editorScope) {
    setEditState({ scope: editorScope, active: Boolean(props.defaultEditing), retained: false });
  }
  const [conversionPath, setConversionPath] = useState<string | null>(null);
  const { environmentId } = props;
  const conversion =
    props.editorIo?.conversion ??
    (environmentId ? createProjectFileEditorIo(environmentId).conversion : undefined);
  const [fileMenu, setFileMenu] = useState<{
    readonly path: string;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const [tableCell, setTableCell] = useState<{
    readonly path: string;
    readonly row: number;
    readonly column: number;
  } | null>(null);

  const resolvedMode = normalizedSelectedPath
    ? resolveFilePreviewMode(normalizedSelectedPath, props.previewContent?.mimeType)
    : null;
  const hasEditableFile =
    Boolean(resolvedMode?.editable) &&
    !props.previewContent?.readOnly &&
    Boolean(props.environmentId) &&
    Boolean(props.cwd) &&
    normalizedSelectedPath !== null;
  const canEdit = hasEditableFile && props.fileStatus === "ready";
  const requestedEditing =
    props.editing ??
    (editState.scope === editorScope ? editState.active : Boolean(props.defaultEditing));
  // An external revision is not a reason to destroy the editor’s unsaved draft.
  const canKeepEditor = hasEditableFile && (canEdit || props.fileStatus === "changed");
  const isEditing = canKeepEditor && requestedEditing;
  const retainEditor = canKeepEditor && editState.scope === editorScope && editState.retained;

  const setEditing = (next: boolean) => {
    if (!next) setTableCell(null);
    setEditState({
      scope: editorScope,
      active: next,
      retained: !next && (isEditing || retainEditor),
    });
    props.onEditingChange?.(next);
  };

  const treeNodes = buildFileExplorerTree(props.entries, { searchQuery });
  const directories = collectDirectoryPaths(treeNodes);
  const forceExpandAll = searchQuery.trim().length > 0;
  const rows = flattenFileExplorerTree(treeNodes, collapsedPaths, forceExpandAll);
  const expansionModel = createFileTreeExpansionModel(
    directories,
    collapsedPaths,
    setCollapsedPaths,
  );
  const allExpanded =
    forceExpandAll ||
    (directories.length > 0 && areAllDirectoriesExpanded(expansionModel, directories));

  const toggleDirectory = (path: string) => {
    setCollapsedPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const selectTreeFile = (path: string) => {
    const tree = treeRef.current;
    const disclosure = treeToggleRef.current;
    if (
      sidebarMode === "open" &&
      narrowTree &&
      disclosure &&
      tree?.contains(tree.ownerDocument.activeElement)
    ) {
      props.onSelectFile(path, disclosure);
      if (tree.contains(tree.ownerDocument.activeElement))
        disclosure.focus({ preventScroll: true });
    } else {
      props.onSelectFile(path);
    }
    if (sidebarMode === "open") setSidebarMode("auto");
  };

  const handleReferenceInChat = () => {
    if (!props.projectId || !normalizedSelectedPath || !props.onReferenceInChat) return;
    const excerpt =
      props.previewContent?.text !== undefined && props.previewContent?.text !== null
        ? props.previewContent.text.slice(0, 240)
        : undefined;
    props.onReferenceInChat(
      buildChatFileReference({
        projectId: props.projectId,
        path: normalizedSelectedPath,
        ...(props.revealLine !== undefined ? { revealLine: props.revealLine } : {}),
        ...(excerpt !== undefined ? { excerpt } : {}),
      }),
    );
  };

  const selectedFileLeased =
    normalizedSelectedPath !== null && (props.leasedPaths?.has(normalizedSelectedPath) ?? false);
  const canReference =
    Boolean(props.projectId) &&
    normalizedSelectedPath !== null &&
    props.fileStatus !== "no_project" &&
    props.fileStatus !== "revoked";

  return (
    <TooltipProvider>
      <section ref={attachTheme} data-slot="file-explorer-workspace">
        <header data-slot="file-explorer-toolbar">
          <div data-slot="file-explorer-toolbar-leading">
            <Button
              variant="ghost-muted"
              size="icon-sm"
              ref={treeToggleRef}
              data-slot="file-explorer-tree-toggle"
              aria-label={treeOpen ? gt("Hide file tree") : gt("Show file tree")}
              aria-controls={treeId}
              aria-expanded={treeOpen}
              onClick={() => setSidebarMode(treeOpen ? "closed" : "open")}
            >
              <SidebarSimple size={16} />
            </Button>
            {normalizedSelectedPath ? (
              <>
                <DocumentBreadcrumb
                  path={normalizedSelectedPath}
                  icon={
                    <PierreEntryIcon
                      pathValue={normalizedSelectedPath}
                      kind="file"
                      theme={resolvedTheme}
                      className="size-3.5"
                    />
                  }
                />
                {selectedFileLeased ? (
                  <span data-slot="file-writer-badge" aria-hidden="true" />
                ) : null}
              </>
            ) : (
              <span className="truncate text-xs font-medium text-(color:--ex-text-muted)">
                {props.projectName ?? <T>Project files</T>}
              </span>
            )}
          </div>

          <div data-slot="file-explorer-toolbar-actions">
            {props.previewContent?.readOnly === "gb18030" && (
              <span className="text-xs text-(color:--ex-text-muted)">
                {props.previewContent.readOnly.toUpperCase()} · {gt("Read only")}
              </span>
            )}
            {resolvedMode?.editable && !props.previewContent?.readOnly && (
              <div data-slot="file-explorer-segmented" role="group" aria-label={gt("View mode")}>
                <button
                  type="button"
                  data-slot="file-explorer-segmented-button"
                  aria-pressed={!isEditing}
                  onClick={() => setEditing(false)}
                >
                  <Eye size={13} aria-hidden="true" />
                  <span>
                    <T>Preview</T>
                  </span>
                </button>
                <button
                  type="button"
                  data-slot="file-explorer-segmented-button"
                  aria-pressed={isEditing}
                  disabled={!canEdit && !isEditing}
                  onClick={() => {
                    setTableCell(null);
                    setEditing(true);
                  }}
                >
                  <PencilSimple size={13} aria-hidden="true" />
                  <span>
                    <T>Edit</T>
                  </span>
                </button>
              </div>
            )}

            <div data-slot="file-explorer-toolbar-secondary">
              <Tooltip>
                <TooltipTrigger
                  data-slot="file-explorer-convert-action"
                  render={<span tabIndex={-1} />}
                >
                  <FormatConversionButton
                    disabled={normalizedSelectedPath === null || !props.environmentId || !props.cwd}
                    onClick={() => {
                      if (normalizedSelectedPath) setConversionPath(normalizedSelectedPath);
                    }}
                  />
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Export / convert format…</T>
                </TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  data-slot="reference-in-chat-button"
                  render={
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!canReference}
                      onClick={handleReferenceInChat}
                    >
                      <ChatCircle size={14} aria-hidden="true" />
                      <span data-slot="file-explorer-action-label">
                        <T>Reference in chat</T>
                      </span>
                    </Button>
                  }
                />
                <TooltipPopup>
                  <T>Reference in chat</T>
                </TooltipPopup>
              </Tooltip>
              {props.onRefresh && (
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt("Refresh project files")}
                  disabled={Boolean(props.entriesLoading || props.fileLoading)}
                  onClick={props.onRefresh}
                >
                  <RefreshIcon refreshing={Boolean(props.entriesLoading || props.fileLoading)} />
                </Button>
              )}
            </div>
          </div>
        </header>

        <div ref={bodyRef} data-slot="file-explorer-body">
          <aside
            id={treeId}
            ref={treeRef}
            data-slot="file-explorer-sidebar"
            style={{ "--tree-width": treeWidth + "px" } as React.CSSProperties}
            data-open={treeOpen ? "true" : "false"}
            aria-label={gt("Project file tree")}
          >
            {props.projectName && <div data-slot="file-explorer-project">{props.projectName}</div>}
            <div data-slot="file-explorer-sidebar-header">
              <div data-slot="file-explorer-search-wrap">
                <span data-slot="file-explorer-search-icon" aria-hidden="true">
                  <MagnifyingGlass size={13} />
                </span>
                <Input
                  size="compact"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.currentTarget.value)}
                  placeholder={gt("Filter files")}
                  aria-label={gt("Filter project files")}
                />
              </div>
              {directories.length > 0 && !forceExpandAll && (
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={allExpanded ? gt("Collapse all folders") : gt("Expand all folders")}
                  onClick={() =>
                    setAllDirectoriesExpanded(expansionModel, directories, !allExpanded)
                  }
                >
                  {allExpanded ? <ArrowsInSimple size={13} /> : <ArrowsOutSimple size={13} />}
                </Button>
              )}
            </div>

            <div data-slot="file-explorer-tree-scroll" role="tree" aria-label={gt("Files")}>
              {props.entriesLoading && rows.length === 0 ? (
                <p className="px-2 py-3 text-xs text-(color:--ex-text-muted)">
                  <T>Loading project files...</T>
                </p>
              ) : props.entriesError ? (
                <div className="px-2 py-3 text-xs text-(color:--ex-error)">
                  <p>{props.entriesError}</p>
                </div>
              ) : rows.length === 0 ? (
                <p className="px-2 py-3 text-xs text-(color:--ex-text-muted)">
                  {searchQuery.trim().length > 0 ? (
                    <T>No files match this filter.</T>
                  ) : (
                    <T>No files in this project.</T>
                  )}
                </p>
              ) : (
                <div data-slot="file-explorer-tree-list">
                  {rows.map((row) => (
                    <FileTreeRowItem
                      key={row.node.path}
                      row={row}
                      isSelected={normalizedSelectedPath === row.node.path}
                      leased={
                        row.node.kind === "file" && (props.leasedPaths?.has(row.node.path) ?? false)
                      }
                      theme={resolvedTheme}
                      onToggleDirectory={toggleDirectory}
                      onOpenFileMenu={(path, x, y) => setFileMenu({ path, x, y })}
                      onSelectFile={selectTreeFile}
                    />
                  ))}
                </div>
              )}
            </div>
            {props.sidebarExtra && (
              <details
                data-slot="file-explorer-tools"
                onToggle={(e) => {
                  if (e.currentTarget.open) setToolsMounted(true);
                }}
              >
                <summary>
                  <T>Project tools</T>
                </summary>
                {toolsMounted && props.sidebarExtra}
              </details>
            )}
            {props.cwd && (
              <Tooltip>
                <TooltipTrigger render={<div data-slot="file-explorer-location" tabIndex={0} />}>
                  <Folder size={14} />
                  <bdi dir="ltr">{props.cwd}</bdi>
                </TooltipTrigger>
                <TooltipPopup>{props.cwd}</TooltipPopup>
              </Tooltip>
            )}
            {!narrowTree && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={gt("File tree width")}
                aria-valuemin={210}
                aria-valuemax={320}
                aria-valuenow={treeWidth}
                data-slot="file-tree-resize"
                tabIndex={0}
                onDoubleClick={() => resizeTree(256)}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId) && treeRef.current)
                    resizeTree(e.clientX - treeRef.current.getBoundingClientRect().left);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    e.preventDefault();
                    resizeTree(treeWidth + (e.key === "ArrowLeft" ? -12 : 12));
                  }
                }}
              />
            )}
          </aside>

          <FileExplorerPreviewStage
            selectedPath={normalizedSelectedPath}
            fileStatus={props.fileStatus}
            fileLoading={Boolean(props.fileLoading)}
            fileError={props.fileError}
            resolvedMode={resolvedMode}
            isEditing={isEditing}
            retainEditor={retainEditor}
            canEdit={canEdit}
            environmentId={props.environmentId}
            projectId={props.projectId}
            cwd={props.cwd}
            theme={resolvedTheme}
            previewContent={props.previewContent}
            activeWriter={props.activeWriter}
            activeWriterId={props.activeWriterId}
            editorIo={props.editorIo}
            renderMarkdown={props.renderMarkdown}
            renderMermaid={props.renderMermaid}
            renderDocumentFrame={props.renderDocumentFrame}
            renderExpandedImage={props.renderExpandedImage}
            onEnterEditMode={() => {
              setTableCell(null);
              setEditing(true);
            }}
            onActivateTableCell={
              canEdit && normalizedSelectedPath
                ? (row, column) => {
                    setTableCell({ path: normalizedSelectedPath, row, column });
                    setEditing(true);
                  }
                : undefined
            }
            initialTableCell={
              tableCell && tableCell.path === normalizedSelectedPath
                ? { row: tableCell.row, column: tableCell.column }
                : null
            }
            onRefresh={props.onRefresh}
            onReloadFile={props.onReloadFile}
            onReferenceInChat={props.onReferenceInChat}
            onStopWriter={props.onStopWriter}
            onTakeover={props.onTakeover}
            reloadToken={props.reloadToken}
            draftProposal={props.draftProposal}
            onReviewDraft={props.onReviewDraft}
          />
        </div>
        {fileMenu ? (
          <Menu
            open
            onOpenChange={(open) => {
              if (!open) setFileMenu(null);
            }}
          >
            <MenuTrigger
              render={
                <button
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  data-slot="file-explorer-context-anchor"
                  style={{
                    position: "fixed",
                    left: fileMenu.x,
                    top: fileMenu.y,
                    width: 1,
                    height: 1,
                  }}
                />
              }
            />
            <MenuPopup>
              {props.onOpenInNewTab ? (
                <MenuItem
                  onClick={() => {
                    props.onOpenInNewTab?.(fileMenu.path);
                    setFileMenu(null);
                  }}
                >
                  <MenuItemLabel>
                    <T>Open in new tab</T>
                  </MenuItemLabel>
                </MenuItem>
              ) : null}
              <MenuItem
                onClick={() => {
                  setConversionPath(fileMenu.path);
                  setFileMenu(null);
                }}
              >
                <MenuItemLabel>
                  <T>Export / convert format…</T>
                </MenuItemLabel>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
        {conversionPath && props.environmentId && props.cwd ? (
          <FormatConversionDialog
            open
            onOpenChange={(open) => {
              if (!open) setConversionPath(null);
            }}
            relativePath={conversionPath}
            cwd={props.cwd}
            onProjectSaved={props.onRefresh}
            conversion={conversion}
          />
        ) : null}
      </section>
    </TooltipProvider>
  );
}
