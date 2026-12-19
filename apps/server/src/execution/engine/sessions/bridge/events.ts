/**
 * Event translation helpers mapping `AgentRuntimeEvent` (`AgentRuntimeProtocol`)
 * into server execution-engine ingestion events.
 */
import type { OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import {
  MessageId,
  PositiveInt,
  type ProviderDriverKind,
} from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type { LiveCommandOutputSink } from "../../policy/runtime/providerRuntimeTypes.ts";
import { buildSettledTokenUsage } from "./settledTokenUsage.ts";
import {
  applyBridgeExtensionStatus,
  type BridgeMutableState,
  type BridgeTurnContext,
  type EmitEvent,
  publishSessionStatus,
  type TurnOwner,
  type TrackedRequest,
} from "./types.ts";

const translateToolEvent = Effect.fn("AgentRuntimeBridge.translateToolEvent")(function* (
  driver: ProviderDriverKind,
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  turn: BridgeTurnContext,
  thread: OrchestrationV2ProviderThread,
  event: Extract<AgentRuntimeEvent, { readonly type: "tool.started" | "tool.completed" }>,
  emit: EmitEvent,
) {
  let tracked = turn.toolItems.get(event.toolCallId);
  if (tracked === undefined) {
    tracked = {
      itemId: idAllocator.derive.turnItemFromProviderItem({
        driver,
        nativeItemId: event.toolCallId,
      }),
      nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId: event.toolCallId }),
      parentToolCallId: event.parentToolCallId,
      parentItemId: event.parentToolCallId
        ? idAllocator.derive.turnItemFromProviderItem({
            driver,
            nativeItemId: event.parentToolCallId,
          })
        : null,
      ordinal: turn.nextItemOrdinal++,
      toolName: event.toolName,
      args: event.type === "tool.started" ? event.args : {},
      startedAt: event.timestamp,
    };
    turn.toolItems.set(event.toolCallId, tracked);
  }
  // The bridge binds native events to their owner and first-appearance position only.
  // Commit materializes the node and compatibility item in one write.
  yield* emit({
    ...tracked,
    ...event,
    driver,
    threadId: turn.threadId,
    runId: turn.runId,
    rootNodeId: turn.rootNodeId,
    providerThreadId: thread.id,
    providerTurnId: turn.providerTurn.id,
    ordinal: PositiveInt.make(tracked.ordinal),
    interrupted: turn.abortRequested === true,
  });
});

const translateInteractionRequested = Effect.fn("AgentRuntimeBridge.translateInteractionRequested")(
  function* (
    driver: ProviderDriverKind,
    idAllocator: IdAllocator.IdAllocatorV2["Service"],
    owner: TurnOwner,
    turn: BridgeTurnContext | undefined,
    event: Extract<AgentRuntimeEvent, { readonly type: "interaction.requested" }>,
    emit: EmitEvent,
  ) {
    const requestId = yield* idAllocator.allocate
      .runtimeRequest({
        driver,
        ...(turn ? { providerTurnId: turn.providerTurn.id } : {}),
        nativeRequestId: event.requestId,
      })
      .pipe(Effect.orDie);
    const nodeId = idAllocator.derive.approvalNode({ requestId });
    const itemId = idAllocator.derive.approvalTurnItem({ requestId });
    const tracked: TrackedRequest = {
      driver,
      runtimeRequestId: requestId,
      method: event.kind === "status_notice" ? "select" : event.kind,
      threadId: turn?.threadId ?? owner.threadId,
      runId: turn?.runId ?? null,
      rootNodeId: turn?.rootNodeId ?? nodeId,
      providerThreadId: turn?.providerThread.id ?? null,
      providerTurnId: turn?.providerTurn.id ?? null,
      providerSessionId: owner.sessionId,
      nodeId,
      itemId: turn ? itemId : null,
      ordinal: PositiveInt.make(turn?.nextItemOrdinal ?? 1),
      request: event,
    };
    // Reserve the response handle before commit can expose the pending request.
    if (!owner.reserve(event, tracked)) return;
    if (turn) turn.nextItemOrdinal++;
    yield* emit({ ...tracked, type: "interaction.requested", timestamp: event.timestamp });
  },
);

const translateCompactionEvent = Effect.fn("AgentRuntimeBridge.translateCompactionEvent")(
  function* (
    driver: ProviderDriverKind,
    idAllocator: IdAllocator.IdAllocatorV2["Service"],
    turn: BridgeTurnContext,
    thread: OrchestrationV2ProviderThread,
    event: Extract<
      AgentRuntimeEvent,
      { readonly type: "compaction.started" | "compaction.completed" }
    >,
    emit: EmitEvent,
    contextUsage?: { readonly usedTokens: number; readonly timestamp: DateTime.Utc },
  ) {
    const previous = event.type === "compaction.completed" ? turn.compactionItem : undefined;
    const ordinal = previous?.ordinal ?? turn.nextItemOrdinal++;
    const nativeId = `${turn.providerTurn.id}:compact:${ordinal}`;
    const info: NonNullable<BridgeTurnContext["compactionItem"]> = previous ?? {
      itemId: idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId: nativeId }),
      nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId: nativeId }),
      nativeId,
      ordinal,
      startedAt: event.timestamp,
    };
    turn.compactionItem = info;
    if (event.type === "compaction.completed") info.completed = event;
    yield* emit({
      itemId: info.itemId,
      nodeId: info.nodeId,
      nativeId: info.nativeId,
      startedAt: info.startedAt,
      ...event,
      ...(event.type === "compaction.completed" && contextUsage ? { contextUsage } : {}),
      driver,
      threadId: turn.threadId,
      runId: turn.runId,
      rootNodeId: turn.rootNodeId,
      providerThreadId: thread.id,
      providerTurnId: turn.providerTurn.id,
      ordinal: PositiveInt.make(info.ordinal),
    });
  },
);

const translateTurnSettled = Effect.fn("AgentRuntimeBridge.translateTurnSettled")(function* (
  driver: ProviderDriverKind,
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  state: BridgeMutableState,
  owner: TurnOwner,
  turn: BridgeTurnContext,
  thread: OrchestrationV2ProviderThread,
  event: Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }>,
  emit: EmitEvent,
) {
  const ctxUsage = event.contextUsage;
  const tokenUsageSnapshot = buildSettledTokenUsage(event);
  const outcome =
    turn.abortRequested && event.outcome === "failed" ? ("interrupted" as const) : event.outcome;
  const compacted = turn.compactionItem;
  if (
    compacted?.completed &&
    !compacted.completed.aborted &&
    !compacted.completed.errorMessage &&
    ctxUsage?.usedTokens !== undefined &&
    compacted.completed.tokensAfter !== ctxUsage.usedTokens
  ) {
    yield* translateCompactionEvent(driver, idAllocator, turn, thread, compacted.completed, emit, {
      usedTokens: ctxUsage.usedTokens,
      timestamp: event.timestamp,
    });
  }
  const updatedThread: OrchestrationV2ProviderThread = event.nativeSessionId
    ? {
        ...thread,
        nativeThreadRef: { driver, nativeId: event.nativeSessionId, strength: "strong" },
        ...(event.nativeEntryId
          ? {
              nativeConversationHeadRef: {
                driver,
                nativeId: event.nativeEntryId,
                strength: "strong",
              },
            }
          : {}),
        status: "idle",
        updatedAt: event.timestamp,
      }
    : { ...thread, status: "idle", updatedAt: event.timestamp };
  yield* publishSessionStatus(driver, state, emit, (cur) => ({
    ...cur,
    status: state.stopRequested ? "stopped" : outcome === "failed" ? "error" : "ready",
    lastError: outcome === "failed" ? (event.errorMessage ?? "Turn failed") : null,
    updatedAt: event.timestamp,
  }));
  yield* emit({
    type: "provider_thread.updated",
    driver,
    providerThread: updatedThread,
    ...(event.retainedEntryIds ? { retainedNativeTurnIds: [...event.retainedEntryIds] } : {}),
  });
  yield* emit({
    type: "provider_turn.updated",
    driver,
    threadId: turn.threadId,
    providerTurn: {
      ...turn.providerTurn,
      status: outcome,
      completedAt: event.timestamp,
      ...(event.nativeEntryId
        ? { nativeTurnRef: { driver, nativeId: event.nativeEntryId, strength: "strong" } }
        : {}),
      ...(event.nativeSessionId
        ? { nativeThreadRef: { driver, nativeId: event.nativeSessionId, strength: "strong" } }
        : {}),
      ...(tokenUsageSnapshot ? { tokenUsage: tokenUsageSnapshot } : {}),
      ...(event.tokenUsage ? { turnTokenUsage: event.tokenUsage } : {}),
    },
  });
  owner.release(turn);
  const baseTerminal = {
    type: "turn.terminal" as const,
    driver,
    providerThreadId: thread.id,
    providerTurnId: turn.providerTurn.id,
    runOrdinal: PositiveInt.make(Math.max(1, turn.runOrdinal)),
    threadDisposition: "reusable" as const,
  };
  yield* emit(
    outcome === "failed"
      ? {
          ...event,
          outcome: "failed",
          driver,
          providerThreadId: thread.id,
          providerTurnId: turn.providerTurn.id,
          runOrdinal: baseTerminal.runOrdinal,
          failureItemOrdinal: PositiveInt.make(Math.max(1, turn.nextItemOrdinal)),
        }
      : { ...baseTerminal, status: outcome, failure: null },
  );
  if (state.stopRequested && state.endEvents) {
    yield* state.endEvents();
  }
});

const translateInteractionResolved = Effect.fn("AgentRuntimeBridge.translateInteractionResolved")(
  function* (
    owner: TurnOwner,
    event: Extract<AgentRuntimeEvent, { readonly type: "interaction.resolved" }>,
    emit: EmitEvent,
  ) {
    const tracked = owner.resolve(event);
    if (!tracked) return;
    // The response command owns the receipt, node and item (including decline and answers).
    // A native ACK must not replace them with a second, less informative terminal snapshot.
    if (event.origin === "response") return;
    yield* emit({ ...tracked, ...event });
  },
);

export const translateRuntimeEvent = Effect.fn("AgentRuntimeBridge.translateRuntimeEvent")(
  function* (
    event: AgentRuntimeEvent,
    input: {
      readonly driver: ProviderDriverKind;
      readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
      readonly state: BridgeMutableState;
      readonly owner: TurnOwner;
      readonly emit: EmitEvent;
      readonly onCommandOutput: LiveCommandOutputSink | undefined;
    },
  ) {
    const { driver, idAllocator, owner, state, emit, onCommandOutput } = input;
    if (state.currentRuntime?.owner !== owner) return;
    const turn = owner.current(event.turnId);
    if (event.turnId !== undefined && !turn) return;
    if (event.type === "interaction.requested" && !event.requiresResponse) {
      if (event.statusKey === undefined) return;
      return yield* publishSessionStatus(driver, state, emit, (cur) => {
        const nextList = applyBridgeExtensionStatus(
          cur.extensionStatuses ?? [],
          event.statusKey!,
          event.statusText?.trim() ?? "",
        );
        return nextList === null
          ? cur
          : { ...cur, extensionStatuses: nextList, updatedAt: event.timestamp };
      });
    }
    if (event.type === "interaction.requested")
      return yield* translateInteractionRequested(driver, idAllocator, owner, turn, event, emit);
    if (event.type === "interaction.resolved") {
      return yield* translateInteractionResolved(owner, event, emit);
    }
    if (!turn) return;
    const thread = turn.providerThread;
    switch (event.type) {
      case "turn.started":
        // Admission already published this turn for Stop, before the driver call.
        return;
      case "content.delta":
      case "content.completed": {
        // Share first-appearance order with tools without accumulating content in the session.
        let position = turn.contentPositions.get(event.contentIndex);
        if (position === undefined) {
          position = { ordinal: turn.nextItemOrdinal++, startedAt: event.timestamp };
          turn.contentPositions.set(event.contentIndex, position);
        }
        return yield* emit({
          ...event,
          driver,
          threadId: turn.threadId,
          runId: turn.runId,
          rootNodeId: turn.rootNodeId,
          providerThreadId: thread.id,
          providerTurnId: turn.providerTurn.id,
          ordinal: PositiveInt.make(position.ordinal),
          startedAt: position.startedAt,
        });
      }
      case "tool.delta": {
        const item = turn.toolItems.get(event.toolCallId);
        if (item && onCommandOutput) {
          // Append before the next native event can publish a tool or turn terminal.
          yield* onCommandOutput(
            { threadId: turn.threadId, itemId: item.itemId, chunk: event.delta },
            () => state.currentRuntime?.owner === owner && owner.current(event.turnId) === turn,
          );
        }
        return;
      }
      case "tool.started":
      case "tool.completed":
        return yield* translateToolEvent(driver, idAllocator, turn, thread, event, emit);
      case "compaction.started":
      case "compaction.completed":
        return yield* translateCompactionEvent(driver, idAllocator, turn, thread, event, emit);
      case "steer.updated":
        if (event.messageId)
          yield* emit({
            type: "steer.updated",
            driver,
            threadId: turn.threadId,
            runId: turn.runId,
            messageId: MessageId.make(event.messageId),
            status:
              event.status === "consumed"
                ? "completed"
                : event.status === "cleared"
                  ? "cancelled"
                  : "pending",
          });
        return;
      case "retry.updated":
        return;
      case "turn.settled":
        return yield* translateTurnSettled(
          driver,
          idAllocator,
          state,
          owner,
          turn,
          thread,
          event,
          emit,
        );
    }
  },
);
