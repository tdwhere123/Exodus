import {
  isCompactionCommandMessage,
  type ExecutionSnapshotId,
  type OrchestrationV2Command,
  type OrchestrationV2AppThread,
  type OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type { ThreadCommandExecutor } from "./ThreadCommandExecutor.ts";
import { DispatchExecutionSnapshot } from "../binding/executionSnapshots.ts";

export function commandThreadId(command: OrchestrationV2ServerCommand): ThreadId {
  switch (command.type) {
    case "thread.fork":
    case "thread.merge_back":
      return command.targetThreadId;
    case "delegated_task.request":
    case "delegated_task.remote.request":
    case "delegated_task.remote.complete":
    case "delegated_task.remote.stop":
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
    case "thread.created.record":
      return command.parentThreadId;
    default:
      return command.threadId;
  }
}
// A workspace change can settle the calling run immediately. Commit the follow-up
// with that change so a delegated task cannot report its result between the two.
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

export function shouldSkipForkSourceLock(
  command: { readonly sideChat?: boolean },
  source: Pick<OrchestrationV2AppThread, "lineage"> | null,
  target: unknown | null,
): boolean {
  return (
    source === null ||
    target !== null ||
    (command.sideChat === true && source.lineage.sideChat === true)
  );
}

export function resolveCommandDispatchLockStrategy(command: OrchestrationV2ServerCommand) {
  if (command.type === "thread.fork" && command.sourceThreadId !== command.targetThreadId) {
    return {
      kind: "fork" as const,
      ...(command.sideChat ? { sideChat: true } : {}),
      sourceThreadId: command.sourceThreadId,
      targetThreadId: command.targetThreadId,
    };
  }
  const message =
    command.type === "thread.metadata.update" ? metadataUpdateContinuation(command) : command;
  if (message?.type === "message.dispatch") {
    return {
      kind: "message_intake" as const,
      threadId: message.threadId,
      checkParentLock: mayStartSubagentFollowup(message),
    };
  }
  return {
    kind: "thread" as const,
    threadId: commandThreadId(command),
    checkParentLock: command.type === "runtime-request.respond",
  };
}

type OpenThread = Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>;

export function makeCommandWriter<A, E>(
  locks: ThreadCommandExecutor["Service"],
  findThread: (id: ThreadId) => Effect.Effect<Pick<OrchestrationV2AppThread, "lineage"> | null, E>,
  parent: (id: ThreadId) => Effect.Effect<ThreadId | undefined, E>,
  commitCommand: (
    command: OrchestrationV2ServerCommand,
    opening?: OpenThread | null,
  ) => Effect.Effect<A, E>,
) {
  // Both binding and direct commands hold intake through lineage lookup and commit.
  const run = Effect.fn("ExecutionKernel.write")(function* (
    command: OrchestrationV2ServerCommand,
    opening?: OpenThread | null,
  ) {
    const write = commitCommand(command, opening);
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
    dispatch: (command: OrchestrationV2ServerCommand) => run(command),
    sendMessage: (
      message: Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>,
      opening: OpenThread | null,
    ) => run(message, opening),
    requestDelegatedTask: (
      command: Extract<OrchestrationV2ServerCommand, { type: "delegated_task.request" }>,
      snapshotId?: ExecutionSnapshotId,
    ) => run(command).pipe(Effect.provideService(DispatchExecutionSnapshot, snapshotId)),
  };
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
