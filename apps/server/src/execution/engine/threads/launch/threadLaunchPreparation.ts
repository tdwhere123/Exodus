import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import { CommandId, type ThreadId, type RunId } from "@exodus/contracts/protocol/identity";
import {
  TaskFolderError,
  type GitCommandError,
  type GitManagerServiceError,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import {
  buildTemporaryWorktreeBranchName,
  flattenTemporaryWorktreeBranchName,
  formatGeneratedBranchName,
  isTemporaryWorktreeBranch,
} from "@exodus/shared/git";
import type * as GitVcsDriver from "../../../../workspace/source-control/git/driver/GitVcsDriver.ts";
import { parseGitCloneProgressLine } from "../../../../workspace/project/clone/gitCloneProgress.ts";
import { randomUuidV4 } from "@exodus/provider-core/server/randomUuid";
import { type PreparationInput, ThreadLaunchBaseRefError } from "../threadLaunchContract.ts";
import {
  failureDetail,
  makeCheckWorktreeBase,
  makeIsNonGitProject,
  makeWorktreeFallbackBase,
  makeFailPreparedRun,
  makeBranchNameGenerator,
} from "../threadWorkspacePreparation.ts";
import type { captureThreadLaunchDependencies } from "./threadLaunchDependencies.ts";

export const makeThreadLaunchPreparation = ({
  projects,
  setupTracker,
  terminals,
  git,
  checkpointStore,
  setupScripts,
  providerRegistry,
  serverSettings,
  textGeneration,
  receipts,
  threads,
  managedFolders,
  taskFolders,
  launchBranch,
  mapError,
  recordBranchRenameFailure,
  preparationScope,
}: Pick<
  Effect.Success<ReturnType<typeof captureThreadLaunchDependencies>>,
  | "projects"
  | "setupTracker"
  | "terminals"
  | "git"
  | "checkpointStore"
  | "setupScripts"
  | "providerRegistry"
  | "serverSettings"
  | "textGeneration"
  | "receipts"
  | "threads"
  | "managedFolders"
  | "taskFolders"
  | "launchBranch"
  | "mapError"
  | "recordBranchRenameFailure"
> & { readonly preparationScope: Scope.Closeable }) => {
  const checkWorktreeBase = makeCheckWorktreeBase(
    git,
    projects,
    managedFolders,
    receipts,
    taskFolders,
  );
  const isNonGitProject = makeIsNonGitProject(projects, checkpointStore);
  const worktreeFallbackBase = makeWorktreeFallbackBase(git);
  const failPreparedRun = makeFailPreparedRun(threads);
  const generateBranchNameFor = makeBranchNameGenerator(
    serverSettings,
    providerRegistry,
    textGeneration,
  );

  const prepareInBackground = Effect.fn("ThreadLaunchService.prepareInBackground")(function* (
    input: PreparationInput,
    threadId: ThreadId,
    runId: RunId | null,
  ) {
    const project = yield* projects.getById(input.projectId).pipe(
      Effect.mapError(mapError(input, "resolve-project", threadId)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(mapError(input, "resolve-project", threadId)("Project no longer exists.")),
          onSome: Effect.succeed,
        }),
      ),
    );

    const reused = input.reusedWorktree;
    const tracked = input.workspaceStrategy.type === "worktree" || reused !== undefined;
    let createdWorktreePath: string | null = null;
    let createdBranch: string | null = null;
    let createdTaskFolder: string | null = null;
    let setupTerminalId: string | null = null;
    let workspaceRecorded = false;
    let runReleased = false;
    // Stop background renames before forgetting worktrees; completed renames record them again.
    let branchRename: Fiber.Fiber<unknown> | null = null;
    if (input.workspaceStrategy.type === "worktree") {
      yield* setupTracker.begin({
        threadId,
        branch: input.workspaceStrategy.branch ?? null,
        baseRef: input.workspaceStrategy.baseRef,
        stages: ["fetch", "checkout", "submodules", "setup-script", "agent"],
        fiber: yield* Effect.fiber,
      });
    } else if (reused !== undefined) {
      yield* setupTracker.begin({
        threadId,
        branch: input.workspaceStrategy.branch ?? null,
        baseRef: reused.baseRef,
        stages: ["setup-script", "agent"],
        fiber: yield* Effect.fiber,
      });
    }
    yield* Effect.gen(function* () {
      const initialMessage = input.initialMessage;

      const requestedBranch = input.workspaceStrategy.branch;
      const generatedTemporaryBranch =
        input.workspaceStrategy.type === "worktree" && requestedBranch === undefined;
      let branch: string | null;
      if (generatedTemporaryBranch) {
        const uuid = yield* randomUuidV4;
        branch = buildTemporaryWorktreeBranchName(() => uuid.replaceAll("-", ""));
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.map((settings) => resolveProjectSettings(settings, input.projectId).settings),
          Effect.orElseSucceed(() => null),
        );
        if (settings?.branchNamingMode === "static") {
          branch = formatGeneratedBranchName(branch.slice(-8), {
            mode: "static",
            prefix: settings.branchNamePrefix,
            instructions: "",
          });
        }
      } else {
        branch = yield* launchBranch(input.workspaceStrategy, project.workspaceRoot);
      }
      let worktreePath =
        input.workspaceStrategy.type === "existing_worktree"
          ? input.workspaceStrategy.worktreePath
          : null;
      if (input.workspaceStrategy.type === "worktree") {
        const taskPlan = yield* taskFolders
          .plan({ projectId: project.id, repositories: input.workspaceStrategy.repositories })
          .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)));
        // A plain project folder has no branch of its own to fetch or start from.
        const projectIsRepository = taskPlan === null || taskPlan.projectIsRepository;
        if (runId !== null) {
          yield* threads
            .dispatch({
              type: "prepared-run.progress",
              commandId: CommandId.make(`${input.commandId}:progress:worktree`),
              threadId,
              runId,
              phase: "worktree",
            })
            .pipe(Effect.mapError(mapError(input, "update-thread", threadId)));
        }
        const requestedBaseRef = input.workspaceStrategy.baseRef;
        let startRef = requestedBaseRef;
        let baseRefName = requestedBaseRef;
        const remote =
          input.workspaceStrategy.startFromOrigin === true && projectIsRepository
            ? yield* git
                .resolveWorktreeBaseRemote({
                  cwd: project.workspaceRoot,
                  refName: input.workspaceStrategy.baseRef,
                })
                .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)))
            : null;
        const shouldFetch = remote !== null;
        yield* setupTracker.stageStatus(threadId, "fetch", shouldFetch ? "running" : "skipped");
        let fetchedBase = false;
        if (remote !== null) {
          const remoteBase = yield* git
            .fetchWorktreeBaseCommit({
              cwd: project.workspaceRoot,
              refName: input.workspaceStrategy.baseRef,
              remote,
            })
            .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)));
          if (remoteBase !== null) {
            startRef = remoteBase.commitSha;
            baseRefName = `refs/remotes/${remoteBase.remoteRefName}`;
            fetchedBase = true;
          }
        }
        if (shouldFetch) yield* setupTracker.stageStatus(threadId, "fetch", "done");
        // `:/text` bases are commit searches, not refs; `hasCommit` treats the appended
        // `^{commit}` as part of the pattern (same guard as checkWorktreeBase).
        const recordedBaseResolves =
          !projectIsRepository ||
          fetchedBase ||
          startRef.startsWith(":") ||
          (yield* git
            .hasCommit({
              cwd: project.workspaceRoot,
              // `git worktree add` reads `-` as the previous checkout.
              refName: startRef === "-" ? "@{-1}" : startRef,
            })
            .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId))));
        if (!recordedBaseResolves) {
          const remoteName =
            remote?.remoteName ??
            (yield* git
              .resolvePrimaryRemoteName(project.workspaceRoot)
              .pipe(Effect.orElseSucceed(() => null)));
          const fallback = yield* worktreeFallbackBase(project.workspaceRoot, remoteName).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (fallback !== null) {
            startRef = fallback.startRef;
            baseRefName = fallback.baseRefName;
            yield* setupTracker.update(threadId, (snapshot) => ({
              ...snapshot,
              baseRef: fallback.baseRefName,
            }));
          }
        }
        if (
          branch !== null &&
          projectIsRepository &&
          (generatedTemporaryBranch || isTemporaryWorktreeBranch(branch))
        ) {
          const parts = branch.split("/");
          for (let depth = 1; depth < parts.length; depth++) {
            if (
              yield* git
                .hasCommit({
                  cwd: project.workspaceRoot,
                  refName: `refs/heads/${parts.slice(0, depth).join("/")}`,
                })
                .pipe(Effect.mapError(mapError(input, "provision-worktree", threadId)))
            ) {
              branch = generatedTemporaryBranch
                ? branch.replaceAll("/", "-")
                : flattenTemporaryWorktreeBranchName(branch);
              break;
            }
          }
        }
        yield* setupTracker.stageStatus(threadId, "checkout", "running");
        let submoduleProgressReportedAt = Number.NEGATIVE_INFINITY;
        const progress: GitVcsDriver.CreateWorktreeProgress = {
          onWorktreeClaimed: (path) =>
            Effect.sync(() => {
              createdWorktreePath = path;
              // A task folder has already claimed the name its repositories share.
              createdBranch ??= branch;
            }),
          onCheckoutProgress: (progress) =>
            setupTracker.stage(threadId, "checkout", { percent: progress.percent }),
          onSubmodulesStarted: () =>
            setupTracker
              .stageStatus(threadId, "checkout", "done")
              .pipe(Effect.andThen(setupTracker.stageStatus(threadId, "submodules", "running"))),
          onSubmodulesDisabled: ({ source }) =>
            setupTracker.stageStatus(threadId, "submodules", "skipped", `disabled in ${source}`),
          onSubmoduleLine: (line) => {
            // Paths may contain quotes; git closes the path with "': ".
            const submodulePath = /^\s*Submodule path '(.+)': /.exec(line)?.[1];
            if (submodulePath !== undefined) {
              return setupTracker.stage(threadId, "submodules", { detail: submodulePath });
            }
            if (parseGitCloneProgressLine(line) === null) return Effect.void;
            // Git redraws on every percent; hold the websocket to one update a second.
            return Effect.flatMap(Clock.currentTimeMillis, (now) => {
              if (now - submoduleProgressReportedAt < 1000) return Effect.void;
              submoduleProgressReportedAt = now;
              return setupTracker.stage(threadId, "submodules", {
                detail: line.trim().replace(/\s+/g, " "),
              });
            });
          },
          onSubmodulesFinished: ({ ok, detail }) =>
            setupTracker.stageStatus(
              threadId,
              "submodules",
              ok ? "done" : "warning",
              ok ? undefined : (detail ?? "submodule checkout failed"),
            ),
        };
        const worktree =
          taskPlan === null
            ? (yield* git
                .createWorktree(
                  {
                    cwd: project.workspaceRoot,
                    refName: startRef,
                    newRefName: branch!,
                    baseRefName,
                    path: null,
                  },
                  { progress },
                )
                .pipe(
                  Effect.catchIf(
                    (error) => error.reason === "ref_not_found",
                    (cause) =>
                      Effect.fail(
                        new ThreadLaunchBaseRefError({
                          projectId: project.id,
                          projectTitle: project.title,
                          workspaceRoot: project.workspaceRoot,
                          baseRef: requestedBaseRef,
                          cause,
                        }),
                      ),
                  ),
                  Effect.mapError(mapError(input, "provision-worktree", threadId)),
                )).worktree
            : yield* taskFolders
                .create({
                  plan: taskPlan,
                  branch: branch!,
                  projectStart: { refName: startRef, baseRefName },
                  baseBranch: input.workspaceStrategy.baseRef,
                  startFromOrigin: input.workspaceStrategy.startFromOrigin === true,
                  projectProgress: progress,
                  onClaimed: (taskFolder, claimedBranch) =>
                    Effect.sync(() => {
                      createdTaskFolder = taskFolder.root;
                      createdWorktreePath = taskFolder.projectPath;
                      createdBranch = claimedBranch;
                    }),
                  onRepository: ({ name, done, total }) =>
                    setupTracker.stage(threadId, "checkout", {
                      detail: `${name} (${done} of ${total})`,
                    }),
                })
                .pipe(
                  Effect.map((created) => ({
                    path: created.taskFolder.projectPath,
                    refName: created.branch,
                  })),
                  Effect.mapError(mapError(input, "provision-worktree", threadId)),
                );
        worktreePath = worktree.path;
        branch = worktree.refName;
        createdWorktreePath = worktreePath;
        createdBranch = branch;
        yield* setupTracker.update(threadId, (snapshot) => ({
          ...snapshot,
          worktreePath,
          branch,
          stages: snapshot.stages.map((stage) =>
            stage.id === "submodules" && stage.status === "pending"
              ? { ...stage, status: "skipped", detail: "none" }
              : stage,
          ),
        }));
        yield* setupTracker.stageStatus(threadId, "checkout", "done");
      }

      // Do not rewrite reused worktrees; that could undo the original branch rename.
      if (reused === undefined) {
        yield* threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`${input.commandId}:workspace`),
            threadId,
            branch,
            worktreePath,
          })
          .pipe(Effect.mapError(mapError(input, "update-thread", threadId)));
      }
      workspaceRecorded = true;

      if (
        reused === undefined &&
        worktreePath !== null &&
        branch !== null &&
        initialMessage !== undefined &&
        (generatedTemporaryBranch || isTemporaryWorktreeBranch(branch))
      ) {
        const oldBranch = branch;
        const worktreeCwd = worktreePath;
        branchRename = yield* generateBranchNameFor(
          input.projectId,
          worktreeCwd,
          initialMessage,
        ).pipe(
          Effect.flatMap(({ branch: newBranch, exactName }) =>
            Effect.suspend(
              (): Effect.Effect<
                { readonly branch: string },
                GitManagerServiceError | TaskFolderError
              > =>
                createdTaskFolder === null
                  ? git.renameBranch({
                      cwd: worktreeCwd,
                      oldBranch,
                      newBranch,
                      ...(exactName ? { exactName: true } : {}),
                    })
                  : taskFolders.renameBranch({
                      root: createdTaskFolder,
                      oldBranch,
                      newBranch,
                      ...(exactName ? { exactName: true } : {}),
                    }),
            ).pipe(
              // A cancel must see the renamed branch, or its cleanup deletes the old name.
              Effect.tap((renamed) =>
                Effect.sync(() => {
                  createdBranch = renamed.branch;
                }),
              ),
              Effect.uninterruptible,
            ),
          ),
          Effect.flatMap((renamed) =>
            Effect.gen(function* () {
              yield* threads
                .dispatch({
                  type: "thread.metadata.update",
                  commandId: CommandId.make(`${input.commandId}:branch-rename`),
                  threadId,
                  branch: renamed.branch,
                  worktreePath: worktreeCwd,
                  expectedBranch: oldBranch,
                  expectedWorktreePath: worktreeCwd,
                })
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Parent thread worktree branch update failed", {
                      threadId,
                      cause,
                    }),
                  ),
                );
              // Update parents first so children inherit names; reread each pass for newly updated descendants.
              const visited = new Set([threadId]);
              while (true) {
                const snapshot = yield* threads.getShellSnapshot({ worktreePath: worktreeCwd });
                const sharing = [...snapshot.threads, ...snapshot.archivedThreads].filter(
                  (thread) => !visited.has(thread.id) && thread.branch === oldBranch,
                );
                if (sharing.length === 0) break;
                for (const thread of sharing) {
                  visited.add(thread.id);
                  yield* threads
                    .dispatch({
                      type: "thread.metadata.update",
                      commandId: CommandId.make(`${input.commandId}:branch-rename:${thread.id}`),
                      threadId: thread.id,
                      branch: renamed.branch,
                      expectedBranch: oldBranch,
                      expectedWorktreePath: worktreeCwd,
                    })
                    .pipe(
                      Effect.catchCause((cause) =>
                        Effect.logWarning("Shared thread worktree branch update failed", {
                          threadId: thread.id,
                          cause,
                        }),
                      ),
                    );
                }
              }
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Thread worktree branch rename failed", {
              commandId: input.commandId,
              threadId,
              oldBranch,
              cause,
            }).pipe(
              Effect.andThen(
                runId === null || Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : recordBranchRenameFailure(threadId, runId, oldBranch, cause),
              ),
            ),
          ),
          Effect.forkIn(preparationScope),
        );
      }

      if (runId !== null && worktreePath !== null) {
        yield* threads
          .dispatch({
            type: "prepared-run.progress",
            commandId: CommandId.make(`${input.commandId}:progress:setup`),
            threadId,
            runId,
            phase: "setup",
          })
          .pipe(Effect.mapError(mapError(input, "update-thread", threadId)));
      }
      yield* setupTracker.stageStatus(threadId, "setup-script", "running");
      const setup =
        worktreePath === null
          ? ({ status: "no-script" } as const)
          : yield* setupScripts
              .runForThread({
                threadId,
                projectId: input.projectId,
                projectCwd: project.workspaceRoot,
                worktreePath,
                ...(tracked
                  ? {
                      observeCompletion: {
                        onOutputLine: (line: string) =>
                          setupTracker.appendTail(threadId, "setup-script", line),
                      },
                    }
                  : {}),
                project: {
                  id: project.id,
                  workspaceRoot: project.workspaceRoot,
                  scripts: project.scripts,
                },
              })
              .pipe(Effect.mapError(mapError(input, "run-setup-script", threadId)));

      let awaitAsyncSetup = Effect.void;
      if (setup.status === "started") {
        setupTerminalId = setup.terminalId;
        yield* setupTracker.update(threadId, (snapshot) => ({
          ...snapshot,
          setupScript: {
            name: setup.scriptName,
            command: setup.scriptCommand,
            terminalId: setup.terminalId,
          },
        }));
        if (setup.completion) {
          const awaitCompletion = Effect.gen(function* () {
            const completion = yield* setup.completion!;
            yield* setupTracker.stageStatus(
              threadId,
              "setup-script",
              completion.exitCode === 0 ? "done" : "failed",
              `exited with ${completion.exitCode ?? "no exit code"}`,
            );
            if (completion.exitCode !== 0 && !setup.async)
              return yield* mapError(
                input,
                "run-setup-script",
                threadId,
              )(`Setup script exited with ${completion.exitCode ?? "no exit code"}.`);
          });
          if (setup.async) {
            // Record the result when the script ends, not after the agent starts.
            const asyncSetup = yield* awaitCompletion.pipe(
              Effect.catchCause((cause) =>
                setupTracker.stageStatus(
                  threadId,
                  "setup-script",
                  "failed",
                  failureDetail(Cause.squash(cause)),
                ),
              ),
              Effect.forkChild,
            );
            awaitAsyncSetup = Fiber.join(asyncSetup);
          } else {
            yield* awaitCompletion;
          }
        } else {
          yield* setupTracker.stageStatus(threadId, "setup-script", "done");
        }
      } else {
        yield* setupTracker.stageStatus(threadId, "setup-script", "skipped");
      }
      // The agent must start on the branch name the thread will show.
      if (branchRename !== null) yield* Fiber.join(branchRename);
      yield* setupTracker.markUncancellable(threadId);
      yield* setupTracker.stageStatus(threadId, "agent", "running");
      if (runId !== null) {
        yield* threads
          .dispatch({
            type: "prepared-run.release",
            commandId: CommandId.make(`${input.commandId}:release`),
            threadId,
            runId,
          })
          .pipe(
            Effect.mapError(mapError(input, "release-run", threadId)),
            Effect.tap(() =>
              Effect.sync(() => {
                runReleased = true;
              }),
            ),
            Effect.uninterruptible,
          );
      }
      yield* setupTracker.stageStatus(threadId, "agent", "done");
      yield* awaitAsyncSetup;
      yield* setupTracker.finish(threadId, "done");
    }).pipe(
      Effect.onError((cause) =>
        Effect.gen(function* () {
          const cancelled = Cause.hasInterruptsOnly(cause);
          yield* setupTracker.finish(
            threadId,
            cancelled ? "cancelled" : "failed",
            cancelled ? null : failureDetail(Cause.squash(cause)),
          );
          if (cancelled && setupTerminalId)
            yield* terminals
              .close({ threadId, terminalId: setupTerminalId, deleteHistory: true })
              .pipe(Effect.ignore);
          if (
            tracked &&
            createdWorktreePath &&
            ((cancelled && !runReleased) || !workspaceRecorded)
          ) {
            if (branchRename !== null) yield* Fiber.interrupt(branchRename);
            const removedPath = createdWorktreePath;
            const removedBranch = createdBranch;
            const removedTaskFolder = createdTaskFolder;
            // Forget worktrees only after removal succeeds; failed removals must not reuse partially written checkouts.
            yield* Effect.suspend((): Effect.Effect<void, GitCommandError | TaskFolderError> =>
              removedTaskFolder === null
                ? git
                    .removeWorktree({ cwd: project.workspaceRoot, path: removedPath, force: true })
                    .pipe(
                      Effect.andThen(
                        removedBranch === null
                          ? Effect.void
                          : git
                              .deleteLocalBranch({
                                cwd: project.workspaceRoot,
                                refName: removedBranch,
                                force: true,
                              })
                              .pipe(Effect.ignoreCause({ log: true })),
                      ),
                    )
                : taskFolders
                    .remove({
                      root: removedTaskFolder,
                      force: true,
                      forget: true,
                      deleteBranch: removedBranch ?? undefined,
                    })
                    .pipe(
                      Effect.flatMap(({ kept }) =>
                        kept.length === 0
                          ? Effect.void
                          : Effect.fail(
                              new TaskFolderError({
                                operation: "remove",
                                detail: `Kept ${kept.map((entry) => entry.path).join(", ")}.`,
                              }),
                            ),
                      ),
                    ),
            ).pipe(
              Effect.andThen(
                threads
                  .dispatch({
                    type: "thread.metadata.update",
                    commandId: CommandId.make(`${input.commandId}:cancel-workspace`),
                    threadId,
                    worktreePath: null,
                    branch: null,
                  })
                  .pipe(Effect.ignore),
              ),
              Effect.catchCause((removeCause) =>
                Effect.logWarning("Failed to remove an abandoned thread worktree", {
                  commandId: input.commandId,
                  threadId,
                  path: removedPath,
                  cause: removeCause,
                }),
              ),
            );
          }
        }),
      ),
    );
  });

  return { checkWorktreeBase, isNonGitProject, failPreparedRun, prepareInBackground };
};
