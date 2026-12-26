import type { ReactNode } from "react";

import type { DiffSurfaceAppearance, DiffSurfaceFile } from "../diff-surface/diffSurfaceTypes";

export type GitWorkbenchTab = "changes" | "graph";

export type GitBranchScope = "local" | "remote";

export type GitChangeSection = "conflicts" | "staged" | "unstaged";

export type GitDiscardScope = "worktree" | "all";

export interface GitChangeFile extends DiffSurfaceFile {
  readonly section?: GitChangeSection | undefined;
  readonly staged?: boolean | undefined;
  readonly unstaged?: boolean | undefined;
  readonly untracked?: boolean | undefined;
  readonly stateDigest?: string | undefined;
}

export interface GitChangePreview {
  readonly fileId: string;
  readonly file: DiffSurfaceFile | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRetry: () => void;
}

export interface GitBranchItem {
  readonly name: string;
  readonly kind: GitBranchScope;
  readonly isCurrent?: boolean | undefined;
  readonly ahead?: number | undefined;
  readonly behind?: number | undefined;
}

export interface GitCommitRef {
  readonly name: string;
  readonly kind: "local" | "remote" | "tag" | "head";
}

export interface GitCommitSummary {
  readonly hash: string;
  readonly shortHash: string;
  readonly parents: ReadonlyArray<string>;
  readonly subject: string;
  readonly body?: string | undefined;
  readonly authorName: string;
  readonly authorEmail?: string | undefined;
  readonly timestamp: string;
  readonly refs?: ReadonlyArray<GitCommitRef> | undefined;
  readonly isHead?: boolean | undefined;
}

export interface GitCommitDetail {
  readonly commit: GitCommitSummary;
  readonly files: ReadonlyArray<DiffSurfaceFile>;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
}

export interface GitCommitSubmitPayload {
  readonly message: string;
  readonly amend: boolean;
  readonly stageAll: boolean;
}

export interface GitWorkspaceCopy {
  readonly id: string;
  readonly kind: "main" | "isolated";
  readonly branch: string;
  readonly label?: string;
  readonly worktreePath: string;
  readonly changedFilesCount: number | null;
  readonly workerId?: string;
  readonly workerRunning?: boolean;
  readonly workerModel?: string | undefined;
  readonly responsibleBotName?: string;
  readonly responsibleBotPortraitSrc?: string;
}

export type GitHistoryTail =
  | { readonly kind: "more" | "retry" | "changed"; readonly onAction: () => void }
  | { readonly kind: "loading" };

export interface GitWorkbenchProps {
  readonly workspaceCopies?: readonly GitWorkspaceCopy[];
  readonly activeWorkspaceCopyId?: string;
  readonly onSelectWorkspaceCopy?: (copyId: string) => void;
  readonly onOpenCopyWorker?: (workerId: string) => void;
  readonly onMergeWorkspaceCopy?: (copyId: string) => void;
  readonly onCleanupWorkspaceCopy?: (copyId: string) => void;
  readonly onBringToConversation?: ((filePath: string) => void) | undefined;
  readonly onBringCommitToConversation?: ((commitSha: string) => void) | undefined;
  readonly activeTab?: GitWorkbenchTab | undefined;
  readonly defaultTab?: GitWorkbenchTab | undefined;
  readonly onTabChange?: ((tab: GitWorkbenchTab) => void) | undefined;
  readonly currentBranch?: string | null | undefined;
  readonly aheadCount?: number | undefined;
  readonly behindCount?: number | undefined;
  readonly hasPrimaryRemote?: boolean | undefined;
  readonly hasUpstream?: boolean | undefined;
  readonly isSyncing?: boolean | undefined;
  readonly onPull?: (() => void) | undefined;
  readonly onPush?: (() => void) | undefined;
  readonly onSwitchBranch?: ((branchName: string) => void) | undefined;
  readonly branches?: ReadonlyArray<GitBranchItem> | undefined;
  readonly isRefreshing?: boolean | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly headerExtra?: ReactNode | undefined;
  readonly conflicts?: ReadonlyArray<GitChangeFile> | undefined;
  readonly staged?: ReadonlyArray<GitChangeFile> | undefined;
  readonly unstaged?: ReadonlyArray<GitChangeFile> | undefined;
  readonly selectedChangeFileId?: string | null | undefined;
  readonly selectedChangePreview?: GitChangePreview | undefined;
  readonly onSelectChangeFile?: ((file: GitChangeFile) => void) | undefined;
  readonly commitMessage?: string | undefined;
  readonly onCommitMessageChange?: ((message: string) => void) | undefined;
  readonly amend?: boolean | undefined;
  readonly onAmendChange?: ((amend: boolean) => void) | undefined;
  readonly isCommitting?: boolean | undefined;
  readonly onCommit?: ((payload: GitCommitSubmitPayload) => void) | undefined;
  readonly onStageFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onUnstageFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onDiscardFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onStageAll?: (() => void) | undefined;
  readonly onUnstageAll?: (() => void) | undefined;
  readonly onOpenFile?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onCopyPath?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onReleaseWidth?: (() => void) | undefined;
  readonly onRequestWiden?: ((minWidthPx: number) => void) | undefined;
  readonly commits?: ReadonlyArray<GitCommitSummary> | undefined;
  readonly historyLoading?: boolean;
  readonly historyError?: string | null;
  readonly historyTruncated?: boolean;
  readonly historyTail?: GitHistoryTail | undefined;
  readonly branchScope?: GitBranchScope | undefined;
  readonly onBranchScopeChange?: ((scope: GitBranchScope) => void) | undefined;
  readonly selectedBranchFilter?: string | null | undefined;
  readonly onSelectBranchFilter?: ((branchName: string | null) => void) | undefined;
  readonly selectedCommitHash?: string | null | undefined;
  readonly onSelectCommit?: ((hash: string | null) => void) | undefined;
  readonly commitDetail?: GitCommitDetail | null | undefined;
  readonly onCopySha?: ((commit: GitCommitSummary) => void | Promise<void>) | undefined;
  readonly onCreateBranch?: ((commit: GitCommitSummary) => void) | undefined;
  readonly onCherryPick?: ((commit: GitCommitSummary) => void) | undefined;
  readonly onCheckoutCommit?: ((commit: GitCommitSummary) => void) | undefined;
  readonly appearance?: DiffSurfaceAppearance | undefined;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly actionError?: string | null | undefined;
  readonly onDismissActionError?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly emptyState?: ReactNode | undefined;
  readonly className?: string | undefined;
}
