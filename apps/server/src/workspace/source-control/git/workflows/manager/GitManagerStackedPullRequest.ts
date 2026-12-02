import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import {
  GitManagerError,
  GitRunStackedActionResult,
  type GitManagerServiceError,
} from "@exodus/contracts/workspace";
import { extractBranchNameFromRemoteRef } from "../../status/remoteRefs.ts";
import { sourceControlDefinitions } from "../../../forge/sourceControlDefinitions.ts";
import { draftOpenedPullRequest } from "../draftOpenedPullRequest.ts";
import * as GitVcsDriver from "../../driver/GitVcsDriver.ts";
import * as ProjectStore from "../../../../project/store/ProjectStore.ts";
import * as PullRequestService from "../../../pull-request/core/PullRequestService.ts";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";
import type { ChangeRequestTerminology } from "@exodus/source-control-core/shared/definition";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type { GitManager } from "../GitManager.ts";
import {
  publishedRemoteName,
  type GitManagerRemote,
} from "./GitManagerRemote.ts";
import type { PullRequestInfo } from "./GitManagerPullRequestBranch.ts";
import {
  summarizeGitActionResult,
  type GitActionProgressEmitter,
  type SourceControlTextGenerationSettings,
} from "./GitManagerStackedActions.ts";
import type { TextGenerationPolicy } from "@exodus/provider-core/server/textGenerationPolicy";
import { WorkspaceTextGeneration } from "../../../forge/workspaceTextGeneration.ts";

export interface GitManagerStackedPullRequestDeps {
  readonly gitCore: GitVcsDriver.GitVcsDriver["Service"];
  readonly sourceControlProvider: (
    cwd: string,
  ) => Effect.Effect<
    SourceControlProvider.SourceControlProvider["Service"],
    GitManagerServiceError
  >;
  readonly remote: GitManagerRemote;
  readonly fileSystem: FileSystem.FileSystem["Service"];
  readonly path: Path.Path["Service"];
  readonly tempDir: string;
  readonly randomUUIDv4: (cwd: string) => Effect.Effect<string, GitManagerError>;
  readonly pushCurrentBranch: (
    cwd: string,
    branch: string | null,
  ) => Effect.Effect<
    Effect.Effect.Success<ReturnType<GitVcsDriver.GitVcsDriver["Service"]["pushCurrentBranch"]>>,
    unknown
  >;
  readonly createPrNeedsPush: (
    cwd: string,
    status: {
      readonly branch: string | null;
      readonly hasUpstream: boolean;
      readonly aheadCount: number;
    },
  ) => Effect.Effect<boolean, GitManagerServiceError>;
  readonly changeRequestTermsFor: (
    cwd: string,
  ) => Effect.Effect<ChangeRequestTerminology, never>;
  readonly invalidateStatus: GitManager["Service"]["invalidateStatus"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly pullRequests: PullRequestService.PullRequestService["Service"];
  readonly textGeneration: WorkspaceTextGeneration["Service"];
  readonly resolveStylePolicy: (
    cwd: string,
    settings: SourceControlTextGenerationSettings,
  ) => Effect.Effect<TextGenerationPolicy, unknown>;
  readonly readThreadContext: (threadId: ThreadId | undefined) => Effect.Effect<string | undefined, never>;
  readonly limitContext: (value: string, maxChars: number) => string;
}

export const makeGitManagerStackedPullRequest = (deps: GitManagerStackedPullRequestDeps) => {
  const {
    gitCore,
    sourceControlProvider,
    remote,
    fileSystem,
    path,
    tempDir,
    randomUUIDv4,
    createPrNeedsPush,
    changeRequestTermsFor,
    invalidateStatus,
    projects,
    pullRequests,
    textGeneration,
    resolveStylePolicy,
    readThreadContext,
    limitContext,
  } = deps;
  const { resolveBranchHeadContext, findOpenPr } = remote;
  const readConfigValueNullable = remote.readConfigValueNullable;
  const pushCurrentBranch = deps.pushCurrentBranch;

    const buildCompletionToast = Effect.fn("buildCompletionToast")(function* (
      cwd: string,
      result: Pick<GitRunStackedActionResult, "action" | "branch" | "commit" | "push" | "pr">,
    ) {
      const terms = yield* changeRequestTermsFor(cwd);
      const summary = summarizeGitActionResult(result, terms);
      let latestOpenPr: PullRequestInfo | null = null;
      let currentBranchIsDefault = false;
      let finalBranchContext: {
        branch: string;
        upstreamRef: string | null;
        hasUpstream: boolean;
      } | null = null;

      const finalStatus =
        result.action === "commit"
          ? null
          : yield* gitCore
              .statusDetailsRemote(cwd, { refreshUpstream: false, includeAheadOfDefault: false })
              .pipe(Effect.orElseSucceed(() => null));
      if (finalStatus?.branch) {
        finalBranchContext = {
          branch: finalStatus.branch,
          upstreamRef: finalStatus.upstreamRef,
          hasUpstream: finalStatus.hasUpstream,
        };
        currentBranchIsDefault = finalStatus.isDefaultBranch;
      }

      const explicitResultPr =
        (result.pr.status === "created" || result.pr.status === "opened_existing") && result.pr.url
          ? {
              url: result.pr.url,
              state: "open" as const,
            }
          : null;
      const shouldLookupExistingOpenPr =
        (result.action === "commit_push" || result.action === "push") &&
        result.push.status === "pushed" &&
        result.branch.status !== "created" &&
        !currentBranchIsDefault &&
        explicitResultPr === null &&
        finalBranchContext?.hasUpstream === true;

      if (shouldLookupExistingOpenPr && finalBranchContext) {
        latestOpenPr = yield* resolveBranchHeadContext(cwd, {
          branch: finalBranchContext.branch,
          upstreamRef: finalBranchContext.upstreamRef,
        }).pipe(
          Effect.flatMap((headContext) => findOpenPr(cwd, headContext)),
          Effect.orElseSucceed(() => null),
        );
      }

      const openPr = latestOpenPr ?? explicitResultPr;

      const cta =
        result.action === "commit" && result.commit.status === "created"
          ? {
              kind: "run_action" as const,
              label: "Push",
              action: { kind: "push" as const },
            }
          : (result.action === "push" ||
                result.action === "create_pr" ||
                result.action === "commit_push" ||
                result.action === "commit_push_pr") &&
              openPr?.url &&
              (!currentBranchIsDefault ||
                result.pr.status === "created" ||
                result.pr.status === "opened_existing")
            ? {
                kind: "open_pr" as const,
                label: `View ${terms.shortLabel}`,
                url: openPr.url,
              }
            : (result.action === "push" || result.action === "commit_push") &&
                result.push.status === "pushed" &&
                finalStatus !== null &&
                !currentBranchIsDefault
              ? {
                  kind: "run_action" as const,
                  label: `Create ${terms.shortLabel}`,
                  action: { kind: "create_pr" as const },
                }
              : {
                  kind: "none" as const,
                };

      return {
        ...summary,
        cta,
      };
    });

    const resolvePrBase = Effect.fn("resolvePrBase")(function* (
      cwd: string,
      branch: string,
      upstreamRef: string | null,
      headContext: Pick<BranchHeadContext, "isCrossRepository" | "remoteName">,
    ) {
      const configuredRef = yield* gitCore.readConfigValue(cwd, `branch.${branch}.t3-merge-base-ref`);
      if (configuredRef?.startsWith("refs/heads/") || configuredRef?.startsWith("refs/remotes/")) {
        const configuredBranch = yield* gitCore.resolveBranchName(cwd, configuredRef);
        if (configuredBranch) return { baseBranch: configuredBranch, baseRef: configuredRef };
      }

      const configured = yield* gitCore.readBranchBase(cwd, branch);
      if (configured) {
        const localRef = configured.startsWith("refs/") ? configured : `refs/heads/${configured}`;
        const localBranch = yield* gitCore.resolveBranchName(cwd, localRef);
        if (localBranch) {
          const shadowsRemote =
            configured.includes("/") &&
            !configured.startsWith("refs/") &&
            (yield* gitCore.resolveBranchName(cwd, `refs/remotes/${configured}`)) !== null;
          return {
            baseBranch: localBranch,
            baseRef: configured.startsWith("refs/") || shadowsRemote ? localRef : localBranch,
          };
        }
        if (configured.includes("/") && !configured.startsWith("refs/")) {
          const remoteRef = `refs/remotes/${configured}`;
          const remoteBranch = yield* gitCore.resolveBranchName(cwd, remoteRef);
          if (remoteBranch) return { baseBranch: remoteBranch, baseRef: remoteRef };
        }
        const configuredBranch = yield* gitCore.resolveBranchName(cwd, configured);
        if (configuredBranch) return { baseBranch: configuredBranch, baseRef: configuredBranch };
      }

      if (upstreamRef && !headContext.isCrossRepository) {
        const upstreamBranch = extractBranchNameFromRemoteRef(upstreamRef, {
          remoteName: headContext.remoteName,
        });
        if (upstreamBranch.length > 0 && upstreamBranch !== branch) {
          return { baseBranch: upstreamBranch, baseRef: upstreamBranch };
        }
      }

      const defaultFromProvider = yield* sourceControlProvider(cwd).pipe(
        Effect.flatMap((provider) => provider.getDefaultBranch({ cwd })),
        Effect.orElseSucceed(() => null),
      );
      if (defaultFromProvider) {
        return { baseBranch: defaultFromProvider, baseRef: defaultFromProvider };
      }

      const defaultFromRemote = yield* gitCore.resolvePrimaryRemoteName(cwd).pipe(
        Effect.flatMap((remoteName) => gitCore.resolveDefaultBranchName(cwd, remoteName)),
        Effect.orElseSucceed(() => null),
      );
      if (defaultFromRemote) {
        return { baseBranch: defaultFromRemote, baseRef: defaultFromRemote };
      }

      return { baseBranch: "main", baseRef: "main" };
    });

    const resolveBaseRangeRef = Effect.fn("resolveBaseRangeRef")(function* (
      cwd: string,
      baseBranch: string,
    ) {
      if (baseBranch.startsWith("refs/")) return baseBranch;
      const remoteName = yield* gitCore
        .resolvePrimaryRemoteName(cwd)
        .pipe(Effect.orElseSucceed(() => null));
      if (!remoteName) return baseBranch;

      return yield* gitCore
        .resolveRemoteTrackingCommit({
          cwd,
          refName: baseBranch,
          fallbackRemoteName: remoteName,
        })
        .pipe(
          Effect.map((resolved) => resolved.commitSha),
          Effect.orElseSucceed(() => baseBranch),
        );
    });
    const ensurePrHeadIsNotBase = Effect.fn("ensurePrHeadIsNotBase")(function* (
      cwd: string,
      status: { branch: string; upstreamRef: string | null; hasUpstream: boolean },
      changeRequestLabel: string,
    ) {
      const target = yield* gitCore.resolvePushTarget(cwd, status);
      if (!target) return;
      const headContext = yield* resolveBranchHeadContext(cwd, {
        branch: status.branch,
        upstreamRef: `${target.remoteName}/${target.branchName}`,
        remoteName: target.remoteName,
      });
      if (headContext.isCrossRepository) return;
      const { baseBranch } = yield* resolvePrBase(
        cwd,
        status.branch,
        status.upstreamRef,
        headContext,
      );
      if (baseBranch !== target.branchName) return;
      if (yield* findOpenPr(cwd, headContext)) return;
      return yield* new GitManagerError({
        operation: "runStackedAction",
        cwd,
        detail: `${baseBranch} is the base branch. Check out a feature branch to create ${changeRequestLabel}.`,
      });
    });

    const openPrFromBranch = Effect.fn("openPrFromBranch")(function* <E>(
      cwd: string,
      fallbackBranch: string | null,
      emit: GitActionProgressEmitter,
      pushRemoteRef: { readonly remoteName: string; readonly upstreamRef: string } | undefined,
      requestedBase: string | undefined,
      draft: boolean,
      content: (input: {
        readonly provider: SourceControlProvider.SourceControlProvider["Service"];
        readonly baseBranch: string;
        readonly baseRef: string;
        readonly headBranch: string;
      }) => Effect.Effect<{ readonly title: string; readonly body: string }, E>,
    ) {
      const provider = yield* sourceControlProvider(cwd);
      const terms = sourceControlDefinitions.get(provider.kind).changeRequest;
      const details = yield* gitCore.statusDetails(cwd);
      const branch = details.branch ?? fallbackBranch;
      if (!branch) {
        return yield* new GitManagerError({
          operation: "runPrStep",
          cwd,
          detail: "Cannot create a pull request from detached HEAD.",
        });
      }
      if (!details.hasUpstream) {
        return yield* new GitManagerError({
          operation: "runPrStep",
          cwd,
          detail: "Current branch has not been pushed. Push before creating a PR.",
        });
      }

      // A configured push remote receives the commits while the branch keeps
      // tracking its upstream, so the PR head is the push remote's branch.
      const headContext = yield* resolveBranchHeadContext(
        cwd,
        pushRemoteRef ? { branch, ...pushRemoteRef } : { branch, upstreamRef: details.upstreamRef },
      );

      const existing = yield* findOpenPr(cwd, headContext);
      if (existing) {
        return {
          status: "opened_existing" as const,
          url: existing.url,
          number: existing.number,
          baseBranch: existing.baseRefName,
          headBranch: existing.headRefName,
          title: existing.title,
        };
      }

      // A PR opened from the remote branch would leave out commits not pushed yet. The ahead
      // count is against the upstream, which a push to a separate push remote leaves behind.
      if (!pushRemoteRef && details.aheadCount > 0) {
        return yield* new GitManagerError({
          operation: "runPrStep",
          cwd,
          detail: `The branch has ${details.aheadCount} unpushed commit${details.aheadCount === 1 ? "" : "s"}. Push before opening the PR.`,
        });
      }
      const resolved = yield* resolvePrBase(cwd, branch, details.upstreamRef, headContext);
      const baseBranch = requestedBase ?? resolved.baseBranch;
      const generated = yield* content({
        provider,
        baseBranch,
        baseRef: requestedBase ?? resolved.baseRef,
        headBranch: headContext.headBranch,
      });
      const bodyFile = path.join(
        tempDir,
        `t3code-pr-body-${process.pid}-${yield* randomUUIDv4(cwd)}.md`,
      );
      yield* fileSystem.writeFileString(bodyFile, generated.body).pipe(
        Effect.mapError(
          (cause) =>
            new GitManagerError({
              operation: "runPrStep",
              cwd,
              detail: "Failed to write pull request body temp file.",
              cause,
            }),
        ),
      );
      yield* emit({
        kind: "phase_started",
        phase: "pr",
        label: `Creating ${terms.singular}...`,
      });
      yield* provider
        .createChangeRequest({
          cwd,
          baseRefName: baseBranch,
          headSelector: headContext.preferredHeadSelector,
          ...(provider.kind === "gitlab" &&
          headContext.isCrossRepository &&
          headContext.headRepositoryNameWithOwner
            ? {
                source: {
                  repository: headContext.headRepositoryNameWithOwner,
                  refName: headContext.headBranch,
                },
              }
            : {}),
          title: generated.title,
          bodyFile,
          ...(draft ? { draft: true } : {}),
        })
        .pipe(Effect.ensuring(fileSystem.remove(bodyFile).pipe(Effect.ignore)));

      // The PR already exists at this point, so a failed lookup only loses its metadata.
      const created = yield* findOpenPr(cwd, headContext).pipe(
        Effect.catch((error) =>
          Effect.logWarning("GitManager.runPrStep lookup after create failed", {
            provider: provider.kind,
            errorTag: error._tag,
          }).pipe(Effect.as(null)),
        ),
      );
      if (!created) {
        return {
          status: "created" as const,
          baseBranch,
          headBranch: headContext.headBranch,
          title: generated.title,
        };
      }

      return {
        status: "created" as const,
        url: created.url,
        number: created.number,
        baseBranch: created.baseRefName,
        headBranch: created.headRefName,
        title: created.title,
      };
    });

    const runPrStep = (
      settings: SourceControlTextGenerationSettings,
      cwd: string,
      fallbackBranch: string | null,
      threadId: ThreadId | undefined,
      emit: GitActionProgressEmitter,
      pushRemoteRef?: { readonly remoteName: string; readonly upstreamRef: string },
    ) =>
      openPrFromBranch(
        cwd,
        fallbackBranch,
        emit,
        pushRemoteRef,
        undefined,
        false,
        ({ provider, baseBranch, baseRef, headBranch }) =>
          Effect.gen(function* () {
            const terms = sourceControlDefinitions.get(provider.kind).changeRequest;
            yield* emit({
              kind: "phase_started",
              phase: "pr",
              label: `Generating ${terms.shortLabel} content...`,
            });
            const baseRangeRef = yield* resolveBaseRangeRef(cwd, baseRef);
            const rangeContext = yield* gitCore.readRangeContext(cwd, baseRangeRef);
            const policy = yield* resolveStylePolicy(cwd, settings);
            const changeRequestTemplate =
              settings.style.followChangeRequestTemplates && provider.readChangeRequestTemplate
                ? Option.getOrUndefined(
                    yield* provider.readChangeRequestTemplate({ cwd, treeish: baseRangeRef }),
                  )
                : undefined;
            const threadContext = yield* readThreadContext(threadId);

            return yield* textGeneration.generatePrContent({
              cwd,
              baseBranch,
              headBranch,
              commitSummary: limitContext(rangeContext.commitSummary, 20_000),
              diffSummary: limitContext(rangeContext.diffSummary, 20_000),
              diffPatch: limitContext(rangeContext.diffPatch, 60_000),
              ...(changeRequestTemplate ? { changeRequestTemplate } : {}),
              ...(threadContext ? { threadContext } : {}),
              ...(policy ? { policy } : {}),
              modelSelection: settings.modelSelection,
              projectId: settings.projectId,
            });
          }),
      );

    const openPrivatePullRequest = Effect.fn("GitManager.openPrivatePullRequest")(function* (
      input: Parameters<GitManager["Service"]["createPullRequest"]>[0],
      completed: string[],
    ) {
      const { cwd } = input;
      const provider = yield* sourceControlProvider(cwd);
      const definition = sourceControlDefinitions.get(provider.kind);
      const terms = definition.changeRequest;
      const fail = (detail: string, cause?: unknown) =>
        new GitManagerError({
          operation: "createPullRequest",
          cwd,
          detail,
          ...(cause === undefined ? {} : { cause }),
        });
      if (provider.privateChangeRequestRemote === undefined) {
        return yield* fail(
          `${definition.label} has no private ${terms.plural}. Nothing was pushed. Leave out private to open a public one.`,
        );
      }
      const status = yield* gitCore.statusDetails(cwd);
      const branch = status.branch;
      if (!branch) return yield* fail("Cannot create a pull request from detached HEAD.");
      const resolved = yield* resolvePrBase(cwd, branch, status.upstreamRef, {
        isCrossRepository: false,
        remoteName: publishedRemoteName(
          yield* readConfigValueNullable(cwd, `branch.${branch}.remote`),
        ),
      });
      const baseBranch = input.baseBranch ?? resolved.baseBranch;
      if (baseBranch === branch) {
        return yield* fail(
          `${branch} is the base branch. Check out a feature branch to create ${terms.shortLabelWithArticle}.`,
        );
      }
      const companion = yield* provider.privateChangeRequestRemote({ cwd });
      const remoteName = yield* gitCore.ensureRemote({
        cwd,
        preferredName: companion.repository.split("/")[0] || "private",
        url: companion.url,
      });
      // Recorded before the push, so a later push of this branch, by T3 or by plain `git push`,
      // goes to the companion too and never publishes the branch.
      yield* gitCore.writeConfigValue({
        cwd,
        key: `branch.${branch}.pushRemote`,
        value: remoteName,
      });
      completed.push("configured private push remote");
      yield* gitCore
        .execute({
          operation: "GitManager.openPrivatePullRequest.push",
          cwd,
          args: ["push", "--", remoteName, `refs/heads/${branch}:refs/heads/${branch}`],
          timeoutMs: null,
        })
        .pipe(
          Effect.mapError((cause) =>
            fail(`Could not push ${branch} to ${companion.repository}: ${cause.detail}`, cause),
          ),
          Effect.tapError(() => invalidateStatus(cwd)),
        );
      // The companion branch is the pull request's head, so status finds it through the upstream.
      completed.push("pushed branch");
      yield* gitCore
        .setBranchUpstream({ cwd, branch, remoteName, remoteBranch: branch })
        .pipe(Effect.ensuring(invalidateStatus(cwd)));
      const findOpen = provider
        .listChangeRequests({ cwd, headSelector: branch, state: "open" })
        .pipe(
          Effect.map(
            (listed) =>
              listed.find(
                (pr) =>
                  pr.headRefName === branch &&
                  pr.headRepositoryNameWithOwner?.toLowerCase() ===
                    companion.repository.toLowerCase(),
              ) ?? null,
          ),
        );
      const existing = yield* findOpen;
      if (existing) {
        return {
          status: "opened_existing" as const,
          url: existing.url,
          number: existing.number,
          baseBranch: existing.baseRefName,
          headBranch: existing.headRefName,
          title: existing.title,
        };
      }
      const bodyFile = path.join(
        tempDir,
        `t3code-pr-body-${process.pid}-${yield* randomUUIDv4(cwd)}.md`,
      );
      yield* fileSystem
        .writeFileString(bodyFile, input.body)
        .pipe(
          Effect.mapError((cause) => fail("Failed to write pull request body temp file.", cause)),
        );
      yield* provider
        .createChangeRequest({
          cwd,
          baseRefName: baseBranch,
          headSelector: branch,
          title: input.title,
          bodyFile,
          private: true,
          ...(input.draft === true ? { draft: true } : {}),
        })
        .pipe(
          Effect.ensuring(fileSystem.remove(bodyFile).pipe(Effect.ignore)),
          Effect.ensuring(invalidateStatus(cwd)),
        );
      // The PR already exists at this point, so a failed lookup only loses its metadata.
      const created = yield* findOpen.pipe(Effect.orElseSucceed(() => null));
      return {
        status: "created" as const,
        ...(created ? { url: created.url, number: created.number } : {}),
        baseBranch: created?.baseRefName ?? baseBranch,
        headBranch: created?.headRefName ?? branch,
        title: created?.title ?? input.title,
      };
    });

    const pushAndOpenPullRequest = Effect.fn("GitManager.pushAndOpenPullRequest")(function* (
      input: Parameters<GitManager["Service"]["createPullRequest"]>[0],
      completed: string[],
    ) {
      const status = yield* gitCore.statusDetails(input.cwd);
      const needsPush = yield* createPrNeedsPush(input.cwd, status);
      if (needsPush && status.branch) {
        yield* ensurePrHeadIsNotBase(
          input.cwd,
          { ...status, branch: status.branch },
          (yield* changeRequestTermsFor(input.cwd)).shortLabelWithArticle,
        );
      }
      const push = needsPush
        ? yield* pushCurrentBranch(input.cwd, status.branch).pipe(
            Effect.mapError(
              (cause) =>
                new GitManagerError({
                  operation: "createPullRequest",
                  cwd: input.cwd,
                  detail: `Could not push ${status.branch}: ${cause.detail}${cause.reason === undefined ? "" : ` (${cause.reason})`}`,
                  cause,
                }),
            ),
          )
        : null;
      if (push?.status === "pushed") completed.push("pushed branch");
      const result = yield* Effect.gen(function* () {
        // Publishing records the upstream, which the PR step needs to find the head branch.
        if (!status.hasUpstream && push?.status === "pushed" && push.setUpstream === false) {
          return yield* new GitManagerError({
            operation: "createPullRequest",
            cwd: input.cwd,
            detail: `Pushed ${status.branch} to ${push.upstreamBranch}, but could not record it as the branch's upstream. Set the upstream, then try again.`,
          });
        }
        return yield* openPrFromBranch(
          input.cwd,
          null,
          () => Effect.void,
          push && "pushRemote" in push && push.pushRemote && push.upstreamBranch
            ? { remoteName: push.pushRemote, upstreamRef: push.upstreamBranch }
            : undefined,
          input.baseBranch,
          input.draft === true,
          () => Effect.succeed({ title: input.title, body: input.body }),
        );
      }).pipe(
        // A push changes the ahead count, and a new PR changes the branch's PR lookup, so
        // both leave cached status stale whatever the PR step does next.
        Effect.onExit((exit) =>
          push?.status === "pushed" || (Exit.isSuccess(exit) && exit.value.status === "created")
            ? invalidateStatus(input.cwd)
            : Effect.void,
        ),
      );
      return result;
    });

    const createPullRequest: GitManager["Service"]["createPullRequest"] = Effect.fn(
      "GitManager.createPullRequest",
    )(function* (input) {
      const completed: string[] = [];
      const opened = yield* (
        input.private === true
          ? openPrivatePullRequest(input, completed)
          : pushAndOpenPullRequest(input, completed)
      ).pipe(Effect.mapError((cause) => completed.length === 0 ? cause : new GitManagerError({
        cwd: input.cwd, operation: "createPullRequest", detail: cause.message,
        cause, completedSteps: completed,
      })));
      const result = { ...opened, completedSteps: [...completed, opened.status] };
      if (input.draft === true) {
        yield* draftOpenedPullRequest(
          input, result,
          sourceControlProvider(input.cwd).pipe(Effect.map((provider) => provider.createsDraftChangeRequests === true)),
          projects, pullRequests,
        );
        return { ...result, completedSteps: [...result.completedSteps, "confirmed draft"] };
      }
      return result;
    });

  return {
    buildCompletionToast,
    resolvePrBase,
    resolveBaseRangeRef,
    ensurePrHeadIsNotBase,
    openPrFromBranch,
    runPrStep,
    createPullRequest,
  };
};

export type GitManagerStackedPullRequest = ReturnType<typeof makeGitManagerStackedPullRequest>;
