import { T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/ui/cn";
import { GitBranch, GitDiff, WarningCircle } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";
import { GitChangesView } from "../changes/GitChangesView";
import { GitGraphView } from "../graph/GitGraphView";
import type { GitWorkbenchProps, GitWorkbenchTab } from "./gitWorkbenchTypes";
import "./git-workbench.css";

const EMPTY = [] as const;

export function GitWorkbench(props: GitWorkbenchProps) {
  const gt = useGT();
  const [internalTab, setInternalTab] = useState<GitWorkbenchTab>(props.defaultTab ?? "changes");
  const currentTab = props.activeTab ?? internalTab;
  const totalChanges =
    (props.conflicts?.length ?? 0) + (props.staged?.length ?? 0) + (props.unstaged?.length ?? 0);
  const handleTabChange = (tab: GitWorkbenchTab) => {
    if (props.activeTab === undefined) setInternalTab(tab);
    props.onTabChange?.(tab);
  };
  return (
    <TooltipProvider>
      <section
        data-slot="git-workbench"
        className={cn(props.className)}
        aria-label={gt("Git workbench")}
      >
        <WorkbenchHeader
          currentTab={currentTab}
          onTabChange={handleTabChange}
          totalChanges={totalChanges}
          isRefreshing={props.isRefreshing ?? false}
          onRefresh={props.onRefresh}
        />
        <div data-slot="git-workbench-body">
          {props.loading || props.error || props.emptyState ? (
            <WorkbenchState {...props} />
          ) : (
            <WorkbenchView currentTab={currentTab} {...props} />
          )}
        </div>
      </section>
    </TooltipProvider>
  );
}

function WorkbenchHeader({
  currentTab,
  onTabChange,
  totalChanges,
  isRefreshing,
  onRefresh,
}: {
  currentTab: GitWorkbenchTab;
  onTabChange: (tab: GitWorkbenchTab) => void;
  totalChanges: number;
  isRefreshing: boolean;
} & Pick<GitWorkbenchProps, "onRefresh">) {
  const gt = useGT();
  const tabItems: ReadonlyArray<SegmentedControlItem<GitWorkbenchTab>> = [
    {
      id: "changes",
      label: <T>Changes</T>,
      icon: <GitDiff size={13} aria-hidden="true" />,
      ...(totalChanges > 0 ? { count: totalChanges } : {}),
    },
    {
      id: "graph",
      label: <T>Graph</T>,
      icon: <GitBranch size={13} aria-hidden="true" />,
    },
  ];

  return (
    <header data-slot="git-workbench-header">
      <SegmentedControl<GitWorkbenchTab>
        ariaLabel={gt("Git workbench views")}
        size="sm"
        items={tabItems}
        value={currentTab}
        onValueChange={onTabChange}
      />

      {onRefresh ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-slot="git-workbench-refresh"
                aria-label={gt("Refresh repository status")}
                disabled={isRefreshing}
                onClick={onRefresh}
              />
            }
          >
            <RefreshIcon size="sm" refreshing={isRefreshing} />
          </TooltipTrigger>
          <TooltipPopup side="bottom" sideOffset={4}>
            {gt("Refresh")}
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </header>
  );
}

function WorkbenchState({
  loading,
  error,
  emptyState,
  onRetry,
}: Pick<GitWorkbenchProps, "loading" | "error" | "emptyState" | "onRetry">) {
  const gt = useGT();
  return loading ? (
    <div data-slot="git-workbench-loading" aria-busy="true" aria-label={gt("Loading Git status")}>
      <span data-slot="git-skeleton-row" />
      <span data-slot="git-skeleton-row" />
      <span data-slot="git-skeleton-row" />
      <span data-slot="git-skeleton-row" />
    </div>
  ) : error ? (
    <div data-slot="git-workbench-state" role="alert">
      <WarningCircle size={22} weight="light" aria-hidden="true" data-slot="git-error-icon" />
      <p data-slot="git-workbench-state-title">
        <T>Git status unavailable</T>
      </p>
      <p data-slot="git-workbench-state-desc">{error}</p>
      {onRetry ? (
        <Button size="xs" variant="outline" onClick={onRetry}>
          <T>Retry</T>
        </Button>
      ) : null}
    </div>
  ) : (
    <div data-slot="git-workbench-state">{emptyState}</div>
  );
}

function WorkbenchView({
  currentTab,
  ...props
}: GitWorkbenchProps & { currentTab: GitWorkbenchTab }) {
  return currentTab === "changes" ? (
    <GitChangesView
      currentBranch={props.currentBranch}
      aheadCount={props.aheadCount}
      behindCount={props.behindCount}
      conflicts={props.conflicts ?? EMPTY}
      staged={props.staged ?? EMPTY}
      unstaged={props.unstaged ?? EMPTY}
      selectedFileId={props.selectedChangeFileId}
      onSelectFile={props.onSelectChangeFile}
      commitMessage={props.commitMessage}
      onCommitMessageChange={props.onCommitMessageChange}
      amend={props.amend}
      onAmendChange={props.onAmendChange}
      isCommitting={props.isCommitting}
      onCommit={props.onCommit}
      onStageFile={props.onStageFile}
      onUnstageFile={props.onUnstageFile}
      onDiscardFile={props.onDiscardFile}
      onStageAll={props.onStageAll}
      onUnstageAll={props.onUnstageAll}
      onOpenFile={props.onOpenFile}
      onCopyPath={props.onCopyPath}
      onRequestWiden={props.onRequestWiden}
      appearance={props.appearance}
    />
  ) : (
    <GitGraphView
      commits={props.commits ?? EMPTY}
      branches={props.branches ?? EMPTY}
      scope={props.branchScope}
      onScopeChange={props.onBranchScopeChange}
      selectedBranch={props.selectedBranchFilter}
      onSelectBranch={props.onSelectBranchFilter}
      selectedCommitHash={props.selectedCommitHash}
      onSelectCommit={props.onSelectCommit}
      commitDetail={props.commitDetail}
      onCopySha={props.onCopySha}
      onCreateBranch={props.onCreateBranch}
      onCherryPick={props.onCherryPick}
      onCheckoutCommit={props.onCheckoutCommit}
      onCopyPath={props.onCopyPath}
      onOpenFile={props.onOpenFile}
      appearance={props.appearance}
    />
  );
}
