/**
 * Temporary V2 adapter bridge adapting `AgentRuntimeDriver` (`AgentRuntimeProtocol`)
 * to `ProviderAdapterV2` for `apps/server/src/execution/engine`.
 *
 * Consumer: `apps/server/src/execution/engine` and `packages/providers/pi` adapter exports.
 * Removal gate: delete alongside `ProviderAdapter.ts` once `apps/server/src/execution/engine` is removed.
 */
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type OrchestrationV2UserInputQuestion,
  type ProviderRequestKind,
} from "@exodus/contracts/execution";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { isWorkspaceImagePreviewPath } from "@exodus/shared/filePreview";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type {
  AgentRuntimeDriver,
  AgentRuntimeEvent,
  AgentRuntimeForkInput,
  AgentRuntimeSession,
} from "../AgentRuntimeProtocol.ts";
import { mcpToolPresentation } from "../sessions/mcpToolPresentation.ts";
import { makeProviderFailure } from "./failure.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProviderAdapter from "./ProviderAdapter.ts";
import { turnScopedSelectionTransition } from "./selectionTransition.ts";

interface TrackedTool {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly parentItemId: TurnItemId | null;
  readonly ordinal: number;
  readonly toolName: string;
  readonly args: unknown;
  readonly startedAt: DateTime.Utc;
}
interface TrackedContent {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly messageId: MessageId;
  readonly ordinal: number;
  readonly kind: "text" | "reasoning";
  text: string;
  readonly startedAt: DateTime.Utc;
}
interface TrackedRequest {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly method: "select" | "confirm" | "input" | "editor" | "ask_user";
  readonly kind: OrchestrationV2RuntimeRequest["kind"];
  readonly ordinal: number;
  readonly createdAt: DateTime.Utc;
}
interface BridgeTurnContext {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly runOrdinal: number;
  readonly attemptId: RunAttemptId;
  readonly rootNodeId: NodeId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly startedAt: DateTime.Utc;
  readonly toolItems: Map<string, TrackedTool>;
  readonly contentItems: Map<number, TrackedContent>;
  readonly requests: Map<string, TrackedRequest>;
  nextItemOrdinal: number;
  compactionItem?:
    | {
        readonly itemId: TurnItemId;
        readonly nodeId: NodeId;
        readonly ordinal: number;
        readonly startedAt: DateTime.Utc;
      }
    | undefined;
}
interface BridgeMutableState {
  readonly fallbackAppThreadId: ThreadId;
  readonly fallbackSessionId: ProviderSessionId;
  activeThread: OrchestrationV2ProviderThread | null;
  activeTurn: BridgeTurnContext | null;
  sessionEntity: OrchestrationV2ProviderSession;
  readonly sessionEntityRef: Ref.Ref<OrchestrationV2ProviderSession>;
  readonly pendingRequests: Map<string, TrackedRequest>;
  currentRuntime: {
    session: AgentRuntimeSession;
    scope: Scope.Closeable;
    forwarder: Fiber.Fiber<void, never>;
  } | null;
}

const DEFAULT_CAPABILITIES: OrchestrationV2ProviderCapabilities = {
  runtimePolicy: { enforcement: "client-boundary" },
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: false,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: true,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: true,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: true,
    providerRollbackReturnsSnapshot: true,
    providerCanReadConversationSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
};

const isRecord = (u: unknown): u is Record<string, unknown> =>
  typeof u === "object" && u !== null && !Array.isArray(u);
type EmitEvent = (ev: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<void>;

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

const translateContentEvent = Effect.fn("LegacyBridge.translateContentEvent")(function* (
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

const translateToolEvent = Effect.fn("LegacyBridge.translateToolEvent")(function* (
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

const publishSessionStatus = Effect.fn("LegacyBridge.publishSessionStatus")(function* (
  driver: ProviderDriverKind,
  state: BridgeMutableState,
  emit: EmitEvent,
  patch: (cur: OrchestrationV2ProviderSession) => OrchestrationV2ProviderSession,
) {
  const updated = yield* Ref.modify(state.sessionEntityRef, (cur) => {
    const next = patch(cur);
    if (Equal.equals(cur, next)) return [null, cur] as const;
    state.sessionEntity = next;
    return [next, next] as const;
  });
  if (updated !== null)
    yield* emit({ type: "provider_session.updated", driver, providerSession: updated });
});

const applyBridgeExtensionStatus = (
  statuses: ReadonlyArray<{ readonly key: string; readonly text: string }>,
  key: string,
  text: string,
) => {
  const index = statuses.findIndex((s) => s.key === key);
  if (index < 0 ? text.length === 0 || statuses.length >= 32 : statuses[index]?.text === text)
    return null;
  if (index < 0) return [...statuses, { key, text }];
  return text.length === 0
    ? [...statuses.slice(0, index), ...statuses.slice(index + 1)]
    : statuses.map((s, i) => (i === index ? { key, text } : s));
};

const translateInteractionRequested = Effect.fn("LegacyBridge.translateInteractionRequested")(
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

const translateCompactionEvent = Effect.fn("LegacyBridge.translateCompactionEvent")(function* (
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
      ...(event.type === "compaction.completed" && event.summary ? { summary: event.summary } : {}),
      ...(event.type === "compaction.completed" && event.tokensBefore !== undefined
        ? { beforeTokenCount: event.tokensBefore }
        : {}),
    },
  });
});

const translateTurnSettled = Effect.fn("LegacyBridge.translateTurnSettled")(function* (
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

const translateRuntimeEvent = Effect.fn("LegacyBridge.translateRuntimeEvent")(function* (input: {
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
});

function makeBridgeThreadOps(ctx: {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly openInput: ProviderAdapter.ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly emit: EmitEvent;
  readonly state: BridgeMutableState;
  readonly openUnderlying: (
    threadId: ThreadId,
    resumeNativeId?: string,
  ) => Effect.Effect<AgentRuntimeSession, ProviderAdapter.ProviderAdapterOpenSessionError>;
}) {
  const { driver, instanceId, openInput, idAllocator, emit, state, openUnderlying } = ctx;
  return {
    ensureThread: Effect.fn("LegacyBridge.ensureThread")(function* (
      ensureInput: ProviderAdapter.ProviderAdapterV2EnsureThreadInput,
    ) {
      const existingNativeId = ensureInput.existingProviderThread?.nativeThreadRef?.nativeId;
      let session = state.currentRuntime!.session;
      const currentNative = yield* session.nativeSessionId;
      if (
        (existingNativeId && currentNative !== existingNativeId) ||
        ensureInput.forceNewNativeThread === true ||
        (state.activeThread !== null && ensureInput.existingProviderThread === undefined)
      ) {
        session = yield* openUnderlying(
          ensureInput.threadId,
          ensureInput.forceNewNativeThread ? undefined : (existingNativeId ?? undefined),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterEnsureThreadError({
                driver,
                threadId: ensureInput.threadId,
                cause,
              }),
          ),
        );
      }
      const nativeId = (yield* session.nativeSessionId) ?? openInput.providerSessionId;
      const t = yield* DateTime.now;
      state.activeThread = ensureInput.existingProviderThread
        ? {
            ...ensureInput.existingProviderThread,
            providerSessionId: openInput.providerSessionId,
            nativeThreadRef: { driver, nativeId, strength: "strong" },
            status: "idle",
            updatedAt: t,
          }
        : {
            id: idAllocator.derive.providerThread({
              driver,
              providerInstanceId: instanceId,
              nativeThreadId: nativeId,
            }),
            driver,
            providerInstanceId: instanceId,
            providerSessionId: openInput.providerSessionId,
            appThreadId: ensureInput.threadId,
            ownerNodeId: null,
            nativeThreadRef: { driver, nativeId, strength: "strong" },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            pendingBackgroundTasks: [],
            createdAt: t,
            updatedAt: t,
          };
      yield* emit({ type: "provider_thread.updated", driver, providerThread: state.activeThread });
      return state.activeThread;
    }),
    resumeThread: Effect.fn("LegacyBridge.resumeThread")(function* (resumeInput: {
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly threadId?: ThreadId;
    }) {
      const nativeId = resumeInput.providerThread.nativeThreadRef?.nativeId;
      const session =
        nativeId && (yield* state.currentRuntime!.session.nativeSessionId) !== nativeId
          ? yield* openUnderlying(
              resumeInput.threadId ?? openInput.threadId,
              nativeId ?? undefined,
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterResumeThreadError({
                    driver,
                    providerSessionId: openInput.providerSessionId,
                    providerThreadId: resumeInput.providerThread.id,
                    cause,
                  }),
              ),
            )
          : state.currentRuntime!.session;
      const resolvedNative =
        (yield* session.nativeSessionId) ?? nativeId ?? openInput.providerSessionId;
      state.activeThread = {
        ...resumeInput.providerThread,
        providerSessionId: openInput.providerSessionId,
        nativeThreadRef: { driver, nativeId: resolvedNative, strength: "strong" },
        status: "idle",
        updatedAt: yield* DateTime.now,
      };
      yield* emit({ type: "provider_thread.updated", driver, providerThread: state.activeThread });
      return state.activeThread;
    }),
    forkThread: Effect.fn("LegacyBridge.forkThread")(function* (
      forkInput: ProviderAdapter.ProviderAdapterV2ForkThreadInput,
    ) {
      const sourceSessionId = forkInput.sourceProviderThread.nativeThreadRef?.nativeId ?? undefined;
      const target = forkInput.providerTurnId
        ? forkInput.sourceProviderTurns?.find((turn) => turn.id === forkInput.providerTurnId)
        : undefined;
      const boundary = (forkInput.sourceProviderTurns ?? [])
        .filter(
          (turn) =>
            turn.ordinal > (target?.ordinal ?? 0) &&
            turn.nativeTurnRef !== null &&
            (sourceSessionId === undefined || turn.nativeThreadRef?.nativeId === sourceSessionId),
        )
        .sort((a, b) => a.ordinal - b.ordinal)[0];
      const boundaryEntryId =
        boundary?.nativeTurnRef?.strength === "strong"
          ? (boundary.nativeTurnRef.nativeId ?? undefined)
          : undefined;
      const targetEntryId =
        target?.nativeTurnRef?.strength === "strong"
          ? (target.nativeTurnRef.nativeId ?? undefined)
          : undefined;
      const strictNativeFork =
        "strictNativeFork" in forkInput && forkInput.strictNativeFork === true;
      const forkReq: AgentRuntimeForkInput = {
        ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
        ...(boundaryEntryId !== undefined ? { entryId: boundaryEntryId } : {}),
        ...(targetEntryId !== undefined ? { targetEntryId } : {}),
        ...(target?.completedAt
          ? { targetCompletedAtMs: DateTime.toEpochMillis(target.completedAt) }
          : {}),
        ...(strictNativeFork ? { strictBoundary: true } : {}),
      };
      const forked = yield* state
        .currentRuntime!.session.forkSession(forkReq)
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterForkThreadError({
                driver,
                providerThreadId: forkInput.sourceProviderThread.id,
                cause,
              }),
          ),
        );
      const reopened = yield* openUnderlying(forkInput.targetThreadId, forked.sessionId).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterForkThreadError({
              driver,
              providerThreadId: forkInput.sourceProviderThread.id,
              cause,
            }),
        ),
      );
      const resolvedNative = (yield* reopened.nativeSessionId) ?? forked.sessionId;
      const t = yield* DateTime.now;
      const forkedThread: OrchestrationV2ProviderThread = {
        id: idAllocator.derive.providerThread({
          driver,
          providerInstanceId: instanceId,
          nativeThreadId: resolvedNative,
        }),
        driver,
        providerInstanceId: instanceId,
        providerSessionId: openInput.providerSessionId,
        appThreadId: forkInput.targetThreadId,
        ownerNodeId: forkInput.ownerNodeId ?? null,
        nativeThreadRef: { driver, nativeId: resolvedNative, strength: "strong" },
        nativeConversationHeadRef: forked.forkEntryId
          ? { driver, nativeId: forked.forkEntryId, strength: "strong" }
          : null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: {
          providerThreadId: forkInput.sourceProviderThread.id,
          ...(forkInput.providerTurnId ? { providerTurnId: forkInput.providerTurnId } : {}),
        },
        pendingBackgroundTasks: [],
        createdAt: t,
        updatedAt: t,
      };
      state.activeThread = forkedThread;
      yield* emit({ type: "provider_thread.updated", driver, providerThread: forkedThread });
      return forkedThread;
    }),
  };
}

function makeBridgeTurnOps(ctx: {
  readonly driver: ProviderDriverKind;
  readonly openInput: ProviderAdapter.ProviderAdapterV2OpenSessionInput;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly emit: EmitEvent;
  readonly state: BridgeMutableState;
}) {
  const { driver, openInput, idAllocator, emit, state } = ctx;
  return {
    startTurn: Effect.fn("LegacyBridge.startTurn")(function* (
      turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
    ) {
      const turnIdStr = idAllocator.derive.providerTurn({
        driver,
        nativeTurnId: `${turnInput.runId}:${turnInput.providerTurnOrdinal}`,
      });
      const t = yield* DateTime.now;
      const providerTurn: OrchestrationV2ProviderTurn = {
        id: turnIdStr,
        providerThreadId: turnInput.providerThread.id,
        nodeId: turnInput.rootNodeId,
        runAttemptId: turnInput.attemptId,
        nativeTurnRef: { driver, nativeId: turnIdStr, strength: "weak" },
        ...(turnInput.providerThread.nativeThreadRef === null
          ? {}
          : { nativeThreadRef: turnInput.providerThread.nativeThreadRef }),
        ordinal: PositiveInt.make(Math.max(1, turnInput.providerTurnOrdinal)),
        status: "running",
        startedAt: t,
        completedAt: null,
      };
      state.activeThread = turnInput.providerThread;
      state.activeTurn = {
        threadId: turnInput.threadId,
        runId: turnInput.runId,
        runOrdinal: turnInput.runOrdinal,
        attemptId: turnInput.attemptId,
        rootNodeId: turnInput.rootNodeId,
        providerThread: turnInput.providerThread,
        providerTurn,
        startedAt: t,
        toolItems: new Map(),
        contentItems: new Map(),
        requests: new Map(),
        nextItemOrdinal: 1,
      };
      yield* emit({
        type: "provider_turn.updated",
        driver,
        threadId: turnInput.threadId,
        providerTurn,
      });
      yield* state
        .currentRuntime!.session.startTurn({
          turnId: turnIdStr,
          prompt: turnInput.message.text,
          attachments: turnInput.message.attachments,
          modelSelection: turnInput.modelSelection,
          runtimeMode: turnInput.runtimePolicy.runtimeMode,
          interactionMode: turnInput.runtimePolicy.interactionMode,
          ...(turnInput.inlineContextLength !== undefined
            ? { inlineContextLength: turnInput.inlineContextLength }
            : {}),
          ...(turnInput.assembledContext ? { contextAssembly: turnInput.assembledContext } : {}),
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterTurnStartError({
                driver,
                threadId: turnInput.threadId,
                providerThreadId: turnInput.providerThread.id,
                runId: turnInput.runId,
                cause,
              }),
          ),
        );
    }),
    steerTurn: (steerInput: ProviderAdapter.ProviderAdapterV2SteerInput) =>
      state
        .currentRuntime!.session.steer({
          turnId: steerInput.providerTurnId,
          messageId: steerInput.message.messageId,
          prompt: steerInput.message.text,
          attachments: steerInput.message.attachments,
          mode: "steer",
          ...(steerInput.modelSelection ? { modelSelection: steerInput.modelSelection } : {}),
          ...(steerInput.assembledContext ? { contextAssembly: steerInput.assembledContext } : {}),
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterSteerRunError({
                driver,
                providerThreadId: steerInput.providerThread.id,
                providerTurnId: steerInput.providerTurnId,
                cause,
              }),
          ),
          Effect.asVoid,
        ),
    interruptTurn: (i: ProviderAdapter.ProviderAdapterV2InterruptInput) =>
      state
        .currentRuntime!.session.abort({
          turnId: i.providerTurnId,
          reason: i.requestRuntimeRestart ? "shutdown" : "interrupt",
          ...(i.interruptCommandId ? { commandId: i.interruptCommandId } : {}),
        })
        .pipe(
          Effect.tap(() =>
            i.requestRuntimeRestart
              ? DateTime.now.pipe(
                  Effect.flatMap((ts) =>
                    publishSessionStatus(driver, state, emit, (c) => ({
                      ...c,
                      extensionStatuses: [],
                      status: "stopped",
                      updatedAt: ts,
                    })),
                  ),
                )
              : Effect.void,
          ),
          Effect.map((res): ProviderAdapter.ProviderAdapterV2SteerClear =>
            res && res.status === "cleared"
              ? {
                  status: "cleared",
                  unreadMessageIds: (res.unconsumedMessageIds ?? []).map((id) =>
                    MessageId.make(id),
                  ),
                }
              : { status: "unknown" },
          ),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterInterruptError({
                driver,
                providerThreadId: i.providerThread.id,
                providerTurnId: i.providerTurnId,
                cause,
              }),
          ),
        ),
    respondToRuntimeRequest: Effect.fn("LegacyBridge.respondToRuntimeRequest")(function* (
      respInput: ProviderAdapter.ProviderAdapterV2RuntimeRequestResponseInput,
    ) {
      const entry = [...state.pendingRequests.entries()].find(
        ([, v]) => v.runtimeRequestId === respInput.requestId,
      );
      if (!entry) return;
      const decision =
        respInput.decision === "acceptAlways" || respInput.decision === "acceptForSession"
          ? "accept"
          : respInput.decision;
      yield* state
        .currentRuntime!.session.respondToInteraction({
          requestId: entry[0],
          method: entry[1].method,
          ...(decision ? { decision } : {}),
          ...(respInput.answers ? { answers: respInput.answers } : {}),
          ...(respInput.feedback ? { text: respInput.feedback } : {}),
          confirmed: decision === "accept",
          cancelled: decision === "cancel",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                driver,
                requestId: respInput.requestId,
                cause,
              }),
          ),
        );
    }),
    compactThread: Effect.fn("LegacyBridge.compactThread")(function* (
      c: ProviderAdapter.ProviderAdapterV2TurnInput,
    ) {
      const turnIdStr = idAllocator.derive.providerTurn({
        driver,
        nativeTurnId: `compact:${c.runId}:${c.providerTurnOrdinal}`,
      });
      const t = yield* DateTime.now;
      const providerTurn: OrchestrationV2ProviderTurn = {
        id: turnIdStr,
        providerThreadId: c.providerThread.id,
        nodeId: c.rootNodeId,
        runAttemptId: c.attemptId,
        nativeTurnRef: null,
        ordinal: PositiveInt.make(Math.max(1, c.providerTurnOrdinal)),
        status: "running",
        startedAt: t,
        completedAt: null,
      };
      state.activeThread = c.providerThread;
      state.activeTurn = {
        threadId: c.threadId,
        runId: c.runId,
        runOrdinal: c.runOrdinal,
        attemptId: c.attemptId,
        rootNodeId: c.rootNodeId,
        providerThread: c.providerThread,
        providerTurn,
        startedAt: t,
        toolItems: new Map(),
        contentItems: new Map(),
        requests: new Map(),
        nextItemOrdinal: 1,
      };
      yield* emit({ type: "provider_turn.updated", driver, threadId: c.threadId, providerTurn });
      const result = yield* state
        .currentRuntime!.session.compact()
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterTurnStartError({
                driver,
                threadId: c.threadId,
                providerThreadId: c.providerThread.id,
                runId: c.runId,
                cause,
              }),
          ),
        );
      yield* emit({
        type: "provider_turn.updated",
        driver,
        threadId: c.threadId,
        providerTurn: {
          ...providerTurn,
          status: "completed",
          completedAt: yield* DateTime.now,
          nativeTurnRef: result.firstKeptEntryId
            ? { driver, nativeId: result.firstKeptEntryId, strength: "strong" }
            : null,
        },
      });
      yield* emit({
        type: "turn.terminal",
        driver,
        providerThreadId: c.providerThread.id,
        providerTurnId: turnIdStr,
        runOrdinal: PositiveInt.make(Math.max(1, c.runOrdinal)),
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      state.activeTurn = null;
    }),
    observeExecution: Effect.suspend(() =>
      state.currentRuntime!.session.readTranscript({ includeSkills: true }).pipe(
        Effect.map((tr) => ({
          model: tr.activeModel ?? openInput.modelSelection.model,
          effort: tr.thinkingLevel ?? "",
          skills: tr.skills ?? [],
        })),
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterProtocolError({
              driver,
              detail: String(cause),
              cause,
            }),
        ),
      ),
    ),
    ...(driver === "pi"
      ? {
          compactIdle: (
            candidate: Parameters<
              NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["compactIdle"]>
            >[0],
          ) =>
            state
              .currentRuntime!.session.compact({
                idleMaintenance: {
                  sessionId: candidate.providerThread.nativeThreadRef?.nativeId ?? "",
                  settledRunId: candidate.settledRunId,
                  operationId: candidate.operationId,
                  startDeadlineMs: candidate.startDeadlineMs,
                },
              })
              .pipe(
                Effect.map(
                  (r) =>
                    r.outcome ?? {
                      status: "unknown" as const,
                      reason: "Pi did not confirm a maintenance compaction.",
                    },
                ),
                Effect.orElseSucceed(() => ({
                  status: "unknown" as const,
                  reason: "Maintenance compaction failed.",
                })),
              ),
        }
      : {}),
  };
}

const createBridgeSessionRuntime = Effect.fn("LegacyBridge.createSessionRuntime")(
  function* (input: {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
    readonly runtimeDriver: AgentRuntimeDriver;
    readonly openInput: ProviderAdapter.ProviderAdapterV2OpenSessionInput;
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly events: Queue.Queue<
      ProviderAdapter.ProviderAdapterV2Event,
      ProviderAdapter.ProviderAdapterV2Error
    >;
    readonly emit: EmitEvent;
    readonly initialSessionEntity: OrchestrationV2ProviderSession;
    readonly sessionEntityRef: Ref.Ref<OrchestrationV2ProviderSession>;
    readonly outerScope: Scope.Scope;
    readonly getModelContextWindow?:
      | ProviderAdapter.ProviderAdapterV2SessionRuntime["getModelContextWindow"]
      | undefined;
    readonly normalizeThreadLoadModelSelection?:
      | ProviderAdapter.ProviderAdapterV2SessionRuntime["normalizeThreadLoadModelSelection"]
      | undefined;
  }): Effect.fn.Return<
    ProviderAdapter.ProviderAdapterV2SessionRuntime,
    ProviderAdapter.ProviderAdapterV2Error
  > {
    const {
      driver,
      instanceId,
      runtimeDriver,
      openInput,
      idAllocator,
      events,
      emit,
      initialSessionEntity,
      sessionEntityRef,
      outerScope,
    } = input;
    const state: BridgeMutableState = {
      fallbackAppThreadId: openInput.threadId,
      fallbackSessionId: openInput.providerSessionId,
      activeThread: null,
      activeTurn: null,
      sessionEntity: initialSessionEntity,
      sessionEntityRef,
      pendingRequests: new Map(),
      currentRuntime: null,
    };
    const openUnderlying = Effect.fn("LegacyBridge.openUnderlying")(function* (
      threadId: ThreadId,
      resumeNativeId?: string,
    ): Effect.fn.Return<AgentRuntimeSession, ProviderAdapter.ProviderAdapterOpenSessionError> {
      const replacing = state.currentRuntime !== null;
      if (state.currentRuntime !== null) {
        yield* Fiber.interrupt(state.currentRuntime.forwarder).pipe(Effect.ignore);
        yield* Scope.close(state.currentRuntime.scope, Exit.void).pipe(Effect.ignore);
        state.currentRuntime = null;
      }
      if (replacing) {
        const ts = yield* DateTime.now;
        yield* publishSessionStatus(driver, state, emit, (cur) => ({
          ...cur,
          extensionStatuses: [],
          status: "ready",
          updatedAt: ts,
        }));
      }
      const childScope = yield* Scope.fork(outerScope, "sequential");
      const session = yield* runtimeDriver
        .openSession({
          sessionId: openInput.providerSessionId,
          threadId,
          instanceId,
          environmentId: EnvironmentId.make("local"),
          cwd: openInput.runtimePolicy.cwd?.trim() || ".",
          modelSelection: openInput.modelSelection,
          runtimeMode: openInput.runtimePolicy.runtimeMode,
          interactionMode: openInput.runtimePolicy.interactionMode,
          ...(resumeNativeId ? { resumeNativeSessionId: resumeNativeId } : {}),
          ...(openInput.execution
            ? {
                projectId: openInput.execution.projectId,
                executionIdentity: openInput.execution.identity,
                toolCeiling: { allowedToolIds: openInput.execution.allowedToolIds },
                allowedSkills: openInput.execution.skills,
              }
            : {}),
          ...(openInput.maintenanceOperationId
            ? { maintenanceOperationId: openInput.maintenanceOperationId }
            : {}),
          ...(openInput.promptSuggestions
            ? { promptSuggestions: openInput.promptSuggestions }
            : {}),
        })
        .pipe(
          Effect.provideService(Scope.Scope, childScope),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver,
                providerSessionId: openInput.providerSessionId,
                cause,
              }),
          ),
        );
      const forwarder = yield* Stream.runForEach(session.events, (ev) =>
        translateRuntimeEvent({ driver, idAllocator, event: ev, state, emit }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (ev.type === "turn.settled") state.activeTurn = null;
            }),
          ),
        ),
      ).pipe(
        Effect.catchCause((cause) =>
          DateTime.now.pipe(
            Effect.flatMap((ts) =>
              publishSessionStatus(driver, state, emit, (c) => ({
                ...c,
                extensionStatuses: [],
                status: "error",
                updatedAt: ts,
              })),
            ),
            Effect.andThen(Queue.failCause(events, cause as never)),
          ),
        ),
        Effect.asVoid,
        Effect.forkIn(childScope),
      );
      state.currentRuntime = { session, scope: childScope, forwarder };
      return session;
    });
    yield* openUnderlying(openInput.threadId, openInput.initialNativeThreadId);
    yield* Scope.addFinalizer(
      outerScope,
      DateTime.now.pipe(
        Effect.flatMap((ts) =>
          publishSessionStatus(driver, state, emit, (c) => ({
            ...c,
            extensionStatuses: [],
            status: "stopped",
            updatedAt: ts,
          })),
        ),
        Effect.ignore,
      ),
    );
    return {
      instanceId,
      driver,
      providerSessionId: openInput.providerSessionId,
      get providerSession() {
        return state.sessionEntity;
      },
      canResumeAfterRestart: true,
      backgroundTasksEndWithProcess: true,
      events: Stream.fromQueue(events),
      getModelContextWindow: (selection) =>
        state.currentRuntime?.session.getModelContextWindow?.(selection) ??
        input.getModelContextWindow?.(selection),
      ...(input.normalizeThreadLoadModelSelection
        ? { normalizeThreadLoadModelSelection: input.normalizeThreadLoadModelSelection }
        : {}),
      ...makeBridgeThreadOps({
        driver,
        instanceId,
        openInput,
        idAllocator,
        emit,
        state,
        openUnderlying,
      }),
      ...makeBridgeTurnOps({ driver, openInput, idAllocator, emit, state }),
      readThreadSnapshot: (r) =>
        state.currentRuntime!.session.readTranscript().pipe(
          Effect.map((tr) => ({
            providerThread: r.providerThread,
            providerTurns: [],
            messages: [],
            runtimeRequests: [],
            providerPayload: tr,
          })),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                driver,
                providerThreadId: r.providerThread.id,
                cause,
              }),
          ),
        ),
      rollbackThread: (r) => {
        const entryId =
          r.target.type === "provider_turn"
            ? (r.target.providerTurn.nativeTurnRef?.nativeId ?? undefined)
            : undefined;
        return state.currentRuntime!.session.forkSession(entryId ? { entryId } : {}).pipe(
          Effect.map((f) => ({
            providerThread: {
              ...r.providerThread,
              nativeThreadRef: { driver, nativeId: f.sessionId, strength: "strong" as const },
            },
            providerTurns: [],
            messages: [],
            runtimeRequests: [],
          })),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterRollbackThreadError({
                driver,
                providerThreadId: r.providerThread.id,
                cause,
              }),
          ),
        );
      },
      applyModelSelection: (s) =>
        state.currentRuntime!.session.setModel({ modelSelection: s.modelSelection }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterProtocolError({
                driver,
                detail: String(cause),
                cause,
              }),
          ),
          Effect.asVoid,
        ),
    };
  },
);

export const makeLegacyProviderAdapterBridge = (input: {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly runtimeDriver: AgentRuntimeDriver;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly capabilities?: Partial<OrchestrationV2ProviderCapabilities>;
  readonly getModelContextWindow?: ProviderAdapter.ProviderAdapterV2SessionRuntime["getModelContextWindow"];
  readonly normalizeThreadLoadModelSelection?: ProviderAdapter.ProviderAdapterV2SessionRuntime["normalizeThreadLoadModelSelection"];
}): ProviderAdapter.ProviderAdapterV2["Service"] => {
  const capabilities: OrchestrationV2ProviderCapabilities = {
    ...DEFAULT_CAPABILITIES,
    ...input.capabilities,
  };
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
    openSession: Effect.fn("LegacyBridge.openSession")(function* (openInput) {
      const outerScope = yield* Effect.scope;
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterV2Event,
        ProviderAdapter.ProviderAdapterV2Error
      >();
      const emit: EmitEvent = (ev) => Queue.offer(events, ev).pipe(Effect.asVoid);
      const now = yield* DateTime.now;
      const initial: OrchestrationV2ProviderSession = {
        id: openInput.providerSessionId,
        driver: input.driver,
        providerInstanceId: input.instanceId,
        status: "ready",
        cwd: openInput.runtimePolicy.cwd?.trim() || ".",
        model: openInput.modelSelection.model,
        capabilities,
        extensionStatuses: [],
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const sessionEntityRef = yield* Ref.make(initial);
      yield* Effect.addFinalizer(() => Queue.shutdown(events).pipe(Effect.ignore));
      return yield* createBridgeSessionRuntime({
        driver: input.driver,
        instanceId: input.instanceId,
        runtimeDriver: input.runtimeDriver,
        openInput,
        idAllocator: input.idAllocator,
        events,
        emit,
        initialSessionEntity: initial,
        sessionEntityRef,
        outerScope,
        getModelContextWindow: input.getModelContextWindow,
        normalizeThreadLoadModelSelection: input.normalizeThreadLoadModelSelection,
      });
    }),
  };
};
