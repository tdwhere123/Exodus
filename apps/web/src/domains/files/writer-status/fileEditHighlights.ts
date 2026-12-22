import { parseDiffFromFile } from "@pierre/diffs";

import { buildUnifiedTextPatch } from "~/ui/code/unifiedTextPatch";

export interface ActiveFileWriter {
  readonly kind: "bot" | "worker";
  readonly name: string;
  readonly model?: string | undefined;
  readonly portraitSrc?: string;
  readonly responsibleBotPortraitSrc?: string;
  readonly responsibleBotName?: string;
}

/** Guard against diffing huge files in the UI thread during live editing. */
const MAX_DIFF_HIGHLIGHT_CHARS = 512 * 1024;

export interface FileEditSummary {
  /** 1-based line numbers in `nextContents` that were added or modified. */
  readonly changedLines: ReadonlySet<number>;
  /** 1-based first changed line (or deletion anchor line) for smooth jump-to-change. */
  readonly firstChangedLine: number | null;
  readonly hunkCount: number;
  readonly addedLines: number;
  readonly removedLines: number;
  readonly previousContents: string;
  readonly nextContents: string;
}

export function computeFileEditSummary(
  relativePath: string,
  previousContents: string,
  nextContents: string,
): FileEditSummary | null {
  if (previousContents === nextContents) return null;
  if (
    previousContents.length > MAX_DIFF_HIGHLIGHT_CHARS ||
    nextContents.length > MAX_DIFF_HIGHLIGHT_CHARS
  ) {
    return null;
  }

  const normalizeForDiff = (source: string) => {
    const lf = source.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    return lf.length > 0 && !lf.endsWith("\n") ? `${lf}\n` : lf;
  };
  const normalizedPrev = normalizeForDiff(previousContents);
  const normalizedNext = normalizeForDiff(nextContents);
  if (normalizedPrev === normalizedNext) return null;

  const { hunks } = parseDiffFromFile(
    { name: relativePath, contents: normalizedPrev },
    { name: relativePath, contents: normalizedNext },
  );
  if (hunks.length === 0) return null;

  const changedLines = new Set<number>();
  let addedLines = 0;
  let removedLines = 0;
  let firstChangedLine: number | null = null;
  const maxLine = Math.max(1, normalizedNext.replace(/\n$/, "").split("\n").length);

  for (const hunk of hunks) {
    let additionLine = hunk.additionStart;
    for (const block of hunk.hunkContent) {
      if (block.type === "context") {
        additionLine += block.lines;
        continue;
      }
      removedLines += block.deletions;
      addedLines += block.additions;
      if (block.additions > 0) {
        for (let offset = 0; offset < block.additions; offset += 1) {
          const line = additionLine + offset;
          changedLines.add(line);
          if (firstChangedLine === null) firstChangedLine = line;
        }
        additionLine += block.additions;
      } else if (block.deletions > 0 && firstChangedLine === null) {
        firstChangedLine = Math.min(Math.max(1, additionLine), maxLine);
      }
    }
  }

  if (addedLines === 0 && removedLines === 0) return null;
  return {
    changedLines,
    firstChangedLine,
    hunkCount: hunks.length,
    addedLines,
    removedLines,
    previousContents,
    nextContents,
  };
}

export function buildFileEditSummaryPatch(relativePath: string, summary: FileEditSummary): string {
  return buildUnifiedTextPatch(relativePath, summary.previousContents, summary.nextContents);
}

export function countPatchStats(patch: string): {
  readonly added: number;
  readonly removed: number;
  readonly lineCount: number;
} {
  let added = 0;
  let removed = 0;
  const lines = patch.split("\n");
  for (const line of lines) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed, lineCount: lines.length };
}
