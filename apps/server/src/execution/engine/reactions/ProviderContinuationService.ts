import type { MessageId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import {
  type ProviderContinuationRequest,
  ProviderContinuationRequests,
} from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import { awaitStartupRecovery } from "../../recovery/startupBarriers.ts";
import * as ThreadManagementService from "../threads/ThreadManagementService.ts";
import { isUndeliveredMailboxSteer } from "../policy/NotificationMailbox.ts";
import { DisposeSystemWake, isSystemWakeDisposed } from "../../binding/systemWakeSnapshot.ts";
import { isWorkerDelegationId } from "../../binding/workerCausality.ts";

function delegatedCompletionText(taskIds: ReadonlyArray<string>): string {
  const taskList = taskIds.join(", ");
  return taskIds.length === 1
    ? `Delegated task ${taskList} reached a terminal state. Use task_status with taskId ${taskList} to read the result.`
    : `Delegated tasks ${taskList} reached terminal states. Use task_status with each taskId to read the results.`;
}

function currentDelegatedCompletionDelivery(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "providerTurns"> & {
    readonly subagents?: ReadonlyArray<Pick<OrchestrationV2Subagent, "id" | "completionWake">>;
  },
  completion: ProviderContinuationRequest["delegatedCompletion"],
) {
  const sourceRun = projection.runs.find((candidate) => candidate.id === completion.parentRunId);
  const delivery = sourceRun?.delegatedCompletion?.delivery;
  const alreadyDispatched = projection.messages.some(
    (message) => message.id === completion.messageId,
  );
  if (
    sourceRun?.delegatedCompletion?.disposition !== "open" ||
    delivery === null ||
    delivery === undefined ||
    delivery.generation !== completion.generation ||
    delivery.messageId !== completion.messageId ||
    (alreadyDispatched && !isUndeliveredMailboxSteer(projection, completion.messageId))
  ) {
    return undefined;
  }
  const neverWakeTaskIds = new Set(
    (projection.subagents ?? [])
      .filter((task) => task.completionWake === "never")
      .map((task) => task.id),
  );
  const taskIds = delivery.taskIds.filter((taskId) => !neverWakeTaskIds.has(taskId));
  return taskIds.length === 0 ? undefined : { ...delivery, taskIds };
}

function delegatedCompletionRetryKey(request: ProviderContinuationRequest): string {
  const completion = request.delegatedCompletion;
  return `${request.threadId}:${completion.parentRunId}:${completion.generation}:${completion.messageId}`;
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const ids = yield* IdAllocator.IdAllocatorV2;
    const requests = yield* ProviderContinuationRequests;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const retryAttempts = yield* Ref.make(new Map<string, number>());
    const continuations = yield* KeyedLock.makeRunner<ThreadId>();

    const clearRetryAttempt = (key: string) =>
      Ref.update(retryAttempts, (current) => {
        if (!current.has(key)) return current;
        const updated = new Map(current);
        updated.delete(key);
        return updated;
      });

    const nextRetryDelay = (key: string) =>
      Ref.modify(retryAttempts, (current) => {
        const attempt = current.get(key) ?? 0;
        const updated = new Map(current);
        updated.set(key, attempt + 1);
        return [Math.min(100 * 2 ** Math.min(attempt, 6), 5_000), updated] as const;
      });

    const disposeUnavailableWake = Effect.fn("ProviderContinuationService.disposeUnavailableWake")(
      function* (threadId: ThreadId, messageId: MessageId, taskId: OrchestrationV2Subagent["id"]) {
        const commandId = yield* ids.allocate.command({
          fixtureName: "delegated-completion",
          commandName: "dispose-unavailable",
        });
        yield* threads
          .dispatch({
            type: "delegated_task.completion-delivery.dispose",
            commandId,
            parentThreadId: threadId,
            taskId,
          })
          .pipe(Effect.provideService(DisposeSystemWake, messageId));
      },
    );

    const readCohort = Effect.fn("ProviderContinuationService.readCohort")(function* (
      request: ProviderContinuationRequest,
    ) {
      const projection = yield* threads.getThreadRecords(
        request.threadId,
        ["messages", "runs", "providerTurns", "subagents"],
        { messageIds: [request.delegatedCompletion.messageId] },
      );
      return {
        thread: projection.thread,
        delivery: currentDelegatedCompletionDelivery(projection, request.delegatedCompletion),
      };
    });

    const dispatchCompletion = Effect.fn("ProviderContinuationService.dispatchCompletion")(
      function* (request: ProviderContinuationRequest) {
        const key = delegatedCompletionRetryKey(request);
        const { thread, delivery } = yield* readCohort(request);
        if (delivery === undefined) return yield* clearRetryAttempt(key);
        if (thread.archivedAt !== null || thread.deletedAt !== null) {
          yield* Effect.logInfo("orchestration-v2.provider-continuation.thread-archived", {
            threadId: request.threadId,
            providerThreadId: request.providerThreadId,
          });
          const taskId = delivery.taskIds.find(isWorkerDelegationId);
          if (taskId !== undefined) {
            yield* disposeUnavailableWake(request.threadId, delivery.messageId, taskId);
          }
          return yield* clearRetryAttempt(key);
        }
        const commandId = yield* ids.allocate.command({
          fixtureName: "delegated-completion",
          commandName: "dispatch",
        });
        const dispose = disposeUnavailableWake(
          request.threadId,
          delivery.messageId,
          delivery.taskIds[0]!,
        );
        yield* threads
          .dispatch({
            type: "message.dispatch",
            commandId,
            threadId: request.threadId,
            messageId: delivery.messageId,
            text: delegatedCompletionText(delivery.taskIds),
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "server",
            delegatedCompletion: {
              parentRunId: request.delegatedCompletion.parentRunId,
              generation: delivery.generation,
              taskIds: delivery.taskIds,
            },
          })
          .pipe(
            Effect.catchTags({
              OrchestratorDispatchError: (error) =>
                isSystemWakeDisposed(error.cause)
                  ? Effect.logInfo("Worker wake disposed", {
                      threadId: request.threadId,
                      reason: error.cause.reason,
                    }).pipe(Effect.andThen(dispose))
                  : Effect.fail(error),
              ThreadManagementProviderInstanceDisabledError: () => dispose,
            }),
          );
        yield* clearRetryAttempt(key);
      },
    );

    const retryCompletion = Effect.fn("ProviderContinuationService.retryCompletion")(function* (
      request: ProviderContinuationRequest,
    ) {
      const key = delegatedCompletionRetryKey(request);
      const delay = yield* nextRetryDelay(key);
      yield* Effect.sleep(`${delay} millis`);
      const { delivery } = yield* readCohort(request);
      if (delivery === undefined) return yield* clearRetryAttempt(key);
      yield* requests.offer(request);
    });

    yield* requests.take.pipe(
      Effect.flatMap((request) =>
        dispatchCompletion(request).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              yield* Effect.logWarning("orchestration-v2.provider-continuation.dispatch-failed", {
                threadId: request.threadId,
                providerThreadId: request.providerThreadId,
                cause,
              });
              yield* retryCompletion(request).pipe(
                Effect.catchCause((retryCause) =>
                  Effect.logWarning("orchestration-v2.provider-continuation.retry-check-failed", {
                    threadId: request.threadId,
                    providerThreadId: request.providerThreadId,
                    cause: retryCause,
                  }).pipe(Effect.andThen(requests.offer(request))),
                ),
                Effect.forkScoped,
              );
            }),
          ),
          // A dispatch can wait on its parent's lock, so only its own thread's later requests queue behind it.
          (handled) => continuations.run(request.threadId, handled),
        ),
      ),
      Effect.forever,
      (loop) => Effect.andThen(awaitStartupRecovery, loop),
      Effect.forkScoped,
    );
  }),
);
