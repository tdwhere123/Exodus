// Formal local Worker attempt resolution and authorized result reads for workflow agent steps.
import { ThreadId, WorkAttemptId } from "@exodus/contracts/protocol/identity";
import type { SourcePageCursor, SourceReadResult } from "@exodus/contracts/source";
import type { WorkAttempt, WorkItem } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { hasActiveProjectGrantInTx } from "../../access/project-grants/ProjectGrants.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { decodeRunPayload } from "../../execution/projection/codecs.ts";
import { checkOutput } from "../../execution/policy/messages/runOutput.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import type { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { lookupFormalSource, openSourceReader } from "../../source/reader/SourceReader.ts";
import { readUnifiedBodyPage } from "../../source/reader/UnifiedSourceReader.ts";
import { readWorkAttemptInTx, readWorkItemInTx } from "../../work/item/workStore.ts";
import { verifyWorkerSnapshotAccessInTx } from "../../work/result/workResultPublication.ts";
import {
  type AgentResult,
  type AgentTurn,
  type AgentWorkAttempt,
  WorkflowAgentError,
} from "./WorkflowAgents.ts";

// Bounded safety re-check for event-driven commit waits; normal completion wakes immediately.
const ATTEMPT_WAIT_SLICE = Duration.minutes(10);
const BODY_PAGE_LIMIT = 16_384;
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const failed = (reason: string) => (cause: unknown) =>
  new WorkflowAgentError({
    reason: `${reason}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const isTrimmedNonEmpty = (value: string): boolean => value.length > 0 && value.trim() === value;

const validateBoundAttempt = (
  turn: AgentTurn,
  bound: AgentWorkAttempt,
): Effect.Effect<void, WorkflowAgentError> => {
  if (
    !isTrimmedNonEmpty(turn.threadId) ||
    !isTrimmedNonEmpty(bound.workItemId) ||
    !isTrimmedNonEmpty(bound.attemptId) ||
    !isTrimmedNonEmpty(bound.bindingId) ||
    !isTrimmedNonEmpty(bound.executionSnapshotId) ||
    !isTrimmedNonEmpty(bound.workflowRunId) ||
    !isTrimmedNonEmpty(bound.workflowStepName) ||
    !isTrimmedNonEmpty(bound.responsibleBotId)
  ) {
    return Effect.fail(
      new WorkflowAgentError({
        reason: "Formal Worker attempt identity is incomplete.",
      }),
    );
  }
  return Effect.void;
};

/**
 * Resolves the formal local Worker attempt for `turn`, or `undefined` when `turn` is a local
 * continuation turn (not an initial formal Worker attempt).
 */
export const resolveFormalWorkerAttempt = Effect.fn(
  "WorkflowWorkerAttemptResult.resolveFormalAttempt",
)(function* (
  sql: SqlClient.SqlClient,
  turn: AgentTurn,
): Effect.fn.Return<AgentWorkAttempt | undefined, WorkflowAgentError> {
  if (turn.workAttempt !== undefined) {
    yield* validateBoundAttempt(turn, turn.workAttempt);
    return turn.workAttempt;
  }
  if (!isTrimmedNonEmpty(turn.threadId) || !isTrimmedNonEmpty(turn.turnId)) {
    return undefined;
  }
  // Pre-upgrade journaled initial turns did not record `workAttempt`; match only the initial
  // Worker attempt snapshot so continuation turns keep their existing thread-run wait path.
  const [legacy] = yield* sql<{
    readonly workItemId: string;
    readonly attemptId: string;
    readonly bindingId: string;
    readonly executionSnapshotId: string;
    readonly workflowRunId: string;
    readonly workflowStepName: string;
    readonly responsibleBotId: string;
  }>`
    SELECT attempt.work_item_id AS workItemId,
           attempt.attempt_id AS attemptId,
           attempt.binding_id AS bindingId,
           attempt.execution_snapshot_id AS executionSnapshotId,
           work.workflow_run_id AS workflowRunId,
           work.workflow_step_name AS workflowStepName,
           work.responsible_bot_id AS responsibleBotId
    FROM exodus_work_attempts AS attempt
    JOIN exodus_work_items AS work ON work.work_item_id = attempt.work_item_id
    LEFT JOIN exodus_execution_snapshots AS snapshot
      ON snapshot.snapshot_id = attempt.execution_snapshot_id
      AND snapshot.thread_id = attempt.child_thread_id
    WHERE attempt.child_thread_id = ${turn.threadId}
      AND attempt.execution_snapshot_id IS NOT NULL
      AND work.origin_initiator_kind = 'workflow_step'
      AND work.workflow_run_id IS NOT NULL
      AND work.workflow_step_name IS NOT NULL
      AND (attempt.target_environment_id IS NULL OR attempt.target_environment_id = 'local')
      AND (attempt.run_id = ${turn.turnId} OR snapshot.run_id = ${turn.turnId})
    LIMIT 1
  `.pipe(
    Effect.provideService(SqlClient.SafeIntegers, false),
    Effect.mapError(failed("Could not resolve the formal Worker attempt")),
  );
  return legacy;
});

const verifyBoundAttemptRecord = (
  turn: AgentTurn,
  bound: AgentWorkAttempt,
  attempt: WorkAttempt | undefined,
  workItem: WorkItem | undefined,
): Effect.Effect<
  { readonly attempt: WorkAttempt; readonly workItem: WorkItem },
  WorkflowAgentError
> => {
  if (attempt === undefined) {
    return Effect.fail(
      new WorkflowAgentError({
        reason: `Formal Worker attempt ${bound.attemptId} does not exist.`,
      }),
    );
  }
  if (
    attempt.attemptId !== bound.attemptId ||
    attempt.workItemId !== bound.workItemId ||
    attempt.bindingId !== bound.bindingId ||
    attempt.childThreadId !== turn.threadId ||
    attempt.executionSnapshotId !== bound.executionSnapshotId ||
    (attempt.targetEnvironmentId !== undefined && attempt.targetEnvironmentId !== "local")
  ) {
    return Effect.fail(
      new WorkflowAgentError({
        reason: `Formal Worker attempt ${bound.attemptId} does not match this step's bound receipt.`,
      }),
    );
  }
  if (turn.turnId !== "" && attempt.runId !== null && attempt.runId !== turn.turnId) {
    return Effect.fail(
      new WorkflowAgentError({
        reason: `Formal Worker attempt ${bound.attemptId} is bound to run ${attempt.runId}, not ${turn.turnId}.`,
      }),
    );
  }
  if (workItem === undefined) {
    return Effect.fail(
      new WorkflowAgentError({
        reason: `Formal WorkItem ${bound.workItemId} does not exist.`,
      }),
    );
  }
  if (
    workItem.origin.initiator.kind !== "workflow_step" ||
    workItem.origin.initiator.runId !== bound.workflowRunId ||
    workItem.origin.initiator.stepName !== bound.workflowStepName ||
    workItem.responsibleBotId !== bound.responsibleBotId ||
    workItem.origin.audience.kind !== "bot_private" ||
    workItem.origin.audience.botId !== bound.responsibleBotId
  ) {
    return Effect.fail(
      new WorkflowAgentError({
        reason: `Formal WorkItem ${bound.workItemId} does not match this workflow step.`,
      }),
    );
  }
  return Effect.succeed({ attempt, workItem });
};

const stoppedDetail = (workItem: WorkItem, attempt: WorkAttempt): string => {
  if (attempt.failureReason !== null) return attempt.failureReason;
  if (workItem.status === "cancelled") return "cancelled";
  if (workItem.status === "rejected") return workItem.rejectionReason ?? "rejected";
  if (attempt.isArchivedLateResult || workItem.currentAttemptId !== attempt.attemptId) {
    return "archived_late_result";
  }
  if (attempt.phase === "dispatch_unknown") return "dispatch_unknown";
  return attempt.terminalOutcome ?? "stopped";
};

const readAuthorizedAttemptBody = Effect.fn("WorkflowWorkerAttemptResult.readAuthorizedBody")(
  function* (
    sql: SqlClient.SqlClient,
    sourceAuthorization: SourceAuthorization["Service"],
    workItem: WorkItem,
    attempt: WorkAttempt,
  ): Effect.fn.Return<string | undefined, WorkflowAgentError> {
    const now = DateTime.formatIso(yield* DateTime.now);
    const stillAuthorized = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const bot = yield* readBotById(workItem.responsibleBotId);
          if (bot?.lifecycle !== "active" || bot.deletionBarrierAt !== null) return false;
          if (
            workItem.projectId !== null &&
            !(yield* hasActiveProjectGrantInTx(workItem.responsibleBotId, workItem.projectId))
          ) {
            return false;
          }
          return yield* verifyWorkerSnapshotAccessInTx({ workItem, attempt, now });
        }),
      )
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(SqlClient.SafeIntegers, false),
        Effect.mapError(failed("Could not verify formal Worker result authorization")),
      );
    if (!stillAuthorized) return undefined;
    if (attempt.result === null) return "";

    const source = yield* lookupFormalSource(attempt.result.sourceId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
      Effect.mapError(failed("Could not read formal Worker result metadata")),
    );
    if (
      source === undefined ||
      source.deletedAt !== null ||
      source.publicationStatus !== "committed" ||
      source.revision !== attempt.result.revision ||
      source.owner.kind !== "restricted_work" ||
      source.owner.workItemId !== workItem.workItemId ||
      source.locator.kind !== "thread_message" ||
      source.locator.threadId !== attempt.childThreadId ||
      source.author.kind !== "worker" ||
      source.author.attemptId !== attempt.attemptId
    ) {
      return undefined;
    }

    const caller = yield* sourceAuthorization
      .readLiveCallerByThread(attempt.childThreadId)
      .pipe(Effect.mapError(failed("Could not verify formal Worker caller binding")));
    if (
      caller === undefined ||
      caller.bindingId !== attempt.bindingId ||
      caller.botId !== workItem.responsibleBotId
    ) {
      return undefined;
    }

    const reader = yield* openSourceReader({
      caller,
      readBodyPage: (ref, range) =>
        readUnifiedBodyPage(ref, range).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(SqlClient.SafeIntegers, false),
          Effect.map((page) =>
            page.kind === "page"
              ? page
              : {
                  kind:
                    page.kind === "digest_mismatch" ? ("revision_mismatch" as const) : page.kind,
                },
          ),
        ),
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.provideService(SourceAuthorization, sourceAuthorization),
    );

    let cursor: SourcePageCursor | null = null;
    let body = "";
    while (true) {
      const page: SourceReadResult = yield* reader
        .read({
          sourceRef: attempt.result.sourceId,
          revision: attempt.result.revision,
          cursor,
          limit: BODY_PAGE_LIMIT,
        })
        .pipe(Effect.mapError(failed("Could not read formal Worker result body")));
      if (page.kind !== "page") return undefined;
      body += page.text;
      if (page.nextCursor === null) return body;
      cursor = page.nextCursor;
    }
  },
);

const inspectFormalAttempt = Effect.fn("WorkflowWorkerAttemptResult.inspect")(function* (
  sql: SqlClient.SqlClient,
  sourceAuthorization: SourceAuthorization["Service"],
  turn: AgentTurn,
  bound: AgentWorkAttempt,
): Effect.fn.Return<AgentResult | undefined, WorkflowAgentError> {
  const attemptId = WorkAttemptId.make(bound.attemptId);
  const { attempt: rawAttempt, workItem: rawWorkItem } = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const attempt = yield* readWorkAttemptInTx(attemptId);
        const workItem =
          attempt === undefined ? undefined : yield* readWorkItemInTx(attempt.workItemId);
        return { attempt, workItem };
      }),
    )
    .pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.mapError(failed("Could not read formal Worker attempt state")),
    );
  const { attempt, workItem } = yield* verifyBoundAttemptRecord(
    turn,
    bound,
    rawAttempt,
    rawWorkItem,
  );

  if (attempt.phase === "dispatch_unknown") {
    return {
      ending: "stopped" as const,
      detail: stoppedDetail(workItem, attempt),
      reply: "",
    };
  }
  if (attempt.phase !== "result_committed") {
    if (workItem.status === "rejected") {
      return {
        ending: "stopped" as const,
        detail: stoppedDetail(workItem, attempt),
        reply: "",
      };
    }
    return undefined;
  }

  const isCompletedCurrentAttempt =
    attempt.terminalOutcome === "completed" &&
    !attempt.isArchivedLateResult &&
    workItem.status === "completed" &&
    workItem.currentAttemptId === attempt.attemptId;
  if (isCompletedCurrentAttempt) {
    const reply = yield* readAuthorizedAttemptBody(sql, sourceAuthorization, workItem, attempt);
    if (reply === undefined) {
      return { ending: "stopped" as const, detail: "Worker result unavailable", reply: "" };
    }
    // Structured output must come from the exact native Run of the committed formal Attempt.
    // Do not parse the human-readable body or use output from a later continuation/retry.
    const structured = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (attempt.executionSnapshotId === null) return { kind: "unavailable" as const };
          const snapshot = yield* readExecutionSnapshot({
            snapshotId: attempt.executionSnapshotId,
          });
          if (!snapshot || snapshot.t3ThreadId !== attempt.childThreadId)
            return { kind: "unavailable" as const };
          if (snapshot.workerOutputSchema === undefined) return { kind: "not_requested" as const };
          if (
            snapshot.origin?.kind !== "workflow_step" ||
            snapshot.origin.runId !== bound.workflowRunId ||
            snapshot.origin.stepName !== bound.workflowStepName ||
            snapshot.bindingId !== attempt.bindingId ||
            snapshot.projectId !== workItem.projectId
          )
            return { kind: "unavailable" as const };
          if (
            attempt.runId === null ||
            !(yield* verifyWorkerSnapshotAccessInTx({
              workItem,
              attempt,
              now: DateTime.formatIso(yield* DateTime.now),
            }))
          )
            return { kind: "unavailable" as const };
          const latestWork = yield* readWorkItemInTx(workItem.workItemId);
          if (
            latestWork?.status !== "completed" ||
            latestWork.currentAttemptId !== attempt.attemptId
          )
            return { kind: "unavailable" as const };
          const bot = yield* readBotById(workItem.responsibleBotId);
          if (
            bot?.lifecycle !== "active" ||
            bot.deletionBarrierAt !== null ||
            (workItem.projectId !== null &&
              !(yield* hasActiveProjectGrantInTx(workItem.responsibleBotId, workItem.projectId)))
          )
            return { kind: "unavailable" as const };
          const [row] = yield* sql<{ payloadJson: string }>`
        SELECT run.payload_json AS payloadJson
        FROM exodus_runs AS run
        JOIN exodus_execution_snapshots AS snap
          ON snap.run_id = run.run_id AND snap.thread_id = run.thread_id
        WHERE snap.snapshot_id = ${attempt.executionSnapshotId}
          AND run.run_id = ${attempt.runId} AND run.thread_id = ${attempt.childThreadId}
      `;
          if (!row) return { kind: "unavailable" as const };
          const run = yield* decodeRunPayload(row.payloadJson);
          if (
            run.id !== attempt.runId ||
            run.threadId !== attempt.childThreadId ||
            run.status !== "completed" ||
            canonicalJsonDigest(run.outputSchema ?? null) !==
              canonicalJsonDigest(snapshot.workerOutputSchema) ||
            run.output === undefined
          )
            return { kind: "unavailable" as const };
          const checked = yield* checkOutput(
            snapshot.workerOutputSchema,
            yield* encodeJson(run.output.value),
          );
          return Result.isSuccess(checked)
            ? { kind: "accepted" as const, output: checked.success }
            : { kind: "unavailable" as const };
        }),
      )
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(SqlClient.SafeIntegers, false),
        Effect.mapError(failed("Could not read the formal Worker structured result")),
      );
    if (structured.kind === "unavailable")
      return {
        ending: "stopped" as const,
        detail:
          "Worker completed without an available accepted structured result; review its attempt before continuing.",
        reply: "",
      };
    return {
      ending: "completed" as const,
      detail: "",
      reply,
      ...(structured.kind === "accepted" ? { output: structured.output } : {}),
    };
  }

  if (attempt.terminalOutcome === "failed") {
    return {
      ending: "failed" as const,
      detail: attempt.failureReason ?? "failed",
      reply: "",
    };
  }

  return {
    ending: "stopped" as const,
    detail: stoppedDetail(workItem, attempt),
    reply: "",
  };
});

/**
 * Waits for a bound local formal Worker attempt to commit its terminal outcome.
 * Subscribes to Exodus commit notifications before reading SQLite so both result-first and
 * wait-first ordering wake without busy polling or parallel mailboxes.
 */
export const waitForFormalWorkerAttemptResult = Effect.fn("WorkflowWorkerAttemptResult.wait")(
  function* (input: {
    readonly sql: SqlClient.SqlClient;
    readonly events: OrchestrationEventStore["Service"];
    readonly sourceAuthorization: SourceAuthorization["Service"];
    readonly turn: AgentTurn;
    readonly bound: AgentWorkAttempt;
    readonly noteLinked: (
      threadId: ThreadId,
      sinceMillis: number | undefined,
    ) => Effect.Effect<void>;
  }): Effect.fn.Return<AgentResult, WorkflowAgentError> {
    const { sql, events, sourceAuthorization, turn, bound, noteLinked } = input;
    const threadId = ThreadId.make(turn.threadId);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const { commits } = yield* events.subscribeExodusCommits;
        while (true) {
          const settled = yield* inspectFormalAttempt(sql, sourceAuthorization, turn, bound);
          if (settled !== undefined) {
            if (settled.ending === "completed") {
              yield* noteLinked(threadId, turn.startedAt);
            }
            return settled;
          }
          yield* PubSub.take(commits).pipe(Effect.timeoutOption(ATTEMPT_WAIT_SLICE), Effect.asVoid);
        }
      }),
    );
  },
);
