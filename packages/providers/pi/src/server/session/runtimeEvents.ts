import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { TurnTokenUsage } from "@exodus/contracts/execution";
import {
  AgentRuntimeSessionError,
  AgentRuntimeUnavailableError,
  type AgentRuntimeError,
  type AgentRuntimeEvent,
  type AgentRuntimeOpenSessionInput,
  type ExecutionPermitBarrier,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import {
  piCompactionCompletion,
  observeIdleCompactionEvent,
  PI_COMPACTING_PROMPT_REJECTION,
  readPiContextUsage,
  type PiIdleCompactionTracker,
} from "../execution/compaction.ts";
import { notePiFileToolPhase, notePiFileWriterAttemptSettled } from "../execution/fileToolPhase.ts";
import type { PiSelectionState } from "../execution/modelSelection.ts";
import type { PiCompactionPromptQueue, PiPromptSend } from "../execution/promptLifecycle.ts";
import type { PiSteerAcknowledgement, PiSteerQueue } from "../execution/steerQueue.ts";
import { contentText, piCommandOutputDelta, piToolOutput } from "../execution/toolOutput.ts";
import { settledPiMessageUsage, settledPiTurnUsage } from "../execution/usage.ts";
import {
  buildPiExtensionInteractionRequest,
  formatPiExtensionError,
  isPiExtensionUiPromptMethod,
  matchPiCustomAnswerFollowUpPrefix,
  parsePiExtensionNotify,
  parsePiExtensionStatusUpdate,
  piExtensionUiResponseRecord,
  type PiBuiltUiInteraction,
} from "../protocol/extensionUi.ts";
import {
  piRecordField as recordField,
  piRecordString as recordString,
  type PiRpcConnection,
  type PiRpcRecord,
} from "../protocol/rpc.ts";
import {
  capturePiTurnTreeRefs,
  type PiForkBoundary,
  type PiSessionTreeCursor,
} from "./sessionTree.ts";

export const PI_DRIVER = ProviderDriverKind.make("pi");
export const PI_REQUEST_TIMEOUT_MS = 15_000;
export const isSessionError = Schema.is(AgentRuntimeSessionError);
export const isUnavailableError = Schema.is(AgentRuntimeUnavailableError);

export type SteerReply = Deferred.Deferred<PiSteerAcknowledgement, AgentRuntimeSessionError>;

export interface PendingPromptSend extends PiPromptSend {
  readonly id: string;
  readonly steerReply?: SteerReply;
  readonly afterManualCompaction?: boolean;
}

export interface ActiveTurnState {
  readonly turnId: string;
  readonly cwd: string;
  readonly startedAt: DateTime.Utc;
  readonly promptMayBeCommandOnly: boolean;
  readonly toolArgs: Map<string, unknown>;
  readonly toolNames: Map<string, string>;
  readonly commandOutputBytes: Map<string, number>;
  readonly contentBlocks: Map<number, { readonly kind: "text" | "reasoning"; text: string }>;
  readonly steerAssemblyIds: Array<string>;
  readonly customFollowUpPrefixes: Map<
    string,
    { readonly requestId: string; readonly value: string }
  >;
  deliveryId?: string | undefined;
  summaryUsage?: TurnTokenUsage | null;
  lastAssistantUsage?: TurnTokenUsage | null;
  latestCompactionAfterTokens: number | null;
  lastStopReason?: string | undefined;
  lastAssistantError?: string | undefined;
  errorMessage?: string | undefined;
  assistantText?: string | undefined;
  abortRequested: boolean;
  sawAgentActivity: boolean;
  manualCompaction?: "pending" | "reported";
  activeCompaction: { readonly reason: "manual" | "threshold" | "overflow" } | null;
  settled: boolean;
}

export interface PiRuntimeSessionCtx {
  readonly openInput: AgentRuntimeOpenSessionInput;
  readonly host: ProviderHost.ProviderHost["Service"];
  readonly connection: PiRpcConnection;
  readonly events: Queue.Queue<AgentRuntimeEvent, AgentRuntimeError>;
  readonly permit: ExecutionPermitBarrier | undefined;
  readonly fileSystem: FileSystem.FileSystem;
  readonly selectionState: PiSelectionState;
  readonly compactionPrompts: PiCompactionPromptQueue;
  readonly steerQueue: PiSteerQueue;
  readonly pendingPrompts: Array<PendingPromptSend>;
  readonly pendingInteractions: Map<string, PiBuiltUiInteraction>;
  readonly treeCursor: { current: PiSessionTreeCursor };
  readonly forkSessionIntoCwd: (
    sourceFile: string,
    boundary: PiForkBoundary,
    providerThreadCreatedAt: DateTime.Utc,
    strictNativeFork?: boolean,
  ) => Effect.Effect<string, AgentRuntimeSessionError>;
  activeTurn: ActiveTurnState | null;
  idleMaintenance: PiIdleCompactionTracker | null;
  nativeSessionId: string | null;
  nativeSessionFile: string | null;
  activeModelSlug: string;
  notifySeq: number;
  promptSeq: number;
}

export const piSessionErr = (
  operation: AgentRuntimeSessionError["operation"],
  detail: string,
  cause?: unknown,
) =>
  new AgentRuntimeSessionError({
    driver: PI_DRIVER,
    operation,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

export const emitEvent = (
  ctx: PiRuntimeSessionCtx,
  event: AgentRuntimeEvent,
): Effect.Effect<void> => Queue.offer(ctx.events, event).pipe(Effect.asVoid);

export const sendPiPrompt = Effect.fnUntraced(function* (
  ctx: PiRuntimeSessionCtx,
  prompt: Omit<PendingPromptSend, "id">,
) {
  const id = `exodus-prompt-${++ctx.promptSeq}`;
  const wireRecord: PiRpcRecord = { ...prompt.record, id };
  const sent = { ...prompt, id, record: wireRecord };
  ctx.pendingPrompts.push(sent);
  yield* ctx.connection.send(wireRecord).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        const idx = ctx.pendingPrompts.indexOf(sent);
        if (idx >= 0) ctx.pendingPrompts.splice(idx, 1);
      }),
    ),
  );
});

const takePendingPrompt = (
  ctx: PiRuntimeSessionCtx,
  responseId: string | undefined,
): PendingPromptSend | undefined => {
  if (responseId === undefined) return;
  const idx = ctx.pendingPrompts.findIndex((pending) => pending.id === responseId);
  return idx < 0 ? undefined : ctx.pendingPrompts.splice(idx, 1)[0];
};

const finishTurnPermits = Effect.fn("PiRuntime.finishTurnPermits")(function* (
  ctx: PiRuntimeSessionCtx,
  turn: ActiveTurnState,
) {
  if (ctx.permit === undefined) return;
  const deliveryId = turn.deliveryId;
  turn.deliveryId = undefined;
  if (deliveryId === undefined) return;
  yield* ctx.permit.finishContext(deliveryId).pipe(Effect.ignore);
  while (turn.steerAssemblyIds.length > 0) {
    const steerId = turn.steerAssemblyIds.shift();
    if (steerId !== undefined && ctx.permit.finishSteerContext !== undefined) {
      yield* ctx.permit.finishSteerContext(deliveryId, steerId).pipe(Effect.ignore);
    }
  }
});

const isConnectionIdle = (ctx: PiRuntimeSessionCtx) =>
  ctx.connection.request({ type: "get_state" }, PI_REQUEST_TIMEOUT_MS).pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.map(
      (state) =>
        recordField(state, "isStreaming") !== true &&
        recordField(state, "isCompacting") !== true &&
        Number(recordField(state, "pendingMessageCount") ?? 0) === 0,
    ),
  );

const reportCompaction = Effect.fn("PiRuntime.reportCompaction")(function* (
  ctx: PiRuntimeSessionCtx,
  turn: ActiveTurnState | null,
  record: PiRpcRecord,
  now: DateTime.Utc,
) {
  if (turn?.manualCompaction === "reported") return;
  const reason =
    (recordString(record, "reason") as "manual" | "threshold" | "overflow" | undefined) ??
    turn?.activeCompaction?.reason ??
    "manual";
  const event = piCompactionCompletion(record, reason, now, turn?.turnId);
  if (turn) {
    turn.activeCompaction = null;
    turn.latestCompactionAfterTokens = event.tokensAfter ?? null;
    if (turn.manualCompaction === "pending") {
      turn.manualCompaction = "reported";
      if (event.aborted) turn.lastStopReason = "aborted";
      else if (event.errorMessage) turn.errorMessage = event.errorMessage;
      else turn.summaryUsage = settledPiMessageUsage(recordField(record, "result")) ?? null;
    }
  }
  yield* emitEvent(ctx, event);
  for (const held of ctx.compactionPrompts.end(turn?.abortRequested ? turn.turnId : undefined)) {
    const afterManualCompaction =
      turn?.manualCompaction === "reported" && held.turnId === turn.turnId;
    // A terminal rejection must not launch an unowned prompt on the same session.
    if (afterManualCompaction && (event.aborted || event.errorMessage)) continue;
    const sent = yield* sendPiPrompt(ctx, { ...held, afterManualCompaction }).pipe(
      Effect.isSuccess,
    );
    if (!sent && afterManualCompaction) turn.errorMessage = "Pi failed to send the held steer.";
  }
});

export const settleActiveTurn = Effect.fn("PiRuntime.settleActiveTurn")(function* (
  ctx: PiRuntimeSessionCtx,
  turn: ActiveTurnState,
  now: DateTime.Utc,
) {
  if (turn.settled) return;
  if (turn.manualCompaction === "pending") {
    yield* reportCompaction(
      ctx,
      turn,
      { aborted: turn.abortRequested, errorMessage: turn.errorMessage },
      now,
    );
  }
  turn.settled = true;
  ctx.activeTurn = null;
  const runId = ctx.openInput.executionIdentity?.runId ?? turn.turnId;
  yield* notePiFileWriterAttemptSettled({
    threadId: ctx.openInput.threadId,
    runId,
    attemptId: turn.turnId,
  });
  const treeRefs = yield* capturePiTurnTreeRefs(ctx.treeCursor.current, (since) =>
    ctx.connection.request(
      since === null ? { type: "get_entries" } : { type: "get_entries", since },
      PI_REQUEST_TIMEOUT_MS,
    ),
  ).pipe(Effect.orElseSucceed(() => undefined));
  if (treeRefs) ctx.treeCursor.current = treeRefs.cursor;
  const nativeEntryId = treeRefs?.refs?.nativeTurnRef?.nativeId;
  const retainedEntryIds = treeRefs?.refs?.retainedNativeTurnIds;
  const contextUsage =
    turn.errorMessage === "Pi connection closed unexpectedly"
      ? undefined
      : yield* readPiContextUsage(
          (rec, timeoutMs) => ctx.connection.request(rec, timeoutMs),
          turn.latestCompactionAfterTokens,
          turn.startedAt,
          ctx.openInput.executionIdentity !== undefined,
        );
  yield* finishTurnPermits(ctx, turn);
  for (const [id] of ctx.pendingInteractions) {
    ctx.pendingInteractions.delete(id);
    yield* emitEvent(ctx, {
      type: "interaction.resolved",
      requestId: id,
      turnId: turn.turnId,
      timestamp: now,
      origin: "runtime",
      status: "cancelled",
    });
  }
  // Pi can retry several assistant attempts within one turn, or abort during backoff.
  const tokenUsage = settledPiTurnUsage(turn.summaryUsage, turn.lastAssistantUsage);
  const stopReason = turn.abortRequested ? "aborted" : turn.lastStopReason;
  const errorMessage =
    turn.errorMessage ??
    (stopReason === "error" ? (turn.lastAssistantError ?? "Pi assistant error.") : undefined);
  const outcome =
    errorMessage !== undefined
      ? ("failed" as const)
      : stopReason === "aborted"
        ? ("interrupted" as const)
        : ("completed" as const);
  yield* emitEvent(ctx, {
    type: "turn.settled",
    turnId: turn.turnId,
    timestamp: now,
    outcome,
    ...(ctx.nativeSessionFile ? { nativeSessionId: ctx.nativeSessionFile } : {}),
    ...(nativeEntryId ? { nativeEntryId } : {}),
    ...(retainedEntryIds ? { retainedEntryIds } : {}),
    ...(turn.assistantText ? { assistantText: turn.assistantText } : {}),
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(contextUsage ? { contextUsage } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    activeModel: ctx.activeModelSlug,
  });
});

const handleCompactResponse = Effect.fn("PiRuntime.handleCompactResponse")(function* (
  ctx: PiRuntimeSessionCtx,
  record: PiRpcRecord,
  now: DateTime.Utc,
) {
  const turn = ctx.activeTurn;
  // Explicit compaction uses send(), not request(). A late reply to an idle-maintenance
  // request carries its own id and must never settle an unrelated interactive turn.
  if (!turn?.manualCompaction || turn.settled || record["id"] !== undefined) return;
  if (turn.manualCompaction === "pending") {
    yield* reportCompaction(
      ctx,
      turn,
      {
        aborted: turn.abortRequested,
        ...(record["success"] === true
          ? { result: record["data"] }
          : { errorMessage: recordString(record, "error") ?? "Pi compact failed." }),
      },
      now,
    );
  }
  // A held steer can now own the remaining native turn. Its agent_end, not the
  // compact reply that released it, must settle the registered context.
  delete turn.manualCompaction;
  if (
    record["success"] !== true ||
    turn.errorMessage ||
    turn.lastStopReason === "aborted" ||
    (ctx.pendingPrompts.length === 0 && (yield* isConnectionIdle(ctx)))
  ) {
    yield* settleActiveTurn(ctx, turn, now);
  }
});

const handlePromptOrCompactResponse = Effect.fn("PiRuntime.handleRpcResponse")(function* (
  ctx: PiRuntimeSessionCtx,
  record: PiRpcRecord,
  now: DateTime.Utc,
) {
  const cmd = recordString(record, "command");
  if (cmd === "clear_queue") {
    yield* (
      ctx.steerQueue.acceptClearReply(record, () => ctx.pendingPrompts.length > 0) ?? Effect.void
    );
    return;
  }
  if (cmd === "compact") return yield* handleCompactResponse(ctx, record, now);
  if (cmd !== "prompt") return;
  const sent = takePendingPrompt(ctx, recordString(record, "id"));
  if (!sent) return;
  const turn = sent.turnId === ctx.activeTurn?.turnId ? ctx.activeTurn : null;
  if (record["success"] === false) {
    const err = recordString(record, "error") ?? "Pi rejected prompt.";
    if (ctx.compactionPrompts.compacting && err.includes(PI_COMPACTING_PROMPT_REJECTION)) {
      const { steerReply, ...held } = sent;
      ctx.compactionPrompts.holdRejected(held);
      // A held steer can wait for interactive compaction; the caller has no native ACK yet.
      if (steerReply) yield* Deferred.succeed(steerReply, "unknown");
      return;
    }
    if (sent.steerReply) {
      yield* Deferred.fail(sent.steerReply, piSessionErr("steer", "Pi rejected the steer", err));
    }
    if (!turn) return;
    if (sent.kind === "steer" && (!sent.afterManualCompaction || turn.sawAgentActivity)) return;
    turn.errorMessage = err;
    if (sent.kind === "turn_start") return yield* settleActiveTurn(ctx, turn, now);
  } else if (sent.kind === "steer") {
    const status = turn
      ? ctx.steerQueue.acknowledgeDisposition(sent.messageId, sent.record, record)
      : "unknown";
    if (status === "queued" && sent.messageId !== undefined) {
      const q = ctx.steerQueue.snapshot();
      yield* emitEvent(ctx, {
        type: "steer.updated",
        turnId: sent.turnId,
        timestamp: now,
        status: "queued",
        messageId: sent.messageId,
        steering: q.steering,
        followUp: q.followUp,
      });
    }
    if (sent.steerReply) yield* Deferred.succeed(sent.steerReply, status);
    // A released extension command can finish during preflight without an agent_end.
    if (!sent.afterManualCompaction || status !== "handled") return;
  }
  const disposition = recordString(record["data"], "disposition");
  if (
    turn &&
    !turn.settled &&
    turn.activeCompaction === null &&
    ctx.pendingPrompts.length === 0 &&
    turn.manualCompaction === undefined &&
    !ctx.compactionPrompts.compacting &&
    (disposition === "handled" || (turn.promptMayBeCommandOnly && !turn.sawAgentActivity)) &&
    (yield* isConnectionIdle(ctx))
  ) {
    yield* settleActiveTurn(ctx, turn, now);
  }
});

const handleMessageStreamEvent = Effect.fn("PiRuntime.handleMessageStreamEvent")(function* (
  ctx: PiRuntimeSessionCtx,
  record: PiRpcRecord,
  turn: ActiveTurnState,
  now: DateTime.Utc,
) {
  const type = recordString(record, "type");
  if (type === "message_start") {
    const msg = recordField(record, "message");
    if (recordString(msg, "role") === "user") {
      const consumedId = ctx.steerQueue.consume(msg);
      if (consumedId) {
        const q = ctx.steerQueue.snapshot();
        yield* emitEvent(ctx, {
          type: "steer.updated",
          turnId: turn.turnId,
          timestamp: now,
          status: "consumed",
          messageId: consumedId,
          steering: q.steering,
          followUp: q.followUp,
        });
      }
    }
    return;
  }
  if (type === "message_update") {
    const ev = recordField(record, "assistantMessageEvent");
    const kind = recordString(ev, "type");
    const index =
      typeof ev === "object" &&
      ev !== null &&
      typeof (ev as Record<string, unknown>)["contentIndex"] === "number"
        ? ((ev as Record<string, unknown>)["contentIndex"] as number)
        : 0;
    if (kind === "text_delta" || kind === "thinking_delta") {
      const delta = recordString(ev, "delta") ?? "";
      const blockKind = kind === "text_delta" ? "text" : "reasoning";
      const prev = turn.contentBlocks.get(index) ?? { kind: blockKind, text: "" };
      turn.contentBlocks.set(index, { kind: blockKind, text: prev.text + delta });
      yield* emitEvent(ctx, {
        type: "content.delta",
        turnId: turn.turnId,
        timestamp: now,
        contentIndex: index,
        kind: blockKind,
        delta,
      });
    } else if (kind === "text_end" || kind === "thinking_end") {
      const blockKind = kind === "text_end" ? "text" : "reasoning";
      const full = recordString(ev, "content") ?? turn.contentBlocks.get(index)?.text ?? "";
      if (blockKind === "text") turn.assistantText = full;
      yield* emitEvent(ctx, {
        type: "content.completed",
        turnId: turn.turnId,
        timestamp: now,
        contentIndex: index,
        kind: blockKind,
        text: full,
      });
    }
    return;
  }
  if (type === "message_end") {
    const msg = recordField(record, "message");
    if (recordString(msg, "role") !== "assistant") return;
    turn.lastStopReason = recordString(msg, "stopReason");
    turn.lastAssistantError = recordString(msg, "errorMessage");
    const usage = settledPiMessageUsage(msg, ctx.selectionState.contextWindow);
    if (usage) turn.lastAssistantUsage = usage;
    else turn.lastAssistantUsage ??= null;
    const text = contentText(recordField(msg, "content"));
    if (text) turn.assistantText = text;
  }
});

const handleToolEvent = Effect.fn("PiRuntime.handleToolEvent")(function* (
  ctx: PiRuntimeSessionCtx,
  record: PiRpcRecord,
  turn: ActiveTurnState,
  now: DateTime.Utc,
) {
  const type = recordString(record, "type");
  const toolCallId = recordString(record, "toolCallId");
  if (!toolCallId) return;
  const toolName = recordString(record, "toolName") ?? turn.toolNames.get(toolCallId) ?? "tool";
  const parentToolCallId = recordString(record, "parentToolCallId");
  const runId = ctx.openInput.executionIdentity?.runId ?? turn.turnId;
  if (type === "tool_execution_start") {
    const args = recordField(record, "args");
    turn.toolNames.set(toolCallId, toolName);
    turn.toolArgs.set(toolCallId, args);
    turn.commandOutputBytes.set(toolCallId, 0);
    yield* notePiFileToolPhase({
      phase: "start",
      toolCallId,
      toolName,
      args,
      cwd: turn.cwd,
      projectId: ctx.openInput.projectId ?? "",
      threadId: ctx.openInput.threadId,
      runId,
      attemptId: turn.turnId,
    });
    yield* emitEvent(ctx, {
      type: "tool.started",
      turnId: turn.turnId,
      timestamp: now,
      toolCallId,
      toolName,
      ...(parentToolCallId ? { parentToolCallId } : {}),
      args,
    });
    return;
  }
  if (type === "tool_execution_update") {
    const partial = recordField(record, "partialResult");
    if (toolName === "bash" || toolName === "powershell") {
      const prev = turn.commandOutputBytes.get(toolCallId) ?? 0;
      const delta = piCommandOutputDelta(partial, prev);
      turn.commandOutputBytes.set(toolCallId, delta.totalBytes);
      if (delta.chunk !== null) {
        yield* emitEvent(ctx, {
          type: "tool.delta",
          turnId: turn.turnId,
          timestamp: now,
          toolCallId,
          toolName,
          ...(parentToolCallId ? { parentToolCallId } : {}),
          delta: delta.chunk,
          totalBytes: delta.totalBytes,
        });
      }
    }
    return;
  }
  if (type === "tool_execution_end") {
    const result = recordField(record, "result");
    const isError = record["isError"] === true;
    const args = turn.toolArgs.get(toolCallId);
    yield* notePiFileToolPhase({
      phase: "end",
      succeeded: !isError,
      toolCallId,
      toolName,
      args,
      cwd: turn.cwd,
      projectId: ctx.openInput.projectId ?? "",
      threadId: ctx.openInput.threadId,
      runId,
      attemptId: turn.turnId,
    });
    const output = piToolOutput(result, toolName);
    yield* emitEvent(ctx, {
      type: "tool.completed",
      turnId: turn.turnId,
      timestamp: now,
      toolCallId,
      toolName,
      ...(parentToolCallId ? { parentToolCallId } : {}),
      isError,
      ...(typeof output === "string"
        ? { outputText: output }
        : output !== undefined
          ? { structuredOutput: output }
          : {}),
      ...(recordField(result, "details") !== undefined
        ? { details: recordField(result, "details") }
        : {}),
    });
  }
});

const handleExtensionUiRecord = Effect.fn("PiRuntime.handleExtensionUi")(function* (
  ctx: PiRuntimeSessionCtx,
  record: PiRpcRecord,
  now: DateTime.Utc,
) {
  const method = recordString(record, "method");
  if (!method) return;
  const turn = ctx.activeTurn;
  if (method === "notify") {
    const notify = parsePiExtensionNotify(record);
    if (notify) {
      yield* emitEvent(ctx, {
        type: "interaction.requested",
        requestId: `notify:${DateTime.toEpochMillis(now)}:${++ctx.notifySeq}`,
        ...(turn ? { turnId: turn.turnId } : {}),
        timestamp: now,
        kind: "status_notice",
        title: notify.level,
        message: notify.message,
        severity: notify.level,
        requiresResponse: false,
      });
    }
    return;
  }
  if (method === "setStatus") {
    const status = parsePiExtensionStatusUpdate(record);
    if (status) {
      yield* emitEvent(ctx, {
        type: "interaction.requested",
        requestId: `status:${status.key}`,
        ...(turn ? { turnId: turn.turnId } : {}),
        timestamp: now,
        kind: "status_notice",
        title: status.key,
        statusKey: status.key,
        statusText: status.text,
        requiresResponse: false,
      });
    }
    return;
  }
  const id = recordString(record, "id");
  if (!id || !isPiExtensionUiPromptMethod(method)) return;
  if (turn) {
    const matchedPrefix = matchPiCustomAnswerFollowUpPrefix(
      method,
      record,
      turn.customFollowUpPrefixes.keys(),
    );
    if (matchedPrefix !== undefined) {
      const route = turn.customFollowUpPrefixes.get(matchedPrefix)!;
      turn.customFollowUpPrefixes.delete(matchedPrefix);
      yield* ctx.connection
        .send(piExtensionUiResponseRecord(id, { value: route.value }))
        .pipe(Effect.ignore);
      return;
    }
  }
  const built = buildPiExtensionInteractionRequest({
    method,
    nativeRequestId: id,
    event: record,
    approvalKey: id,
    turnId: turn?.turnId,
    createdAt: now,
    toolArgs: turn?.toolArgs,
  });
  ctx.pendingInteractions.set(id, built);
  yield* emitEvent(ctx, built.event);
});

const handleCompactionOrRetryRecord = Effect.fn("PiRuntime.handleCompactionOrRetry")(function* (
  ctx: PiRuntimeSessionCtx,
  record: PiRpcRecord,
  turn: ActiveTurnState | null,
  now: DateTime.Utc,
) {
  const type = recordString(record, "type");
  if (turn === null && observeIdleCompactionEvent(ctx.idleMaintenance, record)) return;
  if (type === "compaction_start") {
    ctx.compactionPrompts.start();
    const reason =
      (recordString(record, "reason") as "manual" | "threshold" | "overflow" | undefined) ??
      "manual";
    if (turn) turn.activeCompaction = { reason };
    yield* emitEvent(ctx, {
      type: "compaction.started",
      ...(turn ? { turnId: turn.turnId } : {}),
      timestamp: now,
      reason,
    });
    return;
  }
  if (type === "compaction_end") {
    yield* reportCompaction(ctx, turn, record, now);
    if (
      turn &&
      !turn.sawAgentActivity &&
      ctx.pendingPrompts.length === 0 &&
      turn.manualCompaction === undefined &&
      !turn.settled &&
      (yield* isConnectionIdle(ctx))
    ) {
      yield* settleActiveTurn(ctx, turn, now);
    }
    return;
  }
  if (type === "auto_retry_start") {
    yield* emitEvent(ctx, {
      type: "retry.updated",
      ...(turn ? { turnId: turn.turnId } : {}),
      timestamp: now,
      status: "scheduled",
      attempt: Number(record["attempt"] ?? 1),
      maxAttempts: Number(record["maxAttempts"] ?? 1),
      delayMs: Number(record["delayMs"] ?? 0),
      ...(recordString(record, "errorMessage")
        ? { errorMessage: recordString(record, "errorMessage") }
        : {}),
    });
  } else if (type === "auto_retry_end") {
    yield* emitEvent(ctx, {
      type: "retry.updated",
      ...(turn ? { turnId: turn.turnId } : {}),
      timestamp: now,
      status: record["success"] === true ? "succeeded" : "exhausted",
      attempt: Number(record["attempt"] ?? 1),
      ...(recordString(record, "finalError")
        ? { errorMessage: recordString(record, "finalError") }
        : {}),
    });
  }
});

export const dispatchRpcEvent = Effect.fn("PiRuntime.dispatchRpcEvent")(function* (
  ctx: PiRuntimeSessionCtx,
  record: PiRpcRecord,
) {
  const now = yield* DateTime.now;
  const type = recordString(record, "type");
  if (type === "response") return yield* handlePromptOrCompactResponse(ctx, record, now);
  if (type === "extension_ui_request") return yield* handleExtensionUiRecord(ctx, record, now);
  if (type === "extension_error") {
    const notice = formatPiExtensionError(record);
    yield* emitEvent(ctx, {
      type: "interaction.requested",
      requestId: `ext-err:${DateTime.toEpochMillis(now)}:${++ctx.notifySeq}`,
      ...(ctx.activeTurn ? { turnId: ctx.activeTurn.turnId } : {}),
      timestamp: now,
      kind: "status_notice",
      title: notice.extensionName,
      message: notice.message,
      severity: "error",
      requiresResponse: false,
    });
    return;
  }
  if (type === "session_switch") {
    const switchedFile = recordString(record, "sessionFile");
    if (switchedFile) ctx.nativeSessionFile = switchedFile;
    return;
  }
  if (type === "queue_update") {
    const q = ctx.steerQueue.observe(record);
    if (q)
      yield* emitEvent(ctx, {
        type: "steer.updated",
        ...(ctx.activeTurn ? { turnId: ctx.activeTurn.turnId } : {}),
        timestamp: now,
        status: "queued",
        steering: q.steering,
        followUp: q.followUp,
      });
    return;
  }
  const turn = ctx.activeTurn;
  if (
    type === "compaction_start" ||
    type === "compaction_end" ||
    type === "auto_retry_start" ||
    type === "auto_retry_end"
  ) {
    return yield* handleCompactionOrRetryRecord(ctx, record, turn, now);
  }
  if (type === "agent_start") {
    if (turn) turn.sawAgentActivity = true;
    yield* emitEvent(ctx, {
      type: "turn.started",
      turnId: turn?.turnId ?? "turn",
      timestamp: now,
      ...(ctx.nativeSessionFile ? { nativeSessionId: ctx.nativeSessionFile } : {}),
      activeModel: ctx.activeModelSlug,
    });
    return;
  }
  if ((type === "agent_end" && record["willRetry"] !== true) || type === "agent_settled") {
    if (turn && !turn.manualCompaction) yield* settleActiveTurn(ctx, turn, now);
    return;
  }
  if (!turn) return;
  if (type === "message_start" || type === "message_update" || type === "message_end") {
    return yield* handleMessageStreamEvent(ctx, record, turn, now);
  }
  if (
    type === "tool_execution_start" ||
    type === "tool_execution_update" ||
    type === "tool_execution_end"
  ) {
    return yield* handleToolEvent(ctx, record, turn, now);
  }
});
