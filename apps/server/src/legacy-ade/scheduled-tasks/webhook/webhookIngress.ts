import {
  ScheduledTaskError,
  ScheduledTaskWebhookDeliveryId,
  type ScheduledTask,
  type ScheduledTaskWebhookDeliveryOutcome,
} from "@exodus/contracts/legacy-ade";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import type * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import type { readScheduledTaskObservation } from "../../../automation/delivery/scheduledTaskObservation.ts";
import {
  drainCommittedWebhookObservations,
  ingestFirstClassWebhook,
  recordScheduledWebhookInTx,
} from "../../../automation/delivery/webhookObservation.ts";
import type * as DueHint from "../../../platform/clock/DueHint.ts";
import * as Metrics from "../../../platform/observability/Metrics.ts";
import { taskError } from "../schedule/scheduledTaskExecutionGuards.ts";
import {
  decodeRow,
  decodeTaskId,
  iso,
  localNow,
  type makeScheduledTaskStore,
} from "../schedule/scheduledTaskStore.ts";
import {
  WEBHOOK_RATE_LIMIT_PER_MINUTE,
  acceptWebhookDedupe,
  claimRelayDeliveryInTx,
  countQueuedPendingWebhooks,
  dedupeError,
  type emptyImmediateWebhookQueueState,
  type makeWebhookRateState,
  releaseRelayDeliveryInTx,
  releaseWebhookReplay,
} from "./webhookDedupe.ts";
import type { makeWebhookDeliveryLog } from "./webhookDeliveryLog.ts";
import { describeFailedWebhookFilter, findFailedWebhookFilter } from "./webhookFilter.ts";
import type { ImmediateWebhookDispatchInput } from "./webhookQueueDispatcher.ts";
import type { WebhookRequest } from "./webhookTemplate.ts";
import { constantTimeEquals, verifyWebhookSignature } from "./webhookVerification.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);
const WEBHOOK_MAX_QUEUED_PER_TASK = 20;

export interface WebhookTriggerRequest extends WebhookRequest {
  readonly hookId: string;
  readonly token: string;
  readonly body: Uint8Array;
  readonly relayDeliveryId?: string;
  readonly receivedAt?: string;
}

export type WebhookDeliveryOutcome =
  | "accepted"
  | "duplicate"
  | "coalesced"
  | "prompt_too_long"
  | "queue_full"
  | "rate_limited"
  | "disabled"
  | "rejected_signature"
  | "expired"
  | "filtered"
  | "not_found"
  | "error";

export type WebhookTriggerResult =
  | {
      readonly _tag: "accepted";
      readonly deliveryId: ScheduledTaskWebhookDeliveryId;
      readonly outcome: "accepted" | "duplicate" | "coalesced" | "prompt_too_long" | "filtered";
    }
  | { readonly _tag: "not_found" }
  | { readonly _tag: "rejected_signature" }
  | { readonly _tag: "disabled" }
  | {
      readonly _tag: "rate_limited";
      readonly outcome: "rate_limited" | "queue_full";
    }
  | { readonly _tag: "expired" };

export interface WebhookIngressDependencies {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly digest: Context.Service.Shape<typeof Digest.Digest>;
  readonly mac: Context.Service.Shape<typeof Mac.Mac>;
  readonly startupTime: DateTime.Zoned;
  readonly startedAt: string;
  readonly provideObservation: <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient | SourceAuthorization.SourceAuthorization>,
  ) => Effect.Effect<A, E>;
  readonly readObservation: (
    task: Pick<ScheduledTask, "id" | "createdAt">,
  ) => Effect.Effect<
    Effect.Success<ReturnType<typeof readScheduledTaskObservation>>,
    ScheduledTaskError
  >;
  readonly store: ReturnType<typeof makeScheduledTaskStore>;
  readonly deliveryLog: Pick<
    ReturnType<typeof makeWebhookDeliveryLog>,
    "recordDelivery" | "replaceDeliveryRequest"
  >;
  readonly rateState: Effect.Success<typeof makeWebhookRateState>;
  readonly pendingWebhooks: ReturnType<typeof DueHint.make>;
  readonly immediateQueue: Ref.Ref<typeof emptyImmediateWebhookQueueState>;
  readonly dispatchImmediate: (
    input: ImmediateWebhookDispatchInput,
  ) => Effect.Effect<WebhookTriggerResult, ScheduledTaskError>;
}

export function makeWebhookIngress(deps: WebhookIngressDependencies) {
  const {
    sql,
    random,
    digest,
    mac,
    startupTime,
    startedAt,
    provideObservation,
    readObservation,
    store: { getRows },
    deliveryLog: { recordDelivery, replaceDeliveryRequest },
    rateState: {
      webhookRateWindows,
      webhookRejectedRateWindows,
      takeRateSlot,
      refundRejectedRateSlot,
      takeDedupeLogSlot,
      takeFilteredLogSlot,
    },
    pendingWebhooks,
    immediateQueue,
    dispatchImmediate,
  } = deps;

  const webhookCrypto = Layer.merge(
    Layer.succeed(Digest.Digest, digest),
    Layer.succeed(SecureRandom.SecureRandom, random),
  );

  const releaseReplay = (deliveryId: string) =>
    releaseWebhookReplay(deliveryId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(dedupeError),
    );

  // Delivery attributes belong to the enclosing triggerWebhook span.
  const observeDelivery = Effect.fnUntraced(function* (
    request: WebhookTriggerRequest,
    outcome: WebhookDeliveryOutcome,
    receivedAt: DateTime.DateTime | undefined,
    now: DateTime.DateTime | undefined,
  ) {
    const source = request.relayDeliveryId === undefined ? "direct" : "relay";
    yield* Effect.annotateCurrentSpan({
      "scheduled_task.webhook.outcome": outcome,
      "scheduled_task.webhook.source": source,
    });
    yield* Metrics.increment(Metrics.webhookDeliveriesTotal, { outcome, source });
    if (request.receivedAt !== undefined && receivedAt !== undefined && now !== undefined) {
      const heldMs = Math.max(0, DateTime.toEpochMillis(now) - DateTime.toEpochMillis(receivedAt));
      yield* Effect.annotateCurrentSpan({ "scheduled_task.webhook.held_ms": heldMs });
      yield* Metric.update(Metrics.webhookHeldDelay, Duration.millis(heldMs));
    }
  });

  const triggerObservationWebhook = (request: WebhookTriggerRequest) =>
    provideObservation(
      ingestFirstClassWebhook(request, startupTime, (nowMs) =>
        takeRateSlot(request.hookId, nowMs).pipe(Effect.map((slot) => slot === "allowed")),
      ).pipe(Effect.provide(webhookCrypto)),
    ).pipe(
      Effect.tap(({ outcome, receivedAt, now }) =>
        observeDelivery(request, outcome, receivedAt, now),
      ),
      Effect.map(({ result }) => result),
      Effect.mapError(dedupeError),
    );

  // triggerWebhook owns the operation span and its task-id annotation.
  const triggerWebhookUnobserved = Effect.fnUntraced(function* (request: WebhookTriggerRequest) {
    const taskId = decodeTaskId(request.hookId);
    if (Option.isNone(taskId)) return yield* triggerObservationWebhook(request);
    const rows = yield* getRows(taskId.value).pipe(
      Effect.mapError((cause) =>
        taskError("Could not load schedule task.", { taskId: taskId.value, cause }),
      ),
    );
    const row = rows[0];
    // A wrong token is indistinguishable from an unknown hook, so the URL
    // does not reveal which hooks exist.
    if (
      row === undefined ||
      row.webhook_token === null ||
      !(yield* constantTimeEquals(request.token, row.webhook_token).pipe(
        Effect.provideService(Digest.Digest, digest),
      ))
    ) {
      return yield* triggerObservationWebhook(request);
    }
    const task = yield* decodeRow(row);
    yield* Effect.annotateCurrentSpan({ "scheduled_task.id": task.id });
    const schedule = task.schedule;
    if (schedule.type !== "webhook") return yield* triggerObservationWebhook(request);

    const now = yield* localNow;
    // Anyone can reach the tunnel directly and set the relay's header, so
    // a receive time is never later than now: a future one would pin the
    // delivery in the log and slip past the task's max age.
    const receivedAt =
      request.receivedAt === undefined
        ? now
        : DateTime.min(
            Option.getOrElse(DateTime.make(request.receivedAt), () => now),
            now,
          );
    const receivedAtIso = iso(receivedAt);
    const observe = (outcome: WebhookDeliveryOutcome) =>
      observeDelivery(request, outcome, receivedAt, now);
    const deliveryId = ScheduledTaskWebhookDeliveryId.make(
      request.relayDeliveryId === undefined
        ? `delivery:${yield* random
            .uuidV4()
            .pipe(
              Effect.mapError((cause) => taskError("Could not generate delivery id.", { cause })),
            )}`
        : `delivery:relay:${request.relayDeliveryId}`,
    );
    // Relay dedupe claims commit only inside durable admission or terminal
    // disposition transactions so process loss never strands an unclaimed delivery.
    const claimRelayInTx = claimRelayDeliveryInTx({
      relayDeliveryId: request.relayDeliveryId,
      taskId: task.id,
      nowIso: iso(now),
      cutoffIso: iso(DateTime.subtract(now, { hours: 48 })),
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    const releaseRelayInTx = releaseRelayDeliveryInTx(request.relayDeliveryId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError((cause) =>
        taskError("Could not release webhook delivery.", { taskId: task.id, cause }),
      ),
    );
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const log = (
          outcome: ScheduledTaskWebhookDeliveryOutcome,
          details: {
            readonly signatureVerified?: boolean;
            readonly missing?: ReadonlyArray<string>;
            readonly renderedPrompt?: string;
            readonly error?: string;
          } = {},
        ) =>
          recordDelivery({
            id: deliveryId,
            taskId: task.id,
            receivedAt: iso(receivedAt),
            request,
            outcome,
            signatureVerified: details.signatureVerified ?? false,
            missing: details.missing ?? [],
            renderedPrompt: details.renderedPrompt ?? null,
            ...(details.error === undefined ? {} : { error: details.error }),
          });
        // Enclosing triggerWebhook already owns the span.
        const commitTerminalDisposition = Effect.fnUntraced(function* <
          Tag extends "disabled" | "rejected_signature" | "expired",
        >(tag: Tag, details: Parameters<typeof log>[1] = {}) {
          const result = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                if ((yield* claimRelayInTx) === "duplicate") return "duplicate" as const;
                yield* log(tag, details);
                return tag;
              }),
            )
            .pipe(
              Effect.mapError((cause) =>
                isScheduledTaskError(cause)
                  ? cause
                  : taskError("Could not record webhook delivery.", { taskId: task.id, cause }),
              ),
            );
          if (result === "duplicate") {
            yield* observe("duplicate");
            return { _tag: "accepted" as const, deliveryId, outcome: "duplicate" as const };
          }
          yield* observe(tag);
          return { _tag: tag };
        });

        // Reject floods before signature work or rejection-log writes; valid
        // deliveries give this reservation back once validation succeeds.
        const rejectionReservation = { at: DateTime.toEpochMillis(now) };
        const rejectionSlot = yield* takeRateSlot(
          task.id,
          DateTime.toEpochMillis(now),
          webhookRejectedRateWindows,
          rejectionReservation,
        );
        if (rejectionSlot !== "allowed") {
          if (rejectionSlot === "first_rejected") yield* log("rate_limited");
          yield* observe("rate_limited");
          return { _tag: "rate_limited", outcome: "rate_limited" } as const;
        }
        if (!task.enabled) return yield* commitTerminalDisposition("disabled");
        const signature = schedule.signature;
        if (signature !== null) {
          const verified =
            row.webhook_secret !== null &&
            (yield* verifyWebhookSignature({
              signature,
              secret: row.webhook_secret,
              headers: request.headers,
              body: request.body,
            }).pipe(Effect.provideService(Mac.Mac, mac)));
          if (!verified) return yield* commitTerminalDisposition("rejected_signature");
        }
        const maxAgeMinutes = schedule.maxDeliveryAgeMinutes ?? null;
        if (
          maxAgeMinutes !== null &&
          DateTime.toEpochMillis(now) - DateTime.toEpochMillis(receivedAt) >
            maxAgeMinutes * 60_000
        ) {
          return yield* commitTerminalDisposition("expired", {
            signatureVerified: signature !== null,
          });
        }

        const refundRejectionSlot = refundRejectedRateSlot(task.id, rejectionReservation);
        const failedFilter = findFailedWebhookFilter(schedule.filters ?? [], request);
        if (failedFilter !== null) {
          if (yield* takeFilteredLogSlot(task.id, DateTime.toEpochMillis(now))) {
            yield* log("filtered", {
              signatureVerified: signature !== null,
              error: describeFailedWebhookFilter(failedFilter),
            });
          }
          yield* refundRejectionSlot;
          yield* observe("filtered");
          return { _tag: "accepted" as const, deliveryId, outcome: "filtered" as const };
        }

        const protectedTarget =
          task.threadId !== null &&
          (yield* sql`
          SELECT 1 FROM exodus_execution_bindings WHERE thread_id = ${task.threadId}
        `.pipe(NodeSqliteClient.readOnly, Effect.mapError(dedupeError))).length > 0;
        if (protectedTarget || (yield* readObservation(task)) !== undefined) {
          yield* refundRejectionSlot;
          const outcome = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                if ((yield* claimRelayInTx) === "duplicate") return "relay_duplicate" as const;
                const [live] = yield* getRows(task.id);
                if (
                  live === undefined ||
                  live.webhook_token !== row.webhook_token ||
                  live.webhook_secret !== row.webhook_secret ||
                  live.schedule_json !== row.schedule_json
                ) {
                  yield* releaseRelayInTx;
                  return "disabled" as const;
                }
                const isOffline =
                  request.receivedAt !== undefined &&
                  DateTime.toEpochMillis(receivedAt) < DateTime.toEpochMillis(startupTime);
                const fact = yield* provideObservation(
                  recordScheduledWebhookInTx({
                    task: { ...task, schedule },
                    request,
                    deliveryId,
                    now: iso(now),
                    relayReceivedAt: request.receivedAt === undefined ? null : receivedAtIso,
                    offlineBatch: isOffline ? `offline:${startedAt}` : undefined,
                    expiresAt:
                      maxAgeMinutes === null
                        ? undefined
                        : DateTime.toEpochMillis(receivedAt) + maxAgeMinutes * 60_000,
                  }),
                );
                const deliveryOutcome =
                  fact.kind === "recorded" ? ("accepted" as const) : fact.kind;
                if (
                  deliveryOutcome !== "duplicate" ||
                  (yield* takeDedupeLogSlot(task.id, DateTime.toEpochMillis(now)))
                ) {
                  yield* log(deliveryOutcome, { signatureVerified: signature !== null });
                }
                return deliveryOutcome;
              }),
            )
            .pipe(
              Effect.mapError((cause) =>
                isScheduledTaskError(cause) ? cause : dedupeError(cause),
              ),
            );
          if (outcome === "relay_duplicate") {
            yield* observe("duplicate");
            return { _tag: "accepted" as const, deliveryId, outcome: "duplicate" as const };
          }
          if (outcome === "accepted")
            yield* sql.afterCommit(provideObservation(drainCommittedWebhookObservations));
          yield* observe(outcome);
          if (outcome === "disabled") return { _tag: "disabled" } as const;
          return { _tag: "accepted" as const, deliveryId, outcome };
        }

        const nowMs = DateTime.toEpochMillis(now);
        const runWindow = (yield* Ref.get(webhookRateWindows)).get(task.id);
        if (
          schedule.dedupe === undefined &&
          (runWindow?.accepted.filter((entry) => nowMs - entry.at < 60_000).length ?? 0) >=
            WEBHOOK_RATE_LIMIT_PER_MINUTE
        ) {
          if ((yield* takeRateSlot(task.id, nowMs)) === "first_rejected") yield* log("rate_limited");
          yield* observe("rate_limited");
          return { _tag: "rate_limited", outcome: "rate_limited" } as const;
        }
        const reserve = takeRateSlot(task.id, nowMs).pipe(
          Effect.flatMap((slot) => (slot === "allowed" ? Effect.void : Effect.fail(slot))),
        );
        const queueKey = `${task.id}\u0000${task.createdAt}`;
        const checkCapacity = Effect.gen(function* () {
          const state = yield* Ref.get(immediateQueue);
          const pendingCount = yield* countQueuedPendingWebhooks(task.id, state.active).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          );
          if (pendingCount + (state.counts.get(queueKey) ?? 0) >= WEBHOOK_MAX_QUEUED_PER_TASK)
            return yield* Effect.fail("queue_full" as const);
        }).pipe(Effect.mapError((cause) => (cause === "queue_full" ? cause : dedupeError(cause))));
        const admit = <A, E>(effect: Effect.Effect<A, E>) =>
          sql.withTransaction(effect).pipe(
            Effect.catch((cause) =>
              cause === "first_rejected" || cause === "rejected" || cause === "queue_full"
                ? Effect.succeed({
                    outcome:
                      cause === "queue_full"
                        ? ("queue_full" as const)
                        : ("rate_limited" as const),
                    log: cause === "first_rejected",
                  })
                : Effect.fail(isScheduledTaskError(cause) ? cause : dedupeError(cause)),
            ),
          );
        const deduped =
          schedule.dedupe === undefined
            ? "run"
            : yield* admit(
                Effect.gen(function* () {
                  if ((yield* claimRelayInTx) === "duplicate") return "relay_duplicate" as const;
                  const outcome = yield* acceptWebhookDedupe(
                    task,
                    request,
                    deliveryId,
                    nowMs,
                    reserve,
                    takeDedupeLogSlot(task.id, nowMs),
                    checkCapacity,
                    (ownerId) => replaceDeliveryRequest(ownerId, request),
                  ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
                  if (outcome === "run" || outcome === "duplicate") yield* releaseRelayInTx;
                  if (
                    outcome === "pending" ||
                    outcome === "coalesced" ||
                    (outcome === "duplicate" && (yield* takeDedupeLogSlot(task.id, nowMs)))
                  )
                    yield* log(outcome === "pending" ? "accepted" : outcome, {
                      signatureVerified: signature !== null,
                    });
                  return outcome;
                }),
              );
        if (typeof deduped !== "string") {
          yield* refundRejectionSlot;
          if (deduped.log) yield* log("rate_limited");
          yield* observe(deduped.outcome);
          return { _tag: "rate_limited", outcome: deduped.outcome } as const;
        }
        if (deduped !== "run") {
          if (deduped !== "coalesced" && deduped !== "coalesced_unlogged")
            yield* refundRejectionSlot;
          const outcome =
            deduped === "pending"
              ? "accepted"
              : deduped === "coalesced_unlogged"
                ? "coalesced"
                : deduped === "relay_duplicate"
                  ? "duplicate"
                  : deduped;
          yield* observe(outcome);
          return { _tag: "accepted", deliveryId, outcome } as const;
        }
        yield* refundRejectionSlot;
        return yield* dispatchImmediate({
          task,
          request,
          deliveryId,
          nowMs,
          signatureVerified: signature !== null,
          queueKey,
          reserve,
          checkCapacity,
          admit,
          claimRelayInTx,
          releaseRelayInTx,
          releaseReplay,
          log,
          observe,
        });
      }),
    );
  });

  const triggerWebhook = (request: WebhookTriggerRequest) =>
    triggerWebhookUnobserved(request).pipe(
      // Accepted deliveries may have queued a coalescing window.
      Effect.ensuring(pendingWebhooks.invalidate),
      Effect.tapError(() => observeDelivery(request, "error", undefined, undefined)),
      Metrics.withMetrics({ timer: Metrics.webhookDeliveryDuration }),
      Effect.withSpan("ScheduledTaskService.triggerWebhook", {
        attributes: {
          "scheduled_task.webhook.method": request.method,
          "scheduled_task.webhook.body_bytes": request.body.byteLength,
          "scheduled_task.webhook.source":
            request.relayDeliveryId === undefined ? "direct" : "relay",
        },
      }),
    );

  return { triggerWebhook };
}
