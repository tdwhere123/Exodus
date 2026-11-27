import { ScheduledTaskError } from "@exodus/contracts/legacy-ade";
import { ScheduledTask, scheduledTaskThreadMode } from "@exodus/contracts/legacy-ade";
import { ScheduledTaskId, type ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { Fragment } from "effect/sql/Statement";
import { planScheduledOccurrences } from "../../../host/perception/scheduleClockPrimitives.ts";
import { nextScheduledRunAt } from "../../../host/perception/scheduleClockPrimitives.ts";


export type ScheduledTaskTarget = Pick<ScheduledTask, "projectId" | "threadId" | "createdAt">;

export function taskError(message: string, input?: { taskId?: ScheduledTaskId; cause?: unknown }) {
  return new ScheduledTaskError({
    message,
    ...(input?.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

export const RUN_TARGET_CHANGED = "The scheduled task destination changed during the run.";

export const WEBHOOK_ROUTE_PREFIX = "/api/hooks";

export interface WebhookOrigin {
  readonly relayHookBaseUrl: string | null;
}

const ENDPOINT_KEY = /^[0-9a-f]{16}$/;

export function relayHookBaseUrl(input: {
  readonly relayUrl: string;
  readonly tunnelName: string | undefined;
}): string | null {
  const endpointKey = input.tunnelName?.split("-").at(-1);
  const relayUrl = input.relayUrl.replace(/\/+$/, "");
  if (relayUrl === "" || endpointKey === undefined || !ENDPOINT_KEY.test(endpointKey)) {
    return null;
  }
  return `${relayUrl}/v1/hooks/${endpointKey}`;
}

export class ScheduledTaskWebhookOrigin extends Context.Reference<Effect.Effect<WebhookOrigin>>(
  "@exodus/server/legacy-ade/scheduled-tasks/schedule/scheduledTaskStore/ScheduledTaskWebhookOrigin",
  {
    defaultValue: () => Effect.succeed({ relayHookBaseUrl: null }),
  },
) {}

const decodeTask = Schema.decodeUnknownEffect(ScheduledTask);
export const decodeTaskId = Schema.decodeUnknownOption(ScheduledTaskId);
export const decodeScheduleJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ScheduledTask.fields.schedule),
);
const decodeWorkspaceStrategyJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ScheduledTask.fields.workspaceStrategy),
);
const decodeModelSelectionJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ScheduledTask.fields.modelSelection),
);
export interface ScheduledTaskRow {
  readonly task_id: string;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: number;
  readonly schedule_json: string;
  readonly project_id: string;
  readonly thread_id: string | null;
  readonly thread_mode: string;
  readonly workspace_strategy_json: string;
  readonly model_selection_json: string;
  readonly runtime_mode: string;
  readonly interaction_mode: string;
  readonly created_by: string;
  readonly creation_source: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly last_run_status: string;
  readonly last_run_error: string | null;
  readonly run_count: number;
  readonly webhook_token: string | null;
  readonly webhook_secret: string | null;
}

export const TASK_SCAN_PAGE_SIZE = 64;
export const taskScanColumns = (sql: SqlClient.SqlClient) => sql`
  task_id, title, prompt, enabled, schedule_json, project_id, thread_id, thread_mode,
  workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
  created_by, creation_source, created_at, updated_at, next_run_at, last_run_at,
  last_run_status, last_run_error, run_count, webhook_token, webhook_secret
`;

export function iso(value: DateTime.DateTime): string {
  return DateTime.formatIso(DateTime.toUtc(value));
}

export const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

export function nextRunAt(
  task: Pick<ScheduledTask, "enabled" | "schedule">,
  from: DateTime.DateTime,
): string | null {
  if (!task.enabled) return null;
  // Decoded intervals can overflow DateTime; unrepresentable occurrences have no next run.
  try {
    const next = nextScheduledRunAt(task.schedule, from);
    return next !== null && Number.isFinite(DateTime.toEpochMillis(next)) ? iso(next) : null;
  } catch {
    return null;
  }
}

/**
 * Next run after an interrupted run. A one-time task counts from the run's start
 * (`lastRunAt`), so a manual run that began before its time does not use it up.
 */
export function nextRunAfterRun(
  task: Pick<ScheduledTask, "enabled" | "schedule" | "lastRunAt">,
  now: DateTime.DateTime,
): string | null {
  const startedAt =
    task.schedule.type === "once" && task.lastRunAt !== null
      ? DateTime.make(task.lastRunAt)
      : Option.none();
  return nextRunAt(
    task,
    Option.getOrElse(startedAt, () => now),
  );
}

/** An enabled one-time task with a past time would never run, so saving it is an error. */
export function requireFutureOnce(
  task: Pick<ScheduledTask, "enabled" | "schedule">,
  now: DateTime.DateTime,
  taskId: ScheduledTaskId,
) {
  return task.enabled && task.schedule.type === "once" && nextRunAt(task, now) === null
    ? taskError("The run time has passed. Pick a time in the future.", { taskId })
    : Effect.void;
}

function webhookPath(taskId: string, token: string): string {
  return `${WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(taskId)}/${token}`;
}

function webhookEndpoint(
  row: Pick<ScheduledTaskRow, "task_id" | "webhook_token" | "webhook_secret">,
  origin: WebhookOrigin | null,
): ScheduledTask["webhook"] {
  if (row.webhook_token === null) return undefined;
  const base = origin?.relayHookBaseUrl ?? null;
  return {
    path: webhookPath(row.task_id, row.webhook_token),
    url: base === null ? null : `${base}/${encodeURIComponent(row.task_id)}/${row.webhook_token}`,
    hasSecret: row.webhook_secret !== null,
  };
}

// Runs per task row; list and lookup operations already own the span.
export const decodeRow = Effect.fnUntraced(
  function* (row: ScheduledTaskRow, origin: WebhookOrigin | null = null) {
    const schedule = yield* decodeScheduleJson(row.schedule_json);
    const webhook = schedule.type === "webhook" ? webhookEndpoint(row, origin) : undefined;
    const workspaceStrategy = yield* decodeWorkspaceStrategyJson(row.workspace_strategy_json);
    const modelSelection = yield* decodeModelSelectionJson(row.model_selection_json);
    return yield* decodeTask({
      id: row.task_id,
      title: row.title,
      prompt: row.prompt,
      enabled: row.enabled === 1,
      schedule,
      projectId: row.project_id,
      threadId: row.thread_id,
      threadMode: row.thread_mode,
      workspaceStrategy,
      modelSelection,
      runtimeMode: row.runtime_mode,
      interactionMode: row.interaction_mode,
      createdBy: row.created_by,
      creationSource: row.creation_source,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      lastRunStatus: row.last_run_status,
      lastRunError: row.last_run_error,
      runCount: row.run_count,
      ...(webhook === undefined ? {} : { webhook }),
    });
  },
  (effect, row, _origin?) =>
    effect.pipe(
      Effect.mapError((cause) => {
        const taskId = decodeTaskId(row.task_id);
        return taskError("Could not decode schedule task row.", {
          ...(Option.isSome(taskId) ? { taskId: taskId.value } : {}),
          cause,
        });
      }),
    ),
);

export interface DueTaskPageOptions {
  readonly limit: number;
  readonly after?:
    | { readonly afterNextRunAt: string; readonly afterTaskId: string | null }
    | undefined;
}

const listDueTaskPage = Effect.fn("ScheduledTaskService.listDueTasks")(function* (
  now: DateTime.DateTime,
  options: DueTaskPageOptions,
) {
  const sql = yield* SqlClient.SqlClient;
  const limit = Math.min(256, Math.max(1, Math.trunc(options.limit) || 1));
  const { after } = options;
  // SQLite's legacy TEXT PRIMARY KEY permits corrupt NULL ids, which sort before real ids.
  const afterKey =
    after === undefined
      ? sql``
      : after.afterTaskId === null
        ? sql`AND next_run_at >= ${after.afterNextRunAt}
            AND (next_run_at > ${after.afterNextRunAt} OR task_id IS NOT NULL)`
        : sql`AND (next_run_at, task_id) > (${after.afterNextRunAt}, ${after.afterTaskId})`;
  const rows = yield* sql<ScheduledTaskRow & { readonly next_run_at: string }>`
    SELECT ${taskScanColumns(sql)} FROM scheduled_tasks
    WHERE enabled = 1 AND next_run_at IS NOT NULL
      AND next_run_at <= ${iso(now)} AND last_run_status <> 'running'
      ${afterKey}
    ORDER BY next_run_at ASC, task_id ASC LIMIT ${limit + 1}
  `.pipe(NodeSqliteClient.readOnly);
  const tasks: ScheduledTask[] = [];
  for (const row of rows.slice(0, limit)) {
    const decoded = yield* Effect.result(decodeRow(row));
    if (Result.isFailure(decoded)) {
      yield* Effect.logWarning("Skipping undecodable schedule task row", {
        taskId: row.task_id,
        cause: decoded.failure,
      });
    } else if (Option.isNone(DateTime.make(row.next_run_at))) {
      yield* Effect.logWarning("Skipping schedule task row with invalid next_run_at", {
        taskId: row.task_id,
      });
    } else {
      tasks.push(decoded.success);
    }
  }
  // Use the last selected key even when its row could not be decoded.
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  const next = last && { afterNextRunAt: last.next_run_at, afterTaskId: last.task_id };
  return { tasks, next };
});

export function listDueTasks(
  now: DateTime.DateTime,
  options: DueTaskPageOptions,
): ReturnType<typeof listDueTaskPage>;
export function listDueTasks(
  now: DateTime.DateTime,
): Effect.Effect<ScheduledTask[], SqlError, SqlClient.SqlClient>;
export function listDueTasks(now: DateTime.DateTime, options?: DueTaskPageOptions) {
  const page = listDueTaskPage(now, options ?? { limit: TASK_SCAN_PAGE_SIZE });
  return options === undefined ? page.pipe(Effect.map(({ tasks }) => tasks)) : page;
}

export const makeScheduledTaskStore = (
  sql: SqlClient.SqlClient,
  readWebhookOrigin: Effect.Effect<WebhookOrigin>,
) => {
  const selectRows = (where: Fragment) =>
    sql<ScheduledTaskRow>`SELECT ${taskScanColumns(sql)} FROM scheduled_tasks ${where}`;

  const listRows = Effect.fn("ScheduledTaskService.listRows")(
    function* () {
      const origin = yield* readWebhookOrigin;
      const tasks: ScheduledTask[] = [];
      let last: ScheduledTaskRow | undefined;
      do {
        // Two sortable index ranges preserve the creation order across ties.
        const range =
          last === undefined
            ? selectRows(sql``)
            : sql`
            ${selectRows(sql`WHERE created_at = ${last.created_at} AND task_id > ${last.task_id}`)}
            UNION ALL ${selectRows(sql`WHERE created_at < ${last.created_at}`)}
          `;
        const rows = yield* sql<ScheduledTaskRow>`
            ${range} ORDER BY created_at DESC, task_id ASC LIMIT ${TASK_SCAN_PAGE_SIZE}
          `;
        for (const row of rows) tasks.push(yield* decodeRow(row, origin));
        last = rows.length < TASK_SCAN_PAGE_SIZE ? undefined : rows.at(-1);
      } while (last !== undefined);
      return tasks;
    },
    (effect) => NodeSqliteClient.readOnly(sql.withTransaction(effect)),
  );

  const getRows = (id: ScheduledTaskId, expectedTarget?: ScheduledTaskTarget) =>
    selectRows(sql`WHERE task_id = ${id} AND ${targetMatches(expectedTarget)}`).pipe(
      NodeSqliteClient.readOnly,
    );

  const findTask = Effect.fn("ScheduledTaskService.findTask")(function* (id: ScheduledTaskId) {
    const rows = yield* getRows(id).pipe(
      Effect.mapError((cause) => taskError("Could not load schedule task.", { taskId: id, cause })),
    );
    const row = rows[0];
    if (row === undefined) return null;
    return yield* decodeRow(row, yield* readWebhookOrigin);
  });

  const findWebhookCredentials = (id: ScheduledTaskId) =>
    getRows(id).pipe(
      Effect.map((rows) =>
        rows[0] === undefined
          ? null
          : { token: rows[0].webhook_token, secret: rows[0].webhook_secret },
      ),
      Effect.mapError((cause) => taskError("Could not load schedule task.", { taskId: id, cause })),
    );

  const loadTask = Effect.fn("ScheduledTaskService.loadTask")(function* (id: ScheduledTaskId) {
    const task = yield* findTask(id);
    if (task === null) {
      return yield* taskError("Schedule task not found.", { taskId: id });
    }
    return task;
  });

  const targetMatches = (target: ScheduledTaskTarget | undefined) =>
    target === undefined
      ? sql`1 = 1`
      : sql`project_id = ${target.projectId} AND thread_id IS ${target.threadId} AND created_at = ${target.createdAt}`;

  // Run transitions own run-state columns; settings saves must not overwrite them.
  // Check existence in the write so edits cannot undo concurrent deletion.
  const saveTask = (
    task: ScheduledTask,
    requireExisting: boolean,
    /** The schedule this save read, when it left the schedule unchanged. */
    keptSchedule: ScheduledTask["schedule"] | null,
    /** The thread this save unbinds; any other stored thread is kept. */
    unboundThreadId: ThreadId | null,
    webhook: {
      readonly token: string | null;
      readonly secret: string | null;
      readonly secretChanged: boolean;
    },
    expectedTarget?: ScheduledTaskTarget,
  ) => {
    // A first run may bind while this save is in flight. Keep that binding unless the save
    // moves the project, switches to new threads or explicitly unbinds the stored thread.
    const savedThreadId = sql`CASE
        WHEN excluded.thread_mode = 'new_thread' THEN NULL
        WHEN excluded.project_id != scheduled_tasks.project_id THEN excluded.thread_id
        ELSE COALESCE(excluded.thread_id, NULLIF(scheduled_tasks.thread_id, ${unboundThreadId}))
      END`;
    const retargetsRunningTask = sql`scheduled_tasks.last_run_status = 'running' AND (
        excluded.project_id != scheduled_tasks.project_id OR (${savedThreadId}) IS NOT scheduled_tasks.thread_id
      )`;
    return sql<ScheduledTaskRow>`
        INSERT INTO scheduled_tasks (
          task_id,
          title,
          prompt,
          enabled,
          schedule_json,
          project_id,
          thread_id,
          thread_mode,
          workspace_strategy_json,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          created_by,
          creation_source,
          created_at,
          updated_at,
          next_run_at,
          last_run_at,
          last_run_status,
          last_run_error,
          run_count,
          webhook_token,
          webhook_secret
        )
        SELECT
          ${task.id},
          ${task.title},
          ${task.prompt},
          ${task.enabled ? 1 : 0},
          ${JSON.stringify(task.schedule)},
          ${task.projectId},
          ${task.threadId},
          ${scheduledTaskThreadMode(task)},
          ${JSON.stringify(task.workspaceStrategy)},
          ${JSON.stringify(task.modelSelection)},
          ${task.runtimeMode},
          ${task.interactionMode},
          ${task.createdBy},
          ${task.creationSource},
          ${task.createdAt},
          ${task.updatedAt},
          ${task.nextRunAt},
          ${task.lastRunAt},
          ${task.lastRunStatus},
          ${task.lastRunError},
          ${task.runCount},
          ${webhook.token},
          ${webhook.secret}
        WHERE ${requireExisting || expectedTarget !== undefined ? 0 : 1} = 1
           OR EXISTS (SELECT 1 FROM scheduled_tasks WHERE task_id = ${task.id})
        ON CONFLICT (task_id)
        DO UPDATE SET
          title = excluded.title,
          prompt = excluded.prompt,
          enabled = excluded.enabled,
          schedule_json = excluded.schedule_json,
          project_id = excluded.project_id,
          thread_id = ${savedThreadId},
          last_run_status = CASE WHEN ${retargetsRunningTask}
            THEN 'failed' ELSE scheduled_tasks.last_run_status END,
          last_run_error = CASE WHEN ${retargetsRunningTask}
            THEN ${RUN_TARGET_CHANGED} ELSE scheduled_tasks.last_run_error END,
          thread_mode = excluded.thread_mode,
          workspace_strategy_json = excluded.workspace_strategy_json,
          model_selection_json = excluded.model_selection_json,
          runtime_mode = excluded.runtime_mode,
          interaction_mode = excluded.interaction_mode,
          creation_source = excluded.creation_source,
          updated_at = excluded.updated_at,
          -- Keep a next_run_at that a finishing run moved during this save, unless
          -- another edit changed the schedule or enabled state meanwhile.
          next_run_at = CASE
            WHEN ${keptSchedule === null ? 0 : 1} = 1
              AND scheduled_tasks.schedule_json IN (
                excluded.schedule_json,
                ${keptSchedule === null ? null : JSON.stringify(keptSchedule)}
              )
              AND scheduled_tasks.enabled = excluded.enabled
            THEN scheduled_tasks.next_run_at
            ELSE excluded.next_run_at
          END,
          -- Only rotate changes a live token, so a save racing a rotation
          -- cannot bring the old URL back.
          webhook_token = CASE
            WHEN excluded.webhook_token IS NULL THEN NULL
            ELSE COALESCE(scheduled_tasks.webhook_token, excluded.webhook_token)
          END,
          webhook_secret = CASE
            WHEN ${webhook.secretChanged ? 1 : 0} = 1 THEN excluded.webhook_secret
            ELSE scheduled_tasks.webhook_secret
          END
        WHERE ${targetMatches(expectedTarget)}
        RETURNING *
      `.pipe(
      Effect.mapError((cause) =>
        taskError("Could not save schedule task.", { taskId: task.id, cause }),
      ),
      Effect.flatMap(([row]) =>
        row === undefined
          ? taskError("Schedule task not found.", { taskId: task.id })
          : Effect.succeed(row),
      ),
    );
  };

  // Runs in the same transaction as the destination change.
  const advanceRetargetedOccurrence = Effect.fn("ScheduledTaskService.advanceRetargetedOccurrence")(
    function* (
      row: Pick<ScheduledTaskRow, "task_id" | "next_run_at" | "last_run_at" | "enabled">,
      schedule: ScheduledTask["schedule"],
      now: DateTime.DateTime,
    ) {
      if (row.next_run_at === null) return null;
      const nowMs = DateTime.toEpochMillis(now);
      const parsedStartMs = row.last_run_at === null ? Number.NaN : Date.parse(row.last_run_at);
      const startedAtMs = Number.isFinite(parsedStartMs) ? parsedStartMs : nowMs;
      const cutoff = startedAtMs > nowMs ? DateTime.addDuration(now, startedAtMs - nowMs) : now;
      const dueAtMs = Date.parse(row.next_run_at);
      const dueCutoffMs = schedule.type === "once" ? startedAtMs : DateTime.toEpochMillis(cutoff);
      if (!Number.isFinite(dueAtMs) || dueAtMs > dueCutoffMs) return null;
      const nextRunAtIso =
        schedule.type === "once"
          ? null
          : nextRunAt({ enabled: row.enabled === 1, schedule }, cutoff);
      yield* sql`
        UPDATE scheduled_tasks
        SET next_run_at = ${nextRunAtIso}
        WHERE task_id = ${row.task_id}
      `;
      return { next_run_at: nextRunAtIso };
    },
  );

  return {
    listRows,
    getRows,
    findTask,
    findWebhookCredentials,
    loadTask,
    targetMatches,
    saveTask,
    advanceRetargetedOccurrence,
  };
};

export const loadStartupDueOccurrences = Effect.fn(
  "ScheduledTaskService.loadStartupDueOccurrences",
)(function* (sql: SqlClient.SqlClient, startupTime: DateTime.Zoned, startedAt: string) {
  const startupDue = new Map<ScheduledTaskId, ReadonlySet<string>>();
  const startupRows = yield* sql<ScheduledTaskRow>`
    SELECT ${taskScanColumns(sql)} FROM scheduled_tasks
    WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ${startedAt}
  `.pipe(NodeSqliteClient.readOnly);
  for (const row of startupRows) {
    const task = yield* decodeRow(row).pipe(Effect.option);
    if (Option.isNone(task) || task.value.nextRunAt === null) continue;
    const schedule = task.value.schedule;
    if (schedule.type === "webhook") continue;
    const nextRun = DateTime.makeZoned(task.value.nextRunAt, { timeZone: startupTime.zone });
    if (Option.isNone(nextRun)) continue;
    const plan = yield* Effect.try({
      try: () => planScheduledOccurrences(schedule, nextRun.value, startupTime),
      catch: (cause) =>
        taskError("Could not plan startup scheduled occurrences.", {
          taskId: task.value.id,
          cause,
        }),
    }).pipe(Effect.option);
    if (Option.isSome(plan)) startupDue.set(task.value.id, new Set(plan.value.due.map(iso)));
  }
  return startupDue;
});
