import {
  isPlainTextQueuedMessage,
  isCompactionCommandMessage,
  queuedMessageForSteer,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ProviderCapabilities,
} from "@exodus/contracts/execution";
import type { ChatAttachment } from "@exodus/contracts/content";
import type { DomainProjectionSnapshot } from "@exodus/contracts/protocol/projection";
import { copySorted } from "@exodus/shared/Array";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { compactionBlocksSteering } from "../../../conversation/composer/composerDispatch.ts";
import type { ThreadStructure } from "../projection/models.ts";

type Projection = ThreadStructure;
type Run = Projection["runs"][number];
type Message = Projection["messages"][number];
type ProviderSession = Projection["providerSessions"][number];
type DomainQueueRun = NonNullable<DomainProjectionSnapshot["executionRuns"]>[number]["run"];
// Private Room projections still provide the full field. Queue controls only test presence.
type QueueRun = Omit<DomainQueueRun, "outputSchema"> & {
  readonly outputSchema?: Run["outputSchema"] | true;
};
type QueueProjection = Omit<Projection, "runs"> & { readonly runs: ReadonlyArray<QueueRun> };

const ACTIVE_RUN_STATUSES = new Set<Run["status"]>(["preparing", "starting", "running", "waiting"]);
const MERGE_BACK_RUN_STATUSES = new Set<Run["status"]>(["waiting", "completed"]);
const MERGE_BACK_BLOCKING_RUN_STATUSES = new Set<Run["status"]>([
  "preparing",
  "starting",
  "running",
]);

export interface QueuedThreadRun {
  readonly run: QueueRun;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly messageId: Message["id"];
  readonly editable: boolean;
  readonly context?: Message["context"];
  /** Carries the attribution a sent message shows: automation or agent sender. */
  readonly message?: Message;
}

export interface ThreadQueueWorkflowState {
  readonly activeRun: QueueRun | null;
  readonly queuedRuns: ReadonlyArray<QueuedThreadRun>;
  readonly isHeld: boolean;
  readonly canPromoteToSteer: boolean;
  readonly canSendNow: boolean;
}

export function resolveActiveThreadRun<R extends Pick<Run, "status">>(projection: {
  readonly runs: ReadonlyArray<R>;
}): R | null {
  return projection.runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status)) ?? null;
}

/**
 * A successfully finished provider turn remains in `waiting` while its
 * checkpoint is captured. Keep that newest turn available for merge-back
 * instead of falling through to an older fully checkpointed run.
 */
export function resolveLatestMergeBackRun(projection: Projection): Run | null {
  const latestProviderFinishedRun = projection.runs.reduce<Run | null>(
    (latest, run) =>
      MERGE_BACK_RUN_STATUSES.has(run.status) && (latest === null || run.ordinal > latest.ordinal)
        ? run
        : latest,
    null,
  );
  if (latestProviderFinishedRun === null) return null;

  const hasNewerActiveRun = projection.runs.some(
    (run) =>
      run.ordinal > latestProviderFinishedRun.ordinal &&
      MERGE_BACK_BLOCKING_RUN_STATUSES.has(run.status),
  );
  return hasNewerActiveRun ? null : latestProviderFinishedRun;
}

function resolveThreadProviderSession(projection: QueueProjection): ProviderSession | null {
  const activeRun = resolveActiveThreadRun(projection);
  const providerThreadId = activeRun?.providerThreadId ?? projection.thread.activeProviderThreadId;
  const activeProviderThread =
    providerThreadId === null
      ? null
      : (projection.providerThreads.find((thread) => thread.id === providerThreadId) ?? null);
  const attachedProviderThread =
    activeProviderThread ??
    projection.providerThreads.find(
      (thread) => thread.appThreadId === projection.thread.id && thread.providerSessionId !== null,
    ) ??
    null;
  const sessionId = attachedProviderThread?.providerSessionId ?? null;
  if (sessionId !== null) {
    return projection.providerSessions.find((session) => session.id === sessionId) ?? null;
  }
  return (
    projection.providerSessions.findLast(
      (session) => session.status !== "stopped" && session.status !== "error",
    ) ?? null
  );
}

export function threadSteersDuringCompaction(projection: Projection | null | undefined): boolean {
  if (projection == null) return false;
  return (
    resolveThreadProviderSession(projection)?.capabilities.turns.activeSteeringDuringCompaction ===
    true
  );
}

function supportsSteering(turns: OrchestrationV2ProviderCapabilities["turns"]): boolean {
  return (
    turns.supportsActiveSteering ||
    (turns.supportsInterrupt && turns.supportsSteeringByInterruptRestart)
  );
}

export function threadCanSteer(
  projection: Projection | null,
  input: {
    readonly compactCommandIsActive: boolean;
    readonly compactionRunning: boolean;
    readonly activeRunId: Run["id"] | null | undefined;
  },
): boolean {
  const turns = projection && resolveThreadProviderSession(projection)?.capabilities.turns;
  // A steer submitted before the session attaches can wait for its provider turn.
  if (turns && !supportsSteering(turns)) return false;
  return !compactionBlocksSteering({
    compactCommandIsActive: input.compactCommandIsActive,
    compactionRunning: input.compactionRunning,
    steersDuringCompaction: turns?.activeSteeringDuringCompaction === true,
    run: projection?.runs.find((run) => run.id === input.activeRunId),
    messages: projection?.messages,
  });
}

export function threadSupportsProviderHandoff(projection: Projection | null | undefined): boolean {
  if (projection == null) return false;
  const session = resolveThreadProviderSession(projection);
  if (session !== null) {
    return session.capabilities.sessions.supportsProviderSwitchingViaHandoff;
  }
  if (resolveActiveThreadRun(projection) !== null) return false;
  if (projection.runs.length === 0) return true;

  // Detaching a stopped session removes it from the projection. The server still
  // hands off from saved app history, which needs the source provider thread but
  // not its native ref.
  return projection.providerThreads.some(
    (thread) =>
      thread.id === projection.thread.activeProviderThreadId &&
      thread.appThreadId === projection.thread.id &&
      thread.providerInstanceId === projection.thread.modelSelection.instanceId,
  );
}

function isAutomaticDelivery(message: Message | undefined): boolean {
  return message?.delegatedCompletion !== undefined || message?.notification !== undefined;
}

export function getUserQueuedThreadRuns<
  R extends Pick<Run, "status" | "userMessageId">,
>(projection: {
  readonly runs: ReadonlyArray<R>;
  readonly messages: Projection["messages"];
}): ReadonlyArray<R> {
  if (!projection.runs.some((run) => run.status === "queued")) return [];

  const automaticCompletionMessageIds = new Set(
    projection.messages.filter(isAutomaticDelivery).map((message) => message.id),
  );
  return projection.runs.filter(
    (run) => run.status === "queued" && !automaticCompletionMessageIds.has(run.userMessageId),
  );
}

export interface ThreadQueueEntry {
  readonly run: QueueRun;
  readonly message: Message | undefined;
  /** An unstarted plain user message that can be edited where it waits. */
  readonly hasEditableText: boolean;
  readonly canSteer: boolean;
  /** A delegated completion or notification the host queued, not the user. */
  readonly automatic: boolean;
}

export interface ThreadQueue {
  readonly activeRun: QueueRun | null;
  readonly activeRunCanSteer: boolean;
  /** Every queued run, automatic deliveries included, in the host's delivery order. */
  readonly entries: ReadonlyArray<ThreadQueueEntry>;
  readonly userPaused: boolean;
}

/**
 * The host delivers queued runs by ordinal and accepts a steer for a running attempt
 * before its provider turn attaches, so neither waits on `queuePosition` or a provider
 * turn. A held queue still accepts a sent steer; only promotion is refused while held.
 */
export function deriveThreadQueue(projection: QueueProjection): ThreadQueue {
  const activeRun = resolveActiveThreadRun(projection);
  const messageById = new Map(projection.messages.map((message) => [message.id, message]));
  const activeMessage = activeRun ? messageById.get(activeRun.userMessageId) : undefined;
  const turns = resolveThreadProviderSession(projection)?.capabilities.turns;
  const entries = copySorted(
    projection.runs.filter((run) => run.status === "queued"),
    (left, right) => left.ordinal - right.ordinal,
  ).map((run) => {
    const message = messageById.get(run.userMessageId);
    return {
      run,
      message,
      hasEditableText: run.startedAt === null && isPlainTextQueuedMessage(message),
      canSteer: queuedMessageForSteer(run, message)?.role === "user",
      automatic: isAutomaticDelivery(message),
    };
  });
  return {
    activeRun,
    activeRunCanSteer:
      activeRun?.status === "running" &&
      activeRun.activeAttemptId !== null &&
      !(activeMessage !== undefined && isCompactionCommandMessage(activeMessage)) &&
      (turns === undefined || supportsSteering(turns)),
    entries,
    userPaused: projection.thread.queuePause?.hold != null,
  };
}

export function deriveThreadQueueWorkflowState(
  projection: QueueProjection,
  resolve: MFunctionType = mFallback,
): ThreadQueueWorkflowState {
  const queue = deriveThreadQueue(projection);
  const queuedRuns = queue.entries
    .filter((entry) => !entry.automatic)
    .map(({ run, message, hasEditableText }) => ({
      run,
      text: message?.text ?? resolve(msg("Queued message")),
      attachments: message?.attachments ?? [],
      messageId: run.userMessageId,
      editable: hasEditableText && run.outputSchema === undefined,
      ...(message?.context ? { context: message.context } : {}),
      ...(message ? { message } : {}),
    }));

  return {
    activeRun: queue.activeRun,
    queuedRuns,
    isHeld:
      queue.userPaused ||
      projection.runs.some((run) => run.status === "queued" && run.queueHeld === true),
    canSendNow:
      !queue.userPaused &&
      queue.activeRun === null &&
      projection.thread.archivedAt == null &&
      projection.thread.deletedAt == null,
    canPromoteToSteer: !queue.userPaused && queue.activeRunCanSteer,
  };
}

export function canForkProjectedAssistantItem(input: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly capabilities?: OrchestrationV2ProviderCapabilities | undefined;
}): boolean {
  const item = input.projectedItem.item;
  if (item.type !== "assistant_message" || item.runId === null || item.status !== "completed") {
    return false;
  }
  if (input.capabilities === undefined) {
    // Historical and inherited rows may outlive their provider-session record.
    // Keep the portable server-side fallback available when capability evidence
    // is absent; a known incapable provider is rejected below.
    return true;
  }
  const capabilities = input.capabilities;
  const canForkNatively =
    capabilities.threads.canForkThread &&
    capabilities.threads.canForkFromTurn &&
    capabilities.identity.nativeThreadIds === "strong";
  return canForkNatively || capabilities.context.supportsFullThreadHandoff;
}
