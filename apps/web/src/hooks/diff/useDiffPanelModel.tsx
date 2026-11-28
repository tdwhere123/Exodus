import type { ConnectedDiffPanelProps, DiffSelection } from "./diffPanelProps";
import { AUTOMATIC_BASE_REF, useDiffBaseRefs } from "./useDiffBaseRefs";
import { useDiffFileNavigation } from "~/domains/git/core/diff/navigation/useDiffFileNavigation";
import {
  DiffFileCollapseToggle,
  DiffFileHeaderSuffix,
} from "~/domains/git/core/diff/panel/DiffFileHeaderActions";
import { useGT, useMessages } from "gt-react";
import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import {
  CHECKPOINT_DIFF_TRUNCATED_MARKER,
  type ReviewBranchCommitsResult,
} from "@exodus/contracts/workspace";
import * as Schema from "effect/Schema";
import { type MouseEvent, useEffect, useState } from "react";
import { toolCallDiff } from "~/lib/toolCallDiff";
import { useCheckpointDiff } from "~/state/queries";
import { revisionedQuery } from "~/state/revisionedQuery";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useHideTestFiles } from "~/domains/git/core/diff/navigation/useHideTestFiles";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  getRenderablePatch,
  getRenderablePatchSections,
  resolveDiffThemeName,
  resolveFileDiffPath,
} from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { LIVE_REFRESH_MIN_INTERVAL_MS, useLiveRefresh } from "~/hooks/useLiveRefresh";
import { DiffStatLabel } from "~/domains/git/core/diff/DiffStatLabel";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { reviewEnvironment } from "~/state/review";
import { filesystemEnvironment } from "~/state/filesystem";
import { vcsEnvironment } from "~/state/vcs";
import { createGitDiffFileContentsLoader } from "~/lib/diffFileContents";
import { useReviewFilePatches } from "~/domains/git/core/diff/useReviewFilePatches";
import { DiffFileLoadingBoundary } from "~/domains/git/core/diff/DiffFileLoadingBoundary";
import { projectCommitUrl } from "@exodus/client-runtime/workspace/source-control";
import {
  isRelativePathInsideFolder,
  repositorySectionForPath,
  threadGitRepositories,
  turnDiffSections,
  type TurnDiffSection,
} from "@exodus/client-runtime/execution";
import type { DiffCodeViewProps } from "~/domains/git/core/diff/DiffCodeView";

const ALL_REPOSITORIES = "__all_repositories__";
const THREAD_FOLDER = "__thread_folder__";
const NO_TURN_DIFF_SECTIONS: ReadonlyArray<TurnDiffSection> = [];
const DIFF_FILE_TREE_STORAGE_KEY = "t3code.diffFileTreeOpen";

export function useDiffPanelModel({
  visible,
  workspaceMutationId,
  resolvedTheme,
  settings,
  diffIgnoreWhitespace,
  onIgnoreWhitespace,
  onDiffLayout,
  fileAccess,
  workspace,
  project: activeProject,
  changedRepositories,
  turnDiffSummaries,
  checkpointTarget,
  toolCallDetail,
  selection: storedDiffSelection,
  rememberedBaseRef,
  sessionKey,
  collapsedFiles,
  onUpdateCollapsedFiles,
  onReconcileTurns,
  onSelectTurn: selectTurn,
  onSelectGitScope: selectGitScope,
  onSelectBranchBase: selectBranchBaseRef,
  onSelectTurnRepository,
  onSelectCommit,
  openLink,
  onFileContextMenu,
  onCopyPathError,
  onOpenFile,
  renderFileTree,
  renderCodeView,
}: ConnectedDiffPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const diffLayout = settings.diffLayout;
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? settings.wordWrap;
  const [fileTreeOpen, setFileTreeOpen] = useLocalStorage(
    DIFF_FILE_TREE_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [hideTestFiles, setHideTestFiles] = useHideTestFiles();
  const [baseRefQuery, setBaseRefQuery] = useState("");
  // The open commit menu keeps the list it opened with, so rows do not move under the pointer.
  const [openCommitMenu, setOpenCommitMenu] = useState<ReviewBranchCommitsResult | null>(null);

  const { canReadFiles } = fileAccess;
  const activeCwd = workspace?.worktreePath ?? activeProject?.workspaceRoot;
  const getDiffFileContents = useAtomCommand(reviewEnvironment.diffFileContents);
  const gitStatusQuery = useEnvironmentQuery(
    workspace !== null && workspace !== undefined && activeCwd != null
      ? vcsEnvironment.status({
          environmentId: workspace.environmentId,
          input: { cwd: activeCwd },
        })
      : null,
  );
  const activeRepositoryRoot =
    gitStatusQuery.data?.workingTree.rootPath ??
    (workspace?.worktreePath ? undefined : activeProject?.repositoryIdentity?.rootPath);
  const threadFolderIsRepo = gitStatusQuery.data?.isRepo ?? true;
  // The checkout the Git scopes read: the thread's folder, or a repository the thread changed.
  // A plain folder has no history of its own, so it starts on the latest one changed.
  const tracksFolders = (activeProject?.trackedFolders?.length ?? 0) > 0;
  const threadWorktreePath = workspace?.worktreePath ?? null;
  // Unchanged repositories are listed too: work done outside a turn only shows in these scopes.
  const taskFolderQuery = useEnvironmentQuery(
    visible && tracksFolders && workspace != null && threadWorktreePath !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: workspace.environmentId,
          input: { worktreePath: threadWorktreePath },
        })
      : null,
  );
  const projectFoldersQuery = useEnvironmentQuery(
    visible && tracksFolders && workspace != null && threadWorktreePath === null
      ? filesystemEnvironment.listFolders({
          environmentId: workspace.environmentId,
          input: { projectId: workspace.projectId },
        })
      : null,
  );
  const gitRepositories = threadGitRepositories({
    changed: changedRepositories,
    taskFolder: taskFolderQuery.data?.taskFolder ?? null,
    folders: projectFoldersQuery.data?.folders ?? null,
    threadCwd: activeCwd ?? null,
  });
  const [gitRepositoryPath, setGitRepositoryPath] = useState<string | null>(null);
  const gitRepository =
    gitRepositories.find((repository) => repository.repositoryPath === gitRepositoryPath) ??
    (threadFolderIsRepo ? null : (gitRepositories[0] ?? null));
  const gitCwd = gitRepository?.cwd ?? activeCwd;
  const isGitRepo = threadFolderIsRepo || gitRepository !== null;
  const orderedTurnDiffSummaries = turnDiffSummaries.toSorted((left, right) => {
    if (left.checkpointTurnCount !== right.checkpointTurnCount) {
      return right.checkpointTurnCount - left.checkpointTurnCount;
    }
    return right.completedAt.localeCompare(left.completedAt);
  });
  const latestTurn = orderedTurnDiffSummaries[0];
  const hasRepositoryChanges = turnDiffSummaries.some(
    (summary) => summary.repositories !== undefined,
  );
  // A plain folder holding tracked repositories has no branch or working tree of its own; every
  // way into the panel lands on its latest turn.
  const turnDiffsOnly = !isGitRepo && hasRepositoryChanges;
  const diffSelection: DiffSelection =
    turnDiffsOnly &&
    latestTurn !== undefined &&
    storedDiffSelection.kind !== "turn" &&
    storedDiffSelection.kind !== "tool-call"
      ? { kind: "turn", turnId: latestTurn.runId, filePath: null, revealRequestId: 0 }
      : storedDiffSelection;
  const toolCallSelection = diffSelection.kind === "tool-call" ? diffSelection : null;
  // Turn and git diffs name files from the repository root; a tool call's diff names them as
  // its provider recorded them, absolute or relative to the workspace.
  const diffPathRepositoryRoot = toolCallSelection ? undefined : activeRepositoryRoot;
  const isGitSelection =
    diffSelection.kind === "branch" ||
    diffSelection.kind === "unstaged" ||
    diffSelection.kind === "commit";
  const toolCallItem = toolCallDetail.data?.item;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reconciles a removed turn with the selection owner
  useEffect(() => {
    if (storedDiffSelection.kind === "turn") {
      onReconcileTurns(orderedTurnDiffSummaries.map((summary) => summary.runId));
    }
  }, [storedDiffSelection, orderedTurnDiffSummaries, onReconcileTurns]);

  const selectedRunId = diffSelection.kind === "turn" ? diffSelection.turnId : null;
  const selectedGitScope =
    diffSelection.kind === "unstaged" || diffSelection.kind === "commit"
      ? diffSelection.kind
      : "branch";
  const selectedCommitSha = diffSelection.kind === "commit" ? diffSelection.sha : null;
  const selectedBaseRef =
    diffSelection.kind === "branch" || diffSelection.kind === "commit"
      ? diffSelection.baseRef
      : null;
  const selectedFilePath = diffSelection.kind === "turn" ? (diffSelection.filePath ?? null) : null;
  const selectedFileRevealRequestId =
    diffSelection.kind === "turn" ? diffSelection.revealRequestId : 0;
  const selectedTurn =
    selectedRunId === null
      ? undefined
      : (orderedTurnDiffSummaries.find((summary) => summary.runId === selectedRunId) ??
        orderedTurnDiffSummaries[0]);
  const selectedCheckpointTurnCount = selectedTurn?.checkpointTurnCount;
  const reviewSectionId = toolCallSelection
    ? `tool-call:${toolCallSelection.identity}`
    : selectedTurn
      ? `turn:${selectedTurn.runId}`
      : selectedCommitSha !== null
        ? `commit:${selectedCommitSha}`
        : selectedGitScope;
  const collapseScopeKey = sessionKey ? `${sessionKey}:${reviewSectionId}` : null;
  const codeViewMountKey = collapseScopeKey ?? reviewSectionId;
  const selectedCheckpointRange =
    typeof selectedCheckpointTurnCount === "number"
      ? {
          fromTurnCount: Math.max(0, selectedCheckpointTurnCount - 1),
          toTurnCount: selectedCheckpointTurnCount,
        }
      : null;
  const activeCheckpointDiff = useCheckpointDiff(
    {
      ...checkpointTarget,
      fromTurnCount: selectedCheckpointRange?.fromTurnCount ?? null,
      toTurnCount: selectedCheckpointRange?.toTurnCount ?? null,
      ignoreWhitespace: diffIgnoreWhitespace,
      cacheScope: selectedTurn ? `turn:${selectedTurn.runId}` : null,
    },
    { enabled: (isGitRepo || hasRepositoryChanges) && selectedTurn !== undefined },
  );
  const branchDiffPreviewInput =
    canReadFiles && isGitSelection && workspace && gitCwd
      ? {
          cwd: gitCwd,
          ...(selectedBaseRef ? { baseRef: selectedBaseRef } : {}),
          ...(selectedCommitSha !== null ? { commitSha: selectedCommitSha } : {}),
          ignoreWhitespace: diffIgnoreWhitespace,
          metadataOnly: true,
          ...(selectedCommitSha === null
            ? {
                sourceKind:
                  selectedGitScope === "unstaged"
                    ? ("working-tree" as const)
                    : ("branch-range" as const),
              }
            : {}),
        }
      : undefined;
  const canRefreshGitDiff = isGitRepo && isGitSelection && workspace != null && gitCwd != null;
  // Read under the workspace mutation id, so each mutation refetches the diff; the panel stays
  // mounted while hidden, so a mutation made then is already reflected when it shows.
  const branchDiffPreviewAtom =
    branchDiffPreviewInput && workspace
      ? revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId: workspace.environmentId,
            input: branchDiffPreviewInput,
          }),
          canRefreshGitDiff ? workspaceMutationId : undefined,
        )
      : null;
  const branchDiffPreview = useEnvironmentQuery(branchDiffPreviewAtom, messages);
  const branchDiffPreviewIsPending = useEnvironmentQueryRefresh(branchDiffPreviewAtom).isPending;
  const branchCommitsQuery = useEnvironmentQuery(
    visible && isGitRepo && canReadFiles && workspace && gitCwd
      ? reviewEnvironment.branchCommits({
          environmentId: workspace.environmentId,
          input: {
            cwd: gitCwd,
            ...(rememberedBaseRef ? { baseRef: rememberedBaseRef } : {}),
          },
        })
      : null,
    messages,
  );
  const branchCommits = openCommitMenu ?? branchCommitsQuery.data;
  const selectedGitSource = branchDiffPreview.data?.sources.find(
    (source) =>
      source.kind ===
      (selectedGitScope === "unstaged"
        ? "working-tree"
        : selectedGitScope === "commit"
          ? "commit"
          : "branch-range"),
  );
  const comparisonHeadRef =
    selectedGitSource?.headRef ??
    (gitRepository === null ? gitStatusQuery.data?.refName : null) ??
    "HEAD";
  const comparisonBaseRef =
    selectedGitSource?.baseRef ??
    selectedBaseRef ??
    gt("Automatic", { $context: "compare against the default base ref" });
  const selectedCommitSubject =
    selectedCommitSha !== null && selectedGitSource?.headRef === selectedCommitSha
      ? selectedGitSource.commitSubject
      : undefined;
  const selectedGitScopeLabel =
    selectedCommitSha !== null
      ? (selectedCommitSubject ?? gt("Commit {sha}", { sha: selectedCommitSha.slice(0, 7) }))
      : selectedGitScope === "unstaged"
        ? gt("Uncommitted")
        : gt("Changes");
  const selectedTurnLabel = gt("Turn {count}", { count: selectedCheckpointTurnCount ?? "?" });
  const selectedScopeLabel = toolCallSelection
    ? gt("Tool call")
    : selectedRunId === null
      ? selectedCommitSha !== null
        ? (selectedCommitSubject ?? gt("Commit", { $context: "a git commit" }))
        : selectedGitScopeLabel
      : selectedTurn?.runId === latestTurn?.runId
        ? gt("Latest turn")
        : selectedTurnLabel;
  const reviewSectionTitle = toolCallSelection
    ? gt("Tool call")
    : selectedTurn
      ? selectedTurnLabel
      : selectedGitScopeLabel;
  const headerCommitSha = selectedRunId === null ? selectedCommitSha : null;
  // The project's remote is the thread folder's; another repository's commits are not on it.
  const commitLinkIdentity = gitRepository === null ? activeProject?.repositoryIdentity : null;
  const selectedCommitUrl =
    headerCommitSha !== null ? projectCommitUrl(commitLinkIdentity, headerCommitSha) : null;
  // A SHA link goes to the code host; it must not route back into this pane's commit selection.
  const openCommitUrl = (event: MouseEvent<HTMLElement>, url: string) => {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)
      return;
    event.preventDefault();
    void openLink(url, { event });
  };
  const refreshPreviewQuery = branchDiffPreview.refresh;
  const refreshDiffFromUserAction = refreshPreviewQuery;

  const threadFolderName = activeProject?.title ?? gt("Project folder");
  const preview = branchDiffPreview.data;
  const gitDiff = selectedGitSource?.diff;

  const toolCallPreview =
    toolCallSelection && toolCallItem?.type === "file_change"
      ? toolCallDiff(toolCallItem, activeCwd, messages)
      : null;
  const turnSections =
    selectedTurn && activeCheckpointDiff.data
      ? turnDiffSections(activeCheckpointDiff.data, threadFolderName)
      : NO_TURN_DIFF_SECTIONS;
  // Sections only matter when a repository changed; otherwise the turn has its one patch.
  const repositorySections = turnSections.some((section) => section.repositoryPath !== null)
    ? turnSections
    : NO_TURN_DIFF_SECTIONS;
  const repositoryFilter =
    diffSelection.kind === "turn" ? (diffSelection.repository ?? null) : null;
  const selectedSection =
    repositorySections.find((section) => section.key === repositoryFilter) ?? null;
  const shownSections = selectedSection ? [selectedSection] : repositorySections;
  const selectedPatch = toolCallSelection
    ? toolCallPreview?.patch
    : selectedTurn
      ? shownSections.length > 0
        ? shownSections.map((section) => section.diff).join("\n")
        : activeCheckpointDiff.data?.diff
      : gitDiff;
  const isSelectedPatchTruncated =
    toolCallPreview?.truncated === true ||
    (isGitSelection && selectedGitSource?.truncated === true) ||
    (!toolCallSelection &&
      selectedTurn !== undefined &&
      selectedPatch?.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER) === true);
  const selectedPatchQuery = toolCallSelection
    ? toolCallDetail
    : selectedTurn
      ? activeCheckpointDiff
      : branchDiffPreview;
  const isLoadingSelectedPatch =
    selectedPatchQuery.isPending &&
    (selectedPatchQuery.data === null ||
      (isGitSelection && preview?.incomplete === true && selectedGitSource?.files?.length === 0));
  const selectedPatchError = toolCallSelection
    ? toolCallDetail.error
    : selectedTurn
      ? activeCheckpointDiff.error
      : branchDiffPreview.error;
  const hasResolvedPatch = typeof selectedPatch === "string";
  const hasNoNetChanges =
    hasResolvedPatch &&
    selectedPatch.trim().length === 0 &&
    !preview?.incomplete &&
    (!selectedGitSource?.patchesDeferred || selectedGitSource.files?.length === 0);
  const lazySource =
    isGitSelection &&
    (selectedGitSource?.truncated || selectedGitSource?.patchesDeferred) &&
    selectedGitSource.files?.length
      ? selectedGitSource
      : null;
  const renderablePatch =
    shownSections.length > 0
      ? getRenderablePatchSections(shownSections, `diff-panel:${resolvedTheme}`)
      : getRenderablePatch(
          lazySource ? undefined : selectedPatch,
          `diff-panel:${resolvedTheme}`,
          {
            compactPartialHunkOffsets: isGitSelection,
            ...(toolCallSelection ? { ignoreWhitespace: diffIgnoreWhitespace } : {}),
          },
          messages,
        );
  const recordedToolCallFileCount =
    toolCallSelection && toolCallItem?.type === "file_change"
      ? (toolCallItem.changes?.length ?? 0)
      : 0;
  const omittedToolCallFiles =
    renderablePatch?.kind === "files"
      ? Math.max(0, recordedToolCallFileCount - renderablePatch.files.length)
      : 0;
  const fileStats = new Map(lazySource?.files?.map((file) => [file.path, file]));
  const sourceLineStat =
    isGitSelection && selectedGitSource?.files
      ? selectedGitSource.files.reduce(
          (total, file) => ({
            additions: total.additions + file.additions,
            deletions: total.deletions + file.deletions,
          }),
          { additions: 0, deletions: 0 },
        )
      : null;
  const currentLoadDiffFiles =
    isGitSelection && workspace && preview && selectedGitSource && canReadFiles
      ? createGitDiffFileContentsLoader(getDiffFileContents, {
          environmentId: workspace.environmentId,
          cwd: preview.cwd,
          sourceKind: selectedGitSource.kind,
          baseRef: selectedGitSource.baseRef,
          headRef: selectedGitSource.headRef,
          cacheKey: selectedGitSource.diffHash,
        })
      : undefined;
  const loadDiffFiles: FileDiffContentsLoader = useStableCallback(async (fileDiff) => {
    if (!currentLoadDiffFiles) {
      throw new Error(gt("Diff file contents are unavailable for this selection."));
    }
    return currentLoadDiffFiles(fileDiff);
  });
  const canSelectBranchBase = canReadFiles && canRefreshGitDiff && selectedGitScope === "branch";
  const branchRefsCwd = branchDiffPreview.data?.cwd ?? gitCwd;
  const { baseRefChoices, baseRefItems, filteredBaseRefItems, valueForBaseRefChoice } =
    useDiffBaseRefs({
      canSelectBranchBase,
      environmentId: workspace?.environmentId,
      branchRefsCwd,
      baseRefQuery,
      comparisonHeadRef,
      selectedBaseRef,
    });
  const {
    isPending: areFilePatchesPending,
    fileStates,
    retry,
    requestFile,
    renderableFiles,
    remainingFileCount,
    loadNextFiles,
  } = useReviewFilePatches({
    environmentId: workspace?.environmentId,
    cwd: branchDiffPreview.data?.cwd,
    source: lazySource,
    baseRef:
      selectedCommitSha !== null ? selectedBaseRef : (lazySource?.baseRef ?? selectedBaseRef),
    ignoreWhitespace: diffIgnoreWhitespace,
    theme: resolvedTheme,
    previewInput: branchDiffPreviewInput,
    preview: renderablePatch,
  });
  const refreshBranchDiffPreview = refreshPreviewQuery;
  const diffRefreshKey = `diff:${sessionKey ?? ""}`;

  // The panel stays mounted while hidden, and edits made outside T3 Code bump no mutation id, so
  // showing it revalidates the diff; that also stands in for focus events missed while hidden.
  // A git diff is too costly to repeat on a timer nobody asked for. A diff read within the floor,
  // such as a mutation's refetch while hidden, already counts as that revalidation.
  useLiveRefresh(
    branchDiffPreview.data !== null && !branchDiffPreview.isPending
      ? () => {
          // A read that began after this render, as a thread switch's, is that revalidation.
          if (branchDiffPreviewIsPending()) return;
          if (Date.now() - branchDiffPreview.dataUpdatedAt < LIVE_REFRESH_MIN_INTERVAL_MS) return;
          refreshBranchDiffPreview();
        }
      : null,
    {
      enabled: visible && canReadFiles && canRefreshGitDiff,
      key: diffRefreshKey,
      intervalMs: null,
      refreshOnShow: true,
    },
  );

  const isRefreshingDiff = branchDiffPreview.isPending || areFilePatchesPending;
  const {
    diffFileKeys,
    testFileCount,
    collapsedDiffFileKeys,
    codeViewFiles,
    pendingFiles,
    allDiffFilesCollapsed,
    diffLineStat,
    fileTreeEntries,
    codeViewScroll,
    attachCodeView,
    flushCodeView,
    revealDiffFile,
    toggleDiffFileCollapsed,
    setDiffFileCollapsed,
    toggleDiffFileCollapse,
  } = useDiffFileNavigation({
    renderableFiles,
    isGitSelection,
    hideTestFiles,
    selectedFilePath,
    selectedFileRevealRequestId,
    diffFilesCollapsed: settings.diffFilesCollapsed,
    collapseScopeKey,
    collapsedFiles,
    onUpdateCollapsedFiles,
    remainingFileCount,
    loadNextFiles,
    isRefreshingDiff,
    requestFile,
    lazySource: lazySource !== null,
  });
  const diffLineStatValue = sourceLineStat ?? diffLineStat;
  const renderLoadingBoundary = () =>
    remainingFileCount > 0 ? (
      <DiffFileLoadingBoundary load={loadNextFiles} count={remainingFileCount} />
    ) : null;
  // A tracked repository's file is named from the thread's folder; on disk it belongs to the
  // repository's own folder, which may sit outside the thread's.
  const repositoryFileTarget = (filePath: string) => {
    // A Git scope of a repository lists paths from that repository's folder.
    if (isGitSelection && gitRepository !== null) {
      return { path: filePath, insideThreadFolder: false, cwd: gitRepository.cwd };
    }
    const match = repositorySectionForPath(repositorySections, filePath);
    if (match === null) return null;
    return {
      path: match.path,
      insideThreadFolder: isRelativePathInsideFolder(match.section.relativePath),
      cwd: selectedTurn?.repositories?.find(
        (repository) => repository.repositoryPath === match.section.repositoryPath,
      )?.cwd,
    };
  };
  const openDiffFile = (filePath: string) => {
    const repositoryFile = repositoryFileTarget(filePath);
    const outsideWorkspace = repositoryFile?.insideThreadFolder === false;
    onOpenFile({
      outsideWorkspace,
      filePath: outsideWorkspace ? repositoryFile.path : filePath,
      activeCwd: outsideWorkspace ? repositoryFile.cwd : activeCwd,
      repositoryRoot: repositoryFile ? undefined : diffPathRepositoryRoot,
    });
  };
  const selectGitRepository = (value: string) => {
    const nextPath = value === THREAD_FOLDER ? null : value;
    if (nextPath === (gitRepository?.repositoryPath ?? null)) return;
    setGitRepositoryPath(nextPath);
    // A commit or base ref of the repository being left means nothing in the next one.
    if (selectedCommitSha === null && rememberedBaseRef === null) return;
    selectBranchBaseRef(null);
    if (selectedGitScope === "unstaged") selectGitScope("unstaged");
  };
  const selectedTurnValue = selectedTurn ? `turn:${selectedTurn.runId}` : "";
  const selectedCommitValue = selectedCommitSha !== null ? `commit:${selectedCommitSha}` : "";
  const selectedScopeValue = toolCallSelection
    ? ""
    : selectedRunId === null
      ? selectedCommitValue || selectedGitScope
      : selectedTurn?.runId === latestTurn?.runId
        ? "latest"
        : selectedTurnValue;
  const selectRepository = (key: string) => {
    if (selectedTurn) {
      onSelectTurnRepository(selectedTurn.runId, key === ALL_REPOSITORIES ? null : key);
    }
  };
  const selectScopeValue = (value: string) => {
    if (value === "unstaged" || value === "branch") {
      selectGitScope(value);
    } else if (value === selectedCommitValue) {
      selectGitScope("branch");
    } else if (value.startsWith("commit:")) {
      onSelectCommit(value.slice("commit:".length));
    } else if (value === "latest") {
      if (latestTurn) selectTurn(latestTurn.runId);
    } else {
      const turn = orderedTurnDiffSummaries.find((summary) => `turn:${summary.runId}` === value);
      if (turn) selectTurn(turn.runId);
    }
  };

  // Two pickers leave no room for these in a phone-width panel, where a split view cannot fit anyway.
  const narrowHeaderHidden =
    repositorySections.length > 0 ? "@max-[30rem]/diff-header:hidden" : undefined;
  const fileTree = fileTreeOpen
    ? {
        resolvedTheme,
        ariaLabel: gt("{section} files", { section: reviewSectionTitle }),
        entries: fileTreeEntries,
        selectedPath: selectedFilePath,
        revealRequestId: selectedFileRevealRequestId,
        onSelectFile: revealDiffFile,
      }
    : undefined;

  const codeViewProps: DiffCodeViewProps = {
    environmentId: workspace?.environmentId,
    projectId: workspace?.projectId,
    viewerRef: attachCodeView,
    onScroll: codeViewScroll.onScroll,
    codeViewKey: codeViewMountKey,
    className: "h-full min-h-0 overflow-auto",
    files: codeViewFiles,
    pendingFiles,
    renderCodeViewFooter: renderLoadingBoundary,
    sectionId: reviewSectionId,
    sectionTitle: reviewSectionTitle,
    renderHeaderFilenameSuffix: (fileDiff) => {
      const path = resolveFileDiffPath(fileDiff);
      const state = fileStates.get(path);
      return (
        <DiffFileHeaderSuffix
          filePath={path}
          workspaceRoot={activeCwd}
          hasStat={fileStats.has(path)}
          error={state?.error ?? false}
          truncated={state?.truncated ?? false}
          onRetry={retry}
          onCopyError={onCopyPathError}
        />
      );
    },
    ...(lazySource
      ? {
          unsafeCSSExtra: "[data-additions-count], [data-deletions-count] { display: none; }",
          renderHeaderMetadata: (fileDiff: FileDiffMetadata) => {
            const stat = fileStats.get(resolveFileDiffPath(fileDiff));
            return stat ? (
              <DiffStatLabel additions={stat.additions} deletions={stat.deletions} />
            ) : null;
          },
        }
      : {}),
    onFileCollapsedChange: setDiffFileCollapsed,
    renderHeaderPrefix: (fileDiff, fileKey, collapsed) => {
      return (
        <DiffFileCollapseToggle
          filePath={resolveFileDiffPath(fileDiff)}
          fileKey={fileKey}
          collapsed={collapsed}
          onToggle={toggleDiffFileCollapsed}
          {...(fileDiff.cacheKey?.endsWith(":pending") && !collapsedDiffFileKeys.has(fileKey)
            ? {
                load: () => requestFile(resolveFileDiffPath(fileDiff)),
              }
            : {})}
        />
      );
    },
    options: {
      diffStyle: diffLayout === "split" ? "split" : "unified",
      lineDiffType: "none",
      overflow: wordWrap ? "wrap" : "scroll",
      theme: resolveDiffThemeName(resolvedTheme),
      preferredHighlighter: PREFERRED_HIGHLIGHTER,
      themeType: resolvedTheme,
      stickyHeaders: true,
      onPostRender: flushCodeView,
      ...(currentLoadDiffFiles ? { loadDiffFiles } : {}),
    },
  };

  return {
    scopeControls: {
      baseRefChoices,
      baseRefItems,
      baseRefQuery,
      branchCommits,
      branchCommitsQuery,
      canReadFiles,
      canSelectBranchBase,
      commitLinkIdentity,
      comparisonBaseRef,
      comparisonHeadRef,
      fileAccess,
      filteredBaseRefItems,
      gitRepositories,
      gitRepository,
      gt,
      headerCommitSha,
      isGitSelection,
      messages,
      openCommitUrl,
      orderedTurnDiffSummaries,
      repositorySections,
      selectBranchBaseRef,
      selectGitRepository,
      selectRepository,
      selectScopeValue,
      selectedBaseRef,
      selectedCommitSha,
      selectedCommitUrl,
      selectedCommitValue,
      selectedScopeLabel,
      selectedScopeValue,
      selectedSection,
      selectedTurnValue,
      setBaseRefQuery,
      setOpenCommitMenu,
      settings,
      threadFolderIsRepo,
      threadFolderName,
      turnDiffsOnly,
      valueForBaseRefChoice,
      ALL_REPOSITORIES,
      AUTOMATIC_BASE_REF,
      THREAD_FOLDER,
    },
    displayControls: {
      allDiffFilesCollapsed,
      canRefreshGitDiff,
      codeViewFiles,
      diffFileKeys,
      diffIgnoreWhitespace,
      diffLayout,
      diffLineStat: diffLineStatValue,
      fileTreeOpen,
      gt,
      headerCommitSha,
      hideTestFiles,
      isGitSelection,
      isRefreshingDiff,
      narrowHeaderHidden,
      onDiffLayout,
      onIgnoreWhitespace,
      refreshDiffFromUserAction,
      selectedGitSource,
      setFileTreeOpen,
      setHideTestFiles,
      setWordWrapOverride,
      testFileCount,
      toggleDiffFileCollapse,
      wordWrap,
    },
    body: {
      activeCwd,
      canReadFiles,
      codeViewMountKey,
      codeViewProps,
      diffPathRepositoryRoot,
      fileAccess,
      fileTree,
      gt,
      hasNoNetChanges,
      hasRepositoryChanges,
      isGitRepo,
      isGitSelection,
      isLoadingSelectedPatch,
      isSelectedPatchTruncated,
      lazySource,
      omittedToolCallFiles,
      onFileContextMenu,
      openDiffFile,
      orderedTurnDiffSummaries,
      preview,
      recordedToolCallFileCount,
      renderCodeView,
      renderFileTree,
      renderablePatch,
      repositoryFileTarget,
      selectedGitScope,
      selectedGitSource,
      selectedPatchError,
      selectedRunId,
      selectedTurn,
      toggleDiffFileCollapsed,
      toolCallPreview,
      toolCallSelection,
      wordWrap,
      workspace,
    },
  };
}
