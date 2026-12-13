/**
 * Event translation helpers mapping `AgentRuntimeEvent` (`AgentRuntimeProtocol`)
 * into server execution-engine ingestion events.
 */
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  ProviderRequestKind,
} from "@exodus/contracts/execution";
import {
  MessageId,
  type NodeId,
  PositiveInt,
  type ProviderDriverKind,
  type RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type { LiveCommandOutputSink } from "../../policy/runtime/providerRuntimeTypes.ts";
import {
  buildInteractionTurnItem,
  buildSettledTokenUsage,
  buildToolTurnItem,
} from "./toolTurnItem.ts";
import {
  applyBridgeExtensionStatus,
  type BridgeMutableState,
  type BridgeTurnContext,
  type EmitEvent,
  publishSessionStatus,
  type TurnOwner,
  type TrackedTool,
} from "./types.ts";

function emitBridgeItemNode(
  emit: EmitEvent,
  input: {
    readonly driver: ProviderDriverKind;
    readonly turn: BridgeTurnContext;
    readonly thread: OrchestrationV2ProviderThread;
    readonly nodeId: NodeId;
    readonly parentNodeId?: NodeId | undefined;
    readonly nativeId: string;
    readonly kind: OrchestrationV2ExecutionNode["kind"];
    readonly status: OrchestrationV2ExecutionNode["status"];
    readonly runtimeRequestId?: RuntimeRequestId | null | undefined;
    readonly startedAt: DateTime.Utc;
    readonly completedAt: DateTime.Utc | null;
  },
) {
  return emit({
    type: "node.updated",
    driver: input.driver,
    node: {
      id: input.nodeId,
      threadId: input.turn.threadId,
      runId: input.turn.runId,
      parentNodeId: input.parentNodeId ?? input.turn.rootNodeId,
      rootNodeId: input.turn.rootNodeId,
      kind: input.kind,
      status: input.status,
      countsForRun: false,
      providerThreadId: input.thread.id,
      providerTurnId: input.turn.providerTurn.id,
      nativeItemRef: { driver: input.driver, nativeId: input.nativeId, strength: "strong" },
      runtimeRequestId: input.runtimeRequestId ?? null,
      checkpointScopeId: null,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    },
  });
}

const translateContentEvent = Effect.fn("AgentRuntimeBridge.translateContentEvent")(function* (
  driver: ProviderDriverKind,
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  turn: BridgeTurnContext,
  thread: OrchestrationV2ProviderThread,
  event: Extract<AgentRuntimeEvent, { readonly type: "content.delta" | "content.completed" }>,
  emit: EmitEvent,
) {
  let entry = turn.contentItems.get(event.contentIndex);
  if (!entry) {
    const nativeId = `${turn.providerTurn.id}:content:${event.contentIndex}`;
    entry = {
      itemId: idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId: nativeId }),
      nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId: nativeId }),
      messageId: idAllocator.derive.messageFromProviderItem({ driver, nativeItemId: nativeId }),
      ordinal: turn.nextItemOrdinal++,
      kind: event.kind,
      text: "",
      startedAt: event.timestamp,
    };
    turn.contentItems.set(event.contentIndex, entry);
  }
  entry.text = event.type === "content.completed" ? event.text : entry.text + event.delta;
  const streaming = event.type === "content.delta";
  const nativeId = `${turn.providerTurn.id}:content:${event.contentIndex}`;
  yield* emitBridgeItemNode(emit, {
    driver,
    turn,
    thread,
    nodeId: entry.nodeId,
    nativeId,
    kind: entry.kind === "reasoning" ? "reasoning" : "assistant_message",
    status: streaming ? "running" : "completed",
    startedAt: entry.startedAt,
    completedAt: streaming ? null : event.timestamp,
  });
  const base = {
    id: entry.itemId,
    threadId: turn.threadId,
    runId: turn.runId,
    nodeId: entry.nodeId,
    providerThreadId: thread.id,
    providerTurnId: turn.providerTurn.id,
    nativeItemRef: {
      driver,
      nativeId: `${turn.providerTurn.id}:${event.contentIndex}`,
      strength: "strong" as const,
    },
    parentItemId: null,
    ordinal: entry.ordinal,
    status: streaming ? ("running" as const) : ("completed" as const),
    title: null,
    startedAt: entry.startedAt,
    completedAt: streaming ? null : event.timestamp,
    updatedAt: event.timestamp,
  };
  if (entry.kind === "reasoning") {
    return yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: { ...base, type: "reasoning", text: entry.text, streaming },
    });
  }
  const msg: OrchestrationV2ConversationMessage = {
    id: entry.messageId,
    threadId: turn.threadId,
    runId: turn.runId,
    nodeId: entry.nodeId,
    role: "assistant",
    text: entry.text,
    attachments: [],
    streaming,
    createdBy: "agent",
    creationSource: "provider",
    createdAt: entry.startedAt,
    updatedAt: event.timestamp,
  };
  yield* emit({ type: "message.updated", driver, message: msg });
  yield* emit({
    type: "turn_item.updated",
    driver,
    turnItem: {
      ...base,
      type: "assistant_message",
      messageId: entry.messageId,
      text: entry.text,
      streaming,
    },
  });
});

const translateToolEvent = Effect.fn("AgentRuntimeBridge.translateToolEvent")(function* (
  driver: ProviderDriverKind,
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  turn: BridgeTurnContext,
  thread: OrchestrationV2ProviderThread,
  event: Extract<AgentRuntimeEvent, { readonly type: "tool.started" | "tool.completed" }>,
  emit: EmitEvent,
) {
  const parentNodeId = event.parentToolCallId
    ? idAllocator.derive.nodeFromProviderItem({
        driver,
        nativeItemId: event.parentToolCallId,
      })
    : undefined;
  if (event.type === "tool.started") {
    const parentItemId = event.parentToolCallId
      ? idAllocator.derive.turnItemFromProviderItem({
          driver,
          nativeItemId: event.parentToolCallId,
        })
      : null;
    const tracked: TrackedTool = {
      itemId: idAllocator.derive.turnItemFromProviderItem({
        driver,
        nativeItemId: event.toolCallId,
      }),
      nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId: event.toolCallId }),
      parentItemId,
      ordinal: turn.nextItemOrdinal++,
      toolName: event.toolName,
      args: event.args,
      startedAt: event.timestamp,
    };
    turn.toolItems.set(event.toolCallId, tracked);
    yield* emitBridgeItemNode(emit, {
      driver,
      turn,
      thread,
      nodeId: tracked.nodeId,
      parentNodeId,
      nativeId: event.toolCallId,
      kind: "tool_call",
      status: "running",
      startedAt: event.timestamp,
      completedAt: null,
    });
    return yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: buildToolTurnItem({
        ...tracked,
        turn,
        status: "running",
        toolCallId: event.toolCallId,
        completedAt: null,
        updatedAt: event.timestamp,
      }),
    });
  }
  const parentItemId = event.parentToolCallId
    ? idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId: event.parentToolCallId })
    : null;
  const tracked = turn.toolItems.get(event.toolCallId) ?? {
    itemId: idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId: event.toolCallId }),
    nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId: event.toolCallId }),
    parentItemId,
    ordinal: turn.nextItemOrdinal++,
    toolName: event.toolName,
    args: {},
    startedAt: event.timestamp,
  };
  const status = event.isError ? (turn.abortRequested ? "interrupted" : "failed") : "completed";
  yield* emitBridgeItemNode(emit, {
    driver,
    turn,
    thread,
    nodeId: tracked.nodeId,
    parentNodeId,
    nativeId: event.toolCallId,
    kind: "tool_call",
    status,
    startedAt: tracked.startedAt,
    completedAt: event.timestamp,
  });
  yield* emit({
    type: "turn_item.updated",
    driver,
    turnItem: buildToolTurnItem({
      ...tracked,
      turn,
      status,
      toolCallId: event.toolCallId,
      completedAt: event.timestamp,
      updatedAt: event.timestamp,
      isError: event.isError,
      outputText: event.outputText,
      structuredOutput: event.structuredOutput,
      details: event.details,
    }),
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
    const approvalRequestKind: ProviderRequestKind =
      event.approvalKind === "file-change" ? "file-change" : "command";
    const reqKind: OrchestrationV2RuntimeRequest["kind"] =
      event.kind === "confirm" ? approvalRequestKind : "user_input";
    const ordinal = turn?.nextItemOrdinal ?? 1;
    const threadId = turn?.threadId ?? owner.threadId;
    const node: OrchestrationV2ExecutionNode = {
      id: nodeId,
      threadId,
      runId: turn?.runId ?? null,
      parentNodeId: turn?.rootNodeId ?? null,
      rootNodeId: turn?.rootNodeId ?? nodeId,
      kind: reqKind === "user_input" ? "user_input_request" : "approval_request",
      status: "waiting",
      countsForRun: false,
      providerThreadId: turn?.providerThread.id ?? null,
      providerTurnId: turn?.providerTurn.id ?? null,
      nativeItemRef: { driver, nativeId: event.requestId, strength: "strong" },
      runtimeRequestId: requestId,
      checkpointScopeId: null,
      startedAt: event.timestamp,
      completedAt: null,
    };
    const turnItem = turn
      ? buildInteractionTurnItem({
          driver,
          turn,
          itemId,
          nodeId,
          ordinal,
          requestId,
          approvalRequestKind,
          event,
        })
      : undefined;
    // A user may respond as soon as the pending record is visible.
    if (
      !owner.reserve(event, {
        runtimeRequestId: requestId,
        method: event.kind === "status_notice" ? "select" : event.kind,
        kind: reqKind,
        createdAt: event.timestamp,
        node,
        turnItem,
      })
    )
      return;
    if (turn) turn.nextItemOrdinal++;
    yield* emit({
      type: "runtime_request.updated",
      driver,
      threadId,
      runtimeRequest: {
        id: requestId,
        nodeId,
        providerTurnId: node.providerTurnId,
        nativeRequestRef: { driver, nativeId: event.requestId, strength: "strong" },
        kind: reqKind,
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: owner.sessionId,
        },
        createdAt: event.timestamp,
        resolvedAt: null,
      },
    });
    yield* emit({ type: "node.updated", driver, node });
    if (turnItem) yield* emit({ type: "turn_item.updated", driver, turnItem });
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
  ) {
    const previous = event.type === "compaction.completed" ? turn.compactionItem : undefined;
    const ordinal = previous?.ordinal ?? turn.nextItemOrdinal++;
    const nativeId = `${turn.providerTurn.id}:compact:${ordinal}`;
    const info: NonNullable<BridgeTurnContext["compactionItem"]> = previous ?? {
      manual: event.reason === "manual",
      itemId: idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId: nativeId }),
      nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId: nativeId }),
      ordinal,
      startedAt: event.timestamp,
    };
    turn.compactionItem = info;
    const compactionStatus =
      event.type === "compaction.started"
        ? "running"
        : event.aborted
          ? "cancelled"
          : event.errorMessage
            ? "failed"
            : "completed";
    const compactionTitle =
      compactionStatus === "running"
        ? "Compacting context"
        : compactionStatus === "cancelled"
          ? "Context compaction stopped"
          : compactionStatus === "failed"
            ? "Context compaction failed"
            : "Context compacted";
    const compactionSummary =
      event.type === "compaction.completed" ? (event.summary ?? event.errorMessage) : undefined;
    yield* emitBridgeItemNode(emit, {
      driver,
      turn,
      thread,
      nodeId: info.nodeId,
      nativeId,
      kind: "system",
      status: compactionStatus,
      startedAt: info.startedAt,
      completedAt: event.type === "compaction.started" ? null : event.timestamp,
    });
    const turnItem: Extract<OrchestrationV2TurnItem, { readonly type: "compaction" }> = {
      id: info.itemId,
      threadId: turn.threadId,
      runId: turn.runId,
      nodeId: info.nodeId,
      providerThreadId: thread.id,
      providerTurnId: turn.providerTurn.id,
      nativeItemRef: {
        driver,
        nativeId,
        strength: "strong",
      },
      parentItemId: null,
      ordinal: info.ordinal,
      status: compactionStatus,
      title: compactionTitle,
      startedAt: info.startedAt,
      completedAt: event.type === "compaction.started" ? null : event.timestamp,
      updatedAt: event.timestamp,
      type: "compaction",
      driver,
      ...(compactionSummary ? { summary: compactionSummary } : {}),
      ...(event.type === "compaction.completed" && event.tokensBefore !== undefined
        ? { beforeTokenCount: event.tokensBefore }
        : {}),
      ...(event.type === "compaction.completed" && event.tokensAfter !== undefined
        ? { afterTokenCount: event.tokensAfter }
        : {}),
    };
    info.turnItem = turnItem;
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem,
    });
  },
);

const translateTurnSettled = Effect.fn("AgentRuntimeBridge.translateTurnSettled")(function* (
  driver: ProviderDriverKind,
  state: BridgeMutableState,
  owner: TurnOwner,
  turn: BridgeTurnContext,
  thread: OrchestrationV2ProviderThread,
  event: Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }>,
  emit: EmitEvent,
) {
  const ctxUsage = event.contextUsage;
  // The tokens billed to summarize history do not measure the resulting context window.
  const tokenUsageSnapshot =
    turn.compactionItem?.manual && !ctxUsage ? undefined : buildSettledTokenUsage(event);
  const outcome =
    turn.abortRequested && event.outcome === "failed" ? ("interrupted" as const) : event.outcome;
  if (
    turn.compactionItem?.turnItem?.status === "completed" &&
    ctxUsage?.usedTokens !== undefined &&
    turn.compactionItem.turnItem.afterTokenCount !== ctxUsage.usedTokens
  ) {
    const enrichedCompaction = {
      ...turn.compactionItem.turnItem,
      afterTokenCount: ctxUsage.usedTokens,
      updatedAt: event.timestamp,
    };
    turn.compactionItem.turnItem = enrichedCompaction;
    yield* emit({ type: "turn_item.updated", driver, turnItem: enrichedCompaction });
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
          ...baseTerminal,
          status: "failed",
          failureItemOrdinal: PositiveInt.make(Math.max(1, turn.nextItemOrdinal)),
          failure: makeProviderFailure({
            message: event.errorMessage ?? "Turn failed",
            class: "provider_error",
          }),
        }
      : { ...baseTerminal, status: outcome, failure: null },
  );
  if (state.stopRequested && state.endEvents) {
    yield* state.endEvents();
  }
});

const translateInteractionResolved = Effect.fn("AgentRuntimeBridge.translateInteractionResolved")(
  function* (
    driver: ProviderDriverKind,
    owner: TurnOwner,
    event: Extract<AgentRuntimeEvent, { readonly type: "interaction.resolved" }>,
    emit: EmitEvent,
  ) {
    const tracked = owner.resolve(event);
    if (!tracked) return;
    // The response command owns the receipt, node and item (including decline and answers).
    // A native ACK must not replace them with a second, less informative terminal snapshot.
    if (event.origin === "response") return;
    const resolvedStatus =
      event.status === "cancelled"
        ? ("cancelled" as const)
        : event.status === "expired"
          ? ("expired" as const)
          : ("resolved" as const);
    const nodeStatus =
      resolvedStatus === "resolved" ? ("completed" as const) : ("cancelled" as const);
    yield* emit({
      type: "runtime_request.updated",
      driver,
      threadId: tracked.node.threadId,
      runtimeRequest: {
        id: tracked.runtimeRequestId,
        nodeId: tracked.node.id,
        providerTurnId: tracked.node.providerTurnId,
        nativeRequestRef: { driver, nativeId: event.requestId, strength: "strong" },
        kind: tracked.kind,
        status: resolvedStatus,
        responseCapability: {
          type: "live",
          providerSessionId: owner.sessionId,
        },
        createdAt: tracked.createdAt,
        resolvedAt: event.timestamp,
      },
    });
    yield* emit({
      type: "node.updated",
      driver,
      node: { ...tracked.node, status: nodeStatus, completedAt: event.timestamp },
    });
    if (tracked.turnItem) {
      yield* emit({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...tracked.turnItem,
          status: nodeStatus,
          completedAt: event.timestamp,
          updatedAt: event.timestamp,
        },
      });
    }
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
      return yield* translateInteractionResolved(driver, owner, event, emit);
    }
    if (!turn) return;
    const thread = turn.providerThread;
    switch (event.type) {
      case "turn.started":
        // Admission already published this turn for Stop, before the driver call.
        return;
      case "content.delta":
      case "content.completed":
        return yield* translateContentEvent(driver, idAllocator, turn, thread, event, emit);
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
        return yield* translateTurnSettled(driver, state, owner, turn, thread, event, emit);
    }
  },
);
