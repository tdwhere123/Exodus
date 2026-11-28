import type {
  CheckpointDiffTarget,
  ThreadCheckpointSummary,
  threadChangedRepositories,
} from "@exodus/client-runtime/execution";
import type { EnvironmentId, ProjectId, RunId } from "@exodus/contracts/protocol/identity";
import type { ClientSettings } from "@exodus/contracts/host/settings";
import type { ReactNode } from "react";
import type { useOpenLink } from "~/browser/useOpenLink";
import type { useFileContextMenuHandler } from "~/fileContextMenu";
import type { useProject } from "~/state/entities";
import type { useFilesystemReadAccess } from "~/state/filesystem";
import type { useTurnItemDetail } from "~/state/queries";
import type { DiffCodeViewProps } from "~/domains/git/core/diff/DiffCodeView";

export type DiffSelection =
  | { kind: "tool-call"; identity: string }
  | { kind: "branch"; baseRef: string | null }
  | { kind: "unstaged" }
  | { kind: "commit"; sha: string; baseRef: string | null }
  | {
      kind: "turn";
      turnId: RunId;
      filePath: string | null;
      revealRequestId: number;
      repository?: string;
    };

export interface ConnectedDiffPanelProps {
  visible: boolean;
  workspaceMutationId: string | null;
  resolvedTheme: "light" | "dark";
  settings: Pick<
    ClientSettings,
    "diffFilesCollapsed" | "diffLayout" | "timestampFormat" | "wordWrap"
  >;
  diffIgnoreWhitespace: boolean;
  onIgnoreWhitespace: (value: boolean) => void;
  onDiffLayout: (value: ClientSettings["diffLayout"]) => void;
  fileAccess: ReturnType<typeof useFilesystemReadAccess>;
  workspace: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
  } | null;
  project: ReturnType<typeof useProject>;
  changedRepositories: ReturnType<typeof threadChangedRepositories>;
  turnDiffSummaries: ReadonlyArray<ThreadCheckpointSummary>;
  checkpointTarget: Pick<CheckpointDiffTarget, "environmentId" | "threadId">;
  toolCallDetail: Pick<ReturnType<typeof useTurnItemDetail>, "data" | "error" | "isPending">;
  selection: DiffSelection;
  rememberedBaseRef: string | null;
  sessionKey: string | null;
  collapsedFiles: Readonly<Record<string, ReadonlySet<string>>>;
  onUpdateCollapsedFiles: (
    key: string,
    defaults: ReadonlySet<string>,
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
  onReconcileTurns: (turns: ReadonlyArray<RunId>) => void;
  onSelectTurn: (turn: RunId) => void;
  onSelectGitScope: (scope: "branch" | "unstaged") => void;
  onSelectBranchBase: (baseRef: string | null) => void;
  onSelectTurnRepository: (turn: RunId, repository: string | null) => void;
  onSelectCommit: (sha: string) => void;
  openLink: ReturnType<typeof useOpenLink>;
  onCopyPathError?: (error: Error, anchor: HTMLButtonElement) => void;
  onFileContextMenu: ReturnType<typeof useFileContextMenuHandler>;
  onOpenFile: (input: {
    filePath: string;
    activeCwd: string | undefined;
    repositoryRoot: string | undefined;
    outsideWorkspace: boolean;
  }) => void;
  renderShell?: (header: ReactNode, children: ReactNode) => ReactNode;
  renderFileTree?: (children: ReactNode) => ReactNode;
  renderCodeView?: (props: DiffCodeViewProps) => ReactNode;
}
