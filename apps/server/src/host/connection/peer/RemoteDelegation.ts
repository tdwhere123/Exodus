import {
  CommandId,
  NodeId,
  ProviderDriverKind,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  OrchestratorMcpCapabilitiesInput,
  OrchestratorMcpCapabilitiesResult,
  OrchestratorMcpFailure,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpTaskCancelResult,
  type OrchestratorMcpThreadRun,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadSendResult,
} from "@exodus/contracts/protocol/mcp";
import type {
  ExecutionRemoteTaskChild,
  ExecutionStoredEvent,
  ExecutionSubagent,
} from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";
import type * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";
import {
  RemoteProjectListTool,
  RemoteThreadLaunchTool,
} from "../../../protocol/command/remoteProjectTools.ts";
import {
  resolveInteractionMode,
  resolveRuntimeMode,
  taskPrompt,
} from "../../../protocol/command/delegatedTaskModes.ts";
import { followUpOwnerRun, isActiveRun } from "../../../protocol/command/rpcCommandPolicy.ts";
import { forkParked } from "../../../platform/lifecycle/serverActivation.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import {
  type ThreadScope,
  makeDelegationContext,
  makeTaskCompletion,
  makeTaskFollowers,
  terminalStatus,
} from "./remote/RemoteTaskFollower.ts";
export { FollowRetrySchedule } from "./remote/RemoteTaskFollower.ts";

/** `orchestrator_capabilities` there. Its toolkit imports this module, so it is described here. */
const RemoteCapabilitiesTool = Tool.make("orchestrator_capabilities", {
  parameters: OrchestratorMcpCapabilitiesInput,
  success: OrchestratorMcpCapabilitiesResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

/**
 * `delegate_task` to a linked environment. The task's child is an ordinary
 * thread there, launched through the link; the parent here records the task
 * like a local one, without a child thread, and a follower completes it when
 * the thread there ends, so the parent wakes as it would for a local child.
 */
export class RemoteDelegation extends Context.Service<
  RemoteDelegation,
  {
    readonly delegate: (
      scope: ThreadScope,
      input: OrchestratorMcpDelegateTaskInput & {
        readonly target: NonNullable<OrchestratorMcpDelegateTaskInput["target"]> & {
          readonly environmentId: EnvironmentId;
        };
      },
    ) => Effect.Effect<{ readonly taskId: NodeId }, OrchestratorMcpFailure>;
    /**
     * An `exodus_thread_send` there that started or queued a run on the thread of
     * one of this thread's tasks that has its result: like a follow-up to a
     * finished child here, that run is a new task, whose id the send returns.
     * Any other send is returned as it came.
     */
    readonly followUp: (
      scope: McpInvocationContext.McpInvocationScope,
      environmentId: EnvironmentId,
      request: Pick<OrchestratorMcpThreadSendInput, "message" | "clientRequestId">,
      sent: OrchestratorMcpThreadSendResult,
    ) => Effect.Effect<OrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
    /**
     * Stops the task's thread there, then completes it here as cancelled. A
     * task that already has its result keeps it; its thread there is still
     * stopped, as cancelling a local task stops follow-up work on its child.
     */
    readonly cancel: (
      scope: ThreadScope,
      task: ExecutionSubagent,
      input: {
        readonly reason?: string | undefined;
        readonly clientRequestId?: string | undefined;
      },
    ) => Effect.Effect<OrchestratorMcpTaskCancelResult, OrchestratorMcpFailure>;
    /**
     * The status of the task's run there, or null when it cannot be read: an
     * unreachable machine reads as no news rather than failing the read here.
     */
    readonly runStatus: (
      scope: ThreadScope,
      task: ExecutionSubagent,
    ) => Effect.Effect<OrchestratorMcpThreadRun["status"] | null, OrchestratorMcpFailure>;
    /**
     * Follows every open remote task until it ends, including after a
     * restart, and a finished one again when a Stop here owes it a stop there.
     */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@exodus/server/host/connection/peer/RemoteDelegation") {}

const makeRemoteTarget = ({
  runtime,
  forwarding,
}: Effect.Success<ReturnType<typeof makeDelegationContext>>) => {
  /** The peer's project with this thread's repository, or the one the caller named. */
  const resolveRemoteProject = Effect.fn("RemoteDelegation.resolveRemoteProject")(function* (
    scope: ThreadScope,
    environmentId: EnvironmentId,
    parentProjectId: ProjectId | null,
    requested: ProjectId | undefined,
  ) {
    if (requested !== undefined) return requested;
    const workspaceRoot =
      parentProjectId === null
        ? undefined
        : yield* runtime.getProjectWorkspaceRoot(parentProjectId);
    // The project's own identity is a one-minute cache that reads blank when
    // cold, so resolve it here, as the other side's exodus_project_list does.
    const key =
      workspaceRoot === undefined
        ? undefined
        : yield* runtime.resolveRepositoryCanonicalKey(workspaceRoot);
    if (key === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "target_required",
        message: "Pass target.projectId: this thread's project has no repository to match there.",
      });
    }
    const matches: Array<{ readonly id: ProjectId; readonly title: string }> = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const listed: Tool.Success<typeof RemoteProjectListTool> = yield* forwarding.call(
        scope,
        RemoteProjectListTool,
        environmentId,
        {
          cursor,
          limit: 100,
        },
      );
      matches.push(
        ...listed.projects.filter((project) => project.repositoryIdentity?.canonicalKey === key),
      );
      cursor = listed.nextCursor;
    }
    if (matches.length === 1) return matches[0]!.id;
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        matches.length === 0
          ? `No project there has this repository (${key}). Pass target.projectId; exodus_project_list with this environmentId lists them. To bring the repository there, use exodus_project_clone and then exodus_project_create with this environmentId.`
          : `Several projects there have this repository: ${matches.map((project) => `${project.title} (${project.id})`).join(", ")}. Pass target.projectId.`,
    });
  });

  /** The instance there of the driver the caller named, preferring the one this thread runs on, as a task here does. */
  const resolveRemoteInstance = Effect.fn("RemoteDelegation.resolveRemoteInstance")(function* (
    scope: ThreadScope,
    environmentId: EnvironmentId,
    requested: {
      readonly driverKind: ProviderDriverKind;
      readonly providerInstanceId: ProviderInstanceId | undefined;
      readonly inheritedInstanceId: ProviderInstanceId;
    },
  ) {
    const { providers } = yield* forwarding.call(scope, RemoteCapabilitiesTool, environmentId, {});
    if (requested.providerInstanceId !== undefined) {
      const named = providers.find(
        (provider) => provider.providerInstanceId === requested.providerInstanceId,
      );
      if (named !== undefined && named.driverKind !== requested.driverKind) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Provider instance ${named.providerInstanceId} there uses driver ${named.driverKind}, not ${requested.driverKind}.`,
        });
      }
      return requested.providerInstanceId;
    }
    const candidates = providers.filter(
      (provider) => provider.driverKind === requested.driverKind && provider.canRunChildTask,
    );
    const chosen =
      candidates.find(
        (provider) => provider.providerInstanceId === requested.inheritedInstanceId,
      ) ?? candidates[0];
    if (chosen === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "provider_unavailable",
        message: `No instance of driver ${requested.driverKind} there can run a child task. orchestrator_capabilities with this environmentId lists its providers.`,
      });
    }
    return chosen.providerInstanceId;
  });
  return { resolveRemoteInstance, resolveRemoteProject };
};

const makeTaskRecording = ({
  runtime,
}: Effect.Success<ReturnType<typeof makeDelegationContext>>) => {
  const logAndFailOrchestration =
    (event: string, context: Record<string, unknown>, message: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.tapError((cause) => Effect.logWarning(event, { ...context, cause })),
        Effect.mapError(() => new OrchestratorMcpFailure({ code: "orchestration_error", message })),
      );

  const resolveRecordedTaskId = (
    parentThreadId: ThreadId,
    recorded: { readonly storedEvents: ReadonlyArray<ExecutionStoredEvent> },
    matchTask: (task: ExecutionSubagent) => boolean,
  ) => {
    const taskEvent = recorded.storedEvents.find((s) => s.event.type === "subagent.updated");
    if (taskEvent?.event.type === "subagent.updated") {
      return Effect.succeed(taskEvent.event.payload.id);
    }
    // A replayed request recorded the task the first time.
    return runtime.listTasks(parentThreadId).pipe(
      Effect.map((subagents) => subagents.find(matchTask)?.id),
      Effect.orElseSucceed(() => undefined),
    );
  };

  const invalidRequest = (message: string) =>
    new OrchestratorMcpFailure({ code: "invalid_request", message });

  const assertRemoteWorkerSupported = (unsupported: boolean) =>
    unsupported
      ? Effect.fail(
          invalidRequest(
            "Remote Workers use exodus_start_worker with targetEnvironmentId. completionWake never is not accepted here.",
          ),
        )
      : Effect.void;
  return {
    assertRemoteWorkerSupported,
    invalidRequest,
    logAndFailOrchestration,
    resolveRecordedTaskId,
  };
};

const makeLaunch = (
  { runtime, random, forwarding, hereId }: Effect.Success<ReturnType<typeof makeDelegationContext>>,
  { resolveRemoteInstance, resolveRemoteProject }: ReturnType<typeof makeRemoteTarget>,
  { assertRemoteWorkerSupported, invalidRequest }: ReturnType<typeof makeTaskRecording>,
) => {
  // Launch and recording share the delegate span.
  const launch = Effect.fnUntraced(function* (
    scope: ThreadScope,
    input: Parameters<RemoteDelegation["Service"]["delegate"]>[1],
  ) {
    yield* assertRemoteWorkerSupported(
      (input as { readonly completionWake?: string }).completionWake === "never",
    );
    yield* PeerForwarding.assertForwardable(scope);
    const parent = yield* runtime.getThreadAndRuns(scope.thread.threadId).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "thread_not_found",
            message: "The calling thread was not found.",
          }),
      ),
    );
    const parentRun = parent.runs
      .filter(isActiveRun)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0];
    if (
      !parentRun ||
      parentRun.rootNodeId === null ||
      parentRun.providerInstanceId !== scope.thread.providerInstanceId
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "parent_not_active",
        message: "Delegated tasks require an active run owned by this MCP provider session.",
      });
    }
    const parentNodeId = parentRun.rootNodeId;
    const { target } = input;
    // A worktree there would branch from a commit this checkout has and the
    // other may not, so a remote task runs in that project's checkout.
    if (input.isolation === "worktree") {
      return yield* invalidRequest(
        "Remote worktree Workers use exodus_start_worker with targetEnvironmentId and workspaceStrategy worktree.",
      );
    }
    // The provider and model inherit as they do for a task here. Another
    // provider there has no model to inherit, so the caller names one.
    const inherited = parent.thread.modelSelection;
    const instanceId =
      target.driverKind === undefined
        ? (target.providerInstanceId ?? inherited.instanceId)
        : yield* resolveRemoteInstance(scope, target.environmentId, {
            driverKind: target.driverKind,
            providerInstanceId: target.providerInstanceId,
            inheritedInstanceId: inherited.instanceId,
          });
    const model =
      target.model ?? (instanceId === inherited.instanceId ? inherited.model : undefined);
    if (model === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "target_required",
        message: "Pass target.model from orchestrator_capabilities with this environmentId.",
      });
    }
    const options =
      target.options ??
      (instanceId === inherited.instanceId && model === inherited.model
        ? inherited.options
        : undefined);
    // Modes asked for are checked against this thread. Omitted ones are left
    // to the other side, which inherits this thread's modes capped by the
    // link's access, so a narrower link still takes the task.
    const runtimeMode =
      input.runtimeMode === undefined || input.runtimeMode === "inherit"
        ? undefined
        : yield* resolveRuntimeMode(parent.thread.runtimeMode, input.runtimeMode);
    const interactionMode =
      input.interactionMode === undefined || input.interactionMode === "inherit"
        ? undefined
        : yield* resolveInteractionMode(parent.thread.interactionMode, input.interactionMode);
    const projectId = yield* resolveRemoteProject(
      scope,
      target.environmentId,
      parent.thread.projectId,
      target.projectId,
    );
    // One key for the launch there and the record here, so a retry finds both.
    // Both are scoped to the provider session, as every key a caller passes is:
    // the forwarder scopes the launch's, and the record's names it.
    const key = input.clientRequestId ?? (yield* random.uuidV4());
    const task = taskPrompt(input);
    const title = input.title ?? parent.thread.title;
    const launched = yield* forwarding.call(scope, RemoteThreadLaunchTool, target.environmentId, {
      projectId,
      title,
      modelSelection: { instanceId, model, ...(options === undefined ? {} : { options }) },
      ...(runtimeMode === undefined ? {} : { runtimeMode }),
      ...(interactionMode === undefined ? {} : { interactionMode }),
      message: task,
      clientRequestId: `delegate:${scope.thread.threadId}:${key}`,
      // The thread there shows it is this thread's subagent, with a way back.
      delegatedFrom: {
        environmentId: hereId,
        threadId: parent.thread.id,
        title: parent.thread.title,
      },
    });
    return { target, key, task, title, launched, parentRun, parentNodeId };
  });
  return launch;
};

const makeTaskLaunch = (
  { links, followers, runtime }: Effect.Success<ReturnType<typeof makeDelegationContext>>,
  launch: ReturnType<typeof makeLaunch>,
  { logAndFailOrchestration, resolveRecordedTaskId }: ReturnType<typeof makeTaskRecording>,
  { stopThere, followScope }: ReturnType<typeof makeTaskCompletion>,
  { followOne }: ReturnType<typeof makeTaskFollowers>,
) => {
  const delegate: RemoteDelegation["Service"]["delegate"] = Effect.fn("RemoteDelegation.delegate")(
    function* (scope, input) {
      const { target, key, task, title, launched, parentRun, parentNodeId } = yield* launch(
        scope,
        input,
      );
      const link = yield* links.get(target.environmentId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      const commandId = CommandId.make(
        `command:mcp:${encodeURIComponent(scope.requestNamespace)}:remote-delegate:${encodeURIComponent(key)}`,
      );
      const remoteChild: ExecutionRemoteTaskChild = {
        environmentId: target.environmentId,
        threadId: launched.threadId,
        label: link?.label ?? target.environmentId,
        title,
        ...(launched.runId === null ? {} : { runId: launched.runId }),
      };
      const recorded = yield* runtime
        .recordRemoteTask({
          commandId,
          parentThreadId: scope.thread.threadId,
          parentRunId: parentRun.id,
          parentNodeId,
          task,
          ...(input.title === undefined ? {} : { title: input.title }),
          // The driver runs there; this side only labels the task with it.
          driver: ProviderDriverKind.make("remote"),
          modelSelection: launched.modelSelection,
          remoteChild,
          completionWake: input.mode === "wait" ? "settled_only" : "always",
        })
        .pipe(
          logAndFailOrchestration(
            "remote-delegation.record-failed",
            { parentThreadId: scope.thread.threadId },
            "Unable to record the delegated task.",
          ),
          // Nothing here follows a thread the task was never recorded for, so stop it there.
          // A crash between the launch and this record still leaves it running there
          // until a retry with the same clientRequestId records it.
          Effect.tapError(() =>
            stopThere(followScope(scope.thread, remoteChild), remoteChild, "stop").pipe(
              Effect.ignoreCause({ log: true }),
            ),
          ),
        );
      const taskId = yield* resolveRecordedTaskId(
        scope.thread.threadId,
        recorded,
        (task) => task.remoteChild?.threadId === launched.threadId,
      );
      if (taskId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The delegated task was not recorded.",
        });
      }
      yield* followOne(scope.thread.threadId, taskId).pipe(Effect.forkIn(followers));
      return { taskId };
    },
  );

  return { delegate };
};

const makeTaskFollowUp = (
  { runtime, followers }: Effect.Success<ReturnType<typeof makeDelegationContext>>,
  {
    assertRemoteWorkerSupported,
    logAndFailOrchestration,
    resolveRecordedTaskId,
  }: ReturnType<typeof makeTaskRecording>,
  { followOne }: ReturnType<typeof makeTaskFollowers>,
) => {
  const followUp: RemoteDelegation["Service"]["followUp"] = Effect.fn("RemoteDelegation.followUp")(
    function* (scope, environmentId, request, sent) {
      yield* PeerForwarding.assertForwardable(scope);
      // A steer joins a run that is already some task's, or no one's.
      if (scope.thread === undefined || (sent.delivery !== "started" && sent.delivery !== "queued"))
        return sent;
      const parentThreadId = scope.thread.threadId;
      const parent = yield* Effect.all({
        threadAndRuns: runtime.getThreadAndRuns(parentThreadId),
        subagents: runtime.listTasks(parentThreadId),
      }).pipe(
        Effect.map(({ threadAndRuns, subagents }) => ({
          runs: threadAndRuns.runs,
          subagents,
        })),
        Effect.orElseSucceed(() => undefined),
      );
      const isThere = (task: ExecutionSubagent) =>
        task.remoteChild?.environmentId === environmentId &&
        task.remoteChild.threadId === sent.threadId;
      yield* assertRemoteWorkerSupported(
        parent?.subagents.some((task) => isThere(task) && task.completionWake === "never") ?? false,
      );
      const finished = parent?.subagents.find((task) => isThere(task) && task.result !== null);
      // Bound as a follow-up here is: a background caller's foreground run may have ended.
      const parentRun = parent === undefined ? null : followUpOwnerRun(parent.runs);
      if (
        !finished?.remoteChild ||
        finished.model === null ||
        !parentRun ||
        parentRun.rootNodeId === null
      ) {
        return sent;
      }
      // The message id there is the send's, so a retry that reached the same send records once.
      const commandId = CommandId.make(
        `command:remote-followup:${encodeURIComponent(parentThreadId)}:${encodeURIComponent(environmentId)}:${encodeURIComponent(sent.messageId)}`,
      );
      const recorded = yield* runtime
        .recordRemoteTask({
          commandId,
          parentThreadId,
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId,
          task: request.message,
          ...(finished.title === null ? {} : { title: finished.title }),
          driver: finished.driver,
          modelSelection: { instanceId: finished.providerInstanceId, model: finished.model },
          remoteChild: {
            environmentId,
            threadId: sent.threadId,
            label: finished.remoteChild.label,
            runId: sent.runId,
          },
          completionWake:
            finished.completionWake === "settled_only" ? "always" : finished.completionWake,
        })
        .pipe(
          logAndFailOrchestration(
            "remote-delegation.followup-record-failed",
            { parentThreadId },
            request.clientRequestId === undefined
              ? "The message was sent, but its task was not recorded; read the thread for its answer instead of sending it again."
              : "The message was sent, but its task was not recorded; send it again with the same clientRequestId to record it.",
          ),
        );
      const taskId = yield* resolveRecordedTaskId(
        parentThreadId,
        recorded,
        (task) => isThere(task) && task.remoteChild?.runId === sent.runId,
      );
      if (taskId === undefined) return sent;
      yield* followOne(parentThreadId, taskId).pipe(Effect.forkIn(followers));
      return { ...sent, taskId };
    },
  );
  return { followUp };
};

const makeTaskCancellation = (
  { random }: Effect.Success<ReturnType<typeof makeDelegationContext>>,
  { logAndFailOrchestration }: ReturnType<typeof makeTaskRecording>,
  { stopThere, complete }: ReturnType<typeof makeTaskCompletion>,
) => {
  const cancel: RemoteDelegation["Service"]["cancel"] = Effect.fn("RemoteDelegation.cancel")(
    function* (scope, task, input) {
      yield* PeerForwarding.assertForwardable(scope);
      const remote = task.remoteChild;
      if (remote === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "task_not_found",
          message: `Delegated task ${task.id} is not remote.`,
        });
      }
      const { reason } = input;
      // A later cancel stops what started there since; a retry of this one, nothing new.
      const key = `cancel:${encodeURIComponent(scope.requestNamespace)}:${
        input.clientRequestId ?? (yield* random.uuidV4())
      }`;
      if (task.result !== null) {
        // Best effort: the result stands whether or not the stop gets there.
        yield* stopThere(scope, remote, key, reason).pipe(
          Effect.andThen(
            complete(
              task.threadId,
              task.id,
              terminalStatus(task.status),
              task.result,
              "stopped",
              remote.stopCount,
            ),
          ),
          Effect.ignoreCause({ log: true }),
        );
        return {
          taskId: task.id,
          status:
            task.status === "completed" || task.status === "failed" || task.status === "interrupted"
              ? task.status
              : "cancelled",
        } satisfies OrchestratorMcpTaskCancelResult;
      }
      // A link that is gone or a machine that is down still cancels the task
      // here; its follower keeps trying to stop it there, across restarts.
      const unstopped = yield* stopThere(scope, remote, key, reason).pipe(
        Effect.as(undefined),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
      const cancelled = reason === undefined ? "Cancelled." : `Cancelled: ${reason}`;
      yield* complete(
        task.threadId,
        task.id,
        "cancelled",
        unstopped === undefined
          ? cancelled
          : `${cancelled} It could not be stopped in ${remote.label} and may still run there: ${unstopped}`,
        unstopped === undefined ? "stopped" : undefined,
        remote.stopCount,
      ).pipe(
        logAndFailOrchestration(
          "remote-delegation.cancel-record-failed",
          { taskId: task.id },
          "Unable to record the cancellation.",
        ),
      );
      return {
        taskId: task.id,
        status: "cancel_requested",
      } satisfies OrchestratorMcpTaskCancelResult;
    },
  );
  return { cancel };
};

const makeTaskStatus = (
  { forwarding, runtime, followers }: Effect.Success<ReturnType<typeof makeDelegationContext>>,
  { followOne }: ReturnType<typeof makeTaskFollowers>,
) => {
  const runStatus = Effect.fn("RemoteDelegation.runStatus")(function* (
    scope: ThreadScope,
    task: ExecutionSubagent,
  ) {
    yield* PeerForwarding.assertForwardable(scope);
    const remote = task.remoteChild;
    if (remote?.runId === undefined) return null;
    const read = yield* forwarding
      .readThread(scope, remote.environmentId, {
        threadId: remote.threadId,
        limit: 1,
        runLimit: 50,
      })
      .pipe(Effect.orElseSucceed(() => null));
    return read?.recentRuns.find((run) => run.runId === remote.runId)?.status ?? null;
  });

  const start: RemoteDelegation["Service"]["start"] = () =>
    forkParked(
      Effect.gen(function* () {
        // A finished task's follower has ended, so a Stop here that owes its
        // thread there a stop starts it again. Started before the scan below;
        // a Stop that slips between the two stays owed for the next start.
        yield* Stream.runForEach(runtime.streamRemoteStopsOwed, ({ parentThreadId, taskId }) =>
          followOne(parentThreadId, taskId).pipe(Effect.forkIn(followers)),
        ).pipe(
          Effect.ignoreCause({ log: true }),
          Effect.forkIn(followers, { startImmediately: true }),
        );
        const open = yield* runtime.getOpenRemoteDelegatedTasks;
        yield* Effect.forEach(
          open,
          ({ parentThreadId, taskId }) => followOne(parentThreadId, taskId),
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
      }).pipe(Effect.ignoreCause({ log: true })),
    );
  return { runStatus, start };
};

const make = Effect.gen(function* () {
  const delegationContext = yield* makeDelegationContext();
  const remoteTarget = makeRemoteTarget(delegationContext);
  const taskRecording = makeTaskRecording(delegationContext);
  const taskCompletion = makeTaskCompletion(delegationContext);
  const taskFollowers = makeTaskFollowers(delegationContext, taskCompletion);
  const taskLaunch = makeTaskLaunch(
    delegationContext,
    makeLaunch(delegationContext, remoteTarget, taskRecording),
    taskRecording,
    taskCompletion,
    taskFollowers,
  );
  const taskFollowUp = makeTaskFollowUp(delegationContext, taskRecording, taskFollowers);
  const taskCancellation = makeTaskCancellation(delegationContext, taskRecording, taskCompletion);
  const taskStatus = makeTaskStatus(delegationContext, taskFollowers);
  const { delegate } = taskLaunch;
  const { followUp } = taskFollowUp;
  const { cancel } = taskCancellation;
  const { runStatus, start } = taskStatus;

  return RemoteDelegation.of({ delegate, followUp, cancel, runStatus, start });
});

export const layer = Layer.effect(RemoteDelegation, make);
