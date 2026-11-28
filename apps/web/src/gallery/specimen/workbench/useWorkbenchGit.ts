import { useState } from "react";
import type {
  GitCommitSummary,
  GitWorkbenchProps,
} from "~/domains/git/workbench/gitWorkbenchTypes";
import type { DiffSurfaceFile } from "~/domains/git/diff-surface/diffSurfaceTypes";
import { pick } from "../i18n/localizedCopy";
import { BRANCH, commitHistory, PATCH_FILES } from "./workbenchData";
import type { SpecimenContext } from "../specimenData";

export function useWorkbenchGit({
  locale,
  appearance,
}: SpecimenContext): GitWorkbenchProps & { actionStatus: string } {
  const [stagedIds, setStaged] = useState<string[]>([PATCH_FILES[0]!.id]);
  const [remaining, setRemaining] = useState(PATCH_FILES);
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
  const history = [...localCommits.map((x) => x.commit), ...commitHistory(locale)]
    .filter((c) => !replaced.includes(c.hash) || demoBranches[c.hash] !== undefined)
    .map((c, i) => {
      const refs =
        i === 0
          ? [{ name: BRANCH, kind: "local" as const }]
          : (c.refs?.filter((ref) => ref.name !== BRANCH) ?? []);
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
  return {
    actionStatus,
    appearance,
    currentBranch: BRANCH,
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
      const files = payload.stageAll ? remaining : staged;
      if (!files.length || !payload.message.trim()) return;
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
        ? (localCommits.find((x) => x.commit.hash === oldHead.hash)?.files ?? PATCH_FILES)
        : [];
      const committedFiles = [
        ...new Map([...previousFiles, ...files].map((f) => [f.id, f])).values(),
      ];
      if (payload.amend) setReplaced((ids) => [...ids, oldHead.hash]);
      setLocalCommits((current) => [{ commit, files: committedFiles }, ...current]);
      setRemaining((current) => current.filter((f) => !files.includes(f)));
      setStaged([]);
      setMessage("");
      setAmend(false);
      setSelection(hash);
    },
    commits: branch ? history.filter((c) => reachable.has(c.hash)) : history,
    branches: [
      { name: BRANCH, kind: "local", isCurrent: true },
      { name: "main", kind: "local" },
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
          files: localCommits.find((x) => x.commit.hash === selected.hash)?.files ?? PATCH_FILES,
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
}
