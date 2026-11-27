import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type OrchestrationV2ThreadProjection,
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
import * as Ref from "effect/Ref";

import * as ExodusMcpAccess from "../../../access/session/McpAccess.ts";
import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../../../execution/engine/policy/DispatchModeLimit.ts";
import type { ThreadLaunchService } from "../../../execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../../../execution/engine/policy/messages/UserFacingErrors.ts";
import * as PeerForwarding from "../../../host/connection/peer/PeerForwarding.ts";
import type { RemoteDelegation } from "../../../host/connection/peer/RemoteDelegation.ts";
import type { GitVcsDriver } from "../../../workspace/source-control/git/driver/GitVcsDriver.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import { resolveInteractionMode, resolveRuntimeMode, taskPrompt } from "../../../protocol/command/delegatedTaskModes.ts";
import { type McpInvocationScope, requireThreadScope } from "../../../protocol/command/McpInvocationContext.ts";
import {
  errorMessage,
  failure,
  isLiveCallerShell,
  threadManagementFailure,
} from "../access/threadAccess.ts";
import { isTerminalTaskStatus } from "./delegationState.ts";
import type { makeDelegationStatus } from "./delegationStatus.ts";
import { agentStopReason, type ResolvedTarget, stableCommandId } from "./threadControl.ts";

const resolvedCompletionWake = (input: OrchestratorMcpDelegateTaskInput) =>
  (input as { readonly completionWake?: string }).completionWake === "never"
    ? ("never" as const)
    : input.mode === "wait"
      ? ("settled_only" as const)
      : ("always" as const);

const shouldSkipCompletionDispose = (task: OrchestrationV2Subagent | undefined) =>
  task?.completionDelivery?.state === "disposed" || task?.completionWake === "never";

interface DelegationDependencies {
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    | "getThreadShell"
    | "getThreadRecords"
    | "hasReceipt"
    | "dispatch"
    | "listAppOwnedChildThreadIds"
    | "cancelDelegatedTask"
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
  // A background subagent keeps calling tools after the run that started it settles. Its
  // delegations join that latest run, whose completion cohort wakes the thread once they finish.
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
      // The task's child runs as an ordinary thread there; this thread keeps the task.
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
    let workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
    if (input.isolation === "worktree" && !isRetryOfAcceptedDelegation) {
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
      workspaceStrategy = { type: "worktree", baseRef: base.commitSha, startFromOrigin: false };
    }
    const parentNodeId = parentRun.rootNodeId;
    // The command commits the child's preparing run, which only this call
    // prepares, so a caller that goes away must not stop it in between.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        // ThreadManagementService.dispatch is the chokepoint for this command
        // type's own enablement check, using the same command id and its
        // receipt-replay exemption, so no separate assert runs here.
        const result = yield* threadManagement
          .dispatch({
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
            // Async delegations wake the parent on every child terminal; wait
            // delegations deliver through the blocking tool call until `awaitTask`
            // gives up the wait (timeout, cancelled call) and upgrades the wake.
            completionWake: resolvedCompletionWake(input),
          })
          .pipe(
            Effect.mapError((error) =>
              error._tag === "ThreadManagementProviderInstanceDisabledError"
                ? threadManagementFailure(error)
                : failure(
                    "orchestration_error",
                    `Unable to create delegated task: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
                  ),
            ),
          );
        const taskEvent = result.storedEvents.find(
          (stored) =>
            stored.event.type === "subagent.updated" && stored.event.payload.origin === "app_owned",
        );
        if (taskEvent?.event.type !== "subagent.updated") {
          return yield* failure(
            "orchestration_error",
            "Delegated task command did not produce a task projection.",
          );
        }
        const taskId = taskEvent.event.payload.id;
        const childThreadId = taskEvent.event.payload.childThreadId;
        const childRunEvent = result.storedEvents.find(
          (stored) =>
            stored.event.type === "run.created" && stored.event.threadId === childThreadId,
        );
        if (
          childThreadId !== null &&
          childRunEvent?.event.type === "run.created" &&
          childRunEvent.event.payload.workspacePreparation !== undefined
        ) {
          yield* threadLaunch.prepareRun({
            commandId,
            threadId: childThreadId,
            runId: childRunEvent.event.payload.id,
          });
        }
        return yield* input.mode === "wait"
          ? awaitTask(scope, taskId, key, input.timeoutMs, restore)
          : restore(readTask(scope, taskId, false, true));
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
      // The task runs in a linked environment: its thread there is stopped through the link.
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
    const parentProjection = yield* loadThreadRecords(scope.thread.threadId, []);
    // Cancelling stops the child and every task under it, each a write to a
    // thread its user may have raised above the parent's modes since it was
    // delegated. All of them are checked before anything is stopped.
    const assertStoppable = Effect.fn("OrchestratorMcpService.assertStoppable")(function* (
      threadId: ThreadId,
    ): Effect.fn.Return<void, OrchestratorMcpFailure> {
      const shell = yield* threadManagement
        .getThreadShell(threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      if (shell !== null && shell.deletedAt === null) {
        yield* resolveRuntimeMode(parentProjection.thread.runtimeMode, shell.runtimeMode);
        yield* resolveInteractionMode(
          parentProjection.thread.interactionMode,
          shell.interactionMode,
        );
      }
      const childThreadIds = yield* threadManagement
        .listAppOwnedChildThreadIds(threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      for (const childThreadId of childThreadIds) {
        yield* assertStoppable(childThreadId);
      }
    });
    yield* assertStoppable(childThreadId);
    const parentTask = (yield* loadTasks(scope.thread.threadId, [input.taskId])).find(
      (task) => task.id === input.taskId && task.origin === "app_owned",
    );
    const disposeCompletionDelivery = shouldSkipCompletionDispose(parentTask)
      ? Effect.void
      : threadManagement
          .dispatch({
            type: "delegated_task.completion-delivery.dispose",
            commandId: stableCommandId({
              scope,
              requestKey: key,
              operation: "cancel-task-completion-delivery",
            }),
            parentThreadId: scope.thread.threadId,
            taskId: input.taskId,
          })
          .pipe(
            Effect.asVoid,
            Effect.mapError((error) =>
              failure(
                "orchestration_error",
                `Unable to dispose delegated task ${input.taskId} completion delivery: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
              ),
            ),
          );
    const stopChild = Effect.gen(function* () {
      const commandId = stableCommandId({ scope, requestKey: key, operation: "cancel-task" });
      const reason = agentStopReason(input.reason);
      const command = {
        type: "thread.stop" as const,
        commandId,
        threadId: childThreadId,
        stopDelegatedTasks: false,
        reason,
      };
      yield* threadManagement
        .cancelDelegatedTask({
          parentThreadId: scope.thread.threadId,
          taskId: input.taskId,
          command,
          stopDescendants: (remoteDispatch) =>
            threadManagement.stopDelegatedTasks({
              threadId: childThreadId,
              commandId,
              reason,
              remoteDispatch,
            }),
        })
        .pipe(
          Effect.mapError((error) =>
            failure(
              "task_not_cancellable",
              `Unable to stop delegated task ${input.taskId}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
            ),
          ),
        );
      const stopped = yield* threadManagement
        .getThreadRecords(childThreadId, ["runs"])
        .pipe(Effect.mapError(threadManagementFailure));
      for (const run of stopped.runs) {
        if (
          run.status !== "queued" ||
          (run.delegatedTaskId !== input.taskId && run.id !== current.childRunId)
        )
          continue;
        // Cancel queued work owned by the task after its child stops.
        yield* threadManagement
          .dispatch({
            type: "queued-run.cancel",
            commandId: stableCommandId({
              scope,
              requestKey: key,
              operation: `cancel-task-queued-run:${run.id}`,
            }),
            threadId: childThreadId,
            runId: run.id,
            expectedRevision: run.queueRevision ?? 0,
          })
          .pipe(Effect.mapError(threadManagementFailure));
      }
    });
    // Checked above; a user raising one of these threads meanwhile is
    // caught again under that thread's lock, which leaves it running.
    const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
    const stopWithinLimit = stopChild.pipe(
      Effect.provideService(DispatchModeLimit, {
        runtimeMode: parentProjection.thread.runtimeMode,
        interactionMode: parentProjection.thread.interactionMode,
        refused,
      }),
      Effect.catch((error) =>
        Effect.flatMap(Ref.get(refused), (refusal) =>
          Effect.fail(
            refusal === undefined
              ? error
              : failure(
                  refusal.mode === "runtime"
                    ? "runtime_mode_escalation_denied"
                    : "interaction_mode_escalation_denied",
                  `Thread ${refusal.threadId} now runs in ${refusal.runtimeMode}/${refusal.interactionMode} mode, above this thread's; its user changed it while the task was being cancelled.`,
                ),
          ),
        ),
      ),
    );
    // A follow-up that lost its child run stays running on the parent, while its
    // status here comes from the child's last run. Stop on the parent cancels that task.
    const cancelOrphan = Effect.gen(function* () {
      if (parentTask?.runId == null || !isOrchestrationV2WorkActive(parentTask.status))
        return false;
      yield* threadManagement.dispatch({
        type: "subagent.stop",
        commandId: stableCommandId({
          scope,
          requestKey: key,
          operation: "cancel-task-orphan",
        }),
        threadId: scope.thread.threadId,
        runId: parentTask.runId,
        subagentId: parentTask.id,
      });
      const { subagents } = yield* threadManagement.getThreadRecords(
        scope.thread.threadId,
        ["subagents"],
        { subagentIds: [input.taskId] },
      );
      return subagents.some((task) => task.id === input.taskId && task.status === "cancelled");
    }).pipe(Effect.mapError(threadManagementFailure));
    if (isTerminalTaskStatus(current.status)) {
      // The child can still run work for another turn, so it is stopped either way.
      yield* stopWithinLimit;
      const cancelled = yield* cancelOrphan;
      yield* disposeCompletionDelivery;
      return {
        taskId: input.taskId,
        status: cancelled ? "cancelled" : current.status,
      } satisfies OrchestratorMcpTaskCancelResult;
    }
    const child = yield* loadThreadRecords(childThreadId, ["runs"]);
    if (
      current.workState !== "waiting_for_children" &&
      ThreadManagementService.latestActiveRun(child) === undefined &&
      !child.runs.some(
        (run) =>
          run.status === "queued" &&
          (run.delegatedTaskId === input.taskId || run.id === current.childRunId),
      )
    ) {
      if (yield* cancelOrphan) return { taskId: input.taskId, status: "cancelled" };
      return yield* failure(
        "task_not_cancellable",
        `Delegated task ${input.taskId} has no interruptible child run.`,
      );
    }
    yield* stopWithinLimit;
    yield* disposeCompletionDelivery.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestrator-mcp.cancel-task.delivery-dispose-failed", {
          taskId: input.taskId,
          cause,
        }),
      ),
    );
    return {
      taskId: input.taskId,
      status: "cancel_requested",
    };
  });

  return { delegateTask, cancelTask };
};
