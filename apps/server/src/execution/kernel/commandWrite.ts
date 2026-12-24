import type {
  ExecutionAppThread,
  ExecutionDomainEvent,
  ExecutionSnapshotId,
  ExecutionServerCommand,
  ExecutionStoredEvent,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Stream from "effect/Stream";
import type { CommandJournal } from "./commandJournal.ts";
import type { ThreadCommandExecutor } from "./ThreadCommandExecutor.ts";
import { DispatchExecutionSnapshot } from "../binding/executionSnapshots.ts";
import type {
  UnifiedCommandReceiptStore,
  StoredCommandReceiptResultProof,
  ThreadCommandReceipt,
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  commandThreadId,
  isUnobservedAcknowledgement,
  resolveCommandDispatchLockStrategy,
  shouldSkipForkSourceLock,
} from "./commandScope.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "./commandErrors.ts";
import {
  buildCommandCommitInput,
  commandPayloadDigest,
  isReceiptOnlyDispatchPlan,
  recordDispatchPlanRejection,
  resolveExecutionRunAttachment,
  validateDispatchPlan,
  validateThreadCommandReceipt,
  type CommandDispatchPlan,
} from "./commandPlan.ts";
import type { OrchestratorV2DispatchResult } from "./writeAuthority.ts";
import {
  validateWriteCommand,
  type ThreadWriteOwner,
  type WriteFor,
  type WriteOwner,
} from "./writeAuthority.ts";
import { queueResultProof } from "./queueProof.ts";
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
  command: ExecutionServerCommand,
): command is Extract<ExecutionServerCommand, { readonly type: "message.dispatch" }> {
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
  command: ExecutionServerCommand,
  storedEvents: ReadonlyArray<ExecutionStoredEvent>,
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

const buildCommandResultProof = (
  inputCommand: ExecutionServerCommand,
  committedCommand: ExecutionServerCommand,
  events: readonly ExecutionDomainEvent[],
): StoredCommandReceiptResultProof => {
  const payloadHash = commandPayloadDigest(inputCommand);
  const base = queueResultProof(committedCommand, events);
  if (base !== undefined) {
    return { ...base, payloadHash };
  }
  return {
    schemaVersion: 1,
    commandType: committedCommand.type,
    target: { kind: "thread", threadId: commandThreadId(committedCommand) },
    outcome: { kind: "accepted" },
    queueVersion: null,
    pauseVersion: null,
    affectedRunIds:
      committedCommand.type === "run.output.submit"
        ? [committedCommand.runId]
        : committedCommand.type === "message.dispatch" &&
            (committedCommand.dispatchMode.type === "steer_active" ||
              committedCommand.dispatchMode.type === "restart_active")
          ? [committedCommand.dispatchMode.targetRunId]
          : [],
    payloadHash,
  };
};

const validateSteerClearReceipt = Effect.fn("Orchestrator.validateSteerClearReceipt")(function* (
  command: ExecutionServerCommand,
  receipt: ThreadCommandReceipt,
  storedEvents: ReadonlyArray<ExecutionStoredEvent>,
) {
  if (command.type === "queue.reconcile-steer-clear") {
    // Self-contained receipts verify interruptCommandId and outcome via payloadHash,
    // remaining valid even after 24h event journal pruning.
    if (receipt.resultProof?.payloadHash !== undefined) {
      return;
    }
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
  readonly command: ExecutionServerCommand;
  readonly opening: boolean;
  readonly snapshotId: ExecutionSnapshotId | undefined;
  readonly protectedSteer?: boolean | undefined;
  readonly plan: Effect.Effect<CommandDispatchPlan, OrchestratorV2Error>;
  readonly beforeCommit: (
    execution: Parameters<CommandJournal["commitCommand"]>[0]["execution"],
    plan: CommandDispatchPlan,
  ) => Effect.Effect<void, OrchestratorV2Error>;
}

interface CommandWriteInput {
  readonly owner: WriteOwner | ThreadWriteOwner;
  readonly command: ExecutionServerCommand;
  readonly journal: CommandJournal;
  readonly receipts: UnifiedCommandReceiptStore["Service"];
  readonly prepare: Effect.Effect<PreparedCommand, OrchestratorV2Error>;
  readonly startAcceptedQueue: (
    command: ExecutionServerCommand,
    receipt: ThreadCommandReceipt,
    replay?: boolean,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly catchUpBeforeSend: (threadId: ThreadId) => Effect.Effect<unknown, OrchestratorV2Error>;
  readonly offerDeliveries: (threadId: ThreadId) => Effect.Effect<unknown, OrchestratorV2Error>;
  readonly advanceAfterSteer: (threadId: ThreadId) => Effect.Effect<unknown, OrchestratorV2Error>;
}

// The caller holds the kernel writer for replay, authorization, planning and commit.
// Planning adapters cannot accept a command or independently advance its queue.
export const executeCommand = Effect.fn("ExecutionKernel.executeCommand")(function* (
  input: CommandWriteInput,
): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
  const { journal, receipts } = input;
  const replay = Effect.fn("ExecutionKernel.replayReceipt")(function* (
    command: ExecutionServerCommand,
    receipt: ThreadCommandReceipt,
    committedEvents?: ReadonlyArray<ExecutionStoredEvent>,
  ) {
    yield* validateThreadCommandReceipt(command, receipt);
    const storedEvents =
      committedEvents ??
      (yield* journal.readByCommandId({ commandId: command.commandId }).pipe(
        Stream.runCollect,
        Effect.map((events): ReadonlyArray<ExecutionStoredEvent> => Array.from(events)),
        mapDispatchError(command),
      ));
    yield* validateSteerClearReceipt(command, receipt, storedEvents);
    yield* input.startAcceptedQueue(command, receipt, true);
    return { sequence: receipt.resultSequence, storedEvents, replayed: true as const };
  });
  const existing = yield* receipts
    .getByCommandId(input.command.commandId)
    .pipe(mapDispatchError(input.command));
  if (!(Option.isSome(existing) && existing.value.status === "rejected")) {
    yield* validateWriteCommand(input.command, input.owner).pipe(
      Effect.catch((cause) =>
        Option.isSome(existing)
          ? Effect.fail(cause)
          : recordDispatchPlanRejection(journal, input.command, cause),
      ),
    );
  }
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
        resultProof: buildCommandResultProof(input.command, command, []),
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
    return yield* replay(input.command, receipt.value);
  }

  const acceptedAt = plan.events.at(-1)?.occurredAt ?? (yield* DateTime.now);
  const execution = yield* resolveExecutionRunAttachment(command, plan.events, prepared.snapshotId);
  yield* prepared.beforeCommit(execution, plan);
  const committed = yield* journal
    .commitCommand({
      ...buildCommandCommitInput({ command, plan, acceptedAt, execution }),
      resultProof: buildCommandResultProof(input.command, command, plan.events),
    })
    .pipe(mapDispatchError(command));
  // A receipt discovered inside the transaction has the same authority as an early hit.
  // Only the winning write may initiate fresh deliveries or advance a steer follow-up.
  if (!committed.committed) {
    return yield* replay(input.command, committed.receipt, committed.storedEvents);
  }
  yield* validateThreadCommandReceipt(input.command, committed.receipt);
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
type OpenThread = Extract<ExecutionServerCommand, { type: "thread.create" }>;

export function makeCommandWriter<A, E>(
  locks: ThreadCommandExecutor["Service"],
  findThread: (id: ThreadId) => Effect.Effect<Pick<ExecutionAppThread, "lineage"> | null, E>,
  parent: (id: ThreadId) => Effect.Effect<ThreadId | undefined, E>,
  commitCommand: (
    command: ExecutionServerCommand,
    owner: WriteOwner,
    opening?: OpenThread | null,
  ) => Effect.Effect<A, E>,
) {
  // Both binding and direct commands hold intake through lineage lookup and commit.
  const run = Effect.fn("ExecutionKernel.write")(function* (
    command: ExecutionServerCommand,
    owner: WriteOwner,
    opening?: OpenThread | null,
  ) {
    const write = commitCommand(command, owner, opening);
    const scope = resolveCommandDispatchLockStrategy(command);
    switch (scope.kind) {
      case "fork": {
        // A parent must precede its side chats. Invalid forks are rejected under
        // the target lock alone to avoid reversing that order on an existing id.
        const source = yield* findThread(scope.sourceThreadId);
        const target = yield* findThread(scope.targetThreadId);
        const commit = locks.withLock(scope.targetThreadId, write);
        return yield* shouldSkipForkSourceLock(scope, source, target)
          ? commit
          : locks.withLock(scope.sourceThreadId, commit);
      }
      case "message_intake":
        return yield* locks.withMessageLock(
          scope.threadId,
          opening == null && scope.checkParentLock ? parent(scope.threadId) : Effect.undefined,
          write,
        );
      case "thread":
        return yield* scope.checkParentLock
          ? locks.withParentLock(scope.threadId, parent(scope.threadId), write)
          : locks.withLock(scope.threadId, write);
    }
  });
  return {
    dispatch: (command: ExecutionServerCommand) => run(command, "internal"),
    mutateRemoteTask: (command: WriteFor<"remote">) => run(command, "remote"),
    recordAccessRequest: (command: WriteFor<"access">) => run(command, "access"),
    reconcileSteerClear: (command: WriteFor<"steerClear">) => run(command, "steerClear"),
    sendMessage: (
      message: Extract<ExecutionServerCommand, { type: "message.dispatch" }>,
      opening: OpenThread | null,
    ) => run(message, "internal", opening),
    requestDelegatedTask: (command: WriteFor<"delegation">, snapshotId?: ExecutionSnapshotId) =>
      run(command, "delegation").pipe(Effect.provideService(DispatchExecutionSnapshot, snapshotId)),
  };
}
