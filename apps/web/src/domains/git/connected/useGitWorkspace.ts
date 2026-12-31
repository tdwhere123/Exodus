import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { TaskFolder } from "@exodus/contracts/workspace";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useState } from "react";

import type { SpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import {
  useAllEnvironmentProjectSnapshotsReady,
  useProjects,
  useQuietThreadShells,
} from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useProjectWorktreeBatch } from "~/environments/workBatch";
import { filesystemEnvironment } from "~/environments/workspace/filesystem";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { vcsEnvironment } from "~/environments/workspace/sourceControl";

import type { GitWorkbenchTab } from "../workbench/gitWorkbenchTypes";
import {
  deriveGitWorkspaceCopies,
  normalizeGitPath,
  resolveGitProjectScope,
  overlayPresentWorktreeMetadata,
  selectPresentWorktreeThreads,
  type GitWorkspaceThreadShell,
  type DraftReferenceStore,
} from "./gitProjection";

export interface UseGitWorkbenchOptions extends ViewProps<"git"> {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly focusedWorktreePath?: string | null | undefined;
  readonly interactionStore?: DraftReferenceStore | undefined;
  readonly spaceStore?:
    | Pick<SpaceStore, "openResourceInTemporaryLayer" | "getSnapshot" | "requestResourcesWidth">
    | undefined;
  readonly onOpenCopyWorker?: ((copyId: string) => void) | undefined;
  readonly onOpenFile?: ((filePath: string) => void) | undefined;
  readonly onRequestWiden?: ((minWidthPx: number) => void) | undefined;
}

const workerTaskFoldersAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const folders = new Map<string, TaskFolder | null>();
    if (key.length === 0) return folders;
    const parsed = JSON.parse(key) as {
      readonly environmentId: EnvironmentId;
      readonly paths: readonly string[];
    };
    for (const path of parsed.paths) {
      const result = get(
        filesystemEnvironment.taskFolder({
          environmentId: parsed.environmentId,
          input: { worktreePath: path },
        }),
      );
      if (result._tag !== "Success") continue;
      folders.set(path, result.value.taskFolder);
      folders.set(normalizeGitPath(path), result.value.taskFolder);
    }
    return folders;
  }).pipe(Atom.withLabel(`git-workbench:task-folders:${key}`)),
);

function useWorkerTaskFolders(
  environmentId: EnvironmentId | null,
  worktreePaths: ReadonlyArray<string>,
): ReadonlyMap<string, TaskFolder | null> {
  const key =
    environmentId === null || worktreePaths.length === 0
      ? ""
      : JSON.stringify({ environmentId, paths: worktreePaths });
  return useAtomValue(workerTaskFoldersAtom(key));
}

function useGitCopyEntries(input: {
  readonly readyEnvId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly mainCwd: string | null;
  readonly projectThreads: readonly GitWorkspaceThreadShell[];
  readonly visible: boolean;
}) {
  const { readyEnvId, projectId, mainCwd, projectThreads, visible } = input;
  const resolveMessages = useMessages();
  const domainProjection = useExodusDomainProjection(readyEnvId, [
    "bots",
    "workRevision",
    "workItems",
    "workAttempts",
    "workDeliveries",
    "bindings",
    "grants",
    "conversations",
    "projectGrantRequests",
  ]);
  const workerWorktrees: string[] = [];
  if (mainCwd !== null) {
    const normalizedMain = normalizeGitPath(mainCwd);
    const seen = new Set<string>([normalizedMain]);
    for (const shell of projectThreads) {
      if (shell.worktreePath === null) continue;
      const normalized = normalizeGitPath(shell.worktreePath);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      workerWorktrees.push(shell.worktreePath);
    }
  }
  const taskFoldersByPath = useWorkerTaskFolders(readyEnvId, workerWorktrees);
  const mainStatusQuery = useEnvironmentQuery(
    readyEnvId !== null && mainCwd !== null
      ? vcsEnvironment.status({
          environmentId: readyEnvId,
          input: { cwd: mainCwd, includeRemote: true },
        })
      : null,
    resolveMessages,
  );
  const mainRefsQuery = useEnvironmentQuery(
    readyEnvId !== null && mainCwd !== null
      ? vcsEnvironment.listRefs({
          environmentId: readyEnvId,
          input: { cwd: mainCwd, refKind: "all", includeMatchingRemoteRefs: true },
        })
      : null,
    resolveMessages,
  );
  const mainStatus = mainStatusQuery.data;
  const mainChangedFilesCount =
    mainStatusQuery.isSuccess && mainStatus?.isRepo
      ? mainStatus.workingTree.files.length
      : undefined;
  const copyInput =
    projectId !== null && mainCwd !== null
      ? {
          projectId,
          mainCwd,
          mainBranch: mainStatus?.refName ?? null,
          mainChangedFilesCount,
          vcsRefs: mainRefsQuery.data?.refs ?? null,
          refsVerified: mainRefsQuery.isSuccess && !mainRefsQuery.isPending,
          threadShells: projectThreads,
          taskFoldersByPath,
          resolve: resolveMessages,
        }
      : null;
  const present = copyInput?.refsVerified ? selectPresentWorktreeThreads(copyInput) : null;
  const metadata = useProjectWorktreeBatch(
    readyEnvId,
    projectId,
    present?.childThreadIds ?? [],
    domainProjection.state,
    visible && copyInput?.refsVerified === true && domainProjection.status === "ready",
    present?.witness ?? null,
  );
  const verified = metadata.status === "ready" ? metadata.items : [];
  const copyEntries = copyInput
    ? deriveGitWorkspaceCopies({
        ...copyInput,
        domainState:
          domainProjection.status === "ready"
            ? overlayPresentWorktreeMetadata(domainProjection.state, verified)
            : null,
        verifiedWorkDetails: verified,
        nonWorkerThreadIds: metadata.status === "ready" ? metadata.nonWorkerThreadIds : [],
      })
    : [];
  return { mainStatusQuery, mainRefsQuery, copyEntries };
}

/** Keep the selector and unsent text alive when the active worktree changes. */
export function useGitWorkspace(options: UseGitWorkbenchOptions) {
  const projects = useProjects();
  const projectsReady = useAllEnvironmentProjectSnapshotsReady();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const allThreadShells = useQuietThreadShells();
  const projectScope = resolveGitProjectScope({
    projectId: options.resource.projectId,
    projects,
    projectsReady,
    environmentId: options.environmentId ?? primaryEnvironmentId,
  });
  const readyEnvId = projectScope.status === "ready" ? projectScope.environmentId : null;
  const mainCwd = projectScope.status === "ready" ? projectScope.cwd : null;
  const projectId = projectScope.status === "ready" ? projectScope.project.id : null;
  const projectThreads =
    projectId === null
      ? []
      : allThreadShells.filter(
          (shell) => shell.environmentId === readyEnvId && shell.projectId === projectId,
        );
  const [selectedCopyState, setSelectedCopyState] = useState<{
    readonly requestedWorktreePath: string | null;
    readonly copyId: string | null;
  }>({
    requestedWorktreePath: options.focusedWorktreePath ?? null,
    copyId: null,
  });
  const [activeTab, setActiveTab] = useState<GitWorkbenchTab>("changes");
  const [messages, setMessages] = useState<Record<string, string>>({});
  const { copyEntries, mainStatusQuery, mainRefsQuery } = useGitCopyEntries({
    readyEnvId,
    projectId,
    mainCwd,
    projectThreads,
    visible: options.visible,
  });

  const requestedFocusPath = options.focusedWorktreePath ?? null;
  const userSelectedCopyId =
    selectedCopyState.requestedWorktreePath === requestedFocusPath
      ? selectedCopyState.copyId
      : null;

  const focusedCopyEntry =
    requestedFocusPath !== null
      ? (copyEntries.find(
          (entry) => normalizeGitPath(entry.worktreePath) === normalizeGitPath(requestedFocusPath),
        ) ?? null)
      : null;

  const activeCopyEntry =
    (userSelectedCopyId !== null
      ? copyEntries.find((entry) => entry.copy.id === userSelectedCopyId)
      : focusedCopyEntry) ??
    copyEntries[0] ??
    null;
  const activeCwd = activeCopyEntry?.worktreePath ?? mainCwd;
  const copyKey = JSON.stringify([readyEnvId, projectId, activeCwd]);
  return {
    copyKey,
    projectScope,
    readyEnvId,
    projectId,
    mainCwd,
    activeCwd,
    copyEntries,
    activeCopyEntry,
    mainStatusQuery,
    mainRefsQuery,
    activeTab,
    setActiveTab,
    selectCopy: (copyId: string | null) =>
      setSelectedCopyState({ requestedWorktreePath: requestedFocusPath, copyId }),
    commitMessage: messages[copyKey] ?? "",
    setCommitMessage: (message: string) =>
      setMessages((previous) => ({ ...previous, [copyKey]: message })),
  };
}
