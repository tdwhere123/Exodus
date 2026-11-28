import { useState, type ReactNode } from "react";
import { CaretDown, CaretRight, File, Folder, FolderOpen } from "~/ui/icons";
import { navigateListRows } from "../workbench/listNavigation";
import { buildCommitFileTree, type CommitFileTreeNode } from "../commit-detail/commitFileTree";
import { DiffStats } from "./DiffStats";
import { resolveDiffStatusBadge, splitDisplayPath, type DiffSurfaceFile } from "./diffSurfaceTypes";
import "./diff-file-list.css";

interface FileListProps {
  files: ReadonlyArray<DiffSurfaceFile>;
  tree: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onEscape?: (() => void) | undefined;
}

function FileRow({
  file,
  depth,
  tree,
  selectedId,
  onSelect,
}: Pick<FileListProps, "selectedId" | "onSelect" | "tree"> & {
  file: DiffSurfaceFile;
  depth: number;
}) {
  const { filename, directory } = splitDisplayPath(file.path);
  const badge = resolveDiffStatusBadge(file.status);
  return (
    <button
      type="button"
      data-slot="diff-rail-file"
      data-list-row=""
      aria-current={selectedId === file.id || undefined}
      style={{ paddingInlineStart: 10 + depth * 12 }}
      onClick={() => onSelect(file.id)}
    >
      <File size={13} aria-hidden="true" />
      <span data-slot="diff-list-filename">{filename}</span>
      {!tree && directory && (
        <span data-slot="diff-list-directory" dir="rtl">
          <bdi>{directory}</bdi>
        </span>
      )}
      <span data-slot="diff-rail-trailing">
        <DiffStats additions={file.additions} deletions={file.deletions} />
        {badge && <span data-slot="diff-status-badge">{badge}</span>}
      </span>
    </button>
  );
}

export function DiffFileList({ files, tree, selectedId, onSelect, onEscape }: FileListProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  function renderNode(node: CommitFileTreeNode, depth: number): ReactNode {
    if (node.kind === "file") {
      return (
        <FileRow
          key={node.file.id}
          file={node.file}
          depth={depth}
          tree
          selectedId={selectedId}
          onSelect={onSelect}
        />
      );
    }
    const closed = collapsed.has(node.path);
    const FolderIcon = closed ? Folder : FolderOpen;
    const Chevron = closed ? CaretRight : CaretDown;
    return (
      <div key={`folder:${node.path}`}>
        <button
          type="button"
          data-slot="diff-rail-folder"
          data-list-row=""
          aria-expanded={!closed}
          style={{ paddingInlineStart: 6 + depth * 12 }}
          onClick={() =>
            setCollapsed((current) => {
              const next = new Set(current);
              if (next.has(node.path)) next.delete(node.path);
              else next.add(node.path);
              return next;
            })
          }
        >
          <Chevron size={11} aria-hidden="true" />
          <FolderIcon size={13} aria-hidden="true" />
          <span data-slot="diff-list-filename">{node.label}</span>
        </button>
        {!closed && node.children.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  }
  return (
    <div
      data-slot="diff-file-list"
      onKeyDown={(event) => {
        if (onEscape && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onEscape();
        } else navigateListRows(event);
      }}
    >
      {tree
        ? buildCommitFileTree(files).map((node) => renderNode(node, 0))
        : files.map((file) => (
            <FileRow
              key={file.id}
              file={file}
              depth={0}
              tree={false}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
    </div>
  );
}
