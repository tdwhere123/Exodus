import { T, useGT } from "gt-react";
import { useState } from "react";

import { CommitDetailPane } from "../commit-detail/CommitDetailPane";
import type { DiffSurfaceAppearance, DiffSurfaceFile } from "../diff-surface/diffSurfaceTypes";
import { GitCommit, WarningCircle } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import type {
  GitBranchItem,
  GitBranchScope,
  GitCommitDetail,
  GitCommitSummary,
} from "../workbench/gitWorkbenchTypes";
import { navigateListRows, useDrilldownFocus } from "../workbench/listNavigation";
import { BranchFilterBar } from "./BranchFilterBar";
import { CommitGraphRow } from "./CommitGraphRow";
import { computeCommitLanes } from "./commitLanes";
import "./git-graph.css";

export interface GitGraphViewProps {
  readonly commits: ReadonlyArray<GitCommitSummary>;
  readonly truncated?: boolean | undefined;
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
  commits,
  loading,
  error,
  onRetry,
  selectedHash,
  onSelect,
}: Pick<GitGraphViewProps, "commits" | "loading" | "error" | "onRetry" | "truncated"> & {
  selectedHash: string | null;
  onSelect: (hash: string) => void;
}) {
  const gt = useGT();
  const laneRows = computeCommitLanes(commits);
  const maxLaneCount = laneRows.reduce((max, row) => Math.max(max, row.laneCount), 1);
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
      data-slot="git-graph-list"
      role="list"
      onKeyDown={navigateListRows}
      aria-label={gt("Commit history")}
    >
      {commits.map((commit, index) => (
        <div key={commit.hash} role="listitem">
          <CommitGraphRow
            commit={commit}
            layout={laneRows[index]!}
            next={laneRows[index + 1]}
            columnLaneCount={maxLaneCount}
            selected={commit.hash === selectedHash}
            onSelect={onSelect}
          />
        </div>
      ))}
      {truncated && (
        <div role="listitem" className="px-3 py-2 text-xs text-(--ex-text-muted)">
          <T>Results are truncated.</T>
        </div>
      )}
    </div>
  );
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
