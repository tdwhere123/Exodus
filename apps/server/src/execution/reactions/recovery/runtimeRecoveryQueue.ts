import { CommandId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import type * as EffectOutbox from "../../outbox/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { restartContinuationBlocked, restartStopRequested } from "../RestartContinuation.ts";
import {
  isBufferedProviderNotification,
  queuedRunsInDeliveryOrder,
} from "../../kernel/queue/queueOrder.ts";
import { neverStarted } from "../../policy/messages/RestartBackgroundNote.ts";
import { ProviderRuntimeRecoveryError } from "./runtimeRecoveryError.ts";
import { MAX_RESENDS } from "./runtimeRecoveryDecisions.ts";
import type { captureRuntimeRecoveryDependencies } from "./runtimeRecoveryDependencies.ts";
import type { prepareRecoveryProjection } from "./runtimeRecoveryProjection.ts";

const readRecoveryQueuePrompts = (
  projections: Pick<ProjectionStoreV2["Service"], "getThreadRecords">,
  threadId: ThreadId,
  runIds: ReadonlyArray<RunId>,
) =>
  runIds.length === 0
    ? Effect.succeed([])
    : projections
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["user_message"],
          turnItemRunIds: runIds,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({
                operation: "read-projections",
                threadId,
                cause,
              }),
          ),
          Effect.map(({ turnItems }) => turnItems),
        );

type QueueContext = Pick<
  Effect.Success<ReturnType<typeof captureRuntimeRecoveryDependencies>>,
  "projections" | "outbox"
> &
  Pick<
    Effect.Success<ReturnType<typeof prepareRecoveryProjection>>,
    | "now"
    | "projection"
    | "continueAfterRestart"
    | "runs"
    | "commandId"
    | "allocateEventId"
    | "events"
  >;

// These queue phases share the reconcileProjection span and append events in order.
const classifyPrompts = Effect.fnUntraced(function* ({
  runs,
  projection,
  projections,
  continueAfterRestart,
}: QueueContext) {
  const unstartedRuns = runs.filter(
    (run) =>
      run.status === "starting" &&
      neverStarted(run) &&
      !projection.providerTurns.some((turn) => turn.runAttemptId === run.activeAttemptId) &&
      !projection.runtimeRequests.some(
        (request) =>
          request.status === "pending" &&
          projection.nodes.some((node) => node.id === request.nodeId && node.runId === run.id),
      ),
  );
  const queuedRuns = projection.runs.filter((run) => run.status === "queued");
  const pendingRuns = [...unstartedRuns, ...queuedRuns];
  const queuedMessages =
    pendingRuns.length === 0
      ? []
      : [
          ...(yield* projections
            .getMessagesById(
              projection.thread.id,
              pendingRuns.map((run) => run.userMessageId),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderRuntimeRecoveryError({
                    operation: "read-projections",
                    threadId: projection.thread.id,
                    cause,
                  }),
              ),
            )).values(),
        ];
  const bufferedMessageIds = new Set(
    queuedMessages.filter(isBufferedProviderNotification).map((message) => message.id),
  );
  const retryableMessageIds = new Set(
    queuedMessages
      .filter(
        (message) =>
          message.createdBy === "user" &&
          message.scheduledTaskId === undefined &&
          message.notification === undefined &&
          message.delegatedCompletion === undefined,
      )
      .map((message) => message.id),
  );
  // A saved user message the provider never accepted stays available through the held queue.
  const retryableRuns = unstartedRuns.filter((run) => retryableMessageIds.has(run.userMessageId));
  // Nobody reviews a delegated, agent-sent or scheduled prompt, so it is sent again instead.
  const unattendedRuns = continueAfterRestart
    ? unstartedRuns.filter((run) =>
        queuedMessages.some(
          (message) =>
            message.id === run.userMessageId &&
            !retryableMessageIds.has(message.id) &&
            message.notification === undefined &&
            message.delegatedCompletion === undefined &&
            (message.scheduledTaskId !== undefined || message.creationSource === "mcp"),
        ),
      )
    : [];
  return { retryableRuns, queuedRuns, unattendedRuns, bufferedMessageIds, retryableMessageIds };
});
type RecoveryPrompts = Effect.Success<ReturnType<typeof classifyPrompts>>;

const planResends = Effect.fnUntraced(function* (
  { projection, projections, now, outbox, commandId }: QueueContext,
  unattendedRuns: RecoveryPrompts["unattendedRuns"],
) {
  const resentRuns: Array<ExecutionThreadProjection["runs"][number]> = [];
  const resends: Array<EffectOutbox.PendingExecutionEffect> = [];
  for (const run of unattendedRuns) {
    if (
      restartContinuationBlocked(projection, run, now, false) ||
      (yield* restartStopRequested(projections.getThreadRecords, projection.thread, run).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderRuntimeRecoveryError({
              operation: "read-projections",
              threadId: projection.thread.id,
              cause,
            }),
        ),
      ))
    )
      continue;
    const resendCommandId = CommandId.make(`command:restart-resend:${run.id}`);
    const earlierResends = yield* outbox.listByCommandId(resendCommandId).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderRuntimeRecoveryError({
            operation: "reconcile",
            threadId: projection.thread.id,
            cause,
          }),
      ),
    );
    // A prompt whose start keeps crashing the server would otherwise be sent forever.
    if (earlierResends.filter((effect) => effect.attemptCount > 0).length >= MAX_RESENDS) {
      yield* Effect.logWarning("Not resending a prompt that restarts cut too many times", {
        threadId: projection.thread.id,
        runId: run.id,
      });
      continue;
    }
    resentRuns.push(run);
    resends.push({
      id: `effect:restart-resend:${run.id}:${commandId}`,
      commandId: resendCommandId,
      threadId: projection.thread.id,
      request: { type: "provider-turn.start", runId: run.id },
    });
  }
  return { resentRuns, resends };
});

const restoreQueuedRuns = Effect.fnUntraced(function* (
  { events, allocateEventId, projection, now, projections, runs }: QueueContext,
  { retryableRuns, retryableMessageIds, queuedRuns, bufferedMessageIds }: RecoveryPrompts,
  resentRuns: ReadonlyArray<ExecutionThreadProjection["runs"][number]>,
) {
  for (const run of resentRuns) {
    events.push({
      id: yield* allocateEventId(),
      type: "run.updated",
      threadId: projection.thread.id,
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: run,
    });
  }
  const keptRuns = [...retryableRuns, ...resentRuns];
  for (const run of keptRuns) {
    for (const attempt of projection.attempts.filter(
      (candidate) => candidate.id === run.activeAttemptId && candidate.status === "running",
    )) {
      events.push({
        id: yield* allocateEventId(),
        type: "run-attempt.updated",
        threadId: projection.thread.id,
        runId: run.id,
        nodeId: attempt.rootNodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...attempt, status: "pending", startedAt: null },
      });
    }
    for (const node of projection.nodes.filter(
      (candidate) => candidate.id === run.rootNodeId && candidate.status === "running",
    )) {
      events.push({
        id: yield* allocateEventId(),
        type: "node.updated",
        threadId: projection.thread.id,
        runId: run.id,
        nodeId: node.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...node, status: "pending", startedAt: null },
      });
    }
  }
  const retryableItems = yield* readRecoveryQueuePrompts(
    projections,
    projection.thread.id,
    retryableRuns.map((run) => run.id),
  );
  for (const item of retryableItems) {
    if (item.type !== "user_message" || !retryableMessageIds.has(item.messageId)) continue;
    events.push({
      id: yield* allocateEventId(),
      type: "turn-item.updated",
      threadId: projection.thread.id,
      ...(item.runId === null ? {} : { runId: item.runId }),
      occurredAt: now,
      payload: {
        ...item,
        inputIntent: "queued_turn",
        status: "pending",
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      },
    });
  }
  const remainingRuns = runs.filter((run) => !keptRuns.some((kept) => kept.id === run.id));
  const pausedByUser = projection.thread.queuePause?.hold?.reason === "user_stop";
  const heldRuns = [...retryableRuns, ...queuedRunsInDeliveryOrder({ runs: queuedRuns })];
  for (const [index, run] of heldRuns.entries()) {
    if (bufferedMessageIds.has(run.userMessageId)) {
      remainingRuns.push(run);
      continue;
    }
    // A normal, already queued user turn is blocked by the persisted explicit stop.
    // Adding a recovery hold here would make the later versioned Resume skip it.
    const keepUserPauseAsOnlyHold =
      pausedByUser &&
      run.status === "queued" &&
      run.queueHeld !== true &&
      retryableMessageIds.has(run.userMessageId);
    if ((run.queueHeld === true || keepUserPauseAsOnlyHold) && retryableRuns.length === 0) continue;
    events.push({
      id: yield* allocateEventId(),
      type: "run.updated",
      threadId: projection.thread.id,
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        ...run,
        status: "queued",
        ...(!keepUserPauseAsOnlyHold ? { queueHeld: true } : {}),
        ...(retryableRuns.length === 0 ? {} : { queuePosition: index + 1 }),
      },
    });
  }
  return remainingRuns;
});

export const reconcileRecoveryQueue = Effect.fnUntraced(function* (context: QueueContext) {
  const { projection, events, allocateEventId, now, commandId, projections } = context;
  const prompts = yield* classifyPrompts(context);
  const { resends, resentRuns } = yield* planResends(context, prompts.unattendedRuns);
  const remainingRuns = yield* restoreQueuedRuns(context, prompts, resentRuns);
  const unsentResumeRunIds = remainingRuns.flatMap((run) =>
    run.startedAt === null && run.usageLimitContinuationOfRunId !== undefined ? [run.id] : [],
  );
  const limitRecovery = projection.thread.limitRecovery;
  // The unsent resume spent the worker's request id, so a fresh one lets it send again. An
  // untagged resume from an older server stays cancelled: its copy couldn't be hidden.
  if (limitRecovery?.autoResume === true && unsentResumeRunIds.length > 0) {
    events.push({
      id: yield* allocateEventId(),
      type: "thread.metadata-updated",
      threadId: projection.thread.id,
      occurredAt: now,
      payload: {
        ...projection.thread,
        limitRecovery: { ...limitRecovery, requestId: commandId },
        updatedAt: now,
      },
    });
  }
  // The worker sends the auto-resume again, so the unsent copy leaves the transcript the way
  // cancelled queued input does.
  const unsentResumePrompts = yield* readRecoveryQueuePrompts(
    projections,
    projection.thread.id,
    unsentResumeRunIds,
  );
  const unsentResumePromptIds = new Set(unsentResumePrompts.map((item) => item.id));
  for (const item of unsentResumePrompts) {
    if (item.type !== "user_message") continue;
    const active =
      item.status === "pending" || item.status === "running" || item.status === "waiting";
    events.push({
      id: yield* allocateEventId(),
      type: "turn-item.updated",
      threadId: projection.thread.id,
      ...(item.runId === null ? {} : { runId: item.runId }),
      occurredAt: now,
      payload: {
        ...item,
        ...(active ? { status: "cancelled", completedAt: now } : {}),
        inputIntent: "queued_turn",
        updatedAt: now,
      },
    });
  }
  return { resends, unsentResumeRunIds, unsentResumePromptIds, remainingRuns };
});
