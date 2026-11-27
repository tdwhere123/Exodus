import type { MessageId, ScheduledTaskId, ThreadId } from "@exodus/contracts/protocol/identity";
import { ScheduledTaskError, type ScheduledTask } from "@exodus/contracts/legacy-ade";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as SqlClient from "effect/sql/SqlClient";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import { latestRootProviderFailure } from "@exodus/shared/orchestrationV2ThreadError";
import { taskError, type ScheduledTaskTarget } from "./scheduledTaskExecutionGuards.ts";
import {
  type ScheduledTaskRow,
  type WebhookOrigin,
  decodeRow,
  iso,
  localNow,
  nextRunAfterRun,
  nextRunAt,
  taskScanColumns,
  type makeScheduledTaskStore,
} from "./scheduledTaskStore.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);
const RUN_OUTCOME_WAIT_MS = 24 * 60 * 60 * 1_000;
export const HELD_OCCURRENCE_ERROR =
  "A previous occurrence is held in the thread queue. Resume or remove it to run this task again.";
const UNSUCCESSFUL_RUN_ERRORS = {
  failed: "The run failed.",
  interrupted: "The run was stopped.",
  cancelled: "The run was cancelled.",
  rolled_back: "The run was rolled back.",
} as const;

export const makeOccurrenceRecorder = (
  sql: SqlClient.SqlClient,
  store: ReturnType<typeof makeScheduledTaskStore>,
  readWebhookOrigin: Effect.Effect<WebhookOrigin>,
  threadManagement: ThreadManagementService.ThreadManagementService["Service"],
  notifyChanged: Effect.Effect<void>,
) => {
  const { getRows, targetMatches } = store;
  const markRunning = (
    id: ScheduledTaskId,
    startedAtIso: string,
    webhookDeliveryId?: string,
    expectedTarget?: ScheduledTaskTarget,
  ) =>
    sql<{ task_id: string }>`
        UPDATE scheduled_tasks
        SET updated_at = ${startedAtIso},
            last_run_at = ${startedAtIso},
            last_run_webhook_delivery_id = ${webhookDeliveryId ?? null},
            last_run_status = 'running',
            last_run_error = NULL
        WHERE task_id = ${id} AND ${targetMatches(expectedTarget)}
        RETURNING task_id
      `.pipe(
      Effect.mapError((cause) =>
        taskError("Could not mark schedule task as running.", { taskId: id, cause }),
      ),
      Effect.flatMap((rows) =>
        rows.length > 0 ? Effect.void : taskError("Schedule task not found.", { taskId: id }),
      ),
    );

  const markCompleted = (input: {
    readonly id: ScheduledTaskId;
    readonly completedAtIso: string;
    readonly nextRunAtIso: string | null;
    readonly status: "succeeded" | "failed";
    readonly error: string | null;
    readonly startedAtIso: string;
    readonly target: ScheduledTaskTarget;
  }) =>
    sql`
        UPDATE scheduled_tasks
        SET updated_at = ${input.completedAtIso},
            next_run_at = ${input.nextRunAtIso},
            last_run_status = ${input.status},
            last_run_error = ${input.error},
            run_count = run_count + 1
        WHERE task_id = ${input.id}
          AND last_run_status = 'running'
          AND last_run_at = ${input.startedAtIso}
          AND ${targetMatches(input.target)}
        RETURNING task_id
      `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError((cause) =>
        taskError("Could not record schedule task run.", { taskId: input.id, cause }),
      ),
    );

  // A failure between markRunning and markCompleted must still write a terminal record:
  // runDueTasks skips 'running' rows forever, and the dispatch may already have gone out,
  // so next_run_at must advance. Pending webhook attempts count only with their completion.
  const releaseStuckRun = Effect.fn("ScheduledTaskService.releaseStuckRun")(
    function* (
      id: ScheduledTaskId,
      target: ScheduledTaskTarget,
      startedAtIso: string,
      message: string,
      pendingDeliveryId?: string,
    ) {
      const now = yield* localNow;
      const [row] = yield* getRows(id, target);
      if (row?.last_run_status !== "running" || row.last_run_at !== startedAtIso) return;
      const source = yield* decodeRow(row, yield* readWebhookOrigin);
      yield* sql`
          UPDATE scheduled_tasks
          SET last_run_status = 'failed',
              last_run_error = ${message},
              next_run_at = ${nextRunAfterRun({ ...source, lastRunAt: startedAtIso }, now)},
              updated_at = ${iso(now)},
              run_count = run_count + CASE WHEN EXISTS (
                SELECT 1 FROM scheduled_task_webhook_pending
                WHERE delivery_id = ${pendingDeliveryId ?? null} AND state = 'running'
              ) THEN 0 ELSE 1 END
          WHERE task_id = ${id} AND last_run_status = 'running'
            AND last_run_at = ${startedAtIso} AND ${targetMatches(target)}
        `;
      yield* notifyChanged;
    },
    (effect, taskId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not release stuck schedule task run", {
            taskId,
            cause,
          }),
        ),
      ),
  );

  const bindThread = Effect.fn("ScheduledTaskService.bindThread")(
    function* (task: ScheduledTask, threadId: ThreadId, startedAtIso: string) {
      const bound = yield* sql`
          UPDATE scheduled_tasks SET thread_id = ${threadId}
          WHERE task_id = ${task.id} AND created_at = ${task.createdAt}
            AND project_id = ${task.projectId}
            AND thread_id IS NULL AND thread_mode != 'new_thread'
            AND last_run_status = 'running' AND last_run_at = ${startedAtIso}
          RETURNING task_id
        `;
      return bound.length > 0;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not bind a scheduled task to its first thread.", cause).pipe(
        Effect.as(false),
      ),
    ),
  );

  // A dispatch is recorded once the message is accepted; the provider can still
  // reject the turn after that, so follow the run and record its failure. A one-time
  // task whose turn completed at or after its runAt is spent, so it is removed; its
  // thread stays. A paused task always has a NULL next_run_at, so that alone proves nothing.
  const recordRunOutcome = Effect.fn("ScheduledTaskService.recordRunOutcome")(function* (
    taskId: ScheduledTaskId,
    startedAtIso: string,
    threadId: ThreadId,
    messageId: MessageId,
  ) {
    const shell = yield* threadManagement.getThreadShell(threadId);
    if (shell === null) return;
    const thread = { projectId: shell.projectId, threadId };
    const { runs } = yield* threadManagement.getProjectThreadRecords(thread, ["runs"]);
    const dispatched = runs.find((run) => run.userMessageId === messageId);
    if (dispatched === undefined) return;
    const { run } = yield* threadManagement.waitForThread({
      ...thread,
      runId: dispatched.id,
      timeoutMs: RUN_OUTCOME_WAIT_MS,
    });
    if (run === null || !ThreadManagementService.isTerminalRunStatus(run.status)) return;
    if (run.status === "completed") {
      const removed = yield* sql`
          DELETE FROM scheduled_tasks
          WHERE task_id = ${taskId} AND last_run_at = ${startedAtIso}
            AND last_run_status = 'succeeded' AND next_run_at IS NULL
            AND json_extract(schedule_json, '$.type') = 'once'
            AND julianday(last_run_at) >= julianday(json_extract(schedule_json, '$.runAt'))
          RETURNING task_id
        `;
      if (removed.length > 0) yield* notifyChanged;
      return;
    }
    // Only the run's failed errors feed latestRootProviderFailure; a long-lived task
    // thread holds tens of thousands of items.
    const { turnItems, messages } = yield* threadManagement.getProjectThreadRecords(
      thread,
      ["turnItems", "messages"],
      {
        messageIds: [messageId],
        turnItemRunId: run.id,
        turnItemTypes: ["error"],
        turnItemStatuses: ["failed"],
      },
    );
    // A queued message promoted to a steer cancels its run and joins the active one.
    if (
      run.status === "cancelled" &&
      messages.find((message) => message.id === messageId)?.runId !== run.id
    )
      return;
    const error =
      latestRootProviderFailure(run, turnItems)?.message ?? UNSUCCESSFUL_RUN_ERRORS[run.status];
    const updated = yield* sql`
        UPDATE scheduled_tasks
        SET last_run_status = 'failed', last_run_error = ${error}
        WHERE task_id = ${taskId} AND last_run_at = ${startedAtIso}
          AND (last_run_status = 'succeeded'
            OR (last_run_status = 'failed' AND last_run_error = ${HELD_OCCURRENCE_ERROR}))
        RETURNING task_id
      `;
    if (updated.length > 0) yield* notifyChanged;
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

  // Recover crash-left running rows that the due-task filter would otherwise skip forever.
  const recoverInterruptedRuns = Effect.gen(function* () {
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

  const persistCompletedRun = Effect.fnUntraced(function* (input: {
    readonly taskId: ScheduledTaskId;
    readonly active: ScheduledTask;
    readonly target: ScheduledTaskTarget;
    readonly expectedTarget: ScheduledTaskTarget | undefined;
    readonly startedAtTime: DateTime.DateTime;
    readonly startedAtIso: string;
    readonly messageId: MessageId;
    readonly webhookDeliveryId: string | undefined;
    readonly runSucceeded: boolean;
    readonly threadId: ThreadId | null;
    readonly lastRunError: string | null;
    readonly serviceScope: Scope.Scope;
  }) {
    const {
      taskId,
      active,
      target,
      expectedTarget,
      startedAtTime,
      startedAtIso,
      messageId,
      webhookDeliveryId,
      runSucceeded,
      threadId,
      lastRunError,
      serviceScope,
    } = input;
    const completedAt = yield* localNow;
    const lastRunStatus = runSucceeded ? ("succeeded" as const) : ("failed" as const);
    const origin = yield* readWebhookOrigin;
    const record = Effect.gen(function* () {
      const [row] = yield* getRows(taskId, target);
      if (row === undefined && expectedTarget !== undefined) {
        return yield* taskError("The authorized schedule task target changed.", { taskId });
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
          scheduleSource.schedule.type === "once" ? startedAtTime : completedAt,
        ),
        lastRunStatus,
        lastRunError,
        runCount: scheduleSource.runCount + 1,
      };
      // startedAtIso in the guard ensures this writes only to the row this run marked as running.
      const completion = markCompleted({
        id: taskId,
        completedAtIso: completed.updatedAt,
        nextRunAtIso: completed.nextRunAt,
        status: lastRunStatus,
        error: lastRunError,
        startedAtIso,
        target,
      });
      let written = false;
      if (webhookDeliveryId === undefined) written = yield* completion;
      else {
        const pending =
          yield* sql`SELECT 1 FROM scheduled_task_webhook_pending WHERE delivery_id = ${webhookDeliveryId}`;
        if (pending.length === 0) written = yield* completion;
        else {
          const counted =
            yield* sql`UPDATE scheduled_task_webhook_pending SET state = ${runSucceeded ? "completed" : "failed"}
            WHERE delivery_id = ${webhookDeliveryId} AND state NOT IN ('completed', 'failed') RETURNING delivery_id`;
          if (counted.length > 0) written = yield* completion;
        }
      }
      if (!written && expectedTarget !== undefined) {
        return yield* taskError("The authorized schedule task run changed.", { taskId });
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
                webhookDeliveryId === undefined
                  ? "Could not record schedule task run."
                  : "Could not record webhook completion.",
                { taskId, cause },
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
    return recorded;
  });

  return {
    markRunning,
    releaseStuckRun,
    bindThread,
    persistCompletedRun,
    rescheduleMissedRun,
    recoverInterruptedRuns,
  };
};
