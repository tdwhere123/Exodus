import type { Bilingual } from "./specimenData";

export const MERGE_FILE_PATH = "src/sync/mergeAnnotations.ts";

export const WORKBENCH_PATCH = `diff --git a/src/sync/mergeAnnotations.ts b/src/sync/mergeAnnotations.ts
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

export const CHANGED_FILES = [
  { path: MERGE_FILE_PATH, kind: "modified", additions: 20, deletions: 4 },
  { path: "src/sync/vectorClock.ts", kind: "added", additions: 14, deletions: 0 },
  { path: "docs/sync-notes.md", kind: "modified", additions: 6, deletions: 1 },
];

export const CHANGED_TOTALS = { count: 3, additions: 40, deletions: 5 };

export interface GitFileRow {
  readonly path: string;
  readonly status: "M" | "A" | "U";
  readonly additions: number;
  readonly deletions: number;
}

export const STAGED_FILES: readonly GitFileRow[] = [
  { path: MERGE_FILE_PATH, status: "M", additions: 20, deletions: 4 },
  { path: "src/sync/vectorClock.ts", status: "A", additions: 14, deletions: 0 },
];

export const WORKING_FILES: readonly GitFileRow[] = [
  { path: "docs/sync-notes.md", status: "M", additions: 6, deletions: 1 },
  { path: "src/sync/annotation.ts", status: "M", additions: 3, deletions: 1 },
  { path: "test/sync/mergeAnnotations.test.ts", status: "U", additions: 42, deletions: 0 },
];

export const GIT_BRANCH = "feat/annotation-merge";

export interface CommitGraphNode {
  readonly hash: string;
  readonly subject: Bilingual;
  readonly age: Bilingual;
  readonly author: string;
  readonly lane: 0 | 1;
  readonly parentHashes: readonly string[];
  readonly unpushed: boolean;
  readonly refs?: readonly string[] | undefined;
  readonly stats: {
    readonly files: number;
    readonly additions: number;
    readonly deletions: number;
  };
}

export const RECENT_COMMITS: readonly CommitGraphNode[] = [
  {
    hash: "a3f91c2",
    subject: { zh: "同步：为批注引入向量时钟", en: "sync: add vector clocks to annotations" },
    age: { zh: "12 分钟前", en: "12m" },
    author: "Mira",
    lane: 0,
    parentHashes: ["7be0d44"],
    unpushed: true,
    refs: ["HEAD", "feat/annotation-merge"],
    stats: { files: 2, additions: 34, deletions: 4 },
  },
  {
    hash: "7be0d44",
    subject: { zh: "同步：抽出 compareClocks 判定", en: "sync: extract compareClocks order check" },
    age: { zh: "40 分钟前", en: "40m" },
    author: "Mira",
    lane: 0,
    parentHashes: ["19c2a8e"],
    unpushed: true,
    stats: { files: 2, additions: 28, deletions: 6 },
  },
  {
    hash: "19c2a8e",
    subject: {
      zh: "合并：并发批注测试并入主干",
      en: "merge: concurrent annotation tests into main",
    },
    age: { zh: "昨天", en: "1d" },
    author: "You",
    lane: 0,
    parentHashes: ["e45d7b0", "f18a902"],
    unpushed: false,
    refs: ["origin/main"],
    stats: { files: 3, additions: 54, deletions: 3 },
  },
  {
    hash: "f18a902",
    subject: { zh: "测试：补齐并发批注合并用例", en: "test: cover concurrent annotation merges" },
    age: { zh: "昨天", en: "1d" },
    author: "Ren",
    lane: 1,
    parentHashes: ["e45d7b0"],
    unpushed: false,
    stats: { files: 3, additions: 54, deletions: 0 },
  },
  {
    hash: "e45d7b0",
    subject: { zh: "阅读：书签跨设备恢复", en: "reading: restore bookmarks across devices" },
    age: { zh: "2 天前", en: "2d" },
    author: "You",
    lane: 0,
    parentHashes: ["0c8f316"],
    unpushed: false,
    stats: { files: 4, additions: 61, deletions: 12 },
  },
  {
    hash: "0c8f316",
    subject: { zh: "界面：批注侧栏留白调整", en: "ui: loosen annotation sidebar spacing" },
    age: { zh: "3 天前", en: "3d" },
    author: "You",
    lane: 0,
    parentHashes: [],
    unpushed: false,
    stats: { files: 2, additions: 14, deletions: 9 },
  },
];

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

export const WORKBENCH_COPY = {
  diffTab: { zh: "Diff", en: "Diff" },
  gitTab: { zh: "Git", en: "Git" },
  fileTab: { zh: "mergeAnnotations.ts", en: "mergeAnnotations.ts" },
  previewTab: { zh: "阅读笔记", en: "Reading notes" },
  workingChanges: { zh: "工作区变更", en: "Working changes" },
  staged: { zh: "已暂存", en: "Staged" },
  unstaged: { zh: "未暂存", en: "Unstaged" },
  branchAndCommits: { zh: "分支与近期提交", en: "Branch and recent commits" },
  unpushed: { zh: "2 个提交未推送", en: "2 commits not pushed" },
  commitPlaceholder: { zh: "提交说明", en: "Commit message" },
  commitDraft: {
    zh: "同步：批注合并改为三方合并",
    en: "sync: merge annotations with a three-way merge",
  },
  commit: { zh: "提交", en: "Commit" },
  writerLock: {
    zh: "Mira 正在写入此文件 · 已切换为只读",
    en: "Mira is writing this file · switched to read-only",
  },
  unlock: { zh: "解锁强编", en: "Edit anyway" },
  stopRun: { zh: "停止执行", en: "Stop run" },
  diskChanged: { zh: "磁盘上的文件已被外部修改", en: "The file changed on disk" },
  keepMine: { zh: "保留我的", en: "Keep mine" },
  reloadDisk: { zh: "重载磁盘", en: "Reload from disk" },
  compareDiff: { zh: "对比 Diff", en: "Compare diff" },
  focusMode: { zh: "专注模式", en: "Focus mode" },
  exitFocus: { zh: "退出专注", en: "Exit focus" },
  keptMine: { zh: "已保留你的版本", en: "Kept your version" },
  reloaded: { zh: "已重载磁盘版本", en: "Reloaded from disk" },
  notesBody: {
    zh: "## 阅读笔记\n\n- 《夜晚的潜水艇》：第一篇适合睡前读。\n- 记下打动你的句子，周日回顾。",
    en: "## Reading notes\n\n- *The Night Submarine*: the first story suits bedtime.\n- Keep the sentences that move you for Sunday's recap.",
  },
} satisfies Record<string, Bilingual>;

/** The merged file as it reads after the staged change, for the read-only file tab. */
export const MERGE_FILE_LINES: readonly string[] = WORKBENCH_PATCH.split("\n")
  .slice(4, 31)
  .filter((line) => !line.startsWith("-"))
  .map((line) => line.slice(1));
