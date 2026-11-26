import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EffectOutboxOutcomeCode,
  MessageId,
  ModelSelection,
  NodeId,
  ProviderSessionId,
  RunAttemptId,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts";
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
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { forkParked } from "../../host/startup/serverActivation.ts";
import {
  reconcileEffectsAfterProcessLoss,
  unknownNativeEffectReason,
} from "../../exodus/recovery/nativeEffectRecovery.ts";
import { blockedUnknownEffectReason } from "../../exodus/recovery/startupBarriers.ts";
import {
  ExodusDispatchEffect,
  ExodusWorkerAnswerEffect,
} from "../../exodus/effects/DispatchEffect.ts";

export const OrchestrationEffectRequestV2 = Schema.Union([
  ExodusDispatchEffect,
  ExodusWorkerAnswerEffect,
  Schema.Struct({
    type: Schema.Literal("provider-runtime.continue"),
    sourceRunId: RunId,
    processLossCount: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    /** Set when the provider process exited under a live server; absent means a server restart. */
    cause: Schema.optional(Schema.Literal("provider_exit")),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.detach"),
    providerSessionId: ProviderSessionId,
    detail: Schema.optional(Schema.String),
    revokeMcpCredential: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.apply-model-selection"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    modelSelection: ModelSelection,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.apply-thread-title"),
    title: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.start"),
    runId: RunId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.interrupt"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    subagent: Schema.optional(Schema.Struct({ id: NodeId, nativeTaskId: Schema.String })),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.steer"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    messageId: MessageId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.restart"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    interruptedAttemptId: RunAttemptId,
    runId: RunId,
    sessionTransition: Schema.optional(
      Schema.Union([
        Schema.Struct({
          type: Schema.Literal("replace"),
          replacementProviderSessionId: ProviderSessionId,
        }),
        Schema.Struct({ type: Schema.Literal("detach") }),
      ]),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("runtime-request.respond"),
    providerSessionId: ProviderSessionId,
    requestId: RuntimeRequestId,
    decision: Schema.optional(ProviderApprovalDecision),
    feedback: Schema.optional(Schema.String),
    answers: Schema.optional(ProviderUserInputAnswers),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-thread.rollback"),
    restoreFiles: Schema.optional(Schema.Boolean),
    providerThreadId: ProviderThreadId,
    checkpointId: CheckpointId,
    scopeId: CheckpointScopeId,
  }),
  Schema.Struct({
    type: Schema.Literal("checkpoint.capture"),
    runId: RunId,
    scopeId: CheckpointScopeId,
  }),
  Schema.Struct({
    type: Schema.Literal("scheduled-tasks.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("terminal.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("preview.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("attachment.cleanup"),
    attachmentIds: Schema.Array(Schema.String),
    skipReferenced: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("thread-title.generate"),
    kind: Schema.Union([
      Schema.Struct({ type: Schema.Literal("initial"), messageId: MessageId }),
      Schema.Struct({ type: Schema.Literal("regenerate") }),
    ]),
  }),
  Schema.Struct({
    type: Schema.Literal("delegated-tasks.stop"),
    reason: Schema.optional(Schema.String),
  }),
]);
export type OrchestrationEffectRequestV2 = typeof OrchestrationEffectRequestV2.Type;

export type EffectRecoveryClass = "replay_safe" | "reconcile_before_retry" | "process_bound";

export const EFFECT_RECOVERY_CLASS = {
  "exodus.native.dispatch": "reconcile_before_retry",
  "exodus.worker.answer": "reconcile_before_retry",
  "provider-runtime.continue": "replay_safe",
  "provider-session.detach": "replay_safe",
  "provider-session.apply-model-selection": "process_bound",
  "provider-session.apply-thread-title": "process_bound",
  "provider-turn.start": "process_bound",
  "provider-turn.interrupt": "process_bound",
  "provider-turn.steer": "process_bound",
  "provider-turn.restart": "process_bound",
  "runtime-request.respond": "process_bound",
  "provider-thread.rollback": "replay_safe",
  "checkpoint.capture": "replay_safe",
  "scheduled-tasks.cleanup": "replay_safe",
  "terminal.cleanup": "replay_safe",
  "preview.cleanup": "replay_safe",
  "attachment.cleanup": "replay_safe",
  "thread-title.generate": "replay_safe",
  "delegated-tasks.stop": "replay_safe",
} as const satisfies Record<OrchestrationEffectRequestV2["type"], EffectRecoveryClass>;

const effectTypesForRecoveryClass = <C extends EffectRecoveryClass>(recoveryClass: C) =>
  (
    Object.entries(EFFECT_RECOVERY_CLASS) as ReadonlyArray<
      readonly [OrchestrationEffectRequestV2["type"], EffectRecoveryClass]
    >
  )
    .filter(([, entryClass]) => entryClass === recoveryClass)
    .map(([effectType]) => effectType);

export const REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS = effectTypesForRecoveryClass("replay_safe");
export const RECONCILE_BEFORE_RETRY_EFFECT_TYPES = effectTypesForRecoveryClass(
  "reconcile_before_retry",
);
export const PROCESS_BOUND_EFFECT_TYPES = effectTypesForRecoveryClass("process_bound");

export const OrchestrationEffectStatusV2 = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type OrchestrationEffectStatusV2 = typeof OrchestrationEffectStatusV2.Type;

/** Receipts deduplicate retries, and restart re-enqueues need far less than a week. Retain failed rows to keep deleted-thread worktrees. */
export const SETTLED_EFFECT_RETENTION = Duration.days(7);
const PRUNE_BATCH_SIZE = 500;

export interface OrchestrationEffectV2 {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: OrchestrationEffectRequestV2;
  readonly status: OrchestrationEffectStatusV2;
  readonly outcomeCode: EffectOutboxOutcomeCode | null;
  readonly attemptCount: number;
  readonly availableAt: string;
  readonly leaseOwner: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly lastError: string | null;
}

export interface PendingOrchestrationEffectV2 {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: OrchestrationEffectRequestV2;
  readonly availableAt?: DateTime.Utc;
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

export interface EffectOutboxV2Shape {
  readonly awaitAvailable: Effect.Effect<void>;
  readonly notifyAvailable: (count?: number) => Effect.Effect<void>;
  /** Persist rows only. Notify workers after the surrounding transaction commits. */
  readonly enqueue: (
    effects: ReadonlyArray<PendingOrchestrationEffectV2>,
  ) => Effect.Effect<void, EffectOutboxError>;
  readonly get: (
    effectId: string,
  ) => Effect.Effect<Option.Option<OrchestrationEffectV2>, EffectOutboxError>;
  readonly listByCommandId: (
    commandId: CommandId,
  ) => Effect.Effect<ReadonlyArray<OrchestrationEffectV2>, EffectOutboxError>;
  readonly cancelUnsettled: (input: {
    readonly runId?: RunId;
    readonly threadId: ThreadId;
    readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
    readonly reason: string;
    readonly outcomeCode?: "cancelled" | "denied" | "unknown_native_effect";
  }) => Effect.Effect<ReadonlyArray<string>, EffectOutboxError>;
  readonly signalCancellations: (effectIds: ReadonlyArray<string>) => Effect.Effect<void>;
  readonly awaitCancellation: (effectId: string) => Effect.Effect<void>;
  readonly clearCancellation: (effectId: string) => Effect.Effect<void>;
  /** Resolves once the effect is neither pending nor running, or right away when it does not exist. */
  readonly awaitSettled: (effectId: string) => Effect.Effect<void, EffectOutboxError>;
  readonly reconcileAfterProcessLoss: Effect.Effect<
    { readonly requeued: number; readonly cancelled: number },
    EffectOutboxError
  >;
  readonly claimNext: (input: {
    readonly workerId: string;
    readonly excludeRestartContinuations?: boolean;
    readonly maxRunningTitleGenerations?: number;
  }) => Effect.Effect<Option.Option<OrchestrationEffectV2>, EffectOutboxError>;
  readonly nextClaimableAt: (input?: {
    readonly maxRunningTitleGenerations?: number;
  }) => Effect.Effect<Option.Option<DateTime.Utc>, EffectOutboxError>;
  readonly succeed: (input: {
    readonly effectId: string;
    readonly workerId: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly retry: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
    readonly delayMs: number;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly fail: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
    readonly outcomeCode?: "failed" | "denied" | "unreadable";
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly pruneSettled: Effect.Effect<number, EffectOutboxError>;
}

export class EffectOutboxV2 extends Context.Service<EffectOutboxV2, EffectOutboxV2Shape>()(
  "@exodus/server/orchestration-v2/journal/EffectOutbox/EffectOutboxV2",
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

const encodeRequest = Schema.encodeSync(Schema.fromJsonString(OrchestrationEffectRequestV2));
const decodeRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationEffectRequestV2),
);
const decodeOutcomeCode = Schema.decodeUnknownEffect(Schema.NullOr(EffectOutboxOutcomeCode));

const rowToEffect = Effect.fn("EffectOutbox.rowToEffect")(function* (row: EffectRow) {
  if (Option.isNone(DateTime.make(row.created_at))) {
    return yield* Effect.fail(`Invalid created_at timestamp: ${row.created_at}`);
  }
  if (Option.isNone(DateTime.make(row.available_at))) {
    return yield* Effect.fail(`Invalid available_at timestamp: ${row.available_at}`);
  }
  const outcomeCode = yield* decodeOutcomeCode(row.outcome_code);
  const request = yield* decodeRequest(row.payload_json);
  return {
    id: row.effect_id,
    commandId: CommandId.make(row.command_id),
    threadId: ThreadId.make(row.thread_id),
    request,
    status: row.status as OrchestrationEffectStatusV2,
    outcomeCode,
    attemptCount: row.attempt_count,
    availableAt: row.available_at,
    leaseOwner: row.lease_owner,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    lastError: row.last_error,
  } satisfies OrchestrationEffectV2;
});

export const layer: Layer.Layer<EffectOutboxV2, never, SqlClient.SqlClient> = Layer.effect(
  EffectOutboxV2,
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
            : sql`candidate.available_at <= ${availableBefore}`
        }
        AND candidate.status = 'pending'
        AND NOT EXISTS (
          SELECT 1
          FROM orchestration_v2_effect_outbox AS active
          WHERE active.thread_id = candidate.thread_id
            AND (
              active.status = 'running'
              OR (
                active.status = 'pending'
                AND active.rowid < candidate.rowid
                AND ${
                  excludeRestartContinuations
                    ? sql`active.effect_type != 'provider-runtime.continue'`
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
                  FROM orchestration_v2_effect_outbox AS running_title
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
      Effect.forEach(rows, rowToEffect).pipe(
        Effect.mapError((cause) => new EffectOutboxError({ operation, cause })),
      );

    // Succeed and fail share identical running-lease settlement bookkeeping.
    const settleClaimedEffect = Effect.fn("EffectOutbox.settleClaimedEffect")(function* ({
      effectId,
      workerId,
      status,
      outcomeCode,
      lastError,
      nowIso,
    }: {
      readonly effectId: string;
      readonly workerId: string;
      readonly status: "succeeded" | "failed";
      readonly outcomeCode: "succeeded" | "failed" | "denied" | "unreadable";
      readonly lastError: string | null;
      readonly nowIso: string;
    }) {
      const rows = yield* sql<{ readonly effect_id: string }>`
        UPDATE orchestration_v2_effect_outbox
        SET status = ${status}, outcome_code = ${outcomeCode}, lease_owner = NULL,
            completed_at = ${nowIso}, updated_at = ${nowIso}, last_error = ${lastError}
        WHERE effect_id = ${effectId} AND status = 'running' AND lease_owner = ${workerId}
        RETURNING effect_id
      `;
      if (rows.length === 1) {
        cancellationSignals.delete(effectId);
        yield* signalSettled([effectId]);
        yield* notifyAvailable();
      }
      return rows.length === 1;
    });

    const service: EffectOutboxV2Shape = {
      enqueue: Effect.fn("EffectOutbox.enqueue")(
        function* (effects) {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          yield* Effect.forEach(
            effects,
            (effect) => sql`
              INSERT INTO orchestration_v2_effect_outbox (
                effect_id, command_id, thread_id, effect_type, payload_json,
                status, outcome_code, attempt_count, available_at, created_at, updated_at
              ) VALUES (
                ${effect.id}, ${effect.commandId}, ${effect.threadId}, ${effect.request.type},
                ${encodeRequest(effect.request)}, 'pending', NULL, 0,
                ${DateTime.formatIso(effect.availableAt ?? now)}, ${nowIso}, ${nowIso}
              ) ON CONFLICT(effect_id) DO NOTHING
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
          FROM orchestration_v2_effect_outbox
          WHERE effect_id = ${effectId}
          LIMIT 1
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap((rows) => {
            const row = rows[0];
            return row === undefined ? Effect.succeedNone : rowToEffect(row).pipe(Effect.asSome);
          }),
          Effect.mapError((cause) => new EffectOutboxError({ operation: "get", effectId, cause })),
        ),
      awaitAvailable: Queue.take(available),
      notifyAvailable,
      listByCommandId: (commandId) =>
        sql<EffectRow>`
          SELECT *
          FROM orchestration_v2_effect_outbox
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
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'cancelled',
              outcome_code = ${outcomeCode},
              lease_owner = NULL,
              completed_at = ${now},
              updated_at = ${now},
              last_error = ${reason}
            WHERE thread_id = ${threadId}
              AND status IN ('pending', 'running')
              AND effect_type IN ${sql.in(effectTypes)}
              ${runId === undefined ? sql`` : sql`AND json_extract(payload_json, '$.runId') = ${runId}`}
            RETURNING effect_id
          `;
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
      awaitSettled: Effect.fn("EffectOutbox.awaitSettled")(function* (effectId) {
        // Registered before the read, so a settle right after it still resolves.
        const signal = settledSignals.get(effectId) ?? Deferred.makeUnsafe<void>();
        settledSignals.set(effectId, signal);
        const effect = yield* service.get(effectId);
        if (Option.exists(effect, ({ status }) => status === "pending" || status === "running")) {
          return yield* Deferred.await(signal);
        }
        yield* signalSettled([effectId]);
      }),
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
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'running',
              outcome_code = NULL,
              attempt_count = attempt_count + 1,
              lease_owner = ${workerId},
              updated_at = ${nowIso},
              last_error = NULL
            WHERE effect_id = (
              SELECT candidate.effect_id
              FROM orchestration_v2_effect_outbox AS candidate
              WHERE ${claimableCandidatePredicate(
                nowIso,
                excludeRestartContinuations,
                maxRunningTitleGenerations,
              )}
                AND ${excludeRestartContinuations ? sql`candidate.effect_type != 'provider-runtime.continue'` : sql`1 = 1`}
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
          const rows = yield* sql<{ readonly available_at: string | null }>`
            SELECT MIN(candidate.available_at) AS available_at
            FROM orchestration_v2_effect_outbox AS candidate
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
      succeed: Effect.fn("EffectOutbox.succeed")(
        function* ({ effectId, workerId }) {
          return yield* settleClaimedEffect({
            effectId,
            workerId,
            status: "succeeded",
            outcomeCode: "succeeded",
            lastError: null,
            nowIso: DateTime.formatIso(yield* DateTime.now),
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
        function* ({ effectId, workerId, error, delayMs }) {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          const availableAt = DateTime.formatIso(
            DateTime.add(now, { milliseconds: Math.max(0, delayMs) }),
          );
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET status = 'pending', outcome_code = NULL, available_at = ${availableAt},
                lease_owner = NULL, updated_at = ${nowIso}, last_error = ${error}
            WHERE effect_id = ${effectId} AND status = 'running' AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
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
          return yield* settleClaimedEffect({
            effectId,
            workerId,
            status: "failed",
            outcomeCode,
            lastError: error,
            nowIso: DateTime.formatIso(yield* DateTime.now),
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
          DELETE FROM orchestration_v2_effect_outbox
          WHERE rowid IN (
            SELECT rowid
            FROM orchestration_v2_effect_outbox
            WHERE status IN ('succeeded', 'cancelled')
              AND completed_at < ${cutoff}
              AND outcome_code IS NOT 'unknown_native_effect'
              AND last_error IS NOT ${unknownNativeEffectReason}
              AND last_error IS NOT ${blockedUnknownEffectReason}
              AND NOT (
                effect_type = 'provider-runtime.continue'
                AND EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_runs AS recovery_run
                  WHERE recovery_run.thread_id = orchestration_v2_effect_outbox.thread_id
                    AND recovery_run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                    AND json_extract(recovery_run.payload_json, '$.restartContinuationOfRunId') =
                      json_extract(orchestration_v2_effect_outbox.payload_json, '$.sourceRunId')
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

    return service;
  }),
);

export const layerPruneWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const outbox = yield* EffectOutboxV2;
    yield* forkParked(
      outbox.pruneSettled.pipe(
        Effect.catch((cause) => Effect.logWarning("Failed to prune settled effects", { cause })),
        Effect.repeat(Schedule.spaced(Duration.hours(1))),
      ),
    );
  }),
);
