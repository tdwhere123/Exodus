import { runtimeToolIdentity } from "../../provider/runtimeIdentity.ts";
import { processBoundToolCallTypes } from "../policy/runtime/providerRuntimeEvents.ts";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { RuntimeRunEvent } from "../policy/runtime/providerRuntimeEvents.ts";
import type { DeliveredRuntimeEvent } from "../policy/messages/assistantStreaming.ts";

export interface ProviderEventRoutingState {
  readonly rootTurnEnded: boolean;
  readonly inheritedBackgroundTurnItems: ReadonlyMap<TurnItemId, OrchestrationV2Run["id"]>;
  readonly rootProviderTurnId: ProviderTurnId | null;
}

export interface ProviderEventRouteIdentity {
  readonly rootNodeId: NodeId;
  readonly threadId: ThreadId;
  readonly runId: OrchestrationV2Run["id"];
  readonly attemptId: RunAttemptId;
  readonly providerThreadId: ProviderThreadId;
}

export interface InheritedBackgroundTurnItemRoute {
  readonly id: TurnItemId;
  readonly runId: OrchestrationV2Run["id"];
}

export function isSettledTurnItemStatus(status: OrchestrationV2TurnItem["status"]): boolean {
  return !isOrchestrationV2WorkActive(status);
}

function isSettledRunEligibleForInheritedBackground(status: OrchestrationV2Run["status"]): boolean {
  return status === "interrupted" || status === "failed" || status === "cancelled";
}

/** Follow durable provider-thread lineage across session replacement. */
export function selectInheritedBackgroundTurnItems(input: {
  readonly threadId: ThreadId;
  readonly currentProviderThreadId: ProviderThreadId;
  readonly currentRunOrdinal: number;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): ReadonlyArray<InheritedBackgroundTurnItemRoute> {
  const settledPriorRunIds = new Set(
    input.runs
      .filter(
        (run) =>
          run.threadId === input.threadId &&
          run.ordinal < input.currentRunOrdinal &&
          isSettledRunEligibleForInheritedBackground(run.status),
      )
      .map((run) => run.id),
  );
  return input.turnItems.flatMap((turnItem) =>
    turnItem.threadId === input.threadId &&
    turnItem.providerThreadId === input.currentProviderThreadId &&
    turnItem.runId !== null &&
    settledPriorRunIds.has(turnItem.runId) &&
    processBoundToolCallTypes.includes(turnItem.type) &&
    !isSettledTurnItemStatus(turnItem.status)
      ? [{ id: turnItem.id, runId: turnItem.runId }]
      : [],
  );
}

export function makeProviderEventRoutingState(input: {
  readonly identity: ProviderEventRouteIdentity;
  readonly inheritedBackgroundTurnItems?: ReadonlyArray<InheritedBackgroundTurnItemRoute>;
  readonly providerTurnId: ProviderTurnId | null;
}): ProviderEventRoutingState {
  return {
    rootTurnEnded: false,
    inheritedBackgroundTurnItems: new Map(
      (input.inheritedBackgroundTurnItems ?? []).map((item) => [item.id, item.runId]),
    ),
    rootProviderTurnId: input.providerTurnId,
  };
}

function runEventOwnership(input: ProviderEventRouteIdentity, state: ProviderEventRoutingState) {
  const ownsRun = (runId: string | null): boolean => runId === input.runId;
  const ownsTurn = (
    event: Pick<
      Extract<RuntimeRunEvent, { type: "interaction.requested" }>,
      "threadId" | "runId" | "providerTurnId" | "providerThreadId"
    >,
  ) =>
    event.threadId === input.threadId &&
    ownsRun(event.runId) &&
    event.providerTurnId !== null &&
    event.providerTurnId === state.rootProviderTurnId &&
    event.providerThreadId === input.providerThreadId;
  return { ownsRun, ownsTurn };
}

export function routeProviderEvent(
  event: RuntimeRunEvent | DeliveredRuntimeEvent,
  input: ProviderEventRouteIdentity,
  state: ProviderEventRoutingState,
): readonly [boolean, ProviderEventRoutingState] {
  const { ownsRun, ownsTurn } = runEventOwnership(input, state);
  switch (event.type) {
    case "turn.admitted": {
      const belongs =
        event.threadId === input.threadId &&
        event.runId === input.runId &&
        event.attemptId === input.attemptId &&
        event.rootNodeId === input.rootNodeId &&
        event.providerThreadId === input.providerThreadId &&
        event.turnId === event.providerTurnId &&
        !state.rootTurnEnded &&
        (state.rootProviderTurnId === null || state.rootProviderTurnId === event.providerTurnId);
      if (!belongs) return [false, state];
      return [true, { ...state, rootProviderTurnId: event.providerTurnId }];
    }
    case "tool.started":
    case "tool.completed": {
      if (event.threadId !== input.threadId || event.turnId !== event.providerTurnId)
        return [false, state];
      // A background tool may outlive its root turn, but a retry of the same
      // run must never accept the preceding attempt's tool events.
      if (ownsRun(event.runId))
        return [ownsTurn(event) && event.rootNodeId === input.rootNodeId, state];
      const { itemId } = runtimeToolIdentity(event);
      if (state.inheritedBackgroundTurnItems.get(itemId) !== event.runId) return [false, state];
      if (event.type === "tool.started") return [true, state];
      const inheritedBackgroundTurnItems = new Map(state.inheritedBackgroundTurnItems);
      inheritedBackgroundTurnItems.delete(itemId);
      return [true, { ...state, inheritedBackgroundTurnItems }];
    }
    case "interaction.requested":
    case "interaction.resolved":
      return [ownsTurn(event), state];
    case "content.delta":
    case "content.completed":
    case "compaction.started":
    case "compaction.completed":
      return [
        !state.rootTurnEnded &&
          event.turnId === event.providerTurnId &&
          event.rootNodeId === input.rootNodeId &&
          ownsTurn(event),
        state,
      ];
    case "steer.updated":
      return [ownsRun(event.runId), state];
    case "turn.settled":
      return !state.rootTurnEnded &&
        (event.origin === "host" ||
          (event.attemptId === input.attemptId &&
            event.rootNodeId === input.rootNodeId &&
            event.providerThread.id === input.providerThreadId &&
            event.providerThread.appThreadId === input.threadId &&
            event.turnId === event.providerTurnId)) &&
        event.providerThreadId === input.providerThreadId &&
        event.providerTurnId === state.rootProviderTurnId
        ? [true, { ...state, rootTurnEnded: true }]
        : [false, state];
  }
}
