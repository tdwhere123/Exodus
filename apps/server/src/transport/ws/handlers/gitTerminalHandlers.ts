import { CommandId } from "@exodus/contracts/protocol/identity";
import { GitCommandError } from "@exodus/contracts/workspace";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { RpcGroup } from "effect/rpc";

import * as GitWorkflowService from "../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import { linkCreatedPullRequest } from "../../../workspace/source-control/git/workflows/linkCreatedPullRequest.ts";
import { refreshPushedPullRequests } from "../../../workspace/source-control/git/workflows/refreshPushedPullRequests.ts";
import { assertCheckoutIdle } from "../../../workspace/source-control/git/admission/sharedCheckoutGuard.ts";
import * as Orchestrator from "../../../execution/engine/commands/router/Orchestrator.ts";
import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../workspace/project/store/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "../../../workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as PullRequestService from "../../../workspace/source-control/pull-request/core/PullRequestService.ts";
import * as ReviewService from "../../../workspace/source-control/review/ReviewService.ts";
import * as TerminalManager from "../../../workspace/terminal/Manager.ts";
import * as VcsProvisioningService from "../../../workspace/source-control/git/worktrees/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "../../../workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import * as TaskFolders from "../../../workspace/files/fs/TaskFolders.ts";
import { makePrepareTerminalLaunch } from "../../../workspace/files/leases/restoreMissingWorktree.ts";
import type { ServerGitTerminalRpcGroup } from "../session/rpcSessionSetup.ts";
import {
  attachTerminalStream,
  observeTerminalStream,
  streamGitStackedAction,
  subscribeTerminalMetadataStream,
} from "../streams/subscriptionBridges.ts";

function gitWorktreeEditHandlers(
  gitWorkflow: GitWorkflowService.GitWorkflowService["Service"],
  refreshGitStatus: (cwd: string, options?: { readonly localOnly: boolean }) => Effect.Effect<void>,
) {
  return {
    [WS_METHODS.vcsPull]: (input) =>
      gitWorkflow.pullCurrentBranch(input.cwd).pipe(
        Effect.matchCauseEffect({
          onFailure: (cause) => Effect.failCause(cause),
          onSuccess: (result) =>
            refreshGitStatus(input.cwd).pipe(Effect.ignore({ log: true }), Effect.as(result)),
        }),
      ),
    [WS_METHODS.gitStageFiles]: (input) =>
      gitWorkflow
        .stageFiles(input)
        .pipe(Effect.ensuring(refreshGitStatus(input.cwd, { localOnly: true }))),
    [WS_METHODS.gitUnstageFiles]: (input) =>
      gitWorkflow
        .unstageFiles(input)
        .pipe(Effect.ensuring(refreshGitStatus(input.cwd, { localOnly: true }))),
    [WS_METHODS.gitDiscardFiles]: (input) =>
      gitWorkflow
        .discardFiles(input)
        .pipe(Effect.ensuring(refreshGitStatus(input.cwd, { localOnly: true }))),
    [WS_METHODS.gitCherryPick]: (input) =>
      gitWorkflow
        .cherryPick(input)
        .pipe(Effect.ensuring(refreshGitStatus(input.cwd, { localOnly: true }))),
    [WS_METHODS.gitMergeBranch]: (input) =>
      gitWorkflow
        .mergeBranch(input)
        .pipe(Effect.ensuring(refreshGitStatus(input.cwd, { localOnly: true }))),
  } satisfies Pick<
    RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerGitTerminalRpcGroup>>,
    | typeof WS_METHODS.vcsPull
    | typeof WS_METHODS.gitStageFiles
    | typeof WS_METHODS.gitUnstageFiles
    | typeof WS_METHODS.gitDiscardFiles
    | typeof WS_METHODS.gitCherryPick
    | typeof WS_METHODS.gitMergeBranch
  >;
}

export const makeGitTerminalHandlers = Effect.fn("ws.handlers.gitTerminal")(function* (deps: {
  readonly refreshGitStatus: (
    cwd: string,
    options?: { readonly localOnly: boolean },
  ) => Effect.Effect<void>;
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
  const assertIdle = (operation: string, cwd: string) =>
    assertCheckoutIdle(operation, cwd, gitWorkflow.repositoryRoot);
  const review = yield* ReviewService.ReviewService;
  const vcsProvisioning = yield* VcsProvisioningService.VcsProvisioningService;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const terminalManager = yield* TerminalManager.TerminalManager;
  const prepareTerminalLaunch = yield* makePrepareTerminalLaunch(threadManagement.getThreadShell);
  const taskFolders = yield* TaskFolders.TaskFolders;

  return {
    [WS_METHODS.subscribeVcsBranch]: (input) => vcsStatusBroadcaster.streamBranchStatus(input),
    [WS_METHODS.vcsRefreshBranch]: (input) =>
      vcsStatusBroadcaster.refreshBranchStatus(input).pipe(Effect.asVoid),
    [WS_METHODS.subscribeVcsStatus]: (input) => vcsStatusBroadcaster.streamStatus(input),
    [WS_METHODS.subscribeWorktreeSetup]: (input) => worktreeSetupTracker.stream(input.threadId),
    [WS_METHODS.worktreeSetupCancel]: (input) =>
      worktreeSetupTracker.cancel(input.threadId).pipe(Effect.map((cancelled) => ({ cancelled }))),
    [WS_METHODS.vcsRefreshStatus]: (input) =>
      vcsStatusBroadcaster.refreshStatus(input.cwd, { localOnly: input.localOnly ?? false }),
    ...gitWorktreeEditHandlers(gitWorkflow, deps.refreshGitStatus),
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
        ? assertIdle("GitWorkflowService.preparePullRequestThread", input.cwd)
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
      (input.switchRef ? assertIdle("GitWorkflowService.createRef", input.cwd) : Effect.void).pipe(
        Effect.andThen(gitWorkflow.createRef(input)),
        Effect.tap(() =>
          input.switchRef
            ? vcsStatusBroadcaster.refreshAfterCheckout(input.cwd)
            : deps.refreshGitStatus(input.cwd),
        ),
      ),
    [WS_METHODS.vcsSwitchRef]: (input) =>
      assertIdle("GitWorkflowService.switchRef", input.cwd).pipe(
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
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerGitTerminalRpcGroup>>;
});
