import {
  CommandId,
  MessageId,
  ScheduledTaskId,
  ThreadId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@exodus/contracts/content";
import {
  ScheduledTask,
  ScheduledTaskError,
  ScheduledTaskWebhookDeliveryId,
  scheduledTaskThreadMode,
  type ScheduledTaskDeleteInput,
  type ScheduledTaskDeleteResult,
  type ScheduledTaskGetWebhookDeliveryInput,
  type ScheduledTaskGetWebhookDeliveryResult,
  type ScheduledTaskListWebhookDeliveriesInput,
  type ScheduledTaskListWebhookDeliveriesResult,
  type ScheduledTaskRotateWebhookTokenInput,
  type ScheduledTaskWebhookDeliveryOutcome,
  type ScheduledTaskWebhookFilter,
  type ScheduledTaskListResult,
  type ScheduledTaskMutationResult,
  type ScheduledTaskRunNowInput,
  type ScheduledTaskRunNowResult,
  type ScheduledTaskSetEnabledInput,
  type ScheduledTaskUpsertInput,
} from "@exodus/contracts/legacy-ade";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Exit from "effect/Exit";
import * as Duration from "effect/Duration";
import * as Metric from "effect/Metric";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as ThreadLaunchService from "../../../execution/engine/threads/ThreadLaunchService.ts";
import * as ManagedProjectFolders from "../../../workspace/project/store/ManagedProjectFolders.ts";
import * as Metrics from "../../../platform/observability/Metrics.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as SecretRequests from "../../../access/secrets/SecretRequests.ts";
import * as DueHint from "../../../platform/clock/DueHint.ts";
import * as Scheduler from "../../../platform/clock/Scheduler.ts";
import * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  makeObservationExecution,
  ObservationExecutionAdmission,
} from "../../../automation/delivery/observationExecution.ts";
import { makeScheduledObservation } from "../../../automation/delivery/scheduledObservation.ts";
import {
  planScheduledOccurrences,
  scheduledOccurrenceCoverage,
} from "../../../host/perception/scheduleClockPrimitives.ts";
import {
  bindScheduledTaskOwnerInTx,
  readScheduledTaskObservation,
  retireScheduledTaskObservationInTx,
} from "../../../automation/delivery/scheduledTaskObservation.ts";
import {
  drainCommittedWebhookObservations,
  ingestFirstClassWebhook,
  recordScheduledObservationInTx,
  recordScheduledWebhookInTx,
} from "../../../automation/delivery/webhookObservation.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { isMissedFixedTimeRun, isSameSchedule } from "./Schedule.ts";
import { renderWebhookPrompt, type WebhookRequest } from "../webhook/webhookTemplate.ts";
import {
  acceptWebhookDedupe,
  acceptImmediateWebhookDedupe,
  addImmediateWebhookQueueEntry,
  releaseWebhookReplay,
  countQueuedPendingWebhooks,
  deleteImmediatePendingInTx,
  emptyImmediateWebhookQueueState,
  claimRelayDeliveryInTx,
  dedupeError,
  enqueueImmediateWebhookPending,
  preparePendingWebhookEntry,
  releaseFailedWebhookDeliveryInTx,
  releaseRelayDeliveryInTx,
  removeImmediateWebhookQueueEntry,
} from "../webhook/webhookDedupe.ts";
import { describeFailedWebhookFilter, findFailedWebhookFilter } from "../webhook/webhookFilter.ts";
import { constantTimeEquals, verifyWebhookSignature } from "../webhook/webhookVerification.ts";
import { makeWebhookDeliveryLog, PROMPT_TOO_LONG } from "../webhook/webhookDeliveryLog.ts";
import {
  dispatchErrorMessage,
  errorMessage,
  isExpectedTarget,
  queuedOccurrence,
  requireDestinationThread,
  resolveThreadMode,
  taskError,
  verifyScheduledDestinationThread,
  type ScheduledTaskTarget,
} from "./scheduledTaskExecutionGuards.ts";
import {
  RUN_TARGET_CHANGED,
  ScheduledTaskWebhookOrigin,
  decodeTaskId,
  decodeScheduleJson,
  type ScheduledTaskRow,
  TASK_SCAN_PAGE_SIZE,
  taskScanColumns,
  iso,
  localNow,
  loadStartupDueOccurrences,
  nextRunAt,
  nextRunAfterRun,
  requireFutureOnce,
  decodeRow,
  type DueTaskPageOptions,
  listDueTasks,
  makeScheduledTaskStore,
} from "./scheduledTaskStore.ts";
import { HELD_OCCURRENCE_ERROR, makeOccurrenceRecorder } from "./scheduledTaskOccurrence.ts";

export {
  WEBHOOK_ROUTE_PREFIX,
  relayHookBaseUrl,
  ScheduledTaskWebhookOrigin,
  listDueTasks,
} from "./scheduledTaskStore.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);
const WEBHOOK_DEDUPE_LOG_PER_MINUTE = 10;
const WEBHOOK_FILTERED_LOG_PER_MINUTE = 10;
const WEBHOOK_MAX_QUEUED_PER_TASK = 20;
// Enforce the relay's per-task/minute limit here too; tunnel hostnames are public.
const WEBHOOK_RATE_LIMIT_PER_MINUTE = 60;

class WebhookDeliverySkipped extends Schema.TaggedError<WebhookDeliverySkipped>()(
  "WebhookDeliverySkipped",
  { reason: Schema.String },
) {}

interface RateWindow {
  readonly accepted: ReadonlyArray<{ readonly at: number }>;
  readonly rejectedLogged: boolean;
}

export interface WebhookTriggerRequest extends WebhookRequest {
  readonly hookId: string;
  readonly token: string;
  readonly body: Uint8Array;
  readonly relayDeliveryId?: string;
  readonly receivedAt?: string;
}

export type WebhookDeliveryOutcome =
  | "accepted"
  | "duplicate"
  | "coalesced"
  | "prompt_too_long"
  | "queue_full"
  | "rate_limited"
  | "disabled"
  | "rejected_signature"
  | "expired"
  | "filtered"
  | "not_found"
  | "error";

export type WebhookTriggerResult =
  | {
      readonly _tag: "accepted";
      readonly deliveryId: ScheduledTaskWebhookDeliveryId;
      readonly outcome: "accepted" | "duplicate" | "coalesced" | "prompt_too_long" | "filtered";
    }
  | { readonly _tag: "not_found" }
  | { readonly _tag: "rejected_signature" }
  | { readonly _tag: "disabled" }
  | {
      readonly _tag: "rate_limited";
      readonly outcome: "rate_limited" | "queue_full";
    }
  | { readonly _tag: "expired" };

const webhookFilters = (filters: ReadonlyArray<ScheduledTaskWebhookFilter> | undefined) =>
  filters?.length ? { filters } : {};

export class ScheduledTaskService extends Context.Service<
  ScheduledTaskService,
  {
    readonly list: () => Effect.Effect<ScheduledTaskListResult, ScheduledTaskError>;
    readonly subscribeList: () => Stream.Stream<ScheduledTaskListResult, ScheduledTaskError>;
    readonly upsert: (
      input: ScheduledTaskUpsertInput,
      expectedTarget?: ScheduledTaskTarget,
      owner?: ExecutionCallerContext,
    ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
    readonly readObservation?: (
      task: Pick<ScheduledTask, "id" | "createdAt">,
    ) => Effect.Effect<
      Effect.Success<ReturnType<typeof readScheduledTaskObservation>>,
      ScheduledTaskError
    >;
    readonly setEnabled: (
      input: ScheduledTaskSetEnabledInput,
    ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
    readonly delete: (
      input: ScheduledTaskDeleteInput,
      expectedTarget?: ScheduledTaskTarget,
    ) => Effect.Effect<ScheduledTaskDeleteResult, ScheduledTaskError>;
    /** Deletes only tasks that still target this thread, including their webhook deliveries. */
    readonly deleteForThread: (threadId: ThreadId) => Effect.Effect<void, ScheduledTaskError>;
    /** Points tasks bound to these threads at the project the threads moved to. */
    readonly moveThreadTasks: (input: {
      readonly threadIds: ReadonlyArray<ThreadId>;
      readonly projectId: ProjectId;
    }) => Effect.Effect<void, ScheduledTaskError>;
    /** The dispatched thread, or null if dispatch failed; leaves the task's binding unchanged. */
    readonly runNow: (
      input: ScheduledTaskRunNowInput,
      expectedTarget?: ScheduledTaskTarget,
    ) => Effect.Effect<
      ScheduledTaskRunNowResult & { readonly threadId: ThreadId | null },
      ScheduledTaskError
    >;
    readonly rotateWebhookToken: (
      input: ScheduledTaskRotateWebhookTokenInput,
    ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
    readonly listWebhookDeliveries: (
      input: ScheduledTaskListWebhookDeliveriesInput,
    ) => Effect.Effect<ScheduledTaskListWebhookDeliveriesResult, ScheduledTaskError>;
    readonly getWebhookDelivery: (
      input: ScheduledTaskGetWebhookDeliveryInput,
    ) => Effect.Effect<ScheduledTaskGetWebhookDeliveryResult, ScheduledTaskError>;
    /** Verifies, logs and dispatches; returns after logging while the run continues in the background. */
    readonly triggerWebhook: (
      request: WebhookTriggerRequest,
    ) => Effect.Effect<WebhookTriggerResult, ScheduledTaskError>;
  }
>()("@exodus/server/legacy-ade/scheduled-tasks/schedule/ScheduledTaskService") {}

const listTaskError = (cause: unknown) => taskError("Could not list schedule tasks.", { cause });
export const layer = Layer.effect(
  ScheduledTaskService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const {
      listWebhookDeliveries,
      getWebhookDelivery,
      replaceDeliveryRequest,
      recordDelivery,
      markDeliveryFailed,
      markDeliveryRendered,
    } = makeWebhookDeliveryLog(sql);
    const random = yield* SecureRandom.SecureRandom;
    const digest = yield* Digest.Digest;
    const webhookCrypto = Layer.merge(Layer.succeed(Digest.Digest, digest), Layer.succeed(SecureRandom.SecureRandom, random));
    const mac = yield* Mac.Mac;
    const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const serviceScope = yield* Effect.scope;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const sourceAuthorization = yield* SourceAuthorization.SourceAuthorization;
    const observationEvents = yield* Effect.serviceOption(OrchestrationEventStore);
    const observationContext = Context.make(SqlClient.SqlClient, sql).pipe(
      Context.add(SourceAuthorization.SourceAuthorization, sourceAuthorization),
    );
    const provideObservation = <A, E>(
      effect: Effect.Effect<A, E, SqlClient.SqlClient | SourceAuthorization.SourceAuthorization>,
    ) =>
      (Option.isSome(observationEvents)
        ? Effect.provideService(effect, OrchestrationEventStore, observationEvents.value)
        : effect
      ).pipe(Effect.provideContext(observationContext));
    const observationExecution = makeObservationExecution(yield* ObservationExecutionAdmission);
    const startupTime = yield* localNow;
    const startedAt = iso(startupTime);
    const startupDue = yield* loadStartupDueOccurrences(sql, startupTime, startedAt);
    const secretRequests = yield* SecretRequests.SecretRequests;
    const scheduler = yield* Scheduler.Scheduler;
    const readWebhookOrigin = yield* ScheduledTaskWebhookOrigin;
    const webhookPermits = yield* Ref.make<ReadonlyMap<ScheduledTaskId, Semaphore.Semaphore>>(
      new Map(),
    );
    const webhookRateWindows = yield* Ref.make<ReadonlyMap<string, RateWindow>>(new Map());
    const webhookRejectedRateWindows = yield* Ref.make<ReadonlyMap<string, RateWindow>>(
      new Map(),
    );
    const webhookDedupeLogWindows = yield* Ref.make<
      ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>
    >(new Map());
    const pendingInFlight = yield* Ref.make<ReadonlySet<string>>(new Set());
    const immediateQueue = yield* Ref.make(emptyImmediateWebhookQueueState);
    const webhookFilteredLogWindows = yield* Ref.make<
      ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>
    >(new Map());
    const activeRuns = yield* Ref.make<ReadonlySet<ScheduledTaskId>>(new Set());
    // Notifications re-emit the full list; slow subscribers need only the newest dirty signal.
    const changesPubSub = yield* PubSub.sliding<void>(1);
    const dueTasks = DueHint.make();
    const pendingWebhooks = DueHint.make();
    // Every scheduled_tasks write that can change next_run_at, enabled or run state notifies.
    const notifyChanged = dueTasks.invalidate.pipe(
      Effect.andThen(PubSub.publish(changesPubSub, undefined)),
      Effect.andThen(
        Option.isSome(observationEvents)
          ? observationEvents.value.notifyExodusCommitted
          : Effect.void,
      ),
      Effect.asVoid,
    );
    yield* makeScheduledObservation({ startupAt: startedAt }).register;
    yield* scheduler.register("observation-execution", observationExecution.drain());

    const readObservation: NonNullable<ScheduledTaskService["Service"]["readObservation"]> = (
      task,
    ) =>
      readScheduledTaskObservation(task).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((cause) =>
          taskError("Could not read the scheduled observation.", { cause }),
        ),
      );

    const store = makeScheduledTaskStore(sql, readWebhookOrigin);
    const {
      listRows,
      getRows,
      findTask,
      findWebhookCredentials,
      loadTask,
      targetMatches,
      saveTask,
      advanceRetargetedOccurrence,
    } = store;
    const { markRunning, markCompleted, releaseStuckRun, bindThread, recordRunOutcome } =
      makeOccurrenceRecorder(sql, store, readWebhookOrigin, threadManagement, notifyChanged);
    const newWebhookToken = random.randomBytes(32).pipe(
      Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
      Effect.mapError((cause) => taskError("Could not generate webhook token.", { cause })),
    );

    const deleteRow = (id: ScheduledTaskId, expectedTarget?: ScheduledTaskTarget) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const deleted = yield* sql`
              DELETE FROM scheduled_tasks WHERE task_id = ${id} AND ${targetMatches(expectedTarget)}
              RETURNING task_id
            `;
            if (expectedTarget !== undefined && deleted.length === 0) {
              return yield* taskError("The authorized schedule task target changed.", {
                taskId: id,
              });
            }
            yield* sql`DELETE FROM scheduled_task_webhook_deliveries WHERE task_id = ${id}`;
            yield* provideObservation(retireScheduledTaskObservationInTx(id, iso(yield* localNow)));
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isScheduledTaskError(cause)
              ? cause
              : taskError("Could not delete schedule task.", { taskId: id, cause }),
          ),
        );

    // A deletion before the first bind already ran its cleanup. A later deletion finds the binding.
    const checkBoundThread = (threadId: ThreadId) =>
      threadManagement.getThreadShell(threadId).pipe(
        Effect.flatMap((shell) =>
          shell === null || shell.deletedAt !== null ? deleteForThread(threadId) : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not check the first scheduled thread after binding.", cause),
        ),
      );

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
              const offlineBatch = startupDue.get(task.id)?.has(occurrence) ? `offline:${startedAt}` : undefined;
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
      const startedAt = yield* localNow;
      const startedAtIso = iso(startedAt);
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
            DateTime.toEpochMillis(parsedNextRunAt.value) > DateTime.toEpochMillis(startedAt))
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
          return yield* runObservedTask(active, observation.subscription, startedAt, trigger).pipe(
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
              startedAt,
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
            ? `${active.id}:${DateTime.toEpochMillis(startedAt)}:${trigger}`
            : `${active.id}:webhook:${webhook.deliveryId}`;
        const commandId = CommandId.make(`scheduled-task:${fireKey}`);
        const messageId = MessageId.make(`scheduled-task-message:${fireKey}`);
        const prompt = webhook?.prompt ?? active.prompt;
        const threadMode = scheduledTaskThreadMode(active);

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
                          Effect.tap((bound) =>
                            Effect.sync(() => {
                              if (bound) target.threadId = threadId;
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
        const completedAt = yield* localNow;
        const lastRunStatus = runSucceeded ? ("succeeded" as const) : ("failed" as const);
        const lastRunError = runSucceeded ? null : dispatchErrorMessage(result.cause);
        const threadId = runSucceeded ? result.value : null;
        // One transaction, so an edit cannot land between reading the schedule and
        // writing the next run computed from it. The origin is read first: it reads
        // files, and the transaction holds SQLite's writer lock.
        const origin = yield* readWebhookOrigin;
        const record = Effect.gen(function* () {
          const [row] = yield* getRows(task.id, target);
          if (row === undefined && expectedTarget !== undefined) {
            return yield* taskError("The authorized schedule task target changed.", {
              taskId: task.id,
            });
          }
          const current = row === undefined ? null : yield* decodeRow(row, origin);
          const scheduleSource = current ?? active;
          const completed: ScheduledTask = {
            ...scheduleSource,
            updatedAt: iso(completedAt),
            lastRunAt: startedAtIso,
            // A manual run that starts before a one-time run must not use it up.
            nextRunAt: nextRunAt(
              scheduleSource,
              scheduleSource.schedule.type === "once" ? startedAt : completedAt,
            ),
            lastRunStatus,
            lastRunError,
            runCount: scheduleSource.runCount + 1,
          };
          // startedAtIso in the guard ensures this writes only to the row this
          // run marked as running — a task deleted mid-run and recreated with
          // the same id (idempotent commandId replay) must not be stamped.
          const completion = markCompleted({
            id: task.id,
            completedAtIso: completed.updatedAt,
            nextRunAtIso: completed.nextRunAt,
            status: lastRunStatus,
            error: lastRunError,
            startedAtIso,
            target,
          });
          let written = false;
          if (webhook === undefined) written = yield* completion;
          else {
            const pending =
              yield* sql`SELECT 1 FROM scheduled_task_webhook_pending WHERE delivery_id = ${webhook.deliveryId}`;
            if (pending.length === 0) written = yield* completion;
            else {
              const counted =
                yield* sql`UPDATE scheduled_task_webhook_pending SET state = ${runSucceeded ? "completed" : "failed"}
                WHERE delivery_id = ${webhook.deliveryId} AND state NOT IN ('completed', 'failed') RETURNING delivery_id`;
              if (counted.length > 0) written = yield* completion;
            }
          }
          if (!written && expectedTarget !== undefined) {
            return yield* taskError("The authorized schedule task run changed.", {
              taskId: task.id,
            });
          }
          return { recorded: written ? completed : (current ?? completed), written };
        });
        const { recorded, written } = yield* sql
          .withTransaction(record)
          .pipe(
            Effect.mapError((cause) =>
              isScheduledTaskError(cause)
                ? cause
                : taskError(
                    webhook === undefined
                      ? "Could not record schedule task run."
                      : "Could not record webhook completion.",
                    { taskId: task.id, cause },
                  ),
            ),
          );
        if (written) yield* notifyChanged;
        if (written && threadId !== null) {
          yield* recordRunOutcome(active.id, startedAtIso, threadId, messageId).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not record scheduled run outcome", {
                taskId: active.id,
                cause,
              }),
            ),
            Effect.forkIn(serviceScope),
          );
        }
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
      );
    });

    const rescheduleMissedRun = Effect.fn("ScheduledTaskService.rescheduleMissedRun")(function* (
      task: ScheduledTask,
      now: DateTime.DateTime,
      reason = "missed",
      runError?: string,
    ) {
      const next = nextRunAt(task, now);
      yield* Effect.logInfo("Skipping schedule task run", {
        taskId: task.id,
        reason,
        missedRunAt: task.nextRunAt,
        rescheduledTo: next,
      });
      // `task` can be a stale batch snapshot; a run or edit since then already moved the row on.
      const updated = yield* sql`
        UPDATE scheduled_tasks
        SET next_run_at = ${next},
            updated_at = ${iso(now)}
            ${
              runError === undefined
                ? sql``
                : sql`, last_run_status = CASE
                    WHEN last_run_status IS ${task.lastRunStatus} AND last_run_error IS ${task.lastRunError}
                    THEN 'failed' ELSE last_run_status END,
                  last_run_error = CASE
                    WHEN last_run_status IS ${task.lastRunStatus} AND last_run_error IS ${task.lastRunError}
                    THEN ${runError} ELSE last_run_error END`
            }
        WHERE task_id = ${task.id}
          AND next_run_at IS ${task.nextRunAt}
          AND last_run_at IS ${task.lastRunAt}
        RETURNING task_id
      `.pipe(
        Effect.mapError((cause) =>
          taskError("Could not reschedule missed schedule task run.", { taskId: task.id, cause }),
        ),
      );
      if (updated.length > 0) yield* notifyChanged;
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
      const nextRunAt = next?.next_run_at ?? null;
      if (nextRunAt === null || nextRunAt > iso(now)) {
        const nextDueAt = nextRunAt === null ? Infinity : Date.parse(nextRunAt);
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
          const run: Effect.Effect<void, ScheduledTaskError | SqlError | WebhookDeliverySkipped> =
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

    // Recover crash-left running rows that the due-task filter would otherwise skip forever.
    yield* Effect.gen(function* () {
      const stuck = yield* sql<ScheduledTaskRow>`
        SELECT ${taskScanColumns(sql)} FROM scheduled_tasks WHERE last_run_status = 'running'
        ORDER BY created_at DESC, task_id ASC
      `.pipe(NodeSqliteClient.readOnly);
      if (stuck.length === 0) return;
      const now = yield* localNow;
      yield* Effect.forEach(
        stuck,
        (row) =>
          Effect.gen(function* () {
            const decoded = yield* Effect.result(decodeRow(row));
            if (Result.isSuccess(decoded)) {
              yield* sql`
                UPDATE scheduled_tasks
                SET last_run_status = 'failed',
                    last_run_error = 'Run was interrupted by a server restart.',
                    next_run_at = ${nextRunAfterRun(decoded.success, now)},
                    updated_at = ${iso(now)},
                    run_count = run_count + CASE WHEN EXISTS (
                      SELECT 1 FROM scheduled_task_webhook_pending
                      WHERE task_id IS ${row.task_id} AND state = 'running'
                        AND delivery_id = scheduled_tasks.last_run_webhook_delivery_id
                    ) THEN 0 ELSE 1 END
                WHERE task_id IS ${row.task_id} AND last_run_status = 'running'
              `;
              return;
            }
            yield* Effect.logWarning(
              "Recovering undecodable schedule task row without rescheduling",
              { taskId: row.task_id, cause: decoded.failure },
            );
            yield* sql`
              UPDATE scheduled_tasks
              SET last_run_status = 'failed',
                  last_run_error = 'Run was interrupted by a server restart.',
                  updated_at = ${iso(now)},
                  run_count = run_count + CASE WHEN EXISTS (
                    SELECT 1 FROM scheduled_task_webhook_pending
                    WHERE task_id IS ${row.task_id} AND state = 'running'
                        AND delivery_id = scheduled_tasks.last_run_webhook_delivery_id
                  ) THEN 0 ELSE 1 END
              WHERE task_id IS ${row.task_id} AND last_run_status = 'running'
            `;
          }),
        { concurrency: 1, discard: true },
      );
      yield* notifyChanged;
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not reset interrupted schedule task runs", { cause }),
      ),
    );

    yield* scheduler.register("scheduled-tasks", runDueTasks());

    const list: ScheduledTaskService["Service"]["list"] = () =>
      listRows().pipe(
        Effect.map((tasks) => ({
          tasks,
          timeZone: DateTime.zoneToString(DateTime.zoneMakeLocal()),
        })),
        Effect.mapError(listTaskError),
      );

    const subscribeList: ScheduledTaskService["Service"]["subscribeList"] = () =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading to buffer concurrent changes.
          const subscription = yield* PubSub.subscribe(changesPubSub);
          return Stream.concat(
            Stream.fromEffect(list()),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
          );
        }),
      );

    const upsert: ScheduledTaskService["Service"]["upsert"] = Effect.fn(
      "ScheduledTaskService.upsert",
    )(function* (input, expectedTarget, owner) {
      const now = yield* localNow;
      const uuid =
        input.commandId === undefined
          ? yield* random
              .uuidV4()
              .pipe(
                Effect.mapError((cause) =>
                  taskError("Could not generate schedule task id.", { cause }),
                ),
              )
          : null;
      const id =
        input.id ??
        ScheduledTaskId.make(
          input.commandId ? `scheduled-task:${input.commandId}` : `scheduled-task:${uuid}`,
        );
      // Look up by the *resolved* id so idempotent creates (commandId replays)
      // keep their run history, and so real load failures propagate instead
      // of silently resetting an existing row.
      const existingTask = yield* findTask(id);
      if (!isExpectedTarget(existingTask, expectedTarget)) {
        return yield* taskError("The authorized schedule task target changed.", { taskId: id });
      }
      const threadMode = resolveThreadMode(input, existingTask);
      const keptThreadId =
        input.threadId ?? (input.unbindThread === true ? null : (existingTask?.threadId ?? null));
      // A bound thread belongs to its project, so moving the task leaves it for a new one.
      const movedOffThread =
        existingTask !== null &&
        existingTask.projectId !== input.projectId &&
        keptThreadId === existingTask.threadId;
      const threadId = threadMode === "new_thread" || movedOffThread ? null : keptThreadId;
      // An unchanged destination is not rechecked, so a task on an archived thread stays editable.
      if (threadId !== null)
        yield* verifyScheduledDestinationThread(
          sql,
          threadManagement,
          threadId,
          input.projectId,
          id,
          existingTask,
        );
      // Keep the existing next_run_at when the schedule itself is untouched:
      // editing a title or prompt must not postpone (or resurrect) a due
      // run — only schedule/enabled changes restart the clock.
      const schedule: ScheduledTask["schedule"] =
        input.schedule.type === "webhook"
          ? {
              type: "webhook",
              signature:
                input.schedule.signature == null
                  ? null
                  : {
                      header: input.schedule.signature.header.toLowerCase(),
                      encoding: input.schedule.signature.encoding,
                      prefix: input.schedule.signature.prefix,
                    },
              maxDeliveryAgeMinutes: input.schedule.maxDeliveryAgeMinutes ?? null,
              ...(input.schedule.dedupe === undefined
                ? existingTask?.schedule.type === "webhook" &&
                  existingTask.schedule.dedupe !== undefined
                  ? { dedupe: existingTask.schedule.dedupe }
                  : {}
                : { dedupe: input.schedule.dedupe }),
              ...webhookFilters(
                // Omitted keeps the stored filters, so a client that predates
                // them can re-save a task without clearing them.
                input.schedule.filters ??
                  (existingTask?.schedule.type === "webhook"
                    ? existingTask.schedule.filters
                    : undefined),
              ),
            }
          : input.schedule.type === "once"
            ? { type: "once", runAt: iso(DateTime.makeUnsafe(input.schedule.runAt)) }
            : input.schedule;
      const webhook =
        input.schedule.type === "webhook"
          ? yield* Effect.gen(function* () {
              const existing = existingTask === null ? null : yield* findWebhookCredentials(id);
              const token = existing?.token ?? (yield* newWebhookToken);
              const signature = input.schedule.type === "webhook" ? input.schedule.signature : null;
              // A secretRef is a value the user entered for an agent; this
              // save consumes it, so it cannot be used again. A replay of a
              // save that already used it keeps the secret that save stored.
              const replay = input.commandId !== undefined && existing?.secret != null;
              const fromRef =
                signature?.secretRef === undefined
                  ? undefined
                  : yield* secretRequests
                      .consume({ ref: signature.secretRef, projectId: input.projectId })
                      .pipe(
                        Effect.catch((error) =>
                          replay
                            ? Effect.void
                            : Effect.fail(taskError(error.message, { taskId: id })),
                        ),
                      );
              // A ref, when given, is the only source: a plain secret sent
              // alongside it must not replace what a replayed save stored.
              const provided = signature?.secretRef === undefined ? signature?.secret : fromRef;
              const secret = signature == null ? null : (provided ?? existing?.secret ?? null);
              const secretChanged =
                signature == null || provided !== undefined || existing === null;
              if (signature != null && secret === null) {
                return yield* taskError("A webhook signature check needs a signing secret.", {
                  taskId: id,
                });
              }
              return { token, secret, secretChanged };
            })
          : { token: null, secret: null, secretChanged: true };
      // A folder that is not a Git repository, Scratch included, cannot hold a worktree.
      const workspaceStrategy: ScheduledTask["workspaceStrategy"] =
        input.workspaceStrategy.type === "worktree" &&
        ((yield* managedFolders.isScratchProject(input.projectId)) ||
          (yield* threadLaunch.isNonGitProject(input.projectId)))
          ? { type: "root" }
          : input.workspaceStrategy;
      const scheduleUnchanged =
        existingTask !== null &&
        existingTask.enabled === input.enabled &&
        isSameSchedule(existingTask.schedule, schedule);
      if (!scheduleUnchanged)
        yield* requireFutureOnce({ enabled: input.enabled, schedule }, now, id);
      const task: ScheduledTask = {
        id,
        title: input.title,
        prompt: input.prompt,
        enabled: input.enabled,
        schedule,
        projectId: input.projectId,
        threadId,
        threadMode,
        workspaceStrategy,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        createdBy: existingTask?.createdBy ?? input.createdBy ?? "user",
        creationSource: input.creationSource ?? "web",
        createdAt: existingTask?.createdAt ?? iso(now),
        updatedAt: iso(now),
        nextRunAt: scheduleUnchanged
          ? existingTask.nextRunAt
          : nextRunAt({ enabled: input.enabled, schedule }, now),
        lastRunAt: existingTask?.lastRunAt ?? null,
        lastRunStatus: existingTask?.lastRunStatus ?? "never",
        lastRunError: existingTask?.lastRunError ?? null,
        runCount: existingTask?.runCount ?? 0,
      };
      const saveRow = saveTask(
        task,
        input.requireExisting === true,
        scheduleUnchanged ? existingTask.schedule : null,
        threadId === null && input.unbindThread === true ? (existingTask?.threadId ?? null) : null,
        webhook,
        expectedTarget,
      );
      const save =
        owner === undefined
          ? saveRow
          : sql
              .withTransaction(
                Effect.gen(function* () {
                  const saved = yield* saveRow;
                  yield* provideObservation(bindScheduledTaskOwnerInTx(task, owner));
                  return saved;
                }),
              )
              .pipe(
                Effect.mapError((cause) =>
                  isScheduledTaskError(cause)
                    ? cause
                    : taskError("Could not bind scheduled task ownership.", { cause }),
                ),
              );
      const row = yield* scheduleUnchanged
        ? sql
            .withTransaction(
              Effect.gen(function* () {
                const [running] = yield* sql<
                  Pick<ScheduledTaskRow, "project_id" | "thread_id" | "next_run_at">
                >`
            SELECT project_id, thread_id, next_run_at FROM scheduled_tasks
            WHERE task_id = ${id} AND last_run_status = 'running'
          `;
                const saved = yield* save;
                if (
                  running === undefined ||
                  running.next_run_at !== saved.next_run_at ||
                  (running.project_id === saved.project_id && running.thread_id === saved.thread_id)
                )
                  return saved;
                const occurrence = yield* advanceRetargetedOccurrence(
                  saved,
                  schedule,
                  yield* localNow,
                );
                return { ...saved, ...occurrence };
              }),
            )
            .pipe(
              Effect.catchTags({
                SqlError: (cause) =>
                  taskError("Could not save schedule task.", { taskId: id, cause }),
              }),
            )
        : save;
      const committed = yield* decodeRow(row, yield* readWebhookOrigin);
      yield* notifyChanged;
      return { task: committed };
    });

    const setEnabled: ScheduledTaskService["Service"]["setEnabled"] = Effect.fn(
      "ScheduledTaskService.setEnabled",
    )(function* (input) {
      const origin = yield* readWebhookOrigin;
      const result = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [existingRow] = yield* getRows(input.id);
            if (existingRow === undefined) {
              return yield* taskError("Schedule task not found.", { taskId: input.id });
            }
            const existing = yield* decodeRow(existingRow, origin);
            if (existing.enabled === input.enabled) return { task: existing, changed: false };
            const now = yield* localNow;
            yield* requireFutureOnce(
              { enabled: input.enabled, schedule: existing.schedule },
              now,
              input.id,
            );
            const next = nextRunAt({ enabled: input.enabled, schedule: existing.schedule }, now);
            const [updated] = yield* sql<ScheduledTaskRow>`
              UPDATE scheduled_tasks
              SET enabled = ${input.enabled ? 1 : 0},
                  next_run_at = ${next},
                  updated_at = ${iso(now)}
              WHERE task_id = ${input.id}
              RETURNING ${taskScanColumns(sql)}
            `.pipe(
              Effect.mapError((cause) =>
                taskError("Could not update schedule task.", { taskId: input.id, cause }),
              ),
            );
            if (updated === undefined) {
              return yield* taskError("Schedule task not found.", { taskId: input.id });
            }
            return { task: yield* decodeRow(updated, origin), changed: true };
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: (cause) =>
              taskError("Could not update schedule task.", { taskId: input.id, cause }),
          }),
        );
      if (result.changed) yield* notifyChanged;
      return { task: result.task };
    });

    const forgetWebhookTask = (id: ScheduledTaskId) =>
      Effect.all(
        [
          Ref.update(webhookRateWindows, (windows) => {
            const next = new Map(windows);
            next.delete(id);
            return next;
          }),
          Ref.update(webhookRejectedRateWindows, (windows) => {
            const next = new Map(windows);
            next.delete(id);
            return next;
          }),
          Ref.update(webhookDedupeLogWindows, (windows) => {
            const next = new Map(windows);
            next.delete(id);
            return next;
          }),
          Ref.update(webhookFilteredLogWindows, (windows) => {
            const next = new Map(windows);
            next.delete(id);
            return next;
          }),
          Ref.update(webhookPermits, (permits) => {
            const next = new Map(permits);
            next.delete(id);
            return next;
          }),
        ],
        { discard: true },
      );

    const deleteTask: ScheduledTaskService["Service"]["delete"] = (input, expectedTarget) =>
      deleteRow(input.id, expectedTarget).pipe(
        Effect.andThen(forgetWebhookTask(input.id)),
        Effect.andThen(notifyChanged),
        Effect.as({ id: input.id }),
      );

    const deleteForThread = Effect.fn("ScheduledTaskService.deleteForThread")(function* (
      threadId: ThreadId,
    ) {
      // Check the current binding in the transaction: an automation may have
      // been unbound or moved since thread deletion queued this cleanup.
      const removed = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
            DELETE FROM scheduled_task_webhook_deliveries
            WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE thread_id = ${threadId})
          `;
            const removed = yield* sql<{ task_id: ScheduledTaskId }>`
            DELETE FROM scheduled_tasks WHERE thread_id = ${threadId} RETURNING task_id
          `;
            const now = iso(yield* localNow);
            for (const { task_id } of removed)
              yield* provideObservation(retireScheduledTaskObservationInTx(task_id, now));
            return removed;
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            taskError("Could not delete thread's schedule tasks.", { cause }),
          ),
        );
      yield* Effect.forEach(removed, ({ task_id }) => forgetWebhookTask(task_id), {
        discard: true,
      });
      if (removed.length > 0) yield* notifyChanged;
    });

    const moveThreadTasks: ScheduledTaskService["Service"]["moveThreadTasks"] = Effect.fn(
      "ScheduledTaskService.moveThreadTasks",
    )(function* (input) {
      if (input.threadIds.length === 0) return;
      const destination = sql`project_id != ${input.projectId} AND thread_id IN ${sql.in(input.threadIds)}`;
      const moved = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const now = yield* localNow;
            const running = yield* sql<
              Pick<
                ScheduledTaskRow,
                "task_id" | "next_run_at" | "last_run_at" | "enabled" | "schedule_json"
              >
            >`
              SELECT task_id, next_run_at, last_run_at, enabled, schedule_json FROM scheduled_tasks
              WHERE ${destination} AND last_run_status = 'running' AND next_run_at IS NOT NULL
            `;
            for (const row of running) {
              const schedule = yield* Effect.option(decodeScheduleJson(row.schedule_json));
              if (Option.isSome(schedule))
                yield* advanceRetargetedOccurrence(row, schedule.value, now);
            }
            return yield* sql<{ task_id: ScheduledTaskId }>`
              UPDATE scheduled_tasks SET project_id = ${input.projectId},
                last_run_status = CASE WHEN last_run_status = 'running' THEN 'failed' ELSE last_run_status END,
                last_run_error = CASE WHEN last_run_status = 'running' THEN ${RUN_TARGET_CHANGED} ELSE last_run_error END
              WHERE ${destination}
              RETURNING task_id
            `;
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            taskError("Could not move the thread's schedule tasks.", { cause }),
          ),
        );
      if (moved.length > 0) yield* notifyChanged;
    });

    const runNow: ScheduledTaskService["Service"]["runNow"] = Effect.fn(
      "ScheduledTaskService.runNow",
    )(function* (input, expectedTarget) {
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

    const rotateWebhookToken: ScheduledTaskService["Service"]["rotateWebhookToken"] = Effect.fn(
      "ScheduledTaskService.rotateWebhookToken",
    )(function* (input) {
      const task = yield* loadTask(input.id);
      if (task.schedule.type !== "webhook") {
        return yield* taskError("Only webhook tasks have a URL token.", { taskId: input.id });
      }
      const token = yield* newWebhookToken;
      const now = yield* localNow;
      // Matching created_at keeps a rotation from landing on a task deleted
      // and recreated under the same id since it was loaded.
      const updated = yield* sql<{ task_id: string }>`
          UPDATE scheduled_tasks
          SET webhook_token = ${token}, updated_at = ${iso(now)}
          WHERE task_id = ${input.id} AND created_at = ${task.createdAt}
          RETURNING task_id
        `.pipe(
        Effect.mapError((cause) =>
          taskError("Could not rotate webhook token.", { taskId: input.id, cause }),
        ),
      );
      if (updated.length === 0) {
        return yield* taskError("Schedule task was deleted or replaced.", { taskId: input.id });
      }
      yield* notifyChanged;
      return { task: yield* loadTask(input.id) };
    });

    /** Sliding one-minute window for deliveries that can start work. */
    const takeRateSlot = (
      id: string,
      nowMs: number,
      rateWindows = webhookRateWindows,
      reservation = { at: nowMs },
    ) =>
      Ref.modify(
        rateWindows,
        (
          windows,
        ): readonly [
          "allowed" | "first_rejected" | "rejected",
          ReadonlyMap<string, RateWindow>,
        ] => {
          const current = windows.get(id);
          const recent = (current?.accepted ?? []).filter((entry) => nowMs - entry.at < 60_000);
          if (recent.length >= WEBHOOK_RATE_LIMIT_PER_MINUTE) {
            const first = current?.rejectedLogged !== true;
            return [
              first ? "first_rejected" : "rejected",
              new Map(windows).set(id, { accepted: recent, rejectedLogged: true }),
            ];
          }
          return [
            "allowed",
            new Map(windows).set(id, { accepted: [...recent, reservation], rejectedLogged: false }),
          ];
        },
      );

    const takeDedupeLogSlot = (id: ScheduledTaskId, nowMs: number) =>
      Ref.modify(webhookDedupeLogWindows, (windows) => {
        const recent = (windows.get(id) ?? []).filter((at) => nowMs - at < 60_000);
        return recent.length >= WEBHOOK_DEDUPE_LOG_PER_MINUTE
          ? ([false, windows] as const)
          : ([true, new Map(windows).set(id, [...recent, nowMs])] as const);
      });
    const releaseReplay = (deliveryId: string) =>
      releaseWebhookReplay(deliveryId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(dedupeError),
      );
    /** Sliding one-minute window of filtered requests written to the delivery log. */
    const takeFilteredLogSlot = (id: ScheduledTaskId, nowMs: number) =>
      Ref.modify(
        webhookFilteredLogWindows,
        (windows): readonly [boolean, ReadonlyMap<ScheduledTaskId, ReadonlyArray<number>>] => {
          const recent = (windows.get(id) ?? []).filter((at) => nowMs - at < 60_000);
          return recent.length >= WEBHOOK_FILTERED_LOG_PER_MINUTE
            ? [false, windows]
            : [true, new Map(windows).set(id, [...recent, nowMs])];
        },
      );

    const webhookPermit = Effect.fn("ScheduledTaskService.webhookPermit")(function* (
      id: ScheduledTaskId,
    ) {
      const existing = (yield* Ref.get(webhookPermits)).get(id);
      if (existing !== undefined) return existing;
      const created = yield* Semaphore.make(1);
      return yield* Ref.modify(webhookPermits, (permits) => {
        const raced = permits.get(id);
        return raced === undefined
          ? [created, new Map(permits).set(id, created)]
          : [raced, permits];
      });
    });

    const releaseFailedDelivery = (deliveryId: string) =>
      sql
        .withTransaction(
          releaseFailedWebhookDeliveryInTx(deliveryId).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ),
        )
        .pipe(Effect.mapError(dedupeError));

    const runWebhookDelivery = Effect.fn("ScheduledTaskService.runWebhookDelivery")(function* (
      task: ScheduledTask,
      deliveryId: string,
      prompt: string,
    ) {
      const runOutcome = (outcome: "started" | "skipped" | "failed") =>
        Effect.all([
          Effect.annotateCurrentSpan({ "scheduled_task.webhook.run_outcome": outcome }),
          Metrics.increment(Metrics.webhookRunsTotal, { outcome }),
        ]);
      const dispatched = yield* Ref.make(false);
      return yield* runTask(task, "webhook", { deliveryId, prompt, dispatched }).pipe(
        Effect.flatMap(({ dispatchFailed }) =>
          dispatchFailed
            ? runOutcome("failed").pipe(
                Effect.andThen(markDeliveryFailed(deliveryId, "The run failed to start.")),
                Effect.andThen(releaseFailedDelivery(deliveryId)),
              )
            : runOutcome("started"),
        ),
        Effect.catchTags({
          WebhookDeliverySkipped: (skipped) =>
            runOutcome("skipped").pipe(
              Effect.andThen(markDeliveryFailed(deliveryId, skipped.reason)),
              Effect.andThen(releaseFailedDelivery(deliveryId)),
            ),
        }),
        Effect.as(true),
        // Dispatch success owns the replay key even if later bookkeeping fails.
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            const started = yield* Ref.get(dispatched);
            yield* Effect.logWarning("Webhook dispatch failed", { taskId: task.id, cause });
            yield* runOutcome(started ? "started" : "failed");
            yield* markDeliveryFailed(
              deliveryId,
              started
                ? "The run started, but completion could not be recorded."
                : "The run failed to start.",
            );
            if (!started) {
              yield* sql
                .withTransaction(
                  Effect.gen(function* () {
                    const counted =
                      yield* sql`UPDATE scheduled_task_webhook_pending SET state = 'failed'
                WHERE delivery_id = ${deliveryId} AND state = 'running' RETURNING delivery_id`;
                    if (counted.length > 0)
                      yield* sql`UPDATE scheduled_tasks SET run_count = run_count + 1
                WHERE task_id = ${task.id} AND created_at = ${task.createdAt}`;
                  }),
                )
                .pipe(Effect.mapError(dedupeError));
              yield* releaseFailedDelivery(deliveryId);
            }
            // Pending windows retry the same command id to finish bookkeeping.
            return !started;
          }),
        ),
      );
    });

    // Delivery attributes belong to the enclosing triggerWebhook span.
    const observeDelivery = Effect.fnUntraced(function* (
      request: WebhookTriggerRequest,
      outcome: WebhookDeliveryOutcome,
      receivedAt: DateTime.DateTime | undefined,
      now: DateTime.DateTime | undefined,
    ) {
      const source = request.relayDeliveryId === undefined ? "direct" : "relay";
      yield* Effect.annotateCurrentSpan({
        "scheduled_task.webhook.outcome": outcome,
        "scheduled_task.webhook.source": source,
      });
      yield* Metrics.increment(Metrics.webhookDeliveriesTotal, { outcome, source });
      if (request.receivedAt !== undefined && receivedAt !== undefined && now !== undefined) {
        const heldMs = Math.max(
          0,
          DateTime.toEpochMillis(now) - DateTime.toEpochMillis(receivedAt),
        );
        yield* Effect.annotateCurrentSpan({ "scheduled_task.webhook.held_ms": heldMs });
        yield* Metric.update(Metrics.webhookHeldDelay, Duration.millis(heldMs));
      }
    });

    const triggerWebhook: ScheduledTaskService["Service"]["triggerWebhook"] = (request) =>
      triggerWebhookUnobserved(request).pipe(
        // Accepted deliveries may have queued a coalescing window.
        Effect.ensuring(pendingWebhooks.invalidate),
        Effect.tapError(() => observeDelivery(request, "error", undefined, undefined)),
        Metrics.withMetrics({ timer: Metrics.webhookDeliveryDuration }),
        Effect.withSpan("ScheduledTaskService.triggerWebhook", {
          attributes: {
            "scheduled_task.webhook.method": request.method,
            "scheduled_task.webhook.body_bytes": request.body.byteLength,
            "scheduled_task.webhook.source":
              request.relayDeliveryId === undefined ? "direct" : "relay",
          },
        }),
      );

    const triggerObservationWebhook = (request: WebhookTriggerRequest) =>
      provideObservation(ingestFirstClassWebhook(request, startupTime, (nowMs) =>
        takeRateSlot(request.hookId, nowMs).pipe(Effect.map((slot) => slot === "allowed")),
      ).pipe(Effect.provide(webhookCrypto))).pipe(
        Effect.tap(({ outcome, receivedAt, now }) => observeDelivery(request, outcome, receivedAt, now)),
        Effect.map(({ result }) => result),
        Effect.mapError(dedupeError),
      );

    // triggerWebhook owns the operation span and its task-id annotation.
    const triggerWebhookUnobserved = Effect.fnUntraced(function* (request: WebhookTriggerRequest) {
      const taskId = decodeTaskId(request.hookId);
      if (Option.isNone(taskId)) return yield* triggerObservationWebhook(request);
      const rows = yield* getRows(taskId.value).pipe(
        Effect.mapError((cause) =>
          taskError("Could not load schedule task.", { taskId: taskId.value, cause }),
        ),
      );
      const row = rows[0];
      // A wrong token is indistinguishable from an unknown hook, so the URL
      // does not reveal which hooks exist.
      if (
        row === undefined ||
        row.webhook_token === null ||
        !(yield* constantTimeEquals(request.token, row.webhook_token).pipe(
          Effect.provideService(Digest.Digest, digest),
        ))
      ) {
        return yield* triggerObservationWebhook(request);
      }
      const task = yield* decodeRow(row);
      yield* Effect.annotateCurrentSpan({ "scheduled_task.id": task.id });
      const schedule = task.schedule;
      if (schedule.type !== "webhook") return yield* triggerObservationWebhook(request);

      const now = yield* localNow;
      // Anyone can reach the tunnel directly and set the relay's header, so
      // a receive time is never later than now: a future one would pin the
      // delivery in the log and slip past the task's max age.
      const receivedAt =
        request.receivedAt === undefined
          ? now
          : DateTime.min(
              Option.getOrElse(DateTime.make(request.receivedAt), () => now),
              now,
            );
      const receivedAtIso = iso(receivedAt);
      const observe = (outcome: WebhookDeliveryOutcome) =>
        observeDelivery(request, outcome, receivedAt, now);
      const deliveryId = ScheduledTaskWebhookDeliveryId.make(
        request.relayDeliveryId === undefined
          ? `delivery:${yield* random
              .uuidV4()
              .pipe(
                Effect.mapError((cause) => taskError("Could not generate delivery id.", { cause })),
              )}`
          : `delivery:relay:${request.relayDeliveryId}`,
      );
      // Relay dedupe claims commit only inside durable admission or terminal
      // disposition transactions so process loss never strands an unclaimed delivery.
      const claimRelayInTx = claimRelayDeliveryInTx({
        relayDeliveryId: request.relayDeliveryId,
        taskId: task.id,
        nowIso: iso(now),
        cutoffIso: iso(DateTime.subtract(now, { hours: 48 })),
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      const releaseRelayInTx = releaseRelayDeliveryInTx(request.relayDeliveryId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const log = (
            outcome: ScheduledTaskWebhookDeliveryOutcome,
            details: {
              readonly signatureVerified?: boolean;
              readonly missing?: ReadonlyArray<string>;
              readonly renderedPrompt?: string;
              readonly error?: string;
            } = {},
          ) =>
            recordDelivery({
              id: deliveryId,
              taskId: task.id,
              receivedAt: iso(receivedAt),
              request,
              outcome,
              signatureVerified: details.signatureVerified ?? false,
              missing: details.missing ?? [],
              renderedPrompt: details.renderedPrompt ?? null,
              ...(details.error === undefined ? {} : { error: details.error }),
            });
          // Enclosing triggerWebhook already owns the span.
          const commitTerminalDisposition = Effect.fnUntraced(function* <
            Tag extends "disabled" | "rejected_signature" | "expired",
          >(tag: Tag, details: Parameters<typeof log>[1] = {}) {
            const result = yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  if ((yield* claimRelayInTx) === "duplicate") return "duplicate" as const;
                  yield* log(tag, details);
                  return tag;
                }),
              )
              .pipe(
                Effect.mapError((cause) =>
                  isScheduledTaskError(cause)
                    ? cause
                    : taskError("Could not record webhook delivery.", { taskId: task.id, cause }),
                ),
              );
            if (result === "duplicate") {
              yield* observe("duplicate");
              return { _tag: "accepted" as const, deliveryId, outcome: "duplicate" as const };
            }
            yield* observe(tag);
            return { _tag: tag };
          });

          // Reject floods before signature work or rejection-log writes; valid
          // deliveries give this reservation back once validation succeeds.
          const rejectionReservation = { at: DateTime.toEpochMillis(now) };
          const rejectionSlot = yield* takeRateSlot(
            task.id,
            DateTime.toEpochMillis(now),
            webhookRejectedRateWindows,
            rejectionReservation,
          );
          if (rejectionSlot !== "allowed") {
            if (rejectionSlot === "first_rejected") yield* log("rate_limited");
            yield* observe("rate_limited");
            return { _tag: "rate_limited", outcome: "rate_limited" } as const;
          }
          if (!task.enabled) return yield* commitTerminalDisposition("disabled");
          const signature = schedule.signature;
          if (signature !== null) {
            const verified =
              row.webhook_secret !== null &&
              (yield* verifyWebhookSignature({
                signature,
                secret: row.webhook_secret,
                headers: request.headers,
                body: request.body,
              }).pipe(Effect.provideService(Mac.Mac, mac)));
            if (!verified) return yield* commitTerminalDisposition("rejected_signature");
          }
          const maxAgeMinutes = schedule.maxDeliveryAgeMinutes ?? null;
          if (
            maxAgeMinutes !== null &&
            DateTime.toEpochMillis(now) - DateTime.toEpochMillis(receivedAt) >
              maxAgeMinutes * 60_000
          ) {
            return yield* commitTerminalDisposition("expired", {
              signatureVerified: signature !== null,
            });
          }

          const refundRejectionSlot = Ref.update(webhookRejectedRateWindows, (windows) => {
            const current = windows.get(task.id);
            if (current === undefined) return windows;
            return new Map(windows).set(task.id, {
              ...current,
              accepted: current.accepted.filter((entry) => entry !== rejectionReservation),
            });
          });

          const failedFilter = findFailedWebhookFilter(schedule.filters ?? [], request);
          if (failedFilter !== null) {
            if (yield* takeFilteredLogSlot(task.id, DateTime.toEpochMillis(now))) {
              yield* log("filtered", {
                signatureVerified: signature !== null,
                error: describeFailedWebhookFilter(failedFilter),
              });
            }
            yield* refundRejectionSlot;
            yield* observe("filtered");
            return {
              _tag: "accepted" as const,
              deliveryId,
              outcome: "filtered" as const,
            };
          }

          const protectedTarget =
            task.threadId !== null &&
            (yield* sql`
            SELECT 1 FROM exodus_execution_bindings WHERE thread_id = ${task.threadId}
          `.pipe(NodeSqliteClient.readOnly, Effect.mapError(dedupeError))).length > 0;
          if (protectedTarget || (yield* readObservation(task)) !== undefined) {
            yield* refundRejectionSlot;
            const outcome = yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  if ((yield* claimRelayInTx) === "duplicate") return "relay_duplicate" as const;
                  const [live] = yield* getRows(task.id);
                  if (
                    live === undefined ||
                    live.webhook_token !== row.webhook_token ||
                    live.webhook_secret !== row.webhook_secret ||
                    live.schedule_json !== row.schedule_json
                  ) {
                    yield* releaseRelayInTx;
                    return "disabled" as const;
                  }
                  const isOffline =
                    request.receivedAt !== undefined &&
                    DateTime.toEpochMillis(receivedAt) < DateTime.toEpochMillis(startupTime);
                  const fact = yield* provideObservation(
                    recordScheduledWebhookInTx({
                      task: { ...task, schedule },
                      request,
                      deliveryId,
                      now: iso(now),
                      relayReceivedAt: request.receivedAt === undefined ? null : receivedAtIso,
                      offlineBatch: isOffline ? `offline:${startedAt}` : undefined,
                      expiresAt:
                        maxAgeMinutes === null
                          ? undefined
                          : DateTime.toEpochMillis(receivedAt) + maxAgeMinutes * 60_000,
                    }),
                  );
                  const outcome = fact.kind === "recorded" ? ("accepted" as const) : fact.kind;
                  if (
                    outcome !== "duplicate" ||
                    (yield* takeDedupeLogSlot(task.id, DateTime.toEpochMillis(now)))
                  ) {
                    yield* log(outcome, { signatureVerified: signature !== null });
                  }
                  return outcome;
                }),
              )
              .pipe(
                Effect.mapError((cause) =>
                  isScheduledTaskError(cause) ? cause : dedupeError(cause),
                ),
              );
            if (outcome === "relay_duplicate") {
              yield* observe("duplicate");
              return { _tag: "accepted" as const, deliveryId, outcome: "duplicate" as const };
            }
            if (outcome === "accepted")
              yield* sql.afterCommit(provideObservation(drainCommittedWebhookObservations));
            yield* observe(outcome);
            if (outcome === "disabled") return { _tag: "disabled" } as const;
            return { _tag: "accepted" as const, deliveryId, outcome };
          }

          const runWindow = (yield* Ref.get(webhookRateWindows)).get(task.id);
          if (
            schedule.dedupe === undefined &&
            (runWindow?.accepted.filter((entry) => DateTime.toEpochMillis(now) - entry.at < 60_000)
              .length ?? 0) >= WEBHOOK_RATE_LIMIT_PER_MINUTE
          ) {
            if ((yield* takeRateSlot(task.id, DateTime.toEpochMillis(now))) === "first_rejected")
              yield* log("rate_limited");
            yield* observe("rate_limited");
            return { _tag: "rate_limited", outcome: "rate_limited" } as const;
          }
          const reserve = takeRateSlot(task.id, DateTime.toEpochMillis(now)).pipe(
            Effect.flatMap((slot) => (slot === "allowed" ? Effect.void : Effect.fail(slot))),
          );
          const queueKey = `${task.id}\u0000${task.createdAt}`;
          const checkCapacity = Effect.gen(function* () {
            const state = yield* Ref.get(immediateQueue);
            const pendingCount = yield* countQueuedPendingWebhooks(task.id, state.active).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
            );
            if (pendingCount + (state.counts.get(queueKey) ?? 0) >= WEBHOOK_MAX_QUEUED_PER_TASK)
              return yield* Effect.fail("queue_full" as const);
          }).pipe(
            Effect.mapError((cause) => (cause === "queue_full" ? cause : dedupeError(cause))),
          );
          const admit = <A, E>(effect: Effect.Effect<A, E>) =>
            sql.withTransaction(effect).pipe(
              Effect.catch((cause) =>
                cause === "first_rejected" || cause === "rejected" || cause === "queue_full"
                  ? Effect.succeed({
                      outcome:
                        cause === "queue_full"
                          ? ("queue_full" as const)
                          : ("rate_limited" as const),
                      log: cause === "first_rejected",
                    })
                  : Effect.fail(isScheduledTaskError(cause) ? cause : dedupeError(cause)),
              ),
            );
          const deduped =
            schedule.dedupe === undefined
              ? "run"
              : yield* admit(
                  Effect.gen(function* () {
                    if ((yield* claimRelayInTx) === "duplicate") return "relay_duplicate" as const;
                    const outcome = yield* acceptWebhookDedupe(
                      task,
                      request,
                      deliveryId,
                      DateTime.toEpochMillis(now),
                      reserve,
                      takeDedupeLogSlot(task.id, DateTime.toEpochMillis(now)),
                      checkCapacity,
                      (ownerId) => replaceDeliveryRequest(ownerId, request),
                    ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
                    if (outcome === "run" || outcome === "duplicate") yield* releaseRelayInTx;
                    if (
                      outcome === "pending" ||
                      outcome === "coalesced" ||
                      (outcome === "duplicate" &&
                        (yield* takeDedupeLogSlot(task.id, DateTime.toEpochMillis(now))))
                    )
                      yield* log(outcome === "pending" ? "accepted" : outcome, {
                        signatureVerified: signature !== null,
                      });
                    return outcome;
                  }),
                );
          if (typeof deduped !== "string") {
            yield* refundRejectionSlot;
            if (deduped.log) yield* log("rate_limited");
            yield* observe(deduped.outcome);
            return { _tag: "rate_limited", outcome: deduped.outcome } as const;
          }
          if (deduped !== "run") {
            if (deduped !== "coalesced" && deduped !== "coalesced_unlogged")
              yield* refundRejectionSlot;
            const outcome =
              deduped === "pending"
                ? "accepted"
                : deduped === "coalesced_unlogged"
                  ? "coalesced"
                  : deduped === "relay_duplicate"
                    ? "duplicate"
                    : deduped;
            yield* observe(outcome);
            return { _tag: "accepted", deliveryId, outcome } as const;
          }
          const frameId = yield* random.randomBytes(6).pipe(
            Effect.map((bytes) => Buffer.from(bytes).toString("hex")),
            Effect.mapError((cause) => taskError("Could not generate frame id.", { cause })),
          );
          const rendered = renderWebhookPrompt(task.prompt, request, frameId);
          // Providers trim the prompt before checking, so whitespace around
          // it is free.
          if (rendered.prompt.trim().length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
            yield* log("dispatch_failed", {
              signatureVerified: signature !== null,
              missing: rendered.missing,
              renderedPrompt: rendered.prompt,
              error: PROMPT_TOO_LONG,
            });
            yield* releaseReplay(deliveryId);
            yield* observe("prompt_too_long");
            return {
              _tag: "accepted" as const,
              deliveryId,
              outcome: "prompt_too_long" as const,
            };
          }
          yield* refundRejectionSlot;
          const nowMs = DateTime.toEpochMillis(now);
          let queueReserved = false;
          const release = Effect.suspend(() => {
            if (!queueReserved) return Effect.void;
            queueReserved = false;
            return Ref.update(immediateQueue, (state) =>
              removeImmediateWebhookQueueEntry(state, queueKey, deliveryId),
            );
          });
          const reserveImmediate = Effect.gen(function* () {
            yield* checkCapacity;
            yield* reserve;
            yield* Ref.update(immediateQueue, (state) =>
              addImmediateWebhookQueueEntry(state, queueKey, deliveryId),
            );
            queueReserved = true;
          });
          // Commit relay claim, replay key, durable pending row, and delivery log atomically.
          const admitted = yield* admit(
            Effect.gen(function* () {
              if ((yield* claimRelayInTx) === "duplicate") return "relay_duplicate" as const;
              const outcome = yield* acceptImmediateWebhookDedupe(
                task,
                request,
                deliveryId,
                nowMs,
                reserveImmediate,
              ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
              if (outcome === "duplicate") {
                yield* releaseRelayInTx;
                if (yield* takeDedupeLogSlot(task.id, nowMs))
                  yield* log("duplicate", { signatureVerified: signature !== null });
                return "duplicate" as const;
              }
              yield* enqueueImmediateWebhookPending(task, request, deliveryId, nowMs).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
              );
              yield* log("accepted", {
                signatureVerified: signature !== null,
                missing: rendered.missing,
                renderedPrompt: rendered.prompt,
              });
              return "accepted" as const;
            }),
          ).pipe(Effect.onError(() => release));
          if (typeof admitted !== "string") {
            yield* release;
            if (admitted.log) yield* log("rate_limited");
            yield* observe(admitted.outcome);
            return { _tag: "rate_limited", outcome: admitted.outcome } as const;
          }
          if (admitted === "duplicate" || admitted === "relay_duplicate") {
            yield* release;
            yield* observe("duplicate");
            return { _tag: "accepted", deliveryId, outcome: "duplicate" } as const;
          }
          yield* observe("accepted");
          const permit = yield* webhookPermit(task.id);
          const cleanupImmediate = deleteImmediatePendingInTx(deliveryId).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.ignore,
            Effect.andThen(release),
          );
          yield* runWebhookDelivery(task, deliveryId, rendered.prompt).pipe(
            permit.withPermits(1),
            Effect.ensuring(cleanupImmediate),
            Effect.forkIn(serviceScope),
          );
          return { _tag: "accepted" as const, deliveryId, outcome: "accepted" as const };
        }),
      );
    });

    const dispatchPending = Effect.fn("ScheduledTaskService.dispatchPendingWebhooks")(function* () {
      const now = DateTime.toEpochMillis(yield* localNow);
      if (yield* pendingWebhooks.isIdle(now)) return;
      const readVersion = yield* pendingWebhooks.version;
      const activeImmediate = [...(yield* Ref.get(immediateQueue)).active];
      const excludeActive =
        activeImmediate.length === 0
          ? sql``
          : sql`AND delivery_id NOT IN ${sql.in(activeImmediate)}`;
      yield* sql`UPDATE scheduled_task_webhook_pending SET state = 'dispatching'
        WHERE state = 'pending' AND due_at <= ${now} ${excludeActive}`;
      const tasks = yield* sql<{ task_id: ScheduledTaskId }>`
        SELECT DISTINCT task_id FROM scheduled_task_webhook_pending
        WHERE state IN ('dispatching', 'running', 'completed', 'failed') ${excludeActive}
      `.pipe(NodeSqliteClient.readOnly);
      // Workers can leave rows behind to retry, so keep polling while any are claimed.
      if (tasks.length === 0) {
        const [next] = yield* sql<{ due_at: number | null }>`
          SELECT MIN(due_at) AS due_at FROM scheduled_task_webhook_pending WHERE state = 'pending' ${excludeActive}
        `.pipe(NodeSqliteClient.readOnly);
        yield* pendingWebhooks.record(readVersion, next?.due_at ?? Infinity, now);
      }
      yield* Effect.forEach(
        tasks,
        ({ task_id: taskId }) => {
          // One worker per task waits on its permit, then drains persisted rows in order.
          // Other tasks remain independent and ticks never reload an active task's payloads.
          const dispatch = Effect.gen(function* () {
            while (true) {
              const activeNow = [...(yield* Ref.get(immediateQueue)).active];
              const [entry] = yield* sql<{
                delivery_id: string;
                coalesce_key: string;
                task_json: string;
                request_json: string;
                state: string;
              }>`
              SELECT delivery_id, coalesce_key, task_json, request_json, state FROM scheduled_task_webhook_pending
              WHERE task_id = ${taskId} AND state IN ('dispatching', 'running', 'completed', 'failed')
                ${activeNow.length === 0 ? sql`` : sql`AND delivery_id NOT IN ${sql.in(activeNow)}`}
              ORDER BY due_at, rowid LIMIT 1
            `.pipe(NodeSqliteClient.readOnly);
              if (entry === undefined) return;
              const remove = sql`DELETE FROM scheduled_task_webhook_pending WHERE delivery_id = ${entry.delivery_id}`;
              if (entry.state === "completed" || entry.state === "failed") {
                if (entry.state === "failed") {
                  yield* markDeliveryFailed(entry.delivery_id, "The run failed to start.");
                  yield* releaseFailedDelivery(entry.delivery_id);
                }
                yield* remove;
                continue;
              }
              const prepared = yield* preparePendingWebhookEntry({
                taskId,
                entry,
                findTask,
                randomFrameId: random
                  .randomBytes(6)
                  .pipe(Effect.map((bytes) => Buffer.from(bytes).toString("hex"))),
              }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.exit);
              if (Exit.isFailure(prepared)) {
                if (Cause.hasInterruptsOnly(prepared.cause))
                  return yield* Effect.failCause(prepared.cause);
                yield* markDeliveryFailed(
                  entry.delivery_id,
                  "The pending webhook payload could not be prepared.",
                );
                yield* releaseFailedDelivery(entry.delivery_id);
                yield* remove;
                continue;
              }
              const { task, taskJson, rendered, alreadyRendered } = prepared.value;
              if (rendered.prompt.trim().length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
                yield* markDeliveryFailed(entry.delivery_id, PROMPT_TOO_LONG);
                yield* releaseFailedDelivery(entry.delivery_id);
              } else {
                if (taskJson !== null)
                  yield* sql`UPDATE scheduled_task_webhook_pending SET task_json = ${taskJson} WHERE delivery_id = ${entry.delivery_id}`;
                if (!alreadyRendered) yield* markDeliveryRendered(entry.delivery_id, rendered);
                if (!(yield* runWebhookDelivery(task, entry.delivery_id, rendered.prompt))) return;
              }
              yield* remove;
            }
          });
          // The worker owns its reservation, so an interrupt anywhere still releases it.
          return Effect.acquireUseRelease(
            Ref.modify(pendingInFlight, (active) =>
              active.has(taskId)
                ? ([false, active] as const)
                : ([true, new Set(active).add(taskId)] as const),
            ),
            (reserved) =>
              reserved
                ? webhookPermit(taskId).pipe(
                    Effect.flatMap((permit) => dispatch.pipe(permit.withPermits(1))),
                    Effect.catch((cause) =>
                      Effect.logWarning("Pending webhook dispatch failed", { cause }),
                    ),
                    Effect.withSpan("ScheduledTaskService.dispatchPendingWebhook", {
                      root: true,
                    }),
                  )
                : Effect.void,
            (reserved) =>
              reserved
                ? Ref.update(pendingInFlight, (active) => {
                    const next = new Set(active);
                    next.delete(taskId);
                    return next;
                  })
                : Effect.void,
          ).pipe(Effect.forkIn(serviceScope));
        },
        { discard: true },
      );
    });
    yield* scheduler.register("webhook-coalescing", dispatchPending());

    return ScheduledTaskService.of({
      list,
      subscribeList,
      upsert,
      readObservation,
      setEnabled,
      delete: deleteTask,
      deleteForThread,
      moveThreadTasks,
      runNow,
      rotateWebhookToken,
      listWebhookDeliveries,
      getWebhookDelivery,
      triggerWebhook,
    });
  }),
);
