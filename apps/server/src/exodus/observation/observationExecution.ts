import type { ThreadId } from "@exodus/contracts";
import {
  ObservationDeliveryId,
  RequestId,
  SourceRevisionRef,
  StartWorkerResult,
  ThinObservationWakeHeader,
  WorkStartWorkerCommand,
  type BotId,
  type CommandEnvelope,
  type CommandReceipt,
  type MainSendResult,
  type ObservationEvent,
  type ObservationRule,
  type ObservationSubscription,
} from "@exodus/contracts/exodus";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";

import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { readCurrentMainBindingInTx, readMainConversationInTx } from "../main/mainStore.ts";
import {
  listObservationRulesInTx,
  readSubscriptionInTx,
  recordDeliveryInTx,
} from "./observationStore.ts";

export const encodeObservationWake = Schema.encodeEffect(
  Schema.fromJsonString(ThinObservationWakeHeader),
);
const decodeWake = Schema.decodeUnknownEffect(ThinObservationWakeHeader);
const decodeWorkerStart = Schema.decodeUnknownOption(StartWorkerResult);
const encodeSourceRef = Schema.encodeEffect(Schema.fromJsonString(SourceRevisionRef));
const decodeEventIds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ThinObservationWakeHeader.fields.eventIds),
);
const decodeSourceRefs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ThinObservationWakeHeader.fields.sourceRefs),
);
const encodeBucket = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: ObservationDeliveryId,
      group: Schema.String,
      version: Schema.Number,
      dueAt: Schema.Number,
      expiresAt: Schema.Number,
      offline: Schema.Number,
    }),
  ),
);

export const queueObservationExecutionInTx = Effect.fn("ObservationExecution.queue")(function* (
  event: ObservationEvent,
  group: string,
  offlineBatch?: string,
  expiresAt?: number,
  defaultWindowMs = 0,
) {
  const sql = yield* SqlClient.SqlClient;
  const rules = yield* listObservationRulesInTx(event.subscriptionId);
  const now = Date.parse(event.receivedAt);
  for (const rule of rules) {
    if (rule.status !== "active") continue;
    const channel =
      rule.executorKind === "deterministic_workflow" ? "deterministic_execution" : "bot_wake";
    const suppressed = offlineBatch !== undefined && !rule.offlineCatchupEnabled;
    const bucket = offlineBatch ?? (rule.coalesceWindowMs > 0 ? "rule" : group);
    const windowMs = rule.coalesceWindowMs || defaultWindowMs;
    const [existing] = yield* sql<{ deliveryId: string; status: string }>`
      SELECT delivery_id AS deliveryId, status FROM exodus_observation_deliveries
      WHERE rule_id = ${rule.ruleId} AND channel = ${channel}
        AND json_valid(coalesce_key)
        AND json_extract(coalesce_key, '$.version') = ${rule.version}
        AND json_extract(coalesce_key, '$.group') = ${bucket}
        AND ${
          offlineBatch === undefined
            ? sql`status = 'pending' AND json_extract(coalesce_key, '$.dueAt') > ${now}`
            : sql`json_extract(coalesce_key, '$.offline') = 1`
        }
      ORDER BY created_at DESC LIMIT 1
    `;
    if (existing !== undefined) {
      if (existing.status === "pending" || existing.status === "suppressed_offline") {
        yield* sql`
          UPDATE exodus_observation_deliveries
          SET event_ids_json = json_insert(event_ids_json, '$[#]', ${event.eventId}),
              source_refs_json = json_insert(source_refs_json, '$[#]', json(${yield* encodeSourceRef(event.sourceRef)})),
              coalesce_key = json_set(coalesce_key, '$.expiresAt',
                min(coalesce(json_extract(coalesce_key, '$.expiresAt'), ${expiresAt ?? Number.MAX_SAFE_INTEGER}),
                    ${expiresAt ?? Number.MAX_SAFE_INTEGER})),
              updated_at = ${event.receivedAt}
          WHERE delivery_id = ${existing.deliveryId}
        `;
      }
      continue;
    }
    const deliveryId = ObservationDeliveryId.make(uuidV4Unsafe());
    yield* recordDeliveryInTx({
      deliveryId,
      subscriptionId: event.subscriptionId,
      ruleId: rule.ruleId,
      channel,
      coalesceKey: yield* encodeBucket({
        id: deliveryId,
        group: bucket,
        version: rule.version,
        dueAt: now + (offlineBatch === undefined ? windowMs : Math.max(5_000, windowMs)),
        expiresAt: expiresAt ?? Number.MAX_SAFE_INTEGER,
        offline: offlineBatch === undefined ? 0 : 1,
      }),
      eventIds: [event.eventId],
      sourceRefs: [event.sourceRef],
      status: suppressed ? "suppressed_offline" : "pending",
      executionRef: null,
      reason: suppressed ? "Offline catch-up is disabled" : null,
      createdAt: event.receivedAt,
      updatedAt: event.receivedAt,
    });
  }
});

export const recoverObservationExecutionInTx = Effect.fn("ObservationExecution.recover")(function* (
  startedAt: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const persisted = sql`
        delivery.status = 'pending' AND delivery.rule_id IS NOT NULL
          AND json_valid(delivery.coalesce_key) AND delivery.created_at <= ${startedAt}
      `;
      yield* sql`
        UPDATE exodus_observation_deliveries AS delivery
        SET status = 'suppressed_offline', reason = 'Offline catch-up is disabled',
            updated_at = ${startedAt}
        WHERE ${persisted} AND EXISTS (
          SELECT 1 FROM exodus_observation_rules AS rule
          WHERE rule.rule_id = delivery.rule_id AND rule.offline_catchup_enabled = 0
        )
      `;
      const groups = yield* sql<{
        ids: string;
        events: string;
        sources: string;
        expiresAt: number;
        dueAt: number;
      }>`
        SELECT json_group_array(delivery_id ORDER BY created_at, delivery_id) AS ids,
          json_group_array(json(event_ids_json) ORDER BY created_at, delivery_id) AS events,
          json_group_array(json(source_refs_json) ORDER BY created_at, delivery_id) AS sources,
          min(json_extract(coalesce_key, '$.expiresAt')) AS expiresAt,
          max(json_extract(coalesce_key, '$.dueAt')) AS dueAt
        FROM exodus_observation_deliveries AS delivery
        WHERE ${persisted}
        GROUP BY rule_id, json_extract(coalesce_key, '$.version')
      `;
      for (const { ids, events, sources, expiresAt, dueAt } of groups) {
        yield* sql`
          UPDATE exodus_observation_deliveries
          SET event_ids_json = (SELECT json_group_array(item.value)
                FROM json_each(${events}) AS bucket, json_each(bucket.value) AS item),
              source_refs_json = (SELECT json_group_array(json(item.value))
                FROM json_each(${sources}) AS bucket, json_each(bucket.value) AS item),
              coalesce_key = json_set(coalesce_key, '$.expiresAt', ${expiresAt},
                '$.dueAt', ${dueAt}, '$.group', ${`offline:${startedAt}`}, '$.offline', 1)
          WHERE delivery_id = json_extract(${ids}, '$[0]')
        `;
        yield* sql`
          DELETE FROM exodus_observation_deliveries
          WHERE delivery_id IN (SELECT value FROM json_each(${ids}) WHERE key > 0)
        `;
      }
    }),
  );
});

const executionTarget = Effect.fn("ObservationExecution.authorizeTarget")(function* (
  subscription: ObservationSubscription,
  rule: ObservationRule,
) {
  const authorization = yield* SourceAuthorization;
  const botId = rule.responsibleBotId;
  const projectId = rule.targetProjectId;
  if (botId === null || projectId === null || subscription.projectId !== projectId) return;
  if (subscription.exclusiveBotId !== null && subscription.exclusiveBotId !== botId) return;
  // Every currently supported target uses an authorized project and a stable Bot identity.
  // A Room or user-private source needs its own explicit disclosure admission.
  if (
    subscription.ownerKind !== "project" &&
    (subscription.ownerKind !== "bot_private" || subscription.ownerId !== botId)
  )
    return;
  const conversation = yield* readMainConversationInTx(botId);
  if (
    conversation === undefined ||
    (rule.executorKind === "bot_conversation" &&
      conversation.conversationId !== rule.targetConversationId) ||
    (rule.targetConversationId !== null &&
      rule.targetConversationId !== conversation.conversationId)
  )
    return;
  const binding = yield* readCurrentMainBindingInTx(conversation.conversationId);
  if (
    binding === undefined ||
    binding.status !== "valid" ||
    binding.botId !== botId ||
    (rule.executorKind === "bot_conversation" && binding.projectId !== projectId)
  )
    return;
  const caller = yield* authorization.readLiveCallerByThread(binding.threadId);
  if (caller?.bindingId !== binding.bindingId || caller.botId !== botId) return;
  const decision = yield* authorization.authorizeProjectAccess(caller, projectId);
  if (decision.decision !== "allow") return;
  return { botId, binding, conversation, projectId };
});

export const authorizeObservationRuleTarget = executionTarget;

type Pending = {
  readonly deliveryId: string;
  readonly ruleId: string;
  readonly subscriptionId: ObservationSubscription["subscriptionId"];
  readonly version: number;
  readonly expiresAt: number;
  readonly eventIds: string;
  readonly sourceRefs: string;
  readonly coverageMode: string;
  readonly summaryTitle: string;
  readonly occurredAt: string;
  readonly manual: number;
};

const deliveryState = Effect.fn("ObservationExecution.settle")(function* (
  deliveryId: string,
  status:
    | "admitted"
    | "denied_auth"
    | "suppressed_quota"
    | "suppressed_offline"
    | "failed"
    | "unknown",
  reason: string | null,
  executionRef: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    UPDATE exodus_observation_deliveries
    SET status = ${status}, reason = ${reason}, execution_ref = ${executionRef}, updated_at = ${now}
    WHERE delivery_id = ${deliveryId} AND status IN ('pending', 'unknown')
  `;
});

const claimDelivery = Effect.fn("ObservationExecution.claim")(function* (
  deliveryId: string,
  available: (kind: ObservationRule["executorKind"]) => boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [pending] = yield* sql<Pending>`
        SELECT delivery_id AS deliveryId, delivery.rule_id AS ruleId,
          delivery.subscription_id AS subscriptionId,
          json_extract(coalesce_key, '$.version') AS version,
          json_extract(coalesce_key, '$.expiresAt') AS expiresAt,
          event_ids_json AS eventIds, source_refs_json AS sourceRefs,
          CASE WHEN json_extract(coalesce_key, '$.offline') = 1 THEN 'history_gap'
            ELSE coalesce(cursor.coverage_mode, 'history_gap') END AS coverageMode,
          event.summary_title AS summaryTitle, event.occurred_at AS occurredAt,
          event.dedupe_key LIKE 'manual:%' AS manual
        FROM exodus_observation_deliveries AS delivery
        JOIN exodus_observation_events AS event
          ON event.event_id = json_extract(delivery.event_ids_json, '$[#-1]')
        LEFT JOIN exodus_observation_cursors AS cursor ON cursor.subscription_id = delivery.subscription_id
        WHERE delivery_id = ${deliveryId} AND delivery.status = 'pending'
          AND json_valid(delivery.coalesce_key)
      `;
      if (pending === undefined) return;
      const subscription = yield* readSubscriptionInTx(pending.subscriptionId);
      const rule = (yield* listObservationRulesInTx(pending.subscriptionId)).find(
        (candidate) => candidate.ruleId === pending.ruleId,
      );
      if (rule !== undefined && !available(rule.executorKind)) return;
      if (
        subscription?.status !== "active" ||
        rule?.status !== "active" ||
        rule.version !== pending.version
      ) {
        yield* deliveryState(deliveryId, "denied_auth", "Subscription or rule is no longer active");
        return;
      }
      if (
        subscription.credentialScopeKey === subscription.subscriptionId &&
        subscription.subscriptionId.startsWith('["scheduled-task",')
      ) {
        const [task] = yield* sql`
          SELECT 1 FROM scheduled_tasks WHERE task_id = ${subscription.targetKey}
            AND created_at = json_extract(${subscription.subscriptionId}, '$[2]')
            AND project_id = ${subscription.projectId}
            AND (enabled = 1 OR ${Number(subscription.sourceKind === "schedule" && pending.manual === 1)})
        `;
        if (task === undefined) {
          yield* deliveryState(
            deliveryId,
            "denied_auth",
            "Scheduled task is no longer enabled for the execution scope",
          );
          return;
        }
      }
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      if (now > pending.expiresAt) {
        yield* deliveryState(deliveryId, "suppressed_offline", "Delivery expired before execution");
        return;
      }
      const target = yield* executionTarget(subscription, rule);
      if (target === undefined) {
        yield* deliveryState(
          deliveryId,
          "denied_auth",
          "The configured execution target is not authorized",
        );
        return;
      }
      const quotaStart = DateTime.formatIso(DateTime.makeUnsafe(now - rule.quotaWindowMs));
      const [quota] = yield* sql<{ count: number }>`
        SELECT count(*) AS count FROM exodus_observation_deliveries
        WHERE rule_id = ${rule.ruleId} AND status IN ('admitted', 'unknown') AND updated_at > ${quotaStart}
      `;
      if ((quota?.count ?? 0) >= rule.maxWakesPerWindow) {
        yield* deliveryState(deliveryId, "suppressed_quota", "Rule wake quota exhausted");
        return;
      }
      const header = yield* decodeWake({
        ...pending,
        eventIds: yield* decodeEventIds(pending.eventIds),
        sourceRefs: yield* decodeSourceRefs(pending.sourceRefs),
      });
      const prompt = yield* encodeObservationWake(header);
      // A crash across native admission leaves an ambiguous outcome. Never admit it twice.
      yield* deliveryState(deliveryId, "unknown", "Native admission outcome is unsettled");
      return { rule, target, prompt };
    }),
  );
});

type AdmissionError = { readonly _tag: string; readonly reason?: string };
const admissionDenials = new Set([
  "permission_denied",
  "target_invalidated",
  "bot_missing",
  "bot_not_active",
  "conversation_missing",
  "binding_missing",
  "binding_invalidated",
  "project_grant_required",
  "version_conflict",
]);

type ExecutionAdmission = {
  readonly main?: {
    readonly send: (input: {
      readonly requestId: RequestId;
      readonly botId: BotId;
      readonly expectedVersion: number;
      readonly text: string;
    }) => Effect.Effect<
      { readonly result: Pick<MainSendResult, "snapshotId" | "threadId"> },
      AdmissionError
    >;
  };
  readonly work?: {
    readonly startWorker: (
      envelope: CommandEnvelope,
      actor: { readonly kind: "user" },
    ) => Effect.Effect<CommandReceipt, AdmissionError>;
  };
};

export class ObservationExecutionAdmission extends Context.Reference<ExecutionAdmission>(
  "@exodus/server/exodus/observation/ObservationExecutionAdmission",
  { defaultValue: () => ({}) },
) {}

const settleAdmission = Effect.fn("ObservationExecution.settleAdmission")(function* (
  deliveryId: string,
  admission: Effect.Effect<
    {
      readonly kind: "admitted" | "denied_auth";
      readonly ref: string | null;
      readonly threadId: ThreadId | null;
    },
    AdmissionError
  >,
) {
  const outcome = yield* Effect.exit(admission);
  if (Exit.isSuccess(outcome)) {
    yield* deliveryState(deliveryId, outcome.value.kind, null, outcome.value.ref);
    return outcome.value.threadId;
  }
  const error = Cause.findErrorOption(outcome.cause);
  if (Option.isSome(error)) {
    const reason = error.value.reason ?? error.value._tag;
    const status =
      reason === "internal_fault" || reason === "unknown_outcome"
        ? "unknown"
        : admissionDenials.has(reason)
          ? "denied_auth"
          : "failed";
    yield* deliveryState(deliveryId, status, `Native admission refused the wake (${reason})`);
  }
});

export const admitObservationMain = Effect.fn("ObservationExecution.admitMain")(function* (
  main: NonNullable<ExecutionAdmission["main"]>,
  deliveryId: string,
  target: { readonly botId: BotId; readonly pointerVersion: number },
  text: string,
) {
  return yield* settleAdmission(
    deliveryId,
    main
      .send({
        botId: target.botId,
        requestId: RequestId.make(`observation:${deliveryId}`),
        expectedVersion: target.pointerVersion,
        text,
      })
      .pipe(
        Effect.map(({ result }) => ({
          kind: "admitted" as const,
          ref: result.snapshotId,
          threadId: result.threadId,
        })),
      ),
  );
});

export function makeObservationExecution(dependencies: ExecutionAdmission) {
  const available = (kind: ObservationRule["executorKind"]) =>
    kind === "bot_conversation"
      ? dependencies.main !== undefined
      : kind === "bot_worker" && dependencies.work !== undefined;
  const dispatch = Effect.fn("ObservationExecution.dispatch")(function* (deliveryId: string) {
    const claim = yield* claimDelivery(deliveryId, available);
    if (claim === undefined) return;
    const { rule, target, prompt } = claim;
    if (rule.executorKind === "bot_conversation" && dependencies.main !== undefined) {
      return yield* admitObservationMain(
        dependencies.main,
        deliveryId,
        { botId: target.botId, pointerVersion: target.binding.pointerVersion },
        prompt,
      );
    }
    const requestId = RequestId.make(`observation:${deliveryId}`);
    const admission:
      | Effect.Effect<
          {
            readonly kind: "admitted" | "denied_auth";
            readonly ref: string | null;
            readonly threadId: ThreadId | null;
          },
          AdmissionError
        >
      | undefined =
      rule.executorKind === "bot_worker" && dependencies.work !== undefined
        ? dependencies.work
            .startWorker(
              {
                requestId,
                expectedVersion: null,
                command: WorkStartWorkerCommand,
                payload: {
                  origin: {
                    conversationId: target.conversation.conversationId,
                    bindingId: target.binding.bindingId,
                    messageId: null,
                    initiator: { kind: "user" },
                    audience: { kind: "project", projectId: target.projectId },
                  },
                  responsibleBotId: target.botId,
                  projectId: target.projectId,
                  goal: "Inspect the observation sources",
                  completionCondition: "Report the relevant observation results",
                  prompt,
                },
              },
              { kind: "user" },
            )
            .pipe(
              Effect.map(({ outcome }) =>
                Option.match(
                  outcome.kind === "success" ? decodeWorkerStart(outcome.value) : Option.none(),
                  {
                    onSome: (started) => ({
                      kind: "admitted" as const,
                      ref: started.attempt.attemptId,
                      threadId: started.childThreadId,
                    }),
                    onNone: () => ({ kind: "denied_auth" as const, ref: null, threadId: null }),
                  },
                ),
              ),
            )
        : undefined;
    if (admission === undefined) {
      yield* deliveryState(deliveryId, "failed", "The configured admission service is unavailable");
      return;
    }
    return yield* settleAdmission(deliveryId, admission);
  });
  const drain = Effect.fn("ObservationExecution.drain")(function* () {
    if (dependencies.main === undefined && dependencies.work === undefined) return;
    const sql = yield* SqlClient.SqlClient;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const due = yield* sql<{ deliveryId: string }>`
      SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries AS delivery
      JOIN exodus_observation_rules AS rule ON rule.rule_id = delivery.rule_id
      WHERE delivery.status = 'pending' AND channel = 'bot_wake'
        AND ((${Number(dependencies.main !== undefined)} AND rule.executor_kind = 'bot_conversation')
          OR (${Number(dependencies.work !== undefined)} AND rule.executor_kind = 'bot_worker'))
        AND CASE WHEN json_valid(coalesce_key) THEN json_extract(coalesce_key, '$.dueAt') END <= ${now}
      ORDER BY delivery.created_at, delivery_id LIMIT 64
    `.pipe(NodeSqliteClient.readOnly);
    yield* Effect.forEach(due, ({ deliveryId }) => dispatch(deliveryId), { discard: true });
  });
  return { dispatch, drain };
}
