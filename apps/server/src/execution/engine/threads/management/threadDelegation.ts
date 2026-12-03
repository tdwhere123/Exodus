import { isOrchestrationV2WorkActive } from "@exodus/contracts/execution";
import { type CommandId, NodeId, type RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { isWorkerDelegationId } from "../../../binding/workerCausality.ts";

import type * as Orchestrator from "../../commands/router/Orchestrator.ts";
import {
  DispatchModeLimit,
  exceededDispatchModeLimit,
  type DispatchModeRefusal,
} from "../../policy/DispatchModeLimit.ts";
import type { makeThreadDispatch } from "./threadDispatch.ts";
import {
  type ThreadManagementCancelAppOwnedDelegatedTaskInput,
  type ThreadManagementCancelAppOwnedDelegatedTaskResult,
  type ThreadManagementDelegatedTaskView,
  type ThreadManagementDelegatedTaskWaitResult,
  type ThreadManagementError,
  type ThreadManagementFailure,
  type ThreadManagementServiceShape,
  type ThreadManagementWaitForDelegatedTaskInput,
} from "./threadManagementTypes.ts";
import { latestActiveRun } from "./threadManagementProjection.ts";

export class ThreadManagementDelegatedTaskError extends Schema.TaggedError<ThreadManagementDelegatedTaskError>()(
  "ThreadManagementDelegatedTaskError",
  {
    taskId: NodeId,
    reason: Schema.Literals([
      "missing_projection",
      "not_found",
      "not_cancellable",
      "mode_escalation",
      "create",
      "stop",
      "dispose",
    ]),
    cause: Schema.optional(Schema.Defect()),
    threadId: Schema.optional(ThreadId),
    mode: Schema.optional(Schema.Literals(["runtime", "interaction"])),
    runtimeMode: Schema.optional(Schema.String),
    interactionMode: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "missing_projection":
        return "Delegated task command did not produce a task projection.";
      case "not_found":
        return `Delegated task ${this.taskId} was not found.`;
      case "not_cancellable":
        return `Delegated task ${this.taskId} has no interruptible child run.`;
      case "mode_escalation":
        return this.threadId === undefined || this.mode === undefined
          ? `Delegated task ${this.taskId} cannot be cancelled because a descendant is above this thread's modes.`
          : `Thread ${this.threadId} now runs in ${this.runtimeMode}/${this.interactionMode} mode, above this thread's; its user changed it while the task was being cancelled.`;
      case "create":
        return "Unable to create delegated task.";
      case "stop":
        return `Unable to stop delegated task ${this.taskId}.`;
      case "dispose":
        return `Unable to dispose delegated task ${this.taskId} completion delivery.`;
    }
  }
}

const delegatedTaskFailed = (
  taskId: NodeId,
  reason: ThreadManagementDelegatedTaskError["reason"],
  extra: {
    readonly cause?: unknown;
    readonly threadId?: ThreadId;
    readonly refusal?: DispatchModeRefusal;
  } = {},
) =>
  new ThreadManagementDelegatedTaskError({
    taskId,
    reason,
    ...(extra.cause === undefined ? {} : { cause: extra.cause }),
    ...(extra.threadId === undefined ? {} : { threadId: extra.threadId }),
    ...(extra.refusal === undefined
      ? {}
      : {
          mode: extra.refusal.mode,
          runtimeMode: extra.refusal.runtimeMode,
          interactionMode: extra.refusal.interactionMode,
        }),
  });

export const makeRequestDelegatedTask = ({
  dispatch,
}: Pick<
  ReturnType<typeof makeThreadDispatch>,
  "dispatch"
>): ThreadManagementServiceShape["requestDelegatedTask"] =>
  Effect.fn("ThreadManagementService.requestDelegatedTask")(function* (input) {
    const result = yield* dispatch(input.command).pipe(
      Effect.mapError((cause) =>
        cause._tag === "ThreadManagementProviderInstanceDisabledError"
          ? cause
          : delegatedTaskFailed(input.command.parentNodeId, "create", { cause }),
      ),
    );
    const taskEvent = result.storedEvents.find(
      (stored) =>
        stored.event.type === "subagent.updated" && stored.event.payload.origin === "app_owned",
    );
    if (taskEvent?.event.type !== "subagent.updated") {
      return yield* delegatedTaskFailed(input.command.parentNodeId, "missing_projection");
    }
    const childThreadId = taskEvent.event.payload.childThreadId;
    const childRunEvent = result.storedEvents.find(
      (stored) => stored.event.type === "run.created" && stored.event.threadId === childThreadId,
    );
    return {
      taskId: taskEvent.event.payload.id,
      childThreadId,
      childRunId:
        childRunEvent?.event.type === "run.created" ? childRunEvent.event.payload.id : undefined,
      workspacePreparation:
        childRunEvent?.event.type === "run.created"
          ? childRunEvent.event.payload.workspacePreparation
          : undefined,
    };
  });

const assertDescendantsWithinParentModes = (
  deps: {
    readonly getThreadShell: ThreadManagementServiceShape["getThreadShell"];
    readonly listAppOwnedChildThreadIds: ThreadManagementServiceShape["listAppOwnedChildThreadIds"];
  },
  parent: {
    readonly runtimeMode: DispatchModeRefusal["runtimeMode"];
    readonly interactionMode: DispatchModeRefusal["interactionMode"];
  },
  taskId: NodeId,
) => {
  const visit = Effect.fn("ThreadManagementService.assertDelegatedDescendantsWithinModes")(
    function* (
      threadId: ThreadId,
    ): Effect.fn.Return<
      void,
      ThreadManagementDelegatedTaskError | Orchestrator.OrchestratorV2Error
    > {
      const shell = yield* deps.getThreadShell(threadId);
      if (shell !== null && shell.deletedAt === null) {
        const exceeded = exceededDispatchModeLimit(parent, {
          runtimeMode: shell.runtimeMode,
          interactionMode: shell.interactionMode,
        });
        if (exceeded !== undefined) {
          return yield* delegatedTaskFailed(taskId, "mode_escalation", {
            threadId,
            refusal: {
              threadId,
              mode: exceeded,
              runtimeMode: shell.runtimeMode,
              interactionMode: shell.interactionMode,
            },
          });
        }
      }
      for (const childThreadId of yield* deps.listAppOwnedChildThreadIds(threadId)) {
        yield* visit(childThreadId);
      }
    },
  );
  return visit;
};

type CancelDelegatedTaskDeps = Pick<ReturnType<typeof makeThreadDispatch>, "dispatch"> & {
  readonly orchestrator: Pick<
    ThreadManagementServiceShape,
    "getThreadRecords" | "getThreadShell" | "listAppOwnedChildThreadIds" | "cancelDelegatedTask"
  >;
  readonly loadDelegatedTaskView: ThreadManagementServiceShape["loadDelegatedTaskView"];
  readonly waitForDelegatedTask?: ThreadManagementServiceShape["waitForDelegatedTask"];
};

const withWakePolicyFailureLogging =
  (taskId: NodeId) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
          taskId,
          outcome:
            typeof error === "object" &&
            error !== null &&
            "_tag" in error &&
            error._tag === "OrchestratorCommandPreviouslyRejectedError"
              ? "previously_rejected"
              : "dispatch_failed",
          error,
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
          taskId,
          outcome: "defect",
          cause,
        }),
      ),
    );

const delegatedTaskWaitDelivered = (result: ThreadManagementDelegatedTaskWaitResult): boolean => {
  if (result.delivered === false || result.timedOut || result.view === null) return false;
  if (result.delivered === true) return true;
  const status = endedCancelStatus(result.view.task.status);
  return result.view.task.result !== null || status !== undefined;
};

const waitThenConfirm = <E>(
  waitForDelegatedTask: ThreadManagementServiceShape["waitForDelegatedTask"],
  input: ThreadManagementWaitForDelegatedTaskInput<E>,
): Effect.Effect<ThreadManagementDelegatedTaskWaitResult, ThreadManagementError | E> =>
  input.confirm === undefined
    ? waitForDelegatedTask(input)
    : waitForDelegatedTask(input).pipe(Effect.flatMap(input.confirm));

export const withDelegatedTaskWakePolicy =
  (
    deps: Pick<CancelDelegatedTaskDeps, "dispatch"> & {
      readonly orchestrator: Pick<ThreadManagementServiceShape, "getThreadRecords">;
    },
    waitForDelegatedTask: ThreadManagementServiceShape["waitForDelegatedTask"],
  ): ThreadManagementServiceShape["waitForDelegatedTask"] =>
  (input) =>
    (input.restore === undefined
      ? waitThenConfirm(waitForDelegatedTask, input)
      : input.restore(waitThenConfirm(waitForDelegatedTask, input))
    ).pipe(
      Effect.onExit((exit) => {
        const commandId: CommandId | undefined = input.wakePolicyCommandId;
        if (commandId === undefined) return Effect.void;
        if (Exit.isSuccess(exit) && delegatedTaskWaitDelivered(exit.value)) return Effect.void;
        return Effect.gen(function* () {
          const { subagents } = yield* deps.orchestrator.getThreadRecords(
            input.parentThreadId,
            ["subagents"],
            { subagentIds: [input.taskId] },
          );
          const task = subagents.find((candidate) => candidate.id === input.taskId);
          if (
            task !== undefined &&
            (task.completionWake === "never" || isWorkerDelegationId(task.id))
          ) {
            return;
          }
          yield* deps.dispatch({
            type: "delegated_task.wake-policy",
            commandId,
            parentThreadId: input.parentThreadId,
            taskId: input.taskId,
            completionWake: "always",
          });
        }).pipe(withWakePolicyFailureLogging(input.taskId));
      }),
    );

const endedCancelStatus = (
  status: string | undefined,
): ThreadManagementCancelAppOwnedDelegatedTaskResult["status"] | undefined => {
  switch (status) {
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
      return status;
    case "rolled_back":
      return "cancelled";
    default:
      return undefined;
  }
};

const assembledCancelStatus = (
  view: ThreadManagementDelegatedTaskView,
): ThreadManagementCancelAppOwnedDelegatedTaskResult["status"] | undefined => {
  const workState =
    view.task.result !== null
      ? "result_available"
      : view.heldForRestart === true
        ? "working"
        : (view.taskWorkState ?? "working");
  const runStatus = endedCancelStatus(view.taskResultRun?.status ?? view.childRun?.status);
  if (view.task.result !== null) {
    return endedCancelStatus(view.task.status) ?? runStatus;
  }
  if (workState === "result_available") {
    return view.task.cancelledRunId !== undefined && view.taskResultRun?.status === "completed"
      ? "interrupted"
      : runStatus;
  }
  return endedCancelStatus(view.task.status);
};

const stopDelegatedChild = Effect.fn("ThreadManagementService.stopDelegatedChild")(function* (
  deps: CancelDelegatedTaskDeps,
  input: ThreadManagementCancelAppOwnedDelegatedTaskInput,
  childThreadId: ThreadId,
  childRunId: RunId | undefined,
) {
  yield* deps.orchestrator
    .cancelDelegatedTask({
      parentThreadId: input.parentThreadId,
      taskId: input.taskId,
      command: {
        type: "thread.stop",
        commandId: input.commandId,
        threadId: childThreadId,
        stopDelegatedTasks: false,
        reason: input.reason,
      },
      stopDescendants: (remoteDispatch) =>
        input.stopDelegatedTasks({
          threadId: childThreadId,
          commandId: input.commandId,
          reason: input.reason,
          remoteDispatch,
        }),
    })
    .pipe(Effect.mapError((cause) => delegatedTaskFailed(input.taskId, "stop", { cause })));
  const stopped = yield* deps.orchestrator.getThreadRecords(childThreadId, ["runs"]);
  for (const run of stopped.runs) {
    if (run.status !== "queued" || (run.delegatedTaskId !== input.taskId && run.id !== childRunId))
      continue;
    yield* deps.dispatch({
      type: "queued-run.cancel",
      commandId: input.queuedRunCommandId(run.id),
      threadId: childThreadId,
      runId: run.id,
      expectedRevision: run.queueRevision ?? 0,
    });
  }
});

const cancelOrphanDelegatedTask = Effect.fn("ThreadManagementService.cancelOrphanDelegatedTask")(
  function* (
    deps: CancelDelegatedTaskDeps,
    input: ThreadManagementCancelAppOwnedDelegatedTaskInput,
    view: ThreadManagementDelegatedTaskView,
  ) {
    if (view.task.runId == null || !isOrchestrationV2WorkActive(view.task.status)) return false;
    yield* deps.dispatch({
      type: "subagent.stop",
      commandId: input.orphanCommandId,
      threadId: input.parentThreadId,
      runId: view.task.runId,
      subagentId: view.task.id,
    });
    const { subagents } = yield* deps.orchestrator.getThreadRecords(
      input.parentThreadId,
      ["subagents"],
      { subagentIds: [input.taskId] },
    );
    return subagents.some((task) => task.id === input.taskId && task.status === "cancelled");
  },
);

export const makeCancelAppOwnedDelegatedTask = (
  deps: CancelDelegatedTaskDeps,
): ThreadManagementServiceShape["cancelAppOwnedDelegatedTask"] =>
  Effect.fn("ThreadManagementService.cancelAppOwnedDelegatedTask")(function* (
    input: ThreadManagementCancelAppOwnedDelegatedTaskInput,
  ): Effect.fn.Return<
    ThreadManagementCancelAppOwnedDelegatedTaskResult,
    ThreadManagementFailure | ThreadManagementDelegatedTaskError
  > {
    const view = yield* deps.loadDelegatedTaskView({
      parentThreadId: input.parentThreadId,
      taskId: input.taskId,
    });
    const childThreadId = view?.childThreadId ?? null;
    if (view === null || childThreadId === null) {
      return yield* delegatedTaskFailed(input.taskId, "not_found");
    }
    const parentThread = (yield* deps.orchestrator.getThreadRecords(input.parentThreadId, []))
      .thread;
    yield* assertDescendantsWithinParentModes(
      deps.orchestrator,
      parentThread,
      input.taskId,
    )(childThreadId);
    const skipDispose =
      view.task.completionDelivery?.state === "disposed" || view.task.completionWake === "never";
    const disposeCompletionDelivery = skipDispose
      ? Effect.void
      : deps
          .dispatch({
            type: "delegated_task.completion-delivery.dispose",
            commandId: input.disposeCommandId,
            parentThreadId: input.parentThreadId,
            taskId: input.taskId,
          })
          .pipe(
            Effect.asVoid,
            Effect.mapError((cause) => delegatedTaskFailed(input.taskId, "dispose", { cause })),
          );
    const childRunId = view.childRun?.id;
    const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
    const stopWithinLimit = stopDelegatedChild(deps, input, childThreadId, childRunId).pipe(
      Effect.provideService(DispatchModeLimit, {
        runtimeMode: parentThread.runtimeMode,
        interactionMode: parentThread.interactionMode,
        refused,
      }),
      Effect.catch((error) =>
        Effect.flatMap(Ref.get(refused), (refusal) =>
          Effect.fail(
            refusal === undefined
              ? error
              : delegatedTaskFailed(input.taskId, "mode_escalation", {
                  threadId: refusal.threadId,
                  refusal,
                }),
          ),
        ),
      ),
    );
    const terminalStatus = assembledCancelStatus(view);
    if (terminalStatus !== undefined) {
      yield* stopWithinLimit;
      const cancelled = yield* cancelOrphanDelegatedTask(deps, input, view);
      yield* disposeCompletionDelivery;
      return {
        taskId: input.taskId,
        status: cancelled ? "cancelled" : terminalStatus,
      };
    }
    const child = yield* deps.orchestrator.getThreadRecords(childThreadId, ["runs"]);
    const workState =
      view.task.result !== null
        ? "result_available"
        : view.heldForRestart === true
          ? "working"
          : (view.taskWorkState ?? "working");
    if (
      workState !== "waiting_for_children" &&
      latestActiveRun(child) === undefined &&
      !child.runs.some(
        (run) =>
          run.status === "queued" &&
          (run.delegatedTaskId === input.taskId || run.id === childRunId),
      )
    ) {
      if (yield* cancelOrphanDelegatedTask(deps, input, view)) {
        return { taskId: input.taskId, status: "cancelled" };
      }
      return yield* delegatedTaskFailed(input.taskId, "not_cancellable");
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
    return { taskId: input.taskId, status: "cancel_requested" };
  });

export const makeThreadDelegation = (
  deps: CancelDelegatedTaskDeps & {
    readonly waitForDelegatedTask: ThreadManagementServiceShape["waitForDelegatedTask"];
  },
) => ({
  requestDelegatedTask: makeRequestDelegatedTask(deps),
  cancelAppOwnedDelegatedTask: makeCancelAppOwnedDelegatedTask(deps),
  waitForDelegatedTask: withDelegatedTaskWakePolicy(deps, deps.waitForDelegatedTask),
});
