import type { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { FileResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { ProjectEntry, ProjectFileFailure } from "@exodus/contracts/workspace";
import { serializeComposerFileLink } from "@exodus/shared/composerTrigger";
import { filePreviewDelimiter } from "@exodus/shared/delimitedPreview";
import {
  binaryPreviewKind,
  filePreviewKind,
  officePreviewKind,
  type FilePreviewKind,
  type OfficePreviewKind,
} from "@exodus/shared/filePreview";
import { getProjectFileLanguage, isEditableProjectFile } from "~/domains/editing/editingTypes";
import type { InteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { SelectionReference } from "~/domains/interaction/target/interactionTargetStore";
import type { FileTreeExpansionModel } from "~/ui/file-tree/fileTreeExpansion";

export interface FileExplorerDirectoryNode {
  readonly kind: "directory";
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly ignored: boolean;
  readonly children: ReadonlyArray<FileExplorerNode>;
}

export interface FileExplorerFileNode {
  readonly kind: "file";
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly ignored: boolean;
}

export type FileExplorerNode = FileExplorerDirectoryNode | FileExplorerFileNode;

export interface FlattenedFileTreeRow {
  readonly node: FileExplorerNode;
  readonly depth: number;
  readonly expanded: boolean;
}

export type FileAvailabilityStatus = "ready" | "changed" | "missing" | "revoked" | "no_project";

export type FileExplorerMode =
  | "markdown"
  | "code"
  | "table"
  | "mermaid"
  | "media"
  | "document"
  | "binary";

export interface ResolvedFilePreviewMode {
  readonly mode: FileExplorerMode;
  readonly editable: boolean;
  readonly language: ReturnType<typeof getProjectFileLanguage>;
  readonly previewKind: FilePreviewKind;
  readonly delimiter: "," | "\t" | null;
  readonly binaryKind: ReturnType<typeof binaryPreviewKind>;
  readonly officeKind: OfficePreviewKind | null;
}

export interface ResolveFileAvailabilityInput {
  readonly hasProject: boolean;
  readonly isScratchProject?: boolean;
  readonly projectAccessRevoked?: boolean;
  readonly selectedPath: string | null;
  readonly isMissing?: boolean;
  readonly readFailure?: ProjectFileFailure | null;
  readonly externallyChanged?: boolean;
}

export interface ChatFileReferenceInput {
  readonly projectId: ProjectId;
  readonly path: string;
  readonly revealLine?: number;
  readonly label?: string;
  readonly excerpt?: string;
  readonly activeConversationId?: ConversationId | null;
}

export interface ChatFileReferencePayload {
  readonly resource: FileResourceRef;
  readonly citation: SelectionReference & { readonly resource: FileResourceRef };
  readonly draftToken: string;
  readonly targetConversationId: ConversationId | null;
}

interface MutableDirectory {
  readonly path: string;
  readonly name: string;
  ignored: boolean;
  readonly children: Map<string, MutableTreeNode>;
}

interface MutableFile {
  readonly path: string;
  readonly name: string;
  ignored: boolean;
}

type MutableTreeNode = MutableDirectory | MutableFile;

function isDirectoryEntry(node: MutableTreeNode): node is MutableDirectory {
  return "children" in node;
}

export function normalizeExplorerPath(rawPath: string): string {
  return rawPath
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\/{2,}/g, "/");
}

function splitParentAndName(normalizedPath: string): { parent: string; name: string } {
  const slashIndex = normalizedPath.lastIndexOf("/");
  if (slashIndex === -1) {
    return { parent: "", name: normalizedPath };
  }
  return {
    parent: normalizedPath.slice(0, slashIndex),
    name: normalizedPath.slice(slashIndex + 1),
  };
}

function compareNodeNames(a: FileExplorerNode, b: FileExplorerNode): number {
  if (a.kind !== b.kind) {
    return a.kind === "directory" ? -1 : 1;
  }
  return (
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) ||
    a.path.localeCompare(b.path)
  );
}

function ensureDirectory(
  root: Map<string, MutableTreeNode>,
  dirPath: string,
  ignored = false,
): MutableDirectory {
  const segments = dirPath.split("/").filter((segment) => segment.length > 0);
  let level = root;
  let currentPath = "";
  let dir: MutableDirectory | null = null;

  for (const segment of segments) {
    currentPath = currentPath.length === 0 ? segment : `${currentPath}/${segment}`;
    const existing = level.get(segment);
    if (existing && isDirectoryEntry(existing)) {
      dir = existing;
      if (!ignored) dir.ignored = false;
    } else {
      const created: MutableDirectory = {
        path: currentPath,
        name: segment,
        ignored,
        children: new Map(),
      };
      level.set(segment, created);
      dir = created;
    }
    level = dir.children;
  }

  if (dir === null) {
    throw new Error(`Invalid directory path: ${dirPath}`);
  }
  return dir;
}

function finalizeNodes(
  map: Map<string, MutableTreeNode>,
  depth: number,
  queryLower: string,
): ReadonlyArray<FileExplorerNode> {
  const nodes: Array<FileExplorerNode> = [];

  for (const entry of map.values()) {
    if (isDirectoryEntry(entry)) {
      const children = finalizeNodes(entry.children, depth + 1, queryLower);
      const matchesDirectory =
        queryLower.length === 0 || entry.path.toLowerCase().includes(queryLower);
      if (queryLower.length > 0 && children.length === 0 && !matchesDirectory) {
        continue;
      }
      nodes.push({
        kind: "directory",
        path: entry.path,
        name: entry.name,
        depth,
        ignored: entry.ignored,
        children,
      });
    } else {
      if (queryLower.length > 0 && !entry.path.toLowerCase().includes(queryLower)) {
        continue;
      }
      nodes.push({
        kind: "file",
        path: entry.path,
        name: entry.name,
        depth,
        ignored: entry.ignored,
      });
    }
  }

  nodes.sort(compareNodeNames);
  return nodes;
}

export function buildFileExplorerTree(
  entries: ReadonlyArray<ProjectEntry>,
  options?: { readonly searchQuery?: string },
): ReadonlyArray<FileExplorerNode> {
  const root = new Map<string, MutableTreeNode>();

  for (const entry of entries) {
    const normalized = normalizeExplorerPath(entry.path);
    if (normalized.length === 0) continue;

    const ignored = Boolean(entry.ignored);
    if (entry.kind === "directory") {
      ensureDirectory(root, normalized, ignored);
      continue;
    }

    const { parent, name } = splitParentAndName(normalized);
    const targetMap = parent.length === 0 ? root : ensureDirectory(root, parent, ignored).children;
    targetMap.set(name, { path: normalized, name, ignored });
  }

  const queryLower = (options?.searchQuery ?? "").trim().toLowerCase();
  return finalizeNodes(root, 0, queryLower);
}

export function collectDirectoryPaths(
  nodes: ReadonlyArray<FileExplorerNode>,
): ReadonlyArray<string> {
  const directories: Array<string> = [];
  const visit = (items: ReadonlyArray<FileExplorerNode>) => {
    for (const item of items) {
      if (item.kind !== "directory") continue;
      directories.push(item.path);
      visit(item.children);
    }
  };
  visit(nodes);
  return directories;
}

export function collectAncestorDirectoryPaths(path: string | null): ReadonlySet<string> {
  const ancestors = new Set<string>();
  if (!path) return ancestors;
  const normalized = normalizeExplorerPath(path);
  const parts = normalized.split("/").filter(Boolean);
  let current = "";
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = current.length === 0 ? parts[index]! : `${current}/${parts[index]!}`;
    ancestors.add(current);
  }
  return ancestors;
}

export function resolveEffectiveCollapsedPaths(
  directories: ReadonlyArray<string>,
  selectedPath: string | null,
  overrides: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  const selectedAncestors = collectAncestorDirectoryPaths(selectedPath);
  const collapsed = new Set<string>();
  for (const directory of directories) {
    const override = overrides.get(directory);
    const expanded = override !== undefined ? override : selectedAncestors.has(directory);
    if (!expanded) collapsed.add(directory);
  }
  return collapsed;
}

export function flattenFileExplorerTree(
  nodes: ReadonlyArray<FileExplorerNode>,
  collapsedPaths: ReadonlySet<string>,
  forceExpandAll = false,
): ReadonlyArray<FlattenedFileTreeRow> {
  const rows: Array<FlattenedFileTreeRow> = [];
  const visit = (items: ReadonlyArray<FileExplorerNode>) => {
    for (const item of items) {
      if (item.kind === "directory") {
        const expanded = forceExpandAll || !collapsedPaths.has(item.path);
        rows.push({ node: item, depth: item.depth, expanded });
        if (expanded) visit(item.children);
      } else {
        rows.push({ node: item, depth: item.depth, expanded: false });
      }
    }
  };
  visit(nodes);
  return rows;
}

export function createFileTreeExpansionModel(
  directories: ReadonlyArray<string>,
  collapsedPaths: ReadonlySet<string>,
  onCollapsedChange: (next: ReadonlySet<string>) => void,
): FileTreeExpansionModel {
  const directorySet = new Set(directories);
  let draftCollapsed = new Set(collapsedPaths);

  return {
    getItem(path: string) {
      if (!directorySet.has(path)) return undefined;
      return {
        isDirectory: () => true,
        isExpanded: () => !draftCollapsed.has(path),
        expand: () => {
          if (!draftCollapsed.has(path)) return;
          draftCollapsed = new Set(draftCollapsed);
          draftCollapsed.delete(path);
          onCollapsedChange(draftCollapsed);
        },
        collapse: () => {
          if (draftCollapsed.has(path)) return;
          draftCollapsed = new Set(draftCollapsed);
          draftCollapsed.add(path);
          onCollapsedChange(draftCollapsed);
        },
      };
    },
  };
}

export function resolveFileAvailabilityStatus(
  input: ResolveFileAvailabilityInput,
): FileAvailabilityStatus {
  if (!input.hasProject || input.isScratchProject) {
    return "no_project";
  }
  if (
    input.projectAccessRevoked ||
    input.readFailure === "workspace_path_outside_root" ||
    input.readFailure === "resolved_path_outside_root"
  ) {
    return "revoked";
  }
  if (input.selectedPath !== null && (input.isMissing || input.readFailure === "path_not_file")) {
    return "missing";
  }
  if (input.selectedPath !== null && input.externallyChanged) {
    return "changed";
  }
  return "ready";
}

function classifyPreviewMode(
  previewKind: FilePreviewKind,
  delimiter: "," | "\t" | null,
  officeKind: OfficePreviewKind | null,
  binaryKind: ReturnType<typeof binaryPreviewKind>,
): FileExplorerMode {
  if (previewKind === "markdown") return "markdown";
  if (previewKind === "mermaid") return "mermaid";
  if (delimiter !== null) return "table";
  if (
    previewKind === "image" ||
    previewKind === "video" ||
    previewKind === "audio" ||
    previewKind === "font"
  ) {
    return "media";
  }
  if (
    previewKind === "pdf" ||
    previewKind === "html" ||
    previewKind === "ipynb" ||
    previewKind === "rtf" ||
    previewKind === "epub" ||
    officeKind !== null
  ) {
    return "document";
  }
  if (
    binaryKind !== null ||
    previewKind === "archive" ||
    previewKind === "sqlite" ||
    previewKind === "unsupported"
  ) {
    return "binary";
  }
  return "code";
}

export function resolveFilePreviewMode(
  relativePath: string,
  mimeType?: string,
): ResolvedFilePreviewMode {
  const normalized = normalizeExplorerPath(relativePath);
  const descriptor = mimeType === undefined ? { name: normalized } : { name: normalized, mimeType };
  const previewKind = filePreviewKind(descriptor);
  const delimiter = filePreviewDelimiter(descriptor);
  const binaryKind = binaryPreviewKind(descriptor);
  const officeKind = officePreviewKind(descriptor);

  return {
    mode: classifyPreviewMode(previewKind, delimiter, officeKind, binaryKind),
    editable: isEditableProjectFile(normalized),
    language: getProjectFileLanguage(normalized),
    previewKind,
    delimiter,
    binaryKind,
    officeKind,
  };
}

export function buildChatFileReference(input: ChatFileReferenceInput): ChatFileReferencePayload {
  const normalizedPath = normalizeExplorerPath(input.path) || input.path.trim();
  const { name } = splitParentAndName(normalizedPath);
  const revealLine =
    input.revealLine !== undefined && Number.isInteger(input.revealLine) && input.revealLine > 0
      ? input.revealLine
      : undefined;

  const resource: FileResourceRef = {
    kind: "file",
    projectId: input.projectId,
    path: normalizedPath,
    ...(revealLine === undefined ? {} : { revealLine }),
  };

  const label = (input.label ?? name).trim() || normalizedPath;
  const excerpt = input.excerpt ?? normalizedPath;
  const citation: SelectionReference & { readonly resource: FileResourceRef } = {
    resource,
    label,
    excerpt,
    ...(revealLine === undefined ? {} : { range: { startLine: revealLine, endLine: revealLine } }),
  };

  return {
    resource,
    citation,
    draftToken: serializeComposerFileLink(normalizedPath),
    targetConversationId: input.activeConversationId ?? null,
  };
}

export function buildReferencePayloadFromCitation(
  citation: SelectionReference & { readonly resource: FileResourceRef },
  activeConversationId: ConversationId | null = null,
): ChatFileReferencePayload {
  return {
    resource: citation.resource,
    citation,
    draftToken: serializeComposerFileLink(citation.resource.path),
    targetConversationId: activeConversationId,
  };
}

export function insertFileReferenceIntoDraft(
  store: Pick<InteractionTargetStore, "getActiveTarget" | "setDraftSelection">,
  input: Omit<ChatFileReferenceInput, "activeConversationId">,
): ChatFileReferencePayload {
  // Read the active target without calling setExplicitTarget so CWD and routing stay untouched.
  const activeTarget = store.getActiveTarget();
  const payload = buildChatFileReference({
    ...input,
    activeConversationId: activeTarget?.conversationId ?? null,
  });
  if (activeTarget !== null) {
    store.setDraftSelection(activeTarget.conversationId, payload.citation);
  }
  return payload;
}
