import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Orchestrator from "../../commands/router/Orchestrator.ts";
import type * as ProviderSessionManager from "../../sessions/ProviderSessionManager.ts";
import {
  type ThreadManagementProviderInstanceDisabledError,
  ThreadManagementBackgroundWaitError,
  type ThreadManagementStopInput,
  type ThreadManagementServiceShape,
} from "./threadManagementTypes.ts";
import type { makeThreadDispatch } from "./threadDispatch.ts";

type ThreadBackgroundTaskDependencies = Pick<ReturnType<typeof makeThreadDispatch>, "dispatch"> & {
  readonly getThreadRecords: ThreadManagementServiceShape["getThreadRecords"];
  readonly mutateRemoteTask: ThreadManagementServiceShape["mutateRemoteTask"];
  readonly sessions: ProviderSessionManager.ProviderSessionManagerV2["Service"];
};

export const makeThreadBackgroundTasks = ({
  dispatch,
  getThreadRecords,
  mutateRemoteTask,
  sessions,
}: ThreadBackgroundTaskDependencies) => {
  const awaitBackgroundTasks: ThreadManagementServiceShape["awaitBackgroundTasks"] = Effect.fn(
    "ThreadManagementService.awaitBackgroundTasks",
  )(function* (input) {
    const unavailable = (cause?: unknown) =>
      new ThreadManagementBackgroundWaitError({
        threadId: input.threadId,
        reason: "unavailable",
        ...(cause === undefined ? {} : { cause }),
      });
    const records = yield* getThreadRecords(input.threadId, ["providerThreads"]).pipe(
      Effect.mapError(unavailable),
    );
    const providerThread = records.providerThreads.find(
      (candidate) =>
        candidate.id === records.thread.activeProviderThreadId &&
        candidate.appThreadId === input.threadId,
    );
    if (records.thread.deletedAt !== null || providerThread?.providerSessionId == null) {
      return yield* unavailable();
    }
    const runtime = yield* sessions
      .get(providerThread.providerSessionId)
      .pipe(Effect.mapError(unavailable));
    if (Option.isNone(runtime)) {
      return yield* unavailable();
    }
    if (runtime.value.awaitBackgroundTasks === undefined) {
      return yield* new ThreadManagementBackgroundWaitError({
        threadId: input.threadId,
        reason: "unsupported",
      });
    }
    const { matched } = yield* runtime.value
      .awaitBackgroundTasks({ providerThread, taskIds: input.taskIds, awaited: input.awaited })
      .pipe(
        Effect.timeout("15 seconds"),
        Effect.mapError(
          (cause) =>
            new ThreadManagementBackgroundWaitError({
              threadId: input.threadId,
              reason: "failed",
              cause,
            }),
        ),
      );
    if (input.awaited && matched.length === 0) {
      return yield* new ThreadManagementBackgroundWaitError({
        threadId: input.threadId,
        reason: "unmatched",
      });
    }
    const matchedIds = new Set(matched);
    return { matched, unmatched: input.taskIds.filter((taskId) => !matchedIds.has(taskId)) };
  });

  const stopDelegatedTasks: ThreadManagementServiceShape["stopDelegatedTasks"] = Effect.fn(
    "ThreadManagementService.stopDelegatedTasks",
  )(function* (input) {
    const { subagents } = yield* getThreadRecords(input.threadId, ["subagents"]);
    const failures: Array<
      Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
    > = [];
    const stoppedChildThreadIds = new Set<ThreadId>();
    for (const task of subagents) {
      if (task.origin !== "app_owned") continue;
      if (task.childThreadId === null) {
        // A task in a linked environment ends here; its follower then stops it there.
        // One with its result keeps it, but its thread there may run follow-up work.
        if (task.remoteChild === undefined) continue;
        const commandId = CommandId.make(`${input.commandId}:stop:${task.id}`);
        yield* (input.mutateRemoteTask ?? mutateRemoteTask)(
          task.result === null
            ? {
                type: "delegated_task.remote.complete",
                commandId,
                parentThreadId: input.threadId,
                taskId: task.id,
                status: "interrupted",
                result:
                  input.reason === undefined
                    ? "Stopped with its parent."
                    : `Stopped with its parent: ${input.reason}`,
              }
            : {
                type: "delegated_task.remote.stop",
                commandId,
                parentThreadId: input.threadId,
                taskId: task.id,
              },
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Unable to stop a delegated task", {
              parentThreadId: input.threadId,
              taskId: task.id,
              error,
            }).pipe(Effect.andThen(Effect.sync(() => failures.push(error)))),
          ),
        );
        continue;
      }
      const threadId = task.childThreadId;
      // Follow-up tasks reuse a child thread; walk its subtree only once.
      if (stoppedChildThreadIds.has(threadId)) continue;
      stoppedChildThreadIds.add(threadId);
      yield* dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`${input.commandId}:stop:${threadId}`),
        threadId,
        stopDelegatedTasks: false,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      }).pipe(
        Effect.andThen(
          stopDelegatedTasks({ threadId, commandId: input.commandId, reason: input.reason }),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Unable to stop a delegated task", {
            parentThreadId: input.threadId,
            threadId,
            error,
          }).pipe(Effect.andThen(Effect.sync(() => failures.push(error)))),
        ),
      );
    }
    if (failures[0] !== undefined) return yield* failures[0];
  });
  return { awaitBackgroundTasks, stopDelegatedTasks };
};

export const makeStopThread = ({
  dispatch,
  stopDelegatedTasks,
}: Pick<ReturnType<typeof makeThreadDispatch>, "dispatch"> & {
  readonly stopDelegatedTasks: ThreadManagementServiceShape["stopDelegatedTasks"];
}): ThreadManagementServiceShape["stopThread"] =>
  Effect.fn("ThreadManagementService.stopThread")(function* (input: ThreadManagementStopInput) {
    const stopped = yield* dispatch({
      type: "thread.stop",
      commandId: input.commandId,
      threadId: input.threadId,
      reason: input.reason,
    });
    yield* stopDelegatedTasks({
      threadId: input.threadId,
      commandId: input.commandId,
      reason: input.reason,
    });
    const interrupted = stopped.storedEvents.find(
      ({ event }) =>
        (event.type === "run.updated" && event.payload.status === "interrupted") ||
        (event.type === "turn-item.updated" &&
          event.payload.type === "run_interrupt_request" &&
          event.payload.providerTurnId !== null),
    )?.event.runId;
    return { interruptedRunId: interrupted ?? null };
  });
