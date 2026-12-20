import { CommandId, type MessageId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  type ProviderContinuationRequest,
  ProviderContinuationRequests,
} from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as EffectOutbox from "../../outbox/EffectOutbox.ts";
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

export function delegatedCompletionCommandId(request: ProviderContinuationRequest) {
  const completion = request.delegatedCompletion;
  return CommandId.make(
    `command:delegated-completion:${JSON.stringify([request.threadId, completion.parentRunId, completion.generation, completion.messageId])}`,
  );
}

// A new intake is allowed only after the mailbox proves this earlier steer was not accepted.
function reconciledCommandId(
  request: ProviderContinuationRequest,
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "providerTurns">,
) {
  const base = delegatedCompletionCommandId(request);
  if (!isUndeliveredMailboxSteer(projection, request.delegatedCompletion.messageId)) return base;
  const message = projection.messages.find(
    (message) => message.id === request.delegatedCompletion.messageId,
  )!;
  const run = projection.runs.find((run) => run.id === message.runId)!;
  return CommandId.make(
    `${base}:unaccepted:${JSON.stringify([run.id, run.activeAttemptId ?? null])}`,
  );
}

/** The Outbox owns retries; each execution reconciles the current durable cohort first. */
export const dispatchDelegatedCompletion = Effect.fn("ProviderContinuationService.dispatch")(
  function* (request: ProviderContinuationRequest) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const disposeUnavailableWake = Effect.fn("ProviderContinuationService.disposeUnavailableWake")(
      function* (threadId: ThreadId, messageId: MessageId, taskId: OrchestrationV2Subagent["id"]) {
        const commandId = CommandId.make(`command:delegated-completion:dispose:${messageId}`);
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
        commandId: reconciledCommandId(request, projection),
        thread: projection.thread,
        delivery: currentDelegatedCompletionDelivery(projection, request.delegatedCompletion),
      };
    });

    const dispatchCompletion = Effect.fn("ProviderContinuationService.dispatchCompletion")(
      function* (request: ProviderContinuationRequest) {
        const { thread, delivery, commandId } = yield* readCohort(request);
        if (delivery === undefined) return;
        if (thread.archivedAt !== null || thread.deletedAt !== null) {
          yield* Effect.logInfo("orchestration-v2.provider-continuation.thread-archived", {
            threadId: request.threadId,
            providerThreadId: request.providerThreadId,
          });
          const taskId = delivery.taskIds.find(isWorkerDelegationId);
          if (taskId !== undefined) {
            yield* disposeUnavailableWake(request.threadId, delivery.messageId, taskId);
          }
          return;
        }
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
      },
    );

    yield* dispatchCompletion(request);
  },
);

/** Persist before returning to the post-commit caller; startup rescans open cohorts after a crash. */
export const layer = Layer.effect(
  ProviderContinuationRequests,
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.ExecutionOutbox;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    return {
      offer: Effect.fn("ProviderContinuationService.offer")(function* (
        request: ProviderContinuationRequest,
      ) {
        const projection = yield* projections
          .getThreadRecords(request.threadId, ["messages", "runs", "providerTurns", "subagents"], {
            messageIds: [request.delegatedCompletion.messageId],
          })
          .pipe(Effect.orDie);
        if (!currentDelegatedCompletionDelivery(projection, request.delegatedCompletion)) return;
        const commandId = reconciledCommandId(request, projection);
        yield* outbox
          .enqueue([
            {
              id: `effect:${commandId}`,
              ...(request.recovery === "startup" ? { recoverCompletion: true as const } : {}),
              commandId,
              threadId: request.threadId,
              request: {
                type: "provider-runtime.continue",
                sourceRunId: request.delegatedCompletion.parentRunId,
                delegatedCompletion: {
                  generation: request.delegatedCompletion.generation,
                  messageId: request.delegatedCompletion.messageId,
                  providerThreadId: request.providerThreadId,
                },
              },
            },
          ])
          .pipe(Effect.orDie);
        yield* outbox.notifyAvailable();
      }),
    };
  }),
);
