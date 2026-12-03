import {
  issueSourceDefinition,
  resolveIssuePollIntervalMs,
} from "@exodus/connector-issue/definition";
import {
  pullRequestSourceDefinition,
  resolvePullRequestPollIntervalMs,
} from "@exodus/connector-pull-request/definition";
import { webhookSourceDefinition } from "@exodus/connector-webhook/definition";
import { PositiveInt, type ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import {
  ObservationSubscriptionOwner,
  ScopedObservationSubscription,
  type ObservationCollectorDriver,
} from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS as kinds,
  layerFromDefinitions,
  type ObservationCursor,
} from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { drainAutomationFeed } from "../../automation/delivery/automationFeedConsumer.ts";
import { readObservationLedgerCursor } from "../../observation/feed/ObservationFeedLive.ts";
import { sourceOwnerInput } from "../../observation/truth/observationLedgerCodec.ts";
import { workflowSourceDefinition } from "../../observation/fact-sink/workflowMilestoneFacts.ts";
import {
  canonicalObservationSourceKind,
  sourceKindAliases,
} from "../../observation/subscription/sourceKindSupport.ts";
import {
  activeOwningBotsFilter,
  hasActiveOwningBotInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import { awaitStartupRecovery } from "../../execution/recovery/startupBarriers.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { DUE_HINT_MAX_AGE_MS } from "../../platform/clock/DueHint.ts";
import { Scheduler } from "../../platform/clock/Scheduler.ts";
import {
  ObservationPollDueHint,
  WorkflowWaitDueHint,
} from "../../platform/clock/SchedulerDueHints.ts";
import { WorkflowForge } from "../../workflow/observation/WorkflowForge.ts";
import {
  hostPerceptionSourceDefinition,
  makeHostTransitionCollector,
} from "../../host/perception/hostTransitionCollector.ts";
import { scheduleSourceDefinition } from "../../host/perception/scheduleClockCollector.ts";
import { PhysicalResourceProjection } from "../../host/admission/PhysicalResourceProjection.ts";
import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import {
  issueCollectionConfig,
  makeForgeObservationCollectors,
  pullRequestCollectionConfig,
} from "./forgeObservationCollectors.ts";
import { makeWorkflowWaitCollector } from "../runtime/workflowWaitCollector.ts";

export const layerObservationSources = layerFromDefinitions([
  webhookSourceDefinition,
  pullRequestSourceDefinition,
  issueSourceDefinition,
  scheduleSourceDefinition,
  hostPerceptionSourceDefinition,
  workflowSourceDefinition,
]).pipe(Layer.orDie);

const polledKinds = [kinds.issue, kinds.pullRequest, kinds.hostPerception].flatMap(
  sourceKindAliases,
);
const HOST_POLL_INTERVAL_MS = 5_000;
const FEED_RETRY_MS = 5_000;
const budget = { maxFacts: PositiveInt.make(64), timeoutMs: PositiveInt.make(30_000) };
const hostTransition = makeHostTransitionCollector();
const decodeOwner = Schema.decodeUnknownEffect(ObservationSubscriptionOwner);
const decodeScope = Schema.decodeUnknownEffect(ScopedObservationSubscription);

const collectForge = Effect.fn("ObservationCollectors.collectForge")(function* <Config>(
  sub: ObservationSubscription,
  cursor: ObservationCursor | null,
  driver: ObservationCollectorDriver<Config>,
  config: Config,
) {
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* ObservationFactSink;
  const definition = driver.definition;
  const owner = yield* decodeOwner(sourceOwnerInput(sub.ownerKind, sub.ownerId));
  const scope = yield* decodeScope({
    subscriptionId: sub.subscriptionId,
    hostScope: {
      owner,
      credentialScopeKey: sub.credentialScopeKey,
      projectId: sub.projectId,
      exclusiveBotId: sub.exclusiveBotId,
    },
    sourceKind: definition.kind,
    trustTier: definition.trustTier,
    configVersion: definition.configVersion,
    config,
    normalizedTarget: definition.normalizeTarget(config),
    normalizedFilter: sub.filterDigest,
    audience: owner,
    version: sub.version,
    cursor,
  });
  const batch = yield* driver.collect(scope, cursor, budget).pipe(Effect.timeout(budget.timeoutMs));
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const live = yield* readSubscriptionInTx(sub.subscriptionId);
      if (
        live?.status === "active" &&
        live.version === sub.version &&
        (yield* hasActiveOwningBotInTx(live))
      ) {
        yield* sink.commit(batch, cursor?.version ?? null);
      }
    }),
  );
});

const collectHost = Effect.fn("ObservationCollectors.collectHost")(function* (
  sub: ObservationSubscription,
  cursor: ObservationCursor | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const host = yield* PhysicalResourceProjection;
  const snapshot = yield* host.readSnapshot();
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const live = yield* readSubscriptionInTx(sub.subscriptionId);
      if (
        live?.status !== "active" ||
        live.version !== sub.version ||
        !(yield* hasActiveOwningBotInTx(live))
      ) {
        return;
      }
      const noticeIds = snapshot.notices.map(({ noticeId }) => noticeId);
      const known =
        noticeIds.length === 0
          ? []
          : yield* sql<{ dedupeKey: string }>`
      SELECT e.dedupe_key AS dedupeKey FROM exodus_observation_events e
      JOIN exodus_observation_subscriptions s USING (subscription_id, collection_generation)
      WHERE e.subscription_id = ${sub.subscriptionId} AND e.dedupe_key IN ${sql.in(noticeIds)}
    `;
      const seen = new Set(known.map(({ dedupeKey }) => dedupeKey));
      yield* hostTransition.push({
        subscriptionId: sub.subscriptionId,
        cursor,
        notices: snapshot.notices.filter(({ noticeId }) => !seen.has(noticeId)),
        observedAt: yield* DateTime.now,
        ...(cursor === null ? { baseline: snapshot.hostResources } : {}),
      });
    }),
  );
});

const registerAutomation = Effect.fn("ObservationCollectors.registerAutomation")(function* () {
  const events = yield* OrchestrationEventStore;
  const drain = drainAutomationFeed().pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.logWarning("Automation feed consumption failed", error).pipe(Effect.as(false)),
    ),
  );
  yield* forkParked(
    Effect.scoped(
      Effect.gen(function* () {
        yield* awaitStartupRecovery;
        const { commits } = yield* events.subscribeExodusCommits;
        return yield* Effect.forever(
          Effect.flatMap(drain, (ok) =>
            ok
              ? PubSub.take(commits).pipe(
                  Effect.timeout(Duration.millis(DUE_HINT_MAX_AGE_MS)),
                  Effect.orElseSucceed(() => undefined),
                  Effect.asVoid,
                )
              : Effect.sleep(Duration.millis(FEED_RETRY_MS)),
          ),
        );
      }),
    ),
  );
});

export const layerObservationCollectors = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const scheduler = yield* Scheduler;
    const forge = yield* WorkflowForge;
    const drivers = yield* makeForgeObservationCollectors();
    const collectWorkflowWaits = makeWorkflowWaitCollector(forge);
    const attempted = new Map<ObservationSubscriptionId, number>();

    const collect = Effect.fn("ObservationCollectors.collect")(function* (
      sub: ObservationSubscription,
    ) {
      const cursor = yield* readObservationLedgerCursor(sub.subscriptionId);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const last = Math.max(
        attempted.get(sub.subscriptionId) ?? -Infinity,
        cursor === null ? -Infinity : Date.parse(cursor.syncedAt),
      );
      let nextDueAt = Number.POSITIVE_INFINITY;
      switch (canonicalObservationSourceKind(sub.sourceKind)) {
        case kinds.hostPerception:
          yield* collectHost(sub, cursor);
          nextDueAt = now + HOST_POLL_INTERVAL_MS;
          break;
        case kinds.issue: {
          const config = issueCollectionConfig(sub);
          if (config !== undefined) {
            const interval = resolveIssuePollIntervalMs(config);
            if (now - last >= interval) {
              attempted.set(sub.subscriptionId, now);
              yield* collectForge(sub, cursor, drivers.issue, config);
              nextDueAt = now + interval;
            } else {
              nextDueAt = last + interval;
            }
          }
          break;
        }
        case kinds.pullRequest: {
          const config = pullRequestCollectionConfig(sub);
          if (config !== undefined) {
            const interval = resolvePullRequestPollIntervalMs(config);
            if (now - last >= interval) {
              attempted.set(sub.subscriptionId, now);
              yield* collectForge(sub, cursor, drivers.pullRequest, config);
              nextDueAt = now + interval;
            } else {
              nextDueAt = last + interval;
            }
          }
          break;
        }
      }
      return nextDueAt;
    });

    const dueHint = yield* ObservationPollDueHint;
    const collectSubscriptions = Effect.fn("ObservationCollectors.collectSubscriptions")(
      function* () {
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        if (dueHint !== undefined && (yield* dueHint.isIdle(nowMs))) return;
        const version = dueHint === undefined ? 0 : yield* dueHint.version;
        const active = yield* sql<{ subscriptionId: ObservationSubscriptionId }>`
      SELECT subscription_id AS subscriptionId FROM exodus_observation_subscriptions
      WHERE status = 'active' AND source_kind IN ${sql.in(polledKinds)}
        AND ${activeOwningBotsFilter(sql)}
      ORDER BY subscription_id
    `;
        const ids = new Set(active.map(({ subscriptionId }) => subscriptionId));
        for (const id of attempted.keys()) if (!ids.has(id)) attempted.delete(id);
        const nextDueAts = yield* Effect.forEach(
          active,
          ({ subscriptionId }) =>
            Effect.gen(function* () {
              const sub = yield* sql
                .withTransaction(
                  Effect.gen(function* () {
                    const live = yield* readSubscriptionInTx(subscriptionId);
                    return live?.status === "active" && (yield* hasActiveOwningBotInTx(live))
                      ? live
                      : undefined;
                  }),
                )
                .pipe(NodeSqliteClient.readOnly);
              return sub === undefined ? Number.POSITIVE_INFINITY : yield* collect(sub);
            }).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Observation subscription collection failed", {
                  subscriptionId,
                  error,
                }).pipe(Effect.as(nowMs + HOST_POLL_INTERVAL_MS)),
              ),
            ),
          { concurrency: 4 },
        );
        const nextDueAt = nextDueAts.reduce(
          (earliest, dueAt) => Math.min(earliest, dueAt),
          Number.POSITIVE_INFINITY,
        );
        if (dueHint !== undefined) {
          yield* dueHint.record(
            version,
            Number.isFinite(nextDueAt) ? nextDueAt : Number.POSITIVE_INFINITY,
            nowMs,
          );
        }
      },
    );

    const waitDueHint = yield* WorkflowWaitDueHint;
    const collectWorkflowWaitsDue = Effect.fn("ObservationCollectors.collectWorkflowWaitsDue")(
      function* () {
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        if (waitDueHint !== undefined && (yield* waitDueHint.isIdle(nowMs))) return;
        const version = waitDueHint === undefined ? 0 : yield* waitDueHint.version;
        const nextDueAt = yield* collectWorkflowWaits();
        if (waitDueHint !== undefined) {
          yield* waitDueHint.record(version, nextDueAt, nowMs);
        }
      },
    );

    // Clock collection and webhook ingress enter through their existing scheduler and request paths.
    yield* scheduler.register("observation-subscriptions", collectSubscriptions());
    yield* scheduler.register("workflow-pull-request-observation", collectWorkflowWaitsDue());
    yield* registerAutomation();
  }),
);
