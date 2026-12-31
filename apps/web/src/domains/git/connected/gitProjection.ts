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
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { WorkDetailFound } from "@exodus/contracts/work";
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
  readonly refsVerified?: boolean | undefined;
  readonly verifiedWorkDetails?: readonly WorkDetailFound[] | undefined;
  readonly nonWorkerThreadIds?: readonly ThreadId[] | undefined;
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

export function resolveWorkerWorktreePath(input: {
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

function indexLocalWorktreeRefs(refs: readonly VcsRef[] | undefined, normalizedMain: string) {
  const result = new Map<string, VcsRef>();
  for (const ref of refs ?? []) {
    if (ref.isRemote || !ref.worktreePath) continue;
    const path = normalizeGitPath(ref.worktreePath);
    if (path !== normalizedMain) result.set(path, ref);
  }
  return result;
}

function indexProjectWorktreeShells(input: DeriveGitWorkspaceCopiesInput, normalizedMain: string) {
  const byId = new Map<ThreadId, GitWorkspaceThreadShell>();
  const byPath = new Map<string, GitWorkspaceThreadShell | null>();
  for (const shell of input.threadShells ?? []) {
    if (shell.projectId !== input.projectId) continue;
    byId.set(shell.id, shell);
    const path = resolveWorkerWorktreePath({
      normalizedMain,
      candidatePath: shell.worktreePath,
      taskFoldersByPath: input.taskFoldersByPath,
    });
    if (!path) continue;
    const normalized = normalizeGitPath(path);
    byPath.set(normalized, byPath.has(normalized) ? null : shell);
  }
  return { byId, byPath };
}

/** Only query exact thread IDs associated with actual local Git refs. A changed witness
 *  discards in-flight metadata even when the selected Host and project stay the same.
 */
export function selectPresentWorktreeThreads(input: DeriveGitWorkspaceCopiesInput) {
  const normalizedMain = normalizeGitPath(input.mainCwd);
  const refs = indexLocalWorktreeRefs(input.vcsRefs ?? undefined, normalizedMain);
  const { byPath } = indexProjectWorktreeShells(input, normalizedMain);
  const candidates = [...byPath]
    .flatMap(([path, shell]) => {
      const ref = refs.get(path);
      return shell && ref ? [{ shell, path, ref }] : [];
    })
    .toSorted((a, b) => a.shell.id.localeCompare(b.shell.id));
  return {
    childThreadIds: candidates.map(({ shell }) => shell.id),
    witness: JSON.stringify([
      normalizedMain,
      candidates.map(({ shell, path, ref }) => [
        shell.id,
        shell.projectId,
        shell.worktreePath,
        path,
        ref.name,
        shell.branch,
        shell.runtime?.status,
      ]),
    ]),
  };
}

export function overlayPresentWorktreeMetadata(
  state: DomainProjectionState,
  details: readonly WorkDetailFound[],
): DomainProjectionState {
  if (details.length === 0) return state;
  const workItems = { ...state.workItems };
  const workAttempts = { ...state.workAttempts };
  const bindings = { ...state.bindings };
  for (const { workItem, currentAttempt, workerBinding } of details) {
    const live = workItems[workItem.workItemId];
    if (live && live.currentAttemptId !== workItem.currentAttemptId) continue;
    workItems[workItem.workItemId] ??= workItem;
    if (currentAttempt) workAttempts[currentAttempt.attemptId] ??= currentAttempt;
    if (workerBinding) bindings[workerBinding.bindingId] ??= workerBinding;
  }
  return { ...state, workItems, workAttempts, bindings };
}

type CopyContext = {
  readonly normalizedMain: string;
  readonly refs: ReadonlyMap<string, VcsRef>;
  readonly byId: ReadonlyMap<ThreadId, GitWorkspaceThreadShell>;
  readonly byPath: ReadonlyMap<string, GitWorkspaceThreadShell | null>;
  readonly resolve: MessageResolver;
  readonly refsVerified: boolean;
};

function appendWorkerCopies(
  input: DeriveGitWorkspaceCopiesInput,
  ctx: CopyContext,
  entries: GitWorkspaceCopyEntry[],
  seenPaths: Set<string>,
) {
  const state = input.domainState;
  if (!state) return;
  const verified = new Map(
    (input.verifiedWorkDetails ?? []).map((detail) => [detail.workItem.workItemId, detail]),
  );
  const workItems = Object.values(state.workItems).toSorted((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  for (const item of workItems) {
    const responsible = state.bots[item.responsibleBotId];
    if (
      !responsible ||
      responsible.lifecycle === "deleted" ||
      responsible.deletionBarrierAt != null
    )
      continue;
    const attempt = item.currentAttemptId ? state.workAttempts[item.currentAttemptId] : undefined;
    if (
      !attempt ||
      attempt.workItemId !== item.workItemId ||
      (item.targetEnvironmentId ?? "local") !== "local" ||
      (attempt.targetEnvironmentId ?? "local") !== "local" ||
      item.remoteProjectId != null ||
      attempt.remoteProjectId != null
    )
      continue;
    const binding = state.bindings[attempt.bindingId];
    if (
      !binding ||
      binding.kind !== "ephemeral_worker" ||
      binding.threadId !== attempt.childThreadId ||
      binding.botId !== item.responsibleBotId ||
      (item.projectId !== input.projectId && binding.projectId !== input.projectId)
    )
      continue;
    const shell = ctx.byId.get(attempt.childThreadId);
    const resolvedPath = resolveWorkerWorktreePath({
      normalizedMain: ctx.normalizedMain,
      candidatePath: shell?.worktreePath ?? null,
      taskFoldersByPath: input.taskFoldersByPath,
    });
    if (!resolvedPath) continue;
    const normalizedPath = normalizeGitPath(resolvedPath);
    if (seenPaths.has(normalizedPath) || ctx.byPath.get(normalizedPath) !== shell) continue;
    const refForPath = ctx.refs.get(normalizedPath);
    if (!isWorkItemActive(item.status) && !refForPath) continue;
    seenPaths.add(normalizedPath);
    const branch = refForPath?.name ?? shell?.branch ?? "detached";
    const taskLabel = (item.title ?? item.goal).trim();
    const botMeta = resolveBotCopyMetadata(state, item.responsibleBotId);
    const running = item.status === "running" || isThreadShellRunning(shell);
    const exact = verified.get(item.workItemId);
    const confirmsTerminal =
      exact?.currentAttempt?.attemptId === attempt.attemptId &&
      exact.currentAttempt.childThreadId === attempt.childThreadId &&
      exact.currentAttempt.phase === "result_committed" &&
      exact.workerBinding?.bindingId === binding.bindingId &&
      !isWorkItemActive(exact.workItem.status);
    entries.push({
      copy: {
        id: `isolated:${normalizedPath}`,
        kind: "isolated",
        label: ctx.resolve(msg("Worker: {task} · {branch}", { task: taskLabel, branch })),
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
      threadId: attempt.childThreadId,
      canCleanup:
        ctx.refsVerified &&
        refForPath !== undefined &&
        confirmsTerminal === true &&
        !isWorkItemActive(item.status) &&
        !isThreadShellRunning(shell) &&
        attempt.phase === "result_committed",
    });
  }
}

function appendGenericCopies(
  input: DeriveGitWorkspaceCopiesInput,
  ctx: CopyContext,
  entries: GitWorkspaceCopyEntry[],
  seenPaths: Set<string>,
) {
  const knownNonWorkers = new Set(input.nonWorkerThreadIds ?? []);
  for (const [normalizedPath, ref] of ctx.refs) {
    if (seenPaths.has(normalizedPath)) continue;
    const shell = ctx.byPath.get(normalizedPath);
    const known = shell !== null && shell !== undefined && knownNonWorkers.has(shell.id);
    seenPaths.add(normalizedPath);
    const branch = ref.name;
    const running = isThreadShellRunning(shell ?? undefined);
    // Unclassified and ambiguous refs remain visible as Git worktrees but never
    // acquire a Worker identity or cleanup permission by missing metadata.
    const label = known ? shell.title?.trim() || branch : branch;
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
      threadId: known ? shell.id : null,
      canCleanup: ctx.refsVerified && known && !running,
    });
  }
}

/** Main checkout first, followed by active or present exact local worktree copies. */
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
  const ctx: CopyContext = {
    normalizedMain,
    refs: indexLocalWorktreeRefs(refs, normalizedMain),
    ...indexProjectWorktreeShells(input, normalizedMain),
    resolve,
    refsVerified: input.refsVerified ?? refs !== undefined,
  };
  const seenPaths = new Set<string>([normalizedMain]);
  appendWorkerCopies(input, ctx, entries, seenPaths);
  appendGenericCopies(input, ctx, entries, seenPaths);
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
