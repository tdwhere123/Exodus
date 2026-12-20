import {
  isCompactionCommandMessage,
  isListedThreadLineage,
  type ExecutionSnapshot,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import { isCompactionThresholdMet } from "@exodus/shared/contextCompaction";
import { modelSelectionsEqual } from "@exodus/shared/model";
import { derivePendingBackgroundWork } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { isActiveRun } from "../../kernel/queue/queueOrder.ts";

// Start this long before the cache expires: enough for the session to resume
// and send the compaction while the cache is still warm.
const LEAD_MS = 2 * 60_000;

export type IdleCompactionRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "turnItems"
  | "contextTransfers"
>;

export interface IdleCompactionWindowOptions {
  readonly contextWindow?: number | null | undefined;
  readonly reserveTokens?: number | null | undefined;
  readonly thresholdRatio?: number | null | undefined;
  readonly promptCacheTtlMs?: number | null | undefined;
}

/** Wall (civil) plus process-local monotonic sample of one idle-compaction observation. */
export interface IdleCompactionClockSample {
  readonly wallMs: number;
  readonly monotonicMs: number;
}

/** Civil wall on first observation/restart; with `origin`, elapsed monotonic now. */
export function idleCompactionNowMs(
  sample: IdleCompactionClockSample,
  origin?: IdleCompactionClockSample,
): number {
  return origin === undefined
    ? sample.wallMs
    : origin.wallMs + (sample.monotonicMs - origin.monotonicMs);
}

/**
 * When an idle Pi thread should compact, or null when it should not. The window
 * starts shortly before the prompt cache expires so compaction reuses the warm
 * cache; when prompt caching is disabled (`promptCacheTtlMs` missing) or
 * usage/window is below threshold, returns null with zero requests.
 */
function eligibleIdleCache(
  {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
  }: IdleCompactionRecords,
  nowMs: number,
  options?: IdleCompactionWindowOptions,
): {
  readonly runId: (typeof runs)[number]["id"];
  readonly ttlMs: number;
  readonly endMs: number;
} | null {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (thread.settledAt !== null || thread.settledOverride === "settled") return null;
  if (thread.queuePause?.hold != null) return null;
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
    return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  if (
    runs.some(
      (run) =>
        run.status === "queued" ||
        isActiveRun(run) ||
        (run.delegatedCompletion?.disposition === "open" &&
          run.delegatedCompletion.delivery !== null &&
          !messages.some((message) => message.id === run.delegatedCompletion?.delivery?.messageId)),
    )
  )
    return null;
  // A removed or steered queued message leaves a cancelled run that never started.
  const latestRun = runs
    .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
    .reduce<(typeof runs)[number] | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );
  if (latestRun?.status !== "completed" || latestRun.completedAt === null) return null;
  const message = messages.find((candidate) => candidate.id === latestRun.userMessageId);
  if (message === undefined || isCompactionCommandMessage(message)) return null;
  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    // A pending merge-back belongs to the user's next message.
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    // Background work reports into the next turn; compaction would swallow it. A delegated
    // child's result arrives later as its own message, so it does not count.
    derivePendingBackgroundWork({
      latestRun,
      runs,
      providerThreads,
      turnItems: turnItems.filter(
        (item) => item.type !== "subagent" || item.origin !== "app_owned",
      ),
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  )
    return null;
  const providerThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  if (
    providerThread?.driver !== "pi" ||
    providerThread.id !== latestRun.providerThreadId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    latestRun.providerInstanceId !== thread.providerInstanceId ||
    !modelSelectionsEqual(thread.modelSelection, latestRun.modelSelection)
  )
    return null;
  const usages = providerTurns
    .filter(
      (turn) =>
        turn.providerThreadId === providerThread.id &&
        turn.nodeId === latestRun.rootNodeId &&
        turn.status === "completed" &&
        turn.tokenUsage !== undefined,
    )
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
  const latestUsage = usages[0];
  if (latestUsage === undefined) return null;
  if (
    !isCompactionThresholdMet({
      usedTokens: latestUsage.usedTokens,
      contextWindow: latestUsage.maxTokens ?? options?.contextWindow,
      autoCompactThreshold: latestUsage.autoCompactThreshold,
      reserveTokens: options?.reserveTokens,
      thresholdRatio: options?.thresholdRatio,
    })
  ) {
    return null;
  }
  const promptCacheTtlMs =
    options !== undefined && Object.hasOwn(options, "promptCacheTtlMs")
      ? options.promptCacheTtlMs
      : latestUsage.promptCacheTtlMs;
  if (
    typeof promptCacheTtlMs !== "number" ||
    !Number.isFinite(promptCacheTtlMs) ||
    promptCacheTtlMs <= 0
  ) {
    return null;
  }
  // A request with no reported expiry skips idle compaction instead of guessing a TTL.
  const expiresAt = latestUsage.promptCacheExpiresAt;
  const endMs = expiresAt === undefined ? Number.NaN : Date.parse(expiresAt);
  if (!Number.isFinite(endMs)) return null;
  return { runId: latestRun.id, ttlMs: promptCacheTtlMs, endMs };
}

export function idleCompactionWindow(
  records: IdleCompactionRecords,
  nowMs: number,
  options?: IdleCompactionWindowOptions,
) {
  const eligible = eligibleIdleCache(records, nowMs, options);
  if (eligible === null || nowMs >= eligible.endMs) return null;
  // Clamp lead time on short TTLs so idle compaction waits until the second half of the TTL.
  const leadMs = Math.min(LEAD_MS, Math.floor(eligible.ttlMs / 2));
  return { runId: eligible.runId, startMs: eligible.endMs - leadMs, endMs: eligible.endMs };
}

/** A normal human send may request maintenance of this settled session after its measured cache expires. */
export function expiredIdleCompactionCandidate(
  records: IdleCompactionRecords,
  nowMs: number,
  options?: IdleCompactionWindowOptions,
) {
  const eligible = eligibleIdleCache(records, nowMs, options);
  return eligible !== null && nowMs >= eligible.endMs
    ? { runId: eligible.runId, expiredAtMs: eligible.endMs }
    : null;
}

type MaintenanceSnapshot = Pick<
  ExecutionSnapshot,
  | "bindingId"
  | "bindingGeneration"
  | "conversationId"
  | "projectId"
  | "t3ThreadId"
  | "workspaceIdentity"
  | "modelSelection"
>;

/** A return may maintain only the same frozen binding and provider session context. */
export function isSameIdleCompactionBinding(
  previous: MaintenanceSnapshot,
  incoming: MaintenanceSnapshot,
): boolean {
  const a = previous.workspaceIdentity;
  const b = incoming.workspaceIdentity;
  const equalRoots = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length && left.every((root, index) => root === right[index]);
  return (
    previous.conversationId !== null &&
    previous.conversationId === incoming.conversationId &&
    previous.t3ThreadId === incoming.t3ThreadId &&
    previous.bindingId === incoming.bindingId &&
    previous.bindingGeneration === incoming.bindingGeneration &&
    previous.projectId === incoming.projectId &&
    a.cwd === b.cwd &&
    a.cwdSource === b.cwdSource &&
    equalRoots(a.trackedRoots, b.trackedRoots) &&
    equalRoots(a.extraRoots, b.extraRoots) &&
    previous.modelSelection.effort === incoming.modelSelection.effort &&
    modelSelectionsEqual(previous.modelSelection, incoming.modelSelection)
  );
}
