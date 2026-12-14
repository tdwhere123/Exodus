import { T, useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { CommitDetailPane } from "../commit-detail/CommitDetailPane";
import type { DiffSurfaceAppearance, DiffSurfaceFile } from "../diff-surface/diffSurfaceTypes";
import { GitCommit, WarningCircle } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import type {
  GitBranchItem,
  GitBranchScope,
  GitCommitDetail,
  GitCommitSummary,
  GitHistoryTail,
} from "../workbench/gitWorkbenchTypes";
import { navigateListRows, useDrilldownFocus } from "../workbench/listNavigation";
import { BranchFilterBar } from "./BranchFilterBar";
import { CommitGraphRow } from "./CommitGraphRow";
import { computeCommitLanes, minimumCommitLaneColumns } from "./commitLanes";
import "./git-graph.css";

export interface GitGraphViewProps {
  readonly commits: ReadonlyArray<GitCommitSummary>;
  readonly truncated?: boolean | undefined;
  readonly tail?: GitHistoryTail | undefined;
  readonly branches: ReadonlyArray<GitBranchItem>;
  readonly scope?: GitBranchScope | undefined;
  readonly onScopeChange?: ((scope: GitBranchScope) => void) | undefined;
  readonly selectedBranch?: string | null | undefined;
  readonly onSelectBranch?: ((branchName: string | null) => void) | undefined;
  readonly selectedCommitHash?: string | null | undefined;
  readonly onSelectCommit?: ((hash: string | null) => void) | undefined;
  readonly commitDetail?: GitCommitDetail | null | undefined;
  readonly onCopySha?: ((commit: GitCommitSummary) => void | Promise<void>) | undefined;
  readonly onCreateBranch?: ((commit: GitCommitSummary) => void) | undefined;
  readonly onCherryPick?: ((commit: GitCommitSummary) => void) | undefined;
  readonly onCheckoutCommit?: ((commit: GitCommitSummary) => void) | undefined;
  readonly onCopyPath?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onOpenFile?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onBringToConversation?: ((filePath: string) => void) | undefined;
  readonly onBringCommitToConversation?: ((commitSha: string) => void) | undefined;
  readonly appearance?: DiffSurfaceAppearance | undefined;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onRetry?: (() => void) | undefined;
}

export function GitGraphView({
  commits,
  branches,
  scope,
  onScopeChange,
  selectedBranch,
  onSelectBranch,
  selectedCommitHash,
  onSelectCommit,
  commitDetail,
  loading = false,
  truncated,
  tail,
  error = null,
  onRetry,
  ...detailProps
}: GitGraphViewProps) {
  const { activeCommitHash, viewRef, handleSelectCommit, resolvedDetail } = useCommitSelection({
    commits,
    selectedCommitHash,
    onSelectCommit,
    commitDetail,
  });
  return (
    <div
      ref={viewRef}
      onKeyDown={(event) => {
        if (
          !event.defaultPrevented &&
          event.key === "Escape" &&
          activeCommitHash !== null &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.preventDefault();
          handleSelectCommit(null);
        }
      }}
      data-slot="git-graph-view"
      data-has-detail={resolvedDetail ? "" : undefined}
    >
      <GraphFilter
        branches={branches}
        scope={scope}
        selectedBranch={selectedBranch}
        onScopeChange={onScopeChange}
        onSelectBranch={onSelectBranch}
      />

      <div data-slot="git-graph-columns">
        <div data-slot="git-graph-master">
          <CommitHistory
            commits={commits}
            truncated={truncated}
            tail={tail}
            loading={loading}
            error={error}
            onRetry={onRetry}
            selectedHash={activeCommitHash}
            onSelect={handleSelectCommit}
          />
        </div>

        {resolvedDetail ? (
          <div data-slot="git-graph-detail">
            <CommitDetailPane
              key={resolvedDetail.commit.hash}
              fileDetailsAvailable={resolvedDetail === commitDetail}
              detail={resolvedDetail}
              onClose={() => handleSelectCommit(null)}
              {...detailProps}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function CommitHistory({
  truncated,
  tail,
  commits,
  loading,
  error,
  onRetry,
  selectedHash,
  onSelect,
}: Pick<GitGraphViewProps, "commits" | "loading" | "error" | "onRetry" | "truncated" | "tail"> & {
  selectedHash: string | null;
  onSelect: (hash: string) => void;
}) {
  const gt = useGT();
  const [focused, setFocused] = useState<string | null>(null);
  const tabStop =
    commits.find((commit) => commit.hash === focused)?.hash ??
    commits.find((commit) => commit.hash === selectedHash)?.hash ??
    commits[0]?.hash;
  const laneRows = computeCommitLanes(commits);
  const columnLaneCount = minimumCommitLaneColumns(laneRows);
  const { listRef, clear, remember } = useHistoryPageFocus(commits);
  return loading ? (
    <div data-slot="git-graph-loading" aria-busy="true" aria-label={gt("Loading commit history")}>
      <span data-slot="git-skeleton-row" />
      <span data-slot="git-skeleton-row" />
      <span data-slot="git-skeleton-row" />
      <span data-slot="git-skeleton-row" />
      <span data-slot="git-skeleton-row" />
    </div>
  ) : error ? (
    <div data-slot="git-graph-empty" role="alert">
      <WarningCircle size={20} weight="light" aria-hidden="true" data-slot="git-error-icon" />
      <p data-slot="git-graph-empty-title">
        <T>Unable to load commit graph</T>
      </p>
      <p data-slot="git-graph-empty-desc">{error}</p>
      {onRetry ? (
        <Button size="xs" variant="secondary" onClick={onRetry}>
          <T>Retry</T>
        </Button>
      ) : null}
    </div>
  ) : commits.length === 0 ? (
    <div data-slot="git-graph-empty">
      <GitCommit size={22} weight="light" aria-hidden="true" />
      <p data-slot="git-graph-empty-title">
        <T>No commits on this branch</T>
      </p>
    </div>
  ) : (
    <div
      ref={listRef}
      data-slot="git-graph-list"
      role="list"
      onKeyDown={navigateListRows}
      onFocus={(event) => {
        const id = event.target.getAttribute("data-row-id");
        if (id) setFocused(id);
      }}
      aria-label={gt("Commit history")}
    >
      {commits.map((commit, index) => (
        <div key={commit.hash} role="listitem">
          <CommitGraphRow
            commit={commit}
            layout={laneRows[index]!}
            next={laneRows[index + 1]}
            columnLaneCount={columnLaneCount}
            tabStop={commit.hash === tabStop}
            selected={commit.hash === selectedHash}
            onSelect={onSelect}
          />
        </div>
      ))}
      {tail ? (
        <div role="listitem" data-slot="git-history-tail">
          {tail.kind === "retry" && (
            <span role="alert">
              <T>Unable to load older commits.</T>
            </span>
          )}
          {tail.kind === "changed" && (
            <span role="status">
              <T>History changed. Reload to see the latest commits.</T>
            </span>
          )}
          <Button
            size="xs"
            variant="ghost"
            aria-disabled={tail.kind === "loading" || undefined}
            aria-busy={tail.kind === "loading" || undefined}
            onBlur={() => clear()}
            onClick={(event) => {
              if (tail.kind === "loading") return;
              if (tail.kind === "more" || tail.kind === "retry") remember(event.currentTarget);
              else clear();
              tail.onAction();
            }}
          >
            {tail.kind === "changed" ? (
              <T>Reload history</T>
            ) : tail.kind === "retry" ? (
              <T>Retry</T>
            ) : tail.kind === "loading" ? (
              <T>Loading older commits…</T>
            ) : (
              <T>Load older commits</T>
            )}
          </Button>
        </div>
      ) : truncated ? (
        <div role="listitem" data-slot="git-history-tail">
          <T>Results are truncated.</T>
        </div>
      ) : null}
    </div>
  );
}

/** Continue reading at the page boundary, but never move focus if the reader left the action. */
function useHistoryPageFocus(commits: ReadonlyArray<GitCommitSummary>) {
  const listRef = useRef<HTMLDivElement>(null);
  const origin = useRef<{ lastHash: string; action: HTMLButtonElement } | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Restore DOM focus after the new commit buttons mount and the paging action may unmount.
  useLayoutEffect(() => {
    const remembered = origin.current;
    if (!remembered) return;
    const boundary = commits.findIndex((commit) => commit.hash === remembered.lastHash);
    const firstOlder = boundary < 0 ? undefined : commits[boundary + 1];
    if (!firstOlder) return;
    origin.current = null;
    const { action } = remembered;
    const document = action.ownerDocument;
    if (
      document.activeElement === action ||
      (!action.isConnected && document.activeElement === document.body)
    ) {
      listRef.current
        ?.querySelector<HTMLButtonElement>(`[data-row-id="${CSS.escape(firstOlder.hash)}"]`)
        ?.focus();
    }
  }, [commits]);

  return {
    listRef,
    clear: () => {
      origin.current = null;
    },
    remember: (action: HTMLButtonElement) => {
      const lastHash = commits.at(-1)?.hash;
      if (lastHash && action.ownerDocument.activeElement === action)
        origin.current = { lastHash, action };
    },
  };
}

function GraphFilter({
  branches,
  scope,
  selectedBranch,
  onScopeChange,
  onSelectBranch,
}: Pick<
  GitGraphViewProps,
  "branches" | "scope" | "selectedBranch" | "onScopeChange" | "onSelectBranch"
>) {
  const [internalScope, setInternalScope] = useState<GitBranchScope>("local");
  const [internalBranch, setInternalBranch] = useState<string | null>(null);
  const activeScope = scope ?? internalScope;
  const activeBranch = selectedBranch !== undefined ? selectedBranch : internalBranch;
  const handleScopeChange = (nextScope: GitBranchScope) => {
    if (scope === undefined) setInternalScope(nextScope);
    if (selectedBranch === undefined) setInternalBranch(null);
    onScopeChange?.(nextScope);
  };

  const handleSelectBranch = (nextBranch: string | null) => {
    if (selectedBranch === undefined) setInternalBranch(nextBranch);
    onSelectBranch?.(nextBranch);
  };

  return (
    <BranchFilterBar
      scope={activeScope}
      onScopeChange={handleScopeChange}
      branches={branches}
      selectedBranch={activeBranch}
      onSelectBranch={handleSelectBranch}
    />
  );
}

function useCommitSelection({
  commits,
  selectedCommitHash,
  onSelectCommit,
  commitDetail,
}: Pick<GitGraphViewProps, "commits" | "selectedCommitHash" | "onSelectCommit" | "commitDetail">) {
  const [internalSelectedHash, setInternalSelectedHash] = useState<string | null>(null);

  const activeCommitHash =
    selectedCommitHash !== undefined ? selectedCommitHash : internalSelectedHash;

  const { viewRef, rememberRow } = useDrilldownFocus(activeCommitHash, "commit-detail-close");
  const handleSelectCommit = (hash: string | null) => {
    const origin = hash ?? activeCommitHash;
    if (origin !== null) rememberRow(origin);
    if (selectedCommitHash === undefined) setInternalSelectedHash(hash);
    onSelectCommit?.(hash);
  };

  const selectedCommitSummary =
    activeCommitHash === null
      ? null
      : (commits.find((entry) => entry.hash === activeCommitHash) ?? null);

  const resolvedDetail: GitCommitDetail | null =
    activeCommitHash === null
      ? null
      : commitDetail && commitDetail.commit.hash === activeCommitHash
        ? commitDetail
        : selectedCommitSummary
          ? { commit: selectedCommitSummary, files: [] }
          : null;

  return { activeCommitHash, viewRef, handleSelectCommit, resolvedDetail };
}
