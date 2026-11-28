import { splitDisplayPath, type DiffSurfaceFile } from "../diff-surface/diffSurfaceTypes";

export interface CommitTreeFolderNode {
  readonly kind: "folder";
  readonly path: string;
  readonly label: string;
  readonly children: ReadonlyArray<CommitFileTreeNode>;
}

export interface CommitTreeFileNode {
  readonly kind: "file";
  readonly file: DiffSurfaceFile;
  readonly label: string;
}

export type CommitFileTreeNode = CommitTreeFolderNode | CommitTreeFileNode;

interface MutableFolder {
  path: string;
  name: string;
  folders: Map<string, MutableFolder>;
  files: CommitTreeFileNode[];
}

export function buildCommitFileTree(
  files: ReadonlyArray<DiffSurfaceFile>,
): ReadonlyArray<CommitFileTreeNode> {
  const root: MutableFolder = { path: "", name: "", folders: new Map(), files: [] };

  for (const file of files) {
    const normalized = file.path.replace(/\\/gu, "/").replace(/^\/+/u, "");
    const segments = normalized.split("/").filter((part) => part.length > 0);
    if (segments.length <= 1) {
      root.files.push({ kind: "file", file, label: normalized || file.path });
      continue;
    }

    let cursor = root;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index]!;
      const nextPath = cursor.path ? `${cursor.path}/${segment}` : segment;
      let folder = cursor.folders.get(segment);
      if (!folder) {
        folder = { path: nextPath, name: segment, folders: new Map(), files: [] };
        cursor.folders.set(segment, folder);
      }
      cursor = folder;
    }

    cursor.files.push({
      kind: "file",
      file,
      label: segments[segments.length - 1] ?? splitDisplayPath(file.path).filename,
    });
  }

  const finalize = (folder: MutableFolder): CommitTreeFolderNode => {
    let current = folder;
    let label = folder.name;
    while (current.files.length === 0 && current.folders.size === 1) {
      const next = current.folders.values().next().value;
      if (!next) break;
      current = next;
      label = `${label}/${current.name}`;
    }
    const childFolders = [...current.folders.values()]
      .toSorted((left, right) => left.name.localeCompare(right.name))
      .map(finalize);
    const childFiles = [...current.files].toSorted((left, right) =>
      left.label.localeCompare(right.label),
    );
    return {
      kind: "folder",
      path: current.path,
      label,
      children: [...childFolders, ...childFiles],
    };
  };

  const topFolders = [...root.folders.values()]
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map(finalize);
  const topFiles = [...root.files].toSorted((left, right) => left.label.localeCompare(right.label));
  return [...topFolders, ...topFiles];
}

export interface CommitBodyListItem {
  readonly id: string;
  readonly text: string;
}

export type CommitBodyBlock =
  | { readonly id: string; readonly kind: "paragraph"; readonly text: string }
  | {
      readonly id: string;
      readonly kind: "list";
      readonly items: ReadonlyArray<CommitBodyListItem>;
    };

const BULLET_PREFIX = /^\s*(?:[-*•])\s+/u;

export function parseCommitBodyBlocks(body: string | undefined): ReadonlyArray<CommitBodyBlock> {
  if (!body?.trim()) return [];
  const blocks: CommitBodyBlock[] = [];
  const lines = body.replace(/\r\n/gu, "\n").split("\n");
  let paragraphLines: string[] = [];
  let listItems: Array<{ id: string; text: string }> = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push({
      id: `paragraph-${blocks.length}`,
      kind: "paragraph",
      text: paragraphLines.join(" ").trim(),
    });
    paragraphLines = [];
  };

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push({
      id: `list-${blocks.length}`,
      kind: "list",
      items: listItems,
    });
    listItems = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    if (BULLET_PREFIX.test(rawLine)) {
      flushParagraph();
      listItems.push({
        id: `bullet-${blocks.length}-${listItems.length}`,
        text: rawLine.replace(BULLET_PREFIX, "").trim(),
      });
    } else if (listItems.length > 0) {
      const last = listItems[listItems.length - 1]!;
      listItems[listItems.length - 1] = { id: last.id, text: `${last.text} ${trimmed}` };
    } else {
      paragraphLines.push(trimmed);
    }
  }

  flushParagraph();
  flushList();
  return blocks;
}
