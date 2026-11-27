import {
  ScheduledTaskError,
  scheduledTaskThreadMode,
  type ScheduledTask,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertInput,
  type ScheduledTaskWebhookFilter,
} from "@exodus/contracts/legacy-ade";
import type { ProjectId, ScheduledTaskId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import { retireScheduledTaskObservationInTx } from "../../../automation/delivery/scheduledTaskObservation.ts";
import { OrchestratorDispatchError } from "../../../execution/engine/commands/router/errors.ts";
import { userFacingDispatchErrorMessage } from "../../../execution/engine/policy/messages/UserFacingErrors.ts";
import type { ThreadManagementService } from "../../../execution/engine/threads/ThreadManagementService.ts";
import {
  RUN_TARGET_CHANGED,
  type ScheduledTaskRow,
  type WebhookOrigin,
  decodeRow,
  decodeScheduleJson,
  iso,
  localNow,
  nextRunAt,
  requireFutureOnce,
  taskScanColumns,
  type makeScheduledTaskStore,
} from "./scheduledTaskStore.ts";

const isOrchestratorDispatchError = Schema.is(OrchestratorDispatchError);

export function errorMessage(error: unknown): string {
  const failure = Cause.isCause(error) ? Cause.squash(error) : error;
  return failure instanceof Error ? failure.message : String(failure);
}

export function dispatchErrorMessage(cause: Cause.Cause<unknown>): string {
  const failure = Cause.squash(cause);
  // Direct orchestration refusals are user-facing; nested defects can contain private data.
  return isOrchestratorDispatchError(failure) && typeof failure.cause === "string"
    ? (userFacingDispatchErrorMessage(failure.cause) ?? errorMessage(failure))
    : errorMessage(failure);
}

export type ScheduledTaskTarget = Pick<ScheduledTask, "projectId" | "threadId" | "createdAt">;

/**
 * Clients that predate thread modes send none, and may send a thread loaded before the first run
 * bound one. An edit keeps the stored mode; binding a thread to a new-thread task continues it.
 */
export function resolveThreadMode(
  input: Pick<ScheduledTaskUpsertInput, "threadId" | "threadMode">,
  existing: Pick<ScheduledTask, "threadId" | "threadMode"> | null,
): ScheduledTaskThreadMode {
  if (input.threadMode !== undefined) return input.threadMode;
  const stored = existing === null ? "new_thread" : scheduledTaskThreadMode(existing);
  return stored === "new_thread" && input.threadId != null ? "continue" : stored;
}

export const isExpectedTarget = (
  task: ScheduledTask | null,
  expected: ScheduledTaskTarget | undefined,
) =>
  expected === undefined ||
  (task?.projectId === expected.projectId &&
    task.threadId === expected.threadId &&
    task.createdAt === expected.createdAt);

export function taskError(message: string, input?: { taskId?: ScheduledTaskId; cause?: unknown }) {
  return new ScheduledTaskError({
    message,
    ...(input?.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

// Reads every run row but only the queued runs' messages, so the cost per
// due interval tracks the thread's run count, not its transcript.
export const queuedOccurrence = Effect.fn("ScheduledTaskService.queuedOccurrence")(function* (
  threadManagement: ThreadManagementService["Service"],
  taskId: ScheduledTaskId,
  threadId: ThreadId,
) {
  const { runs } = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
  const queued = runs.filter((run) => run.status === "queued");
  if (queued.length === 0) return null;
  const queuedMessageIds = new Set(queued.map((run) => run.userMessageId));
  const { messages } = yield* threadManagement.getThreadRecords(threadId, ["messages"], {
    messageIds: [...queuedMessageIds],
  });
  const taskMessageIds = new Set(
    messages.filter((message) => message.scheduledTaskId === taskId).map((message) => message.id),
  );
  const occurrences = queued.filter((run) => taskMessageIds.has(run.userMessageId));
  return occurrences.some((run) => run.queueHeld === true)
    ? "held"
    : occurrences.length > 0
      ? "queued"
      : null;
});

const requireUnprotectedDestinationThread = Effect.fn(
  "ScheduledTaskService.requireUnprotectedDestinationThread",
)(function* (sql: SqlClient.SqlClient, threadId: ThreadId, taskId: ScheduledTaskId) {
  const [protectedBinding] = yield* sql`
    SELECT 1 FROM exodus_execution_bindings WHERE thread_id = ${threadId}
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError((cause) =>
      taskError("Could not verify the native schedule destination.", { taskId, cause }),
    ),
  );
  if (protectedBinding !== undefined) {
    return yield* taskError("This destination requires an Automation execution rule.", { taskId });
  }
});

export const requireDestinationThread = Effect.fn("ScheduledTaskService.requireDestinationThread")(
  function* (
    sql: SqlClient.SqlClient,
    threadManagement: ThreadManagementService["Service"],
    threadId: ThreadId,
    projectId: ProjectId,
    taskId: ScheduledTaskId,
  ) {
    const thread = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError((cause) =>
          taskError("Could not read the destination thread.", { taskId, cause }),
        ),
      );
    if (thread === null || thread.deletedAt !== null) {
      return yield* taskError("That thread no longer exists.", { taskId });
    }
    if (thread.archivedAt !== null) {
      return yield* taskError(
        "That thread is archived. Unarchive it or pick another destination.",
        { taskId },
      );
    }
    if (thread.projectId !== projectId) {
      return yield* taskError("That thread belongs to a different project.", { taskId });
    }
    yield* requireUnprotectedDestinationThread(sql, threadId, taskId);
  },
);

export const verifyScheduledDestinationThread = Effect.fn(
  "ScheduledTaskService.verifyScheduledDestinationThread",
)(function* (
  sql: SqlClient.SqlClient,
  threadManagement: ThreadManagementService["Service"],
  threadId: ThreadId,
  projectId: ProjectId,
  taskId: ScheduledTaskId,
  existingTask: Pick<ScheduledTask, "threadId" | "projectId"> | null,
) {
  if (threadId !== existingTask?.threadId || projectId !== existingTask?.projectId) {
    yield* requireDestinationThread(sql, threadManagement, threadId, projectId, taskId);
  } else {
    yield* requireUnprotectedDestinationThread(sql, threadId, taskId);
  }
});

const webhookFilters = (filters: ReadonlyArray<ScheduledTaskWebhookFilter> | undefined) =>
  filters?.length ? { filters } : {};

export function normalizeUpsertSchedule(
  inputSchedule: ScheduledTaskUpsertInput["schedule"],
  existingSchedule: ScheduledTask["schedule"] | undefined,
): ScheduledTask["schedule"] {
  if (inputSchedule.type === "webhook") {
    return {
      type: "webhook",
      signature:
        inputSchedule.signature == null
          ? null
          : {
              header: inputSchedule.signature.header.toLowerCase(),
              encoding: inputSchedule.signature.encoding,
              prefix: inputSchedule.signature.prefix,
            },
      maxDeliveryAgeMinutes: inputSchedule.maxDeliveryAgeMinutes ?? null,
      ...(inputSchedule.dedupe === undefined
        ? existingSchedule?.type === "webhook" && existingSchedule.dedupe !== undefined
          ? { dedupe: existingSchedule.dedupe }
          : {}
        : { dedupe: inputSchedule.dedupe }),
      ...webhookFilters(
        // Omitted keeps the stored filters, so a client that predates
        // them can re-save a task without clearing them.
        inputSchedule.filters ??
          (existingSchedule?.type === "webhook" ? existingSchedule.filters : undefined),
      ),
    };
  }
  return inputSchedule.type === "once"
    ? { type: "once", runAt: DateTime.formatIso(DateTime.toUtc(DateTime.makeUnsafe(inputSchedule.runAt))) }
    : inputSchedule;
}

const isScheduledTaskError = Schema.is(ScheduledTaskError);

export function makeScheduledTaskLifecycleStore(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly store: ReturnType<typeof makeScheduledTaskStore>;
  readonly readWebhookOrigin: Effect.Effect<WebhookOrigin>;
  readonly notifyChanged: Effect.Effect<void>;
  readonly provideObservation: <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient | SourceAuthorization.SourceAuthorization>,
  ) => Effect.Effect<A, E>;
}) {
  const { sql, store, readWebhookOrigin, notifyChanged, provideObservation } = deps;
  const { getRows, targetMatches, advanceRetargetedOccurrence } = store;

  const deleteRow = (id: ScheduledTaskId, expectedTarget?: ScheduledTaskTarget) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const deleted = yield* sql`
            DELETE FROM scheduled_tasks WHERE task_id = ${id} AND ${targetMatches(expectedTarget)}
            RETURNING task_id
          `;
          if (expectedTarget !== undefined && deleted.length === 0) {
            return yield* taskError("The authorized schedule task target changed.", { taskId: id });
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

  const setEnabled = Effect.fn("ScheduledTaskService.setEnabled")(function* (input: {
    readonly id: ScheduledTaskId;
    readonly enabled: boolean;
  }) {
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
          yield* requireFutureOnce({ enabled: input.enabled, schedule: existing.schedule }, now, input.id);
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

  const deleteTasksForThread = (threadId: ThreadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
          DELETE FROM scheduled_task_webhook_deliveries
          WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE thread_id = ${threadId})
        `;
          const deleted = yield* sql<{ task_id: ScheduledTaskId }>`
          DELETE FROM scheduled_tasks WHERE thread_id = ${threadId} RETURNING task_id
        `;
          const now = iso(yield* localNow);
          for (const { task_id } of deleted)
            yield* provideObservation(retireScheduledTaskObservationInTx(task_id, now));
          return deleted;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          taskError("Could not delete thread's schedule tasks.", { cause }),
        ),
      );

  const moveThreadTasks = Effect.fn("ScheduledTaskService.moveThreadTasks")(function* (input: {
    readonly threadIds: ReadonlyArray<ThreadId>;
    readonly projectId: ProjectId;
  }) {
    if (input.threadIds.length === 0) return;
    const destination = sql`project_id != ${input.projectId} AND thread_id IN ${sql.in(input.threadIds)}`;
    const moved = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const now = yield* localNow;
          const running = yield* sql<
            Pick<ScheduledTaskRow, "task_id" | "next_run_at" | "last_run_at" | "enabled" | "schedule_json">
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

  return { deleteRow, setEnabled, deleteTasksForThread, moveThreadTasks };
}
