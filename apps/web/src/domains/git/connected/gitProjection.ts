import { msg } from "gt-react";
import type { EnvironmentThreadShell } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import type {
  BotId,
  ConversationId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { DiffResourceRef, type DiffScope } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import type {
  ReviewBranchCommitsResult,
  ReviewDiffPreviewSource,
  TaskFolder,
  VcsRef,
  VcsStatusResult,
} from "@exodus/contracts/workspace";
import { serializeComposerFileLink } from "@exodus/shared/composerTrigger";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import type { InteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { m, type MessageResolver } from "~/i18n/messages";

import type {
  GitBranchItem,
  GitCommitDetail,
  GitCommitSummary,
  GitWorkspaceCopy,
} from "../workbench/gitWorkbenchTypes";
import { mapReviewSourceToDiffFiles } from "./gitDiffMapping";

export type GitProjectScope =
  | { readonly status: "loading" }
  | {
      readonly status: "missing_project";
      readonly reason: "no_project_id" | "not_found";
    }
  | { readonly status: "scratch_project"; readonly project: EnvironmentProject }
  | {
      readonly status: "ready";
      readonly project: EnvironmentProject;
      readonly environmentId: EnvironmentId;
      readonly cwd: string;
    };

export type GitWorkspaceThreadShell = Pick<
  EnvironmentThreadShell,
  "id" | "projectId" | "title" | "branch" | "worktreePath" | "runtime"
> & {
  readonly modelSelection?: { readonly model?: string | undefined } | undefined;
};

export interface GitWorkspaceCopyEntry {
  readonly copy: GitWorkspaceCopy;
  readonly worktreePath: string;
  readonly workItemId: WorkItemId | null;
  readonly threadId: ThreadId | null;
  readonly canCleanup: boolean;
}

export interface DeriveGitWorkspaceCopiesInput {
  readonly projectId: ProjectId;
  readonly mainCwd: string;
  readonly mainBranch: string | null;
  readonly mainChangedFilesCount?: number | undefined;
  readonly vcsRefs?: ReadonlyArray<VcsRef> | null | undefined;
  readonly domainState?: DomainProjectionState | null | undefined;
  readonly threadShells?: ReadonlyArray<GitWorkspaceThreadShell> | undefined;
  readonly taskFoldersByPath?: ReadonlyMap<string, TaskFolder | null> | undefined;
  readonly resolve?: MessageResolver | undefined;
}

export type TurnRangeThreadResolution =
  | { readonly status: "ready"; readonly threadId: ThreadId }
  | { readonly status: "unavailable" };

const TRAILING_SEPARATORS_PATTERN = /[\\/]+$/;
const CUSTOM_PORTRAIT_URL_PATTERN = /^(?:https?:\/\/|blob:|data:image\/|file:\/\/|\/|\.\.?\/)/i;

/** Normalizes slash styles and trims trailing separators (keeping root `/`). */
export function normalizeGitPath(value: string): string {
  const replaced = value.trim().replaceAll("\\", "/");
  if (replaced === "/") return "/";
  return replaced.replace(TRAILING_SEPARATORS_PATTERN, "");
}

/** Resolves whether a requested projectId maps to an editable Git-eligible project root. */
export function resolveGitProjectScope(input: {
  readonly projectId: ProjectId | null | undefined;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectsReady: boolean;
  readonly environmentId?: EnvironmentId | null | undefined;
}): GitProjectScope {
  if (!input.projectId) {
    return { status: "missing_project", reason: "no_project_id" };
  }

  const project = input.projects.find(
    (candidate) =>
      candidate.id === input.projectId &&
      (input.environmentId === undefined || candidate.environmentId === input.environmentId),
  );

  if (!project) {
    return input.projectsReady
      ? { status: "missing_project", reason: "not_found" }
      : { status: "loading" };
  }

  if (project.isScratch === true || project.workspaceRoot.trim().length === 0) {
    return { status: "scratch_project", project };
  }

  return {
    status: "ready",
    project,
    environmentId: project.environmentId,
    cwd: project.workspaceRoot,
  };
}

function resolveBranchFallbackFromRefs(
  refs: ReadonlyArray<VcsRef> | null | undefined,
  mainCwd: string,
): string {
  if (!refs || refs.length === 0) return "HEAD";
  const normalizedMain = normalizeGitPath(mainCwd);
  const matchingMain = refs.find(
    (ref) =>
      !ref.isRemote &&
      ref.worktreePath !== null &&
      normalizeGitPath(ref.worktreePath) === normalizedMain,
  );
  if (matchingMain) return matchingMain.name;
  const currentRef = refs.find((ref) => !ref.isRemote && ref.current);
  if (currentRef) return currentRef.name;
  const defaultRef = refs.find((ref) => !ref.isRemote && ref.isDefault);
  return defaultRef?.name ?? "HEAD";
}

function findLatestAttemptForWorkItem(
  workItemId: WorkItemId,
  currentAttemptId: WorkAttemptId | null,
  workAttempts: DomainProjectionState["workAttempts"],
) {
  if (currentAttemptId && workAttempts[currentAttemptId]) {
    return workAttempts[currentAttemptId];
  }
  let latest: DomainProjectionState["workAttempts"][WorkAttemptId] | undefined;
  for (const attempt of Object.values(workAttempts)) {
    if (attempt.workItemId !== workItemId) continue;
    if (!latest || attempt.attemptOrdinal > latest.attemptOrdinal) {
      latest = attempt;
    }
  }
  return latest;
}

function resolveWorkerWorktreePath(input: {
  readonly normalizedMain: string;
  readonly candidatePath: string | null;
  readonly taskFoldersByPath?: ReadonlyMap<string, TaskFolder | null> | undefined;
}): string | null {
  const rawPath = input.candidatePath;
  if (!rawPath) return null;
  const normalized = normalizeGitPath(rawPath);
  if (!normalized) return null;
  const taskFolder =
    input.taskFoldersByPath?.get(rawPath) ?? input.taskFoldersByPath?.get(normalized);
  if (taskFolder) {
    const repo = taskFolder.repositories.find(
      (candidate) => normalizeGitPath(candidate.repositoryPath) === input.normalizedMain,
    );
    if (repo && normalizeGitPath(repo.worktreePath) !== input.normalizedMain) {
      return repo.worktreePath;
    }
    if (
      taskFolder.projectIsWorktree &&
      normalizeGitPath(taskFolder.projectRoot) === input.normalizedMain &&
      normalizeGitPath(taskFolder.projectPath) !== input.normalizedMain
    ) {
      return taskFolder.projectPath;
    }
  }
  return normalized !== input.normalizedMain ? rawPath : null;
}

function isWorkItemActive(status: string): boolean {
  return status === "open" || status === "running" || status === "waiting";
}

function isThreadShellRunning(shell: GitWorkspaceThreadShell | undefined): boolean {
  const status = shell?.runtime?.status;
  return (
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

function resolveAvatarPortraitSrc(avatar: string | null | undefined): string | undefined {
  const trimmed = avatar?.trim();
  if (!trimmed) return undefined;
  const catalogEntry =
    getNeighborAvatarById(trimmed) ?? getNeighborAvatarById(trimmed.toLowerCase());
  if (catalogEntry) return catalogEntry.headshot.src;
  return CUSTOM_PORTRAIT_URL_PATTERN.test(trimmed) ? trimmed : undefined;
}

function resolveBotCopyMetadata(
  domainState: DomainProjectionState | null | undefined,
  botId: BotId,
): {
  readonly name?: string | undefined;
  readonly portraitSrc?: string | undefined;
  readonly model?: string | undefined;
} {
  const bot = domainState?.bots[botId];
  if (!bot) return {};
  return {
    name: bot.name,
    portraitSrc: resolveAvatarPortraitSrc(bot.avatar),
    model: bot.defaultModel?.model ?? undefined,
  };
}

/**
 * Derives workspace copy options for GitWorkbench & WorkspaceCopySelector:
 * main project checkout first, followed by active/present Worker isolated worktrees.
 */
export function deriveGitWorkspaceCopies(
  input: DeriveGitWorkspaceCopiesInput,
): readonly GitWorkspaceCopyEntry[] {
  const resolve = input.resolve ?? m;
  const normalizedMain = normalizeGitPath(input.mainCwd);
  const refs = input.vcsRefs ?? undefined;
  const resolvedMainBranch =
    input.mainBranch?.trim() || resolveBranchFallbackFromRefs(refs, input.mainCwd);

  const entries: GitWorkspaceCopyEntry[] = [
    {
      copy: {
        id: `main:${normalizedMain}`,
        kind: "main",
        label: resolvedMainBranch,
        branch: resolvedMainBranch,
        worktreePath: input.mainCwd,
        changedFilesCount: input.mainChangedFilesCount ?? null,
      },
      worktreePath: input.mainCwd,
      workItemId: null,
      threadId: null,
      canCleanup: false,
    },
  ];

  const worktreeRefsByPath = new Map<string, VcsRef>();
  for (const ref of refs ?? []) {
    if (ref.isRemote || !ref.worktreePath) continue;
    const normalized = normalizeGitPath(ref.worktreePath);
    if (normalized !== normalizedMain) {
      worktreeRefsByPath.set(normalized, ref);
    }
  }

  const threadById = new Map<ThreadId, GitWorkspaceThreadShell>();
  const threadByWorktree = new Map<string, GitWorkspaceThreadShell>();
  for (const shell of input.threadShells ?? []) {
    threadById.set(shell.id, shell);
    if (shell.worktreePath) {
      threadByWorktree.set(normalizeGitPath(shell.worktreePath), shell);
    }
  }

  const seenPaths = new Set<string>([normalizedMain]);

  if (input.domainState) {
    const workItems = Object.values(input.domainState.workItems).toSorted((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    for (const item of workItems) {
      const attempt = findLatestAttemptForWorkItem(
        item.workItemId,
        item.currentAttemptId,
        input.domainState.workAttempts,
      );
      const binding = attempt ? input.domainState.bindings[attempt.bindingId] : undefined;
      const matchesProject =
        item.projectId === input.projectId || binding?.projectId === input.projectId;
      if (!matchesProject) continue;

      const shell = attempt ? threadById.get(attempt.childThreadId) : undefined;
      const resolvedPath = resolveWorkerWorktreePath({
        normalizedMain,
        candidatePath: shell?.worktreePath ?? null,
        taskFoldersByPath: input.taskFoldersByPath,
      });
      if (!resolvedPath) continue;

      const normalizedPath = normalizeGitPath(resolvedPath);
      if (seenPaths.has(normalizedPath)) continue;

      const refForPath = worktreeRefsByPath.get(normalizedPath);
      if (!isWorkItemActive(item.status) && refs !== undefined && !refForPath) continue;

      seenPaths.add(normalizedPath);
      const branch = shell?.branch ?? refForPath?.name ?? "detached";
      const taskLabel = (item.title ?? item.goal).trim();
      const botMeta = resolveBotCopyMetadata(input.domainState, item.responsibleBotId);
      const running = item.status === "running" || isThreadShellRunning(shell);

      entries.push({
        copy: {
          id: `isolated:${normalizedPath}`,
          kind: "isolated",
          label: resolve(msg("Worker: {task} · {branch}", { task: taskLabel, branch })),
          branch,
          worktreePath: resolvedPath,
          changedFilesCount: null,
          workerId: item.workItemId,
          workerRunning: running,
          ...((shell?.modelSelection?.model ?? botMeta.model)
            ? { workerModel: (shell?.modelSelection?.model ?? botMeta.model)! }
            : {}),
          ...(botMeta.name !== undefined ? { responsibleBotName: botMeta.name } : {}),
          ...(botMeta.portraitSrc !== undefined
            ? { responsibleBotPortraitSrc: botMeta.portraitSrc }
            : {}),
        },
        worktreePath: resolvedPath,
        workItemId: item.workItemId,
        threadId: shell?.id ?? attempt?.childThreadId ?? null,
        canCleanup: !running,
      });
    }
  }

  for (const [normalizedPath, ref] of worktreeRefsByPath) {
    if (seenPaths.has(normalizedPath)) continue;
    const shell = threadByWorktree.get(normalizedPath);
    if (shell && shell.projectId !== input.projectId) continue;

    seenPaths.add(normalizedPath);
    const branch = shell?.branch ?? ref.name;
    const running = isThreadShellRunning(shell);
    const shellTitle = shell?.title?.trim();
    const label = shellTitle
      ? resolve(msg("Worker: {task} · {branch}", { task: shellTitle, branch }))
      : branch;

    entries.push({
      copy: {
        id: `isolated:${normalizedPath}`,
        kind: "isolated",
        label,
        branch,
        worktreePath: ref.worktreePath ?? normalizedPath,
        changedFilesCount: null,
        workerRunning: running,
      },
      worktreePath: ref.worktreePath ?? normalizedPath,
      workItemId: null,
      threadId: shell?.id ?? null,
      canCleanup: !running,
    });
  }

  return entries;
}

/** Maps VCS refs + active status into local and remote branch items. */
export function mapVcsRefsToBranches(
  refs: ReadonlyArray<VcsRef> | null | undefined,
  status: VcsStatusResult | null | undefined,
): readonly GitBranchItem[] {
  if (!refs || refs.length === 0) return [];
  const activeBranchName = status?.refName ?? null;
  return refs.map((ref) => {
    const kind = ref.isRemote ? "remote" : "local";
    const isCurrent = kind === "local" && (status ? ref.name === activeBranchName : ref.current);
    return {
      name: ref.name,
      kind,
      isCurrent,
      ...(isCurrent && status && status.hasUpstream
        ? { ahead: status.aheadCount, behind: status.behindCount }
        : {}),
    };
  });
}

/** Maps ReviewBranchCommitsResult into GitCommitSummary items for GitGraphView. */
export function mapBranchCommitsToSummaries(
  result: ReviewBranchCommitsResult | null | undefined,
  currentBranch: string | null | undefined,
): readonly GitCommitSummary[] {
  if (!result || result.commits.length === 0) return [];
  return result.commits.map((commit): GitCommitSummary => {
    return {
      hash: commit.sha,
      shortHash: commit.sha.slice(0, 7),
      subject: commit.subject,
      authorName: commit.authorName,
      timestamp: commit.committedAt,
      parents: commit.parents,
      isHead: commit.isHead,
      refs:
        commit.refs ??
        (commit.isHead && currentBranch ? [{ name: currentBranch, kind: "head" as const }] : []),
    };
  });
}

/** Builds a GitCommitDetail view model from a commit summary and review diff source. */
export function buildGitCommitDetail(input: {
  readonly commit: GitCommitSummary;
  readonly source: ReviewDiffPreviewSource | null | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly omittedPatchLabel?: string | undefined;
}): GitCommitDetail {
  const files = input.source
    ? mapReviewSourceToDiffFiles(input.source, {
        idPrefix: `commit:${input.commit.hash}`,
        omittedPatchLabel: input.omittedPatchLabel,
      })
    : [];
  return {
    commit: input.source?.commitBody
      ? { ...input.commit, body: input.source.commitBody }
      : input.commit,
    files,
    loading: input.loading,
    error: input.error,
  };
}

/** Resolves the threadId associated with a conversation + project for turn-range diffs. */
export function resolveTurnRangeThreadId(input: {
  readonly domainState: DomainProjectionState | null | undefined;
  readonly conversationId: ConversationId;
  readonly projectId: ProjectId;
  readonly environmentId?: EnvironmentId;
  readonly turn?: Extract<DiffScope, { kind: "turn" }>;
}): TurnRangeThreadResolution {
  const { domainState, conversationId, projectId, turn } = input;
  if (!domainState) return { status: "unavailable" };
  if (turn) {
    const binding = domainState.bindings[turn.bindingId];
    if (
      !binding ||
      binding.status !== "valid" ||
      binding.threadId !== turn.threadId ||
      binding.generation !== turn.bindingGeneration ||
      binding.projectId !== projectId ||
      turn.environmentId !== input.environmentId ||
      binding.conversationId !== conversationId ||
      turn.conversationId !== conversationId
    )
      return { status: "unavailable" };
    return { status: "ready", threadId: binding.threadId };
  }
  // An unpinned range must not silently pick a different project, Room member or generation.
  const matches = Object.values(domainState.bindings).filter(
    (binding) => binding.conversationId === conversationId && binding.projectId === projectId,
  );
  const only = matches.length === 1 ? matches[0] : undefined;
  return only?.status === "valid"
    ? { status: "ready", threadId: only.threadId }
    : { status: "unavailable" };
}

/** Formats a repository file path as a structured composer mention link. */
export function formatChatFileReference(filePath: string): string {
  const trimmed = filePath.trim();
  if (trimmed.length === 0) return "";
  return serializeComposerFileLink(trimmed);
}

/** Formats a commit SHA (with optional subject) for insertion into a conversation draft. */
export function formatChatCommitReference(commitSha: string, subject?: string): string {
  const trimmedSha = commitSha.trim();
  if (trimmedSha.length === 0) return "";
  const trimmedSubject = subject?.trim();
  return trimmedSubject ? `commit ${trimmedSha} (${trimmedSubject})` : `commit ${trimmedSha}`;
}

/** Appends a reference token to an existing draft text without duplicating leading whitespace. */
export function appendDraftReference(existingText: string, reference: string): string {
  const trimmedRef = reference.trim();
  if (trimmedRef.length === 0) return existingText;
  if (existingText.trim().length === 0) return trimmedRef;
  return /\s$/.test(existingText)
    ? `${existingText}${trimmedRef}`
    : `${existingText} ${trimmedRef}`;
}

/**
 * Writes a formatted reference strictly into the currently active target's draft.
 * Never alters `activeTarget`, active Bot/Room, or working directory, and never auto-sends.
 */
export function appendReferenceToActiveTargetDraft(
  store: Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText">,
  reference: string,
): ConversationId | null {
  const target = store.getActiveTarget();
  if (!target) return null;

  const existingText = store.getDraft(target.conversationId)?.text ?? "";
  const nextText = appendDraftReference(existingText, reference);
  if (nextText === existingText && existingText.trim().length > 0) return null;

  store.setDraftText(target.conversationId, nextText);
  return target.conversationId;
}

export type DraftReferenceStore = Pick<
  InteractionTargetStore,
  "getActiveTarget" | "getDraft" | "setDraftText"
> &
  Partial<Pick<InteractionTargetStore, "setDraftSelection">>;

/**
 * Attaches a structured file draft selection chip to the active conversation draft,
 * falling back to text insertion when only text draft mutation is available.
 */
export function attachFileReferenceToActiveTargetDraft(
  store: DraftReferenceStore,
  projectId: ProjectId | null,
  filePath: string,
): ConversationId | null {
  const trimmed = filePath.trim();
  if (trimmed.length === 0) return null;
  const target = store.getActiveTarget();
  if (!target) return null;

  if (projectId !== null && typeof store.setDraftSelection === "function") {
    const filename = trimmed.replaceAll("\\", "/").split("/").at(-1) || trimmed;
    store.setDraftSelection(target.conversationId, {
      resource: { kind: "file", projectId, path: trimmed },
      label: filename,
      excerpt: trimmed,
    });
    return target.conversationId;
  }

  const reference = formatChatFileReference(trimmed);
  return reference ? appendReferenceToActiveTargetDraft(store, reference) : null;
}

/**
 * Attaches a structured commit draft selection chip to the active conversation draft,
 * falling back to text insertion when only text draft mutation is available.
 */
export function attachCommitReferenceToActiveTargetDraft(
  store: DraftReferenceStore,
  projectId: ProjectId | null,
  commitSha: string,
  subject?: string,
): ConversationId | null {
  const trimmedSha = commitSha.trim();
  if (trimmedSha.length === 0) return null;
  const target = store.getActiveTarget();
  if (!target) return null;

  if (projectId !== null && typeof store.setDraftSelection === "function") {
    const shortSha = trimmedSha.slice(0, 7);
    const trimmedSubject = subject?.trim();
    const label = trimmedSubject ? `${shortSha} · ${trimmedSubject}` : `commit ${shortSha}`;
    store.setDraftSelection(target.conversationId, {
      resource: {
        kind: "diff",
        projectId,
        scope: { kind: "commit", commitSha: trimmedSha },
      },
      label,
      excerpt: trimmedSubject || trimmedSha,
    });
    return target.conversationId;
  }

  const reference = formatChatCommitReference(trimmedSha, subject);
  return reference ? appendReferenceToActiveTargetDraft(store, reference) : null;
}

const isDiffReference = Schema.is(DiffResourceRef);

/** A historical file is not the current project file. Preserve the exact revision in the draft. */
export function attachHistoricalFileToActiveTargetDraft(
  store: DraftReferenceStore,
  projectId: ProjectId,
  scope: Extract<DiffScope, { kind: "commit" | "turn" }>,
  path: string,
): ConversationId | null {
  const target = store.getActiveTarget();
  const resource = { kind: "diff" as const, projectId, scope: { ...scope, path } };
  if (!target || !isDiffReference(resource)) return null;
  const version = scope.kind === "commit" ? scope.commitSha : scope.runId;
  const excerpt = `${scope.kind} ${version} · ${path}`;
  if (!store.setDraftSelection) return appendReferenceToActiveTargetDraft(store, excerpt);
  store.setDraftSelection(target.conversationId, {
    resource,
    label: `${version.slice(0, 7)} · ${path}`,
    excerpt,
  });
  return target.conversationId;
}
