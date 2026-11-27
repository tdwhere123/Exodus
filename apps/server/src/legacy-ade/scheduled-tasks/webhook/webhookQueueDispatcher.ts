import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@exodus/contracts/content";
import type {
  ScheduledTask,
  ScheduledTaskError,
  ScheduledTaskWebhookDeliveryId,
  ScheduledTaskWebhookDeliveryOutcome,
} from "@exodus/contracts/legacy-ade";
import type { ScheduledTaskId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import type * as DueHint from "../../../platform/clock/DueHint.ts";
import * as Metrics from "../../../platform/observability/Metrics.ts";
import { taskError } from "../schedule/scheduledTaskExecutionGuards.ts";
import type { WebhookDeliverySkipped } from "../schedule/scheduledTaskRunner.ts";
import { localNow } from "../schedule/scheduledTaskStore.ts";
import {
  acceptImmediateWebhookDedupe,
  addImmediateWebhookQueueEntry,
  dedupeError,
  deleteImmediatePendingInTx,
  type emptyImmediateWebhookQueueState,
  enqueueImmediateWebhookPending,
  type makeWebhookRateState,
  preparePendingWebhookEntry,
  releaseFailedWebhookDeliveryInTx,
  removeImmediateWebhookQueueEntry,
} from "./webhookDedupe.ts";
import { type makeWebhookDeliveryLog, PROMPT_TOO_LONG } from "./webhookDeliveryLog.ts";
import { renderWebhookPrompt, type WebhookRequest } from "./webhookTemplate.ts";

export interface ImmediateWebhookDispatchInput {
  readonly task: ScheduledTask;
  readonly request: WebhookRequest;
  readonly deliveryId: ScheduledTaskWebhookDeliveryId;
  readonly nowMs: number;
  readonly signatureVerified: boolean;
  readonly queueKey: string;
  readonly reserve: Effect.Effect<void, "first_rejected" | "rejected">;
  readonly checkCapacity: Effect.Effect<void, "queue_full" | ScheduledTaskError>;
  readonly admit: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<
    A | { readonly outcome: "queue_full" | "rate_limited"; readonly log: boolean },
    ScheduledTaskError
  >;
  readonly claimRelayInTx: Effect.Effect<"claimed" | "duplicate" | "none", ScheduledTaskError>;
  readonly releaseRelayInTx: Effect.Effect<void, ScheduledTaskError>;
  readonly releaseReplay: (deliveryId: string) => Effect.Effect<void, ScheduledTaskError>;
  readonly log: (
    outcome: ScheduledTaskWebhookDeliveryOutcome,
    details?: {
      readonly signatureVerified?: boolean;
      readonly missing?: ReadonlyArray<string>;
      readonly renderedPrompt?: string;
      readonly error?: string;
    },
  ) => Effect.Effect<void, ScheduledTaskError>;
  readonly observe: (
    outcome: "accepted" | "duplicate" | "prompt_too_long" | "rate_limited" | "queue_full",
  ) => Effect.Effect<void>;
}

export interface WebhookQueueDispatcherDependencies {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly serviceScope: Scope.Scope;
  readonly pendingInFlight: Ref.Ref<ReadonlySet<ScheduledTaskId>>;
  readonly immediateQueue: Ref.Ref<typeof emptyImmediateWebhookQueueState>;
  readonly pendingWebhooks: ReturnType<typeof DueHint.make>;
  readonly findTask: (id: ScheduledTaskId) => Effect.Effect<ScheduledTask | null, ScheduledTaskError>;
  readonly rateState: Effect.Success<typeof makeWebhookRateState>;
  readonly deliveryLog: Pick<
    ReturnType<typeof makeWebhookDeliveryLog>,
    "markDeliveryFailed" | "markDeliveryRendered"
  >;
  readonly runTask: (
    task: ScheduledTask,
    trigger: "scheduled" | "manual" | "webhook",
    webhook?: {
      readonly deliveryId: string;
      readonly prompt: string;
      readonly dispatched: Ref.Ref<boolean>;
    },
  ) => Effect.Effect<
    { readonly task: ScheduledTask; readonly threadId: ThreadId | null; readonly dispatchFailed: boolean },
    ScheduledTaskError | WebhookDeliverySkipped
  >;
}

export function makeWebhookQueueDispatcher(deps: WebhookQueueDispatcherDependencies) {
  const {
    sql,
    random,
    serviceScope,
    pendingInFlight,
    immediateQueue,
    pendingWebhooks,
    findTask,
    rateState: { webhookPermit, takeDedupeLogSlot },
    deliveryLog: { markDeliveryFailed, markDeliveryRendered },
    runTask,
  } = deps;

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

  const dispatchImmediate = Effect.fnUntraced(function* (input: ImmediateWebhookDispatchInput) {
    const {
      task,
      request,
      deliveryId,
      nowMs,
      signatureVerified,
      queueKey,
      reserve,
      checkCapacity,
      admit,
      claimRelayInTx,
      releaseRelayInTx,
      releaseReplay,
      log,
      observe,
    } = input;
    const frameId = yield* random.randomBytes(6).pipe(
      Effect.map((bytes) => Buffer.from(bytes).toString("hex")),
      Effect.mapError((cause) => taskError("Could not generate frame id.", { cause })),
    );
    const rendered = renderWebhookPrompt(task.prompt, request, frameId);
    // Providers trim the prompt before checking, so whitespace around it is free.
    if (rendered.prompt.trim().length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
      yield* log("dispatch_failed", {
        signatureVerified,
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
          if (yield* takeDedupeLogSlot(task.id, nowMs)) {
            yield* log("duplicate", { signatureVerified });
          }
          return "duplicate" as const;
        }
        yield* enqueueImmediateWebhookPending(task, request, deliveryId, nowMs).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        );
        yield* log("accepted", {
          signatureVerified,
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
      return { _tag: "accepted" as const, deliveryId, outcome: "duplicate" as const };
    }
    yield* observe("accepted");
    const permit: Semaphore.Semaphore = yield* webhookPermit(task.id);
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

  return { dispatchImmediate, dispatchPending };
}
