import { parseDiffFromFile } from "@pierre/diffs";

export function buildUnifiedTextPatch(
  relativePath: string,
  baseContents: string,
  nextContents: string,
): string {
  if (baseContents === nextContents) return "";

  const { hunks, deletionLines, additionLines } = parseDiffFromFile(
    { name: relativePath, contents: baseContents },
    { name: relativePath, contents: nextContents },
  );
  const filename = JSON.stringify(relativePath);
  const patch = [`--- ${filename}\n`, `+++ ${filename}\n`];
  const append = (prefix: string, lines: string[], start: number, count: number) => {
    for (const line of lines.slice(start, start + count)) {
      patch.push(`${prefix}${line}`);
      if (!line.endsWith("\n")) patch.push("\n\\ No newline at end of file\n");
    }
  };
  for (const hunk of hunks) {
    patch.push(
      `@@ -${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount} @@\n`,
    );
    for (const block of hunk.hunkContent) {
      if (block.type === "context") {
        append(" ", additionLines, block.additionLineIndex, block.lines);
      } else {
        append("-", deletionLines, block.deletionLineIndex, block.deletions);
        append("+", additionLines, block.additionLineIndex, block.additions);
      }
    }
  }
  return patch.join("");
}
