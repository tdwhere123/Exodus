import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/ui/cn";
import { WarningCircle, X } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";
import { GitChangesView } from "../changes/GitChangesView";
import { GitGraphView } from "../graph/GitGraphView";
import type { GitWorkbenchProps, GitWorkbenchTab } from "./gitWorkbenchTypes";
import { WorkspaceCopySelector, IsolatedCopyContext } from "./WorkspaceCopySelector";
import "./git-workbench.css";

const EMPTY = [] as const;

export function GitWorkbench(props: GitWorkbenchProps) {
  const gt = useGT();
  const [internalTab, setInternalTab] = useState<GitWorkbenchTab>(props.defaultTab ?? "changes");
  const currentTab = props.activeTab ?? internalTab;
  const [selectedCopyId, setSelectedCopyId] = useState<string>();
  const copies = props.workspaceCopies ?? EMPTY;
  const activeCopy =
    copies.find((copy) => copy.id === (props.activeWorkspaceCopyId ?? selectedCopyId)) ??
    (props.activeWorkspaceCopyId === undefined
      ? (copies.find((copy) => copy.kind === "main") ?? copies[0])
      : undefined);
  const totalChanges = new Set(
    [...(props.conflicts ?? EMPTY), ...(props.staged ?? EMPTY), ...(props.unstaged ?? EMPTY)].map(
      (file) => file.path,
    ),
  ).size;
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
          headerExtra={props.headerExtra}
        >
          {copies.length > 0 && (
            <WorkspaceCopySelector
              copies={copies}
              activeCopy={activeCopy}
              onSelect={
                props.onSelectWorkspaceCopy &&
                ((id) => {
                  if (props.activeWorkspaceCopyId === undefined) setSelectedCopyId(id);
                  props.onSelectWorkspaceCopy?.(id);
                })
              }
            />
          )}
        </WorkbenchHeader>
        {activeCopy?.kind === "isolated" && (
          <IsolatedCopyContext
            copy={activeCopy}
            onOpenCopyWorker={props.onOpenCopyWorker}
            onMergeWorkspaceCopy={props.onMergeWorkspaceCopy}
            onCleanupWorkspaceCopy={props.onCleanupWorkspaceCopy}
          />
        )}
        {props.actionError ? (
          <div data-slot="git-action-error-banner" role="alert">
            <span data-slot="git-action-error-content">
              <WarningCircle size={14} aria-hidden="true" data-slot="git-error-icon" />
              <span data-slot="git-action-error-text">{props.actionError}</span>
            </span>
            {props.onDismissActionError ? (
              <button
                type="button"
                data-slot="git-action-error-dismiss"
                aria-label={gt("Dismiss error")}
                onClick={props.onDismissActionError}
              >
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}
        <div data-slot="git-workbench-body">
          {props.loading || props.error || props.emptyState ? (
            <WorkbenchState {...props} />
          ) : (
            <WorkbenchView key={activeCopy?.id} currentTab={currentTab} {...props} />
          )}
        </div>
      </section>
    </TooltipProvider>
  );
}

function WorkbenchHeader({
  children,
  currentTab,
  onTabChange,
  totalChanges,
  isRefreshing,
  onRefresh,
  headerExtra,
}: {
  children: ReactNode;
  currentTab: GitWorkbenchTab;
  onTabChange: (tab: GitWorkbenchTab) => void;
  totalChanges: number;
  isRefreshing: boolean;
} & Pick<GitWorkbenchProps, "onRefresh" | "headerExtra">) {
  const gt = useGT();
  const tabItems: ReadonlyArray<SegmentedControlItem<GitWorkbenchTab>> = [
    {
      id: "changes",
      label: <T>Changes</T>,
      ...(totalChanges > 0 ? { count: totalChanges } : {}),
    },
    {
      id: "graph",
      label: <T>Graph</T>,
    },
  ];

  return (
    <header data-slot="git-workbench-header">
      <SegmentedControl<GitWorkbenchTab>
        variant="text"
        ariaLabel={gt("Git workbench views")}
        size="sm"
        items={tabItems}
        value={currentTab}
        onValueChange={onTabChange}
      />
      {children}
      {headerExtra}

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
        <Button size="xs" variant="secondary" onClick={onRetry}>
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
      hasPrimaryRemote={props.hasPrimaryRemote}
      hasUpstream={props.hasUpstream}
      isSyncing={props.isSyncing}
      branches={props.branches}
      onPull={props.onPull}
      onPush={props.onPush}
      onSwitchBranch={props.onSwitchBranch}
      conflicts={props.conflicts ?? EMPTY}
      staged={props.staged ?? EMPTY}
      unstaged={props.unstaged ?? EMPTY}
      selectedFileId={props.selectedChangeFileId}
      selectedPreview={props.selectedChangePreview}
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
      onBringToConversation={props.onBringToConversation}
      onRequestWiden={props.onRequestWiden}
      onReleaseWidth={props.onReleaseWidth}
      appearance={props.appearance}
    />
  ) : (
    <GitGraphView
      commits={props.commits ?? EMPTY}
      loading={props.historyLoading}
      error={props.historyError}
      truncated={props.historyTruncated}
      tail={props.historyTail}
      onRetry={props.onRetry}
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
      onBringToConversation={props.onBringToConversation}
      onBringCommitToConversation={props.onBringCommitToConversation}
      onCopyPath={props.onCopyPath}
      appearance={props.appearance}
    />
  );
}
