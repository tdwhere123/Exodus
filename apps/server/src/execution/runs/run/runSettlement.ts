import {
  type ExecutionDomainEvent,
  type ExecutionNode,
  type ExecutionProviderThread,
  type ExecutionProviderTurn,
  type ExecutionRun,
  type ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { EventId, NodeId, TurnItemId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type { RuntimeRunEvent } from "../../policy/runtime/providerRuntimeEvents.ts";
import { isSettledTurnItemStatus } from "../providerEventRouting.ts";

export type ProviderSettledEvent = Extract<RuntimeRunEvent, { readonly type: "turn.settled" }>;

export function isTerminalProviderTurnStatus(status: ExecutionProviderTurn["status"]): boolean {
  return (
    status === "completed" ||
    status === "interrupted" ||
    status === "failed" ||
    status === "cancelled"
  );
}

type RunOwnedTerminalStatus = Extract<
  ExecutionNode["status"],
  "interrupted" | "failed" | "cancelled"
>;

function isOpenExecutionNodeStatus(status: ExecutionNode["status"]): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

export const terminalizeRunOwnedRecords = Effect.fn(
  "RunExecutionService.terminalizeRunOwnedRecords",
)(function* (input: {
  readonly run: ExecutionRun;
  readonly open: {
    readonly nodes: ReadonlyMap<NodeId, ExecutionNode>;
    readonly turnItems: ReadonlyMap<TurnItemId, ExecutionTurnItem>;
  };
  readonly status: RunOwnedTerminalStatus;
  readonly completedAt: DateTime.Utc;
  readonly allocateEventId: () => Effect.Effect<EventId, IdAllocator.IdAllocatorV2AllocationError>;
}): Effect.fn.Return<
  ReadonlyArray<ExecutionDomainEvent>,
  IdAllocator.IdAllocatorV2AllocationError
> {
  const events: Array<ExecutionDomainEvent> = [];
  for (const node of input.open.nodes.values()) {
    if (
      node.threadId === input.run.threadId &&
      node.runId === input.run.id &&
      isOpenExecutionNodeStatus(node.status)
    ) {
      events.push({
        id: yield* input.allocateEventId(),
        type: "node.updated",
        threadId: node.threadId,
        runId: node.runId ?? input.run.id,
        nodeId: node.id,
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...node,
          status: input.status,
          completedAt: input.completedAt,
        },
      });
    }
  }
  for (const turnItem of input.open.turnItems.values()) {
    if (
      turnItem.threadId !== input.run.threadId ||
      turnItem.runId !== input.run.id ||
      isSettledTurnItemStatus(turnItem.status)
    ) {
      continue;
    }
    events.push({
      id: yield* input.allocateEventId(),
      type: "turn-item.updated",
      threadId: turnItem.threadId,
      runId: turnItem.runId ?? input.run.id,
      ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: input.completedAt,
      payload: {
        ...turnItem,
        ...("streaming" in turnItem ? { streaming: false } : {}),
        status: input.status,
        completedAt: input.completedAt,
        updatedAt: input.completedAt,
      },
    });
  }
  return events;
});

export const interruptLostToolCalls = Effect.fn("RunExecutionService.interruptLostToolCalls")(
  function* (input: {
    readonly run: ExecutionRun;
    readonly toolCalls: Iterable<ExecutionTurnItem>;
    readonly completedAt: DateTime.Utc;
    readonly allocateEventId: () => Effect.Effect<
      EventId,
      IdAllocator.IdAllocatorV2AllocationError
    >;
  }) {
    const events: Array<ExecutionDomainEvent> = [];
    for (const toolCall of input.toolCalls) {
      events.push({
        id: yield* input.allocateEventId(),
        type: "turn-item.updated",
        threadId: toolCall.threadId,
        runId: toolCall.runId ?? input.run.id,
        ...(toolCall.nodeId === null ? {} : { nodeId: toolCall.nodeId }),
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...toolCall,
          status: "interrupted",
          completedAt: input.completedAt,
          updatedAt: input.completedAt,
        },
      });
    }
    return events;
  },
);

export function finalProviderThreadStatus(
  disposition: ProviderSettledEvent["threadDisposition"],
): ExecutionProviderThread["status"] {
  return disposition === "broken" ? "error" : "idle";
}

/**
 * Clients send Stop without a reason; server callers acting for an agent
 * always set one, so a missing reason means a person stopped the run.
 */
export const USER_STOP_REASON = "Stopped by user";

export function makeInterruptResultTurnItem(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: ExecutionRun;
  readonly rootNode: ExecutionNode;
  readonly providerThread: ExecutionProviderThread;
  readonly reason: string | undefined;
  readonly completedAt: DateTime.Utc;
}): ExecutionTurnItem {
  return {
    id: input.idAllocator.derive.runSignalTurnItem({
      runId: input.run.id,
      signal: "interrupt-result",
    }),
    threadId: input.run.threadId,
    runId: input.run.id,
    nodeId: input.rootNode.id,
    providerThreadId: input.providerThread.id,
    providerTurnId: input.rootNode.providerTurnId,
    nativeItemRef: null,
    parentItemId: input.idAllocator.derive.runSignalTurnItem({
      runId: input.run.id,
      signal: "interrupt-request",
    }),
    ordinal: input.run.ordinal * 100 + 98,
    status: "interrupted",
    title: "Interrupted",
    startedAt: input.completedAt,
    completedAt: input.completedAt,
    updatedAt: input.completedAt,
    type: "run_interrupt_result",
    message: input.reason ?? "Stopped by the provider",
  };
}
