import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ServerCommand,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";
import { emitCommandEvent } from "../router/context.ts";
import { mapProjectionError } from "../../../kernel/commandErrors.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";

// Only ordinary and remote delegated threads have a projected task. WorkAttempt owns local Workers.
export function createProjectedTask(
  command:
    | (Extract<OrchestrationV2ServerCommand, { type: "delegated_task.request" }> & {
        readonly childThreadId: ThreadId;
        readonly driver: OrchestrationV2Subagent["driver"];
      })
    | Extract<OrchestrationV2ServerCommand, { type: "delegated_task.remote.request" }>,
  taskNodeId: NodeId,
  now: DateTime.Utc,
): OrchestrationV2Subagent {
  const remote = command.type === "delegated_task.remote.request";
  return {
    id: taskNodeId,
    threadId: command.parentThreadId,
    runId: command.parentRunId,
    parentNodeId: command.parentNodeId,
    origin: "app_owned",
    createdBy: remote ? "agent" : command.createdBy,
    driver: command.driver,
    providerInstanceId: command.modelSelection.instanceId,
    providerThreadId: null,
    ...(remote
      ? { childThreadId: null, remoteChild: command.remoteChild }
      : { childThreadId: command.childThreadId }),
    prompt: command.task,
    title: command.title ?? null,
    model: command.modelSelection.model,
    modelSelection: command.modelSelection,
    ...(command.completionWake === undefined ? {} : { completionWake: command.completionWake }),
    status: "running",
    result: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  };
}
// Creation is emitted as part of the enclosing dispatch span.
export const emitAppOwnedTaskCreation = Effect.fnUntraced(function* (input: {
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly command: OrchestrationV2ServerCommand;
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly turnItemId: TurnItemId;
  readonly runId: RunId;
  readonly parentNodeId: NodeId;
  readonly rootNodeId: NodeId;
  readonly nodeProviderThreadId: ProviderThreadId | null;
  readonly itemProviderThreadId: ProviderThreadId | null;
  readonly providerTurnId: ProviderTurnId | null;
  readonly ordinal: number;
  readonly title: string;
  readonly prompt: string;
  readonly now: DateTime.Utc;
  readonly task: OrchestrationV2Subagent;
  readonly scopeDriver: boolean;
}) {
  const { task, now } = input;
  const scope = {
    threadId: task.threadId,
    runId: input.runId,
    nodeId: task.id,
    ...(input.scopeDriver
      ? { driver: task.driver, providerInstanceId: task.providerInstanceId }
      : {}),
    occurredAt: now,
  };
  const nodePayload: OrchestrationV2ExecutionNode = {
    id: task.id,
    threadId: task.threadId,
    runId: input.runId,
    parentNodeId: input.parentNodeId,
    rootNodeId: input.rootNodeId,
    kind: "subagent",
    status: task.status,
    countsForRun: false,
    providerThreadId: input.nodeProviderThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: null,
  };
  const turnItemPayload: OrchestrationV2TurnItem = {
    id: input.turnItemId,
    threadId: task.threadId,
    runId: input.runId,
    nodeId: task.id,
    providerThreadId: input.itemProviderThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: task.status,
    title: input.title,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "subagent",
    subagentId: task.id,
    origin: "app_owned",
    driver: task.driver,
    providerInstanceId: task.providerInstanceId,
    childThreadId: task.childThreadId,
    ...(task.remoteChild === undefined ? {} : { remoteChild: task.remoteChild }),
    prompt: input.prompt,
    result: null,
  };
  const emitEvent = emitCommandEvent(input.idAllocator, input.events, input.command);
  yield* emitEvent({ ...scope, type: "node.updated", payload: nodePayload });
  yield* emitEvent({ ...scope, type: "subagent.updated", payload: task });
  yield* emitEvent({ ...scope, type: "turn-item.updated", payload: turnItemPayload });
});

export function subagentCount(
  projectionStore: Pick<ProjectionStoreV2["Service"], "getSubagentCount">,
  threadId: ThreadId,
) {
  return projectionStore.getSubagentCount(threadId).pipe(mapProjectionError(threadId));
}

/** Writes a parent's app-owned task, and sets its node and turn items to the task's status. */
export const writeAppOwnedTask = Effect.fn("Orchestrator.writeAppOwnedTask")(function* (
  idAllocator: IdAllocatorV2["Service"],
  input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" | "subagent.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly task: OrchestrationV2Subagent;
    readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly now: DateTime.Utc;
  },
) {
  const { command, task, now } = input;
  const emitEvent = emitCommandEvent(idAllocator, input.events, command);
  yield* emitEvent({
    type: "subagent.updated",
    threadId: command.threadId,
    nodeId: task.id,
    occurredAt: now,
    payload: task,
  });
  const node = input.nodes.find((candidate) => candidate.id === task.id);
  if (node !== undefined)
    yield* emitEvent({
      type: "node.updated",
      threadId: command.threadId,
      nodeId: node.id,
      occurredAt: now,
      payload: { ...node, status: task.status, completedAt: task.completedAt },
    });
  for (const item of input.turnItems) {
    if (item.type !== "subagent" || item.subagentId !== task.id) continue;
    yield* emitEvent({
      type: "turn-item.updated",
      threadId: command.threadId,
      nodeId: task.id,
      occurredAt: now,
      payload: { ...item, status: task.status, completedAt: task.completedAt, updatedAt: now },
    });
  }
});
