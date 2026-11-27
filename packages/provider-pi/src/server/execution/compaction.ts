import { ProviderDriverKind, type RunId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2ProviderRetry,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurnTokenUsage,
} from "@exodus/contracts/execution";
import type {
  MaintenanceCompactionOutcome,
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2AssembledContext,
} from "@exodus/provider-core/server/ProviderAdapter";
import {
  makeProviderFailure,
  makeProviderRetryTurnItem,
} from "@exodus/provider-core/server/failure";
import { isCompactionThresholdMet } from "@exodus/shared/contextCompaction";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Semaphore from "effect/Semaphore";

import type { PiCompactCommand } from "../protocol/commands.ts";
import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
  type PiRpcRecord,
  type PiRpcError,
  type PiRpcTimeoutError,
  type PiRpcConnection,
} from "../protocol/rpc.ts";
import {
  baseItemFields,
  emitItemNode,
  itemOrdinal,
  nonNegativeInteger,
  tokenUsageFromStats,
  type PiMessageTokenUsage,
  type PiTurnProjectionContext,
  type PiTurnProjectionTarget,
} from "./streamProjection.ts";
import { reconcileIdleCompaction } from "../session/compactionHistory.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");
const IDLE_COMPACTION_RPC_TIMEOUT_MS = 60_000;
type MaintenanceCompactionInput = Parameters<
  NonNullable<ProviderAdapterV2SessionRuntime["compactIdle"]>
>[0];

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

interface PiIdleCompactionEvents {
  started: boolean;
  outcome?: PiCompactionOutcome;
}

function piIdleCompactionUsage(
  usage: OrchestrationV2ProviderTurnTokenUsage,
  state: unknown,
  turnStartedAt: DateTime.Utc,
): OrchestrationV2ProviderTurnTokenUsage {
  const reserve = nonNegativeInteger(state, "exodusCompactionReserveTokens");
  if (usage.maxTokens == null || reserve === undefined) return usage;
  const autoCompactThreshold = Math.max(1, usage.maxTokens - reserve);
  const cache = recordField(state, "exodusPromptCache");
  const ttl = nonNegativeInteger(cache, "ttlMs");
  const startedAtMs = nonNegativeInteger(cache, "startedAtMs");
  if (
    ttl === undefined ||
    ttl === 0 ||
    startedAtMs === undefined ||
    startedAtMs < DateTime.toEpochMillis(turnStartedAt)
  ) {
    return { ...usage, autoCompactThreshold };
  }
  return {
    ...usage,
    autoCompactThreshold,
    promptCacheTtlMs: ttl,
    promptCacheExpiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedAtMs + ttl)),
  };
}

type PiIdleCompactionRequest = (
  command: PiRpcRecord,
) => Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>;

const readPiIdleCompactionLeaf = Effect.fn("PiCompaction.readIdleLeaf")(
  function* <E>(request: (command: PiRpcRecord) => Effect.Effect<unknown, E>, sessionFile: string) {
    const state = yield* request({ type: "get_state" });
    const leafId = recordString(state, "exodusSessionLeafId");
    const reserve = nonNegativeInteger(state, "exodusCompactionReserveTokens");
    if (
      leafId === undefined ||
      reserve === undefined ||
      recordString(state, "sessionFile") !== sessionFile ||
      recordField(state, "isStreaming") !== false ||
      recordField(state, "isCompacting") !== false ||
      recordNumber(state, "pendingMessageCount") !== 0
    )
      return undefined;
    const stats = yield* request({ type: "get_session_stats" });
    const usage = recordField(stats, "contextUsage");
    const contextWindow = nonNegativeInteger(usage, "contextWindow");
    if (
      contextWindow === undefined ||
      !isCompactionThresholdMet({
        usedTokens: nonNegativeInteger(usage, "tokens"),
        contextWindow,
        autoCompactThreshold: Math.max(1, contextWindow - reserve),
      })
    )
      return undefined;
    return leafId;
  },
  Effect.orElseSucceed(() => undefined),
);

const runPiIdleCompaction = Effect.fn("PiCompaction.runIdle")(function* (input: {
  readonly sessionFile: string;
  readonly previousLeafId: string;
  readonly settledRunId: RunId;
  readonly operationId: string;
  readonly cacheExpiresAtMs: number;
  readonly events: PiIdleCompactionEvents;
  readonly request: PiIdleCompactionRequest;
  readonly retireConnection: Effect.Effect<void>;
}): Effect.fn.Return<MaintenanceCompactionOutcome, never, FileSystem.FileSystem> {
  const reply = yield* input
    .request({
      type: "compact",
      exodusMaintenance: {
        operationId: input.operationId,
        previousLeafId: input.previousLeafId,
        cacheExpiresAtMs: input.cacheExpiresAtMs,
      },
    })
    .pipe(
      Effect.result,
      Effect.onInterrupt(() => input.retireConnection),
    );
  const observed = input.events.outcome;
  const rejected =
    reply._tag === "Failure" &&
    reply.failure._tag === "PiRpcError" &&
    reply.failure.operation === "compact";
  if (reply._tag === "Failure" && !rejected) {
    // A lost reply can leave Pi writing. Stop the process before trusting the
    // final file contents or letting a subsequent user send reuse this connection.
    yield* input.retireConnection;
  }
  const completed = yield* reconcileIdleCompaction(
    input.sessionFile,
    input.previousLeafId,
    input.settledRunId,
    reply._tag === "Success"
      ? nonNegativeInteger(reply.success, "estimatedTokensAfter")
      : observed?.details?.afterTokenCount,
  );
  if (completed !== undefined) return completed;
  if (reply._tag === "Success" && recordField(reply.success, "exodusSkipped") === true) {
    return { status: "skipped", reason: "Pi already claimed this settled session or became busy." };
  }
  if (
    observed?.status === "cancelled" ||
    (rejected && reply.failure.detail === "Compaction cancelled")
  ) {
    return { status: "cancelled", reason: "Pi cancelled maintenance compaction." };
  }
  if (observed?.status === "failed" || rejected) {
    return { status: "failed", reason: "Pi reported a maintenance compaction failure." };
  }
  return { status: "unknown", reason: "Pi did not confirm a persisted maintenance compaction." };
});

export const readPiSettledUsage = Effect.fn("PiCompaction.readSettledUsage")(function* <E>(
  request: (record: PiRpcRecord, timeoutMs: number) => Effect.Effect<unknown, E>,
  turn: {
    readonly startedAt: DateTime.Utc;
    readonly latestCompactionAfterTokens: number | null;
    readonly lastMessageUsage: PiMessageTokenUsage | undefined;
  },
  updatedAt: DateTime.Utc,
  observeCache: boolean,
) {
  const stats = yield* request({ type: "get_session_stats" }, 2_000).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const usage = tokenUsageFromStats(
    stats,
    turn.latestCompactionAfterTokens,
    turn.lastMessageUsage,
    updatedAt,
  );
  if (
    usage === undefined ||
    !observeCache ||
    nonNegativeInteger(recordField(stats, "contextUsage"), "tokens") === undefined
  )
    return usage;
  const state = yield* request({ type: "get_state" }, 2_000).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  return piIdleCompactionUsage(usage, state, turn.startedAt);
});

export function makePiIdleCompaction(input: {
  readonly getConnection: () => PiRpcConnection;
  readonly isIdle: (thread: OrchestrationV2ProviderThread) => boolean;
  readonly eventPermit: Semaphore.Semaphore;
  readonly fileSystem: FileSystem.FileSystem;
  readonly settledRunId: RunId | undefined;
}) {
  let maintenance: PiIdleCompactionEvents | null = null;
  const compact = Effect.fn("PiAdapter.compactIdle")(function* (
    candidate: MaintenanceCompactionInput,
  ): Effect.fn.Return<MaintenanceCompactionOutcome> {
    const { providerThread, settledRunId, cacheExpiresAtMs, operationId } = candidate;
    const sessionFile = providerThread.nativeThreadRef?.nativeId;
    if (
      sessionFile == null ||
      settledRunId !== input.settledRunId ||
      !input.isIdle(providerThread)
    ) {
      return { status: "skipped", reason: "The Pi session is no longer idle." };
    }
    const connection = input.getConnection();
    const leafId = yield* readPiIdleCompactionLeaf(
      (command) => connection.request(command, 2_000),
      sessionFile,
    );
    if (leafId === undefined) {
      return { status: "skipped", reason: "Pi context is not eligible for compaction." };
    }
    const observed: PiIdleCompactionEvents = { started: false };
    return yield* Effect.acquireUseRelease(
      input.eventPermit.withPermits(1)(
        Effect.gen(function* () {
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          if (
            maintenance !== null ||
            connection !== input.getConnection() ||
            !input.isIdle(providerThread) ||
            now >= cacheExpiresAtMs
          )
            return false;
          maintenance = observed;
          return true;
        }),
      ),
      (claimed) =>
        claimed
          ? runPiIdleCompaction({
              sessionFile,
              previousLeafId: leafId,
              settledRunId,
              operationId,
              cacheExpiresAtMs,
              events: observed,
              request: (command) => connection.request(command, IDLE_COMPACTION_RPC_TIMEOUT_MS),
              retireConnection: connection.terminate,
            }).pipe(Effect.provideService(FileSystem.FileSystem, input.fileSystem))
          : Effect.succeed({ status: "skipped", reason: "The idle window has closed." } as const),
      (claimed) =>
        Effect.sync(() => {
          if (claimed) maintenance = null;
        }),
    );
  });
  return {
    compact,
    isActive: () => maintenance !== null,
    observe(event: PiRpcRecord) {
      if (maintenance === null || event["reason"] !== "manual") return false;
      if (event["type"] === "compaction_start") {
        maintenance.started = true;
        return true;
      }
      if (event["type"] === "compaction_end" && maintenance.started) {
        maintenance.outcome = readPiCompactionOutcome(event);
        return true;
      }
      return false;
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
