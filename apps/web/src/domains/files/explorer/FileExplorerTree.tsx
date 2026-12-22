import { LegendList } from "@legendapp/list/react";

import { PierreEntryIcon } from "~/ui/file-tree/PierreEntryIcon";
import { middleTruncateAttachmentName } from "~/ui/file-tree/attachmentName";
import { CaretDown, CaretRight, Folder, FolderOpen } from "~/ui/icons";
import type { FlattenedFileTreeRow } from "./fileExplorerProjection";

export const FILE_TREE_VIRTUALIZE_THRESHOLD = 60;

function fileTreeRowKey(row: FlattenedFileTreeRow): string {
  return row.node.path;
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

export function FileExplorerTreeRows({
  rows,
  selectedPath,
  leasedPaths,
  theme,
  onToggleDirectory,
  onSelectFile,
  onOpenFileMenu,
}: {
  readonly rows: ReadonlyArray<FlattenedFileTreeRow>;
  readonly selectedPath: string | null;
  readonly leasedPaths?: ReadonlySet<string> | undefined;
  readonly theme: "light" | "dark";
  readonly onToggleDirectory: (path: string) => void;
  readonly onSelectFile: (path: string) => void;
  readonly onOpenFileMenu?: ((path: string, x: number, y: number) => void) | undefined;
}) {
  if (rows.length <= FILE_TREE_VIRTUALIZE_THRESHOLD) {
    return (
      <div data-slot="file-explorer-tree-list">
        {rows.map((row) => (
          <FileTreeRowItem
            key={row.node.path}
            row={row}
            isSelected={selectedPath === row.node.path}
            leased={row.node.kind === "file" && (leasedPaths?.has(row.node.path) ?? false)}
            theme={theme}
            onToggleDirectory={onToggleDirectory}
            onOpenFileMenu={onOpenFileMenu}
            onSelectFile={onSelectFile}
          />
        ))}
      </div>
    );
  }

  return (
    <LegendList<FlattenedFileTreeRow>
      data-slot="file-explorer-tree-virtual-list"
      style={{ height: "100%" }}
      data={rows}
      estimatedItemSize={29}
      drawDistance={220}
      keyExtractor={fileTreeRowKey}
      renderItem={({ item }) => (
        <FileTreeRowItem
          row={item}
          isSelected={selectedPath === item.node.path}
          leased={item.node.kind === "file" && (leasedPaths?.has(item.node.path) ?? false)}
          theme={theme}
          onToggleDirectory={onToggleDirectory}
          onOpenFileMenu={onOpenFileMenu}
          onSelectFile={onSelectFile}
        />
      )}
    />
  );
}
