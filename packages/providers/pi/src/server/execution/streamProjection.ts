import {
  ProviderDriverKind,
  type NodeId,
  type ProviderThreadId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderRef,
  OrchestrationV2ProviderTurn,
  OrchestrationV2ProviderTurnTokenUsage,
  TurnTokenUsage,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2Derive } from "@exodus/provider-core/server/IdAllocator";
import type { ProviderAdapterV2Event } from "@exodus/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
} from "../protocol/rpc.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");

export const STREAM_FLUSH_MS = 50;

export interface PiStreamItemState {
  readonly nativeItemId: string;
  readonly kind: "assistant_message" | "reasoning";
  text: string;
  completed: boolean;
  flushScheduled: boolean;
  published: boolean;
  readonly startedAt: DateTime.Utc;
}

export type PiMessageTokenUsage = Pick<
  OrchestrationV2ProviderTurnTokenUsage,
  "inputTokens" | "cachedInputTokens" | "outputTokens"
>;

type ReportedUsage = Pick<
  TurnTokenUsage,
  "inputTokens" | "outputTokens" | "cachedInputTokens" | "cacheCreationTokens" | "reasoningTokens"
>;

export function settledPiMessageUsage(message: unknown): ReportedUsage {
  const stop = recordString(message, "stopReason");
  // Pi constructs zero-filled usage for synthetic provider failures.
  if (stop === "error" || stop === "aborted") return {};
  const usage = recordField(message, "usage");
  const count = (key: string) => {
    const value = recordNumber(usage, key);
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  };
  const input = count("input");
  const outputTokens = count("output");
  const cachedInputTokens = count("cacheRead");
  const cacheCreationTokens = count("cacheWrite");
  const reasoningTokens = count("reasoning");
  // A completed message can retain Pi's initialized counters when its provider omits usage.
  // OpenAI-compatible responses add `reasoning` when an actual usage frame arrives, even at zero.
  if (
    input === 0 &&
    outputTokens === 0 &&
    cachedInputTokens === 0 &&
    cacheCreationTokens === 0 &&
    count("totalTokens") === 0 &&
    reasoningTokens === undefined
  )
    return {};
  return {
    inputTokens:
      input === undefined
        ? undefined
        : input + (cachedInputTokens ?? 0) + (cacheCreationTokens ?? 0),
    outputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    reasoningTokens,
  };
}

export function aggregatePiTurnUsage(
  messages: Iterable<ReportedUsage>,
  incomplete: boolean,
  hasSubagents: boolean,
): TurnTokenUsage | undefined {
  const totals: { -readonly [K in keyof ReportedUsage]: ReportedUsage[K] } = {};
  let partial = incomplete;
  for (const message of messages) {
    partial ||= message.inputTokens === undefined || message.outputTokens === undefined;
    for (const key of [
      "inputTokens",
      "outputTokens",
      "cachedInputTokens",
      "cacheCreationTokens",
      "reasoningTokens",
    ] as const) {
      const value = message[key];
      if (value !== undefined) totals[key] = (totals[key] ?? 0) + value;
    }
  }
  if (Object.keys(totals).length === 0) return undefined;
  const common = { ...totals, usageScope: "main_agent" as const, hasSubagents };
  if (partial || totals.inputTokens === undefined || totals.outputTokens === undefined) {
    return { ...common, usageStatus: "partial" };
  }
  return {
    ...common,
    usageStatus: "complete",
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
  };
}

export interface PiTurnProjectionTarget {
  readonly turnInput: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly rootNodeId: NodeId;
    readonly providerThread: { readonly id: ProviderThreadId };
  };
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly itemOrdinals: Map<string, number>;
  nextItemOrdinal: number;
}

export interface PiStreamTurnState extends PiTurnProjectionTarget {
  messageOrdinal: number;
  readonly streamItems: Map<string, PiStreamItemState>;
  lastLiveUsedTokens: number | null;
  lastMessageUsage: PiMessageTokenUsage | undefined;
}

export interface PiTurnProjectionContext {
  readonly derive: IdAllocatorV2Derive;
  readonly emit: (event: ProviderAdapterV2Event) => Effect.Effect<void>;
}

export interface PiStreamProjectionContext extends PiTurnProjectionContext {
  readonly scope: Scope.Scope;
}

export function providerRef(
  nativeId: string,
  strength: "strong" | "weak" = "strong",
): OrchestrationV2ProviderRef {
  return { driver: PI_DRIVER_KIND, nativeId, strength };
}

export function contentText(content: unknown): string {
  if (!Array.isArray(content)) {
    return typeof content === "string" ? content : "";
  }
  return content
    .map((block) => {
      if (recordField(block, "type") === "text") return recordString(block, "text") ?? "";
      return "";
    })
    .join("");
}

export function nonNegativeInteger(input: unknown, key: string): number | undefined {
  const value = recordNumber(input, key);
  return value === undefined ? undefined : Math.max(0, Math.trunc(value));
}

// Pi counts uncached input, cache reads and cache writes separately; input includes all three.
export function piMessageTokenUsage(usage: unknown): PiMessageTokenUsage {
  const uncachedInputTokens = nonNegativeInteger(usage, "input");
  const cachedInputTokens = nonNegativeInteger(usage, "cacheRead");
  const outputTokens = nonNegativeInteger(usage, "output");
  return {
    ...(uncachedInputTokens === undefined
      ? {}
      : {
          inputTokens:
            uncachedInputTokens +
            (cachedInputTokens ?? 0) +
            (nonNegativeInteger(usage, "cacheWrite") ?? 0),
        }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  };
}

export function tokenUsageFromStats(
  stats: unknown,
  fallbackUsedTokens: number | null,
  messageUsage: PiMessageTokenUsage | undefined,
  updatedAt: DateTime.Utc,
): OrchestrationV2ProviderTurnTokenUsage | undefined {
  const contextUsage = recordField(stats, "contextUsage");
  const maxTokens = nonNegativeInteger(contextUsage, "contextWindow");
  const usedTokens = nonNegativeInteger(contextUsage, "tokens") ?? fallbackUsedTokens ?? undefined;
  if (usedTokens === undefined || maxTokens === undefined || maxTokens === 0) return undefined;
  // Stats `tokens` are whole-session totals; the breakdown comes from the turn's last message.
  return { usedTokens, maxTokens, ...messageUsage, updatedAt: DateTime.formatIso(updatedAt) };
}

export function itemOrdinal(turn: PiTurnProjectionTarget, nativeItemId: string): number {
  const existing = turn.itemOrdinals.get(nativeItemId);
  if (existing !== undefined) return existing;
  const ordinal = turn.nextItemOrdinal++;
  turn.itemOrdinals.set(nativeItemId, ordinal);
  return ordinal;
}

export function baseItemFields(
  derive: IdAllocatorV2Derive,
  turn: PiTurnProjectionTarget,
  nativeItemId: string,
  startedAt: DateTime.Utc,
  updatedAt: DateTime.Utc,
  parentNativeItemId?: string,
) {
  return {
    id: derive.turnItemFromProviderItem({
      driver: PI_DRIVER_KIND,
      nativeItemId,
    }),
    threadId: turn.turnInput.threadId,
    runId: turn.turnInput.runId,
    nodeId: derive.nodeFromProviderItem({
      driver: PI_DRIVER_KIND,
      nativeItemId,
    }),
    providerThreadId: turn.turnInput.providerThread.id,
    providerTurnId: turn.providerTurn.id,
    nativeItemRef: providerRef(nativeItemId),
    parentItemId:
      parentNativeItemId === undefined
        ? null
        : derive.turnItemFromProviderItem({
            driver: PI_DRIVER_KIND,
            nativeItemId: parentNativeItemId,
          }),
    ordinal: itemOrdinal(turn, nativeItemId),
    startedAt,
    updatedAt,
  };
}

export function emitItemNode(
  ctx: PiTurnProjectionContext,
  turn: PiTurnProjectionTarget,
  nativeItemId: string,
  kind: OrchestrationV2ExecutionNode["kind"],
  status: OrchestrationV2ExecutionNode["status"],
  startedAt: DateTime.Utc,
  completedAt: DateTime.Utc | null,
  parentNativeItemId?: string,
): Effect.Effect<void> {
  return ctx.emit({
    type: "node.updated",
    driver: PI_DRIVER_KIND,
    node: {
      id: ctx.derive.nodeFromProviderItem({
        driver: PI_DRIVER_KIND,
        nativeItemId,
      }),
      threadId: turn.turnInput.threadId,
      runId: turn.turnInput.runId,
      parentNodeId:
        parentNativeItemId === undefined
          ? turn.turnInput.rootNodeId
          : ctx.derive.nodeFromProviderItem({
              driver: PI_DRIVER_KIND,
              nativeItemId: parentNativeItemId,
            }),
      rootNodeId: turn.turnInput.rootNodeId,
      kind,
      status,
      countsForRun: false,
      providerThreadId: turn.turnInput.providerThread.id,
      providerTurnId: turn.providerTurn.id,
      nativeItemRef: providerRef(nativeItemId),
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt,
      completedAt,
    },
  });
}

/**
 * Pi attaches the current message's cumulative usage to every streaming update (0.84.2+).
 */
export const reportLiveUsage =
  /* Provider events include streaming deltas; avoid a span for each update. */
  Effect.fnUntraced(function* (
    ctx: PiTurnProjectionContext,
    turn: PiStreamTurnState,
    usage: unknown,
    contextWindow: number | null,
  ) {
    const usedTokens = nonNegativeInteger(usage, "totalTokens");
    if (usedTokens !== undefined && usedTokens > 0) {
      turn.lastMessageUsage = piMessageTokenUsage(usage);
    }
    if (
      usedTokens === undefined ||
      usedTokens === 0 ||
      usedTokens === turn.lastLiveUsedTokens ||
      contextWindow === null ||
      contextWindow === 0
    ) {
      return;
    }
    turn.lastLiveUsedTokens = usedTokens;
    const updatedAt = yield* DateTime.now;
    yield* ctx.emit({
      type: "provider_turn.updated",
      driver: PI_DRIVER_KIND,
      threadId: turn.turnInput.threadId,
      providerTurn: {
        ...turn.providerTurn,
        tokenUsage: {
          usedTokens,
          maxTokens: contextWindow,
          ...turn.lastMessageUsage,
          updatedAt: DateTime.formatIso(updatedAt),
        },
      },
    });
  });

export function streamItemId(
  turn: Pick<PiStreamTurnState, "providerTurn" | "messageOrdinal">,
  contentIndex: number,
): string {
  return `${turn.providerTurn.id}:m${turn.messageOrdinal}:c${contentIndex}`;
}

const emitStreamItem =
  /* Provider events include streaming deltas; avoid a span for each update. */
  Effect.fnUntraced(function* (
    ctx: PiTurnProjectionContext,
    turn: PiStreamTurnState,
    item: PiStreamItemState,
    streaming: boolean,
  ) {
    item.published = true;
    const emittedAt = yield* DateTime.now;
    const base = baseItemFields(ctx.derive, turn, item.nativeItemId, item.startedAt, emittedAt);
    yield* emitItemNode(
      ctx,
      turn,
      item.nativeItemId,
      item.kind,
      streaming ? "running" : "completed",
      item.startedAt,
      streaming ? null : emittedAt,
    );
    if (item.kind === "assistant_message") {
      const messageId = ctx.derive.messageFromProviderItem({
        driver: PI_DRIVER_KIND,
        nativeItemId: item.nativeItemId,
      });
      yield* ctx.emit({
        type: "turn_item.updated",
        driver: PI_DRIVER_KIND,
        turnItem: {
          ...base,
          status: streaming ? "running" : "completed",
          title: null,
          completedAt: streaming ? null : emittedAt,
          type: "assistant_message",
          messageId,
          text: item.text,
          streaming,
        },
      });
      yield* ctx.emit({
        type: "message.updated",
        driver: PI_DRIVER_KIND,
        message: {
          id: messageId,
          threadId: turn.turnInput.threadId,
          runId: turn.turnInput.runId,
          nodeId: ctx.derive.nodeFromProviderItem({
            driver: PI_DRIVER_KIND,
            nativeItemId: item.nativeItemId,
          }),
          role: "assistant",
          text: item.text,
          attachments: [],
          streaming,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: item.startedAt,
          updatedAt: emittedAt,
        },
      });
      return;
    }
    yield* ctx.emit({
      type: "turn_item.updated",
      driver: PI_DRIVER_KIND,
      turnItem: {
        ...base,
        status: streaming ? "running" : "completed",
        title: null,
        completedAt: streaming ? null : emittedAt,
        type: "reasoning",
        text: item.text,
        streaming,
      },
    });
  });

const scheduleStreamFlush =
  /* Provider events include streaming deltas; avoid a span for each update. */
  Effect.fnUntraced(function* (
    ctx: PiStreamProjectionContext,
    turn: PiStreamTurnState,
    item: PiStreamItemState,
  ) {
    if (item.flushScheduled || item.completed) return;
    item.flushScheduled = true;
    yield* Effect.sleep(Duration.millis(STREAM_FLUSH_MS)).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          item.flushScheduled = false;
          return item.completed ? Effect.void : emitStreamItem(ctx, turn, item, true);
        }),
      ),
      Effect.forkIn(ctx.scope),
    );
  });

const streamItemFor =
  /* Provider events include streaming deltas; avoid a span for each lookup/allocation. */
  Effect.fnUntraced(function* (
    turn: PiStreamTurnState,
    kind: PiStreamItemState["kind"],
    contentIndex: number,
  ) {
    const nativeItemId = streamItemId(turn, contentIndex);
    const existing = turn.streamItems.get(nativeItemId);
    if (existing !== undefined) return existing;
    const startedAt = yield* DateTime.now;
    const item: PiStreamItemState = {
      nativeItemId,
      kind,
      text: "",
      completed: false,
      flushScheduled: false,
      published: false,
      startedAt,
    };
    turn.streamItems.set(nativeItemId, item);
    itemOrdinal(turn, nativeItemId);
    return item;
  });

function completeStreamItem(
  ctx: PiTurnProjectionContext,
  turn: PiStreamTurnState,
  item: PiStreamItemState,
  text?: string,
): Effect.Effect<void> {
  return Effect.suspend(() => {
    if (item.completed) return Effect.void;
    item.completed = true;
    if (text !== undefined && text.length > 0) item.text = text;
    // A block that was shown and then started again empty still replaces what it showed.
    return item.text.length === 0 && !item.published
      ? Effect.void
      : emitStreamItem(ctx, turn, item, false);
  });
}

export function completeOpenStreamItems(
  ctx: PiTurnProjectionContext,
  turn: PiStreamTurnState,
): Effect.Effect<void> {
  return Effect.forEach(
    Array.from(turn.streamItems.values()).filter((item) => !item.completed),
    (item) => completeStreamItem(ctx, turn, item),
    { discard: true },
  );
}

export const projectPiAssistantMessageDelta =
  /* Provider events include streaming deltas; avoid a span for each delta. */
  Effect.fnUntraced(function* (
    ctx: PiStreamProjectionContext,
    turn: PiStreamTurnState,
    delta: unknown,
  ) {
    const deltaType = recordString(delta, "type");
    const contentIndex = recordNumber(delta, "contentIndex") ?? 0;
    if (deltaType === "text_start" || deltaType === "thinking_start") {
      // A provider that reconnects mid-block starts it again; its earlier text is abandoned.
      const restarted = turn.streamItems.get(streamItemId(turn, contentIndex));
      if (restarted !== undefined && !restarted.completed) restarted.text = "";
      return;
    }
    if (deltaType === "text_delta" || deltaType === "thinking_delta") {
      const item = yield* streamItemFor(
        turn,
        deltaType === "text_delta" ? "assistant_message" : "reasoning",
        contentIndex,
      );
      item.text += recordString(delta, "delta") ?? "";
      yield* scheduleStreamFlush(ctx, turn, item);
      return;
    }
    if (deltaType === "text_end" || deltaType === "thinking_end") {
      const item = yield* streamItemFor(
        turn,
        deltaType === "text_end" ? "assistant_message" : "reasoning",
        contentIndex,
      );
      yield* completeStreamItem(
        ctx,
        turn,
        item,
        recordString(delta, "content") ?? recordString(delta, "thinking"),
      );
    }
  });

export function extractPiAssistantMessageMetadata(message: unknown): {
  readonly reportedModel?: string;
  readonly errorMessage?: string;
} {
  const reportedProvider = recordString(message, "provider");
  const reportedModelId = recordString(message, "model");
  const reportedModel =
    reportedProvider && reportedModelId ? `${reportedProvider}/${reportedModelId}` : undefined;
  const errorMessage =
    recordString(message, "stopReason") === "error"
      ? (recordString(message, "errorMessage") ?? "Pi reported a model error.")
      : undefined;
  return {
    ...(reportedModel === undefined ? {} : { reportedModel }),
    ...(errorMessage === undefined ? {} : { errorMessage }),
  };
}
