/**
 * Event translation helpers mapping `AgentRuntimeEvent` (`AgentRuntimeProtocol`)
 * into server execution-engine ingestion events.
 */
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import type { ExecutionProviderThread } from "@exodus/contracts/execution";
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
import { runtimeToolIdentity } from "../../provider/runtimeIdentity.ts";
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
  turn: BridgeTurnContext,
  thread: ExecutionProviderThread,
  event: Extract<AgentRuntimeEvent, { readonly type: "tool.started" | "tool.completed" }>,
  emit: EmitEvent,
) {
  let tracked = turn.toolItems.get(event.toolCallId);
  if (tracked === undefined) {
    tracked = {
      parentToolCallId: event.parentToolCallId,
      ordinal: turn.nextItemOrdinal++,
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
    providerTurnId: turn.providerTurnId,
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
        ...(turn ? { providerTurnId: turn.providerTurnId } : {}),
        nativeRequestId: event.requestId,
      })
      .pipe(Effect.orDie);
    const tracked: TrackedRequest = {
      driver,
      runtimeRequestId: requestId,
      method: event.kind === "status_notice" ? "select" : event.kind,
      threadId: turn?.threadId ?? owner.threadId,
      runId: turn?.runId ?? null,
      rootNodeId: turn?.rootNodeId ?? null,
      providerThreadId: turn?.providerThread.id ?? null,
      providerTurnId: turn?.providerTurnId ?? null,
      providerSessionId: owner.sessionId,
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
    turn: BridgeTurnContext,
    thread: ExecutionProviderThread,
    event: Extract<AgentRuntimeEvent, { readonly type: "compaction.updated" }>,
    emit: EmitEvent,
    contextUsage?: { readonly usedTokens: number; readonly timestamp: DateTime.Utc },
  ) {
    const previous = event.phase === "completed" ? turn.compactionItem : undefined;
    const ordinal = previous?.ordinal ?? turn.nextItemOrdinal++;
    const info: NonNullable<BridgeTurnContext["compactionItem"]> = previous ?? {
      ordinal,
      startedAt: event.timestamp,
    };
    turn.compactionItem = info;
    if (event.phase === "completed") info.completed = event;
    const { phase, ...native } = event;
    const observation =
      phase === "started"
        ? { ...native, type: "compaction.started" as const }
        : {
            ...native,
            type: "compaction.completed" as const,
            aborted: event.aborted,
            willRetry: event.willRetry,
          };
    yield* emit({
      startedAt: info.startedAt,
      ...observation,
      ...(event.phase === "completed" && contextUsage ? { contextUsage } : {}),
      driver,
      threadId: turn.threadId,
      runId: turn.runId,
      rootNodeId: turn.rootNodeId,
      providerThreadId: thread.id,
      providerTurnId: turn.providerTurnId,
      ordinal: PositiveInt.make(info.ordinal),
    });
  },
);

const translateTurnSettled = Effect.fn("AgentRuntimeBridge.translateTurnSettled")(function* (
  driver: ProviderDriverKind,
  state: BridgeMutableState,
  owner: TurnOwner,
  turn: BridgeTurnContext,
  thread: ExecutionProviderThread,
  event: Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }>,
  emit: EmitEvent,
) {
  const ctxUsage = event.contextUsage;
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
    yield* translateCompactionEvent(driver, turn, thread, compacted.completed, emit, {
      usedTokens: ctxUsage.usedTokens,
      timestamp: event.timestamp,
    });
  }
  yield* publishSessionStatus(state, emit, (cur) => ({
    ...cur,
    status: state.stopRequested ? "stopped" : outcome === "failed" ? "error" : "ready",
    lastError: outcome === "failed" ? (event.errorMessage ?? "Turn failed") : null,
    updatedAt: event.timestamp,
  }));
  owner.release(turn);
  yield* emit({
    ...event,
    origin: "native",
    threadDisposition: "reusable",
    ...(outcome === "failed"
      ? {
          outcome,
          failure: makeProviderFailure({
            message: event.errorMessage ?? "Turn failed",
            class: "provider_error",
          }),
        }
      : { outcome, failure: null }),
    driver,
    providerThread: thread,
    rootNodeId: turn.rootNodeId,
    attemptId: turn.attemptId,
    providerTurnOrdinal: turn.providerTurnOrdinal,
    startedAt: turn.startedAt,
    providerThreadId: thread.id,
    providerTurnId: turn.providerTurnId,
    runOrdinal: PositiveInt.make(Math.max(1, turn.runOrdinal)),
    failureItemOrdinal: PositiveInt.make(Math.max(1, turn.nextItemOrdinal)),
  });
  if (state.stopRequested) yield* state.endEvents;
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
      return yield* publishSessionStatus(state, emit, (cur) => {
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
      case "content.updated": {
        // Share first-appearance order with tools without accumulating content in the session.
        let position = turn.contentPositions.get(event.contentIndex);
        if (position === undefined) {
          position = { ordinal: turn.nextItemOrdinal++, startedAt: event.timestamp };
          turn.contentPositions.set(event.contentIndex, position);
        }
        const { phase, ...native } = event;
        const observation =
          phase === "delta"
            ? { ...native, type: "content.delta" as const, delta: event.delta }
            : { ...native, type: "content.completed" as const };
        return yield* emit({
          ...observation,
          driver,
          threadId: turn.threadId,
          runId: turn.runId,
          rootNodeId: turn.rootNodeId,
          providerThreadId: thread.id,
          providerTurnId: turn.providerTurnId,
          ordinal: PositiveInt.make(position.ordinal),
          startedAt: position.startedAt,
        });
      }
      case "tool.delta": {
        const item = turn.toolItems.get(event.toolCallId);
        if (item && onCommandOutput) {
          // Append before the next native event can publish a tool or turn terminal.
          yield* onCommandOutput(
            {
              threadId: turn.threadId,
              itemId: runtimeToolIdentity({ ...event, driver, providerTurnId: turn.providerTurnId })
                .itemId,
              chunk: event.delta,
            },
            () => state.currentRuntime?.owner === owner && owner.current(event.turnId) === turn,
          );
        }
        return;
      }
      case "tool.started":
      case "tool.completed":
        return yield* translateToolEvent(driver, turn, thread, event, emit);
      case "compaction.updated":
        return yield* translateCompactionEvent(driver, turn, thread, event, emit);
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
      case "turn.settled":
        return yield* translateTurnSettled(driver, state, owner, turn, thread, event, emit);
    }
  },
);
