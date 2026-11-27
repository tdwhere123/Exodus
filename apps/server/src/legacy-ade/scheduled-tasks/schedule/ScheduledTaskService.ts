import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  ScheduledTask,
  ScheduledTaskError,
  type ScheduledTaskDeleteInput,
  type ScheduledTaskDeleteResult,
  type ScheduledTaskGetWebhookDeliveryInput,
  type ScheduledTaskGetWebhookDeliveryResult,
  type ScheduledTaskListResult,
  type ScheduledTaskListWebhookDeliveriesInput,
  type ScheduledTaskListWebhookDeliveriesResult,
  type ScheduledTaskMutationResult,
  type ScheduledTaskRotateWebhookTokenInput,
  type ScheduledTaskRunNowInput,
  type ScheduledTaskRunNowResult,
  type ScheduledTaskSetEnabledInput,
  type ScheduledTaskUpsertInput,
} from "@exodus/contracts/legacy-ade";
import {
  ScheduledTaskId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import * as SecretRequests from "../../../access/secrets/SecretRequests.ts";
import {
  makeObservationExecution,
  ObservationExecutionAdmission,
} from "../../../automation/delivery/observationExecution.ts";
import { makeScheduledObservation } from "../../../automation/delivery/scheduledObservation.ts";
import {
  bindScheduledTaskOwnerInTx,
  readScheduledTaskObservation,
} from "../../../automation/delivery/scheduledTaskObservation.ts";
import { WebhookObservationConnector } from "../../../automation/delivery/webhookObservation.ts";
import * as ThreadLaunchService from "../../../execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as DueHint from "../../../platform/clock/DueHint.ts";
import * as Scheduler from "../../../platform/clock/Scheduler.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import * as ManagedProjectFolders from "../../../workspace/project/store/ManagedProjectFolders.ts";
import {
  emptyImmediateWebhookQueueState,
  makeWebhookRateState,
} from "../webhook/webhookDedupe.ts";
import {
  makeWebhookDeliveryLog,
  makeWebhookToken,
  makeWebhookTokenRotator,
} from "../webhook/webhookDeliveryLog.ts";
import {
  makeWebhookIngress,
  type WebhookTriggerRequest,
  type WebhookTriggerResult,
} from "../webhook/webhookIngress.ts";
import { makeWebhookQueueDispatcher } from "../webhook/webhookQueueDispatcher.ts";
import { isSameSchedule } from "../../../host/perception/scheduleClockPrimitives.ts";
import {
  isExpectedTarget,
  makeScheduledTaskLifecycleStore,
  normalizeUpsertSchedule,
  resolveThreadMode,
  taskError,
  verifyScheduledDestinationThread,
  type ScheduledTaskTarget,
} from "./scheduledTaskExecutionGuards.ts";
import { makeOccurrenceRecorder } from "./scheduledTaskOccurrence.ts";
import { makeScheduledTaskRunner } from "./scheduledTaskRunner.ts";
import {
  ScheduledTaskWebhookOrigin,
  type ScheduledTaskRow,
  decodeRow,
  iso,
  loadStartupDueOccurrences,
  localNow,
  makeScheduledTaskStore,
  nextRunAt,
  requireFutureOnce,
} from "./scheduledTaskStore.ts";

export {
  WEBHOOK_ROUTE_PREFIX,
  relayHookBaseUrl,
  ScheduledTaskWebhookOrigin,
  listDueTasks,
} from "./scheduledTaskStore.ts";
export type {
  WebhookTriggerRequest,
  WebhookDeliveryOutcome,
  WebhookTriggerResult,
} from "../webhook/webhookIngress.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);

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
    const deliveryLog = makeWebhookDeliveryLog(sql);
    const { listWebhookDeliveries, getWebhookDelivery } = deliveryLog;
    const random = yield* SecureRandom.SecureRandom;
    const digest = yield* Digest.Digest;
    const mac = yield* Mac.Mac;
    const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const serviceScope = yield* Effect.scope;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const sourceAuthorization = yield* SourceAuthorization.SourceAuthorization;
    const observationEvents = yield* Effect.serviceOption(OrchestrationEventStore);
    const webhookObservationConnector = yield* WebhookObservationConnector;
    const observationContext = Context.make(SqlClient.SqlClient, sql).pipe(
      Context.add(SourceAuthorization.SourceAuthorization, sourceAuthorization),
      (context) =>
        webhookObservationConnector === undefined
          ? context
          : Context.add(WebhookObservationConnector, webhookObservationConnector)(context),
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
    const pendingInFlight = yield* Ref.make<ReadonlySet<ScheduledTaskId>>(new Set());
    const immediateQueue = yield* Ref.make(emptyImmediateWebhookQueueState);
    const activeRuns = yield* Ref.make<ReadonlySet<ScheduledTaskId>>(new Set());
    const rateState = yield* makeWebhookRateState;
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
      findTask,
      findWebhookCredentials,
      loadTask,
      saveTask,
      advanceRetargetedOccurrence,
    } = store;
    const occurrences = makeOccurrenceRecorder(
      sql,
      store,
      readWebhookOrigin,
      threadManagement,
      notifyChanged,
    );
    const lifecycleStore = makeScheduledTaskLifecycleStore({
      sql,
      store,
      readWebhookOrigin,
      notifyChanged,
      provideObservation,
    });
    const newWebhookToken = makeWebhookToken(random);

    let deleteForThreadRef!: ScheduledTaskService["Service"]["deleteForThread"];
    // A deletion before the first bind already ran its cleanup. A later deletion finds the binding.
    const checkBoundThread = (threadId: ThreadId) =>
      threadManagement.getThreadShell(threadId).pipe(
        Effect.flatMap((shell) =>
          shell === null || shell.deletedAt !== null ? deleteForThreadRef(threadId) : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not check the first scheduled thread after binding.", cause),
        ),
      );

    const runner = makeScheduledTaskRunner({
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
    });
    yield* occurrences.recoverInterruptedRuns;
    yield* scheduler.register("scheduled-tasks", runner.runDueTasks());

    const queueDispatcher = makeWebhookQueueDispatcher({
      sql,
      random,
      serviceScope,
      pendingInFlight,
      immediateQueue,
      pendingWebhooks,
      findTask,
      rateState,
      deliveryLog,
      runTask: runner.runTask,
    });
    yield* scheduler.register("webhook-coalescing", queueDispatcher.dispatchPending());

    const ingress = makeWebhookIngress({
      sql,
      random,
      digest,
      mac,
      startupTime,
      startedAt,
      provideObservation,
      readObservation,
      store,
      deliveryLog,
      rateState,
      pendingWebhooks,
      immediateQueue,
      dispatchImmediate: queueDispatcher.dispatchImmediate,
    });
    const rotateWebhookToken = makeWebhookTokenRotator({ sql, random, loadTask, notifyChanged });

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
      const schedule = normalizeUpsertSchedule(input.schedule, existingTask?.schedule);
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

    const deleteTask: ScheduledTaskService["Service"]["delete"] = (input, expectedTarget) =>
      lifecycleStore.deleteRow(input.id, expectedTarget).pipe(
        Effect.andThen(rateState.forgetWebhookTask(input.id)),
        Effect.andThen(notifyChanged),
        Effect.as({ id: input.id }),
      );

    const deleteForThread = Effect.fn("ScheduledTaskService.deleteForThread")(function* (
      threadId: ThreadId,
    ) {
      // Check the current binding in the transaction: an automation may have
      // been unbound or moved since thread deletion queued this cleanup.
      const removed = yield* lifecycleStore.deleteTasksForThread(threadId);
      yield* Effect.forEach(removed, ({ task_id }) => rateState.forgetWebhookTask(task_id), {
        discard: true,
      });
      if (removed.length > 0) yield* notifyChanged;
    });
    deleteForThreadRef = deleteForThread;

    return ScheduledTaskService.of({
      list,
      subscribeList,
      upsert,
      readObservation,
      setEnabled: lifecycleStore.setEnabled,
      delete: deleteTask,
      deleteForThread,
      moveThreadTasks: lifecycleStore.moveThreadTasks,
      runNow: runner.runNow,
      rotateWebhookToken,
      listWebhookDeliveries,
      getWebhookDelivery,
      triggerWebhook: ingress.triggerWebhook,
    });
  }),
);
