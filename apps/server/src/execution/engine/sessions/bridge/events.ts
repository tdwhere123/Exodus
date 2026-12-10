/**
 * Event translation helpers mapping `AgentRuntimeEvent` (`AgentRuntimeProtocol`)
 * into server execution-engine ingestion events.
 */
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
  ProviderRequestKind,
} from "@exodus/contracts/execution";
import {
  MessageId,
  type NodeId,
  NonNegativeInt,
  PositiveInt,
  type ProviderDriverKind,
  type ProviderSessionId,
  type ThreadId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { isWorkspaceImagePreviewPath } from "@exodus/shared/filePreview";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import { mcpToolPresentation } from "@exodus/provider-core/server/mcpToolPresentation";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import {
  applyBridgeExtensionStatus,
  type BridgeMutableState,
  type BridgeTurnContext,
  type EmitEvent,
  isRecord,
  publishSessionStatus,
  type TrackedRequest,
  type TrackedTool,
} from "./types.ts";

function buildToolTurnItem(input: {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly parentItemId: TurnItemId | null;
  readonly turn: BridgeTurnContext;
  readonly ordinal: number;
  readonly status: "running" | "completed" | "failed" | "interrupted";
  readonly toolName: string;
  readonly toolCallId: string;
  readonly args: unknown;
  readonly startedAt: DateTime.Utc;
  readonly completedAt: DateTime.Utc | null;
  readonly updatedAt: DateTime.Utc;
  readonly isError?: boolean;
  readonly outputText?: string | undefined;
  readonly structuredOutput?: unknown;
  readonly details?: unknown;
}): OrchestrationV2TurnItem {
  const base = {
    id: input.itemId,
    threadId: input.turn.threadId,
    runId: input.turn.runId,
    nodeId: input.nodeId,
    providerThreadId: input.turn.providerThread.id,
    providerTurnId: input.turn.providerTurn.id,
    nativeItemRef: {
      driver: input.turn.providerThread.driver,
      nativeId: input.toolCallId,
      strength: "strong" as const,
    },
    parentItemId: input.parentItemId,
    ordinal: input.ordinal,
    status: input.status,
    title: input.toolName,
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    updatedAt: input.updatedAt,
  };
  const argsRec = isRecord(input.args) ? input.args : {};
  const detailsRec = isRecord(input.details) ? input.details : {};
  if (input.toolName === "bash" || input.toolName === "powershell") {
    const command = typeof argsRec["command"] === "string" ? argsRec["command"] : "";
    const exitCode =
      typeof detailsRec["exitCode"] === "number" && Number.isInteger(detailsRec["exitCode"])
        ? detailsRec["exitCode"]
        : undefined;
    return {
      ...base,
      type: "command_execution",
      input: command,
      ...(input.outputText ? { output: input.outputText } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
    };
  }
  if (input.toolName === "edit" || input.toolName === "write") {
    const rawPath = argsRec["path"] ?? argsRec["file_path"];
    if (typeof rawPath === "string" && rawPath.trim().length > 0) {
      const diffStr =
        typeof detailsRec["patch"] === "string"
          ? detailsRec["patch"]
          : input.isError && input.outputText?.trim()
            ? input.outputText
            : undefined;
      return {
        ...base,
        type: "file_change",
        fileName: rawPath.trim(),
        ...(diffStr ? { diffStr } : {}),
      };
    }
  }
  const rawRead = input.toolName === "read" ? (argsRec["path"] ?? argsRec["file_path"]) : undefined;
  const trimmedRead = typeof rawRead === "string" ? rawRead.trim() : undefined;
  const viewedImagePath =
    trimmedRead &&
    trimmedRead.length <= 4096 &&
    !/[\r\n]/.test(trimmedRead) &&
    isWorkspaceImagePreviewPath(trimmedRead)
      ? trimmedRead
      : undefined;
  const presentation = mcpToolPresentation({
    toolName: input.toolName,
    ...(isRecord(input.details)
      ? {
          title: input.details["title"],
          serverName: input.details["serverName"],
          source: input.details["source"],
        }
      : {}),
  });
  return {
    ...base,
    ...presentation,
    type: "dynamic_tool",
    toolName: input.toolName,
    ...(viewedImagePath ? { viewedImagePath } : {}),
    input: input.args,
    ...(input.structuredOutput !== undefined
      ? { output: input.structuredOutput }
      : input.outputText
        ? { output: input.outputText }
        : {}),
  };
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
  event: Extract<
    AgentRuntimeEvent,
    { readonly type: "tool.started" | "tool.delta" | "tool.completed" }
  >,
  emit: EmitEvent,
) {
  if (event.type === "tool.delta") {
    const tracked = turn.toolItems.get(event.toolCallId);
    if (tracked)
      yield* emit({
        type: "command_output.delta",
        driver,
        threadId: turn.threadId,
        itemId: tracked.itemId,
        chunk: event.delta,
      });
    return;
  }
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
  yield* emit({
    type: "turn_item.updated",
    driver,
    turnItem: buildToolTurnItem({
      ...tracked,
      turn,
      status: event.isError ? "failed" : "completed",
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
    turn: BridgeTurnContext | null,
    thread: OrchestrationV2ProviderThread | null,
    fallbackIds: { readonly appThreadId: ThreadId; readonly providerSessionId: ProviderSessionId },
    pendingRequests: Map<string, TrackedRequest>,
    event: Extract<AgentRuntimeEvent, { readonly type: "interaction.requested" }>,
    emit: EmitEvent,
  ) {
    const providerTurnId =
      turn?.providerTurn.id ??
      idAllocator.derive.providerTurn({ driver, nativeTurnId: `idle:${event.requestId}` });
    const requestId = yield* idAllocator.allocate
      .runtimeRequest({ driver, providerTurnId, nativeRequestId: event.requestId })
      .pipe(Effect.orDie);
    const nodeId = idAllocator.derive.approvalNode({ requestId });
    const itemId = idAllocator.derive.approvalTurnItem({ requestId });
    const approvalRequestKind: ProviderRequestKind =
      event.approvalKind === "file-change" ? "file-change" : "command";
    const reqKind: OrchestrationV2RuntimeRequest["kind"] =
      event.kind === "confirm" ? approvalRequestKind : "user_input";
    const ordinal = turn ? turn.nextItemOrdinal++ : 1;
    pendingRequests.set(event.requestId, {
      itemId,
      nodeId,
      runtimeRequestId: requestId,
      method: event.kind === "status_notice" ? "select" : event.kind,
      kind: reqKind,
      ordinal,
      createdAt: event.timestamp,
    });
    yield* emit({
      type: "runtime_request.updated",
      driver,
      threadId: thread?.appThreadId ?? fallbackIds.appThreadId,
      runtimeRequest: {
        id: requestId,
        nodeId,
        providerTurnId: turn?.providerTurn.id ?? null,
        nativeRequestRef: { driver, nativeId: event.requestId, strength: "strong" },
        kind: reqKind,
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: thread?.providerSessionId ?? fallbackIds.providerSessionId,
        },
        createdAt: event.timestamp,
        resolvedAt: null,
      },
    });
    if (!turn || !thread) return;
    const base = {
      id: itemId,
      threadId: turn.threadId,
      runId: turn.runId,
      nodeId,
      providerThreadId: thread.id,
      providerTurnId: turn.providerTurn.id,
      nativeItemRef: { driver, nativeId: event.requestId, strength: "strong" as const },
      parentItemId: null,
      ordinal,
      status: "waiting" as const,
      title: event.title,
      startedAt: event.timestamp,
      completedAt: null,
      updatedAt: event.timestamp,
    };
    if (event.kind === "confirm")
      return yield* emit({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...base,
          type: "approval_request",
          requestId,
          requestKind: approvalRequestKind,
          prompt: event.message ?? event.title,
        },
      });
    const questions: ReadonlyArray<OrchestrationV2UserInputQuestion> = (
      event.askUserQuestions ?? [
        {
          id: event.requestId,
          header: event.title,
          question: event.message ?? event.title,
          options: (event.options ?? []).map((opt) => ({
            label: opt,
            description: opt,
            value: opt,
          })),
        },
      ]
    ).map((q) => ({
      id: q.id,
      header: q.header,
      question: q.question,
      options: q.options.map((o) => ({ label: o.label, description: o.description })),
    }));
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: { ...base, type: "user_input_request", requestId, questions },
    });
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
    const nativeId = `${turn.providerTurn.id}:compact:${turn.nextItemOrdinal}`;
    const info =
      event.type === "compaction.started" || !turn.compactionItem
        ? {
            itemId: idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId: nativeId }),
            nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId: nativeId }),
            ordinal: turn.nextItemOrdinal++,
            startedAt: event.timestamp,
          }
        : turn.compactionItem;
    if (event.type === "compaction.started") turn.compactionItem = info;
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: {
        id: info.itemId,
        threadId: turn.threadId,
        runId: turn.runId,
        nodeId: info.nodeId,
        providerThreadId: thread.id,
        providerTurnId: turn.providerTurn.id,
        nativeItemRef: {
          driver,
          nativeId: event.type === "compaction.started" ? nativeId : info.itemId,
          strength: "strong",
        },
        parentItemId: null,
        ordinal: info.ordinal,
        status:
          event.type === "compaction.started"
            ? "running"
            : event.aborted
              ? "cancelled"
              : event.errorMessage
                ? "failed"
                : "completed",
        title: "Compact context",
        startedAt: info.startedAt,
        completedAt: event.type === "compaction.started" ? null : event.timestamp,
        updatedAt: event.timestamp,
        type: "compaction",
        driver,
        ...(event.type === "compaction.completed" && event.summary
          ? { summary: event.summary }
          : {}),
        ...(event.type === "compaction.completed" && event.tokensBefore !== undefined
          ? { beforeTokenCount: event.tokensBefore }
          : {}),
      },
    });
  },
);

const translateTurnSettled = Effect.fn("AgentRuntimeBridge.translateTurnSettled")(function* (
  driver: ProviderDriverKind,
  state: BridgeMutableState,
  turn: BridgeTurnContext,
  thread: OrchestrationV2ProviderThread,
  event: Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }>,
  emit: EmitEvent,
) {
  const inTok = event.tokenUsage?.inputTokens;
  const outTok = event.tokenUsage?.outputTokens;
  const ctxUsage = event.contextUsage;
  const fallbackUsed = inTok !== undefined && outTok !== undefined ? inTok + outTok : undefined;
  const used = ctxUsage?.usedTokens ?? fallbackUsed;
  const tokenUsageSnapshot: OrchestrationV2ProviderTurnTokenUsage | undefined =
    used !== undefined
      ? {
          usedTokens: NonNegativeInt.make(used),
          ...(ctxUsage?.maxTokens !== undefined
            ? { maxTokens: NonNegativeInt.make(ctxUsage.maxTokens) }
            : {}),
          ...(ctxUsage?.autoCompactThreshold !== undefined
            ? { autoCompactThreshold: PositiveInt.make(Math.max(1, ctxUsage.autoCompactThreshold)) }
            : {}),
          ...(ctxUsage?.promptCacheTtlMs !== undefined
            ? { promptCacheTtlMs: PositiveInt.make(Math.max(1, ctxUsage.promptCacheTtlMs)) }
            : {}),
          ...(ctxUsage?.promptCacheExpiresAt !== undefined
            ? { promptCacheExpiresAt: ctxUsage.promptCacheExpiresAt }
            : {}),
          ...(inTok !== undefined ? { inputTokens: inTok } : {}),
          ...(outTok !== undefined ? { outputTokens: outTok } : {}),
          ...(event.tokenUsage?.cachedInputTokens !== undefined
            ? { cachedInputTokens: event.tokenUsage.cachedInputTokens }
            : {}),
          ...(event.tokenUsage?.reasoningTokens !== undefined
            ? { reasoningOutputTokens: event.tokenUsage.reasoningTokens }
            : {}),
          updatedAt: DateTime.formatIso(event.timestamp),
        }
      : undefined;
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
    status: event.outcome === "failed" ? "error" : "ready",
    lastError: event.outcome === "failed" ? (event.errorMessage ?? "Turn failed") : null,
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
      status: event.outcome,
      startedAt: turn.startedAt,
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
  const baseTerminal = {
    type: "turn.terminal" as const,
    driver,
    providerThreadId: thread.id,
    providerTurnId: turn.providerTurn.id,
    runOrdinal: PositiveInt.make(Math.max(1, turn.runOrdinal)),
    threadDisposition: "reusable" as const,
  };
  yield* emit(
    event.outcome === "failed"
      ? {
          ...baseTerminal,
          status: "failed",
          failureItemOrdinal: PositiveInt.make(Math.max(1, turn.nextItemOrdinal)),
          failure: makeProviderFailure({
            message: event.errorMessage ?? "Turn failed",
            class: "provider_error",
          }),
        }
      : { ...baseTerminal, status: event.outcome, failure: null },
  );
});

export const translateRuntimeEvent = Effect.fn("AgentRuntimeBridge.translateRuntimeEvent")(
  function* (input: {
    readonly driver: ProviderDriverKind;
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly event: AgentRuntimeEvent;
    readonly state: BridgeMutableState;
    readonly emit: EmitEvent;
  }) {
    const { driver, idAllocator, event, state, emit } = input;
    const turn = state.activeTurn;
    const thread = state.activeThread;
    if (
      event.type === "interaction.requested" &&
      !event.requiresResponse &&
      event.statusKey !== undefined
    ) {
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
    const fallbackIds = {
      appThreadId: state.fallbackAppThreadId,
      providerSessionId: state.fallbackSessionId,
    };
    if (event.type === "interaction.requested")
      return yield* translateInteractionRequested(
        driver,
        idAllocator,
        turn,
        thread,
        fallbackIds,
        state.pendingRequests,
        event,
        emit,
      );
    if (event.type === "interaction.resolved") {
      const tracked = state.pendingRequests.get(event.requestId);
      if (!tracked) return;
      state.pendingRequests.delete(event.requestId);
      return yield* emit({
        type: "runtime_request.updated",
        driver,
        threadId: thread?.appThreadId ?? state.fallbackAppThreadId,
        runtimeRequest: {
          id: tracked.runtimeRequestId,
          nodeId: tracked.nodeId,
          providerTurnId: turn?.providerTurn.id ?? null,
          nativeRequestRef: { driver, nativeId: event.requestId, strength: "strong" },
          kind: tracked.kind,
          status:
            event.status === "cancelled"
              ? "cancelled"
              : event.status === "expired"
                ? "expired"
                : "resolved",
          responseCapability: {
            type: "live",
            providerSessionId: thread?.providerSessionId ?? state.fallbackSessionId,
          },
          createdAt: tracked.createdAt,
          resolvedAt: event.timestamp,
        },
      });
    }
    if (!turn || !thread) return;
    switch (event.type) {
      case "turn.started":
        return yield* emit({
          type: "provider_turn.updated",
          driver,
          threadId: turn.threadId,
          providerTurn: { ...turn.providerTurn, status: "running", startedAt: turn.startedAt },
        });
      case "content.delta":
      case "content.completed":
        return yield* translateContentEvent(driver, idAllocator, turn, thread, event, emit);
      case "tool.started":
      case "tool.delta":
      case "tool.completed":
        return yield* translateToolEvent(driver, idAllocator, turn, event, emit);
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
        return yield* translateTurnSettled(driver, state, turn, thread, event, emit);
    }
  },
);
