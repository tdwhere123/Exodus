import { mailSourceDefinition } from "@exodus/connector-mail/definition";
import { hasCollectionAttempts, type ObservationSubscription } from "@exodus/contracts/observation";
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
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  collectionStatusFields,
  type CollectionStatusRow,
} from "../../observation/awareness/observationProjectionRows.ts";
import { sourceOwnerInput } from "../../observation/truth/observationLedgerCodec.ts";
import {
  bindObservationCollection,
  type PollObservationCollector,
} from "../../observation/collectorDriverRegistry.ts";
import { pinForgeProject } from "../../observation/subscription/forgeSource.ts";
import {
  applicablePrivateCollectionPolicy,
  readExternalCollectionGrant,
  recordExternalCollectionOutcome,
} from "../../observation/subscription/externalCollectionAuthority.ts";
import {
  ObservationProcessGeneration,
  activeOwningBotsFilter,
  appendObservationChangeInTx,
  hasActiveOwningBotInTx,
  notifyObservationCommitted,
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

const recordCollectorAttempt = Effect.fn("ObservationCollectors.recordAttempt")(function* (
  sub: ObservationSubscription,
  generation: number | null,
  cursorVersion: number,
  startedAt: string | null,
  failure: CollectionStatusRow["failure"],
  retryAfterMs?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const completedAt = DateTime.formatIso(now);
  const nowMs = DateTime.toEpochMillis(now);
  const notBeforeMs = retryAfterMs === undefined ? 0 : nowMs + retryAfterMs;
  // An in-flight failure cannot override a committed cursor, a changed owner or a newer attempt.
  const [row] = yield* sql<CollectionStatusRow>`
    INSERT INTO exodus_observation_collector_backoff AS previous
      (subscription_id, subscription_version, account_generation, not_before_ms,
       last_attempt_at, last_success_at, failure)
    SELECT subscription_id, version, ${generation}, ${notBeforeMs},
      ${startedAt}, ${failure === null ? completedAt : null}, ${startedAt === null ? null : failure}
    FROM exodus_observation_subscriptions
    WHERE subscription_id = ${sub.subscriptionId} AND version = ${sub.version} AND status = 'active'
      AND ${activeOwningBotsFilter(sql)}
      AND COALESCE((SELECT version FROM exodus_observation_cursors
                    WHERE subscription_id = ${sub.subscriptionId}), 0) = ${cursorVersion}
    ON CONFLICT (subscription_id) DO UPDATE SET
      subscription_version = excluded.subscription_version,
      account_generation = excluded.account_generation,
      not_before_ms = CASE
        WHEN excluded.last_success_at IS NOT NULL THEN 0
        WHEN previous.subscription_version = excluded.subscription_version
          AND previous.account_generation IS excluded.account_generation
          AND previous.not_before_ms > ${nowMs}
        THEN MAX(previous.not_before_ms, excluded.not_before_ms)
        ELSE excluded.not_before_ms END,
      last_attempt_at = excluded.last_attempt_at,
      last_success_at = CASE
        WHEN previous.subscription_version = excluded.subscription_version
        THEN COALESCE(excluded.last_success_at, previous.last_success_at)
        ELSE excluded.last_success_at END,
      failure = excluded.failure
    WHERE previous.subscription_version <> excluded.subscription_version
       OR previous.last_attempt_at IS NULL OR excluded.last_success_at IS NOT NULL
       OR previous.last_attempt_at <= excluded.last_attempt_at
    RETURNING last_attempt_at AS lastAttemptAt, last_success_at AS lastSuccessAt,
              failure, not_before_ms AS notBeforeMs
  `;
  if (row === undefined || startedAt === null) return;
  yield* appendObservationChangeInTx(
    {
      kind: "upsert",
      entity: { entity: "subscription", value: { ...sub, ...collectionStatusFields(row) } },
    },
    completedAt,
  );
  // Successful batches already wake the projection via the fact sink.
  if (failure !== null) yield* sql.afterCommit(notifyObservationCommitted);
  return true;
});

export const collectContributedPoll = Effect.fn("ObservationCollectors.collectContributedPoll")(
  function* <R>(
    sub: ObservationSubscription,
    cursor: ObservationCursor | null,
    driver: PollObservationCollector<R>,
    sink: ObservationFactSink["Service"],
    hostActive: () => boolean,
  ) {
    const publicPoll =
      driver.definition.trustTier === "external_untrusted" &&
      !driver.definition.privateExternalAccount;
    const sql = yield* SqlClient.SqlClient;
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const bound = bindObservationCollection(sink, sub, hostActive);
    let committedVersion: number | undefined;
    const tracked: ObservationFactSink["Service"] = {
      commit: (batch, expected) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const receipt = yield* bound.sink.commit(batch, expected);
              yield* recordCollectorAttempt(
                sub,
                null,
                receipt.cursor.version,
                startedAt,
                null,
              ).pipe(Effect.orDie);
              return receipt;
            }),
          )
          .pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.catchTags({ SqlError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
            Effect.tap((receipt) =>
              Effect.sync(() => {
                committedVersion = receipt.cursor.version;
              }),
            ),
          ),
    };
    // A valid unchanged read may not advance the cursor. Preserve the same version fence
    // for that case and for failures, without holding SQLite open during network I/O.
    const finish = (failure: "unavailable" | null) => {
      if (!publicPoll || (committedVersion !== undefined && !failure)) return Effect.void;
      return sql
        .withTransaction(
          Effect.gen(function* () {
            if (!hostActive()) return;
            const recorded = yield* recordCollectorAttempt(
              sub,
              null,
              committedVersion ?? cursor?.version ?? 0,
              startedAt,
              failure,
            );
            if (recorded && !failure) yield* sql.afterCommit(notifyObservationCommitted);
          }),
        )
        .pipe(Effect.orDie);
    };
    return yield* driver.collect(sub, cursor).pipe(
      Effect.provideService(ObservationFactSink, publicPoll ? tracked : bound.sink),
      Effect.ensuring(Effect.sync(bound.release)),
      Effect.tap(() => finish(null)),
      Effect.tapError(() => finish("unavailable")),
    );
  },
);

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
    const projectCurrent = yield* pinForgeProject(sub);
    const authority = applicablePrivateCollectionPolicy(definition, sub);
    const grant =
      authority === undefined ? null : yield* readExternalCollectionGrant(sub, authority);
    if (authority !== undefined && grant === null) return;
    const generation = grant?.generation ?? null;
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
      ...(grant && { publishedGeneration: grant.publishedGeneration }),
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
    const startedAt = hasCollectionAttempts(sub) ? DateTime.formatIso(yield* DateTime.now) : null;
    const { batch, checkpoint, calendarDelta, continueCollection } = yield* collect.pipe(
      Effect.timeout(budget.timeoutMs),
      Effect.tapError((error) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              if (projectCurrent && !(yield* projectCurrent)) return;
              const live =
                authority === undefined ||
                Equal.equals(yield* readExternalCollectionGrant(sub, authority), grant);
              // OAuth can invalidate its own credential before returning an authentication failure.
              if (generation !== null && (live || error._tag === "auth_failed"))
                yield* recordExternalCollectionOutcome(
                  sub,
                  generation,
                  cursor?.version ?? 0,
                  error._tag,
                  live ? "active" : "pending",
                );
              const retryAfterMs = error._tag === "rate_limited" ? error.retryAfterMs : undefined;
              if (!live || (startedAt === null && retryAfterMs === undefined)) return;
              const failure =
                error._tag === "invalid_config" &&
                (error.field === "listKey" || error.field === "regionKey")
                  ? "layout_changed"
                  : error._tag === "rate_limited" ||
                      error._tag === "auth_failed" ||
                      error._tag === "invalid_config"
                    ? error._tag
                    : "unavailable";
              yield* recordCollectorAttempt(
                sub,
                generation,
                cursor?.version ?? 0,
                startedAt,
                failure,
                retryAfterMs,
              );
            }),
          )
          .pipe(Effect.orDie),
      ),
    );
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const live = yield* readSubscriptionInTx(sub.subscriptionId);
        if (projectCurrent && !(yield* projectCurrent)) return;
        if (
          live?.status === "active" &&
          live.version === sub.version &&
          (yield* hasActiveOwningBotInTx(live))
        ) {
          if (
            authority !== undefined &&
            !Equal.equals(yield* readExternalCollectionGrant(live, authority), grant)
          )
            return;
          const source = yield* notificationSourceInTx(live, cursor, batch, calendarDelta);
          const receipt = yield* sink.commit(batch, cursor?.version ?? null);
          yield* recordConnectorNoticesInTx(source, live, batch, receipt);
          if (startedAt !== null)
            yield* recordCollectorAttempt(
              live,
              generation,
              receipt.cursor.version,
              startedAt,
              null,
            );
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
