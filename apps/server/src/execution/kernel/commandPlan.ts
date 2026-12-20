import { commandThreadId, isUnobservedAcknowledgement } from "./commandScope.ts";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
  type ExecutionSnapshotId,
} from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { runtimeResponseMessageId, workerOverrideMessageId } from "../binding/executionDispatch.ts";
import type { ThreadCommandReceipt } from "./CommandReceiptStore.ts";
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

// This table owns both the service input types and runtime admission. Thread writers
// that supply their own plans never enter the shared planner.
const writeOwners = {
  "run.interrupt": "internal",
  "thread.stop": "internal",
  "queued-run.start": "internal",
  "queue.reconcile-steer-clear": "steerClear",
  "queue.resume": "internal",
  "queue.clear": "internal",
  "queued-run.edit": "internal",
  "queued-run.cancel": "internal",
  "queued-message.promote-to-steer": "internal",
  "runtime-request.respond": "internal",
  "thread.user-input.dismiss": "internal",
  "runtime-request.delivery.fail": "internal",
  "message.dispatch": "internal",
  "delegated_task.request": "delegation",
  "thread.create": "internal",
  "thread.auto-settle": "internal",
  "thread.settle": "internal",
  "thread.unsettle": "internal",
  "thread.snooze": "internal",
  "thread.unsnooze": "internal",
  "thread.auto-settle.set": "internal",
  "thread.runtime-mode.set": "internal",
  "thread.interaction-mode.set": "internal",
  "thread.model-selection.set": "internal",
  "provider.switch": "internal",
  "thread.metadata.update": "internal",
  "provider-session.detach": "internal",
  "thread.project.adopt-folder": "internal",
  "notification.delivery.accept": "internal",
  "prepared-run.release": "internal",
  "prepared-run.progress": "internal",
  "prepared-run.fail": "internal",
  "prepared-run.retry": "internal",
  "subagent.stop": "internal",
  "run.output.submit": "internal",
  "checkpoint.rollback": "internal",
  "checkpoint.rollback.fail": "internal",
  "thread.background-work.settle": "internal",
  "thread.interrupt.unresponsive": "internal",
  "thread.fork": "internal",
  "thread.merge_back": "internal",
  "delegated_task.wake-policy": "internal",
  "delegated_task.completion-delivery.acknowledge": "internal",
  "delegated_task.completion-delivery.dispose": "internal",
  "thread.created.record": "internal",
  "delegated_task.remote.request": "remote",
  "delegated_task.remote.complete": "remote",
  "delegated_task.remote.stop": "remote",
  "secret_request.record": "access",
  "link_request.record": "access",
} as const satisfies Partial<Record<OrchestrationV2ServerCommand["type"], string>>;

type Owners = typeof writeOwners;
export type WriteOwner = Owners[keyof Owners];
export type PlannedWriteCommand = Extract<OrchestrationV2ServerCommand, { type: keyof Owners }>;
export type WriteFor<Owner extends WriteOwner> = Extract<
  PlannedWriteCommand,
  { type: { [K in keyof Owners]: Owners[K] extends Owner ? K : never }[keyof Owners] }
>;

function isPlannedWriteCommand(
  command: OrchestrationV2ServerCommand,
): command is PlannedWriteCommand {
  return Object.hasOwn(writeOwners, command.type);
}

export function validatePlannedWriteCommand(
  command: OrchestrationV2ServerCommand,
  owner: WriteOwner,
): Effect.Effect<PlannedWriteCommand, OrchestratorDispatchError> {
  return isPlannedWriteCommand(command) && writeOwners[command.type] === owner
    ? Effect.succeed(command)
    : Effect.fail(
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Command does not belong to this writer.",
        }),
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
  readonly effectTypes: ReadonlyArray<ExecutionEffectRequest["type"]>;
  readonly reason: string;
}

export interface CommandDispatchPlan {
  readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  readonly effects: ReadonlyArray<PendingExecutionEffect>;
  readonly idempotentNoop?: true;
  readonly cancelUnsettledEffects?: CancelUnsettledEffectsSpec;
  readonly updateDelegatedCompletionOnlyRunId?: RunId;
}

export interface CommandDispatchContext {
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly effects: Ref.Ref<Array<PendingExecutionEffect>>;
}

/** Per-dispatch accumulator setup; the enclosing dispatch operation owns the span. */
export const createCommandDispatchContext = Effect.fnUntraced(function* () {
  const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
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

export function commandSpanAttributes(command: OrchestrationV2ServerCommand) {
  return {
    "orchestration_v2.command_id": command.commandId,
    "orchestration_v2.command_type": command.type,
    "orchestration_v2.thread_id": commandThreadId(command),
  } as const;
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
  eventSink: Pick<CommandJournal, "commitRejectedCommand">,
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

export function isReceiptOnlyDispatchPlan(plan: CommandDispatchPlan): boolean {
  return plan.events.length === 0 && plan.effects.length === 0;
}

export function validateThreadCommandReceipt(
  command: OrchestrationV2ServerCommand,
  receipt: Pick<ThreadCommandReceipt, "status" | "error" | "threadId" | "commandType">,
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
