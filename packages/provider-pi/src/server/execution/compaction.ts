import {
  ProviderDriverKind,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderRetry,
} from "@t3tools/contracts";
import type { ProviderAdapterV2AssembledContext } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  makeProviderFailure,
  makeProviderRetryTurnItem,
} from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { PiCompactCommand } from "../protocol/commands.ts";
import {
  piRecordNumber as recordNumber,
  piRecordString as recordString,
  type PiRpcRecord,
} from "../protocol/rpc.ts";
import {
  baseItemFields,
  emitItemNode,
  itemOrdinal,
  nonNegativeInteger,
  type PiTurnProjectionContext,
  type PiTurnProjectionTarget,
} from "./streamProjection.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");

/** Pi 1.4.0 rejects prompts with this when they race a compaction it already started. */
export const PI_COMPACTING_PROMPT_REJECTION =
  "Cannot submit a prompt while compaction is in progress";

type PiCompactionStatus = "running" | "completed" | "failed" | "cancelled";

interface PiCompactionDetails {
  readonly summary?: string;
  readonly beforeTokenCount?: number;
  readonly afterTokenCount?: number;
}

export interface PiCompactionState {
  readonly nativeItemId: string;
  readonly startedAt: DateTime.Utc;
}

export interface PiProviderRetryState {
  readonly retry: OrchestrationV2ProviderRetry;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly startedAt: DateTime.Utc;
  readonly itemOrdinal: number;
}

function compactionTitle(status: PiCompactionStatus): string {
  switch (status) {
    case "running":
      return "Compacting context...";
    case "completed":
      return "Context compacted";
    case "failed":
      return "Context compaction failed";
    case "cancelled":
      return "Context compaction stopped";
  }
}

export function compactRpcRecord(
  command: PiCompactCommand,
  context: ProviderAdapterV2AssembledContext | undefined,
): PiRpcRecord {
  const customInstructions =
    context === undefined
      ? command.customInstructions
      : context.dynamicContext + context.currentRequest;
  return customInstructions === undefined
    ? { type: "compact" }
    : { type: "compact", customInstructions };
}

export function compactionNativeItemId(turn: PiTurnProjectionTarget): string {
  return `compaction:${turn.providerTurn.id}:${turn.nextItemOrdinal}`;
}

type PiCompactionOutcome =
  | {
      readonly status: "completed";
      readonly cancelled: boolean;
      readonly willRetry: boolean;
      readonly details: PiCompactionDetails;
    }
  | {
      readonly status: "cancelled" | "failed";
      readonly cancelled: boolean;
      readonly details?: PiCompactionDetails;
    };

export function readPiCompactionOutcome(event: PiRpcRecord): PiCompactionOutcome {
  const cancelled = event["aborted"] === true;
  const result = event["result"];
  if (result === null || result === undefined) {
    if (cancelled) return { status: "cancelled", cancelled };
    const errorMessage = recordString(event, "errorMessage") ?? "Pi context compaction failed.";
    return { status: "failed", cancelled, details: { summary: errorMessage.slice(0, 1_000) } };
  }

  const summary = recordString(result, "summary");
  const beforeTokenCount = nonNegativeInteger(result, "tokensBefore");
  const afterTokenCount = nonNegativeInteger(result, "estimatedTokensAfter");
  return {
    status: "completed",
    cancelled,
    willRetry: event["willRetry"] === true,
    details: {
      ...(summary === undefined ? {} : { summary }),
      ...(beforeTokenCount === undefined ? {} : { beforeTokenCount }),
      ...(afterTokenCount === undefined ? {} : { afterTokenCount }),
    },
  };
}

export function readPiProviderRetry(
  turn: PiTurnProjectionTarget,
  current: PiProviderRetryState | null,
  event: PiRpcRecord,
  status: "running" | "failed",
  emittedAt: DateTime.Utc,
): PiProviderRetryState {
  const attempt = Math.max(1, Math.trunc(recordNumber(event, "attempt") ?? 1));
  const retryable = status === "running";
  const retry = retryable
    ? {
        attempt,
        maxAttempts: Math.max(attempt, Math.trunc(recordNumber(event, "maxAttempts") ?? attempt)),
        retryDelayMs: Math.max(0, Math.trunc(recordNumber(event, "delayMs") ?? 0)),
      }
    : {
        attempt,
        maxAttempts: current?.retry.maxAttempts ?? attempt,
        retryDelayMs: current?.retry.retryDelayMs ?? null,
      };
  const failure = makeProviderFailure({
    message: retryable
      ? (recordString(event, "errorMessage") ?? "Pi provider request failed.")
      : (recordString(event, "finalError") ?? "Pi auto-retry failed."),
    class: "provider_error",
    retryable,
  });
  return {
    retry,
    failure,
    startedAt: current?.startedAt ?? emittedAt,
    itemOrdinal:
      current?.itemOrdinal ?? itemOrdinal(turn, `terminal-failure:${turn.providerTurn.id}`),
  };
}

export function readPiProviderRetryRecovery(
  current: PiProviderRetryState,
  event: PiRpcRecord,
): PiProviderRetryState {
  const attempt = Math.max(1, Math.trunc(recordNumber(event, "attempt") ?? current.retry.attempt));
  return { ...current, retry: { ...current.retry, attempt } };
}

// These projections share the event pump or turn finalization's span.
export const emitProviderRetry = Effect.fnUntraced(function* (
  ctx: PiTurnProjectionContext,
  turn: PiTurnProjectionTarget,
  providerRetry: PiProviderRetryState,
  status: "running" | "completed" | "failed" | "interrupted" | "cancelled",
  updatedAt: DateTime.Utc,
) {
  yield* ctx.emit({
    type: "turn_item.updated",
    driver: PI_DRIVER_KIND,
    turnItem: makeProviderRetryTurnItem({
      driver: PI_DRIVER_KIND,
      threadId: turn.turnInput.threadId,
      runId: turn.turnInput.runId,
      nodeId: turn.turnInput.rootNodeId,
      providerThreadId: turn.turnInput.providerThread.id,
      providerTurnId: turn.providerTurn.id,
      itemOrdinal: providerRetry.itemOrdinal,
      failure: providerRetry.failure,
      retry: providerRetry.retry,
      status,
      startedAt: providerRetry.startedAt,
      updatedAt,
    }),
  });
});

export const emitCompaction = Effect.fnUntraced(function* (
  ctx: PiTurnProjectionContext,
  turn: PiTurnProjectionTarget,
  compaction: PiCompactionState,
  status: PiCompactionStatus,
  details: PiCompactionDetails = {},
) {
  const emittedAt = yield* DateTime.now;
  const completedAt = status === "running" ? null : emittedAt;
  yield* emitItemNode(
    ctx,
    turn,
    compaction.nativeItemId,
    "system",
    status,
    compaction.startedAt,
    completedAt,
  );
  yield* ctx.emit({
    type: "turn_item.updated",
    driver: PI_DRIVER_KIND,
    turnItem: {
      ...baseItemFields(ctx.derive, turn, compaction.nativeItemId, compaction.startedAt, emittedAt),
      status,
      title: compactionTitle(status),
      completedAt,
      type: "compaction",
      driver: PI_DRIVER_KIND,
      ...details,
    },
  });
});

export const emitSystemNotice = Effect.fnUntraced(function* (
  ctx: PiTurnProjectionContext,
  turn: PiTurnProjectionTarget,
  nativeItemId: string,
  message: string,
  level?: "info" | "warning" | "error",
) {
  const emittedAt = yield* DateTime.now;
  yield* emitItemNode(ctx, turn, nativeItemId, "system", "completed", emittedAt, emittedAt);
  yield* ctx.emit({
    type: "turn_item.updated",
    driver: PI_DRIVER_KIND,
    turnItem: {
      ...baseItemFields(ctx.derive, turn, nativeItemId, emittedAt, emittedAt),
      status: "completed",
      completedAt: emittedAt,
      title: message,
      type: "system_notice",
      message,
      ...(level === undefined ? {} : { level }),
    },
  });
});
