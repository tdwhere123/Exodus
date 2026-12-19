import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { EventId, NodeId, ThreadId, TurnItemId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type { ProviderAdapterV2Event } from "../policy/runtime/providerRuntimeEvents.ts";
import { type ProviderEventRoutingState, isSettledTurnItemStatus } from "./providerEventRouting.ts";

export type ProviderTerminalEvent = Extract<
  ProviderAdapterV2Event,
  { readonly type: "turn.terminal" }
>;

export function isTerminalProviderTurnStatus(
  status: OrchestrationV2ProviderTurn["status"],
): boolean {
  return (
    status === "completed" ||
    status === "interrupted" ||
    status === "failed" ||
    status === "cancelled"
  );
}

export function isSettledSubagentStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return !isOrchestrationV2WorkActive(status);
}

type SubagentTurnItem = Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>;

// Tool calls that only a live provider process can end.
export const processBoundToolCallTypes: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "command_execution",
  "dynamic_tool",
]);

export type OpenRunOwnedSubagentProjection = {
  readonly subagents: ReadonlyMap<NodeId, OrchestrationV2Subagent>;
  readonly turnItems: ReadonlyMap<NodeId, SubagentTurnItem>;
  readonly childTurnItems: ReadonlyMap<TurnItemId, OrchestrationV2TurnItem>;
  readonly nodes: ReadonlyMap<NodeId, OrchestrationV2ExecutionNode>;
  readonly linkedChildThreadIds: ReadonlySet<ThreadId>;
};

export type UnsettledWork = {
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
};

type RunOwnedSubagentTerminalStatus = Extract<
  OrchestrationV2Subagent["status"],
  "interrupted" | "failed" | "cancelled"
>;

export function isOpenExecutionNodeStatus(status: OrchestrationV2ExecutionNode["status"]): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

export function isRunOwnedSubagentTerminalStatus(
  status: ProviderTerminalEvent["status"],
): status is RunOwnedSubagentTerminalStatus {
  return status === "interrupted" || status === "failed" || status === "cancelled";
}

export function childTurnsContinue(terminal: ProviderTerminalEvent): boolean {
  return terminal.status === "failed" && terminal.childTurnsContinue === true;
}

export function emptyOpenRunOwnedSubagentProjection(): OpenRunOwnedSubagentProjection {
  return {
    subagents: new Map(),
    turnItems: new Map(),
    childTurnItems: new Map(),
    nodes: new Map(),
    linkedChildThreadIds: new Set(),
  };
}

export function withLinkedChildThreadId(
  current: OpenRunOwnedSubagentProjection,
  childThreadId: ThreadId | null,
): OpenRunOwnedSubagentProjection {
  if (childThreadId === null || current.linkedChildThreadIds.has(childThreadId)) {
    return current;
  }
  const linkedChildThreadIds = new Set(current.linkedChildThreadIds);
  linkedChildThreadIds.add(childThreadId);
  return { ...current, linkedChildThreadIds };
}

export const cascadeTerminalizeRunOwnedSubagents = Effect.fn(
  "RunExecutionService.cascadeTerminalizeRunOwnedSubagents",
)(function* (input: {
  readonly run: OrchestrationV2Run;
  readonly open: OpenRunOwnedSubagentProjection;
  readonly status: RunOwnedSubagentTerminalStatus;
  readonly completedAt: DateTime.Utc;
  readonly allocateEventId: () => Effect.Effect<EventId, IdAllocator.IdAllocatorV2AllocationError>;
}): Effect.fn.Return<
  ReadonlyArray<OrchestrationV2DomainEvent>,
  IdAllocator.IdAllocatorV2AllocationError
> {
  const events: Array<OrchestrationV2DomainEvent> = [];
  // Prefer lifetime linkage over currently-open rows: subagent/turn-item
  // snapshots may terminalize before the linked child-thread node settles.
  const childThreadIds = new Set(input.open.linkedChildThreadIds);
  for (const item of [...input.open.subagents.values(), ...input.open.turnItems.values()]) {
    if (item.childThreadId !== null) {
      childThreadIds.add(item.childThreadId);
    }
  }
  const keys = new Set<NodeId>([
    ...input.open.subagents.keys(),
    ...input.open.turnItems.keys(),
    ...input.open.nodes.keys(),
  ]);
  for (const key of keys) {
    const subagent = input.open.subagents.get(key);
    if (subagent !== undefined && !isSettledSubagentStatus(subagent.status)) {
      events.push({
        id: yield* input.allocateEventId(),
        type: "subagent.updated",
        threadId: subagent.threadId,
        runId: input.run.id,
        nodeId: subagent.id,
        driver: subagent.driver,
        providerInstanceId: subagent.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...subagent,
          status: input.status,
          completedAt: input.completedAt,
          updatedAt: input.completedAt,
        },
      });
    }
    const node = input.open.nodes.get(key);
    if (
      node !== undefined &&
      ((node.threadId === input.run.threadId && node.runId === input.run.id) ||
        childThreadIds.has(node.threadId)) &&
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
    const turnItem = input.open.turnItems.get(key);
    if (
      turnItem !== undefined &&
      turnItem.runId === input.run.id &&
      !isSettledTurnItemStatus(turnItem.status)
    ) {
      events.push({
        id: yield* input.allocateEventId(),
        type: "turn-item.updated",
        threadId: turnItem.threadId,
        runId: input.run.id,
        ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...turnItem,
          status: input.status,
          completedAt: input.completedAt,
          updatedAt: input.completedAt,
        },
      });
    }
  }
  for (const turnItem of input.open.childTurnItems.values()) {
    if (!childThreadIds.has(turnItem.threadId) || isSettledTurnItemStatus(turnItem.status)) {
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
    readonly run: OrchestrationV2Run;
    readonly toolCalls: Iterable<OrchestrationV2TurnItem>;
    readonly completedAt: DateTime.Utc;
    readonly allocateEventId: () => Effect.Effect<
      EventId,
      IdAllocator.IdAllocatorV2AllocationError
    >;
  }) {
    const events: Array<OrchestrationV2DomainEvent> = [];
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
  disposition: ProviderTerminalEvent["threadDisposition"],
): OrchestrationV2ProviderThread["status"] {
  return disposition === "broken" ? "error" : "idle";
}

// Provider updates can arrive for each streaming delta, so tracking shares the ingestion span.
export const trackSubagentUpdate = Effect.fnUntraced(function* (
  event: Extract<ProviderAdapterV2Event, { type: "subagent.updated" }>,
  run: OrchestrationV2Run,
  routing: ProviderEventRoutingState,
  activeChildSubagents: Ref.Ref<ReadonlyMap<NodeId, ThreadId>>,
  openRunOwnedSubagents: Ref.Ref<OpenRunOwnedSubagentProjection>,
) {
  const belongsToRootRun = event.subagent.runId === run.id;
  const belongsToOwnedChildThread =
    event.subagent.threadId !== run.threadId && routing.ownedThreadIds.has(event.subagent.threadId);
  if (belongsToRootRun || belongsToOwnedChildThread) {
    yield* Ref.update(activeChildSubagents, (current) => {
      const next = new Map(current);
      if (isSettledSubagentStatus(event.subagent.status)) {
        next.delete(event.subagent.id);
      } else {
        next.set(event.subagent.id, event.subagent.threadId);
      }
      return next;
    });
  }
  // Preserve childThreadId linkage for the root-run lifetime even after the subagent
  // row terminalizes, so open child-thread nodes can still be proven linked on a
  // later root interrupt. A provider records nested native subagents on the child
  // thread, runless; they die with this run too.
  if (
    belongsToRootRun ||
    (belongsToOwnedChildThread &&
      event.subagent.runId === null &&
      event.subagent.origin === "provider_native")
  ) {
    yield* Ref.update(openRunOwnedSubagents, (current) => {
      const withLink = withLinkedChildThreadId(current, event.subagent.childThreadId);
      const subagents = new Map(withLink.subagents);
      if (isSettledSubagentStatus(event.subagent.status)) {
        subagents.delete(event.subagent.id);
      } else {
        subagents.set(event.subagent.id, event.subagent);
      }
      return { ...withLink, subagents };
    });
  }
});

/**
 * Clients send Stop without a reason; server callers acting for an agent
 * always set one, so a missing reason means a person stopped the run.
 */
export const USER_STOP_REASON = "Stopped by user";

export function makeInterruptResultTurnItem(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly reason: string | undefined;
  readonly completedAt: DateTime.Utc;
}): OrchestrationV2TurnItem {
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

// Native events can materialize multiple rows. Only committed rows
// can join the set of open child work that must be transferred or interrupted.
export function* committedChildUpdates(
  event: ProviderAdapterV2Event,
  rows: readonly OrchestrationV2StoredEvent[],
): Generator<ProviderAdapterV2Event> {
  if (
    event.type !== "content.snapshot" &&
    event.type !== "tool.started" &&
    event.type !== "tool.completed" &&
    event.type !== "interaction.requested" &&
    event.type !== "interaction.resolved" &&
    event.type !== "compaction.started" &&
    event.type !== "compaction.completed"
  )
    return;
  for (const { event: committed } of rows) {
    if (committed.type === "node.updated") {
      yield { type: "node.updated", driver: event.driver, node: committed.payload };
    } else if (committed.type === "turn-item.updated") {
      yield { type: "turn_item.updated", driver: event.driver, turnItem: committed.payload };
    }
  }
}

export function detachChildProjection(
  current: OpenRunOwnedSubagentProjection,
  moved: OrchestrationV2Subagent,
) {
  const subagentIds = new Set([moved.id]);
  for (const subagent of current.subagents.values()) {
    if (subagent.threadId === moved.childThreadId) subagentIds.add(subagent.id);
  }
  const childTurnItems = new Map(
    [...current.childTurnItems].filter(([, item]) => item.threadId !== moved.childThreadId),
  );
  const turnItems = new Map(current.turnItems);
  turnItems.delete(moved.id);
  const detachedItems = new Set(
    [...current.childTurnItems.values(), ...current.turnItems.values()]
      .filter((item) => item.threadId === moved.childThreadId || item.nodeId === moved.id)
      .map((item) => item.id),
  );
  return [
    { itemIds: detachedItems, subagentIds },
    {
      subagents: new Map([...current.subagents].filter(([id]) => !subagentIds.has(id))),
      turnItems,
      childTurnItems,
      nodes: new Map(
        [...current.nodes].filter(
          ([id, node]) => id !== moved.id && node.threadId !== moved.childThreadId,
        ),
      ),
      linkedChildThreadIds: new Set(
        [...current.linkedChildThreadIds].filter((id) => id !== moved.childThreadId),
      ),
    },
  ] as const;
}
