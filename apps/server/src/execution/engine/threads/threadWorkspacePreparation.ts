import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import {
  CommandId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { TextGenerationError } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { isTemporaryWorktreeBranch } from "@exodus/shared/git";
import type * as CheckpointStore from "../../../workspace/source-control/git/checkpoint/CheckpointStore.ts";
import type * as GitWorkflow from "../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import type * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import type * as ManagedProjectFolders from "../../../workspace/project/store/ManagedProjectFolders.ts";
import type * as ProviderRegistry from "../../provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import type * as TextGeneration from "../../provider/text-generation/TextGeneration.ts";
import type * as CommandReceiptStore from "../journal/CommandReceiptStore.ts";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import type * as ThreadManagement from "./ThreadManagementService.ts";
import type * as TaskFolders from "../../../workspace/files/fs/TaskFolders.ts";
import {
  type ThreadLaunchInitialMessage,
  type PreparationInput,
  ThreadLaunchError,
  ThreadLaunchBaseRefError,
  ThreadLaunchBranchExistsError,
  ThreadLaunchBranchConflictError,
  ThreadLaunchNotRepositoryError,
  type ThreadLaunchService,
} from "./threadLaunchContract.ts";

const isThreadLaunchError = Schema.is(ThreadLaunchError);

export function failureDetail(error: unknown): string {
  if (isThreadLaunchError(error)) {
    const cause = error.cause;
    const detail = cause instanceof Error ? cause.message : String(cause);
    return `Workspace preparation failed during ${error.operation.replaceAll("-", " ")}: ${detail}`;
  }
  return `Workspace preparation failed: ${error instanceof Error ? error.message : String(error)}`;
}

export const makeCheckWorktreeBase = (
  git: GitWorkflow.GitWorkflowService["Service"],
  projects: ProjectService.ProjectService["Service"],
  managedFolders: ManagedProjectFolders.ManagedProjectFolders["Service"],
  receipts: CommandReceiptStore.CommandReceiptStoreV2["Service"],
  taskFolders: TaskFolders.TaskFolders["Service"],
): ThreadLaunchService["Service"]["checkWorktreeBase"] =>
  Effect.fn("ThreadLaunchService.checkWorktreeBase")(function* (input) {
    const strategy = input.workspaceStrategy;
    if (strategy.type !== "worktree") return;
    const commandId = input.commandId;
    const [isScratch, receipt, projectOption] = yield* Effect.all(
      [
        managedFolders.isScratchProject(input.projectId),
        commandId === undefined
          ? Effect.succeedNone
          : receipts.getByCommandId(commandId).pipe(Effect.orElseSucceed(() => Option.none())),
        projects.getById(input.projectId).pipe(Effect.orElseSucceed(() => Option.none())),
      ],
      { concurrency: "unbounded" },
    );
    // launch() turns a Scratch worktree request into a root launch.
    if (isScratch) return;
    if (Option.isSome(receipt) && receipt.value.status === "accepted") return;
    const project = Option.getOrUndefined(projectOption);
    if (project === undefined) return;
    const cwd = project.workspaceRoot;
    const taskPlan = yield* taskFolders.plan({
      projectId: project.id,
      repositories: strategy.repositories,
    });
    // Each repository of a plain project folder starts from its own default branch.
    if (taskPlan !== null && !taskPlan.projectIsRepository) return;
    const { baseRef, branch } = strategy;
    // Errors keep their order below: missing repository, then base ref, then branch exists or conflicts.
    const [repositoryRoot, hasBaseCommit, localBranches] = yield* Effect.all(
      [
        git.repositoryRoot(cwd).pipe(Effect.orElseSucceed(() => undefined)),
        // `:/text` is a commit search, which cannot be asked for a commit type.
        baseRef.startsWith(":")
          ? Effect.succeed(true)
          : // `git worktree add` reads `-` as the previous checkout.
            git
              .hasCommit({ cwd, refName: baseRef === "-" ? "@{-1}" : baseRef })
              .pipe(Effect.orElseSucceed(() => true)),
        branch !== undefined
          ? git
              .listLocalBranchNames(cwd)
              .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
          : Effect.succeed<ReadonlyArray<string>>([]),
      ],
      { concurrency: "unbounded" },
    );
    if (repositoryRoot === null)
      return yield* new ThreadLaunchNotRepositoryError({
        projectId: project.id,
        projectTitle: project.title,
        workspaceRoot: cwd,
      });
    const baseResolves =
      hasBaseCommit ||
      (yield* Effect.gen(function* () {
        if (strategy.startFromOrigin === true) {
          const remote = yield* git.resolveWorktreeBaseRemote({ cwd, refName: baseRef });
          // The remote may have deleted the branch; ask it rather than trusting the name.
          if (
            remote !== null &&
            (yield* git.fetchWorktreeBaseCommit({ cwd, refName: baseRef, remote })) !== null
          )
            return true;
        }
        // git worktree add accepts remote-tracking branches; let Git decide when any matching ref exists.
        if (yield* git.hasRefNamed({ cwd, refName: baseRef })) return true;
        return !(yield* git.hasCommit({ cwd, refName: "HEAD" }));
      }).pipe(Effect.orElseSucceed(() => true)));
    if (!baseResolves)
      return yield* new ThreadLaunchBaseRefError({
        projectId: project.id,
        projectTitle: project.title,
        workspaceRoot: project.workspaceRoot,
        baseRef,
      });
    if (branch === undefined) return;
    if (localBranches.includes(branch))
      return yield* new ThreadLaunchBranchExistsError({
        projectId: project.id,
        projectTitle: project.title,
        branch,
      });
    // Provisioning flattens temporary names that collide, so only explicit names are refused.
    if (isTemporaryWorktreeBranch(branch)) return;
    const conflictingBranch = localBranches.find(
      (existing) => existing.startsWith(`${branch}/`) || branch.startsWith(`${existing}/`),
    );
    if (conflictingBranch !== undefined)
      return yield* new ThreadLaunchBranchConflictError({
        projectId: project.id,
        projectTitle: project.title,
        branch,
        conflictingBranch,
      });
  });

export const makeIsNonGitProject = (
  projects: ProjectService.ProjectService["Service"],
  checkpointStore: CheckpointStore.CheckpointStore["Service"],
): ThreadLaunchService["Service"]["isNonGitProject"] =>
  Effect.fn("ThreadLaunchService.isNonGitProject")(function* (projectId) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(project)) return false;
    // Unlike `git.repositoryRoot`, this fails on a repository Git cannot read, which is not "no repository".
    return yield* checkpointStore.isGitRepository(project.value.workspaceRoot).pipe(
      Effect.map((isRepository) => !isRepository),
      Effect.orElseSucceed(() => false),
    );
  });

/**
 * A recorded worktree strategy can outlive the ref it names: tasks saved before
 * the base followed the repo's default branch kept `"main"`, and a base branch
 * can be deleted after it was recorded. Re-base on the remote's default branch,
 * then on the checked-out commit, instead of failing every launch.
 */
export const makeWorktreeFallbackBase = (git: GitWorkflow.GitWorkflowService["Service"]) =>
  Effect.fn("ThreadLaunchService.worktreeFallbackBase")(function* (
    cwd: string,
    remoteName: string | null,
  ) {
    if (remoteName !== null) {
      const defaultBranch = yield* git.resolveDefaultBranchName(cwd, remoteName);
      if (defaultBranch !== null) {
        // Fetch freshens the default branch the way the recorded base would have been.
        const remoteBase = yield* git
          .fetchWorktreeBaseCommit({
            cwd,
            refName: defaultBranch,
            remote: { remoteName, branchName: defaultBranch },
          })
          .pipe(
            Effect.map((base) => ({ fetchFailed: false as const, base })),
            Effect.orElseSucceed(() => ({ fetchFailed: true as const, base: null })),
          );
        if (remoteBase.base !== null) {
          return {
            startRef: remoteBase.base.commitSha,
            baseRefName: `refs/remotes/${remoteBase.base.remoteRefName}`,
          };
        }
        // A completed fetch that found no branch means the branch is gone and its
        // tracking ref is stale; only a failed fetch can fall back to it.
        if (remoteBase.fetchFailed) {
          const trackingRef = `refs/remotes/${remoteName}/${defaultBranch}`;
          if (yield* git.hasCommit({ cwd, refName: trackingRef })) {
            return { startRef: trackingRef, baseRefName: trackingRef };
          }
        }
      }
    }
    const currentBranch = yield* git.currentBranch(cwd);
    if (currentBranch !== null) {
      return { startRef: currentBranch, baseRefName: currentBranch };
    }
    return (yield* git.hasCommit({ cwd, refName: "HEAD" }))
      ? { startRef: "HEAD", baseRefName: "HEAD" }
      : null;
  });

export const makeFailPreparedRun =
  (threads: ThreadManagement.ThreadManagementService["Service"]) =>
  (
    input: Pick<PreparationInput, "commandId">,
    threadId: ThreadId,
    runId: RunId | null,
    cause: unknown,
    retryPersistence = true,
  ) => {
    if (runId === null) {
      return Effect.logWarning("Thread workspace preparation failed", {
        commandId: input.commandId,
        threadId,
        cause,
      });
    }
    const persistFailure = threads.dispatch({
      type: "prepared-run.fail",
      commandId: CommandId.make(`${input.commandId}:fail`),
      threadId,
      runId,
      failure: makeProviderFailure({
        cause,
        message: failureDetail(cause),
        class: "validation_error",
        retryable: false,
      }),
    });
    const runIsPreparing = threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] }).pipe(
      Effect.map((current) =>
        current.runs.some((run) => run.id === runId && run.status === "preparing"),
      ),
      // The read can fail in the same outage, which says nothing about the run.
      Effect.catchCause(() => Effect.succeed(true)),
    );
    return persistFailure.pipe(
      Effect.catchCause((persistCause) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("Failed to persist thread workspace preparation failure", {
            commandId: input.commandId,
            threadId,
            cause,
            persistCause,
          });
          if (
            !retryPersistence ||
            Cause.hasInterruptsOnly(persistCause) ||
            !(yield* runIsPreparing)
          )
            return;
          // A full disk rejects this write as well, and nothing else moves the run out of
          // "preparing", so it would hold the thread's queue until a restart. Retry until
          // storage recovers or the run settles another way.
          yield* persistFailure.pipe(
            // Storage failures can be defects; retry both failure channels.
            Effect.catchCauseIf(
              (retryCause) => !Cause.hasInterruptsOnly(retryCause),
              (retryCause) =>
                runIsPreparing.pipe(
                  Effect.flatMap((preparing) =>
                    preparing ? Effect.fail(retryCause) : Effect.void,
                  ),
                ),
            ),
            Effect.retry(
              Schedule.exponential("1 second").pipe(
                Schedule.modifyDelay(({ duration }) =>
                  Effect.succeed(Duration.min(duration, Duration.seconds(30))),
                ),
              ),
            ),
            Effect.ignoreCause,
            // Callers reach this from finalizers; shutdown must still be able to stop it.
            Effect.interruptible,
          );
        }),
      ),
    );
  };

// The agent waits for its branch name; a rate-limited provider would hold it for minutes.
const BRANCH_NAME_TIMEOUT = "20 seconds";

export const makeBranchNameGenerator = (
  serverSettings: ServerSettings.ServerSettingsService["Service"],
  providerRegistry: ProviderRegistry.ProviderRegistry["Service"],
  textGeneration: TextGeneration.TextGeneration["Service"],
) =>
  Effect.fn("ThreadLaunchService.generateBranchNameFor")(function* (
    projectId: ProjectId,
    cwd: string,
    message: ThreadLaunchInitialMessage,
  ) {
    const settings = resolveProjectSettings(yield* serverSettings.getSettings, projectId).settings;
    const modelSelection =
      settings.sourceControlWriterModelSelection === null
        ? settings.textGenerationModelSelection
        : ServerSettings.resolveSourceControlWriterModelSelection(
            settings,
            yield* providerRegistry.getProviders,
            projectId,
          );
    return yield* textGeneration
      .generateBranchName({
        naming: {
          mode: settings.branchNamingMode,
          prefix: settings.branchNamePrefix,
          instructions: settings.branchNameInstructions,
        },
        cwd,
        message: message.text,
        attachments: message.attachments,
        ...(message.context ? { context: message.context } : {}),
        modelSelection,
        projectId,
      })
      .pipe(
        Effect.timeoutOrElse({
          duration: BRANCH_NAME_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new TextGenerationError({
                operation: "generateBranchName",
                detail: `Timed out after ${BRANCH_NAME_TIMEOUT}.`,
              }),
            ),
        }),
        Effect.map((result) => ({
          branch: result.branch,
          exactName: settings.branchNamingMode === "custom",
        })),
      );
  });
