import { ProjectId } from "@exodus/contracts/protocol/identity";
import type { DiffSurfaceFile } from "~/domains/git/diff-surface/diffSurfaceTypes";
import type { GitCommitSummary } from "~/domains/git/workbench/gitWorkbenchTypes";
import type { Bilingual, SpecimenLocale } from "../i18n/localizedCopy";

const MERGE_FILE_PATH = "src/sync/mergeAnnotations.ts";

const WORKBENCH_PATCH = `diff --git a/src/sync/mergeAnnotations.ts b/src/sync/mergeAnnotations.ts
--- a/src/sync/mergeAnnotations.ts
+++ b/src/sync/mergeAnnotations.ts
@@ -1,7 +1,23 @@
 import type { Annotation } from "./annotation";
-import { latestWins } from "./latestWins";
+import { compareClocks } from "./vectorClock";
 
-export function mergeAnnotations(local: Annotation, remote: Annotation): Annotation {
-  // Last write wins: simple, but silently drops a concurrent edit.
-  return latestWins(local, remote);
+export interface MergeResult {
+  readonly merged: Annotation;
+  readonly conflict: boolean;
+}
+
+export function mergeAnnotations(
+  base: Annotation,
+  local: Annotation,
+  remote: Annotation,
+): MergeResult {
+  const order = compareClocks(local.clock, remote.clock);
+  if (order !== "concurrent") {
+    return { merged: order === "after" ? local : remote, conflict: false };
+  }
+  const sameText = local.text === remote.text;
+  return {
+    merged: sameText ? local : { ...base, pending: [local, remote] },
+    conflict: !sameText,
+  };
 }
diff --git a/src/sync/vectorClock.ts b/src/sync/vectorClock.ts
new file mode 100644
--- /dev/null
+++ b/src/sync/vectorClock.ts
@@ -0,0 +1,14 @@
+export type VectorClock = Readonly<Record<string, number>>;
+export type ClockOrder = "before" | "after" | "equal" | "concurrent";
+
+export function compareClocks(left: VectorClock, right: VectorClock): ClockOrder {
+  let ahead = false;
+  let behind = false;
+  for (const device of new Set([...Object.keys(left), ...Object.keys(right)])) {
+    const delta = (left[device] ?? 0) - (right[device] ?? 0);
+    if (delta > 0) ahead = true;
+    if (delta < 0) behind = true;
+  }
+  if (ahead && behind) return "concurrent";
+  return ahead ? "after" : behind ? "before" : "equal";
+}
`;

export const NOTES_DOC_PATH = "docs/sync-notes.md";

export const NOTES_DOC_MARKDOWN: Bilingual = {
  zh: `# 离线批注同步设计笔记

> 批注是**短而有意图的文字**。同步机制的第一原则是绝不静默丢字，把最终决定权留给人。

## 三条核心约束

1. **本地优先落盘**：每台设备先写入本地 SQLite，联网后再按增量交换变更。
2. **向量时钟定序**：通过 \`compareClocks(local, remote)\` 判断先后，仅在 \`concurrent\` 时标记冲突。
3. **三方合并 + 双版本兜底**：无歧义修改自动收敛；真正并发修改保留双版本交由用户挑选。

## 策略对比

| 策略 | 优点 | 代价 |
| --- | --- | --- |
| 最后写入胜出 | 实现最简单 | 静默覆盖离线改动 |
| 三方合并 | 保留双方改动 | 需要共同祖先基线 |
| 保留双版本 | 绝不丢字 | 需人工确认一次 |

## 下一步清单

- 补全 \`mergeAnnotations.ts\` 的并发边界测试
- 周末读《夜晚的潜水艇》，摘录段落同步归档`,
  en: `# Offline Annotation Sync Notes

> Annotations are **short, intentional text**. Never silently drop a sentence; always leave the final choice to the reader.

## Three Core Constraints

1. **Local-first writes**: every device writes to local SQLite first, exchanging deltas once online.
2. **Vector clock ordering**: \`compareClocks(local, remote)\` detects causality; only \`concurrent\` marks a conflict.
3. **Three-way merge + keep-both fallback**: clean edits converge automatically; true conflicts preserve both drafts.

## Strategy Comparison

| Strategy | Upside | Cost |
| --- | --- | --- |
| Last write wins | Simplest | Silently drops offline edits |
| Three-way merge | Keeps both edits | Needs a common ancestor |
| Keep both versions | Never loses text | One manual resolution step |

## Next Steps

- Finish concurrent edge-case tests in \`mergeAnnotations.ts\`
- Read *The Night Submarine* over the weekend and sync excerpts`,
};

const projectId = ProjectId.make("paper-reader");
export const WORKBENCH_RESOURCES = [
  { kind: "diff", projectId, scope: { kind: "working_tree" } },
  { kind: "git", projectId },
  { kind: "file", projectId, path: NOTES_DOC_PATH },
  { kind: "file", projectId, path: MERGE_FILE_PATH },
] as const;
export const TERMINAL = { kind: "terminal", terminalId: "reader-tests" } as const;
export const PREVIEW = { kind: "preview", sessionId: "reader-notes" } as const;
export const BRANCH = "feat/annotation-merge";
const CLOCK_PATH = "src/sync/vectorClock.ts";

const notePatch = `diff --git a/docs/sync-notes.md b/docs/sync-notes.md
--- a/docs/sync-notes.md
+++ b/docs/sync-notes.md
@@ -1,2 +1,4 @@
 # Offline annotation sync
-Prefer the latest timestamp.
+Keep both concurrent edits.
+Compare the vector clocks before replacing a local note.
+Ask the reader when neither clock dominates.
`;
const [mergePatch, clockPatch] = WORKBENCH_PATCH.split(/(?=diff --git)/u);
export const PATCH_FILES: readonly DiffSurfaceFile[] = [
  {
    id: MERGE_FILE_PATH,
    path: MERGE_FILE_PATH,
    status: "modified",
    patch: mergePatch,
    additions: 20,
    deletions: 4,
  },
  {
    id: CLOCK_PATH,
    path: CLOCK_PATH,
    status: "added",
    patch: clockPatch,
    additions: 14,
    deletions: 0,
  },
  {
    id: NOTES_DOC_PATH,
    path: NOTES_DOC_PATH,
    status: "modified",
    patch: notePatch,
    additions: 3,
    deletions: 1,
  },
];

const HISTORY = [
  ["a3f91c2", ["7be0d44"], "Handle concurrent annotations", "处理并发批注"],
  ["7be0d44", ["19c2a8e"], "Compare clocks before replacing notes", "替换笔记前比较向量时钟"],
  ["19c2a8e", ["e45d7b0", "f18a902"], "Merge offline reader fixes", "合并离线阅读修复"],
  ["f18a902", ["c501e22"], "Keep the glass rim aligned at narrow widths", "修复窄屏浮卡边缘错位"],
  ["e45d7b0", ["c501e22"], "Restore bookmarks across devices", "跨设备恢复书签"],
  ["c501e22", ["a8b2d04", "fac2810"], "Merge the sync journal", "合并同步日志"],
  ["fac2810", ["de7a220"], "Record a device cursor after each batch", "记录每批变更的设备游标"],
  ["a8b2d04", ["de7a220"], "Index the annotation timeline", "为批注时间线建立索引"],
  ["de7a220", ["dd072aa"], "Checkpoint pending writes", "保存待写入批注的检查点"],
  ["dd072aa", ["c067bd1"], "Deduplicate imported highlights", "合并重复导入的高亮"],
  ["c067bd1", ["ab21d87"], "Add a local reading shelf", "新增本地书架"],
  ["ab21d87", [], "Create the reader workspace", "建立阅读工作区"],
] as const;

export function commitHistory(locale: SpecimenLocale): GitCommitSummary[] {
  return HISTORY.map(([hash, parents, en, zh], i) => ({
    hash,
    shortHash: hash,
    parents,
    subject: locale === "zh" ? zh : en,
    body:
      locale === "zh"
        ? `- ${zh}。\n- 已补充对应的离线阅读用例。`
        : `- ${en}.\n- Cover the offline reading case.`,
    authorName: ["Mira", "Lin", "Ren"][i % 3]!,
    authorEmail: ["mira", "lin", "ren"][i % 3] + "@example.com",
    timestamp: new Date(Date.UTC(2026, 10, 28 - i, 9, 32)).toISOString(),
    isHead: i === 0,
    refs:
      i === 0
        ? [{ name: BRANCH, kind: "local" }]
        : i === 2
          ? [
              { name: "main", kind: "local" },
              { name: "origin/main", kind: "remote" },
            ]
          : i === 3
            ? [{ name: "fix/glass-seam", kind: "local" }]
            : i === 8
              ? [{ name: "v0.3", kind: "tag" }]
              : [],
  }));
}
