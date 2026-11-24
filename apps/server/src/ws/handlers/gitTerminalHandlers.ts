import { CommandId, GitCommandError, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { Rpc, RpcGroup } from "effect/rpc";

import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import { linkCreatedPullRequest } from "../../git/linkCreatedPullRequest.ts";
import { refreshPushedPullRequests } from "../../git/refreshPushedPullRequests.ts";
import { assertCheckoutIdle } from "../../git/sharedCheckoutGuard.ts";
import * as Orchestrator from "../../orchestration-v2/commands/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/projects/ProjectStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/threads/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "../../project/WorktreeSetupTracker.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import * as ReviewService from "../../review/ReviewService.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as VcsProvisioningService from "../../vcs/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "../../vcs/VcsStatusBroadcaster.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { makePrepareTerminalLaunch } from "../../workspace/restoreMissingWorktree.ts";
import type { CoreWsRpcGroup } from "../rpcSessionSetup.ts";
import {
  attachTerminalStream,
  observeTerminalStream,
  streamGitStackedAction,
  subscribeTerminalMetadataStream,
} from "../subscriptionBridges.ts";

type CoreWsRpc = RpcGroup.Rpcs<typeof CoreWsRpcGroup>;
type GitTerminalRpcTag = Extract<
  CoreWsRpc["_tag"],
  | `vcs.${string}`
  | typeof WS_METHODS.subscribeVcsStatus
  | typeof WS_METHODS.subscribeVcsBranch
  | typeof WS_METHODS.subscribeWorktreeSetup
  | `worktreeSetup.${string}`
  | `git.${string}`
  | `review.${string}`
  | `terminal.${string}`
  | typeof WS_METHODS.subscribeTerminalMetadata
>;

export const makeGitTerminalHandlers = Effect.fn("ws.handlers.gitTerminal")(function* (deps: {
  readonly refreshGitStatus: (cwd: string) => Effect.Effect<void>;
}) {
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projectService = yield* ProjectService.ProjectService;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const orchestrationEngine = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  // RPC client ids are only unique within one socket; terminals share viewers across sockets.
  const terminalViewerPrefix = yield* random.uuidV4();
  const terminalViewerId = (metadata: { readonly client: { readonly id: number } }) =>
    `${terminalViewerPrefix}:${metadata.client.id}`;
  const serverCommandId = (tag: string) =>
    random.uuidV4().pipe(
      Effect.orDie,
      Effect.map((id) => CommandId.make(`server:${tag}:${id}`)),
    );
  const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const repositoryIdentityResolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const review = yield* ReviewService.ReviewService;
  const vcsProvisioning = yield* VcsProvisioningService.VcsProvisioningService;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const terminalManager = yield* TerminalManager.TerminalManager;
  const prepareTerminalLaunch = yield* makePrepareTerminalLaunch(threadManagement.getThreadShell);
  const taskFolders = yield* TaskFolders.TaskFolders;

  const handlers = {
    [WS_METHODS.subscribeVcsBranch]: (input) => vcsStatusBroadcaster.streamBranchStatus(input),
    [WS_METHODS.vcsRefreshBranch]: (input) =>
      vcsStatusBroadcaster.refreshBranchStatus(input).pipe(Effect.asVoid),
    [WS_METHODS.subscribeVcsStatus]: (input) => vcsStatusBroadcaster.streamStatus(input),
    [WS_METHODS.subscribeWorktreeSetup]: (input) => worktreeSetupTracker.stream(input.threadId),
    [WS_METHODS.worktreeSetupCancel]: (input) =>
      worktreeSetupTracker.cancel(input.threadId).pipe(Effect.map((cancelled) => ({ cancelled }))),
    [WS_METHODS.vcsRefreshStatus]: (input) =>
      vcsStatusBroadcaster.refreshStatus(input.cwd, { localOnly: input.localOnly ?? false }),
    [WS_METHODS.vcsPull]: (input) =>
      gitWorkflow.pullCurrentBranch(input.cwd).pipe(
        Effect.matchCauseEffect({
          onFailure: (cause) => Effect.failCause(cause),
          onSuccess: (result) =>
            deps.refreshGitStatus(input.cwd).pipe(Effect.ignore({ log: true }), Effect.as(result)),
        }),
      ),
    [WS_METHODS.gitRunStackedAction]: (input) =>
      streamGitStackedAction(input, {
        gitWorkflow,
        refreshGitStatus: deps.refreshGitStatus,
        onSucceeded: (result) =>
          (input.threadId === undefined
            ? Effect.void
            : linkCreatedPullRequest({
                threadId: input.threadId,
                cwd: input.cwd,
                result,
                commandId: serverCommandId("pr-created-link"),
              }).pipe(
                Effect.provideService(Orchestrator.OrchestratorV2, orchestrationEngine),
                Effect.provideService(ProjectService.ProjectService, projectService),
                Effect.provideService(
                  RepositoryIdentityResolver.RepositoryIdentityResolver,
                  repositoryIdentityResolver,
                ),
              )
          ).pipe(
            Effect.andThen(
              refreshPushedPullRequests(input, result).pipe(
                Effect.provideService(Orchestrator.OrchestratorV2, orchestrationEngine),
                Effect.provideService(ProjectStore.ProjectStoreV2, projectStore),
                Effect.provideService(PullRequestService.PullRequestService, pullRequests),
              ),
            ),
          ),
      }),
    [WS_METHODS.gitResolvePullRequest]: (input) => gitWorkflow.resolvePullRequest(input),
    [WS_METHODS.gitPreparePullRequestThread]: (input) =>
      (input.mode === "local"
        ? assertCheckoutIdle("GitWorkflowService.preparePullRequestThread", input.cwd)
        : Effect.void
      ).pipe(
        Effect.andThen(gitWorkflow.preparePullRequestThread(input)),
        Effect.tap(() => deps.refreshGitStatus(input.cwd)),
      ),
    [WS_METHODS.vcsListRefs]: (input) => gitWorkflow.listRefs(input),
    [WS_METHODS.vcsCreateWorktree]: (input) =>
      // A project that tracks repositories gets a task folder, as its new worktree threads do.
      taskFolders.createForProjectFolder(input).pipe(
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation: "TaskFolders.create",
              command: "git worktree add",
              cwd: input.cwd,
              detail: cause.detail,
            }),
        ),
        Effect.filterOrElse(
          (created) => created !== null,
          () => gitWorkflow.createWorktree(input),
        ),
        Effect.tap(() => deps.refreshGitStatus(input.cwd)),
      ),
    [WS_METHODS.vcsRemoveWorktree]: (input) =>
      // A thread's worktree may be a task folder: its repositories' worktrees go with it.
      taskFolders.removeIfTaskFolder({ path: input.path, force: input.force === true }).pipe(
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation: "TaskFolders.remove",
              command: "git worktree remove",
              cwd: input.cwd,
              detail: cause.detail,
            }),
        ),
        Effect.flatMap((removed) => (removed ? Effect.void : gitWorkflow.removeWorktree(input))),
        // No project-root refresh here: the client awaits vcs.refreshStatus right after, and a
        // second refresh would queue behind this one and reread an unchanged repository.
        // Subscribers of the removed checkout learn it is no longer a repository.
        Effect.tap(() =>
          vcsStatusBroadcaster
            .refreshLocalStatus(input.path)
            .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid),
        ),
      ),
    [WS_METHODS.vcsCreateRef]: (input) =>
      (input.switchRef
        ? assertCheckoutIdle("GitWorkflowService.createRef", input.cwd)
        : Effect.void
      ).pipe(
        Effect.andThen(gitWorkflow.createRef(input)),
        Effect.tap(() =>
          input.switchRef
            ? vcsStatusBroadcaster.refreshAfterCheckout(input.cwd)
            : deps.refreshGitStatus(input.cwd),
        ),
      ),
    [WS_METHODS.vcsSwitchRef]: (input) =>
      assertCheckoutIdle("GitWorkflowService.switchRef", input.cwd).pipe(
        Effect.andThen(gitWorkflow.switchRef(input)),
        Effect.tap(() => vcsStatusBroadcaster.refreshAfterCheckout(input.cwd)),
      ),
    [WS_METHODS.vcsInit]: (input) =>
      vcsProvisioning
        .initRepository(input)
        .pipe(Effect.tap(() => deps.refreshGitStatus(input.cwd))),
    [WS_METHODS.reviewGetBranchCommits]: (input) => review.getBranchCommits(input),
    [WS_METHODS.reviewGetDiffPreview]: (input) => review.getDiffPreview(input),
    [WS_METHODS.reviewGetDiffFileContents]: (input) => review.getDiffFileContents(input),
    [WS_METHODS.terminalOpen]: (input) =>
      prepareTerminalLaunch(input).pipe(
        Effect.flatMap((launch) =>
          terminalManager
            .open(launch.input)
            .pipe(Effect.provideService(TerminalManager.TerminalCwdRecovery, launch.recover)),
        ),
      ),
    [WS_METHODS.terminalAttach]: (input, metadata) =>
      attachTerminalStream(input, terminalViewerId(metadata), {
        prepareTerminalLaunch,
        terminalManager,
      }),
    [WS_METHODS.terminalWrite]: (input, metadata) =>
      terminalManager.write(input, terminalViewerId(metadata)),
    [WS_METHODS.terminalResize]: (input, metadata) =>
      terminalManager.resize(input, terminalViewerId(metadata)),
    [WS_METHODS.terminalClear]: (input) => terminalManager.clear(input),
    [WS_METHODS.terminalClose]: (input) => terminalManager.close(input),
    [WS_METHODS.terminalObserve]: (input) => observeTerminalStream(input, terminalManager),
    [WS_METHODS.subscribeTerminalMetadata]: (_input) =>
      subscribeTerminalMetadataStream(terminalManager),
  } satisfies RpcGroup.HandlersFrom<Rpc.ExtractTag<CoreWsRpc, GitTerminalRpcTag>>;

  return handlers;
});
