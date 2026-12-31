// Row types, JSON codecs, and SQL query builders for WorkflowStore.
import { idsKeptUntil, type SignalAddress } from "../signal/workflowMailbox.ts";
import type {
  MilestoneEvent,
  WorkflowRunReference,
  WorkflowRunStatus,
  WorkflowStep,
} from "@exodus/contracts/workflow";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import type * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * Durable mark written atomically when an explicit resume unlocks a held run before waking the
 * engine, so reconciliation restores `held = 1` if the process crashes before `engine.resume`.
 */
export const RESUME_HELD_MARK = "workflow/resume/held";

export interface BeginResumeExpected {
  readonly status: WorkflowRunStatus;
  readonly pauses: number;
  readonly updatedAt: string;
  readonly allowHeld: boolean;
}

export interface BeginResumeResult {
  readonly previousStatus: WorkflowRunStatus;
  readonly previousDetail: string | null;
  readonly previousUpdatedAt: string;
  readonly pauses: number;
  readonly updatedAt: string;
  readonly wasHeld: boolean;
  readonly heldToken: number | null;
}

/** The run that started another, with a wait only for an invocation. */
export interface RunParent {
  readonly runId: string;
  readonly wait: string | null;
}

export interface RunRow {
  readonly run_id: string;
  readonly workflow: string;
  readonly idempotency_key: string;
  readonly version: number | bigint;
  readonly engine_tag: string;
  readonly title: string;
  readonly status: WorkflowRunStatus;
  readonly detail: string | null;
  readonly result_json: string | null;
  readonly input_json: string | null;
  readonly reviewed_remote_scope_json?: string | null;
  readonly parent_run_id: string | null;
  readonly parent_wait: string | null;
  readonly pauses: number | bigint;
  /** Paused until a person resumes it, whatever the workflow's `resumeAfter` says. */
  readonly held: number | bigint;
  readonly started_at: string;
  readonly updated_at: string;
  readonly ended_at: string | null;
}

export interface StepRow {
  readonly name: string;
  readonly kind: WorkflowStep["kind"];
  readonly status: WorkflowStep["status"];
  readonly attempts: number | bigint;
  readonly detail: string | null;
  readonly thread_id: string | null;
  readonly environment_id: string | null;
  readonly formal_remote_attempt_id?: string | null;
  readonly modelEvidence?: WorkflowStep["modelEvidence"];
  readonly result_json: string | null;
  readonly said: string | null;
  readonly started_at: string;
  readonly ended_at: string | null;
}

export interface WaitRow {
  readonly run_id: string;
  readonly name: string;
  readonly token: string;
  readonly schema_json: string;
  readonly request_json: string | null;
  readonly watch_json: string | null;
  readonly deadline: string | null;
  readonly opened_at: string;
  /** What it was woken with, once it has been. */
  readonly woke_json: string | null;
}

/** Something a run touched, as the one that touched it knows it. */
export interface ReferenceInput {
  readonly kind: string;
  readonly key: string;
  readonly address: Schema.Json;
  /** Empty when the toucher does not know it; a title already kept stays. */
  readonly title: string;
  readonly url?: string | null | undefined;
  readonly state?: string | null | undefined;
}

export interface ReferenceRow {
  readonly kind: string;
  readonly key: string;
  readonly address_json: string;
  readonly title: string;
  readonly url: string | null;
  readonly state: string | null;
  readonly steps_json: string;
  readonly origin: WorkflowRunReference["origin"];
}

// Rows keep JSON as text. Everything stored was a JSON value when it was written.
export const jsonText = (value: Schema.Json): string => JSON.stringify(value);
export const jsonValue = (text: string): Schema.Json => JSON.parse(text) as Schema.Json;

export const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

export type WorkflowMilestone = Extract<MilestoneEvent, { readonly workflowRunId: string }>;
/** What a workflow milestone says beyond its envelope and its run. */
export type WorkflowMilestoneNews = WorkflowMilestone extends infer Event
  ? Event extends WorkflowMilestone
    ? Omit<
        Event,
        | "id"
        | "occurredAt"
        | "projectId"
        | "threadId"
        | "parentThreadId"
        | "actor"
        | "isSubagentChild"
        | "workflowRunId"
        | "workflow"
        | "runTitle"
        | "parentWorkflowRunId"
      >
    : never
  : never;

// A wake is one write away from its claim. A claim this old without its run moving had none.
const WAKE_REDONE_AFTER = Duration.seconds(30);

export interface WorkflowStoreContext {
  readonly changes: PubSub.PubSub<string>;
  readonly write: <A, E>(runId: string, effect: Effect.Effect<A, E>) => Effect.Effect<void>;
  readonly inTx: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A>;
  readonly wakeWaitCollector: Effect.Effect<void>;
  readonly wakeReportReconciler: Effect.Effect<void>;
  readonly tell: (
    runId: string,
    key: string,
    at: string,
    news: WorkflowMilestoneNews,
  ) => Effect.Effect<void>;
  readonly questionClaimed: (
    runId: string,
    name: string,
    woke: Schema.Json,
    at: string,
  ) => Effect.Effect<void>;
}

const questionTitle = (wait: Pick<WaitRow, "name" | "request_json">) => {
  const request = wait.request_json === null ? null : jsonValue(wait.request_json);
  const title =
    request !== null && typeof request === "object" && !Array.isArray(request)
      ? (request as { readonly title?: unknown }).title
      : undefined;
  return typeof title === "string" && title.trim() !== "" ? title : wait.name;
};

const makeRunStarted = (sql: SqlClient.SqlClient, ctx: WorkflowStoreContext) =>
  Effect.fn("WorkflowStore.runStarted")(function* (run: {
    readonly runId: string;
    readonly workflow: string;
    readonly version: number;
    readonly engineTag: string;
    readonly idempotencyKey: string;
    readonly input: Schema.Json;
    readonly reviewedRemoteScopeJson?: string | undefined;
    readonly parent?: RunParent | undefined;
  }) {
    const at = yield* nowIso;
    // A start under a key that already has its run changes nothing, and tells nobody.
    const inserted = yield* sql`
          INSERT INTO workflow_runs (
            run_id, workflow, version, engine_tag, idempotency_key, title, status, input_json,
            reviewed_remote_scope_json, parent_run_id, parent_wait, started_at, updated_at
          ) VALUES (
            ${run.runId}, ${run.workflow}, ${run.version}, ${run.engineTag},
            ${run.idempotencyKey}, ${`${run.workflow} ${run.idempotencyKey}`}, 'running',
            ${jsonText(run.input)}, ${run.reviewedRemoteScopeJson ?? null}, ${run.parent?.runId ?? null}, ${run.parent?.wait ?? null},
            ${at}, ${at}
          )
          ON CONFLICT DO NOTHING
          RETURNING run_id
        `;
    if (inserted.length === 0) return;
    yield* sql.afterCommit(PubSub.publish(ctx.changes, run.runId));
    yield* ctx.tell(run.runId, run.runId, at, { type: "workflow.run_started" });
  }, ctx.inTx);

export function workflowRunLifecycleMutations(sql: SqlClient.SqlClient, ctx: WorkflowStoreContext) {
  return {
    runStarted: makeRunStarted(sql, ctx),
    runStatus: Effect.fn("WorkflowStore.runStatus")(function* (
      runId: string,
      status: "running" | "waiting",
      detail: string | null,
    ) {
      const at = yield* nowIso;
      const [updated] = yield* sql<{ readonly status: string }>`
        UPDATE workflow_runs
        SET status = ${status}, detail = ${detail}, updated_at = ${at}
        WHERE run_id = ${runId} AND ended_at IS NULL AND status != 'paused'
        RETURNING status
      `;
      yield* sql.afterCommit(PubSub.publish(ctx.changes, runId));
      // waitOpened can commit earlier, while the collector still excludes this run.
      if (updated?.status === "waiting") yield* ctx.wakeWaitCollector;
    }, ctx.inTx),
    runResumed: Effect.fn("WorkflowStore.runResumed")(function* (runId: string) {
      const at = yield* nowIso;
      // One statement, so two of them ending at once cannot leave the run on one that has ended.
      const [updated] = yield* sql<{ readonly status: string }>`
        WITH out AS (
          SELECT CASE WHEN kind IN ('agent', 'sleep') THEN kind || ' ' || name ELSE name END
            AS detail
          FROM workflow_steps
          WHERE run_id = ${runId} AND status = 'running'
            AND kind IN ('wait', 'ask', 'agent', 'sleep')
          ORDER BY started_at, rowid LIMIT 1
        )
        UPDATE workflow_runs
        SET status = CASE WHEN EXISTS (SELECT 1 FROM out) THEN 'waiting' ELSE 'running' END,
            detail = (SELECT detail FROM out), updated_at = ${at}
        WHERE run_id = ${runId} AND ended_at IS NULL AND status != 'paused'
        RETURNING status
      `;
      yield* sql.afterCommit(PubSub.publish(ctx.changes, runId));
      if (updated?.status === "waiting") yield* ctx.wakeWaitCollector;
    }, ctx.inTx),
    runPaused: Effect.fn("WorkflowStore.runPaused")(function* (
      runId: string,
      detail: string,
      held?: boolean,
    ) {
      const at = yield* nowIso;
      const reason = detail.slice(0, 2000);
      const paused = yield* sql`
        UPDATE workflow_runs
        SET status = 'paused', detail = ${reason}, pauses = pauses + 1,
          held = CASE
            WHEN ${held === undefined ? 1 : 0} = 1 THEN
              CASE
                WHEN held = 1 OR EXISTS (
                  SELECT 1 FROM workflow_marks
                  WHERE run_id = ${runId} AND name = ${RESUME_HELD_MARK}
                ) THEN 1
                ELSE 0
              END
            ELSE ${held ? 1 : 0}
          END,
          updated_at = ${at}
        WHERE run_id = ${runId} AND ended_at IS NULL AND status != 'paused'
        RETURNING run_id
      `;
      if (paused.length > 0) {
        yield* sql`
          DELETE FROM workflow_marks WHERE run_id = ${runId} AND name = ${RESUME_HELD_MARK}
        `;
      }
      yield* sql.afterCommit(PubSub.publish(ctx.changes, runId));
      if (paused.length > 0) {
        yield* ctx.tell(runId, `${runId}:${at}`, at, { type: "workflow.run_paused", reason });
      }
    }, ctx.inTx),
    runBeginResume: Effect.fn("WorkflowStore.runBeginResume")(function* (
      runId: string,
      expected: BeginResumeExpected,
    ) {
      const [row] = yield* sql<{
        readonly status: WorkflowRunStatus;
        readonly detail: string | null;
        readonly pauses: number | bigint;
        readonly held: number | bigint;
        readonly updated_at: string;
        readonly ended_at: string | null;
      }>`
        SELECT status, detail, pauses, held, updated_at, ended_at
        FROM workflow_runs WHERE run_id = ${runId}
      `;
      if (
        row === undefined ||
        row.ended_at !== null ||
        row.status !== expected.status ||
        Number(row.pauses) !== expected.pauses ||
        row.updated_at !== expected.updatedAt
      ) {
        return undefined;
      }
      const [existingMark] = yield* sql<{ readonly count: number | bigint }>`
        SELECT count FROM workflow_marks
        WHERE run_id = ${runId} AND name = ${RESUME_HELD_MARK}
      `;
      const wasHeld = Number(row.held) === 1 || existingMark !== undefined;
      if (!expected.allowHeld && (row.status !== "paused" || wasHeld)) {
        return undefined;
      }
      let heldToken: number | null = null;
      if (wasHeld) {
        const [mark] = yield* sql<{ readonly count: number | bigint }>`
          INSERT INTO workflow_marks (run_id, name, count)
          VALUES (${runId}, ${RESUME_HELD_MARK}, 1)
          ON CONFLICT (run_id, name) DO UPDATE SET count = count + 1
          RETURNING count
        `;
        heldToken = Number(mark?.count ?? 1);
      }
      const at = yield* nowIso;
      if (row.status === "paused") {
        const rows = yield* sql`
          UPDATE workflow_runs
          SET status = 'running', detail = NULL, held = 0, updated_at = ${at}
          WHERE run_id = ${runId} AND ended_at IS NULL AND status = 'paused'
            AND pauses = ${expected.pauses} AND updated_at = ${expected.updatedAt}
          RETURNING run_id
        `;
        if (rows.length === 0) return undefined;
        yield* sql.afterCommit(PubSub.publish(ctx.changes, runId));
        yield* ctx.tell(runId, `${runId}:${at}`, at, { type: "workflow.run_resumed" });
      } else if (Number(row.held) === 1) {
        const rows = yield* sql`
          UPDATE workflow_runs
          SET held = 0, updated_at = ${at}
          WHERE run_id = ${runId} AND ended_at IS NULL AND status = ${expected.status}
            AND pauses = ${expected.pauses} AND updated_at = ${expected.updatedAt}
          RETURNING run_id
        `;
        if (rows.length === 0) return undefined;
        yield* sql.afterCommit(PubSub.publish(ctx.changes, runId));
      }
      const updatedAt = row.status === "paused" || Number(row.held) === 1 ? at : row.updated_at;
      return {
        previousStatus: row.status,
        previousDetail: row.detail,
        previousUpdatedAt: row.updated_at,
        pauses: expected.pauses,
        updatedAt,
        wasHeld,
        heldToken,
      } satisfies BeginResumeResult;
    }, ctx.inTx),
    runFinishResume: Effect.fn("WorkflowStore.runFinishResume")(function* (
      runId: string,
      heldToken: number,
    ) {
      yield* sql`
        DELETE FROM workflow_marks
        WHERE run_id = ${runId} AND name = ${RESUME_HELD_MARK} AND count = ${heldToken}
      `;
    }, Effect.orDie),
    runAbortResume: Effect.fn("WorkflowStore.runAbortResume")(function* (
      runId: string,
      begun: BeginResumeResult,
    ) {
      const expectedStatus = begun.previousStatus === "paused" ? "running" : begun.previousStatus;
      if (begun.heldToken !== null) {
        const [mark] = yield* sql<{ readonly count: number | bigint }>`
          SELECT count FROM workflow_marks
          WHERE run_id = ${runId} AND name = ${RESUME_HELD_MARK} AND count = ${begun.heldToken}
        `;
        if (mark === undefined) return;
      }
      const rows = yield* sql`
        UPDATE workflow_runs
        SET status = ${begun.previousStatus}, detail = ${begun.previousDetail},
            held = ${begun.wasHeld ? 1 : 0}, updated_at = ${begun.previousUpdatedAt}
        WHERE run_id = ${runId} AND ended_at IS NULL AND status = ${expectedStatus}
          AND pauses = ${begun.pauses} AND updated_at = ${begun.updatedAt}
        RETURNING run_id
      `;
      if (rows.length === 0) return;
      if (begun.heldToken !== null) {
        yield* sql`
          DELETE FROM workflow_marks
          WHERE run_id = ${runId} AND name = ${RESUME_HELD_MARK} AND count = ${begun.heldToken}
        `;
      }
      yield* sql.afterCommit(PubSub.publish(ctx.changes, runId));
    }, ctx.inTx),
  };
}

export function workflowRunEndingMutations(sql: SqlClient.SqlClient, ctx: WorkflowStoreContext) {
  return {
    runEnded: Effect.fn("WorkflowStore.runEnded")(function* (
      runId: string,
      status: "completed" | "stopped" | "skipped" | "cancelled",
      detail: string | null,
      result: Schema.Json,
    ) {
      const at = yield* nowIso;
      const resultJson = jsonText(result);
      // False when another outcome was recorded first: the run ended some other way.
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql`
            UPDATE workflow_runs
            SET status = ${status}, detail = ${detail}, result_json = ${resultJson},
                pauses = 0, updated_at = ${at}, ended_at = ${at}
            WHERE run_id = ${runId} AND ended_at IS NULL
            RETURNING run_id
          `;
          const closed = yield* sql<
            Pick<WaitRow, "name" | "request_json" | "opened_at" | "woke_json">
          >`
            DELETE FROM workflow_waits WHERE run_id = ${runId}
            RETURNING name, request_json, opened_at, woke_json
          `;
          if (rows.length > 0) {
            yield* sql`
              DELETE FROM workflow_marks WHERE run_id = ${runId} AND name = ${RESUME_HELD_MARK}
            `;
          }
          yield* sql.afterCommit(PubSub.publish(ctx.changes, runId));
          if (closed.length > 0) yield* ctx.wakeWaitCollector;
          if (rows.length === 0) return false;
          yield* ctx.wakeReportReconciler;
          for (const wait of closed) {
            if (wait.request_json === null || wait.woke_json !== null) continue;
            yield* ctx.tell(runId, `${runId}:${wait.name}:${wait.opened_at}`, at, {
              type: "workflow.input_resolved",
              step: wait.name,
              resolution: "cancelled",
            });
          }
          yield* ctx.tell(runId, runId, at, {
            type: "workflow.run_ended",
            outcome: status,
            detail,
          });
          return true;
        }),
      );
    }, Effect.orDie),
    runTitle: Effect.fn("WorkflowStore.runTitle")(function* (runId: string, title: string) {
      yield* ctx.write(
        runId,
        sql`UPDATE workflow_runs SET title = ${title.slice(0, 200)} WHERE run_id = ${runId}`,
      );
    }),
  };
}

export function workflowWaitMutations(sql: SqlClient.SqlClient, ctx: WorkflowStoreContext) {
  return {
    waitOpened: Effect.fn("WorkflowStore.waitOpened")(function* (wait: {
      readonly runId: string;
      readonly name: string;
      readonly workflow: string;
      readonly key: string | undefined;
      readonly token: string;
      readonly schemaJson: string;
      readonly requestJson: string | null;
      readonly watchJson: string | null;
      readonly deadline: string | null;
    }) {
      const at = yield* nowIso;
      const opened = yield* sql`
        INSERT INTO workflow_waits (
          run_id, name, workflow, token, key, schema_json, request_json, watch_json, deadline,
          opened_at
        ) VALUES (
          ${wait.runId}, ${wait.name}, ${wait.workflow}, ${wait.token}, ${wait.key ?? null},
          ${wait.schemaJson}, ${wait.requestJson}, ${wait.watchJson}, ${wait.deadline}, ${at}
        )
        ON CONFLICT (run_id, name) DO NOTHING
        RETURNING name
      `;
      yield* sql.afterCommit(PubSub.publish(ctx.changes, wait.runId));
      if (opened.length > 0) yield* ctx.wakeWaitCollector;
      if (opened.length === 0 || wait.requestJson === null) return;
      yield* ctx.tell(wait.runId, `${wait.runId}:${wait.name}:${at}`, at, {
        type: "workflow.needs_input",
        step: wait.name,
        question: questionTitle({ name: wait.name, request_json: wait.requestJson }),
      });
    }, ctx.inTx),
    waitClosed: Effect.fn("WorkflowStore.waitClosed")(function* (runId: string, name: string) {
      yield* ctx.write(
        runId,
        sql`DELETE FROM workflow_waits WHERE run_id = ${runId} AND name = ${name}`,
      );
      yield* ctx.wakeWaitCollector;
    }),
    waitReopened: Effect.fn("WorkflowStore.waitReopened")(function* (
      runId: string,
      name: string,
      token: string,
    ) {
      yield* ctx.write(
        runId,
        sql`
          UPDATE workflow_waits SET token = ${token}, signalled_at = NULL, woke_json = NULL
          WHERE run_id = ${runId} AND name = ${name}
        `,
      );
      yield* ctx.wakeWaitCollector;
    }),
    waitSignalled: Effect.fn("WorkflowStore.waitSignalled")(
      function* (
        runId: string,
        name: string,
        woke: Schema.Json,
        signal?: { readonly id: string; readonly expiresAt: string },
      ) {
        const current = yield* DateTime.now;
        const at = DateTime.formatIso(current);
        const taken = yield* sql`
          UPDATE workflow_waits SET signalled_at = ${at}, woke_json = ${jsonText(woke)}
          WHERE run_id = ${runId} AND name = ${name} AND signalled_at IS NULL
          RETURNING name
        `;
        if (taken.length > 0 && signal !== undefined) {
          const receipt = yield* sql`
            INSERT INTO workflow_signals (signal_id, kept_until)
            VALUES (${signal.id}, MAX(${idsKeptUntil(current)}, COALESCE(
              (SELECT expires_at FROM workflow_mail WHERE signal_id = ${signal.id} AND expires_at > ${at}), ${signal.expiresAt}
            )))
            ON CONFLICT (signal_id) DO UPDATE SET kept_until = excluded.kept_until
              WHERE workflow_signals.kept_until <= ${at}
            RETURNING signal_id
          `;
          // The id already woke a wait, so this one is not claimed: the transaction undoes it.
          if (receipt.length === 0) return yield* Effect.fail("seen" as const);
        }
        if (taken.length === 0) return false;
        yield* ctx.wakeWaitCollector;
        yield* ctx.questionClaimed(runId, name, woke, at);
        return true;
      },
      (effect) =>
        sql.withTransaction(effect).pipe(
          Effect.catchIf(
            (error) => error === "seen",
            () => Effect.succeed(false),
          ),
          Effect.orDie,
        ),
    ),
  };
}

export function workflowWaitReaders(sql: SqlClient.SqlClient) {
  const waitColumns = sql`run_id, name, token, schema_json, request_json, watch_json, deadline, opened_at, woke_json`;
  return {
    waitsToWake: Effect.gen(function* () {
      const before = DateTime.formatIso(
        DateTime.subtractDuration(yield* DateTime.now, WAKE_REDONE_AFTER),
      );
      return yield* sql<WaitRow>`
        SELECT ${waitColumns} FROM workflow_waits
        WHERE woke_json IS NOT NULL AND signalled_at <= ${before}
          AND run_id IN (SELECT run_id FROM workflow_runs WHERE ended_at IS NULL)
      `.pipe(Effect.orDie);
    }),
    waitsClaimed: Effect.fn("WorkflowStore.waitsClaimed")(function* (runId: string) {
      return yield* sql<WaitRow>`
        SELECT ${waitColumns} FROM workflow_waits WHERE run_id = ${runId} AND woke_json IS NOT NULL
      `;
    }, Effect.orDie),
    waitAt: Effect.fn("WorkflowStore.waitAt")(function* (address: SignalAddress) {
      return (yield* "runId" in address
        ? sql<WaitRow>`SELECT ${waitColumns} FROM workflow_waits WHERE run_id = ${address.runId} AND name = ${address.wait} AND signalled_at IS NULL`
        : sql<WaitRow>`SELECT ${waitColumns} FROM workflow_waits WHERE workflow = ${address.workflow} AND key = ${address.channel} AND signalled_at IS NULL ORDER BY opened_at LIMIT 1`)[0];
    }, Effect.orDie),
    waitsOn: Effect.fn("WorkflowStore.waitsOn")(function* (
      key: string,
      workflow: string | undefined,
    ) {
      return yield* sql<WaitRow>`
        SELECT ${waitColumns} FROM workflow_waits WHERE key = ${key} AND signalled_at IS NULL
          AND (${workflow ?? null} IS NULL OR workflow = ${workflow ?? null}) ORDER BY opened_at
      `;
    }, Effect.orDie),
    waitsPastDeadline: Effect.flatMap(nowIso, (at) =>
      sql<WaitRow>`SELECT ${waitColumns} FROM workflow_waits WHERE deadline IS NOT NULL AND deadline <= ${at} AND signalled_at IS NULL`.pipe(
        Effect.orDie,
      ),
    ),
    requests:
      sql<WaitRow>`SELECT ${waitColumns} FROM workflow_waits WHERE request_json IS NOT NULL AND signalled_at IS NULL ORDER BY opened_at`.pipe(
        Effect.orDie,
      ),
    watches:
      sql<WaitRow>`SELECT ${waitColumns} FROM workflow_waits WHERE watch_json IS NOT NULL AND signalled_at IS NULL ORDER BY opened_at`.pipe(
        Effect.orDie,
      ),
  };
}

export function workflowRunMaintenanceQueries(sql: SqlClient.SqlClient) {
  return {
    prunable: Effect.fn("WorkflowStore.prunable")(function* (before: string, limit: number) {
      return yield* sql<{ run_id: string; engine_tag: string }>`
        SELECT run_id, engine_tag FROM workflow_runs r
        WHERE ended_at IS NOT NULL AND ended_at < ${before} AND engine_pruned_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM workflow_steps s WHERE s.run_id = r.run_id AND s.status = 'running'
          )
        ORDER BY ended_at LIMIT ${limit}
      `;
    }, Effect.orDie),
    enginePruned: Effect.fn("WorkflowStore.enginePruned")(function* (runId: string) {
      const at = yield* nowIso;
      yield* sql`UPDATE workflow_runs SET engine_pruned_at = ${at} WHERE run_id = ${runId}`;
    }, Effect.orDie),
    orphans: sql<RunRow>`
      SELECT c.* FROM workflow_runs c
      JOIN workflow_runs p ON p.run_id = c.parent_run_id
      WHERE c.ended_at IS NULL AND c.parent_wait IS NOT NULL AND p.status = 'cancelled'
    `.pipe(Effect.orDie),
    unfinished: sql<{ workflow: string; version: number | bigint }>`
      SELECT workflow, version FROM workflow_runs WHERE ended_at IS NULL
    `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({ workflow: row.workflow, version: Number(row.version) })),
      ),
      Effect.orDie,
    ),
    everyRun: Effect.fn("WorkflowStore.everyRun")(function* (
      status: "running" | "waiting" | "paused",
    ) {
      return yield* sql<RunRow>`SELECT * FROM workflow_runs WHERE status = ${status}`;
    }, Effect.orDie),
    mark: Effect.fn("WorkflowStore.mark")(function* (runId: string, name: string) {
      const rows = yield* sql<{ count: number | bigint }>`
        INSERT INTO workflow_marks (run_id, name, count) VALUES (${runId}, ${name}, 1)
        ON CONFLICT (run_id, name) DO UPDATE SET count = count + 1 RETURNING count
      `;
      return Number(rows[0]?.count ?? 1);
    }, Effect.orDie),
    children: Effect.fn("WorkflowStore.children")(function* (runId: string) {
      return yield* sql<RunRow>`SELECT * FROM workflow_runs WHERE parent_run_id = ${runId}
        AND parent_wait IS NOT NULL AND ended_at IS NULL`;
    }, Effect.orDie),
    runsToEnd: Effect.fn("WorkflowStore.runsToEnd")(function* (step: string, tries: number) {
      return yield* sql<
        RunRow & { end_attempts: number | bigint | null; end_ended_at: string | null }
      >`
        SELECT r.*, s.attempts AS end_attempts, s.ended_at AS end_ended_at FROM workflow_runs r
        LEFT JOIN workflow_steps s ON s.run_id = r.run_id AND s.name = ${step}
        WHERE r.status = 'cancelled' AND (s.status IS NULL OR (s.status != 'completed' AND s.attempts < ${tries}))
      `;
    }, Effect.orDie),
    cancelsCutShort: Effect.fn("WorkflowStore.cancelsCutShort")(function* (except: string) {
      return yield* sql<RunRow>`
        SELECT r.* FROM workflow_runs r WHERE r.status = 'cancelled' AND EXISTS (
          SELECT 1 FROM workflow_steps s WHERE s.run_id = r.run_id AND s.status = 'running' AND s.name != ${except}
        )
      `;
    }, Effect.orDie),
    untold: sql<RunRow>`
      SELECT c.* FROM workflow_waits w JOIN workflow_runs c ON c.parent_run_id = w.run_id AND c.parent_wait = w.name
      WHERE w.signalled_at IS NULL AND c.ended_at IS NOT NULL
    `.pipe(Effect.orDie),
  };
}

export function workflowRunReadQueries(sql: SqlClient.SqlClient) {
  return {
    counts: sql<{ questions: number; paused: number; active: number; total: number }>`
      SELECT
        (SELECT COUNT(*) FROM workflow_waits WHERE request_json IS NOT NULL AND signalled_at IS NULL) AS questions,
        (SELECT COUNT(*) FROM workflow_runs WHERE status = 'paused') AS paused,
        (SELECT COUNT(*) FROM workflow_runs WHERE ended_at IS NULL) AS active,
        (SELECT COUNT(*) FROM workflow_runs) AS total
    `.pipe(
      Effect.orDie,
      Effect.map(([row]) => ({
        needsYou: Number(row?.questions ?? 0) + Number(row?.paused ?? 0),
        active: Number(row?.active ?? 0),
        total: Number(row?.total ?? 0),
      })),
    ),
    run: Effect.fn("WorkflowStore.run")(function* (runId: string) {
      return (yield* sql<RunRow>`SELECT * FROM workflow_runs WHERE run_id = ${runId}`)[0];
    }, Effect.orDie),
    runByKey: Effect.fn("WorkflowStore.runByKey")(function* (workflow: string, key: string) {
      return (yield* sql<RunRow>`
        SELECT * FROM workflow_runs WHERE workflow = ${workflow} AND idempotency_key = ${key}
        UNION ALL
        SELECT r.* FROM workflow_start_receipts s JOIN workflow_runs r ON r.run_id = s.run_id
        WHERE s.workflow = ${workflow} AND s.request_key = ${key}
        LIMIT 1
      `)[0];
    }, Effect.orDie),
    runsWhere: Effect.fn("WorkflowStore.runsWhere")(function* (filter: {
      readonly workflow?: string | undefined;
      readonly status?: WorkflowRunStatus | undefined;
      readonly keyPrefix?: string | undefined;
    }) {
      const prefix = filter.keyPrefix ?? null;
      // A range, not LIKE, which would read `%` and `_` in a key as patterns.
      return yield* sql<RunRow>`
        SELECT * FROM workflow_runs
        WHERE (${filter.workflow ?? null} IS NULL OR workflow = ${filter.workflow ?? null})
          AND (${filter.status ?? null} IS NULL OR status = ${filter.status ?? null})
          AND (${prefix} IS NULL OR (
            idempotency_key >= ${prefix} AND idempotency_key < ${`${prefix ?? ""}\u{10FFFF}`}
          ))
        ORDER BY started_at DESC, rowid DESC LIMIT 500
      `;
    }, Effect.orDie),
    runs: Effect.fn("WorkflowStore.runs")(function* (status: WorkflowRunStatus | undefined) {
      return yield* status === undefined
        ? // Skipped runs are counted apart, so a trigger that skips most of what it brings does
          // not push the runs that did something out of the list.
          sql<RunRow>`
            SELECT * FROM (
              SELECT * FROM workflow_runs
              WHERE NOT (status = 'skipped' AND parent_run_id IS NULL)
              ORDER BY started_at DESC LIMIT 500
            )
            UNION ALL
            SELECT * FROM (
              SELECT * FROM workflow_runs
              WHERE status = 'skipped' AND parent_run_id IS NULL
              ORDER BY started_at DESC LIMIT 500
            )
            ORDER BY started_at DESC
          `
        : sql<RunRow>`
            SELECT * FROM workflow_runs WHERE status = ${status} ORDER BY started_at DESC LIMIT 500
          `;
    }, Effect.orDie),
    stored: Effect.fn("WorkflowStore.stored")(function* (prefix: string) {
      return (yield* sql<{ key: string; value_json: string }>`
        SELECT key, value_json FROM workflow_store WHERE key >= ${prefix} AND key < ${`${prefix}\u{10FFFF}`} ORDER BY key
      `).map((row) => ({ key: row.key, value: jsonValue(row.value_json) }));
    }, Effect.orDie),
    hookToken: Effect.fn("WorkflowStore.hookToken")(function* (hookId: string, fresh: string) {
      yield* sql`INSERT INTO workflow_hooks (hook_id, token) VALUES (${hookId}, ${fresh}) ON CONFLICT (hook_id) DO NOTHING`;
      const [row] = yield* sql<{
        token: string;
      }>`SELECT token FROM workflow_hooks WHERE hook_id = ${hookId}`;
      return row?.token ?? fresh;
    }, Effect.orDie),
  };
}
