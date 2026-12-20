import type {
  ExecutionSnapshotId,
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Stream from "effect/Stream";
import type { CommandJournal } from "./commandJournal.ts";
import type { CommandReceipts, ThreadCommandReceipt } from "./CommandReceiptStore.ts";
import { commandThreadId, isUnobservedAcknowledgement } from "./commandScope.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "./commandErrors.ts";
import {
  buildCommandCommitInput,
  isReceiptOnlyDispatchPlan,
  recordDispatchPlanRejection,
  resolveExecutionRunAttachment,
  validateDispatchPlan,
  validateThreadCommandReceipt,
  type CommandDispatchPlan,
  type OrchestratorV2DispatchResult,
} from "./commandPlan.ts";
import { queueResultProof } from "./queue/queueReceipts.ts";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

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
    command.type === "notification.delivery.accept" ? command.threadId : undefined;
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

const validateSteerClearReceipt = Effect.fn("Orchestrator.validateSteerClearReceipt")(function* (
  command: OrchestrationV2ServerCommand,
  receipt: ThreadCommandReceipt,
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
) {
  if (command.type === "queue.reconcile-steer-clear") {
    const reconciled = storedEvents.find(
      ({ sequence, event }) =>
        sequence <= receipt.resultSequence && event.type === "thread.queue-pause-updated",
    )?.event;
    const hold = reconciled?.type === "thread.queue-pause-updated" ? reconciled.payload.hold : null;
    const { outcome } = command;
    const clear = hold?.steerClear;
    const matchesOutcome =
      outcome.status === "unknown"
        ? clear?.status === "unknown"
        : clear?.status === "reconciled" &&
          clear.messageIds.length === outcome.unreadMessageIds.length &&
          outcome.unreadMessageIds.every((id, index) => id === clear.messageIds[index]);
    if (hold?.interruptCommandId !== command.interruptCommandId || !matchesOutcome) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The steer clear result conflicts with the committed reconciliation.",
      });
    }
  }
});

interface PreparedCommand {
  readonly command: OrchestrationV2ServerCommand;
  readonly opening: boolean;
  readonly snapshotId: ExecutionSnapshotId | undefined;
  readonly protectedSteer?: boolean | undefined;
  readonly plan: Effect.Effect<CommandDispatchPlan, OrchestratorV2Error>;
  readonly beforeCommit: (
    execution: Parameters<CommandJournal["commitCommand"]>[0]["execution"],
    plan: CommandDispatchPlan,
  ) => Effect.Effect<void, OrchestratorV2Error>;
}

// The caller holds the kernel writer for replay, authorization, planning and commit.
// Planning adapters cannot accept a command or independently advance its queue.
export const executeCommand = Effect.fn("ExecutionKernel.executeCommand")(function* (input: {
  readonly command: OrchestrationV2ServerCommand;
  readonly journal: CommandJournal;
  readonly receipts: CommandReceipts["Service"];
  readonly prepare: Effect.Effect<PreparedCommand, OrchestratorV2Error>;
  readonly startAcceptedQueue: (
    command: OrchestrationV2ServerCommand,
    receipt: ThreadCommandReceipt,
    replay?: boolean,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly catchUpBeforeSend: (threadId: ThreadId) => Effect.Effect<unknown, OrchestratorV2Error>;
  readonly offerDeliveries: (threadId: ThreadId) => Effect.Effect<unknown, OrchestratorV2Error>;
  readonly advanceAfterSteer: (threadId: ThreadId) => Effect.Effect<unknown, OrchestratorV2Error>;
}): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
  const { journal, receipts } = input;
  const replay = Effect.fn("ExecutionKernel.replayReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    receipt: ThreadCommandReceipt,
    committedEvents?: ReadonlyArray<OrchestrationV2StoredEvent>,
  ) {
    yield* validateThreadCommandReceipt(command, receipt);
    const storedEvents =
      committedEvents ??
      (yield* journal.readByCommandId({ commandId: command.commandId }).pipe(
        Stream.runCollect,
        Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(events)),
        mapDispatchError(command),
      ));
    yield* validateSteerClearReceipt(command, receipt, storedEvents);
    yield* input.startAcceptedQueue(command, receipt, true);
    return { sequence: receipt.resultSequence, storedEvents, replayed: true as const };
  });
  const existing = yield* receipts
    .getByCommandId(input.command.commandId)
    .pipe(mapDispatchError(input.command));
  if (Option.isSome(existing)) return yield* replay(input.command, existing.value);

  const prepared = yield* input.prepare;
  const { command } = prepared;
  if (!prepared.opening && shouldFlushQueueBeforeMessageDispatch(command)) {
    yield* input.catchUpBeforeSend(command.threadId);
  }
  const plan = yield* prepared.plan.pipe(
    Effect.flatMap((plan) => validateDispatchPlan(command, plan, prepared)),
    Effect.catch((cause) => recordDispatchPlanRejection(journal, command, cause)),
  );
  if (isReceiptOnlyDispatchPlan(plan)) {
    // A Stop that ended nothing still pins its receipt, so a retry cannot stop later work.
    const sequence = yield* journal
      .latestSequence({ threadId: commandThreadId(command) })
      .pipe(mapDispatchError(command));
    const inserted = yield* receipts
      .insertIfAbsent({
        commandId: command.commandId,
        threadId: commandThreadId(command),
        commandType: command.type,
        acceptedAt: yield* DateTime.now,
        resultSequence: sequence,
        status: "accepted",
        error: null,
      })
      .pipe(mapDispatchError(command));
    if (inserted) return { sequence, storedEvents: [] };
    const receipt = yield* receipts
      .getByCommandId(command.commandId)
      .pipe(mapDispatchError(command));
    if (Option.isNone(receipt)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Conflicting receipt is not a thread command receipt.",
      });
    }
    return yield* replay(command, receipt.value);
  }

  const acceptedAt = plan.events.at(-1)?.occurredAt ?? (yield* DateTime.now);
  const execution = yield* resolveExecutionRunAttachment(command, plan.events, prepared.snapshotId);
  yield* prepared.beforeCommit(execution, plan);
  const committed = yield* journal
    .commitCommand({
      ...buildCommandCommitInput({ command, plan, acceptedAt, execution }),
      resultProof: queueResultProof(command, plan.events),
    })
    .pipe(mapDispatchError(command));
  // A receipt discovered inside the transaction has the same authority as an early hit.
  // Only the winning write may initiate fresh deliveries or advance a steer follow-up.
  if (!committed.committed) {
    return yield* replay(command, committed.receipt, committed.storedEvents);
  }
  yield* validateThreadCommandReceipt(command, committed.receipt);
  if (
    command.type === "queued-run.start" ||
    command.type === "queue.resume" ||
    (command.type === "message.dispatch" && command.heldQueueDisposition !== undefined)
  ) {
    yield* input.startAcceptedQueue(command, committed.receipt);
  }
  const followUp = planPostCommitFollowUps(command, committed.storedEvents);
  if (followUp.offerDelegatedDeliveriesThreadId !== undefined) {
    yield* input.offerDeliveries(followUp.offerDelegatedDeliveriesThreadId);
  }
  if (followUp.offerParentDelegatedDeliveriesThreadId !== undefined) {
    yield* input.offerDeliveries(followUp.offerParentDelegatedDeliveriesThreadId);
  }
  if (followUp.advanceQueueAfterSteerFollowUpThreadId !== undefined) {
    yield* input.advanceAfterSteer(followUp.advanceQueueAfterSteerFollowUpThreadId);
  }
  return { sequence: committed.receipt.resultSequence, storedEvents: committed.storedEvents };
});
