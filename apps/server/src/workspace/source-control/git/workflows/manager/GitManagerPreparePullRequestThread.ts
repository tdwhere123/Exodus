import * as Effect from "effect/Effect";
import * as GitVcsDriver from "../../driver/GitVcsDriver.ts";
import { GitManagerError, type GitManagerServiceError } from "@exodus/contracts/workspace";
import * as ProjectSetupScriptRunner from "../../../../project/worktrees/ProjectSetupScriptRunner.ts";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";
import type { GitManager } from "../GitManagerContract.ts";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  normalizePullRequestReference,
  resolvePullRequestWorktreeLocalBranchName,
  toPullRequestHeadRemoteInfo,
  toResolvedPullRequest,
  type GitManagerPullRequestBranch,
} from "./GitManagerPullRequestBranch.ts";
export interface GitManagerPreparePullRequestThreadDeps {
  readonly gitCore: GitVcsDriver.GitVcsDriver["Service"];
  readonly sourceControlProvider: (
    cwd: string,
  ) => Effect.Effect<
    SourceControlProvider.SourceControlProvider["Service"],
    GitManagerServiceError
  >;
  readonly projectSetupScriptRunner: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"];
  readonly canonicalizeExistingPath: (value: string) => Effect.Effect<string, never>;
  readonly readWorktreeCreationSettings: Effect.Effect<
    { worktreesDirectory: string; fastCheckout?: boolean },
    never
  >;
  readonly projectSettingsFor: (input: {
    readonly cwd: string;
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
  }) => Effect.Effect<{ settings: { worktreeSubmodules: unknown } }, never, never>;
  readonly prBranch: GitManagerPullRequestBranch;
  readonly invalidateStatus: GitManager["Service"]["invalidateStatus"];
}

export const makeGitManagerPreparePullRequestThread = (
  deps: GitManagerPreparePullRequestThreadDeps,
) => {
  const {
    gitCore,
    sourceControlProvider,
    projectSetupScriptRunner,
    canonicalizeExistingPath,
    readWorktreeCreationSettings,
    projectSettingsFor,
    prBranch,
    invalidateStatus,
  } = deps;
  const {
    configurePullRequestHeadUpstream,
    changeRequestHeadRef,
    materializePullRequestHeadBranch,
    checkedOutPullRequestKey,
    ensureNoTrackedChanges,
    moveToPullRequestHead,
  } = prBranch;
  const asUserAction = Effect.provideService(SourceControlRateLimit.Interactive, true);

    const preparePullRequestThread: GitManager["Service"]["preparePullRequestThread"] = Effect.fn(
      "preparePullRequestThread",
    )(function* (input) {
      const maybeRunSetupScript = (worktreePath: string) => {
        if (!input.threadId) {
          return Effect.void;
        }
        return projectSetupScriptRunner
          .runForThread({
            threadId: input.threadId,
            projectCwd: input.cwd,
            worktreePath,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("GitManager.preparePullRequestThread setup script failed", {
                threadId: input.threadId,
                worktreePath,
                cause: error,
              }).pipe(Effect.asVoid),
            ),
          );
      };
      return yield* Effect.gen(function* () {
        const normalizedReference = normalizePullRequestReference(input.reference);
        const rootWorktreePath = yield* canonicalizeExistingPath(input.cwd);
        const pullRequestSummary = yield* (yield* sourceControlProvider(input.cwd)).getChangeRequest({
          cwd: input.cwd,
          reference: normalizedReference,
        });
        const pullRequest = toResolvedPullRequest(pullRequestSummary);

        if (input.mode === "local") {
          yield* ensureNoTrackedChanges(input.cwd, pullRequest.number);
          yield* (yield* sourceControlProvider(input.cwd)).checkoutChangeRequest({
            cwd: input.cwd,
            reference: normalizedReference,
          });
          const details = yield* gitCore.statusDetails(input.cwd);
          const branch = details.branch ?? pullRequest.headBranch;
          yield* configurePullRequestHeadUpstream(
            input.cwd,
            {
              ...pullRequest,
              ...toPullRequestHeadRemoteInfo(pullRequestSummary),
            },
            branch,
          );
          return {
            pullRequest,
            branch,
            worktreePath: null,
            isOnPullRequestHead: yield* moveToPullRequestHead(input.cwd, pullRequestSummary.headSha),
          };
        }

        const ensureExistingWorktreeUpstream = Effect.fn("ensureExistingWorktreeUpstream")(function* (
          worktreePath: string,
        ) {
          const details = yield* gitCore.statusDetails(worktreePath);
          yield* configurePullRequestHeadUpstream(
            worktreePath,
            {
              ...pullRequest,
              ...toPullRequestHeadRemoteInfo(pullRequestSummary),
            },
            details.branch ?? pullRequest.headBranch,
          );
        });

        const pullRequestWithRemoteInfo = {
          ...pullRequest,
          ...toPullRequestHeadRemoteInfo(pullRequestSummary),
        } as const;
        const localBranches = pullRequestWithRemoteInfo.isCrossRepository
          ? new Set(
              (yield* gitCore.execute({
                operation: "GitManager.preparePullRequestThread.localBranches",
                cwd: input.cwd,
                args: ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"],
                timeoutMs: 5_000,
              })).stdout
                .split("\n")
                .filter((name) => name.length > 0),
            )
          : new Set<string>();
        const localPullRequestBranch = resolvePullRequestWorktreeLocalBranchName(
          pullRequestWithRemoteInfo,
          localBranches,
        );

        // Git refuses to move checked-out branches; advance reused checkouts from inside their worktree.
        const reuseExistingWorktree = Effect.fn("reuseExistingWorktree")(function* (
          worktreePath: string,
          checkedOutBranch: string,
        ) {
          if (checkedOutBranch !== localPullRequestBranch) {
            // Bare-name matches may be unrelated local branches; preserve their work and tracking config.
            return {
              pullRequest,
              branch: localPullRequestBranch,
              worktreePath,
              isOnPullRequestHead: false,
            };
          }

          // Capture upstream before its forced fetch so rewritten heads remain distinguishable from local commits.
          const upstreamCommitBeforeFetch = yield* gitCore
            .resolveCommit({ cwd: worktreePath, revision: "@{upstream}" })
            .pipe(
              Effect.map((resolved) => resolved.commitSha),
              Effect.orElseSucceed(() => null),
            );

          yield* ensureExistingWorktreeUpstream(worktreePath);

          // The pull request's own ref, because it is the only thing that certainly names its
          // head. The branch's upstream does not: configuring it is best-effort, so a branch cut
          // from `origin/main` whose head branch has since been deleted still resolves — and
          // following it would move the checkout onto main and call that the pull request.
          const refreshed = yield* changeRequestHeadRef(worktreePath, pullRequest.number).pipe(
            Effect.flatMap((ref) => gitCore.fetchRefCommit({ cwd: worktreePath, ref })),
            // A host that publishes no head ref leaves the remote-tracking branch,
            // taken only where it is the head branch's own rather than whatever the checkout
            // happened to be cut from.
            Effect.catch(() =>
              Effect.gen(function* () {
                const details = yield* gitCore.statusDetails(worktreePath);
                if (
                  details.upstreamRef === null ||
                  !details.upstreamRef.endsWith(`/${pullRequest.headBranch}`)
                ) {
                  return yield* new GitManagerError({
                    operation: "preparePullRequestThread",
                    cwd: worktreePath,
                    detail: "The pull request head could not be resolved for this checkout.",
                  });
                }
                return yield* gitCore.resolveCommit({
                  cwd: worktreePath,
                  revision: details.upstreamRef,
                });
              }),
            ),
            Effect.flatMap((target) =>
              gitCore.refreshCheckedOutBranch({
                cwd: worktreePath,
                targetCommit: target.commitSha,
                resetWhenHeadCommit: upstreamCommitBeforeFetch,
              }),
            ),
            Effect.catch((error) =>
              Effect.logWarning(
                "GitManager.preparePullRequestThread reused worktree refresh failed",
                {
                  worktreePath,
                  localBranch: localPullRequestBranch,
                  cause: error,
                },
              ).pipe(Effect.as({ moved: false, onTarget: false })),
            ),
          );

          // Setup can disrupt other threads using this worktree; rerun only when the checkout moved.
          if (refreshed.moved) {
            yield* maybeRunSetupScript(worktreePath);
          }

          return {
            pullRequest,
            branch: localPullRequestBranch,
            worktreePath,
            isOnPullRequestHead: refreshed.onTarget,
          };
        });

        const findLocalHeadBranch = Effect.fn("findLocalHeadBranch")(function* (cwd: string) {
          for (const [index, name] of [
            ...new Set([localPullRequestBranch, pullRequest.headBranch]),
          ].entries()) {
            let cursor: number | undefined;
            do {
              const result = yield* gitCore.listRefs({
                cwd,
                refKind: "local",
                query: name,
                cursor,
                refresh: index === 0 && cursor === undefined,
              });
              for (const branch of result.refs) {
                if (branch.name !== name) {
                  continue;
                }
                if (name === localPullRequestBranch) {
                  return branch;
                }
                if (branch.worktreePath) {
                  const worktreePath = yield* canonicalizeExistingPath(branch.worktreePath);
                  if (worktreePath !== rootWorktreePath) {
                    return branch;
                  }
                }
              }
              cursor = result.nextCursor ?? undefined;
            } while (cursor !== undefined);
          }

          return null;
        });

        // Claim the branch before refreshing, but initialize submodules only after selecting its head.
        const refreshNewWorktree = Effect.fn("refreshNewWorktree")(function* (cwd: string) {
          const upstreamCommitBeforeFetch = yield* gitCore
            .resolveCommit({ cwd, revision: "@{upstream}" })
            .pipe(
              Effect.map((resolved) => resolved.commitSha),
              Effect.orElseSucceed(() => null),
            );
          yield* configurePullRequestHeadUpstream(
            cwd,
            pullRequestWithRemoteInfo,
            localPullRequestBranch,
          );
          const target = yield* changeRequestHeadRef(cwd, pullRequest.number).pipe(
            Effect.flatMap((ref) => gitCore.fetchRefCommit({ cwd, ref })),
            Effect.filterOrFail(
              (resolved) =>
                pullRequestSummary.headSha === undefined ||
                resolved.commitSha === pullRequestSummary.headSha,
              () =>
                new GitManagerError({
                  operation: "preparePullRequestThread",
                  cwd,
                  detail: "The fetched ref does not match the pull request head.",
                }),
            ),
            Effect.catch(() =>
              gitCore.resolveCommit({ cwd, revision: "@{upstream}" }).pipe(
                Effect.filterOrFail(
                  (resolved) => resolved.commitSha === pullRequestSummary.headSha,
                  () =>
                    new GitManagerError({
                      operation: "preparePullRequestThread",
                      cwd,
                      detail: "The configured upstream does not match the pull request head.",
                    }),
                ),
              ),
            ),
          );
          const { commitSha: headCommit } = yield* gitCore.resolveCommit({ cwd, revision: "HEAD" });
          // A head that was ever published loses nothing when reset, even if a fetch already moved its upstream.
          const gitLines = (args: ReadonlyArray<string>) =>
            gitCore
              .execute({
                operation: "GitManager.preparePullRequestThread.publishedHead",
                cwd,
                args,
                allowNonZeroExit: true,
                timeoutMs: 5_000,
              })
              .pipe(
                Effect.map((result) =>
                  result.exitCode === 0 ? result.stdout.split("\n").filter(Boolean) : [],
                ),
              );
          const publishedHead =
            (yield* gitLines(["for-each-ref", "--contains", headCommit, "refs/remotes"])).length >
              0 ||
            (yield* gitLines(["log", "--walk-reflogs", "--format=%H", "@{upstream}"])).includes(
              headCommit,
            );
          return yield* gitCore
            .refreshCheckedOutBranch({
              cwd,
              targetCommit: target.commitSha,
              resetWhenHeadCommit: publishedHead ? headCommit : upstreamCommitBeforeFetch,
            })
            .pipe(Effect.map((result) => result.onTarget));
        });

        const createPullRequestWorktree = Effect.fn("createPullRequestWorktree")(function* (
          onWorktreeClaimed?: (path: string) => Effect.Effect<void>,
        ) {
          return yield* gitCore.createWorktree(
            {
              cwd: input.cwd,
              refName: localPullRequestBranch,
              path: null,
            },
            {
              ...(onWorktreeClaimed ? { progress: { onWorktreeClaimed } } : {}),
              ...(yield* readWorktreeCreationSettings),
              submodules: yield* projectSettingsFor(input).pipe(
                Effect.map(({ settings }) => settings.worktreeSubmodules),
                Effect.orElseSucceed(() => null),
              ),
            },
          );
        });

        const existingBranchBeforeFetch = yield* findLocalHeadBranch(input.cwd);
        const existingBranchBeforeFetchPath = existingBranchBeforeFetch?.worktreePath
          ? yield* canonicalizeExistingPath(existingBranchBeforeFetch.worktreePath)
          : null;
        if (
          existingBranchBeforeFetch?.worktreePath &&
          existingBranchBeforeFetchPath !== rootWorktreePath
        ) {
          return yield* reuseExistingWorktree(
            existingBranchBeforeFetch.worktreePath,
            existingBranchBeforeFetch.name,
          );
        }
        if (existingBranchBeforeFetchPath === rootWorktreePath) {
          return yield* new GitManagerError({
            operation: "preparePullRequestThread",
            cwd: input.cwd,
            detail:
              "This PR branch is already checked out in the main repo. Use Local, or switch the main repo off that branch before creating a worktree thread.",
          });
        }
        // Materializing would force this branch onto the head.
        if (existingBranchBeforeFetch !== null) {
          let isOnPullRequestHead = false;
          const worktree = yield* createPullRequestWorktree((cwd) =>
            refreshNewWorktree(cwd).pipe(
              Effect.catch((error) =>
                Effect.logWarning(
                  "GitManager.preparePullRequestThread existing branch refresh failed",
                  {
                    localBranch: localPullRequestBranch,
                    cause: error,
                  },
                ).pipe(Effect.as(false)),
              ),
              Effect.tap((onTarget) =>
                Effect.sync(() => {
                  isOnPullRequestHead = onTarget;
                }),
              ),
              Effect.asVoid,
            ),
          );
          yield* maybeRunSetupScript(worktree.worktree.path);
          return {
            pullRequest,
            branch: worktree.worktree.refName,
            worktreePath: worktree.worktree.path,
            isOnPullRequestHead,
          };
        }

        yield* materializePullRequestHeadBranch(
          input.cwd,
          pullRequestWithRemoteInfo,
          localPullRequestBranch,
        );

        const existingBranchAfterFetch = yield* findLocalHeadBranch(input.cwd);
        const existingBranchAfterFetchPath = existingBranchAfterFetch?.worktreePath
          ? yield* canonicalizeExistingPath(existingBranchAfterFetch.worktreePath)
          : null;
        if (
          existingBranchAfterFetch?.worktreePath &&
          existingBranchAfterFetchPath !== rootWorktreePath
        ) {
          return yield* reuseExistingWorktree(
            existingBranchAfterFetch.worktreePath,
            existingBranchAfterFetch.name,
          );
        }
        if (existingBranchAfterFetchPath === rootWorktreePath) {
          return yield* new GitManagerError({
            operation: "preparePullRequestThread",
            cwd: input.cwd,
            detail:
              "This PR branch is already checked out in the main repo. Use Local, or switch the main repo off that branch before creating a worktree thread.",
          });
        }

        const worktree = yield* createPullRequestWorktree();
        yield* ensureExistingWorktreeUpstream(worktree.worktree.path);
        yield* maybeRunSetupScript(worktree.worktree.path);

        return {
          pullRequest,
          branch: worktree.worktree.refName,
          worktreePath: worktree.worktree.path,
          isOnPullRequestHead: true,
        };
      }).pipe(
        Effect.tap((result) =>
          gitCore
            .writeConfigValue({
              cwd: input.cwd,
              key: checkedOutPullRequestKey(result.branch),
              value: result.pullRequest.url,
            })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("GitManager.preparePullRequestThread could not mark the branch", {
                  branch: result.branch,
                  cause,
                }),
              ),
            ),
        ),
        Effect.ensuring(invalidateStatus(input.cwd)),
      );
    }, asUserAction);

  return { preparePullRequestThread };
};
