import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { turnDiffSections } from "@exodus/client-runtime/execution";
import type {
  ReviewDiffChangeType,
  ReviewDiffFileStat,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewSource,
  ThreadTurnDiff,
  VcsStatusResult,
} from "@exodus/contracts/workspace";

import type { DiffSurfaceFile, DiffSurfaceFileStatus } from "../diff-surface/diffSurfaceTypes";
import type { GitChangeFile } from "../workbench/gitWorkbenchTypes";

const DIFF_FILE_HEADER_PATTERN = /^diff --git /m;
export type TurnDiffSnapshot = typeof ThreadTurnDiff.Type;

function mapReviewChangeType(
  changeType: ReviewDiffChangeType | undefined,
  fileDiff?: FileDiffMetadata,
): DiffSurfaceFileStatus {
  if (changeType === "new") return "added";
  if (changeType === "deleted") return "deleted";
  if (changeType === "rename-pure" || changeType === "rename-changed") return "renamed";
  if (changeType === "change") return "modified";
  if (fileDiff?.type === "new") return "added";
  if (fileDiff?.type === "deleted") return "deleted";
  if (fileDiff?.type === "rename-pure" || fileDiff?.type === "rename-changed") return "renamed";
  return "modified";
}

function countDiffMetadataLines(fileDiff: FileDiffMetadata): {
  readonly additions: number;
  readonly deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const hunk of fileDiff.hunks) {
    additions += hunk.additionCount;
    deletions += hunk.deletionCount;
  }
  return { additions, deletions };
}

/** Splits a raw multi-file git diff string into per-file diff patches keyed by new path. */
export function splitRawDiffByFile(rawDiff: string): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  if (rawDiff.trim().length === 0) return result;

  const chunks = rawDiff.split(DIFF_FILE_HEADER_PATTERN);
  for (const chunk of chunks) {
    if (chunk.trim().length === 0) continue;
    const section = `diff --git ${chunk}`;
    const parsed = parsePatchFiles(section, { cacheKeyPrefix: "git-split" }).flatMap(
      (entry) => entry.files,
    );
    const primary = parsed[0];
    if (primary && !result.has(primary.name)) {
      result.set(primary.name, section);
    }
  }
  return result;
}

function buildDiffFilesFromPatchAndStats(input: {
  readonly rawDiff: string;
  readonly stats?: ReadonlyArray<ReviewDiffFileStat> | undefined;
  readonly cacheKeyPrefix: string;
  readonly idPrefix: string;
  readonly truncated: boolean;
  readonly patchesDeferred?: boolean | undefined;
  readonly omittedPatchLabel?: string | undefined;
}): readonly DiffSurfaceFile[] {
  const statsByPath = new Map<string, ReviewDiffFileStat>();
  for (const stat of input.stats ?? []) {
    statsByPath.set(stat.path, stat);
  }

  const patchByPath = splitRawDiffByFile(input.rawDiff);
  const parsedFiles =
    input.rawDiff.trim().length > 0
      ? parsePatchFiles(input.rawDiff, { cacheKeyPrefix: input.cacheKeyPrefix }).flatMap(
          (entry) => entry.files,
        )
      : [];

  const parsedByPath = new Map<string, FileDiffMetadata>();
  for (const fileDiff of parsedFiles) {
    parsedByPath.set(fileDiff.name, fileDiff);
  }

  const orderedPaths: string[] = [];
  const seen = new Set<string>();
  for (const stat of input.stats ?? []) {
    if (!seen.has(stat.path)) {
      seen.add(stat.path);
      orderedPaths.push(stat.path);
    }
  }
  for (const fileDiff of parsedFiles) {
    if (!seen.has(fileDiff.name)) {
      seen.add(fileDiff.name);
      orderedPaths.push(fileDiff.name);
    }
  }

  return orderedPaths.map((filePath) => {
    const stat = statsByPath.get(filePath);
    const fileDiff = parsedByPath.get(filePath);
    const counts = fileDiff ? countDiffMetadataLines(fileDiff) : null;
    const patch = patchByPath.get(filePath);
    const additions = stat?.additions ?? counts?.additions ?? 0;
    const deletions = stat?.deletions ?? counts?.deletions ?? 0;
    const oldPath = stat?.previousPath ?? fileDiff?.prevName ?? undefined;
    const hasRenderableContent =
      fileDiff !== undefined || (patch !== undefined && patch.length > 0);
    const emptyReason =
      !hasRenderableContent && (input.patchesDeferred || input.truncated)
        ? input.omittedPatchLabel
        : undefined;

    return {
      id: `${input.idPrefix}:${filePath}`,
      path: filePath,
      ...(oldPath ? { oldPath } : {}),
      status: mapReviewChangeType(stat?.changeType, fileDiff),
      additions,
      deletions,
      ...(fileDiff ? { fileDiff } : {}),
      ...(patch ? { patch } : {}),
      ...(emptyReason ? { emptyReason } : {}),
    };
  });
}

/** Converts a ReviewDiffPreviewSource into DiffSurfaceFile entries. */
export function mapReviewSourceToDiffFiles(
  source: ReviewDiffPreviewSource | null | undefined,
  options?: {
    readonly idPrefix?: string | undefined;
    readonly omittedPatchLabel?: string | undefined;
  },
): readonly DiffSurfaceFile[] {
  if (!source) return [];
  return buildDiffFilesFromPatchAndStats({
    rawDiff: source.diff,
    stats: source.files,
    cacheKeyPrefix: `${source.id}:${source.diffHash}`,
    idPrefix: options?.idPrefix ?? source.id,
    truncated: source.truncated,
    patchesDeferred: source.patchesDeferred,
    omittedPatchLabel: options?.omittedPatchLabel,
  });
}

type WorkingTreeFilePreviewInput = ReviewDiffPreviewInput & {
  readonly file: NonNullable<ReviewDiffPreviewInput["file"]> & {
    readonly comparison: "head-index" | "index-worktree";
  };
};

export function workingTreeFilePreviewInput(
  cwd: string,
  file: GitChangeFile | null,
): WorkingTreeFilePreviewInput | null {
  if (!file || file.status === "untracked") return null;
  const comparison =
    file.section === "staged"
      ? "head-index"
      : file.section === "unstaged"
        ? "index-worktree"
        : null;
  return comparison === null
    ? null
    : {
        cwd,
        sourceKind: "working-tree",
        file: {
          path: file.path,
          previousPath: file.oldPath ?? null,
          sourceKind: "working-tree",
          comparison,
        },
      };
}

export function resolveWorkingTreeFilePreview(
  request: WorkingTreeFilePreviewInput,
  source: ReviewDiffPreviewSource | null,
  omittedPatchLabel: string,
): DiffSurfaceFile | "empty" | "unavailable" {
  // Older Hosts can ignore an unknown field and return the combined HEAD → worktree patch.
  if (source?.kind !== "working-tree" || source.comparison !== request.file.comparison) {
    return "unavailable";
  }
  const files = mapReviewSourceToDiffFiles(source, { omittedPatchLabel });
  if (files.length === 0 && !source.truncated && !source.patchesDeferred) return "empty";
  const file = files[0];
  return files.length === 1 && file?.path === request.file.path ? file : "unavailable";
}

/** Maps a ThreadTurnDiff (including multi-repo turn diffs) into DiffSurfaceFile entries. */
export function mapTurnDiffToDiffFiles(
  turnDiff: TurnDiffSnapshot | null | undefined,
  rootName: string,
): readonly DiffSurfaceFile[] {
  if (!turnDiff) return [];
  const sections = turnDiffSections(turnDiff, rootName);
  const files: DiffSurfaceFile[] = [];
  for (const section of sections) {
    const sectionFiles = buildDiffFilesFromPatchAndStats({
      rawDiff: section.diff,
      cacheKeyPrefix: `turn:${turnDiff.threadId}:${turnDiff.fromTurnCount}:${turnDiff.toTurnCount}:${section.key}`,
      idPrefix: section.key,
      truncated: false,
    });
    // Keep sibling repositories' identically named files distinct in both the rail and references.
    for (const file of sectionFiles) {
      files.push(
        section.relativePath
          ? {
              ...file,
              path: `${section.relativePath}/${file.path}`,
              ...(file.oldPath ? { oldPath: `${section.relativePath}/${file.oldPath}` } : {}),
            }
          : file,
      );
    }
  }
  return files;
}

export interface WorkingTreeChangesPartition {
  readonly conflicts: readonly GitChangeFile[];
  readonly staged: readonly GitChangeFile[];
  readonly unstaged: readonly GitChangeFile[];
  readonly allPaths: readonly string[];
}

function mapWorkingTreeFileStatus(
  status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted" | undefined,
  untracked: boolean | undefined,
  fallback: DiffSurfaceFileStatus,
): DiffSurfaceFileStatus {
  if (untracked === true || status === "untracked") return "untracked";
  if (status === "added") return "added";
  if (status === "deleted") return "deleted";
  if (status === "renamed") return "renamed";
  if (status === "modified" || status === "conflicted") return "modified";
  return fallback;
}

interface WorkingTreeRowMeta {
  readonly staged?: boolean | undefined;
  readonly unstaged?: boolean | undefined;
  readonly untracked?: boolean | undefined;
  readonly stateDigest?: string | undefined;
}

function workingTreeIndexRow(
  file: DiffSurfaceFile,
  section: "staged" | "unstaged",
  meta: WorkingTreeRowMeta,
): GitChangeFile {
  const id = `${section}:${file.path}`;
  const stateFields: WorkingTreeRowMeta = {
    ...(meta.staged !== undefined ? { staged: meta.staged } : {}),
    ...(meta.unstaged !== undefined ? { unstaged: meta.unstaged } : {}),
    ...(meta.untracked !== undefined ? { untracked: meta.untracked } : {}),
    ...(meta.stateDigest !== undefined ? { stateDigest: meta.stateDigest } : {}),
  };
  if (file.status === "untracked") return { ...file, id, section, ...stateFields };

  // Aggregate patch/line counts describe neither side of the index. Only an on-demand
  // scoped preview may supply those details for a tracked row.
  return {
    id,
    section,
    path: file.path,
    oldPath: file.oldPath,
    status: file.status,
    additions: 0,
    deletions: 0,
    ...stateFields,
  };
}

/** Partitions dirty working-tree files into conflicts, staged, and unstaged GitChangeFile groups. */
export function partitionWorkingTreeChanges(input: {
  readonly status: VcsStatusResult | null | undefined;
  readonly workingTreeSource: ReviewDiffPreviewSource | null | undefined;
  readonly stagedPaths?: ReadonlySet<string> | undefined;
  readonly conflictPaths?: ReadonlySet<string> | undefined;
  readonly omittedPatchLabel?: string | undefined;
}): WorkingTreeChangesPartition {
  const diffFiles = mapReviewSourceToDiffFiles(input.workingTreeSource, {
    idPrefix: "wt",
    omittedPatchLabel: input.omittedPatchLabel,
  });
  const byPath = new Map<string, DiffSurfaceFile>();
  for (const file of diffFiles) {
    byPath.set(file.path, file);
  }

  const statusByPath = new Map<string, VcsStatusResult["workingTree"]["files"][number]>();
  for (const statusFile of input.status?.workingTree.files ?? []) {
    statusByPath.set(statusFile.path, statusFile);
    const existing = byPath.get(statusFile.path);
    const resolvedStatus = mapWorkingTreeFileStatus(
      statusFile.status,
      statusFile.untracked,
      existing?.status ?? "modified",
    );
    if (!existing) {
      byPath.set(statusFile.path, {
        id: `wt:${statusFile.path}`,
        path: statusFile.path,
        ...(statusFile.oldPath ? { oldPath: statusFile.oldPath } : {}),
        status: resolvedStatus,
        additions: statusFile.insertions,
        deletions: statusFile.deletions,
      });
    } else if (resolvedStatus !== existing.status || (statusFile.oldPath && !existing.oldPath)) {
      byPath.set(statusFile.path, {
        ...existing,
        status: resolvedStatus,
        ...(statusFile.oldPath && !existing.oldPath ? { oldPath: statusFile.oldPath } : {}),
      });
    }
  }

  const conflicts: GitChangeFile[] = [];
  const staged: GitChangeFile[] = [];
  const unstaged: GitChangeFile[] = [];
  const allPaths: string[] = [];

  for (const file of byPath.values()) {
    allPaths.push(file.path);
    const statusFile = statusByPath.get(file.path);
    const isConflicted =
      statusFile?.conflicted === true ||
      statusFile?.status === "conflicted" ||
      input.conflictPaths?.has(file.path) === true;

    if (isConflicted) {
      conflicts.push({
        ...file,
        id: `conflict:${file.path}`,
        section: "conflicts",
        ...(statusFile?.stateDigest !== undefined ? { stateDigest: statusFile.stateDigest } : {}),
      });
      continue;
    }

    const hasExplicitIndexFlags =
      statusFile !== undefined &&
      (statusFile.staged !== undefined ||
        statusFile.unstaged !== undefined ||
        statusFile.untracked !== undefined ||
        statusFile.conflicted !== undefined);

    if (hasExplicitIndexFlags) {
      const isStaged = statusFile.staged === true;
      const isUnstaged = statusFile.unstaged === true || statusFile.untracked === true || !isStaged;
      const meta: WorkingTreeRowMeta = {
        staged: isStaged,
        unstaged: isUnstaged,
        untracked: statusFile.untracked === true,
        ...(statusFile.stateDigest !== undefined ? { stateDigest: statusFile.stateDigest } : {}),
      };

      if (isStaged) {
        staged.push(workingTreeIndexRow(file, "staged", meta));
      }
      if (isUnstaged) {
        unstaged.push(workingTreeIndexRow(file, "unstaged", meta));
      }
      continue;
    }

    if (input.stagedPaths?.has(file.path)) {
      staged.push(
        workingTreeIndexRow(file, "staged", {
          staged: true,
          unstaged: false,
          untracked: false,
          ...(statusFile?.stateDigest !== undefined ? { stateDigest: statusFile.stateDigest } : {}),
        }),
      );
    } else {
      unstaged.push(
        workingTreeIndexRow(file, "unstaged", {
          staged: false,
          unstaged: true,
          untracked: file.status === "untracked",
          ...(statusFile?.stateDigest !== undefined ? { stateDigest: statusFile.stateDigest } : {}),
        }),
      );
    }
  }

  return { conflicts, staged, unstaged, allPaths };
}
