import {
  isCompactionCommandMessage,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
  type ExecutionSnapshotId,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { runtimeResponseMessageId } from "../../../binding/executionDispatch.ts";
import type { CommandReceiptV2 } from "../../journal/CommandReceiptStore.ts";
import type {
  OrchestrationEffectRequestV2,
  PendingOrchestrationEffectV2,
} from "../../journal/EffectOutbox.ts";
import type { EventSinkV2Shape } from "../../commit/EventSink.ts";
import {
  formatCommandRejectionError,
  mapDispatchError,
  normalizeRejectedDispatchError,
  OrchestratorCommandIdConflictError,
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "./errors.ts";

type InterruptRun = Extract<OrchestrationV2ServerCommand, { type: "run.interrupt" }>;
type QueueDisposition = Extract<
  OrchestrationV2ServerCommand,
  { type: "queue.resume" | "queue.clear" }
>;
type QueueMutation = Extract<
  OrchestrationV2ServerCommand,
  { type: "queued-run.edit" | "queued-run.cancel" | "queued-message.promote-to-steer" }
>;

const runControlTags = [
  "run.interrupt",
  "thread.stop",
  "queued-run.start",
  "queue.reconcile-steer-clear",
  "queue.resume",
  "queue.clear",
  "queued-run.edit",
  "queued-run.cancel",
  "queued-message.promote-to-steer",
] as const satisfies readonly OrchestrationV2ServerCommand["type"][];
const runControlTagSet: ReadonlySet<OrchestrationV2ServerCommand["type"]> = new Set(runControlTags);

export type RunControlCommand = Extract<
  OrchestrationV2ServerCommand,
  { type: (typeof runControlTags)[number] }
>;

/** A public binding must name the exact attempt or queue generation it observed. */
export type BindingControlCommand =
  | (InterruptRun & Required<Pick<InterruptRun, "expectedVersion">>)
  | (QueueDisposition & Required<Pick<QueueDisposition, "expectedPauseVersion">>)
  | QueueMutation;

export function isRunControlCommand(
  command: OrchestrationV2ServerCommand,
): command is RunControlCommand {
  return runControlTagSet.has(command.type);
}

export function isBindingControlCommand(
  command: OrchestrationV2ServerCommand,
): command is BindingControlCommand {
  switch (command.type) {
    case "run.interrupt":
      return command.expectedVersion !== undefined;
    case "queue.resume":
    case "queue.clear":
      return command.expectedPauseVersion !== undefined;
    case "queued-run.edit":
    case "queued-run.cancel":
    case "queued-message.promote-to-steer":
      return true;
    default:
      return false;
  }
}

export type RuntimeRequestCommand = Extract<
  OrchestrationV2ServerCommand,
  {
    type: "runtime-request.respond" | "thread.user-input.dismiss" | "runtime-request.delivery.fail";
  }
>;

export function isRuntimeRequestCommand(
  command: OrchestrationV2ServerCommand,
): command is RuntimeRequestCommand {
  return (
    command.type === "runtime-request.respond" ||
    command.type === "thread.user-input.dismiss" ||
    command.type === "runtime-request.delivery.fail"
  );
}

export interface OrchestratorV2DispatchResult {
  readonly sequence: number;
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
  /** The command id was already accepted; analytics skip it. */
  readonly replayed?: true;
}

export interface CancelUnsettledEffectsSpec {
  readonly runId?: RunId;
  readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
  readonly reason: string;
}

export interface CommandDispatchPlan {
  readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  readonly effects: ReadonlyArray<PendingOrchestrationEffectV2>;
  readonly idempotentNoop?: true;
  readonly cancelUnsettledEffects?: CancelUnsettledEffectsSpec;
  readonly updateDelegatedCompletionOnlyRunId?: RunId;
}

export interface ExecutionDispatchAttachment {
  readonly snapshotId?: ExecutionSnapshotId | undefined;
  readonly protectedSteer?: boolean | undefined;
}

export type CommandDispatchLockStrategy =
  | {
      readonly kind: "fork";
      readonly sourceThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
    }
  | {
      readonly kind: "side_chat_cascade";
      readonly threadId: ThreadId;
      readonly serializeDeletions: boolean;
    }
  | {
      readonly kind: "message_intake";
      readonly threadId: ThreadId;
      readonly checkParentLock: boolean;
    }
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly checkParentLock: boolean;
    };

export function delegationTargetScope(
  parent: OrchestrationV2AppThread,
  command: Extract<OrchestrationV2ServerCommand, { readonly type: "delegated_task.request" }>,
  worker: boolean,
) {
  const projectId = "projectId" in command ? command.projectId : parent.projectId;
  const sharesParentCheckout =
    !worker && projectId === parent.projectId && command.workspaceStrategy === undefined;
  return {
    projectId,
    branch: sharesParentCheckout ? parent.branch : null,
    worktreePath: sharesParentCheckout ? parent.worktreePath : null,
    runtimeMode: command.runtimeMode,
    interactionMode: command.interactionMode,
    modelSelection: command.modelSelection,
  };
}

export interface PostCommitFollowUpPlan {
  readonly offerDelegatedDeliveriesThreadId?: ThreadId;
  readonly offerParentDelegatedDeliveriesThreadId?: ThreadId;
  readonly advanceQueueAfterSteerFollowUpThreadId?: ThreadId;
}

export function commandThreadId(command: OrchestrationV2ServerCommand): ThreadId {
  switch (command.type) {
    case "thread.create":
    case "thread.archive":
    case "thread.unarchive":
    case "thread.delete":
    case "thread.settle":
    case "thread.auto-settle":
    case "thread.unsettle":
    case "thread.snooze":
    case "thread.unsnooze":
    case "thread.auto-settle.set":
    case "thread.pin":
    case "thread.unpin":
    case "thread.pin.reorder":
    case "thread.active.reorder":
    case "thread.tag.set":
    case "thread.visit":
    case "thread.mark-unread":
    case "thread.metadata.update":
    case "thread.pull-request.link":
    case "thread.pull-request.unlink":
    case "thread.pull-request-link.sync":
    case "thread.issue.link":
    case "thread.issue.unlink":
    case "thread.pull-request.sync":
    case "thread.title.regeneration.complete":
    case "thread.project.adopt-folder":
    case "thread.runtime-mode.set":
    case "thread.interaction-mode.set":
    case "thread.model-selection.set":
    case "provider-session.detach":
    case "message.dispatch":
    case "notification.delivery.accept":
    case "prepared-run.release":
    case "prepared-run.progress":
    case "prepared-run.fail":
    case "prepared-run.retry":
    case "subagent.stop":
    case "run.interrupt":
    case "run.output.submit":
    case "queued-message.promote-to-steer":
    case "queued-run.start":
    case "queue.resume":
    case "queue.clear":
    case "queue.reconcile-steer-clear":
    case "queued-run.cancel":
    case "queued-run.edit":
    case "runtime-request.respond":
    case "runtime-request.delivery.fail":
    case "thread.user-input.dismiss":
    case "checkpoint.rollback":
    case "checkpoint.rollback.fail":
    case "thread.background-work.settle":
    case "thread.interrupt.unresponsive":
    case "thread.stop":
    case "provider.switch":
      return command.threadId;
    case "delegated_task.request":
    case "delegated_task.remote.request":
    case "delegated_task.remote.complete":
    case "delegated_task.remote.stop":
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
    case "thread.created.record":
      return command.parentThreadId;
    case "secret_request.record":
    case "link_request.record":
      return command.threadId;
    case "thread.fork":
    case "thread.merge_back":
      return command.targetThreadId;
  }
}

export function commandSpanAttributes(command: OrchestrationV2ServerCommand) {
  return {
    "orchestration_v2.command_id": command.commandId,
    "orchestration_v2.command_type": command.type,
    "orchestration_v2.thread_id": commandThreadId(command),
  } as const;
}

// A workspace change detaches the session, which can settle the calling run at once. Queuing its
// follow-up in a later command would let a delegated task report its result before that exists.
export function metadataUpdateContinuation(
  command: Extract<OrchestrationV2Command, { readonly type: "thread.metadata.update" }>,
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> | undefined {
  return command.continuation === undefined
    ? undefined
    : {
        type: "message.dispatch",
        commandId: command.commandId,
        threadId: command.threadId,
        messageId: command.continuation.messageId,
        text: command.continuation.text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      };
}

// A later command for the first message would leave the new thread committed with no run,
// and every client would show it idle until that command landed.
export function threadCreateInitialMessage(
  command: Extract<OrchestrationV2Command, { readonly type: "thread.create" }>,
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> | undefined {
  if (command.initialMessage === undefined) return undefined;
  const { workspaceStrategy, ...message } = command.initialMessage;
  return {
    ...message,
    type: "message.dispatch",
    commandId: command.commandId,
    threadId: command.threadId,
    modelSelection: command.modelSelection,
    dispatchMode:
      workspaceStrategy === undefined
        ? { type: "start_immediately" }
        : { type: "defer_start", workspaceStrategy },
    createdBy: command.createdBy,
    creationSource: command.creationSource,
  };
}

// Provider wakes can start follow-up work; monitor updates only report progress.
// Dispatch takes the parent's lock for follow-ups because intake writes the parent.
export function mayStartSubagentFollowup(
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
): boolean {
  if (command.scheduledTaskId !== undefined || command.restartContinuationOfRunId !== undefined)
    return false;
  if (isCompactionCommandMessage({ role: "user", ...command })) return false;
  if (command.notification !== undefined)
    return (
      command.notification.source.kind !== "monitor" || command.notification.outcome !== "updated"
    );
  return (
    command.createdBy === "user" ||
    command.creationSource === "mcp" ||
    command.usageLimitContinuationOfRunId !== undefined
  );
}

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

export function shouldSkipForkSourceLock(
  command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.fork" }>,
  source: Pick<OrchestrationV2AppThread, "lineage"> | null,
  target: unknown | null,
): boolean {
  return (
    source === null ||
    target !== null ||
    (command.sideChat === true && source.lineage.sideChat === true)
  );
}

export function resolveCommandDispatchLockStrategy(
  command: OrchestrationV2ServerCommand,
): CommandDispatchLockStrategy {
  if (command.type === "thread.fork" && command.sourceThreadId !== command.targetThreadId) {
    return {
      kind: "fork",
      sourceThreadId: command.sourceThreadId,
      targetThreadId: command.targetThreadId,
    };
  }
  if (
    command.type === "thread.delete" ||
    command.type === "thread.archive" ||
    command.type === "thread.unarchive"
  ) {
    return {
      kind: "side_chat_cascade",
      threadId: command.threadId,
      serializeDeletions: command.type === "thread.delete",
    };
  }
  const message =
    command.type === "thread.metadata.update" ? metadataUpdateContinuation(command) : command;
  if (message?.type === "message.dispatch") {
    return {
      kind: "message_intake",
      threadId: message.threadId,
      checkParentLock: mayStartSubagentFollowup(message),
    };
  }
  return {
    kind: "thread",
    threadId: commandThreadId(command),
    checkParentLock: command.type === "runtime-request.respond",
  };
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

function allowsEmptyCommandEvents(command: OrchestrationV2ServerCommand): boolean {
  return (
    isUnobservedAcknowledgement(command) ||
    (command.type === "message.dispatch" && command.usageLimitContinuationOfRunId !== undefined) ||
    command.type === "thread.background-work.settle" ||
    // A stale visit changes no read state.
    command.type === "thread.visit" ||
    command.type === "thread.interrupt.unresponsive" ||
    command.type === "thread.stop" ||
    command.type === "subagent.stop" ||
    (command.type === "run.interrupt" && command.reason === "writer-takeover") ||
    (command.type === "thread.delete" && command.onlyIfUnused === true)
  );
}

export function validateDispatchPlan(
  command: OrchestrationV2ServerCommand,
  plan: CommandDispatchPlan,
  execution: Pick<ExecutionDispatchAttachment, "protectedSteer">,
): Effect.Effect<CommandDispatchPlan, OrchestratorDispatchError> {
  if (execution.protectedSteer && plan.events.some((event) => event.type === "run.created")) {
    return Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A protected steer cannot create a Run without a frozen snapshot.",
      }),
    );
  }
  const verifiedNoop =
    (command.type === "runtime-request.respond" || command.type === "run.interrupt") &&
    plan.idempotentNoop === true &&
    plan.effects.length === 0;
  if (plan.events.length === 0 && !verifiedNoop && !allowsEmptyCommandEvents(command)) {
    return Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Command produced no domain events.",
      }),
    );
  }
  return Effect.succeed(plan);
}

const retryablePolicyLookupReasons = new Set(["storage", "enumeration", "snapshot_read"]);

// A lookup can recover after the command id is chosen. Recording it would replay the rejection
// before policy runs again.
function isRetryablePolicyLookup(cause: unknown): boolean {
  const seen = new Set<unknown>();
  const queue: unknown[] = [cause];
  while (queue.length > 0) {
    const current = queue.shift();
    if (
      current === null ||
      current === undefined ||
      typeof current !== "object" ||
      seen.has(current)
    ) {
      continue;
    }
    seen.add(current);
    const tagged = current as {
      readonly _tag?: unknown;
      readonly reason?: unknown;
      readonly cause?: unknown;
    };
    if (
      tagged._tag === "RuntimePolicyResolveError" &&
      typeof tagged.reason === "string" &&
      retryablePolicyLookupReasons.has(tagged.reason)
    ) {
      return true;
    }
    if ("cause" in current) queue.push(tagged.cause);
  }
  return false;
}

// A mode the user can change, or a lookup that can recover, must not pin the command id.
/** Persist only final planning rejections, in the caller's dispatch lock scope. */
export const recordDispatchPlanRejection = Effect.fnUntraced(function* (
  eventSink: Pick<EventSinkV2Shape, "commitRejectedCommand">,
  command: OrchestrationV2ServerCommand,
  cause: OrchestratorV2Error,
) {
  if (
    command.type === "queue.reconcile-steer-clear" ||
    !shouldRecordRejectedCommandReceipt(cause)
  ) {
    return yield* cause;
  }
  const rejectedAt = yield* DateTime.now;
  const receipt = yield* eventSink
    .commitRejectedCommand({
      commandId: command.commandId,
      threadId: commandThreadId(command),
      commandType: command.type,
      rejectedAt,
      error: formatCommandRejectionError(cause),
    })
    .pipe(mapDispatchError(command));
  return yield* normalizeRejectedDispatchError(command.type, receipt.status, cause);
});

export function shouldRecordRejectedCommandReceipt(cause: OrchestratorV2Error): boolean {
  return cause._tag !== "OrchestratorThreadAboveModeLimitError" && !isRetryablePolicyLookup(cause);
}

export function isReceiptOnlyDispatchPlan(
  plan: CommandDispatchPlan,
  cancelledTask: unknown | undefined,
): boolean {
  return plan.events.length === 0 && plan.effects.length === 0 && cancelledTask === undefined;
}

export function validateThreadCommandReceipt(
  command: OrchestrationV2ServerCommand,
  receipt: Pick<CommandReceiptV2, "status" | "error" | "threadId" | "commandType">,
): Effect.Effect<
  void,
  | OrchestratorCommandPreviouslyRejectedError
  | OrchestratorCommandIdConflictError
  | OrchestratorDispatchError
> {
  const dispatchThreadId = commandThreadId(command);
  if (receipt.threadId !== dispatchThreadId) {
    return Effect.fail(
      new OrchestratorCommandIdConflictError({
        commandId: command.commandId,
        commandType: command.type,
        receiptThreadId: receipt.threadId,
        commandThreadId: dispatchThreadId,
      }),
    );
  }
  if (receipt.commandType !== command.type) {
    return Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `The command id was already used for ${receipt.commandType}.`,
      }),
    );
  }
  if (receipt.status === "rejected") {
    return Effect.fail(
      new OrchestratorCommandPreviouslyRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        detail: receipt.error ?? "Previously rejected.",
      }),
    );
  }
  return Effect.void;
}

export function resolveExecutionRunAttachment(
  command: OrchestrationV2ServerCommand,
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
  snapshotId: ExecutionSnapshotId | undefined,
): Effect.Effect<
  Parameters<EventSinkV2Shape["commitCommand"]>[0]["execution"] | undefined,
  OrchestratorDispatchError
> {
  if (snapshotId === undefined) return Effect.undefined;
  const target =
    command.type === "message.dispatch"
      ? command
      : command.type === "delegated_task.request"
        ? {
            threadId: derive.delegatedTaskThread(command),
            messageId: derive.delegatedTaskMessage(command),
          }
        : command.type === "runtime-request.respond"
          ? { threadId: command.threadId, messageId: runtimeResponseMessageId(command.requestId) }
          : undefined;
  const executionRun = events.find(
    (event): event is Extract<OrchestrationV2DomainEvent, { readonly type: "run.created" }> =>
      event.type === "run.created" &&
      event.threadId === target?.threadId &&
      event.payload.userMessageId === target.messageId,
  );
  if (executionRun === undefined) {
    return Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "A frozen execution dispatch must create a Run.",
      }),
    );
  }
  return Effect.succeed({
    snapshotId,
    runId: executionRun.payload.id,
    threadId: executionRun.threadId,
  });
}

export function buildCommandCommitInput(input: {
  readonly command: OrchestrationV2ServerCommand;
  readonly plan: CommandDispatchPlan;
  readonly acceptedAt: DateTime.Utc;
  readonly execution: Parameters<EventSinkV2Shape["commitCommand"]>[0]["execution"] | undefined;
  readonly cancelledTaskEvent?: OrchestrationV2DomainEvent | undefined;
}): Parameters<EventSinkV2Shape["commitCommand"]>[0] {
  const { command, plan, acceptedAt, execution, cancelledTaskEvent } = input;
  return {
    commandId: command.commandId,
    threadId: commandThreadId(command),
    commandType: command.type,
    acceptedAt,
    events: cancelledTaskEvent === undefined ? plan.events : [...plan.events, cancelledTaskEvent],
    effects: plan.effects,
    ...(execution === undefined ? {} : { execution }),
    ...(plan.cancelUnsettledEffects === undefined
      ? {}
      : { cancelUnsettledEffects: plan.cancelUnsettledEffects }),
    ...(plan.updateDelegatedCompletionOnlyRunId === undefined
      ? {}
      : { updateDelegatedCompletionOnlyRunId: plan.updateDelegatedCompletionOnlyRunId }),
  };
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
