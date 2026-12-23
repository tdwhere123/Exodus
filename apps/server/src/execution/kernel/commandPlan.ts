import {
  type PlannedWriteCommand,
  type WriteOwner,
  validateWriteCommand,
} from "./writeAuthority.ts";
import {
  commandThreadId,
  isUnobservedAcknowledgement,
  metadataUpdateContinuation,
} from "./commandScope.ts";
import {
  type ExecutionAppThread,
  type ExecutionCommand,
  type ExecutionDomainEvent,
  type ExecutionServerCommand,
  type ExecutionSnapshotId,
} from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { canonicalJsonDigest } from "../../protocol/command/CommandReceipts.ts";
import { runtimeResponseMessageId, workerOverrideMessageId } from "../binding/executionDispatch.ts";
import type { ThreadCommandReceipt } from "./CommandReceiptStore.ts";
import { validateQueueResultProof } from "./queue/queueReceipts.ts";
import type { ExecutionEffectRequest, PendingExecutionEffect } from "../outbox/EffectOutbox.ts";
import type { CommandJournal } from "./commandJournal.ts";
import {
  formatCommandRejectionError,
  mapDispatchError,
  normalizeRejectedDispatchError,
  OrchestratorCommandIdConflictError,
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "./commandErrors.ts";

export interface CancelUnsettledEffectsSpec {
  readonly runId?: RunId;
  readonly effectTypes: ReadonlyArray<ExecutionEffectRequest["type"]>;
  readonly reason: string;
}

export interface CommandDispatchPlan {
  readonly events: ReadonlyArray<ExecutionDomainEvent>;
  readonly effects: ReadonlyArray<PendingExecutionEffect>;
  readonly idempotentNoop?: true;
  readonly cancelUnsettledEffects?: CancelUnsettledEffectsSpec;
  readonly updateDelegatedCompletionOnlyRunId?: RunId;
}

export interface CommandDispatchContext {
  readonly events: Ref.Ref<Array<ExecutionDomainEvent>>;
  readonly effects: Ref.Ref<Array<PendingExecutionEffect>>;
}

/** Per-dispatch accumulator setup; the enclosing dispatch operation owns the span. */
export const createCommandDispatchContext = Effect.fnUntraced(function* () {
  const events = yield* Ref.make<Array<ExecutionDomainEvent>>([]);
  const effects = yield* Ref.make<Array<PendingExecutionEffect>>([]);
  return { events, effects } satisfies CommandDispatchContext;
});

/** Collects accumulated Refs into a plan; the enclosing dispatch operation owns the span. */
export const finalizeCommandDispatchPlan = Effect.fnUntraced(function* (
  context: CommandDispatchContext,
  options?: {
    readonly cancelUnsettledEffects?: CancelUnsettledEffectsSpec | undefined;
    readonly updateDelegatedCompletionOnlyRunId?: RunId | undefined;
  },
) {
  return {
    events: yield* Ref.get(context.events),
    effects: yield* Ref.get(context.effects),
    ...(options?.cancelUnsettledEffects === undefined
      ? {}
      : { cancelUnsettledEffects: options.cancelUnsettledEffects }),
    ...(options?.updateDelegatedCompletionOnlyRunId === undefined
      ? {}
      : { updateDelegatedCompletionOnlyRunId: options.updateDelegatedCompletionOnlyRunId }),
  } satisfies CommandDispatchPlan;
});

export interface ExecutionDispatchAttachment {
  readonly snapshotId?: ExecutionSnapshotId | undefined;
  readonly protectedSteer?: boolean | undefined;
}

export function delegationTargetScope(
  parent: ExecutionAppThread,
  command: Extract<ExecutionServerCommand, { readonly type: "delegated_task.request" }>,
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

export function commandSpanAttributes(command: ExecutionServerCommand) {
  return {
    "execution.command_id": command.commandId,
    "execution.command_type": command.type,
    "execution.thread_id": commandThreadId(command),
  } as const;
}

// A later command for the first message would leave the new thread committed with no run,
// and every client would show it idle until that command landed.
export function threadCreateInitialMessage(
  command: Extract<ExecutionCommand, { readonly type: "thread.create" }>,
): Extract<ExecutionCommand, { readonly type: "message.dispatch" }> | undefined {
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

function allowsEmptyCommandEvents(command: ExecutionServerCommand): boolean {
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
  command: ExecutionServerCommand,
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
  eventSink: Pick<CommandJournal, "commitRejectedCommand">,
  command: ExecutionServerCommand,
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

export function isReceiptOnlyDispatchPlan(plan: CommandDispatchPlan): boolean {
  return plan.events.length === 0 && plan.effects.length === 0;
}

const normalizeMessageAttachmentsAndContext = <
  T extends {
    readonly attachments: ReadonlyArray<{ readonly id: string }>;
    readonly context?:
      | {
          readonly records: ReadonlyArray<Record<string, unknown>>;
        }
      | undefined;
  },
>(
  payload: T,
) => {
  const { attachments, context, ...rest } = payload;
  return {
    ...rest,
    attachments: attachments.map(({ id: _id, ...attachment }) => attachment),
    ...(context === undefined
      ? {}
      : {
          context: {
            ...context,
            records: context.records.map((record) =>
              "attachmentId" in record
                ? (({ attachmentId: _attachmentId, ...other }) => other)(record)
                : record,
            ),
          },
        }),
  };
};

const normalizeMessageDispatchForDigest = (
  command: Extract<ExecutionServerCommand, { readonly type: "message.dispatch" }>,
) => normalizeMessageAttachmentsAndContext(command);

const normalizeThreadCreateForDigest = (
  command: Extract<ExecutionServerCommand, { readonly type: "thread.create" }>,
) => {
  if (command.initialMessage === undefined) return command;
  const { messageId: _messageId, ...initialRest } = command.initialMessage;
  return {
    ...command,
    initialMessage: normalizeMessageAttachmentsAndContext(initialRest),
  };
};

export function commandPayloadDigest(command: ExecutionServerCommand): string {
  const normalized =
    command.type === "thread.create"
      ? normalizeThreadCreateForDigest(command)
      : command.type === "message.dispatch"
        ? normalizeMessageDispatchForDigest(command)
        : command;
  return canonicalJsonDigest(JSON.parse(JSON.stringify(normalized)));
}

export function validateThreadCommandReceipt(
  command: ExecutionServerCommand,
  receipt: Pick<
    ThreadCommandReceipt,
    "status" | "error" | "threadId" | "commandType" | "resultProof"
  >,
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
  const payloadMismatch =
    receipt.resultProof?.payloadHash !== undefined &&
    receipt.resultProof.payloadHash !== commandPayloadDigest(command);
  if (receipt.resultProof != null && payloadMismatch) {
    return validateQueueResultProof(command, receipt, receipt.resultProof).pipe(
      Effect.andThen(
        Effect.fail(
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The command id was already used with a different payload.",
          }),
        ),
      ),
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
  command: ExecutionServerCommand,
  events: ReadonlyArray<ExecutionDomainEvent>,
  snapshotId: ExecutionSnapshotId | undefined,
): Effect.Effect<
  Parameters<CommandJournal["commitCommand"]>[0]["execution"] | undefined,
  OrchestratorDispatchError
> {
  if (snapshotId === undefined) return Effect.undefined;
  if (command.type === "runtime-request.respond") {
    const override = events.find(
      (event) =>
        event.type === "run.created" &&
        event.threadId === command.threadId &&
        event.payload.userMessageId === workerOverrideMessageId(command.commandId),
    );
    if (override?.type === "run.created") {
      return Effect.succeed({
        snapshotId,
        runId: override.payload.id,
        threadId: override.threadId,
      });
    }
  }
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
    (event): event is Extract<ExecutionDomainEvent, { readonly type: "run.created" }> =>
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
  readonly command: ExecutionServerCommand;
  readonly plan: CommandDispatchPlan;
  readonly acceptedAt: DateTime.Utc;
  readonly execution: Parameters<CommandJournal["commitCommand"]>[0]["execution"] | undefined;
}): Parameters<CommandJournal["commitCommand"]>[0] {
  const { command, plan, acceptedAt, execution } = input;
  return {
    commandId: command.commandId,
    threadId: commandThreadId(command),
    commandType: command.type,
    acceptedAt,
    events: plan.events,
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

type Commands = { [C in PlannedWriteCommand as C["type"]]: C };
type Handler<K extends keyof Commands, A = void> = (
  command: Commands[K],
  events: CommandDispatchContext["events"],
  effects: CommandDispatchContext["effects"],
) => Effect.Effect<A, OrchestratorV2Error>;

type CompletionResolution =
  | "delegated_task.completion-delivery.acknowledge"
  | "delegated_task.completion-delivery.dispose";
type Mutation = Exclude<
  keyof Commands,
  | "delegated_task.request"
  | "thread.create"
  | "thread.metadata.update"
  | "message.dispatch"
  | "run.interrupt"
  | "thread.stop"
  | "runtime-request.respond"
  | "notification.delivery.accept"
  | "delegated_task.wake-policy"
  | CompletionResolution
>;
type MessageSource = Commands["message.dispatch" | "thread.metadata.update"];
type Cancellation = CancelUnsettledEffectsSpec | undefined;

interface WriteHandlers {
  readonly planDelegatedTaskRequest: (
    command: Commands["delegated_task.request"],
  ) => Effect.Effect<CommandDispatchPlan, OrchestratorV2Error>;
  readonly checkRecipient: (command: MessageSource) => Effect.Effect<void, OrchestratorV2Error>;
  readonly recordFollowup: (
    message: Commands["message.dispatch"],
    events: CommandDispatchContext["events"],
    command: MessageSource,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly dispatchThreadCreate: Handler<"thread.create">;
  readonly dispatchMessage: Handler<"message.dispatch", Cancellation>;
  readonly dispatchThreadMutation: Handler<"thread.metadata.update">;
  readonly dispatchUserRunInterrupt: Handler<"run.interrupt", Cancellation>;
  readonly dispatchThreadStop: Handler<"thread.stop", Cancellation>;
  readonly dispatchRuntimeRequestRespond: Handler<"runtime-request.respond", true | void>;
  readonly dispatchNotificationAccepted: Handler<"notification.delivery.accept", RunId | undefined>;
  readonly dispatchDelegatedTaskWakePolicy: Handler<
    "delegated_task.wake-policy",
    RunId | undefined
  >;
  readonly resolveCompletion: Handler<CompletionResolution, RunId | undefined>;
  readonly mutations: { readonly [K in Mutation]: Handler<K> };
}

export function makeWritePlanner(handlers: WriteHandlers) {
  function mutate<K extends Mutation>(
    command: Commands[K] & { readonly type: K },
    context: CommandDispatchContext,
  ) {
    return handlers.mutations[command.type](command, context.events, context.effects);
  }

  // The enclosing receipt owns the span and commits all pending events and effects together.
  return Effect.fnUntraced(function* (
    input: ExecutionServerCommand,
    opening: Commands["thread.create"] | null,
    owner: WriteOwner,
  ): Effect.fn.Return<CommandDispatchPlan, OrchestratorV2Error> {
    const command = yield* validateWriteCommand(input, owner);
    if (command.type === "delegated_task.request")
      return yield* handlers.planDelegatedTaskRequest(command);
    const context = yield* createCommandDispatchContext();
    const { events, effects } = context;
    let cancelUnsettledEffects: Cancellation;
    let updateDelegatedCompletionOnlyRunId: RunId | undefined;
    switch (command.type) {
      case "message.dispatch":
        // Failed admission must not leave an idle binding or a followup on the parent.
        if (opening === null) yield* handlers.checkRecipient(command);
        else yield* handlers.dispatchThreadCreate(opening, events, effects);
        cancelUnsettledEffects = yield* handlers.dispatchMessage(command, events, effects);
        if (opening === null) yield* handlers.recordFollowup(command, events, command);
        break;
      case "thread.create": {
        yield* handlers.dispatchThreadCreate(command, events, effects);
        const message = threadCreateInitialMessage(command);
        if (message !== undefined) {
          cancelUnsettledEffects = yield* handlers.dispatchMessage(message, events, effects);
        }
        break;
      }
      case "thread.metadata.update": {
        const message = metadataUpdateContinuation(command);
        if (message !== undefined) yield* handlers.checkRecipient(command);
        yield* handlers.dispatchThreadMutation(command, events, effects);
        if (message !== undefined) {
          cancelUnsettledEffects = yield* handlers.dispatchMessage(message, events, effects);
          yield* handlers.recordFollowup(message, events, command);
        }
        break;
      }
      case "run.interrupt":
        cancelUnsettledEffects = yield* handlers.dispatchUserRunInterrupt(command, events, effects);
        break;
      case "thread.stop":
        cancelUnsettledEffects = yield* handlers.dispatchThreadStop(command, events, effects);
        break;
      case "runtime-request.respond":
        if (yield* handlers.dispatchRuntimeRequestRespond(command, events, effects)) {
          return { ...(yield* finalizeCommandDispatchPlan(context)), idempotentNoop: true };
        }
        break;
      case "notification.delivery.accept":
        updateDelegatedCompletionOnlyRunId = yield* handlers.dispatchNotificationAccepted(
          command,
          events,
          effects,
        );
        break;
      case "delegated_task.wake-policy":
        updateDelegatedCompletionOnlyRunId = yield* handlers.dispatchDelegatedTaskWakePolicy(
          command,
          events,
          effects,
        );
        break;
      case "delegated_task.completion-delivery.acknowledge":
      case "delegated_task.completion-delivery.dispose":
        updateDelegatedCompletionOnlyRunId = yield* handlers.resolveCompletion(
          command,
          events,
          effects,
        );
        break;
      default:
        yield* mutate(command, context);
    }
    return yield* finalizeCommandDispatchPlan(context, {
      cancelUnsettledEffects,
      updateDelegatedCompletionOnlyRunId,
    });
  });
}
