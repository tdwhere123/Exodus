import { CommandId, type MessageId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { EffectOutboxOutcomeCode } from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { HOUR_MS, registerInterval } from "../../platform/clock/scheduledWork.ts";
import {
  reconcileEffectsAfterProcessLoss,
  reconcileNativeEffectsInTx,
} from "../recovery/nativeEffectRecovery.ts";
import {
  restartContinuationPredicate,
  transitionEffectInTx,
  type TerminalEffectOutcome,
} from "./effectOutboxWrites.ts";
import {
  ExecutionEffectRequest,
  PROCESS_BOUND_EFFECT_TYPES,
  RECONCILE_BEFORE_RETRY_EFFECT_TYPES,
  REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS,
} from "./effectRequests.ts";

export {
  EFFECT_RECOVERY_CLASS,
  ExecutionEffectRequest,
  PROCESS_BOUND_EFFECT_TYPES,
  type EffectRecoveryClass,
} from "./effectRequests.ts";

export const ExecutionEffectStatus = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type ExecutionEffectStatus = typeof ExecutionEffectStatus.Type;

/** Receipts deduplicate retries, and restart re-enqueues need far less than a week. Retain failed rows to keep deleted-thread worktrees. */
export const SETTLED_EFFECT_RETENTION = Duration.days(7);
const PRUNE_BATCH_SIZE = 500;

export interface ExecutionEffect {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: ExecutionEffectRequest;
  readonly status: ExecutionEffectStatus;
  readonly outcomeCode: EffectOutboxOutcomeCode | null;
  readonly attemptCount: number;
  readonly availableAt: string;
  readonly leaseOwner: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly lastError: string | null;
}

export interface PendingExecutionEffect {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: ExecutionEffectRequest;
  readonly availableAt?: DateTime.Utc;
  /** Only the startup scan of a still-open, undelivered cohort may reopen an exhausted wake. */
  readonly recoverCompletion?: true;
}

export class EffectOutboxError extends Schema.TaggedError<EffectOutboxError>()(
  "EffectOutboxError",
  {
    operation: Schema.String,
    effectId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Orchestration effect outbox ${this.operation} failed${this.effectId === undefined ? "" : ` for ${this.effectId}`}.`;
  }
}

const isEffectOutboxError = Schema.is(EffectOutboxError);

// A recipient can cancel an unclaimed send only, even if the worker wins the race.
export const cancelPendingDispatchInTx = Effect.fn("EffectOutbox.cancelPendingDispatch")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
    readonly reason: string;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const [cancelled] = yield* transitionEffectInTx(
      sql,
      sql`status = 'pending' AND effect_type = 'exodus.native.dispatch' AND thread_id = ${input.threadId}
        AND json_extract(payload_json, '$.message.messageId') = ${input.messageId}`,
      { status: "cancelled", outcomeCode: "cancelled", lastError: input.reason },
    );
    return cancelled !== undefined;
  },
);

type RecoveredDispatchOutcome = Exclude<TerminalEffectOutcome, { status: "failed" }> | "retry";

// Recovery requires proof owned by the caller's domain. This write only compares
// the already observed dispatch in the same transaction; it never proves delivery.
export const settleRecoveredDispatchInTx = Effect.fn("EffectOutbox.settleRecoveredDispatch")(
  function* (
    effect: { readonly id: string; readonly status: ExecutionEffectStatus } | undefined,
    outcome: RecoveredDispatchOutcome,
  ) {
    if (effect === undefined || effect.status === "succeeded") return;
    const sql = yield* SqlClient.SqlClient;
    const match = sql`effect_id = ${effect.id} AND status = ${effect.status}
      AND effect_type = 'exodus.native.dispatch'`;
    if (outcome === "retry") {
      // A live worker may have released its lease before the domain proved no send.
      if (effect.status !== "running" && effect.status !== "cancelled") return;
      const now = DateTime.formatIso(yield* DateTime.now);
      const [requeued] = yield* transitionEffectInTx(
        sql,
        sql`${match} AND (status = 'running' OR outcome_code = 'unknown_native_effect')`,
        { status: "pending", availableAt: now },
        { at: now },
      );
      return requeued?.effect_id;
    }
    const eligible =
      outcome.status !== "cancelled"
        ? match
        : sql`${match} AND (status IN ('pending', 'running') OR
        (outcome_code = 'unknown_native_effect' AND ${outcome.outcomeCode} = 'cancelled'))`;
    const [settled] = yield* transitionEffectInTx(sql, eligible, outcome);
    return settled?.effect_id;
  },
);

export interface ExecutionOutboxShape {
  readonly awaitAvailable: Effect.Effect<void>;
  readonly notifyAvailable: (count?: number) => Effect.Effect<void>;
  /** Persist rows only. Notify workers after the surrounding transaction commits. */
  readonly enqueue: (
    effects: ReadonlyArray<PendingExecutionEffect>,
  ) => Effect.Effect<void, EffectOutboxError>;
  readonly get: (
    effectId: string,
  ) => Effect.Effect<Option.Option<ExecutionEffect>, EffectOutboxError>;
  readonly listByCommandId: (
    commandId: CommandId,
  ) => Effect.Effect<ReadonlyArray<ExecutionEffect>, EffectOutboxError>;
  readonly cancelUnsettled: (input: {
    readonly runId?: RunId;
    readonly threadId: ThreadId;
    readonly effectTypes: ReadonlyArray<ExecutionEffectRequest["type"]>;
    readonly reason: string;
    readonly outcomeCode?: "cancelled" | "denied" | "unknown_native_effect";
  }) => Effect.Effect<ReadonlyArray<string>, EffectOutboxError>;
  readonly signalCancellations: (effectIds: ReadonlyArray<string>) => Effect.Effect<void>;
  readonly awaitCancellation: (effectId: string) => Effect.Effect<void>;
  readonly clearCancellation: (effectId: string) => Effect.Effect<void>;
  readonly isUnsettled: (effectId: string) => Effect.Effect<boolean, EffectOutboxError>;
  /** Resolves once the effect is neither pending nor running, or right away when it does not exist. */
  readonly awaitSettled: (effectId: string) => Effect.Effect<void, EffectOutboxError>;
  readonly reconcileAfterProcessLoss: Effect.Effect<
    { readonly requeued: number; readonly cancelled: number },
    EffectOutboxError
  >;
  /** Reconcile only this lease. Room deliveries retain their domain-owned fence. */
  readonly reconcileClaim: (input: {
    readonly effectId: string;
    readonly workerId: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly claimNext: (input: {
    readonly workerId: string;
    readonly excludeRestartContinuations?: boolean;
    readonly maxRunningTitleGenerations?: number;
  }) => Effect.Effect<Option.Option<ExecutionEffect>, EffectOutboxError>;
  readonly nextClaimableAt: (input?: {
    readonly maxRunningTitleGenerations?: number;
  }) => Effect.Effect<Option.Option<DateTime.Utc>, EffectOutboxError>;
  readonly succeed: (input: {
    readonly effectId: string;
    readonly workerId: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly holdUnknown: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly retry: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
    readonly delayMs: number;
    /** The worker failed before invoking the executor. */
    readonly notExecuted?: true;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly fail: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
    readonly outcomeCode?: "failed" | "denied" | "unreadable";
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly pruneSettled: Effect.Effect<number, EffectOutboxError>;
}

export class ExecutionOutbox extends Context.Service<ExecutionOutbox, ExecutionOutboxShape>()(
  "@exodus/server/execution/outbox/EffectOutbox/ExecutionOutbox",
) {}

type EffectRow = {
  readonly effect_id: string;
  readonly command_id: string;
  readonly thread_id: string;
  readonly effect_type: string;
  readonly payload_json: string;
  readonly status: string;
  readonly outcome_code: string | null;
  readonly attempt_count: number;
  readonly available_at: string;
  readonly lease_owner: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
  readonly last_error: string | null;
};

const encodeRequest = Schema.encodeSync(Schema.fromJsonString(ExecutionEffectRequest));
const decodeRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(ExecutionEffectRequest));
const decodeOutcomeCode = Schema.decodeUnknownEffect(Schema.NullOr(EffectOutboxOutcomeCode));

const rowToEffect = Effect.fn("EffectOutbox.rowToEffect")(function* (
  row: EffectRow,
  options?: { readonly allowUnreadableTimestamps?: boolean },
) {
  const allowInvalidTimestamps =
    options?.allowUnreadableTimestamps === true &&
    row.status === "failed" &&
    row.outcome_code === "unreadable";
  if (!allowInvalidTimestamps && Option.isNone(DateTime.make(row.created_at))) {
    return yield* Effect.fail(`Invalid created_at timestamp: ${row.created_at}`);
  }
  if (!allowInvalidTimestamps) {
    const availableAt = DateTime.make(row.available_at);
    if (Option.isNone(availableAt) || DateTime.formatIso(availableAt.value) !== row.available_at) {
      return yield* Effect.fail(`Invalid available_at timestamp: ${row.available_at}`);
    }
  }
  const outcomeCode = yield* decodeOutcomeCode(row.outcome_code);
  // Ignoring an unknown target could widen an interrupt to the entire turn.
  const request = yield* decodeRequest(
    row.payload_json,
    row.effect_type === "provider-turn.interrupt" ? { onExcessProperty: "error" } : undefined,
  );
  if (request.type !== row.effect_type)
    return yield* Effect.fail("Effect type does not match its payload.");
  return {
    id: row.effect_id,
    commandId: CommandId.make(row.command_id),
    threadId: ThreadId.make(row.thread_id),
    request,
    status: row.status as ExecutionEffectStatus,
    outcomeCode,
    attemptCount: row.attempt_count,
    availableAt: row.available_at,
    leaseOwner: row.lease_owner,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    lastError: row.last_error,
  } satisfies ExecutionEffect;
});

export const layer: Layer.Layer<ExecutionOutbox, never, SqlClient.SqlClient> = Layer.effect(
  ExecutionOutbox,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const available = yield* Queue.dropping<void>(64);
    const cancellationSignals = new Map<string, Deferred.Deferred<void>>();
    const settledSignals = new Map<string, Deferred.Deferred<void>>();
    const signalSettled = (effectIds: ReadonlyArray<string>) =>
      Effect.forEach(
        effectIds,
        (effectId) => {
          const signal = settledSignals.get(effectId);
          if (signal === undefined) return Effect.void;
          settledSignals.delete(effectId);
          return Deferred.succeed(signal, undefined);
        },
        { discard: true },
      );
    const notifyAvailable = (count = 1) =>
      Queue.offerAll(
        available,
        Array.from({ length: Math.min(64, Math.max(0, Math.floor(count))) }, () => undefined),
      ).pipe(Effect.asVoid);
    // Enqueue and retry write canonical UTC ISO timestamps. Unreadable schedules are due now.
    const invalidCandidateSchedule = sql`
      strftime('%Y-%m-%dT%H:%M:%fZ', candidate.available_at, '+0 days') IS NOT candidate.available_at
    `;
    // Retry backoff must block later effects so turns cannot race a pending rollback.
    const claimableCandidatePredicate = (
      availableBefore?: string,
      excludeRestartContinuations = false,
      maxRunningTitleGenerations?: number,
    ) =>
      sql`
        ${
          availableBefore === undefined
            ? sql`1 = 1`
            : sql`(candidate.available_at <= ${availableBefore} OR ${invalidCandidateSchedule})`
        }
        AND candidate.status = 'pending'
        AND NOT EXISTS (
          SELECT 1
          FROM exodus_effect_outbox AS active
          WHERE active.thread_id = candidate.thread_id
            AND (
              active.status = 'running'
              OR (
                active.status = 'pending'
                AND active.rowid < candidate.rowid
                AND ${
                  excludeRestartContinuations
                    ? sql`NOT (${restartContinuationPredicate(sql, sql`active.effect_type`, sql`active.payload_json`)})`
                    : sql`1 = 1`
                }
              )
            )
            -- Native command admission has its own lane and must not wait for a provider effect.
            AND (candidate.effect_type = 'thread-title.generate') =
                (active.effect_type = 'thread-title.generate')
            AND (candidate.effect_type IN ${sql.in(RECONCILE_BEFORE_RETRY_EFFECT_TYPES)}) =
                (active.effect_type IN ${sql.in(RECONCILE_BEFORE_RETRY_EFFECT_TYPES)})
        )
        AND ${
          maxRunningTitleGenerations === undefined
            ? sql`1 = 1`
            : sql`(
                candidate.effect_type != 'thread-title.generate'
                OR (
                  SELECT COUNT(*)
                  FROM exodus_effect_outbox AS running_title
                  WHERE running_title.status = 'running'
                    AND running_title.effect_type = 'thread-title.generate'
                ) < ${maxRunningTitleGenerations}
              )`
        }
      `;

    const cancellationSignal = (effectId: string) => {
      const existing = cancellationSignals.get(effectId);
      if (existing !== undefined) return existing;
      const created = Deferred.makeUnsafe<void>();
      cancellationSignals.set(effectId, created);
      return created;
    };

    const decodeRows = (operation: string, rows: ReadonlyArray<EffectRow>) =>
      Effect.forEach(rows, (row) => rowToEffect(row, { allowUnreadableTimestamps: true })).pipe(
        Effect.mapError((cause) => new EffectOutboxError({ operation, cause })),
      );

    // Succeed and fail share identical running-lease settlement bookkeeping.
    const settleClaimedEffect = Effect.fn("EffectOutbox.settleClaimedEffect")(function* (
      effectId: string,
      workerId: string,
      outcome: TerminalEffectOutcome,
    ) {
      const rows = yield* transitionEffectInTx(
        sql,
        sql`effect_id = ${effectId} AND status = 'running' AND lease_owner = ${workerId}`,
        outcome,
      );
      if (rows.length === 1) {
        cancellationSignals.delete(effectId);
        yield* signalSettled([effectId]);
        yield* notifyAvailable();
      }
      return rows.length === 1;
    });

    const service: ExecutionOutboxShape = {
      enqueue: Effect.fn("EffectOutbox.enqueue")(
        function* (effects) {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          yield* Effect.forEach(
            effects,
            (effect) => sql`
              INSERT INTO exodus_effect_outbox (
                effect_id, command_id, thread_id, effect_type, payload_json,
                status, outcome_code, attempt_count, available_at, created_at, updated_at
              ) VALUES (
                ${effect.id}, ${effect.commandId}, ${effect.threadId}, ${effect.request.type},
                ${encodeRequest(effect.request)}, 'pending', NULL, 0,
                ${DateTime.formatIso(effect.availableAt ?? now)}, ${nowIso}, ${nowIso}
              ) ON CONFLICT(effect_id) DO ${
                effect.recoverCompletion &&
                effect.request.type === "provider-runtime.continue" &&
                effect.request.delegatedCompletion !== undefined
                  ? sql`UPDATE SET status = 'pending', outcome_code = NULL, completed_at = NULL,
                    available_at = excluded.available_at, updated_at = excluded.updated_at,
                    lease_owner = NULL, lease_expires_at = NULL
                  WHERE status = 'failed' AND outcome_code = 'failed'
                    AND command_id = excluded.command_id AND thread_id = excluded.thread_id
                    AND effect_type = excluded.effect_type AND payload_json = excluded.payload_json`
                  : sql`NOTHING`
              }
            `,
            { concurrency: 1, discard: true },
          );
          // EventSink owns the corresponding post-commit notification.
        },
        Effect.mapError((cause) => new EffectOutboxError({ operation: "enqueue", cause })),
      ),
      get: (effectId) =>
        sql<EffectRow>`
          SELECT *
          FROM exodus_effect_outbox
          WHERE effect_id = ${effectId}
          LIMIT 1
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap((rows) => {
            const row = rows[0];
            return row === undefined
              ? Effect.succeedNone
              : rowToEffect(row, { allowUnreadableTimestamps: true }).pipe(Effect.asSome);
          }),
          Effect.mapError((cause) => new EffectOutboxError({ operation: "get", effectId, cause })),
        ),
      awaitAvailable: Queue.take(available),
      notifyAvailable,
      listByCommandId: (commandId) =>
        sql<EffectRow>`
          SELECT *
          FROM exodus_effect_outbox
          WHERE command_id = ${commandId}
          ORDER BY created_at ASC, effect_id ASC
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap((rows) => decodeRows("list", rows)),
          Effect.mapError((cause) =>
            isEffectOutboxError(cause)
              ? cause
              : new EffectOutboxError({ operation: "list", cause }),
          ),
        ),
      cancelUnsettled: Effect.fn("EffectOutbox.cancelUnsettled")(
        function* ({ threadId, runId, effectTypes, reason, outcomeCode = "cancelled" }) {
          if (effectTypes.length === 0) return [];
          const rows = yield* transitionEffectInTx(
            sql,
            sql`thread_id = ${threadId} AND status IN ('pending', 'running')
              AND effect_type IN ${sql.in(effectTypes)}
              ${runId === undefined ? sql`` : sql`AND json_valid(payload_json) = 1 AND json_extract(payload_json, '$.runId') = ${runId}`}`,
            { status: "cancelled", outcomeCode, lastError: reason },
          );
          return rows.map(({ effect_id }) => effect_id);
        },
        Effect.mapError((cause) => new EffectOutboxError({ operation: "cancel-unsettled", cause })),
      ),
      signalCancellations: Effect.fn("EffectOutbox.signalCancellations")(function* (effectIds) {
        yield* Effect.forEach(
          effectIds,
          (effectId) => {
            const signal = cancellationSignals.get(effectId);
            return signal === undefined ? Effect.void : Deferred.succeed(signal, undefined);
          },
          { discard: true },
        );
        yield* signalSettled(effectIds);
        if (effectIds.length > 0) yield* notifyAvailable(effectIds.length);
      }),
      awaitCancellation: (effectId) => Deferred.await(cancellationSignal(effectId)),
      clearCancellation: (effectId) =>
        Effect.sync(() => {
          cancellationSignals.delete(effectId);
        }),
      isUnsettled: Effect.fn("EffectOutbox.isUnsettled")(function* (effectId) {
        const effect = yield* service.get(effectId);
        return Option.exists(effect, ({ status }) => status === "pending" || status === "running");
      }),
      awaitSettled: Effect.fn("EffectOutbox.awaitSettled")(function* (effectId) {
        // Registered before the read, so a settle right after it still resolves.
        const signal = settledSignals.get(effectId) ?? Deferred.makeUnsafe<void>();
        settledSignals.set(effectId, signal);
        if (yield* service.isUnsettled(effectId)) {
          return yield* Deferred.await(signal);
        }
        yield* signalSettled([effectId]);
      }),
      reconcileClaim: Effect.fn("EffectOutbox.reconcileClaim")(
        function* (claim) {
          const now = DateTime.formatIso(yield* DateTime.now);
          const settled = yield* sql.withTransaction(
            Effect.gen(function* () {
              const native = yield* reconcileNativeEffectsInTx(sql, now, claim);
              if (native.settled.length > 0) return native.settled;
              // Execution has ended. Release only our Room lease into quarantine so
              // the Room reconciler can inspect its fence without replaying the send.
              const held = yield* transitionEffectInTx(
                sql,
                sql`effect_id = ${claim.effectId} AND status = 'running'
                AND lease_owner = ${claim.workerId}
                AND effect_type IN ${sql.in(RECONCILE_BEFORE_RETRY_EFFECT_TYPES)}`,
                {
                  status: "cancelled",
                  outcomeCode: "unknown_native_effect",
                  lastError: "Native effect requires domain reconciliation after online execution.",
                },
                { at: now },
              );
              return held.map(({ effect_id }) => effect_id);
            }),
          );
          yield* service.signalCancellations(settled);
          // Room evidence and finality remain owned by its domain reconciler.
          return settled.length === 1;
        },
        Effect.mapError((cause) => new EffectOutboxError({ operation: "reconcile-claim", cause })),
      ),
      reconcileAfterProcessLoss: Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const { settled, requeued, cancelled } = yield* reconcileEffectsAfterProcessLoss(sql, now, {
          processBound: PROCESS_BOUND_EFFECT_TYPES,
          replaySafe: REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS,
        });
        yield* service.signalCancellations(settled);
        if (requeued > 0) yield* notifyAvailable(requeued);
        return { requeued, cancelled };
      }).pipe(
        Effect.mapError(
          (cause) => new EffectOutboxError({ operation: "reconcile-process-loss", cause }),
        ),
      ),
      // The worker polls for the next effect even when there is no work to claim.
      claimNext: Effect.fnUntraced(
        function* ({ workerId, excludeRestartContinuations = false, maxRunningTitleGenerations }) {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          // Idle claims return empty; tracing their full SQL on every poll overwhelms useful traces.
          const claimStatement = sql<EffectRow>`
            UPDATE exodus_effect_outbox
            SET
              status = 'running',
              outcome_code = NULL,
              attempt_count = attempt_count + 1,
              lease_owner = ${workerId},
              updated_at = ${nowIso},
              last_error = NULL
            WHERE effect_id = (
              SELECT candidate.effect_id
              FROM exodus_effect_outbox AS candidate
              WHERE ${claimableCandidatePredicate(
                nowIso,
                excludeRestartContinuations,
                maxRunningTitleGenerations,
              )}
                AND ${excludeRestartContinuations ? sql`NOT (${restartContinuationPredicate(sql, sql`candidate.effect_type`, sql`candidate.payload_json`)})` : sql`1 = 1`}
              ORDER BY candidate.available_at ASC, candidate.created_at ASC, candidate.effect_id ASC
              LIMIT 1
            )
            RETURNING *
          `;
          while (true) {
            const rows = yield* claimStatement.pipe(Effect.withTracerEnabled(false));
            const row = rows[0];
            if (row === undefined) return Option.none();
            const decoded = yield* Effect.result(rowToEffect(row));
            if (Result.isSuccess(decoded)) {
              cancellationSignals.set(row.effect_id, Deferred.makeUnsafe<void>());
              return Option.some(decoded.success);
            }
            // Left running, an unreadable row would block every later effect on its thread.
            yield* Effect.logWarning("Failing an orchestration effect this build cannot decode", {
              effectId: row.effect_id,
              effectType: row.effect_type,
              cause: decoded.failure,
            });
            yield* service.fail({
              effectId: row.effect_id,
              workerId,
              error: `This server build cannot decode the ${row.effect_type} effect.`,
              outcomeCode: "unreadable",
            });
          }
        },
        Effect.mapError((cause) =>
          isEffectOutboxError(cause) ? cause : new EffectOutboxError({ operation: "claim", cause }),
        ),
      ),
      nextClaimableAt: Effect.fnUntraced(
        function* ({
          maxRunningTitleGenerations,
        }: { readonly maxRunningTitleGenerations?: number } = {}) {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly available_at: string | null }>`
            SELECT MIN(CASE WHEN ${invalidCandidateSchedule} THEN ${nowIso}
                            ELSE candidate.available_at END) AS available_at
            FROM exodus_effect_outbox AS candidate
            WHERE ${claimableCandidatePredicate(undefined, false, maxRunningTitleGenerations)}
          `.pipe(NodeSqliteClient.readOnly, Effect.withTracerEnabled(false));
          const availableAt = rows[0]?.available_at;
          if (availableAt === undefined || availableAt === null) return Option.none();
          const parsed = DateTime.make(availableAt);
          if (Option.isNone(parsed)) {
            return yield* new EffectOutboxError({
              operation: "next-claimable",
              cause: `Invalid available_at timestamp: ${availableAt}`,
            });
          }
          return parsed;
        },
        Effect.mapError((cause) =>
          isEffectOutboxError(cause)
            ? cause
            : new EffectOutboxError({ operation: "next-claimable", cause }),
        ),
      ),
      holdUnknown: Effect.fn("EffectOutbox.holdUnknown")(
        function* ({ effectId, workerId, error }) {
          return yield* settleClaimedEffect(effectId, workerId, {
            status: "cancelled",
            outcomeCode: "unknown_native_effect",
            lastError: error,
          });
        },
        Effect.mapError((cause) => new EffectOutboxError({ operation: "hold-unknown", cause })),
      ),
      succeed: Effect.fn("EffectOutbox.succeed")(
        function* ({ effectId, workerId }) {
          return yield* settleClaimedEffect(effectId, workerId, {
            status: "succeeded",
            outcomeCode: "succeeded",
            lastError: null,
          });
        },
        (effect, { effectId }) =>
          effect.pipe(
            Effect.mapError(
              (cause) => new EffectOutboxError({ operation: "succeed", effectId, cause }),
            ),
          ),
      ),
      retry: Effect.fn("EffectOutbox.retry")(
        function* ({ effectId, workerId, error, delayMs, notExecuted }) {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          const availableAt = DateTime.formatIso(
            DateTime.add(now, { milliseconds: Math.max(0, delayMs) }),
          );
          const rows = yield* transitionEffectInTx(
            sql,
            sql`effect_id = ${effectId} AND status = 'running' AND lease_owner = ${workerId}
              AND (${notExecuted === true} OR effect_type NOT IN ${sql.in(RECONCILE_BEFORE_RETRY_EFFECT_TYPES)})`,
            { status: "pending", availableAt, lastError: error },
            { at: nowIso },
          );
          if (rows.length === 1) {
            cancellationSignals.delete(effectId);
            yield* notifyAvailable();
          }
          return rows.length === 1;
        },
        (effect, { effectId }) =>
          effect.pipe(
            Effect.mapError(
              (cause) => new EffectOutboxError({ operation: "retry", effectId, cause }),
            ),
          ),
      ),
      fail: Effect.fn("EffectOutbox.fail")(
        function* ({ effectId, workerId, error, outcomeCode = "failed" }) {
          return yield* settleClaimedEffect(effectId, workerId, {
            status: "failed",
            outcomeCode: outcomeCode,
            lastError: error,
          });
        },
        (effect, { effectId }) =>
          effect.pipe(
            Effect.mapError(
              (cause) => new EffectOutboxError({ operation: "fail", effectId, cause }),
            ),
          ),
      ),
      pruneSettled: Effect.gen(function* () {
        const cutoff = DateTime.formatIso(
          DateTime.subtractDuration(yield* DateTime.now, SETTLED_EFFECT_RETENTION),
        );
        // Live continuations retain their preceding intent's cumulative crash budget.
        // Separate batch statements release the write lock between batches.
        const deleteBatch = sql<{ readonly effect_id: string }>`
          DELETE FROM exodus_effect_outbox
          WHERE rowid IN (
            SELECT rowid
            FROM exodus_effect_outbox
            WHERE status IN ('succeeded', 'cancelled')
              AND completed_at < ${cutoff}
              AND outcome_code IS NOT 'unknown_native_effect'
              AND NOT (
                (${restartContinuationPredicate(sql, sql`effect_type`, sql`payload_json`)})
                AND EXISTS (
                  SELECT 1 FROM exodus_runs AS recovery_run
                  WHERE recovery_run.thread_id = exodus_effect_outbox.thread_id
                    AND recovery_run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                    AND CASE WHEN json_valid(recovery_run.payload_json)
                      THEN json_extract(recovery_run.payload_json, '$.restartContinuationOfRunId') END =
                      CASE WHEN json_valid(exodus_effect_outbox.payload_json)
                        THEN json_extract(exodus_effect_outbox.payload_json, '$.sourceRunId') END
                )
              )
            LIMIT ${PRUNE_BATCH_SIZE}
          )
          RETURNING effect_id
        `;
        let pruned = 0;
        while (true) {
          const deleted = (yield* deleteBatch).length;
          pruned += deleted;
          if (deleted < PRUNE_BATCH_SIZE) return pruned;
          yield* Effect.yieldNow;
        }
      }).pipe(
        Effect.mapError((cause) => new EffectOutboxError({ operation: "prune-settled", cause })),
      ),
    };

    yield* registerInterval({
      name: "effect-outbox-prune",
      intervalMs: HOUR_MS,
      run: service.pruneSettled.pipe(
        Effect.asVoid,
        Effect.catch((cause) => Effect.logWarning("Failed to prune settled effects", { cause })),
      ),
    });

    return service;
  }),
);
