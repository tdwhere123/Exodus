import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import type { ReactNode } from "react";

export type DiffSurfaceFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

export type DiffSurfaceNavigation = "rail" | "headers" | "none";

export type DiffSurfaceViewMode = "unified" | "split";

export type DiffSurfaceAppearance = "light" | "dark";

export interface DiffSurfaceFile {
  readonly id: string;
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status: DiffSurfaceFileStatus;
  readonly additions: number;
  readonly deletions: number;
  readonly patch?: string | undefined;
  readonly fileDiff?: FileDiffMetadata | undefined;
  readonly binary?: boolean | undefined;
  readonly emptyReason?: string | undefined;
}

export interface DiffSurfaceProps {
  readonly files: ReadonlyArray<DiffSurfaceFile>;
  readonly navigation?: DiffSurfaceNavigation | undefined;
  readonly appearance?: DiffSurfaceAppearance | undefined;
  readonly selectedFileId?: string | null | undefined;
  readonly defaultSelectedFileId?: string | null | undefined;
  readonly onSelectFile?: ((fileId: string) => void) | undefined;
  readonly viewMode?: DiffSurfaceViewMode | undefined;
  readonly defaultViewMode?: DiffSurfaceViewMode | undefined;
  readonly onViewModeChange?: ((mode: DiffSurfaceViewMode) => void) | undefined;
  readonly wrapLines?: boolean | undefined;
  readonly defaultWrapLines?: boolean | undefined;
  readonly onWrapLinesChange?: ((wrap: boolean) => void) | undefined;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly emptyTitle?: ReactNode | undefined;
  readonly emptyDescription?: ReactNode | undefined;
  readonly renderFileActions?: ((file: DiffSurfaceFile) => ReactNode) | undefined;
  /** In commit details, put the exact historical file reference in the existing file menu. */
  readonly fileReferenceMenuLabel?: string | undefined;
  readonly onBringToConversation?: ((filePath: string) => void) | undefined;
  readonly onCopyPath?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onOpenFile?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly className?: string | undefined;
}

export interface SplitFilePath {
  readonly filename: string;
  readonly directory: string;
}

export function splitDisplayPath(filePath: string): SplitFilePath {
  const normalized = filePath.replace(/\\/gu, "/");
  const slashIndex = normalized.lastIndexOf("/");
  if (slashIndex < 0) {
    return { filename: normalized, directory: "" };
  }
  return {
    filename: normalized.slice(slashIndex + 1),
    directory: normalized.slice(0, slashIndex),
  };
}

/**
 * Common modifications stay visually silent; only non-default lifecycle changes
 * carry a quiet single-letter badge.
 */
export function resolveDiffStatusBadge(
  status: DiffSurfaceFileStatus,
  options?: { readonly includeUntracked?: boolean | undefined },
): "A" | "D" | "R" | "U" | null {
  switch (status) {
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "untracked":
      return options?.includeUntracked ? "U" : "A";
    case "modified":
      return null;
  }
}

export type ResolvedDiffContent =
  | { readonly kind: "diff"; readonly fileDiff: FileDiffMetadata }
  | { readonly kind: "binary" }
  | { readonly kind: "empty"; readonly reason?: string | undefined }
  | { readonly kind: "raw"; readonly text: string };

export function resolveDiffFileContent(file: DiffSurfaceFile): ResolvedDiffContent {
  if (file.binary) {
    return { kind: "binary" };
  }

  if (file.fileDiff) {
    if (file.fileDiff.hunks.length === 0) {
      return { kind: "empty", reason: file.emptyReason };
    }
    return { kind: "diff", fileDiff: file.fileDiff };
  }

  const trimmed = file.patch?.trim();
  if (!trimmed) {
    return { kind: "empty", reason: file.emptyReason };
  }

  try {
    const parsedPatches = parsePatchFiles(file.patch ?? "", {
      cacheKeyPrefix: `diff-surface:${file.id}:${trimmed.length}`,
    });
    const parsedFiles = parsedPatches.flatMap((entry) => entry.files);
    if (parsedFiles.length === 0) {
      return { kind: "raw", text: file.patch ?? "" };
    }
    const matched =
      parsedFiles.find(
        (candidate) =>
          candidate.name === file.path ||
          (file.oldPath !== undefined && candidate.prevName === file.oldPath),
      ) ?? parsedFiles[0]!;
    if (matched.hunks.length === 0) {
      return { kind: "empty", reason: file.emptyReason };
    }
    return { kind: "diff", fileDiff: matched };
  } catch {
    return { kind: "raw", text: file.patch ?? "" };
  }
}
