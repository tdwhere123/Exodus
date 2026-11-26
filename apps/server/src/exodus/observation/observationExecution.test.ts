import { expect, it } from "@effect/vitest";
import {
  ExecutionSnapshotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ThinObservationWakeHeader,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  botId,
  grantProject,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  projectA,
  revokeProject,
  seedMainBot,
  seedOtherBot,
} from "../authorization/Authorization.testkit.ts";
import type { MainService } from "../main/MainService.ts";
import { reconcileObservationSubscriptionsOnStartup } from "../recovery/observationRecovery.ts";
import { makeObservationExecution } from "./observationExecution.ts";
import { openObservationSourceReader } from "./observationSourceReader.ts";
import { createRuleInTx, createSubscriptionInTx } from "./observationStore.ts";
import {
  cleanupBotObservationsOnDeleteInTx,
  listBotObservationDependenciesInTx,
  pauseBotObservationRulesInTx,
} from "./ruleLifecycle.ts";
import { recordScheduledObservationInTx } from "./webhookObservation.ts";

const currentTime = Effect.map(DateTime.now, DateTime.formatIso);
const decodeHeader = Schema.decodeUnknownEffect(Schema.fromJsonString(ThinObservationWakeHeader));
const sentinel = "RAW_SECRET_NEVER_IN_WAKE_PROMPT";

const fixture = Effect.fn("ObservationExecutionFixture.setup")(function* () {
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* grantProject("grant-for-observation");
  const sql = yield* SqlClient.SqlClient;
  const now = yield* currentTime;
  yield* sql`
    INSERT INTO exodus_current_bindings (
      binding_id, conversation_id, bot_id, binding_kind, version, updated_at
    ) VALUES (${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 1, ${now})
  `;
  const sends: Parameters<MainService["Service"]["send"]>[0][] = [];
  const main = {
    send: (input) =>
      Effect.sync(() => {
        sends.push(input);
        return {
          result: {
            snapshotId: ExecutionSnapshotId.make("snapshot:observation"),
            threadId: mainCaller.threadId,
          },
        } as Effect.Success<ReturnType<MainService["Service"]["send"]>>;
      }),
  } satisfies Pick<MainService["Service"], "send">;
  const execution = makeObservationExecution({
    main,
  });
  return { sends, execution, sql };
});

const subscribe = Effect.fn("ObservationExecutionFixture.subscribe")(function* (
  id: string,
  options?: {
    readonly exclusive?: boolean;
    readonly offline?: boolean;
    readonly coalesceWindowMs?: number;
    readonly quota?: number;
  },
) {
  const now = yield* currentTime;
  const subscription = yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(id),
    sourceKind: "webhook",
    targetKey: id,
    credentialScopeKey: "project:observation",
    filterDigest: "all",
    ownerKind: "project",
    ownerId: projectA,
    projectId: projectA,
    exclusiveBotId: options?.exclusive ? botId : null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  const rule = yield* createRuleInTx({
    ruleId: ObservationRuleId.make(`rule:${id}`),
    subscriptionId: subscription.subscriptionId,
    executorKind: "bot_conversation",
    responsibleBotId: botId,
    targetConversationId: mainCaller.conversationId,
    targetProjectId: projectA,
    workflowName: null,
    coalesceWindowMs: options?.coalesceWindowMs ?? 0,
    offlineCatchupEnabled: options?.offline ?? false,
    maxWakesPerWindow: options?.quota ?? 10,
    quotaWindowMs: 60_000,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  const record = Effect.fn("ObservationExecutionFixture.event")(function* (
    dedupeKey: string,
    offlineBatch?: string,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* currentTime;
    return yield* sql.withTransaction(
      recordScheduledObservationInTx({
        subscription,
        dedupeKey,
        now,
        occurredAt: now,
        relayReceivedAt: null,
        summaryTitle: "Scheduled webhook received",
        payload: { sentinel, responsibleBotId: otherBotId, ownerKind: "user_private" },
        group: dedupeKey,
        offlineBatch,
      }),
    );
  });
  return { subscription, rule, record };
});

it.effect("coalesces a burst into one thin wake bound to the configured Bot", () =>
  Effect.gen(function* () {
    const { sends, execution, sql } = yield* fixture();
    const { record } = yield* subscribe("coalesced", { coalesceWindowMs: 2_000 });
    const first = yield* record("one");
    expect((yield* record("one")).kind).toBe("duplicate");
    const second = yield* record("two");
    expect(yield* sql`SELECT * FROM exodus_observation_events`).toHaveLength(2);
    expect(
      yield* sql`SELECT * FROM exodus_observation_deliveries WHERE channel = 'notification_view'`,
    ).toHaveLength(2);
    yield* execution.drain();
    expect(sends).toHaveLength(0);
    yield* sql`UPDATE exodus_bots SET is_main = 1 WHERE bot_id = ${otherBotId}`;
    yield* TestClock.adjust("2 seconds");
    yield* execution.drain();
    yield* execution.drain();
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ botId, expectedVersion: 1 });
    const wake = sends[0]!.text;
    expect(wake).not.toContain(sentinel);
    expect(wake).not.toContain(otherBotId);
    const header = yield* decodeHeader(wake);
    expect(Object.keys(header).sort()).toEqual([
      "coverageMode",
      "eventIds",
      "occurredAt",
      "sourceRefs",
      "subscriptionId",
      "summaryTitle",
    ]);
    expect(header).toMatchObject({
      coverageMode: "history_gap",
      eventIds: [first.event.eventId, second.event.eventId],
      sourceRefs: [first.event.sourceRef, second.event.sourceRef],
    });
    const reader = yield* openObservationSourceReader(mainCaller);
    const ref = first.event.sourceRef;
    const body = yield* reader.read({
      sourceRef: ref.sourceId,
      revision: ref.revision,
      cursor: null,
      limit: 1_024,
    });
    expect(body).toMatchObject({ kind: "page", text: expect.stringContaining(sentinel) });
    yield* revokeProject("revoke-observation-source");
    expect(
      yield* reader.read({
        sourceRef: ref.sourceId,
        revision: ref.revision,
        cursor: null,
        limit: 1_024,
      }),
    ).toMatchObject({ kind: "unauthorized" });
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect("suppresses by default and collapses explicitly enabled offline recovery", () =>
  Effect.gen(function* () {
    const { execution, sends, sql } = yield* fixture();
    const disabled = yield* subscribe("offline-disabled");
    const enabled = yield* subscribe("offline-enabled", { offline: true });
    for (const key of ["one", "two", "three"]) {
      yield* disabled.record(key);
      yield* enabled.record(key);
    }
    yield* TestClock.adjust("10 seconds");
    yield* reconcileObservationSubscriptionsOnStartup(yield* currentTime);
    yield* execution.drain();
    expect(sends).toHaveLength(1);
    const header = yield* decodeHeader(sends[0]!.text);
    expect(header.subscriptionId).toBe(enabled.subscription.subscriptionId);
    expect(header.sourceRefs).toHaveLength(3);
    expect(header.coverageMode).toBe("history_gap");
    expect(
      yield* sql`SELECT * FROM exodus_observation_deliveries WHERE status = 'suppressed_offline'`,
    ).toHaveLength(5);
    expect(yield* sql`SELECT * FROM exodus_observation_events`).toHaveLength(6);
    expect(
      yield* sql`SELECT * FROM exodus_observation_deliveries WHERE channel = 'notification_view'`,
    ).toHaveLength(6);
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect("keeps observing after quota exhaustion and rejects a revoked binding", () =>
  Effect.gen(function* () {
    const { execution, sends, sql } = yield* fixture();
    const { record } = yield* subscribe("quota", { quota: 1 });
    yield* record("first");
    yield* execution.drain();
    yield* record("quota");
    yield* execution.drain();
    yield* record("revoked");
    yield* revokeProject("revoke-before-dispatch");
    yield* execution.drain();
    expect(sends).toHaveLength(1);
    expect(
      yield* sql`SELECT status FROM exodus_observation_deliveries WHERE channel = 'bot_wake' ORDER BY rowid`,
    ).toEqual([{ status: "admitted" }, { status: "suppressed_quota" }, { status: "denied_auth" }]);
    expect(yield* sql`SELECT * FROM exodus_observation_events`).toHaveLength(3);
    expect(
      yield* sql`SELECT * FROM exodus_observation_deliveries WHERE channel = 'notification_view'`,
    ).toHaveLength(3);
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect("pauses and cleans Bot rules while preserving shared observation facts", () =>
  Effect.gen(function* () {
    const { sql } = yield* fixture();
    const exclusive = yield* subscribe("exclusive", { exclusive: true });
    const shared = yield* subscribe("shared");
    yield* exclusive.record("own");
    yield* shared.record("shared");
    expect(yield* listBotObservationDependenciesInTx(botId)).toMatchObject({
      subscriptions: [{ subscriptionId: exclusive.subscription.subscriptionId, status: "active" }],
      rules: [{ ruleId: exclusive.rule.ruleId }, { ruleId: shared.rule.ruleId }],
    });
    yield* pauseBotObservationRulesInTx(botId);
    expect(yield* listBotObservationDependenciesInTx(botId)).toEqual({
      subscriptions: [],
      rules: [],
    });
    expect(
      yield* sql`SELECT status FROM exodus_observation_subscriptions ORDER BY subscription_id`,
    ).toEqual([{ status: "paused" }, { status: "active" }]);
    yield* cleanupBotObservationsOnDeleteInTx(botId);
    expect(
      yield* sql`SELECT status, exclusive_bot_id FROM exodus_observation_subscriptions ORDER BY subscription_id`,
    ).toEqual([
      { status: "deleted", exclusive_bot_id: null },
      { status: "active", exclusive_bot_id: null },
    ]);
    expect(yield* sql`SELECT status FROM exodus_observation_rules ORDER BY rule_id`).toEqual([
      { status: "unbound" },
      { status: "unbound" },
    ]);
    expect(
      yield* sql`SELECT * FROM exodus_observation_events WHERE subscription_id = 'shared'`,
    ).toHaveLength(1);
  }).pipe(Effect.provide(authorizationLayer)),
);
