import {
  CommandId,
  MessageId,
  type ScheduledTaskId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  ScheduledTaskError,
  type ScheduledTask,
  type ScheduledTaskRunNowInput,
} from "@exodus/contracts/legacy-ade";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import type * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import { makeObservationExecution } from "../../../automation/delivery/observationExecution.ts";
import type { readScheduledTaskObservation } from "../../../automation/delivery/scheduledTaskObservation.ts";
import { recordScheduledObservationInTx } from "../../../automation/delivery/webhookObservation.ts";
import type * as ThreadLaunchService from "../../../execution/engine/threads/ThreadLaunchService.ts";
import type * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import {
  planScheduledOccurrences,
  scheduledOccurrenceCoverage,
} from "../../../host/perception/scheduleClockPrimitives.ts";
import type * as DueHint from "../../../platform/clock/DueHint.ts";
import { isMissedFixedTimeRun } from "../../../host/perception/scheduleClockPrimitives.ts";
import {
  dispatchErrorMessage,
  errorMessage,
  isExpectedTarget,
  queuedOccurrence,
  requireDestinationThread,
  resolveThreadMode,
  taskError,
  type ScheduledTaskTarget,
} from "./scheduledTaskExecutionGuards.ts";
import { HELD_OCCURRENCE_ERROR, type makeOccurrenceRecorder } from "./scheduledTaskOccurrence.ts";
import {
  TASK_SCAN_PAGE_SIZE,
  type DueTaskPageOptions,
  type makeScheduledTaskStore,
  iso,
  listDueTasks,
  localNow,
} from "./scheduledTaskStore.ts";
import { deleteImmediatePendingInTx } from "../webhook/webhookDedupe.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);

export class WebhookDeliverySkipped extends Schema.TaggedError<WebhookDeliverySkipped>()(
  "WebhookDeliverySkipped",
  { reason: Schema.String },
) {}

export interface ScheduledTaskRunnerDependencies {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly threadLaunch: ThreadLaunchService.ThreadLaunchService["Service"];
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly serviceScope: Scope.Scope;
  readonly startedAt: string;
  readonly startupDue: Map<ScheduledTaskId, ReadonlySet<string>>;
  readonly provideObservation: <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient | SourceAuthorization.SourceAuthorization>,
  ) => Effect.Effect<A, E>;
  readonly observationExecution: ReturnType<typeof makeObservationExecution>;
  readonly readObservation: (
    task: Pick<ScheduledTask, "id" | "createdAt">,
  ) => Effect.Effect<
    Effect.Success<ReturnType<typeof readScheduledTaskObservation>>,
    ScheduledTaskError
  >;
  readonly listTaskError: (cause: unknown) => ScheduledTaskError;
  readonly store: ReturnType<typeof makeScheduledTaskStore>;
  readonly occurrences: ReturnType<typeof makeOccurrenceRecorder>;
  readonly dueTasks: ReturnType<typeof DueHint.make>;
  readonly notifyChanged: Effect.Effect<void>;
  readonly checkBoundThread: (threadId: ThreadId) => Effect.Effect<void>;
  readonly activeRuns: Ref.Ref<ReadonlySet<ScheduledTaskId>>;
}

export function makeScheduledTaskRunner(deps: ScheduledTaskRunnerDependencies) {
  const {
    sql,
    random,
    threadLaunch,
    threadManagement,
    serviceScope,
    startedAt,
    startupDue,
    provideObservation,
    observationExecution,
    readObservation,
    listTaskError,
    store,
    occurrences,
    dueTasks,
    notifyChanged,
    checkBoundThread,
    activeRuns,
  } = deps;
  const { findTask, loadTask } = store;
  const {
    markRunning,
    releaseStuckRun,
    bindThread,
    persistCompletedRun,
    rescheduleMissedRun,
  } = occurrences;

  const runObservedTask = Effect.fn("ScheduledTaskService.runObservedTask")(function* (
    task: ScheduledTask,
    subscription: NonNullable<
      Effect.Success<ReturnType<typeof readScheduledTaskObservation>>
    >["subscription"],
    now: DateTime.Zoned,
    trigger: "scheduled" | "manual",
  ) {
    const currentTime = iso(now);
    const dueAt = trigger === "scheduled" ? task.nextRunAt : null;
    const schedule = subscription.schedule;
    const plan =
      dueAt === null || schedule === null || schedule.type === "webhook"
        ? undefined
        : planScheduledOccurrences(
            schedule,
            DateTime.makeZonedUnsafe(dueAt, { timeZone: now.zone }),
            now,
          );
    const accepted = yield* sql.withTransaction(
      Effect.gen(function* () {
        const [updated] = yield* sql`
          UPDATE scheduled_tasks
          SET next_run_at = ${plan === undefined ? task.nextRunAt : plan.next === null ? null : iso(plan.next)},
            updated_at = ${currentTime}
          WHERE task_id = ${task.id} AND created_at = ${task.createdAt}
            AND updated_at = ${task.updatedAt} AND next_run_at IS ${task.nextRunAt}
          RETURNING task_id
        `;
        if (
          updated === undefined ||
          subscription.status !== "active" ||
          subscription.sourceKind !== "schedule" ||
          (subscription.projectId !== null && subscription.projectId !== task.projectId)
        )
          return;
        const record = (occurredAt: string, dedupeKey: string, offlineBatch?: string) =>
          recordScheduledObservationInTx({
            subscription,
            dedupeKey,
            now: currentTime,
            occurredAt,
            relayReceivedAt: null,
            summaryTitle: "Scheduled task due",
            payload: {
              scheduledDueAt: plan === undefined ? null : occurredAt,
            },
            group: "schedule",
            offlineBatch,
            coverage:
              plan === undefined ? undefined : scheduledOccurrenceCoverage(plan, occurredAt),
          });
        if (plan !== undefined) {
          for (const due of plan.due) {
            const occurrence = iso(due);
            const offlineBatch = startupDue.get(task.id)?.has(occurrence)
              ? `offline:${startedAt}`
              : undefined;
            yield* record(occurrence, occurrence, offlineBatch);
          }
          return { eventId: null };
        }
        const fact = yield* record(currentTime, `manual:${yield* random.uuidV4()}`);
        return fact.kind === "recorded" ? { eventId: fact.event.eventId } : undefined;
      }),
    );
    if (plan !== undefined && accepted !== undefined) startupDue.delete(task.id);
    yield* notifyChanged;
    let threadId: ThreadId | undefined;
    if (accepted !== undefined) {
      const { eventId } = accepted;
      const deliveries = yield* sql<{ deliveryId: string }>`
        SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
        WHERE subscription_id = ${subscription.subscriptionId} AND channel = 'worker_execution'
          AND status = 'pending'
          AND (${eventId} IS NULL OR EXISTS (
            SELECT 1 FROM json_each(event_ids_json) WHERE value = ${eventId}
          ))
        ORDER BY created_at, delivery_id
      `.pipe(NodeSqliteClient.readOnly);
      for (const { deliveryId } of deliveries) {
        threadId = (yield* observationExecution.dispatch(deliveryId)) ?? threadId;
      }
    }
    return {
      task: (yield* findTask(task.id)) ?? task,
      threadId: threadId ?? null,
      dispatchFailed: false,
    };
  }, provideObservation);

  const runTask = Effect.fn("ScheduledTaskService.runTask")(function* (
    task: ScheduledTask,
    trigger: "scheduled" | "manual" | "webhook",
    webhook?: {
      readonly deliveryId: string;
      readonly prompt: string;
      readonly dispatched: Ref.Ref<boolean>;
    },
    expectedTarget?: ScheduledTaskTarget,
  ) {
    // Read before reserving: nothing between the reservation and its release may fail.
    const startedAtTime = yield* localNow;
    const startedAtIso = iso(startedAtTime);
    let releaseTarget: ScheduledTaskTarget | undefined;
    const run = Effect.gen(function* () {
      // Re-read stale poll snapshots so deleted, paused or postponed tasks cannot fire.
      const active = yield* findTask(task.id);
      if (!isExpectedTarget(active, expectedTarget)) {
        return yield* taskError("The authorized schedule task target changed.", {
          taskId: task.id,
        });
      }
      if (active === null) {
        if (webhook !== undefined) {
          return yield* new WebhookDeliverySkipped({
            reason: "The task was deleted before this delivery ran.",
          });
        }
        if (trigger !== "scheduled") {
          return yield* taskError("Schedule task not found.", { taskId: task.id });
        }
        return { task, threadId: null, dispatchFailed: false };
      }
      if (
        webhook !== undefined &&
        (yield* sql`SELECT 1 FROM scheduled_task_webhook_pending WHERE delivery_id = ${webhook.deliveryId} AND state = 'completed'`.pipe(
          NodeSqliteClient.readOnly,
        )).length > 0
      )
        return {
          task: { ...active, lastRunStatus: "succeeded" as const },
          threadId: null,
          dispatchFailed: false,
        };
      const parsedNextRunAt =
        active.nextRunAt === null ? Option.none() : DateTime.make(active.nextRunAt);
      if (
        trigger === "scheduled" &&
        (!active.enabled ||
          Option.isNone(parsedNextRunAt) ||
          DateTime.toEpochMillis(parsedNextRunAt.value) > DateTime.toEpochMillis(startedAtTime))
      ) {
        return { task: active, threadId: null, dispatchFailed: false };
      }
      const observation = yield* readObservation(active);
      if (observation !== undefined) {
        if (trigger === "webhook") {
          return yield* new WebhookDeliverySkipped({
            reason: "This webhook is now handled by observation execution rules.",
          });
        }
        return yield* runObservedTask(active, observation.subscription, startedAtTime, trigger).pipe(
          Effect.mapError((cause) =>
            taskError("Could not record scheduled observation.", { cause }),
          ),
        );
      }
      // A thread that stays busy would otherwise collect one copy of the
      // prompt per interval. A failed read falls through to the normal send.
      if (
        trigger === "scheduled" &&
        active.schedule.type !== "once" &&
        active.threadId !== null
      ) {
        const occurrence = yield* queuedOccurrence(
          threadManagement,
          active.id,
          ThreadId.make(active.threadId),
        ).pipe(Effect.orElseSucceed(() => null));
        if (occurrence !== null) {
          yield* rescheduleMissedRun(
            active,
            startedAtTime,
            "previous occurrence still queued",
            occurrence === "held" ? HELD_OCCURRENCE_ERROR : undefined,
          );
          return { task: active, threadId: null, dispatchFailed: false };
        }
      }
      // Reject queued deliveries after pause, same-id recreation or trigger changes.
      if (webhook !== undefined) {
        const reason =
          active.createdAt !== task.createdAt
            ? "The task was replaced before this delivery ran."
            : active.schedule.type !== "webhook"
              ? "The task's trigger changed before this delivery ran."
              : !active.enabled
                ? "The task was paused before this delivery ran."
                : null;
        if (reason !== null) return yield* new WebhookDeliverySkipped({ reason });
      }

      const target = {
        projectId: active.projectId,
        threadId: active.threadId,
        createdAt: active.createdAt,
      } satisfies ScheduledTaskTarget;
      const reserve = markRunning(active.id, startedAtIso, webhook?.deliveryId, target);
      yield* Effect.gen(function* () {
        if (webhook === undefined) yield* reserve;
        else
          yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* reserve;
                // Coalesced windows stay pending-running until completion; immediate deliveries
                // hand off durability to scheduled_tasks.last_run_status = 'running'.
                yield* deleteImmediatePendingInTx(webhook.deliveryId).pipe(
                  Effect.provideService(SqlClient.SqlClient, sql),
                );
                yield* sql`UPDATE scheduled_task_webhook_pending SET state = 'running'
                  WHERE delivery_id = ${webhook.deliveryId} AND coalesce_key NOT LIKE 'immediate:%'`;
              }),
            )
            .pipe(
              Effect.mapError((cause) =>
                taskError("Could not start webhook run.", { taskId: task.id, cause }),
              ),
            );
        releaseTarget = target;
      }).pipe(Effect.uninterruptible);

      yield* notifyChanged;

      const fireKey =
        webhook === undefined
          ? `${active.id}:${DateTime.toEpochMillis(startedAtTime)}:${trigger}`
          : `${active.id}:webhook:${webhook.deliveryId}`;
      const commandId = CommandId.make(`scheduled-task:${fireKey}`);
      const messageId = MessageId.make(`scheduled-task-message:${fireKey}`);
      const prompt = webhook?.prompt ?? active.prompt;
      const threadMode = resolveThreadMode(
        { threadId: active.threadId, threadMode: active.threadMode },
        active,
      );

      const sendBound = Effect.fn("ScheduledTaskService.sendBound")(function* (
        threadId: ThreadId,
      ) {
        const projectId = active.projectId;
        yield* requireDestinationThread(sql, threadManagement, threadId, projectId, active.id);
        yield* threadManagement.sendToThread({
          projectId,
          commandId,
          threadId,
          messageId,
          scheduledTaskId: active.id,
          text: prompt,
          attachments: [],
          mode: "queue",
          ...(threadMode === "fresh_session" ? { freshContext: true } : {}),
          createdBy: active.createdBy,
          creationSource: active.creationSource,
        });
        return threadId;
      });

      // Capture defects and interrupts too so dispatch failures still reach markCompleted.
      const result =
        active.threadId === null
          ? yield* Effect.exit(
              threadLaunch
                .launch({
                  commandId,
                  projectId: active.projectId,
                  title: active.title,
                  modelSelection: active.modelSelection,
                  runtimeMode: active.runtimeMode,
                  interactionMode: active.interactionMode,
                  workspaceStrategy: active.workspaceStrategy,
                  initialMessage: {
                    messageId,
                    scheduledTaskId: active.id,
                    text: prompt,
                    attachments: [],
                  },
                  createdBy: active.createdBy,
                  creationSource: active.creationSource,
                })
                .pipe(
                  Effect.map((launched) => launched.threadId),
                  Effect.tap((threadId) =>
                    Effect.gen(function* () {
                      if (threadMode === "new_thread") return;
                      const bound = yield* bindThread(active, threadId, startedAtIso).pipe(
                        Effect.tap((isBound) =>
                          Effect.sync(() => {
                            if (isBound) target.threadId = threadId;
                          }),
                        ),
                        Effect.uninterruptible,
                      );
                      if (bound) yield* checkBoundThread(threadId);
                    }),
                  ),
                ),
            )
          : yield* Effect.exit(sendBound(active.threadId));

      const runSucceeded = result._tag === "Success";
      if (webhook !== undefined && runSucceeded) yield* Ref.set(webhook.dispatched, true);
      const lastRunError = runSucceeded ? null : dispatchErrorMessage(result.cause);
      const threadId = runSucceeded ? result.value : null;
      const recorded = yield* persistCompletedRun({
        taskId: task.id,
        active,
        target,
        expectedTarget,
        startedAtTime,
        startedAtIso,
        messageId,
        webhookDeliveryId: webhook?.deliveryId,
        runSucceeded,
        threadId,
        lastRunError,
        serviceScope,
      });
      // The stored row can belong to a replacement, so report this dispatch separately.
      return { task: recorded, threadId, dispatchFailed: !runSucceeded };
    }).pipe(
      Effect.onError((cause) =>
        releaseTarget === undefined
          ? Effect.void
          : releaseStuckRun(
              task.id,
              releaseTarget,
              startedAtIso,
              errorMessage(cause),
              webhook?.deliveryId,
            ),
      ),
    );

    // Reserve and release as one bracket so an interrupt cannot leave the task marked busy.
    return yield* Effect.acquireUseRelease(
      Ref.modify(activeRuns, (active) => {
        if (active.has(task.id)) return [false, active] as const;
        const next = new Set(active);
        next.add(task.id);
        return [true, next] as const;
      }),
      (reserved) =>
        reserved
          ? run
          : trigger !== "scheduled"
            ? Effect.fail(taskError("Schedule task is already running.", { taskId: task.id }))
            : Effect.succeed({ task, threadId: null, dispatchFailed: false }),
      (reserved) =>
        reserved
          ? Ref.update(activeRuns, (active) => {
              const next = new Set(active);
              next.delete(task.id);
              return next;
            })
          : Effect.void,
    ).pipe(
      Effect.catchTags({
        SqlError: (cause) =>
          Effect.fail(taskError("Could not run schedule task.", { taskId: task.id, cause })),
      }),
    );
  });

  const runDueTasks = Effect.fn("ScheduledTaskService.runDueTasks")(function* () {
    const now = yield* localNow;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* dueTasks.isIdle(nowMs)) return;
    const readVersion = yield* dueTasks.version;
    const [next] = yield* sql<{ next_run_at: string | null }>`
      SELECT MIN(next_run_at) AS next_run_at FROM scheduled_tasks
      WHERE enabled = 1 AND next_run_at IS NOT NULL AND last_run_status <> 'running'
    `.pipe(NodeSqliteClient.readOnly, Effect.mapError(listTaskError));
    // Compare as text like listDueTasks: expanded years (`+011533-…`) sort first but parse far ahead.
    const nextDue = next?.next_run_at ?? null;
    if (nextDue === null || nextDue > iso(now)) {
      const nextDueAt = nextDue === null ? Infinity : Date.parse(nextDue);
      if (nextDueAt > nowMs) yield* dueTasks.record(readVersion, nextDueAt, nowMs);
      return;
    }
    let after: DueTaskPageOptions["after"];
    do {
      const page = yield* listDueTasks(now, { limit: TASK_SCAN_PAGE_SIZE, after }).pipe(
        Effect.mapError(listTaskError),
      );
      for (const task of page.tasks) {
        if (task.nextRunAt === null) continue;
        const dueAt = DateTime.makeUnsafe(task.nextRunAt);
        const run: Effect.Effect<void, ScheduledTaskError | WebhookDeliverySkipped> =
          isMissedFixedTimeRun(task.schedule, dueAt, now) &&
          (yield* readObservation(task)) === undefined
            ? rescheduleMissedRun(
                task,
                now,
                "missed",
                "Missed a scheduled run because the server was not running at that time.",
              )
            : runTask(task, "scheduled").pipe(Effect.asVoid);
        yield* run.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Scheduled task run failed", { taskId: task.id, cause }),
          ),
        );
      }
      after = page.next;
    } while (after !== undefined);
  });

  const runNow = Effect.fn("ScheduledTaskService.runNow")(function* (
    input: ScheduledTaskRunNowInput,
    expectedTarget?: ScheduledTaskTarget,
  ) {
    const task = yield* loadTask(input.id);
    if (!isExpectedTarget(task, expectedTarget)) {
      return yield* taskError("The authorized schedule task target changed.", {
        taskId: input.id,
      });
    }
    if (task.schedule.type === "webhook") {
      return yield* taskError("Webhook tasks run when their URL receives a request.", {
        taskId: input.id,
      });
    }
    return yield* runTask(task, "manual", undefined, expectedTarget ?? task).pipe(
      Effect.mapError((cause) =>
        isScheduledTaskError(cause)
          ? cause
          : taskError("Could not run schedule task.", { taskId: input.id, cause }),
      ),
    );
  });

  return {
    runObservedTask,
    runTask,
    runNow,
    runDueTasks,
  };
}
