import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";

import { WorkspaceEntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";
import { DiffStatLabel } from "~/domains/git/core/diff/DiffStatLabel";
import { ArrowClockwise, ArrowUp, CaretDown, Check, GitBranch, Minus, Plus } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import { pick, type SpecimenContext } from "../specimenData";
import {
  type CommitGraphNode,
  GIT_BRANCH,
  type GitFileRow,
  RECENT_COMMITS,
  STAGED_FILES,
  WORKBENCH_COPY,
  WORKING_FILES,
} from "../workbenchData";

const ROW_HEIGHT = 36;
const LANE_X = [12, 26] as const;
const CORNER_R = 8;
const LIST_SPRING = { type: "spring", duration: 0.22, bounce: 0 } as const;

function buildRailEdgePath(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 === x2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const r = Math.min(CORNER_R, Math.abs(x2 - x1), Math.abs(y2 - y1) / 2);
  if (x2 > x1) {
    // Merge-in rail: horizontal exit from main trunk with a crisp rounded turn into the side lane.
    return `M ${x1} ${y1} L ${x2 - r} ${y1} Q ${x2} ${y1} ${x2} ${y1 + r} L ${x2} ${y2}`;
  }
  // Fork-out rail: vertical drop down the side lane with a crisp rounded turn back into main trunk.
  return `M ${x1} ${y1} L ${x1} ${y2 - r} Q ${x1} ${y2} ${x1 - r} ${y2} L ${x2} ${y2}`;
}

function CommitGraphRail({
  commits,
  selectedHash,
  onSelect,
  locale,
}: {
  readonly commits: readonly CommitGraphNode[];
  readonly selectedHash: string | null;
  readonly onSelect: (hash: string) => void;
  readonly locale: SpecimenContext["locale"];
}) {
  const indexByHash = new Map(commits.map((commit, index) => [commit.hash, index]));
  const totalHeight = commits.length * ROW_HEIGHT;
  const edges: { readonly id: string; readonly d: string; readonly accent: boolean }[] = [];

  for (const [index, commit] of commits.entries()) {
    const x1 = LANE_X[commit.lane];
    const y1 = index * ROW_HEIGHT + ROW_HEIGHT / 2;
    for (const parentHash of commit.parentHashes) {
      const parentIndex = indexByHash.get(parentHash);
      if (parentIndex === undefined) continue;
      const parent = commits[parentIndex]!;
      const x2 = LANE_X[parent.lane];
      const y2 = parentIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
      edges.push({
        id: `${commit.hash}->${parentHash}`,
        d: buildRailEdgePath(x1, y1, x2, y2),
        accent: commit.lane === 1 || parent.lane === 1 || commit.unpushed,
      });
    }
  }

  const selectedCommit = commits.find((commit) => commit.hash === selectedHash) ?? null;

  return (
    <div data-sp="git-graph-wrap">
      <div data-sp="git-graph" style={{ minHeight: totalHeight }}>
        <svg
          aria-hidden
          data-sp="git-graph-svg"
          width={38}
          height={totalHeight}
          viewBox={`0 0 38 ${totalHeight}`}
        >
          {edges.map((edge) => (
            <path key={edge.id} d={edge.d} data-accent={edge.accent || undefined} />
          ))}
          {commits.map((commit, index) => {
            const cx = LANE_X[commit.lane];
            const cy = index * ROW_HEIGHT + ROW_HEIGHT / 2;
            return (
              <circle
                key={commit.hash}
                cx={cx}
                cy={cy}
                r={commit.unpushed ? 4 : 3.5}
                data-unpushed={commit.unpushed || undefined}
                data-lane={commit.lane}
                data-selected={commit.hash === selectedHash || undefined}
              />
            );
          })}
        </svg>
        <ol data-sp="git-graph-list">
          {commits.map((commit) => {
            const selected = commit.hash === selectedHash;
            return (
              <li key={commit.hash} data-selected={selected || undefined}>
                <button
                  type="button"
                  data-sp="git-commit-row-btn"
                  data-unpushed={commit.unpushed || undefined}
                  aria-pressed={selected}
                  onClick={() => onSelect(commit.hash)}
                >
                  <span data-sp="git-commit-main">
                    <span data-sp="git-commit-top">
                      {commit.refs?.map((refName) => (
                        <span
                          key={refName}
                          data-sp="git-ref-badge"
                          data-head={refName === "HEAD" || refName === GIT_BRANCH || undefined}
                        >
                          {refName}
                        </span>
                      ))}
                      <span data-sp="git-subject">{pick(commit.subject, locale)}</span>
                    </span>
                  </span>
                  <code data-sp="git-sha">{commit.hash}</code>
                  <span data-sp="git-age">{pick(commit.age, locale)}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      <AnimatePresence mode="wait" initial={false}>
        {selectedCommit ? (
          <motion.div
            key={selectedCommit.hash}
            data-sp="git-commit-detail"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 2 }}
            transition={{ duration: 0.15, ease: [0.22, 0.61, 0.36, 1] }}
          >
            <code data-sp="git-sha">{selectedCommit.hash}</code>
            <span>{selectedCommit.author}</span>
            <span>·</span>
            <span>
              {selectedCommit.stats.files} {pick({ zh: "个文件", en: "files" }, locale)}
            </span>
            <span data-sp="composer-spacer" />
            <DiffStatLabel
              additions={selectedCommit.stats.additions}
              deletions={selectedCommit.stats.deletions}
              layout="inline"
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function StageFileGroup({
  title,
  files,
  actionLabel,
  actionKind,
  appearance,
  onToggleFile,
  onToggleAll,
  onOpenFile,
}: {
  readonly title: string;
  readonly files: readonly GitFileRow[];
  readonly actionLabel: string;
  readonly actionKind: "stage" | "unstage";
  readonly appearance: SpecimenContext["appearance"];
  readonly onToggleFile: (path: string) => void;
  readonly onToggleAll: () => void;
  readonly onOpenFile?: ((path: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(true);
  const ActionIcon = actionKind === "stage" ? Plus : Minus;
  return (
    <section data-sp="git-section">
      <div data-sp="git-section-head">
        <button
          type="button"
          data-sp="git-section-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <CaretDown aria-hidden size={11} data-rotated={!open || undefined} />
          <span>{title}</span>
          <span data-sp="git-count">{files.length}</span>
        </button>
        {files.length > 0 ? (
          <button
            type="button"
            data-sp="git-section-action"
            aria-label={actionLabel}
            onClick={onToggleAll}
          >
            <ActionIcon aria-hidden size={12} weight="bold" />
          </button>
        ) : null}
      </div>
      {open ? (
        <ul data-sp="git-file-list">
          {files.map((file) => {
            const slash = file.path.lastIndexOf("/");
            return (
              <motion.li
                key={file.path}
                layout
                transition={LIST_SPRING}
                data-sp="git-row"
                onClick={() => onOpenFile?.(file.path)}
              >
                <WorkspaceEntryIcon path={file.path} theme={appearance} />
                <span data-sp="git-name">{file.path.slice(slash + 1)}</span>
                <span data-sp="git-dir">{file.path.slice(0, slash)}</span>
                <span data-sp="git-status-badge" data-status={file.status}>
                  {file.status}
                </span>
                <DiffStatLabel additions={file.additions} deletions={file.deletions} />
                <button
                  type="button"
                  data-sp="git-row-action"
                  aria-label={`${actionLabel} ${file.path}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleFile(file.path);
                  }}
                >
                  <ActionIcon aria-hidden size={12} weight="bold" />
                </button>
              </motion.li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

export function SpecimenGitTab({
  context,
  onOpenFile,
}: {
  readonly context: SpecimenContext;
  readonly onOpenFile?: ((path: string) => void) | undefined;
}) {
  const { appearance, locale } = context;
  const [staged, setStaged] = useState<readonly GitFileRow[]>(STAGED_FILES);
  const [unstaged, setUnstaged] = useState<readonly GitFileRow[]>(WORKING_FILES);
  const [commits, setCommits] = useState<readonly CommitGraphNode[]>(RECENT_COMMITS);
  const [message, setMessage] = useState(() => pick(WORKBENCH_COPY.commitDraft, locale));
  const [amend, setAmend] = useState(false);
  const [selectedHash, setSelectedHash] = useState<string | null>(RECENT_COMMITS[0]?.hash ?? null);
  const [pushedNotice, setPushedNotice] = useState(false);

  const unpushedCount = commits.filter((commit) => commit.unpushed).length;

  const stageFile = (path: string) => {
    const file = unstaged.find((item) => item.path === path);
    if (!file) return;
    setUnstaged(unstaged.filter((item) => item.path !== path));
    setStaged([file, ...staged]);
  };

  const unstageFile = (path: string) => {
    const file = staged.find((item) => item.path === path);
    if (!file) return;
    setStaged(staged.filter((item) => item.path !== path));
    setUnstaged([file, ...unstaged]);
  };

  const handleCommit = () => {
    const trimmed = message.trim();
    if (!trimmed || staged.length === 0) return;
    const prevHead = commits[0];
    const nextHash = `c${(commits.length + 4).toString(16)}e82b`;
    const additions = staged.reduce((sum, item) => sum + item.additions, 0);
    const deletions = staged.reduce((sum, item) => sum + item.deletions, 0);
    const nextCommit: CommitGraphNode = {
      hash: nextHash,
      subject: { zh: trimmed, en: trimmed },
      age: { zh: "刚刚", en: "now" },
      author: "You",
      lane: 0,
      parentHashes: prevHead ? [prevHead.hash] : [],
      unpushed: true,
      refs: ["HEAD", GIT_BRANCH],
      stats: { files: staged.length, additions, deletions },
    };
    const shifted = commits.map((commit, index) =>
      index === 0 ? { ...commit, refs: undefined } : commit,
    );
    setCommits([nextCommit, ...shifted]);
    setStaged([]);
    setMessage("");
    setSelectedHash(nextHash);
    setPushedNotice(false);
  };

  const handlePush = () => {
    if (unpushedCount === 0) return;
    setCommits(commits.map((commit) => ({ ...commit, unpushed: false })));
    setPushedNotice(true);
  };

  return (
    <div data-sp="git">
      <div data-sp="git-topbar">
        <span data-sp="git-branch-pill">
          <GitBranch aria-hidden size={13} weight="duotone" />
          <span>{GIT_BRANCH}</span>
          <CaretDown aria-hidden size={10} />
        </span>
        <div data-sp="git-topbar-actions">
          <button
            type="button"
            data-sp="git-push-pill"
            data-ready={unpushedCount > 0 || undefined}
            onClick={handlePush}
          >
            {unpushedCount > 0 ? (
              <>
                <ArrowUp aria-hidden size={11} weight="bold" />
                <span>
                  {pick({ zh: "推送", en: "Push" }, locale)} {unpushedCount}
                </span>
              </>
            ) : (
              <>
                <Check aria-hidden size={11} weight="bold" />
                <span>
                  {pushedNotice
                    ? pick({ zh: "已同步", en: "Synced" }, locale)
                    : pick({ zh: "最新", en: "Up to date" }, locale)}
                </span>
              </>
            )}
          </button>
          <button
            type="button"
            data-sp="git-icon-btn"
            aria-label={pick({ zh: "刷新状态", en: "Refresh status" }, locale)}
          >
            <ArrowClockwise aria-hidden size={13} />
          </button>
        </div>
      </div>

      <section data-sp="git-commit">
        <textarea
          rows={2}
          value={message}
          placeholder={pick(WORKBENCH_COPY.commitPlaceholder, locale)}
          aria-label={pick(WORKBENCH_COPY.commitPlaceholder, locale)}
          onChange={(event) => setMessage(event.target.value)}
        />
        <div data-sp="git-commit-row">
          <button
            type="button"
            data-sp="git-amend"
            aria-pressed={amend}
            onClick={() => setAmend(!amend)}
          >
            {pick({ zh: "修订提交", en: "Amend" }, locale)}
          </button>
          <Button
            size="xs"
            disabled={staged.length === 0 || message.trim().length === 0}
            onClick={handleCommit}
          >
            {pick(WORKBENCH_COPY.commit, locale)}
            {staged.length > 0 ? ` (${staged.length})` : ""}
          </Button>
        </div>
      </section>

      <StageFileGroup
        title={pick(WORKBENCH_COPY.staged, locale)}
        files={staged}
        actionLabel={pick({ zh: "取消暂存", en: "Unstage" }, locale)}
        actionKind="unstage"
        appearance={appearance}
        onToggleFile={unstageFile}
        onToggleAll={() => {
          setUnstaged([...staged, ...unstaged]);
          setStaged([]);
        }}
        onOpenFile={onOpenFile}
      />

      <StageFileGroup
        title={pick(WORKBENCH_COPY.unstaged, locale)}
        files={unstaged}
        actionLabel={pick({ zh: "暂存", en: "Stage" }, locale)}
        actionKind="stage"
        appearance={appearance}
        onToggleFile={stageFile}
        onToggleAll={() => {
          setStaged([...unstaged, ...staged]);
          setUnstaged([]);
        }}
        onOpenFile={onOpenFile}
      />

      <section data-sp="git-section">
        <div data-sp="git-section-head">
          <span data-sp="git-section-label">
            {pick({ zh: "提交轨道", en: "Commit graph" }, locale)}
            <span data-sp="git-count">{commits.length}</span>
          </span>
          {unpushedCount > 0 ? (
            <span data-sp="git-unpushed-chip">
              <ArrowUp aria-hidden size={10} weight="bold" />
              {unpushedCount} {pick({ zh: "未推送", en: "ahead" }, locale)}
            </span>
          ) : null}
        </div>
        <CommitGraphRail
          commits={commits}
          selectedHash={selectedHash}
          onSelect={(hash) => setSelectedHash((prev) => (prev === hash ? null : hash))}
          locale={locale}
        />
      </section>
    </div>
  );
}
