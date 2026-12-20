import type {
  ExecutionDomainEvent,
  ExecutionNode,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionRunAttempt,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { TurnItemId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";

type ErrorItem = Extract<ExecutionTurnItem, { readonly type: "error" }>;

// Both a queued claim and an admitted workspace preparation fail before a
// native turn exists. Settle their owned records together, preserving the input.
export function runStartFailureEvents(input: {
  readonly run: ExecutionRun;
  readonly attempt: ExecutionRunAttempt | undefined;
  readonly rootNode: ExecutionNode | undefined;
  readonly providerThread: ExecutionProviderThread | undefined;
  readonly now: DateTime.Utc;
  readonly items: ReadonlyArray<ExecutionTurnItem>;
  readonly error:
    | {
        readonly id: TurnItemId;
        readonly ordinal: number;
        readonly title: string;
        readonly failure: ErrorItem["failure"];
      }
    | undefined;
  readonly releaseEvents?: ReadonlyArray<Omit<ExecutionDomainEvent, "id">>;
}): Array<Omit<ExecutionDomainEvent, "id">> {
  const { run, attempt, rootNode, providerThread, now, error } = input;
  const scope = {
    threadId: run.threadId,
    runId: run.id,
    ...(rootNode === undefined ? {} : { nodeId: rootNode.id }),
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
  };
  const events: Array<Omit<ExecutionDomainEvent, "id">> = [];
  if (attempt !== undefined && rootNode !== undefined) {
    events.push({
      ...scope,
      type: "run-attempt.updated",
      payload: { ...attempt, status: "failed", completedAt: now },
    });
  }
  if (rootNode !== undefined) {
    events.push({
      ...scope,
      type: "node.updated",
      payload: { ...rootNode, status: "failed", completedAt: now },
    });
  }
  for (const item of input.items) {
    events.push({
      ...scope,
      type: "turn-item.updated",
      payload: { ...item, status: "failed", completedAt: now, updatedAt: now },
    });
  }
  if (rootNode !== undefined && providerThread !== undefined && error !== undefined) {
    events.push({
      ...scope,
      type: "turn-item.updated",
      payload: {
        ...error,
        threadId: run.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        status: "failed",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "error",
      },
    });
  }
  events.push(...(input.releaseEvents ?? []), {
    ...scope,
    type: "run.updated",
    payload: { ...run, status: "failed", queuePosition: null, completedAt: now },
  });
  return events;
}
