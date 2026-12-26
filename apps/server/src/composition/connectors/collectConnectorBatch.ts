import { mailSourceDefinition } from "@exodus/connector-mail/definition";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  ObservationSubscriptionOwner,
  ScopedObservationSubscription,
  type ObservationCollectorDriver,
} from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import type { ObservationCursor } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { sourceOwnerInput } from "../../observation/truth/observationLedgerCodec.ts";
import {
  applicablePrivateCollectionPolicy,
  readExternalCollectionGeneration,
  recordExternalCollectionOutcome,
} from "../../observation/subscription/externalCollectionAuthority.ts";
import {
  ObservationProcessGeneration,
  hasActiveOwningBotInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import {
  readCalendarCollectionCheckpoint,
  type CalendarObservationTransport,
} from "./calendarObservationCollector.ts";
import { notificationSourceInTx, recordConnectorNoticesInTx } from "./connectorNotifications.ts";

const budget = { maxFacts: PositiveInt.make(64), timeoutMs: PositiveInt.make(30_000) };
const decodeOwner = Schema.decodeUnknownEffect(ObservationSubscriptionOwner);
const decodeScope = Schema.decodeUnknownEffect(ScopedObservationSubscription);

export const collectConnectorBatch = Effect.fn("ObservationCollectors.collectConnectorBatch")(
  function* <Config, R>(
    sub: ObservationSubscription,
    cursor: ObservationCursor | null,
    driver: ObservationCollectorDriver<Config, R>,
    config: Config,
    collectCheckpoint?: typeof CalendarObservationTransport.Service.collectCheckpoint,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* ObservationFactSink;
    const definition = driver.definition;
    const authority = applicablePrivateCollectionPolicy(definition, sub);
    const generation =
      authority === undefined ? null : yield* readExternalCollectionGeneration(sub, authority);
    if (authority !== undefined && generation === null) return;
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
      processGeneration: yield* ObservationProcessGeneration,
      cursor,
    });
    const collect = Effect.gen(function* () {
      if (collectCheckpoint === undefined) {
        return {
          batch: yield* driver.collect(scope, cursor, budget),
          checkpoint: null,
          calendarDelta: false,
          continueCollection: false,
        };
      }
      const checkpoint =
        cursor === null
          ? null
          : yield* readCalendarCollectionCheckpoint(sub.subscriptionId, cursor.version);
      return yield* collectCheckpoint(scope, cursor, budget, checkpoint, generation);
    });
    const { batch, checkpoint, calendarDelta, continueCollection } = yield* collect.pipe(
      Effect.timeout(budget.timeoutMs),
      Effect.tapError((error) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              if (generation !== null)
                yield* recordExternalCollectionOutcome(
                  sub,
                  generation,
                  cursor?.version ?? 0,
                  error._tag,
                );
              if (error._tag !== "rate_limited" || error.retryAfterMs === undefined) return;
              if (
                authority !== undefined &&
                (yield* readExternalCollectionGeneration(sub, authority)) !== generation
              )
                return;
              const notBeforeMs = DateTime.toEpochMillis(yield* DateTime.now) + error.retryAfterMs;
              yield* sql`
          INSERT INTO exodus_observation_collector_backoff AS previous
            (subscription_id, subscription_version, account_generation, not_before_ms)
          SELECT subscription_id, version, ${generation}, ${notBeforeMs}
          FROM exodus_observation_subscriptions
          WHERE subscription_id = ${sub.subscriptionId} AND version = ${sub.version} AND status = 'active'
          ON CONFLICT (subscription_id) DO UPDATE SET
            subscription_version = excluded.subscription_version,
            account_generation = excluded.account_generation,
            not_before_ms = CASE
              WHEN previous.subscription_version = excluded.subscription_version
                AND previous.account_generation IS excluded.account_generation
              THEN MAX(previous.not_before_ms, excluded.not_before_ms)
              ELSE excluded.not_before_ms
            END
        `;
            }),
          )
          .pipe(Effect.orDie),
      ),
    );
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const live = yield* readSubscriptionInTx(sub.subscriptionId);
        if (
          live?.status === "active" &&
          live.version === sub.version &&
          (yield* hasActiveOwningBotInTx(live))
        ) {
          if (
            authority !== undefined &&
            (yield* readExternalCollectionGeneration(live, authority)) !== generation
          )
            return;
          const source = yield* notificationSourceInTx(live, cursor, batch, calendarDelta);
          const receipt = yield* sink.commit(batch, cursor?.version ?? null);
          yield* recordConnectorNoticesInTx(source, live, batch, receipt);
          if (generation !== null)
            yield* recordExternalCollectionOutcome(sub, generation, batch.nextCursor.version, null);
          if (checkpoint !== null) {
            // The new cursor, facts and private state become visible together.
            yield* sql`
            INSERT INTO exodus_calendar_checkpoints (subscription_id, cursor_version, state_json)
            VALUES (${sub.subscriptionId}, ${batch.nextCursor.version}, ${checkpoint})
            ON CONFLICT (subscription_id) DO UPDATE SET
              cursor_version = excluded.cursor_version, state_json = excluded.state_json
          `;
          }
          return (
            continueCollection ||
            (definition.kind === mailSourceDefinition.kind &&
              batch.nextCursor.coveredThroughAt === null &&
              batch.nextCursor.cursorToken !== cursor?.cursorToken)
          );
        }
      }),
    );
  },
);
