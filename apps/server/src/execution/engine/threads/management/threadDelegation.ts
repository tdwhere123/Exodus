import { type CommandId, type NodeId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { isWorkerDelegationId } from "../../../binding/workerCausality.ts";
import type { makeThreadDispatch } from "./threadDispatch.ts";
import {
  type ThreadManagementDelegatedTaskWaitResult,
  type ThreadManagementError,
  type ThreadManagementServiceShape,
  type ThreadManagementWaitForDelegatedTaskInput,
} from "./threadManagementTypes.ts";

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

const isEndedTaskStatus = (status: string): boolean =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted" ||
  status === "rolled_back";

const delegatedTaskWaitDelivered = (result: ThreadManagementDelegatedTaskWaitResult): boolean => {
  if (result.delivered === false || result.timedOut || result.view === null) return false;
  if (result.delivered === true) return true;
  const { result: taskResult, status } = result.view.task;
  return taskResult !== null || isEndedTaskStatus(status);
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
    deps: Pick<ReturnType<typeof makeThreadDispatch>, "dispatch"> & {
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
