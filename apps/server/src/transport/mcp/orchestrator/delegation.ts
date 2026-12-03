import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { NodeId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpDelegateTaskResult,
  OrchestratorMcpFailure,
  OrchestratorMcpTarget,
  OrchestratorMcpTaskCancelInput,
  OrchestratorMcpTaskCancelResult,
} from "@exodus/contracts/protocol/mcp";
import type { Project } from "@exodus/contracts/workspace";
import type { ServerProvider } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";

import * as ExodusMcpAccess from "../../../access/session/McpAccess.ts";
import type { ThreadLaunchService } from "../../../execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import type { RemoteDelegation } from "../../../host/connection/peer/RemoteDelegation.ts";
import * as PeerForwarding from "../../../host/connection/peer/PeerForwarding.ts";
import type { GitVcsDriver } from "../../../workspace/source-control/git/driver/GitVcsDriver.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import {
  resolveInteractionMode,
  resolveRuntimeMode,
  taskPrompt,
} from "../../../protocol/command/delegatedTaskModes.ts";
import {
  type McpInvocationScope,
  requireThreadScope,
} from "../../../protocol/command/McpInvocationContext.ts";
import { failure, isLiveCallerShell, threadManagementFailure } from "../access/threadAccess.ts";
import type { makeDelegationStatus } from "./delegationStatus.ts";
import { agentStopReason, type ResolvedTarget, stableCommandId } from "./threadControl.ts";

const resolvedCompletionWake = (input: OrchestratorMcpDelegateTaskInput) =>
  input.mode === "wait" ? ("settled_only" as const) : ("always" as const);

interface DelegationDependencies {
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    | "getThreadShell"
    | "hasReceipt"
    | "requestDelegatedTask"
    | "cancelAppOwnedDelegatedTask"
    | "stopDelegatedTasks"
  >;
  readonly callerContext: Pick<
    ReturnType<typeof makeCallerContext>,
    "requireCapability" | "loadCaller" | "loadThreadCaller" | "loadThreadRecords"
  >;
  readonly remoteDelegation: Pick<RemoteDelegation["Service"], "delegate" | "cancel">;
  readonly threadLaunch: Pick<ThreadLaunchService["Service"], "prepareRun">;
  readonly gitDriver: Pick<GitVcsDriver["Service"], "resolveCommit">;
  readonly status: Pick<
    ReturnType<typeof makeDelegationStatus>,
    "readTask" | "taskNotFound" | "awaitTask"
  >;
  readonly loadTasks: (
    threadId: ThreadId,
    taskIds: ReadonlyArray<NodeId>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, OrchestratorMcpFailure>;
  readonly requestKey: (clientRequestId: string | undefined) => Effect.Effect<string>;
  readonly requireProject: (
    projectId: ProjectId,
  ) => Effect.Effect<Pick<Project, "title" | "workspaceRoot">, OrchestratorMcpFailure>;
  readonly loadProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly parentWorkspaceCwd: (
    parent: Pick<OrchestrationV2ThreadProjection, "thread">,
  ) => Effect.Effect<string | undefined>;
  readonly resolveTargetRechecking: (input: {
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: OrchestratorMcpTarget | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly cwd: string | undefined;
    readonly skipProjectEnablementFilter?: boolean;
  }) => Effect.Effect<ResolvedTarget, OrchestratorMcpFailure>;
}

const requireNativeDelegation = Effect.fn("OrchestratorMcpService.requireNativeDelegation")(
  function* (scope: McpInvocationScope) {
    const thread = scope.thread;
    if (thread === undefined) return;
    if (
      thread.execution !== undefined ||
      (yield* ExodusMcpAccess.authorizeTarget(scope, { threadId: thread.threadId }))?.subject ===
        "exodus"
    ) {
      return yield* failure("capability_denied", "Start Workers through exodus_start_worker.");
    }
  },
);

export const makeDelegation = ({
  threadManagement,
  callerContext: { requireCapability, loadThreadCaller, loadThreadRecords },
  remoteDelegation,
  threadLaunch,
  gitDriver,
  status: { readTask, taskNotFound, awaitTask },
  loadTasks,
  requestKey,
  requireProject,
  loadProviders,
  parentWorkspaceCwd,
  resolveTargetRechecking,
}: DelegationDependencies) => {
  // A background subagent's later delegations join its latest run; that run's cohort waits for them.
  const backgroundSubagentRun = Effect.fn("OrchestratorMcpService.backgroundSubagentRun")(
    function* (scope: McpInvocationScope, threadId: ThreadId) {
      const shell = yield* threadManagement
        .getThreadShell(threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      if (
        shell?.activeRunId !== null ||
        shell.latestRunId === null ||
        !isLiveCallerShell(shell, scope.thread?.providerInstanceId)
      ) {
        return undefined;
      }
      const { runs } = yield* loadThreadRecords(threadId, ["runs"], {
        runIds: [shell.latestRunId],
      });
      return runs[0];
    },
  );

  const prepareIsolatedWorkspace = Effect.fn("OrchestratorMcpService.prepareIsolatedWorkspace")(
    function* (
      parent: Pick<OrchestrationV2ThreadProjection, "thread">,
      isolation: OrchestratorMcpDelegateTaskInput["isolation"],
      isRetryOfAcceptedDelegation: boolean,
    ) {
      if (isolation !== "worktree" || isRetryOfAcceptedDelegation) return undefined;
      const project = yield* requireProject(parent.thread.projectId);
      const base = yield* gitDriver
        .resolveCommit({
          cwd: parent.thread.worktreePath ?? project.workspaceRoot,
          revision: "HEAD",
        })
        .pipe(
          Effect.mapError(() =>
            failure("invalid_request", "Unable to resolve the parent checkout commit."),
          ),
        );
      // Launch preparation creates the worktree from the project root, so a
      // parent checkout in another repository (such as a Git folder inside
      // Scratch) would hand it a commit it cannot find.
      if (parent.thread.worktreePath !== null) {
        yield* gitDriver
          .resolveCommit({ cwd: project.workspaceRoot, revision: base.commitSha })
          .pipe(
            Effect.mapError(() =>
              failure(
                "invalid_request",
                `Isolation "worktree" creates the child checkout in project "${project.title}" (${project.workspaceRoot}), which does not contain the parent checkout's commit. Use isolation "shared" to work in the parent's checkout.`,
              ),
            ),
          );
      }
      return {
        type: "worktree",
        baseRef: base.commitSha,
        startFromOrigin: false,
      } satisfies OrchestrationV2ThreadLaunchWorkspaceStrategy;
    },
  );

  const delegateTask = Effect.fn("OrchestratorMcpService.delegateTask")(function* (
    callerScope: McpInvocationScope,
    input: OrchestratorMcpDelegateTaskInput,
  ): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
    yield* requireNativeDelegation(callerScope);
    const environmentId =
      input.target === undefined
        ? undefined
        : PeerForwarding.remoteTarget(callerScope, input.target.environmentId);
    if (input.target !== undefined && environmentId !== undefined) {
      yield* requireCapability(callerScope);
      const scope = yield* requireThreadScope(callerScope, "delegate_task");
      const { taskId } = yield* remoteDelegation.delegate(scope, {
        ...input,
        target: { ...input.target, environmentId },
      });
      return yield* input.mode === "wait"
        ? awaitTask(scope, taskId, taskId, input.timeoutMs)
        : readTask(scope, taskId, false, true);
    }
    const { scope, parent } = yield* loadThreadCaller(callerScope, "delegate_task");
    if (
      input.target?.projectId !== undefined &&
      input.target.projectId !== parent.thread.projectId
    ) {
      return yield* failure(
        "invalid_request",
        "A local task runs in this thread's project. Omit target.projectId, or pass target.environmentId to run it in that environment's project.",
      );
    }
    const parentRun =
      ThreadManagementService.latestActiveRun(parent) ??
      (yield* backgroundSubagentRun(scope, parent.thread.id));
    if (
      parentRun === undefined ||
      parentRun.rootNodeId === null ||
      parentRun.providerInstanceId !== scope.thread.providerInstanceId
    ) {
      return yield* failure(
        "parent_not_active",
        "Delegated tasks require an active run owned by this MCP provider session.",
      );
    }
    const providers = yield* loadProviders;
    const key = yield* requestKey(input.clientRequestId);
    const commandId = stableCommandId({
      scope,
      requestKey: key,
      operation: "delegate-task",
    });
    const isRetryOfAcceptedDelegation = yield* threadManagement.hasReceipt(commandId);
    const target = yield* resolveTargetRechecking({
      parent,
      target: input.target,
      providers,
      cwd: yield* parentWorkspaceCwd(parent),
      skipProjectEnablementFilter: isRetryOfAcceptedDelegation,
    });
    const runtimeMode = yield* resolveRuntimeMode(
      parent.thread.runtimeMode,
      input.runtimeMode,
      target,
    );
    const interactionMode = yield* resolveInteractionMode(
      parent.thread.interactionMode,
      input.interactionMode,
    );
    const workspaceStrategy = yield* prepareIsolatedWorkspace(
      parent,
      input.isolation,
      isRetryOfAcceptedDelegation,
    );
    const parentNodeId = parentRun.rootNodeId;
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const requested = yield* threadManagement
          .requestDelegatedTask({
            command: {
              type: "delegated_task.request",
              createdBy: "agent",
              creationSource: "mcp",
              commandId,
              parentThreadId: scope.thread.threadId,
              parentRunId: parentRun.id,
              parentNodeId,
              task: taskPrompt(input),
              ...(input.title === undefined ? {} : { title: input.title }),
              modelSelection: target.modelSelection,
              runtimeMode,
              interactionMode,
              ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
              completionWake: resolvedCompletionWake(input),
            },
          })
          .pipe(Effect.mapError(threadManagementFailure));
        if (
          requested.childThreadId !== null &&
          requested.childRunId !== undefined &&
          requested.workspacePreparation !== undefined
        ) {
          yield* threadLaunch.prepareRun({
            commandId,
            threadId: requested.childThreadId,
            runId: requested.childRunId,
          });
        }
        return yield* input.mode === "wait"
          ? awaitTask(scope, requested.taskId, key, input.timeoutMs, restore)
          : restore(readTask(scope, requested.taskId, false, true));
      }),
    );
  });

  const cancelTask = Effect.fn("OrchestratorMcpService.cancelTask")(function* (
    callerScope: McpInvocationScope,
    input: OrchestratorMcpTaskCancelInput,
  ): Effect.fn.Return<OrchestratorMcpTaskCancelResult, OrchestratorMcpFailure> {
    const scope = yield* requireThreadScope(callerScope, "task_cancel");
    const current = yield* readTask(scope, input.taskId);
    const childThreadId = current.childThreadId;
    if (childThreadId === null) {
      const subagents = yield* loadTasks(scope.thread.threadId, [input.taskId]);
      const remoteTask = subagents.find(
        (task) =>
          task.id === input.taskId && task.origin === "app_owned" && task.remoteChild !== undefined,
      );
      if (remoteTask === undefined) {
        return yield* taskNotFound(scope, input.taskId);
      }
      return yield* remoteDelegation.cancel(scope, remoteTask, input);
    }
    const key = yield* requestKey(input.clientRequestId);
    return yield* threadManagement
      .cancelAppOwnedDelegatedTask({
        parentThreadId: scope.thread.threadId,
        taskId: input.taskId,
        reason: agentStopReason(input.reason),
        commandId: stableCommandId({ scope, requestKey: key, operation: "cancel-task" }),
        disposeCommandId: stableCommandId({
          scope,
          requestKey: key,
          operation: "cancel-task-completion-delivery",
        }),
        orphanCommandId: stableCommandId({
          scope,
          requestKey: key,
          operation: "cancel-task-orphan",
        }),
        queuedRunCommandId: (runId) =>
          stableCommandId({
            scope,
            requestKey: key,
            operation: `cancel-task-queued-run:${runId}`,
          }),
        stopDelegatedTasks: threadManagement.stopDelegatedTasks,
      })
      .pipe(Effect.mapError(threadManagementFailure));
  });

  return { delegateTask, cancelTask };
};
