import { ProviderRequestComposition } from "@exodus/contracts/execution";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import * as Schema from "effect/Schema";
import type { RunId } from "@exodus/contracts/protocol/identity";
import type {
  AgentRuntimeContextUsage,
  AgentRuntimeEvent,
  ExecutionPermitContextAssembly,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { AgentRuntimeCompactOutcome } from "@exodus/provider-core/server/maintenanceCompaction";

import { isCompactionThresholdMet } from "@exodus/shared/contextCompaction";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import type { PiCompactCommand } from "../protocol/commands.ts";
import {
  piRecordField as recordField,
  piRecordNonNegativeInteger as nonNegativeInteger,
  piRecordString as recordString,
  type PiRpcError,
  type PiRpcRecord,
  type PiRpcTimeoutError,
} from "../protocol/rpc.ts";
import { loadPinnedPiPackage } from "./pinnedPiPackage.ts";

/** Pi rejects prompts with this error when they race an active compaction. */
export const PI_COMPACTING_PROMPT_REJECTION =
  "Cannot submit a prompt while compaction is in progress";

export function compactRpcRecord(
  command: PiCompactCommand,
  context: ExecutionPermitContextAssembly | undefined,
): PiRpcRecord {
  const customInstructions =
    context?.dynamicContext !== undefined && context.currentRequest !== undefined
      ? context.dynamicContext + context.currentRequest
      : command.customInstructions;
  return {
    type: "compact",
    ...(customInstructions === undefined ? {} : { customInstructions }),
  };
}

type CompactEvent = Extract<AgentRuntimeEvent, { type: "compaction.updated"; phase: "completed" }>;

export function piCompactionCompletion(
  record: PiRpcRecord,
  reason: CompactEvent["reason"],
  timestamp: DateTime.Utc,
  turnId?: string,
): CompactEvent {
  const result = recordField(record, "result");
  const aborted = record["aborted"] === true;
  const summary = recordString(result, "summary");
  const errorMessage =
    recordString(record, "errorMessage")?.trim() ||
    (!aborted && !summary?.trim() ? "Pi did not confirm a compaction result." : undefined);
  const completed = !aborted && !errorMessage;
  const tokensBefore = nonNegativeInteger(result, "tokensBefore");
  const tokensAfter = nonNegativeInteger(result, "estimatedTokensAfter");
  const firstKeptEntryId = recordString(result, "firstKeptEntryId");
  return {
    type: "compaction.updated",
    phase: "completed",
    turnId,
    timestamp,
    reason,
    aborted,
    willRetry: record["willRetry"] === true,
    ...(completed
      ? {
          summary,
          ...(tokensBefore === undefined ? {} : { tokensBefore }),
          ...(tokensAfter === undefined ? {} : { tokensAfter }),
          ...(firstKeptEntryId ? { firstKeptEntryId } : {}),
        }
      : errorMessage
        ? { errorMessage }
        : {}),
  };
}

interface RequestMatch {
  readonly identity: ExecutionRunIdentity;
  readonly model: string;
  readonly leaf: string;
}

const decodeComposition = Schema.decodeUnknownOption(ProviderRequestComposition);

function matchLastRequest(
  state: unknown,
  match: RequestMatch | undefined,
  startedAt: DateTime.Utc,
) {
  const record = recordField(state, "exodusLastRequest");
  if (
    match === undefined ||
    record === undefined ||
    recordString(record, "runId") !== match.identity.runId ||
    recordString(record, "bindingId") !== match.identity.bindingId ||
    nonNegativeInteger(record, "bindingGeneration") !== match.identity.bindingGeneration ||
    recordString(state, "exodusSessionLeafId") !== match.leaf ||
    recordString(record, "leafId") !== match.leaf ||
    (nonNegativeInteger(record, "startedAtMs") ?? -1) < DateTime.toEpochMillis(startedAt)
  )
    return;
  const decoded = Option.getOrUndefined(decodeComposition(recordField(record, "snapshot")));
  if (
    decoded?.model !== match.model ||
    (decoded.cachedInputTokens !== undefined &&
      (decoded.reportedInputTokens === undefined ||
        decoded.cachedInputTokens > decoded.reportedInputTokens))
  )
    return;
  return decoded;
}

function extractPiContextUsage(
  stats: unknown,
  fallbackUsedTokens: number | null,
  state: unknown,
  turnStartedAt: DateTime.Utc,
  observeCache: boolean,
  match?: RequestMatch,
): AgentRuntimeContextUsage | undefined {
  const contextUsage = recordField(stats, "contextUsage");
  const maxTokens = nonNegativeInteger(contextUsage, "contextWindow");
  const liveTokens = nonNegativeInteger(contextUsage, "tokens");
  const usedTokens = liveTokens ?? fallbackUsedTokens ?? undefined;
  if (usedTokens === undefined || maxTokens === undefined || maxTokens === 0) return undefined;
  if (!observeCache || liveTokens === undefined) return { usedTokens, maxTokens };
  const lastRequest = matchLastRequest(state, match, turnStartedAt);
  const snapshot = { usedTokens, maxTokens, ...(lastRequest ? { lastRequest } : {}) };
  const reserve = nonNegativeInteger(state, "exodusCompactionReserveTokens");
  if (reserve === undefined) return snapshot;
  const autoCompactThreshold = Math.max(1, maxTokens - reserve);
  const cache = recordField(state, "exodusPromptCache");
  const ttl = nonNegativeInteger(cache, "ttlMs");
  const startedAtMs = nonNegativeInteger(cache, "startedAtMs");
  if (
    ttl === undefined ||
    ttl === 0 ||
    startedAtMs === undefined ||
    startedAtMs < DateTime.toEpochMillis(turnStartedAt)
  ) {
    return { ...snapshot, autoCompactThreshold };
  }
  return {
    ...snapshot,
    autoCompactThreshold,
    promptCacheTtlMs: ttl,
    promptCacheExpiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedAtMs + ttl)),
  };
}

export const readPiContextUsage = Effect.fn("PiCompaction.readContextUsage")(function* <E>(
  request: (record: PiRpcRecord, timeoutMs: number) => Effect.Effect<unknown, E>,
  fallbackUsedTokens: number | null,
  turnStartedAt: DateTime.Utc,
  observeCache: boolean,
  match?: RequestMatch,
) {
  const stats = yield* request({ type: "get_session_stats" }, 2_000).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const liveTokens = nonNegativeInteger(recordField(stats, "contextUsage"), "tokens");
  const state =
    observeCache && liveTokens !== undefined
      ? yield* request({ type: "get_state" }, 2_000).pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
  return extractPiContextUsage(
    stats,
    fallbackUsedTokens,
    state,
    turnStartedAt,
    observeCache,
    match,
  );
});

export interface PiIdleCompactionOutcomeDetails {
  readonly status: "completed" | "cancelled" | "failed";
  readonly afterTokenCount?: number | undefined;
}

export interface PiIdleCompactionTracker {
  started: boolean;
  outcome?: PiIdleCompactionOutcomeDetails | undefined;
}

export function observeIdleCompactionEvent(
  tracker: PiIdleCompactionTracker | null,
  event: PiRpcRecord,
): boolean {
  if (tracker === null || event["reason"] !== "manual") return false;
  if (event["type"] === "compaction_start") {
    tracker.started = true;
    return true;
  }
  if (event["type"] === "compaction_end" && tracker.started) {
    const cancelled = event["aborted"] === true;
    const result = event["result"];
    if (result === null || result === undefined) {
      tracker.outcome = { status: cancelled ? "cancelled" : "failed" };
    } else {
      tracker.outcome = {
        status: "completed",
        afterTokenCount: nonNegativeInteger(result, "estimatedTokensAfter"),
      };
    }
    return true;
  }
  return false;
}

export const readPiIdleCompactionLeaf = Effect.fn("PiCompaction.readIdleLeaf")(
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
      nonNegativeInteger(state, "pendingMessageCount") !== 0
    ) {
      return undefined;
    }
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
    ) {
      return undefined;
    }
    return leafId;
  },
  Effect.orElseSucceed(() => undefined),
);

type CompletedCompaction = Extract<AgentRuntimeCompactOutcome, { readonly status: "completed" }>;

const reconcileIdleCompaction = Effect.fn("PiSession.reconcileIdleCompaction")(function* (
  sessionFile: string,
  previousLeafId: string,
  settledRunId: RunId,
  afterTokenCount?: number,
): Effect.fn.Return<CompletedCompaction | undefined, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const jsonl = yield* fs.readFileString(sessionFile).pipe(Effect.orElseSucceed(() => undefined));
  if (jsonl === undefined) return undefined;
  const { parseSessionEntries, buildSessionProjection, estimateTokens } =
    yield* Effect.sync(loadPinnedPiPackage);
  const entries = parseSessionEntries(jsonl).flatMap((entry) =>
    entry.type === "session" ? [] : [entry],
  );
  const claim = entries.find(
    (entry) =>
      entry.type === "custom" &&
      entry.customType === "exodus_idle_compaction" &&
      entry.data === settledRunId &&
      entry.parentId === previousLeafId,
  );
  if (claim === undefined) return undefined;
  const compactions = entries.filter(
    (entry) => entry.type === "compaction" && entry.parentId === claim.id,
  );
  const [entry] = compactions;
  if (entry?.type !== "compaction" || compactions.length !== 1) return undefined;
  const completedAt = Option.getOrUndefined(DateTime.make(entry.timestamp));
  if (completedAt === undefined) return undefined;

  const byId = new Map(entries.map((value) => [value.id, value]));
  const coveredUserEntryIds: string[] = [];
  const visited = new Set<string>();
  let cursor = byId.get(previousLeafId);
  let collect = entry.firstKeptEntryId === null;
  while (cursor !== undefined && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (collect && cursor.type === "message" && cursor.message.role === "user") {
      coveredUserEntryIds.push(cursor.id);
    }
    if (cursor.id === entry.firstKeptEntryId) collect = true;
    cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
  }
  return {
    status: "completed",
    sessionFile,
    entryId: entry.id,
    firstKeptEntryId: entry.firstKeptEntryId,
    summaryText: entry.summary,
    beforeTokenCount: entry.tokensBefore,
    afterTokenCount:
      afterTokenCount ??
      buildSessionProjection(entries, entry.id, byId).messages.reduce(
        (total, message) => total + estimateTokens(message),
        0,
      ),
    coveredUserEntryIds,
    completedAt,
  };
});

export const runPiIdleCompaction = Effect.fn("PiCompaction.runIdle")(function* (input: {
  readonly sessionFile: string;
  readonly previousLeafId: string;
  readonly settledRunId: RunId;
  readonly operationId: string;
  readonly startDeadlineMs: number;
  readonly tracker: PiIdleCompactionTracker;
  readonly request: (
    command: PiRpcRecord,
  ) => Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>;
  readonly retireConnection: Effect.Effect<void>;
}): Effect.fn.Return<AgentRuntimeCompactOutcome, never, FileSystem.FileSystem> {
  const reply = yield* input
    .request({
      type: "compact",
      exodusMaintenance: {
        operationId: input.operationId,
        previousLeafId: input.previousLeafId,
        startDeadlineMs: input.startDeadlineMs,
      },
    })
    .pipe(
      Effect.result,
      Effect.onInterrupt(() => input.retireConnection),
    );
  const observed = input.tracker.outcome;
  const rejected =
    reply._tag === "Failure" &&
    reply.failure._tag === "PiRpcError" &&
    reply.failure.operation === "compact";
  if (reply._tag === "Failure" && !rejected) {
    yield* input.retireConnection;
  }
  const completed = yield* reconcileIdleCompaction(
    input.sessionFile,
    input.previousLeafId,
    input.settledRunId,
    reply._tag === "Success"
      ? nonNegativeInteger(reply.success, "estimatedTokensAfter")
      : observed?.afterTokenCount,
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
