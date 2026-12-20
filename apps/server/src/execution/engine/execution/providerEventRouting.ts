import { processBoundToolCallTypes } from "../policy/runtime/providerRuntimeEvents.ts";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type {
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { ProviderAdapterV2Event } from "../policy/runtime/providerRuntimeEvents.ts";

export interface ProviderEventRoutingState {
  readonly rootTurnEnded: boolean;
  readonly inheritedBackgroundTurnItems: ReadonlyMap<TurnItemId, OrchestrationV2Run["id"]>;
  readonly rootProviderTurnId: ProviderTurnId | null;
}

export interface ProviderEventRouteIdentity {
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

/** Use durable provider-thread lineage; sessions can host multiple threads. */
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
  const ownsInteraction = (
    event: Extract<
      ProviderAdapterV2Event,
      { type: "interaction.requested" | "interaction.resolved" }
    >,
  ) =>
    event.threadId === input.threadId &&
    ownsRun(event.runId) &&
    event.providerTurnId !== null &&
    event.providerTurnId === state.rootProviderTurnId &&
    event.providerThreadId === input.providerThreadId;
  return { ownsRun, ownsInteraction };
}

export function routeProviderEvent(
  event: ProviderAdapterV2Event,
  input: ProviderEventRouteIdentity,
  state: ProviderEventRoutingState,
): readonly [boolean, ProviderEventRoutingState] {
  const { ownsRun, ownsInteraction } = runEventOwnership(input, state);
  switch (event.type) {
    case "turn.started":
    case "turn.admitted": {
      const belongs =
        event.threadId === input.threadId &&
        event.runId === input.runId &&
        event.attemptId === input.attemptId &&
        event.providerThreadId === input.providerThreadId &&
        event.turnId === event.providerTurnId &&
        !state.rootTurnEnded &&
        (state.rootProviderTurnId === null || state.rootProviderTurnId === event.providerTurnId);
      if (!belongs) return [false, state];
      // Only admission establishes ownership. An ACK never reopens a recovered turn.
      if (event.type === "turn.started")
        return [state.rootProviderTurnId === event.providerTurnId, state];
      return [true, { ...state, rootProviderTurnId: event.providerTurnId }];
    }
    case "provider_session.updated":
      return [false, state];
    case "tool.started":
    case "tool.completed": {
      if (event.threadId === input.threadId && ownsRun(event.runId)) return [true, state];
      if (
        event.threadId !== input.threadId ||
        state.inheritedBackgroundTurnItems.get(event.itemId) !== event.runId
      )
        return [false, state];
      if (event.type === "tool.started") return [true, state];
      const inheritedBackgroundTurnItems = new Map(state.inheritedBackgroundTurnItems);
      inheritedBackgroundTurnItems.delete(event.itemId);
      return [true, { ...state, inheritedBackgroundTurnItems }];
    }
    case "interaction.requested":
    case "interaction.resolved":
      return [ownsInteraction(event), state];
    case "compaction.started":
    case "compaction.completed":
    case "content.delta":
    case "content.completed":
    case "content.snapshot":
      return [event.threadId === input.threadId && ownsRun(event.runId), state];
    case "steer.updated":
      return [ownsRun(event.runId), state];
    case "turn.settled":
      return !state.rootTurnEnded &&
        (event.origin === "host" ||
          (event.attemptId === input.attemptId &&
            event.providerThread.id === input.providerThreadId &&
            event.providerThread.appThreadId === input.threadId &&
            event.turnId === event.providerTurnId)) &&
        event.providerThreadId === input.providerThreadId &&
        event.providerTurnId === state.rootProviderTurnId
        ? [true, { ...state, rootTurnEnded: true }]
        : [false, state];
  }
}
