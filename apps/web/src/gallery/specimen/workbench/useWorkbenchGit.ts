import { useState } from "react";
import type {
  GitCommitSummary,
  GitWorkbenchProps,
} from "~/domains/git/workbench/gitWorkbenchTypes";
import type { DiffSurfaceFile } from "~/domains/git/diff-surface/diffSurfaceTypes";
import { createSpecimenFileDisk } from "./specimenFileDisk";
import { pick } from "../i18n/localizedCopy";
import { commitHistory } from "./workbenchData";
import { copyFiles, workspaceCopies, type CopyId } from "./workspaceCopies";
import type { SpecimenLocale } from "../i18n/localizedCopy";

interface FileDraft {
  aiEditing: boolean;
  unlocked: boolean;
  conflict: boolean;
  contents: string | null;
}

function useCopyGit(locale: SpecimenLocale, appearance: "light" | "dark", id: CopyId) {
  const [disk] = useState(createSpecimenFileDisk);
  const [fileDraft, setFileDraft] = useState<FileDraft>({
    aiEditing: true,
    unlocked: false,
    conflict: false,
    contents: null,
  });
  const files = copyFiles[id],
    branchName = id === "main" ? "main" : id === "sort" ? "feat/sort-fix" : "docs/notes";
  const [stagedIds, setStaged] = useState<string[]>([files[0]!.id]);
  const [remaining, setRemaining] = useState<readonly DiffSurfaceFile[]>(files);
  const [localCommits, setLocalCommits] = useState<
    { commit: GitCommitSummary; files: readonly DiffSurfaceFile[] }[]
  >([]);
  const [replaced, setReplaced] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [selection, setSelection] = useState<string | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const [demoBranches, setDemoBranches] = useState<Record<string, string>>({});
  const [actionStatus, setActionStatus] = useState("");
  const baseHistory = commitHistory(locale);
  if (id !== "main")
    baseHistory.unshift({
      ...baseHistory[0]!,
      hash: id === "sort" ? "da9f124" : "bde019f",
      shortHash: id === "sort" ? "da9f124" : "bde019f",
      parents: [baseHistory[0]!.hash],
      subject:
        id === "sort"
          ? pick({ zh: "固定置顶联系人的顺序", en: "Stabilize pinned contact order" }, locale)
          : pick({ zh: "补全评审笔记", en: "Complete review notes" }, locale),
    });
  const history = [...localCommits.map((x) => x.commit), ...baseHistory]
    .filter((c) => !replaced.includes(c.hash) || demoBranches[c.hash] !== undefined)
    .map((c, i) => {
      const refs =
        i === 0
          ? [{ name: branchName, kind: "local" as const }]
          : (c.refs?.filter((ref) => ref.name !== branchName) ?? []);
      const demoBranch = demoBranches[c.hash];
      if (demoBranch) refs.push({ name: demoBranch, kind: "local" });
      return { ...c, isHead: i === 0, refs };
    });
  const selected = history.find((c) => c.hash === selection);
  const staged = remaining.filter((f) => stagedIds.includes(f.id));
  const unstaged = remaining.filter((f) => !stagedIds.includes(f.id));
  const reachable = new Set<string>();
  if (branch) {
    const head = history.find((c) => c.refs?.some((ref) => ref.name === branch));
    if (head) reachable.add(head.hash);
    for (const c of history) if (reachable.has(c.hash)) for (const p of c.parents) reachable.add(p);
  }
  const api: GitWorkbenchProps & {
    actionStatus: string;
    mergeFiles: (incoming: readonly DiffSurfaceFile[]) => void;
    mergeableFiles: readonly DiffSurfaceFile[];
  } = {
    mergeableFiles: [...localCommits.toReversed().flatMap((c) => c.files), ...remaining],
    mergeFiles: (incoming: readonly DiffSurfaceFile[]) =>
      setRemaining((current) => [
        ...new Map([...current, ...incoming].map((f) => [f.id, f])).values(),
      ]),
    actionStatus,
    appearance,
    currentBranch: branchName,
    staged,
    unstaged,
    commitMessage: message,
    onCommitMessageChange: setMessage,
    amend,
    onAmendChange: setAmend,
    onStageFile: (f) => setStaged((ids) => [...ids, f.id]),
    onUnstageFile: (f) => setStaged((ids) => ids.filter((id) => id !== f.id)),
    onStageAll: () => setStaged(remaining.map((f) => f.id)),
    onUnstageAll: () => setStaged([]),
    onDiscardFile: (f) => setRemaining((files) => files.filter((item) => item.id !== f.id)),
    onCommit: (payload) => {
      const submitted = payload.stageAll ? remaining : staged;
      if (!submitted.length || !payload.message.trim()) return;
      const oldHead = history[0]!;
      const hash = (0xc000000 + localCommits.length).toString(16);
      const [subject, ...body] = payload.message.trim().split("\n");
      const commit: GitCommitSummary = {
        hash,
        shortHash: hash.slice(0, 7),
        subject: subject!,
        body: body.join("\n").trim(),
        parents: payload.amend ? oldHead.parents : [oldHead.hash],
        authorName: "Lin",
        authorEmail: "lin@example.com",
        timestamp: new Date().toISOString(),
      };
      const previousFiles = payload.amend
        ? (localCommits.find((x) => x.commit.hash === oldHead.hash)?.files ?? files)
        : [];
      const committedFiles = [
        ...new Map([...previousFiles, ...submitted].map((f) => [f.id, f])).values(),
      ];
      if (payload.amend) setReplaced((ids) => [...ids, oldHead.hash]);
      setLocalCommits((current) => [{ commit, files: committedFiles }, ...current]);
      setRemaining((current) => current.filter((f) => !submitted.includes(f)));
      setStaged([]);
      setMessage("");
      setAmend(false);
      setSelection(hash);
    },
    commits: branch ? history.filter((c) => reachable.has(c.hash)) : history,
    branches: [
      { name: branchName, kind: "local", isCurrent: true },
      ...(id === "main" ? [] : [{ name: "main", kind: "local" as const }]),
      { name: "fix/glass-seam", kind: "local" },
      { name: "origin/main", kind: "remote" },
      ...Object.values(demoBranches).map((name) => ({ name, kind: "local" as const })),
    ],
    selectedBranchFilter: branch,
    onSelectBranchFilter: setBranch,
    selectedCommitHash: selection,
    onSelectCommit: setSelection,
    onCreateBranch: ({ hash, shortHash }) => {
      const name = `demo/${shortHash}`;
      setDemoBranches((current) => ({ ...current, [hash]: name }));
      setActionStatus(
        pick({ zh: `已创建演示分支 ${name}`, en: `Created demo branch ${name}` }, locale),
      );
    },
    onCherryPick: ({ shortHash }) =>
      setActionStatus(
        pick({ zh: `演示拣选 ${shortHash}`, en: `Demo cherry-pick ${shortHash}` }, locale),
      ),
    onCheckoutCommit: ({ shortHash }) =>
      setActionStatus(
        pick({ zh: `演示检出 ${shortHash}`, en: `Demo checkout ${shortHash}` }, locale),
      ),
    commitDetail: selected
      ? {
          commit: selected,
          files: localCommits.find((x) => x.commit.hash === selected.hash)?.files ?? files,
        }
      : null,
    onRefresh: () => {
      setRefreshing(true);
      requestAnimationFrame(() => setRefreshing(false));
    },
    isRefreshing: refreshing,
    onCopyPath: (f) => {
      void navigator.clipboard.writeText(f.path);
    },
    onCopySha: (c) => {
      void navigator.clipboard.writeText(c.hash);
    },
  };
  return {
    ...api,
    fileDraft,
    disk,
    updateFileDraft: (patch: Partial<FileDraft>) => setFileDraft((prev) => ({ ...prev, ...patch })),
  };
}

export function useWorkbenchGit(locale: SpecimenLocale, appearance: "light" | "dark") {
  const [id, setId] = useState<CopyId>("main");
  const [removed, setRemoved] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const main = useCopyGit(locale, appearance, "main"),
    sort = useCopyGit(locale, appearance, "sort"),
    notes = useCopyGit(locale, appearance, "notes");
  const copies = { main, sort, notes };
  const current = copies[id];
  const available = workspaceCopies(locale)
    .filter((c) => !removed.includes(c.id))
    .map((c) => {
      const state = copies[c.id as CopyId];
      return {
        ...c,
        changedFilesCount: (state.staged?.length ?? 0) + (state.unstaged?.length ?? 0),
      };
    });
  const select = (key: string) => {
    if (available.some((c) => c.id === key)) {
      setId(key as CopyId);
      setNotice("");
    }
  };
  function finish(key: string, merge: boolean) {
    if (key === "main" || !available.some((c) => c.id === key)) return;
    const source = copies[key as CopyId];
    if (merge) main.mergeFiles(source.mergeableFiles);
    setRemoved((prev) => [...prev, key]);
    setId("main");
    setNotice(
      merge
        ? pick({ zh: "改动已合并到主工作区", en: "Changes merged into main" }, locale)
        : pick({ zh: "已清理独立副本", en: "Isolated copy removed" }, locale),
    );
  }
  return {
    ...current,
    actionStatus: notice || current.actionStatus,
    workspaceCopies: available,
    activeWorkspaceCopyId: id,
    onSelectWorkspaceCopy: select,
    onMergeWorkspaceCopy: (key: string) => finish(key, true),
    onCleanupWorkspaceCopy: (key: string) => finish(key, false),
  };
}
