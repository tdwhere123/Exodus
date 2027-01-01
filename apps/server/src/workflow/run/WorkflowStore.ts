import { workflowMailbox, type SignalAddress } from "../signal/workflowMailbox.ts";
import {
  MilestoneId,
  WorkflowRun,
  WorkflowRunStatus,
  WorkflowStep,
  type WorkflowCounts,
  type WorkflowRunReference,
} from "@exodus/contracts/workflow";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { WorkflowMilestoneFactParticipant } from "../../observation/fact-sink/workflowAdmissionPort.ts";
import * as MilestoneHub from "../observation/MilestoneHub.ts";
import {
  ObservationExecutionDueHint,
  WorkflowWaitDueHint,
} from "../../platform/clock/SchedulerDueHints.ts";
import { workflowTriggerCursors } from "./workflowTriggerCursor.ts";
import { readWorkflowStepsWithModels } from "./workflowStepModels.ts";
import {
  jsonText,
  jsonValue,
  nowIso,
  RESUME_HELD_MARK,
  type BeginResumeExpected,
  type BeginResumeResult,
  type ReferenceInput,
  type ReferenceRow,
  type RunParent,
  type RunRow,
  type StepRow,
  type WaitRow,
  type WorkflowMilestone,
  type WorkflowMilestoneNews,
  workflowRunEndingMutations,
  workflowRunLifecycleMutations,
  workflowRunMaintenanceQueries,
  workflowRunReadQueries,
  type WorkflowStoreContext,
  workflowWaitMutations,
  workflowWaitReaders,
} from "./workflowStoreQueries.ts";

export type {
  TriggerCoverageMode,
  TriggerCursorCoverage,
  TriggerCursorCoverageInput,
} from "./workflowTriggerCursor.ts";
export type { SignalAddress } from "../signal/workflowMailbox.ts";
export {
  jsonText,
  jsonValue,
  WorkflowRun,
  WorkflowRunStatus,
  WorkflowStep,
  type BeginResumeExpected,
  type ReferenceInput,
  type RunParent,
  type RunRow,
  type StepRow,
  type WaitRow,
};

// Enough to read what a step said; the page that shows it is not a place for a whole report.
const STEP_RESULT_KEPT = 8_000;
type StepOutput = { readonly value: Schema.Json; readonly said?: string | undefined };

function stepDisplay(output: StepOutput | undefined) {
  const full = output === undefined ? null : jsonText(output.value);
  const words = output?.said?.trim() ?? "";
  return {
    result:
      full === null || full.length <= STEP_RESULT_KEPT
        ? full
        : jsonText(`${full.slice(0, STEP_RESULT_KEPT)}…`),
    said:
      words === ""
        ? null
        : words.slice(0, STEP_RESULT_KEPT) + (words.length > STEP_RESULT_KEPT ? "…" : ""),
  };
}
const REFERENCE_TITLE_KEPT = 300;

export class WorkflowStore extends Context.Service<
  WorkflowStore,
  {
    readonly changes: PubSub.PubSub<string>;
    readonly runStarted: (run: {
      readonly runId: string;
      readonly workflow: string;
      readonly version: number;
      readonly engineTag: string;
      readonly idempotencyKey: string;
      readonly input: Schema.Json;
      readonly reviewedRemoteScopeJson?: string | undefined;
      readonly parent?: RunParent | undefined;
    }) => Effect.Effect<void>;
    readonly runStatus: (
      runId: string,
      status: "running" | "waiting",
      detail: string | null,
    ) => Effect.Effect<void>;
    /**
     * A wait or an agent of the run is over. The run is running again, unless another it started
     * side by side is still out, which it then waits on.
     */
    readonly runResumed: (runId: string) => Effect.Effect<void>;
    /** `held` unsaid keeps what the run had: a run put back to paused is still held. */
    readonly runPaused: (runId: string, detail: string, held?: boolean) => Effect.Effect<void>;
    /**
     * Atomically verify the expected run snapshot, unlock `held = 0` before waking the engine,
     * and record a durable held-resume mark so a crash before `engine.resume` restores `held = 1`.
     */
    readonly runBeginResume: (
      runId: string,
      expected: BeginResumeExpected,
    ) => Effect.Effect<BeginResumeResult | undefined>;
    /** Clear the durable held-resume mark for this resume token after `engine.resume` succeeds. */
    readonly runFinishResume: (runId: string, heldToken: number) => Effect.Effect<void>;
    /** Restore the prior paused/held state when `engine.resume` fails while still suspended. */
    readonly runAbortResume: (runId: string, begun: BeginResumeResult) => Effect.Effect<void>;
    readonly runEnded: (
      runId: string,
      status: "completed" | "stopped" | "skipped" | "cancelled",
      detail: string | null,
      result: Schema.Json,
    ) => Effect.Effect<boolean>;
    readonly runTitle: (runId: string, title: string) => Effect.Effect<void>;
    /** Marks the step running and returns how many times it has now been started. */
    readonly stepStarted: (
      runId: string,
      name: string,
      kind: WorkflowStep["kind"],
    ) => Effect.Effect<number>;
    readonly stepEnded: (
      runId: string,
      name: string,
      status: "completed" | "failed",
      detail: string | null,
      output?: StepOutput,
    ) => Effect.Effect<void>;
    readonly waitOpened: (wait: {
      readonly runId: string;
      readonly name: string;
      readonly workflow: string;
      readonly key: string | undefined;
      readonly token: string;
      readonly schemaJson: string;
      /** What a person is asked, when this wait is a question. */
      readonly requestJson: string | null;
      /** What the engine looks at to end this wait by itself. */
      readonly watchJson: string | null;
      readonly deadline: string | null;
    }) => Effect.Effect<void>;
    readonly waitClosed: (runId: string, name: string) => Effect.Effect<void>;
    /** The wait takes signals again, under a fresh wake: what woke it was not for it. */
    readonly waitReopened: (runId: string, name: string, token: string) => Effect.Effect<void>;
    /**
     * Claims an open wait for one wake and keeps what it is woken with. False when something else
     * already claimed it. A signal's id is recorded with the claim, so a retry never claims twice.
     */
    readonly waitSignalled: (
      runId: string,
      name: string,
      woke: Schema.Json,
      signal?: { readonly id: string; readonly expiresAt: string },
    ) => Effect.Effect<boolean>;
    /** Waits claimed a while ago whose runs are still not past them: their wake is redone. */
    readonly waitsToWake: Effect.Effect<ReadonlyArray<WaitRow>>;
    /** The run's waits that were claimed and are still open, whose wakes a resume sends. */
    readonly waitsClaimed: (runId: string) => Effect.Effect<ReadonlyArray<WaitRow>>;
    /**
     * Hands one buffered signal to one wait, or to none: the claim and the removal happen
     * together. `gone` when another wait took the signal, `claimed` when the wait was already woken.
     */
    readonly mailDeliver: ReturnType<typeof workflowMailbox>["mailDeliver"];
    /** Runs that were not ended while the run that invoked them was cancelled. */
    readonly orphans: Effect.Effect<ReadonlyArray<RunRow>>;
    /** Runs ended before `before`, with no step still going, whose engine journal is still kept. */
    readonly prunable: (
      before: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<{ readonly run_id: string; readonly engine_tag: string }>>;
    readonly enginePruned: (runId: string) => Effect.Effect<void>;
    /** Every run in this state, however many: the sweep must not miss old ones past a page. */
    readonly everyRun: (
      status: "running" | "waiting" | "paused",
    ) => Effect.Effect<ReadonlyArray<RunRow>>;
    /** What each run that has not ended is a run of, with no limit. */
    readonly unfinished: Effect.Effect<
      ReadonlyArray<{ readonly workflow: string; readonly version: number }>
    >;
    /** Whether a signal with this id already woke a wait. */
    readonly signalSeen: (signalId: string) => Effect.Effect<boolean>;
    /** Counts one more arrival at `name` in this run and returns the count. */
    readonly mark: (runId: string, name: string) => Effect.Effect<number>;
    /** The runs this one invoked that have not ended. */
    readonly children: (runId: string) => Effect.Effect<ReadonlyArray<RunRow>>;
    /** The steps a cancelled run left in flight are over: nothing will end them. */
    readonly stepsCancelled: (runId: string, except: string) => Effect.Effect<void>;
    /** Cancelled runs whose `onEnd` has not completed and may still be tried, with its tries. */
    readonly runsToEnd: (
      step: string,
      tries: number,
    ) => Effect.Effect<
      ReadonlyArray<
        RunRow & {
          readonly end_attempts: number | bigint | null;
          readonly end_ended_at: string | null;
        }
      >
    >;
    /** Cancelled runs with a step other than `except` still going: their cancel was cut short. */
    readonly cancelsCutShort: (except: string) => Effect.Effect<ReadonlyArray<RunRow>>;
    /** Ended runs whose parent still waits to hear of it. */
    readonly untold: Effect.Effect<ReadonlyArray<RunRow>>;
    readonly stepThread: (
      runId: string,
      name: string,
      threadId: string,
      environment: string | null,
      turnId: string,
    ) => Effect.Effect<void>;
    /** The threads of agent steps still running in this run, with each step's own turn. */
    readonly runningThreads: (runId: string) => Effect.Effect<
      ReadonlyArray<{
        readonly threadId: string;
        readonly environment?: string;
        readonly turnId?: string;
        readonly remoteWorkAttemptId?: string;
      }>
    >;
    readonly waitAt: (address: SignalAddress) => Effect.Effect<WaitRow | undefined>;
    /** Every open wait on `key`, in one workflow or in all of them. */
    readonly waitsOn: (
      key: string,
      workflow: string | undefined,
    ) => Effect.Effect<ReadonlyArray<WaitRow>>;
    readonly waitsPastDeadline: Effect.Effect<ReadonlyArray<WaitRow>>;
    readonly requests: Effect.Effect<ReadonlyArray<WaitRow>>;
    /** Open waits the engine ends by looking at something. */
    readonly watches: Effect.Effect<ReadonlyArray<WaitRow>>;
    /** The thread of the run's latest agent step, if it has had one. */
    readonly latestThread: (
      runId: string,
    ) => Effect.Effect<{ readonly threadId: string; readonly environmentId: string | null } | null>;
    readonly counts: Effect.Effect<WorkflowCounts>;
    /** Say something about a step that is under way, such as when its sleep ends. */
    readonly stepDetail: (runId: string, name: string, detail: string) => Effect.Effect<void>;
    readonly mailPut: ReturnType<typeof workflowMailbox>["mailPut"];
    /** One ordered page of still eligible signals at an address. */
    readonly mailBatch: ReturnType<typeof workflowMailbox>["mailBatch"];
    readonly mailDelete: ReturnType<typeof workflowMailbox>["mailDelete"];
    readonly mailExpire: ReturnType<typeof workflowMailbox>["mailExpire"];
    readonly run: (runId: string) => Effect.Effect<RunRow | undefined>;
    /** A consistent, read-only snapshot of one detail and its server observation time. */
    readonly readDetail: (runId: string) => Effect.Effect<
      | {
          readonly row: RunRow;
          readonly steps: ReadonlyArray<StepRow>;
          readonly references: ReadonlyArray<WorkflowRunReference>;
          readonly observedAt: string;
        }
      | undefined
    >;
    readonly approvedPlanDigest: (runId: string) => Effect.Effect<string | null>;
    /** The run a workflow was started as under `key`, of whichever version. */
    readonly runByKey: (workflow: string, key: string) => Effect.Effect<RunRow | undefined>;
    readonly runs: (status: WorkflowRunStatus | undefined) => Effect.Effect<ReadonlyArray<RunRow>>;
    /** Runs by what they are a run of and what they were started as, newest first. */
    readonly runsWhere: (filter: {
      readonly workflow?: string | undefined;
      readonly status?: WorkflowRunStatus | undefined;
      readonly keyPrefix?: string | undefined;
    }) => Effect.Effect<ReadonlyArray<RunRow>>;
    readonly stored: (
      prefix: string,
    ) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly value: Schema.Json }>>;
    readonly triggerCursor: ReturnType<typeof workflowTriggerCursors>["triggerCursor"];
    readonly triggerSet: ReturnType<typeof workflowTriggerCursors>["triggerSet"];
    readonly triggerCursorCoverage: ReturnType<
      typeof workflowTriggerCursors
    >["triggerCursorCoverage"];
    readonly triggersKeep: ReturnType<typeof workflowTriggerCursors>["triggersKeep"];
    /** The hook's token: the one kept for it, or `fresh` from now on. */
    readonly hookToken: (hookId: string, fresh: string) => Effect.Effect<string>;
    readonly steps: (
      runId: string,
      includeModelEvidence?: boolean,
    ) => Effect.Effect<ReadonlyArray<StepRow>>;
    /**
     * Keep that the run touched something: from a step, or with no step from what started it. A
     * later touch of the same thing keeps what it knows that is new and adds its step.
     */
    readonly referenceNoted: (
      runId: string,
      step: string | null,
      reference: ReferenceInput,
    ) => Effect.Effect<void>;
    /** What the run touched, in the order it first did. */
    readonly references: (runId: string) => Effect.Effect<ReadonlyArray<WorkflowRunReference>>;
  }
>()("@exodus/server/workflow/run/WorkflowStore") {}

function workflowStepLifecycleQueries(sql: SqlClient.SqlClient, ctx: WorkflowStoreContext) {
  return {
    stepStarted: Effect.fn("WorkflowStore.stepStarted")(function* (
      runId: string,
      name: string,
      kind: WorkflowStep["kind"],
    ) {
      const at = yield* nowIso;
      const rows = yield* sql<{ attempts: number | bigint }>`
        INSERT INTO workflow_steps (run_id, name, kind, status, attempts, started_at)
        VALUES (${runId}, ${name}, ${kind}, 'running', 1, ${at})
        ON CONFLICT (run_id, name) DO UPDATE
        SET status = 'running', attempts = attempts + 1, detail = NULL, ended_at = NULL,
            result_json = NULL, said = NULL,
            started_at = excluded.started_at
        RETURNING attempts
      `;
      yield* sql`
        DELETE FROM workflow_marks WHERE run_id = ${runId} AND name = ${RESUME_HELD_MARK}
      `;
      yield* sql.afterCommit(PubSub.publish(ctx.changes, runId));
      return Number(rows[0]?.attempts ?? 1);
    }, ctx.inTx),
    stepEnded: Effect.fn("WorkflowStore.stepEnded")(function* (
      runId: string,
      name: string,
      status: "completed" | "failed",
      detail: string | null,
      output?: StepOutput,
    ) {
      const at = yield* nowIso;
      const { result, said } = stepDisplay(output);
      const changed = yield* sql.withTransaction(
        Effect.gen(function* () {
          // Journal replay can finish a missing projection, but cannot count old progress twice.
          const [row] = yield* sql`
            UPDATE workflow_steps
            SET status = ${status}, detail = ${detail === null ? null : detail.slice(0, 2000)},
                ended_at = ${at}, result_json = ${result}, said = ${said}
            WHERE run_id = ${runId} AND name = ${name} AND status = 'running'
            RETURNING name
          `;
          if (row === undefined) return false;
          // A step beside a paused one is no progress past it.
          if (status === "completed") {
            yield* sql`
              UPDATE workflow_runs SET pauses = 0
              WHERE run_id = ${runId} AND ended_at IS NULL AND status != 'paused'
            `;
          }
          return true;
        }),
      );
      if (changed) yield* PubSub.publish(ctx.changes, runId);
    }, Effect.orDie),
    stepsCancelled: Effect.fn("WorkflowStore.stepsCancelled")(function* (
      runId: string,
      except: string,
    ) {
      const at = yield* nowIso;
      yield* ctx.write(
        runId,
        sql`UPDATE workflow_steps SET status = 'failed', detail = 'cancelled', ended_at = ${at} WHERE run_id = ${runId} AND status = 'running' AND name != ${except}`,
      );
    }),
    steps: Effect.fn("WorkflowStore.steps")(function* (
      runId: string,
      includeModelEvidence = false,
    ) {
      if (includeModelEvidence) return yield* readWorkflowStepsWithModels(sql, runId);
      return yield* sql<StepRow>`
        SELECT name, kind, status, attempts, detail, thread_id, environment_id, formal_remote_attempt_id, result_json,
               said, started_at, ended_at
        FROM workflow_steps WHERE run_id = ${runId} ORDER BY started_at, rowid
      `;
    }, Effect.orDie),
  };
}

function workflowStepMetadataQueries(sql: SqlClient.SqlClient, ctx: WorkflowStoreContext) {
  return {
    stepThread: Effect.fn("WorkflowStore.stepThread")(function* (
      runId: string,
      name: string,
      threadId: string,
      environment: string | null,
      turnId: string,
    ) {
      yield* ctx.write(
        runId,
        sql`UPDATE workflow_steps SET thread_id = ${threadId}, environment_id = ${environment}, turn_id = ${turnId} WHERE run_id = ${runId} AND name = ${name}`,
      );
    }),
    runningThreads: Effect.fn("WorkflowStore.runningThreads")(function* (runId: string) {
      const rows = yield* sql<{
        thread_id: string;
        environment_id: string | null;
        turn_id: string | null;
        formal_remote_attempt_id: string | null;
      }>`
        SELECT COALESCE(attempt.child_thread_id, step.thread_id) AS thread_id,
          CASE WHEN attempt.attempt_id IS NULL THEN step.environment_id END AS environment_id,
          CASE WHEN attempt.attempt_id IS NULL THEN step.turn_id END AS turn_id,
          attempt.attempt_id AS formal_remote_attempt_id
        FROM workflow_steps AS step
        JOIN workflow_runs AS run ON run.run_id = step.run_id
        LEFT JOIN exodus_work_attempts AS attempt ON attempt.attempt_id = step.formal_remote_attempt_id
          AND EXISTS (
            SELECT 1 FROM exodus_work_items AS work WHERE work.work_item_id = attempt.work_item_id
              AND work.origin_initiator_kind = 'workflow_step' AND work.workflow_run_id = step.run_id
              AND work.workflow_step_name = step.name AND work.current_attempt_id = attempt.attempt_id
          )
        WHERE step.run_id = ${runId} AND step.status = 'running'
          AND (attempt.attempt_id IS NOT NULL
            OR (run.reviewed_remote_scope_json IS NULL AND step.thread_id IS NOT NULL))
      `;
      return rows.map((row) => ({
        threadId: row.thread_id,
        ...(row.environment_id === null ? {} : { environment: row.environment_id }),
        ...(row.turn_id === null ? {} : { turnId: row.turn_id }),
        ...(row.formal_remote_attempt_id === null
          ? {}
          : { remoteWorkAttemptId: row.formal_remote_attempt_id }),
      }));
    }, Effect.orDie),
    latestThread: Effect.fn("WorkflowStore.latestThread")(function* (runId: string) {
      const [row] = yield* sql<{ thread_id: string; environment_id: string | null }>`
        SELECT thread_id, environment_id FROM workflow_steps WHERE run_id = ${runId} AND thread_id IS NOT NULL
        ORDER BY started_at DESC, rowid DESC LIMIT 1
      `;
      return row === undefined
        ? null
        : { threadId: row.thread_id, environmentId: row.environment_id };
    }, Effect.orDie),
    stepDetail: Effect.fn("WorkflowStore.stepDetail")(function* (
      runId: string,
      name: string,
      detail: string,
    ) {
      yield* ctx.write(
        runId,
        sql`UPDATE workflow_steps SET detail = ${detail} WHERE run_id = ${runId} AND name = ${name}`,
      );
    }),
  };
}

function workflowReferenceQueries(sql: SqlClient.SqlClient, ctx: WorkflowStoreContext) {
  return {
    referenceNoted: Effect.fn("WorkflowStore.referenceNoted")(function* (
      runId: string,
      step: string | null,
      reference: ReferenceInput,
    ) {
      const at = yield* nowIso;
      const addressJson = jsonText(reference.address);
      const title = reference.title.slice(0, REFERENCE_TITLE_KEPT);
      const changed = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [row] = yield* sql<ReferenceRow>`
            SELECT kind, key, address_json, title, url, state, steps_json, origin
            FROM workflow_run_references
            WHERE run_id = ${runId} AND kind = ${reference.kind} AND key = ${reference.key}
          `;
          if (row === undefined) {
            yield* sql`
              INSERT INTO workflow_run_references (
                run_id, kind, key, address_json, title, url, state, steps_json, origin, noted_at
              ) VALUES (
                ${runId}, ${reference.kind}, ${reference.key}, ${addressJson}, ${title},
                ${reference.url ?? null}, ${reference.state ?? null},
                ${jsonText(step === null ? [] : [step])}, ${step === null ? "trigger" : "step"},
                ${at}
              )
            `;
            return true;
          }
          const steps = jsonValue(row.steps_json) as ReadonlyArray<string>;
          const next = {
            address_json: addressJson,
            title: title === "" ? row.title : title,
            url: reference.url ?? row.url,
            state: reference.state ?? row.state,
            steps_json:
              step === null || steps.includes(step) ? row.steps_json : jsonText([...steps, step]),
          };
          // A touch that says nothing new is no change, so a look every minute costs no list.
          if (
            next.address_json === row.address_json &&
            next.title === row.title &&
            next.url === row.url &&
            next.state === row.state &&
            next.steps_json === row.steps_json
          ) {
            return false;
          }
          yield* sql`
            UPDATE workflow_run_references
            SET address_json = ${next.address_json}, title = ${next.title}, url = ${next.url},
                state = ${next.state}, steps_json = ${next.steps_json}
            WHERE run_id = ${runId} AND kind = ${reference.kind} AND key = ${reference.key}
          `;
          return true;
        }),
      );
      if (changed) yield* PubSub.publish(ctx.changes, runId);
    }, Effect.orDie),
    references: Effect.fn("WorkflowStore.references")(function* (runId: string) {
      const rows = yield* sql<ReferenceRow>`
        SELECT kind, key, address_json, title, url, state, steps_json, origin
        FROM workflow_run_references WHERE run_id = ${runId} ORDER BY rowid
      `;
      return rows.map(({ address_json, steps_json, ...rest }) => ({
        ...rest,
        address: jsonValue(address_json),
        steps: jsonValue(steps_json) as ReadonlyArray<string>,
      }));
    }, Effect.orDie),
  };
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<string>();
  const write = <A, E>(runId: string, effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.orDie, Effect.andThen(PubSub.publish(changes, runId)), Effect.asVoid);
  const builtWaitDueHint = yield* WorkflowWaitDueHint;
  const builtExecutionDueHint = yield* ObservationExecutionDueHint;
  const wakeWaitCollector = Effect.gen(function* () {
    const hint = (yield* WorkflowWaitDueHint) ?? builtWaitDueHint;
    if (hint !== undefined) yield* sql.afterCommit(hint.invalidate);
  });
  const wakeReportReconciler = Effect.gen(function* () {
    const hint = (yield* ObservationExecutionDueHint) ?? builtExecutionDueHint;
    if (hint !== undefined) yield* sql.afterCommit(hint.invalidate);
  });
  const inTx = <A, E>(effect: Effect.Effect<A, E>) =>
    sql.withTransaction(effect).pipe(Effect.orDie);
  const hub = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
  const builtParticipant = yield* WorkflowMilestoneFactParticipant;
  const getParticipant = Effect.map(WorkflowMilestoneFactParticipant, (p) => p ?? builtParticipant);
  const tell = Effect.fn("WorkflowStore.tell")(function* (
    runId: string,
    key: string,
    at: string,
    news: WorkflowMilestoneNews,
  ) {
    const participant = yield* getParticipant;
    if (Option.isNone(hub) && participant === undefined) return;
    const [run] = yield* sql<Pick<RunRow, "workflow" | "title" | "parent_run_id">>`
      SELECT workflow, title, parent_run_id FROM workflow_runs WHERE run_id = ${runId}
    `;
    if (run === undefined) return;
    const milestoneId = MilestoneId.make(`${news.type}:${key}`);
    const base = {
      occurredAt: at,
      workflowRunId: runId,
      workflow: run.workflow,
      runTitle: run.title,
      parentWorkflowRunId: run.parent_run_id,
      isSubagentChild: run.parent_run_id !== null,
    };
    const milestone = {
      id: milestoneId,
      projectId: null,
      threadId: null,
      parentThreadId: null,
      actor: { type: "system" as const },
      ...base,
      ...news,
    };
    if (participant !== undefined) {
      yield* participant
        .recordMilestoneInTx({
          milestoneId,
          eventType: news.type,
          ...base,
          payload: milestone as Schema.Json,
        })
        .pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(SqlClient.SafeIntegers, false),
        );
    }
    if (Option.isSome(hub))
      yield* sql.afterCommit(hub.value.publish(milestone as WorkflowMilestone));
  }, Effect.orDie);
  /** A question claimed by an answer or its timeout is resolved, whichever claimed it. */
  const questionClaimed = Effect.fn("WorkflowStore.questionClaimed")(function* (
    runId: string,
    name: string,
    woke: Schema.Json,
    at: string,
  ) {
    if (Option.isNone(hub) && (yield* getParticipant) === undefined) return;
    const [wait] = yield* sql<Pick<WaitRow, "request_json" | "opened_at">>`
      SELECT request_json, opened_at FROM workflow_waits WHERE run_id = ${runId} AND name = ${name}
    `;
    if (wait === undefined || wait.request_json === null) return;
    const expired =
      woke !== null &&
      typeof woke === "object" &&
      (woke as { readonly expired?: unknown }).expired === true;
    yield* tell(runId, `${runId}:${name}:${wait.opened_at}`, at, {
      type: "workflow.input_resolved",
      step: name,
      resolution: expired ? "expired" : "answered",
    });
  }, Effect.orDie);

  const ctx: WorkflowStoreContext = {
    changes,
    write,
    inTx,
    wakeWaitCollector,
    wakeReportReconciler,
    tell,
    questionClaimed,
  };

  const runReads = workflowRunReadQueries(sql);
  const stepLifecycle = workflowStepLifecycleQueries(sql, ctx);
  const referenceQueries = workflowReferenceQueries(sql, ctx);
  return WorkflowStore.of({
    readDetail: Effect.fn("WorkflowStore.readDetail")(function* (runId) {
      const row = yield* runReads.run(runId);
      if (row === undefined) return undefined;
      const steps = yield* stepLifecycle.steps(runId, true);
      const references = yield* referenceQueries.references(runId);
      return { row, steps, references, observedAt: yield* nowIso };
    }, ctx.inTx),
    approvedPlanDigest: Effect.fn("WorkflowStore.approvedPlanDigest")(function* (runId) {
      const [table] =
        yield* sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='exodus_observation_deliveries'`;
      if (!table) return null;
      const [row] = yield* sql<{ readonly digest: string | null }>`
        SELECT json_extract(sealed_action_json, '$.action.workflowPlanDigest') AS digest
        FROM exodus_observation_deliveries WHERE channel='deterministic_execution' AND execution_ref=${runId}
      `;
      return row?.digest ?? null;
    }, Effect.orDie),
    ...workflowMailbox(sql, questionClaimed),
    changes,
    ...workflowRunLifecycleMutations(sql, ctx),
    ...workflowRunEndingMutations(sql, ctx),
    ...stepLifecycle,
    ...workflowStepMetadataQueries(sql, ctx),
    ...workflowWaitMutations(sql, ctx),
    ...workflowWaitReaders(sql),
    ...workflowRunMaintenanceQueries(sql),
    ...runReads,
    ...workflowTriggerCursors(sql),
    ...referenceQueries,
  });
});

export const layer = Layer.effect(WorkflowStore, make);
