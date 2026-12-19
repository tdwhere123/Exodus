import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

export function isUnobservedAcknowledgement(
  command: OrchestrationV2ServerCommand,
): command is Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "delegated_task.completion-delivery.acknowledge" }
> & { readonly observedByRunId: null } {
  return (
    command.type === "delegated_task.completion-delivery.acknowledge" &&
    command.observedByRunId === null
  );
}

interface PostCommitFollowUpPlan {
  readonly offerDelegatedDeliveriesThreadId?: ThreadId;
  readonly offerParentDelegatedDeliveriesThreadId?: ThreadId;
  readonly advanceQueueAfterSteerFollowUpThreadId?: ThreadId;
}

// The run-end release can lag behind a new send; start the queue first so the send waits behind it.
// A restart continuation resumes the ended run, so it must not be overtaken by the queue.
// A steer follow-up takes its place first and starts the queue after it commits.
export function shouldFlushQueueBeforeMessageDispatch(
  command: OrchestrationV2ServerCommand,
): command is Extract<OrchestrationV2ServerCommand, { readonly type: "message.dispatch" }> {
  return (
    command.type === "message.dispatch" &&
    command.heldQueueDisposition === undefined &&
    command.restartContinuationOfRunId === undefined &&
    command.usageLimitContinuationOfRunId === undefined &&
    command.steerFollowUpOfRunId === undefined &&
    (command.dispatchMode.type === "start_immediately" ||
      command.dispatchMode.type === "queue_after_active" ||
      command.dispatchMode.type === "defer_start")
  );
}

export function planPostCommitFollowUps(
  command: OrchestrationV2ServerCommand,
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
): PostCommitFollowUpPlan {
  const offerDelegatedDeliveriesThreadId =
    command.type === "notification.delivery.accept" ||
    // A steer restart that settled a wake can reserve the next one for its siblings.
    ((command.type === "message.dispatch" || command.type === "queued-message.promote-to-steer") &&
      storedEvents.some(
        ({ event }) =>
          event.type === "subagent.updated" &&
          event.payload.completionDelivery?.state === "claimed",
      ))
      ? command.threadId
      : undefined;
  const offerParentDelegatedDeliveriesThreadId =
    command.type === "delegated_task.wake-policy" ||
    command.type === "delegated_task.remote.complete" ||
    isUnobservedAcknowledgement(command)
      ? command.parentThreadId
      : undefined;
  const advanceQueueAfterSteerFollowUpThreadId =
    command.type === "message.dispatch" &&
    (command.steerFollowUpOfRunId !== undefined ||
      (command.usageLimitContinuationOfRunId !== undefined &&
        storedEvents.some(
          ({ event }) => event.type === "run.created" && event.payload.status === "queued",
        )))
      ? command.threadId
      : undefined;

  return {
    ...(offerDelegatedDeliveriesThreadId === undefined ? {} : { offerDelegatedDeliveriesThreadId }),
    ...(offerParentDelegatedDeliveriesThreadId === undefined
      ? {}
      : { offerParentDelegatedDeliveriesThreadId }),
    ...(advanceQueueAfterSteerFollowUpThreadId === undefined
      ? {}
      : { advanceQueueAfterSteerFollowUpThreadId }),
  };
}

// The caller holds the kernel writer throughout replay, preparation, commit and advancement.
export const writeCommand = Effect.fn("ExecutionKernel.writeCommand")(function* <
  Receipt,
  Result extends { readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent> },
  E,
  R,
>(input: {
  readonly receipt: Effect.Effect<Option.Option<Receipt>, E, R>;
  readonly replay: (receipt: Receipt) => Effect.Effect<Result, E, R>;
  readonly prepare: Effect.Effect<
    {
      readonly command: OrchestrationV2ServerCommand;
      readonly opening: boolean;
      readonly commit: Effect.Effect<
        { readonly result: Result; readonly runFollowUps: boolean },
        E,
        R
      >;
    },
    E,
    R
  >;
  readonly catchUpBeforeSend: (threadId: ThreadId) => Effect.Effect<unknown, E, R>;
  readonly offerDeliveries: (threadId: ThreadId) => Effect.Effect<unknown, E, R>;
  readonly advanceAfterSteer: (threadId: ThreadId) => Effect.Effect<unknown, E, R>;
}) {
  const receipt = yield* input.receipt;
  if (Option.isSome(receipt)) return yield* input.replay(receipt.value);
  const prepared = yield* input.prepare;
  if (!prepared.opening && shouldFlushQueueBeforeMessageDispatch(prepared.command)) {
    yield* input.catchUpBeforeSend(prepared.command.threadId);
  }
  const { result, runFollowUps } = yield* prepared.commit;
  if (!runFollowUps) return result;
  const followUp = planPostCommitFollowUps(prepared.command, result.storedEvents);
  if (followUp.offerDelegatedDeliveriesThreadId !== undefined) {
    yield* input.offerDeliveries(followUp.offerDelegatedDeliveriesThreadId);
  }
  if (followUp.offerParentDelegatedDeliveriesThreadId !== undefined) {
    yield* input.offerDeliveries(followUp.offerParentDelegatedDeliveriesThreadId);
  }
  if (followUp.advanceQueueAfterSteerFollowUpThreadId !== undefined) {
    yield* input.advanceAfterSteer(followUp.advanceQueueAfterSteerFollowUpThreadId);
  }
  return result;
});
