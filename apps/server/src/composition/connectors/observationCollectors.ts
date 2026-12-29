import { calendarCheckpointHasWork } from "@exodus/connector-calendar/collector";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { makeSourceExtensions } from "../runtime/sourceExtensions.ts";
import { makeEditorTranslation } from "../runtime/editorTranslation.ts";
import { DocumentExecutor, layerDocumentExecutor } from "../../observation/documentExtensions.ts";
import { EditorTranslation } from "../../execution/context/editorDisclosure.ts";
import { calendarSourceDefinition } from "@exodus/connector-calendar/definition";
import {
  gmailConfigFromRecord,
  mailSourceDefinition,
  MAIL_DEFAULT_POLL_SECONDS,
} from "@exodus/connector-mail/definition";
import {
  issueSourceDefinition,
  issueCollectionConfig,
  resolveIssuePollIntervalMs,
} from "@exodus/connector-issue/definition";
import {
  newsSourceDefinition,
  newsCollectionConfig,
  newsPollIntervalMs,
} from "@exodus/connector-news/definition";
import {
  pullRequestSourceDefinition,
  pullRequestCollectionConfig,
  resolvePullRequestPollIntervalMs,
} from "@exodus/connector-pull-request/definition";
import { webhookSourceDefinition } from "@exodus/connector-webhook/definition";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { imapConfigFromRecord, type ObservationSubscription } from "@exodus/contracts/observation";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import {
  EnvironmentSourceRegistry,
  layerFromDefinitions,
  type ObservationCursor,
} from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";

import { drainAutomationFeed } from "../../automation/delivery/automationFeedConsumer.ts";
import {
  awaitsSubscriptionBaseline,
  readObservationLedgerBaselineState,
  readEntities,
  readObservationLedgerCursor,
} from "../../observation/feed/ObservationFeedLive.ts";
import {
  ObservationCollectorContributions,
  ObservationCollectorFailed,
  bindObservationCollection,
  mountObservationCollectors,
  selectObservationCollector,
  type PollObservationCollector,
  type PushObservationCollector,
} from "../../observation/collectorDriverRegistry.ts";
import { builtinObservationSourceDefinitions } from "../../observation/subscription/builtinSourceCatalog.ts";
import {
  canonicalObservationSourceKind,
  sourceKindAliases,
} from "../../observation/subscription/sourceKindSupport.ts";
import {
  activeCollectionOwnerFilter,
  readActiveSubscriptionInTx,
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
  hostObservationConfig,
  buildHostMemoryBatch,
  hostPerceptionSourceDefinition,
  makeHostTransitionCollector,
} from "../../host/perception/hostTransitionCollector.ts";
import { PhysicalResourceProjection } from "../../host/admission/PhysicalResourceProjection.ts";
import { HOST_POLL_INTERVAL_MS } from "../../host/perception/telemetry/HostResources.ts";
import { recordConnectorNoticesInTx } from "./connectorNotifications.ts";
import { NewsSource } from "../../observation/subscription/newsSource.ts";
import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import { ForgeSource } from "../../observation/subscription/forgeSource.ts";
import { makeForgeObservationCollectors } from "./forgeObservationCollectors.ts";
import { makeWorkflowWaitCollector } from "../runtime/workflowWaitCollector.ts";
import { makePollingNewsDriver, makeNewsSource } from "./newsObservationCollector.ts";
import {
  calendarCollectionConfig,
  CalendarObservationTransport,
  calendarPollIntervalMs,
  readCalendarCollectionCheckpoint,
} from "./calendarObservationCollector.ts";
import {
  CurrentFileSource,
  readCurrentFile,
  readEditorMaterial,
} from "../../workspace/files/observation/workspaceFilePreview.ts";
import { workspaceFileSourceDefinition } from "../../workspace/files/observation/workspaceFileSource.ts";
import {
  makeWorkspaceFileWatcher,
  WorkspaceFileWatchReadout,
} from "../../workspace/files/observation/workspaceFileWatch.ts";

import {
  gmailObservationCollector,
  GmailObservationTransport,
} from "./gmailObservationCollector.ts";
import { collectConnectorBatch, collectContributedPoll } from "./collectConnectorBatch.ts";
import { makeImapObservationCollector } from "./imapObservationCollector.ts";

const pollDefinitions = {
  host: hostPerceptionSourceDefinition,
  issue: issueSourceDefinition,
  pullRequest: pullRequestSourceDefinition,
  news: newsSourceDefinition,
  calendar: calendarSourceDefinition,
  mail: mailSourceDefinition,
};
const ingressDefinitions = [
  webhookSourceDefinition,
  ...builtinObservationSourceDefinitions.filter(
    (definition) =>
      definition.trustTier === "host_local" && definition !== hostPerceptionSourceDefinition,
  ),
];

class RegisteredCollectors extends Context.Service<
  RegisteredCollectors,
  ObservationCollectorContributions["Service"]
>()("@exodus/server/composition/connectors/observationCollectors/RegisteredCollectors") {}

export const layerObservationSources = Layer.unwrap(
  Effect.gen(function* () {
    const input = Option.getOrUndefined(
      yield* Effect.serviceOption(ObservationCollectorContributions),
    );
    const collectors = (input?.collectors ?? []).filter(
      (driver) => driver.definition.kind !== workspaceFileSourceDefinition.kind,
    );
    const polls = Object.values(pollDefinitions);
    const definitions = [...ingressDefinitions, workspaceFileSourceDefinition];
    for (const { definition } of collectors) {
      const kind = canonicalObservationSourceKind(definition.kind);
      const builtin = polls.find((item) => item.kind === kind);
      if (builtin && builtin !== definition)
        return yield* Effect.die(new Error("Conflicting observation definition: " + builtin.kind));
      // Direct commits omit the account, project and notification work of collectConnectorBatch.
      if (
        definition.privateExternalAccount ||
        (builtin && builtin !== hostPerceptionSourceDefinition)
      )
        return yield* Effect.die(
          new Error("Observation source requires a managed connector: " + kind),
        );
      definitions.push(definition);
    }
    for (const definition of polls) {
      if (!definitions.includes(definition)) definitions.push(definition);
    }
    return Layer.mergeAll(
      Layer.succeed(NewsSource, makeNewsSource()),
      layerFromDefinitions(definitions).pipe(Layer.orDie),
      Layer.succeed(RegisteredCollectors, { collectors }),
    );
  }),
);

const FEED_RETRY_MS = 5_000;
const CATCHUP_INTERVAL_MS = 10_000;
const CATCHUP_BURST = 6;
const CATCHUP_COOLDOWN_MS = 60_000;
export const observationPollDueAt = (last: number, interval: number, notBefore?: number) =>
  Math.max(last + interval, notBefore ?? -Infinity);
const hostTransition = makeHostTransitionCollector();
const collectHost = Effect.fn("ObservationCollectors.collectHost")(function* (
  sub: ObservationSubscription,
  cursor: ObservationCursor | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const host = yield* PhysicalResourceProjection;
  const config = hostObservationConfig(sub);
  if (!config) return;
  const input =
    config === "notices"
      ? { kind: "notices" as const, snapshot: yield* host.readNotices() }
      : { kind: "memory" as const, condition: config, history: yield* host.readMemoryHistory() };
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const live = yield* readActiveSubscriptionInTx(sub.subscriptionId, sub.version);
      if (!live) return;
      if (input.kind === "memory") {
        const previous = cursor ? (yield* readEntities(sub.subscriptionId))[0] : undefined;
        const batch = buildHostMemoryBatch({
          subscriptionId: sub.subscriptionId,
          subscriptionVersion: sub.version,
          activeSince: sub.updatedAt,
          cursor,
          condition: input.condition,
          history: input.history,
          previous: previous ?? null,
          observedAt: yield* DateTime.now,
        });
        if (!batch) return;
        const sink = yield* ObservationFactSink;
        const receipt = yield* sink.commit(batch, cursor?.version ?? null);
        yield* recordConnectorNoticesInTx("memory", live, batch, receipt);
        return;
      }
      const { snapshot } = input;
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
        activeSince: live.updatedAt,
        admissionEpoch: snapshot.epoch,
        cursor,
        notices: snapshot.notices.filter(({ noticeId }) => !seen.has(noticeId)),
        observedAt: yield* DateTime.now,
        ...(snapshot.retainedFromAt === undefined
          ? {}
          : { retainedFromAt: snapshot.retainedFromAt }),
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

class ForgeDrivers extends Context.Service<
  ForgeDrivers,
  Effect.Success<ReturnType<typeof makeForgeObservationCollectors>>
>()("@exodus/server/composition/connectors/observationCollectors/ForgeDrivers") {}

export const layerForgeObservation = Layer.effectContext(
  Effect.gen(function* () {
    const drivers = yield* makeForgeObservationCollectors();
    return Context.make(ForgeDrivers, drivers).pipe(Context.add(ForgeSource, drivers.source));
  }),
);

export const layerObservationCollectors = Layer.effectContext(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { baseDir } = yield* ServerConfig;
    const sink = yield* ObservationFactSink;
    const events = yield* OrchestrationEventStore;
    const host = yield* PhysicalResourceProjection;
    const scheduler = yield* Scheduler;
    const forge = yield* WorkflowForge;
    const drivers = yield* ForgeDrivers;
    const gmailDriver = gmailObservationCollector(yield* GmailObservationTransport);
    const calendarDriver = yield* CalendarObservationTransport;
    const newsDriver = yield* makePollingNewsDriver();
    const imapDriver = yield* makeImapObservationCollector();
    const collectWorkflowWaits = makeWorkflowWaitCollector(forge);
    const attempted = new Map<
      ObservationSubscriptionId,
      {
        version: number;
        startedAt: number;
        interval: number;
        continuations: number;
      }
    >();
    const builtInExtensions = yield* makeSourceExtensions({ namespace: "builtin" });
    const externalExtensions = yield* makeSourceExtensions({
      namespace: "external",
      reservedIds: new Set([workspaceFileSourceDefinition.kind, "workspace.current-file"]),
    });
    const executor = yield* DocumentExecutor;
    const translation = yield* makeEditorTranslation(externalExtensions, executor);
    const files = builtInExtensions.register(
      {
        id: workspaceFileSourceDefinition.kind,
        apiVersion: 1,
        activate: makeWorkspaceFileWatcher,
      },
      {},
    );
    const watch = yield* Effect.promise(files.ready);
    const currentFile = builtInExtensions.register(
      {
        id: "workspace.current-file",
        apiVersion: 1,
        activate: () => ({ readCurrentFile, readEditorMaterial }),
      },
      {},
    );
    type DriverContext = ObservationFactSink | PhysicalResourceProjection;
    const pushSessions = new Map<
      ObservationSubscriptionId,
      {
        version: number;
        driver: PushObservationCollector<DriverContext>;
        collection: ReturnType<typeof bindObservationCollection>;
      }
    >();
    const releasePush = (id: ObservationSubscriptionId) => {
      const session = pushSessions.get(id);
      if (!session) return Effect.void;
      session.collection.release();
      return session.driver.stop(id).pipe(
        Effect.provideService(ObservationFactSink, session.collection.sink),
        Effect.provideService(PhysicalResourceProjection, host),
        Effect.tap(() => Effect.sync(() => pushSessions.delete(id))),
      );
    };
    const stopForUpdate = (id: ObservationSubscriptionId) =>
      releasePush(id).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("Observation push collector stop failed", {
            subscriptionId: id,
            error,
          }).pipe(Effect.as(false)),
        ),
      );
    // Unregistering a scheduled callback is not a resource barrier: an admitted pass may still be unwinding.
    let closing = false;
    const hostActive = () => !closing;
    let inFlight: Fiber.Fiber<unknown, unknown> | undefined;
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        closing = true;
        if (inFlight) yield* Fiber.interrupt(inFlight);
        yield* Effect.forEach(
          pushSessions.keys(),
          (id) =>
            releasePush(id).pipe(
              Effect.interruptible,
              Effect.timeout(Duration.seconds(5)),
              Effect.retry({ times: 1 }),
              Effect.catchCause((cause) =>
                Effect.logError("Observation push collector shutdown failed", {
                  subscriptionId: id,
                  cause,
                }),
              ),
            ),
          { concurrency: 4, discard: true },
        );
        if (pushSessions.size > 0)
          return yield* Effect.die(
            new Error("Could not close " + pushSessions.size + " observation push session(s)."),
          );
      }),
    );
    const { collectors: contributions } = yield* RegisteredCollectors;
    const collectorFailed = (error: { readonly _tag: string }) =>
      new ObservationCollectorFailed({ detail: error._tag });
    const settle = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError(collectorFailed),
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(ObservationFactSink, sink),
      );
    const polls: Record<
      keyof typeof pollDefinitions,
      Omit<PollObservationCollector<PhysicalResourceProjection>, "lifecycle" | "definition">
    > = {
      host: {
        intervalMs: (sub) => (hostObservationConfig(sub) ? HOST_POLL_INTERVAL_MS : undefined),
        pace: "due",
        collect: (subscription, cursor) => settle(collectHost(subscription, cursor)),
      },
      issue: {
        intervalMs: (subscription) => {
          const config = issueCollectionConfig(subscription);
          return config === undefined ? undefined : resolveIssuePollIntervalMs(config);
        },
        pace: "interval",
        collect: (subscription, cursor) => {
          const config = issueCollectionConfig(subscription);
          return config === undefined
            ? Effect.void
            : settle(collectConnectorBatch(subscription, cursor, drivers.issue, config));
        },
      },
      pullRequest: {
        intervalMs: (subscription) => {
          const config = pullRequestCollectionConfig(subscription);
          return config === undefined ? undefined : resolvePullRequestPollIntervalMs(config);
        },
        pace: "interval",
        collect: (subscription, cursor) => {
          const config = pullRequestCollectionConfig(subscription);
          return config === undefined
            ? Effect.void
            : settle(collectConnectorBatch(subscription, cursor, drivers.pullRequest, config));
        },
      },
      news: {
        intervalMs: newsPollIntervalMs,
        pace: "interval",
        collect: (subscription, cursor) => {
          const config = newsCollectionConfig(subscription);
          return config === undefined
            ? Effect.void
            : settle(collectConnectorBatch(subscription, cursor, newsDriver, config));
        },
      },
      mail: {
        intervalMs: (subscription) =>
          gmailConfigFromRecord(subscription) === undefined &&
          imapConfigFromRecord(subscription) === undefined
            ? undefined
            : MAIL_DEFAULT_POLL_SECONDS * 1_000,
        pace: "interval",
        collect: (subscription, cursor) => {
          const gmail = gmailConfigFromRecord(subscription);
          if (gmail !== undefined)
            return settle(collectConnectorBatch(subscription, cursor, gmailDriver, gmail));
          const imap = imapConfigFromRecord(subscription);
          return imap === undefined
            ? Effect.void
            : settle(collectConnectorBatch(subscription, cursor, imapDriver, imap));
        },
      },
      calendar: {
        intervalMs: calendarPollIntervalMs,
        pace: "interval",
        collect: (subscription, cursor) => {
          const config = calendarCollectionConfig(subscription);
          return config === undefined
            ? Effect.void
            : settle(
                collectConnectorBatch(
                  subscription,
                  cursor,
                  calendarDriver,
                  config,
                  calendarDriver.collectCheckpoint,
                ),
              );
        },
      },
    };
    const builtinPolls = (Object.keys(pollDefinitions) as Array<keyof typeof pollDefinitions>).map(
      (key): PollObservationCollector<PhysicalResourceProjection> => ({
        lifecycle: "poll",
        definition: pollDefinitions[key],
        ...polls[key],
      }),
    );
    const dueHint = yield* ObservationPollDueHint;
    const workspaceFiles: PushObservationCollector<ObservationFactSink> = {
      lifecycle: "push",
      definition: workspaceFileSourceDefinition,
      isCurrent: watch.isCurrent,
      start: (subscription) =>
        watch
          .start(
            subscription,
            {
              readBaselineState: readObservationLedgerBaselineState,
              readCursor: readObservationLedgerCursor,
              readSubscription: readSubscriptionInTx,
            },
            { onLoss: dueHint?.invalidate ?? Effect.void },
          )
          .pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.mapError(
              (error) =>
                new ObservationCollectorFailed({
                  detail:
                    error._tag === "WorkspaceFileWatchRejected"
                      ? error.detail
                      : "Workspace file watch could not be started.",
                }),
            ),
          ),
      stop: (subscriptionId) =>
        watch
          .stop(subscriptionId)
          .pipe(Effect.mapError(() => new ObservationCollectorFailed({ detail: "stop failed" }))),
    };
    const { mounted, ambiguous } = mountObservationCollectors<DriverContext>({
      workspaceFiles,
      builtinPolls,
      contributions,
    });
    if (ambiguous.length > 0) {
      return yield* Effect.die(
        new Error("Ambiguous observation collectors: " + ambiguous.join(", ")),
      );
    }
    const registry = yield* EnvironmentSourceRegistry;
    for (const { definition } of mounted) {
      if (!registry.definitions.includes(definition))
        return yield* Effect.die(
          new Error("Unregistered observation collector: " + definition.kind),
        );
    }
    const pollDrivers = mounted.filter((driver) => driver.lifecycle === "poll");
    const pushDrivers = mounted.filter((driver) => driver.lifecycle === "push");
    const polledKinds = pollDrivers.flatMap((collector) =>
      sourceKindAliases(collector.definition.kind),
    );
    const pushKinds = pushDrivers.flatMap((collector) =>
      sourceKindAliases(collector.definition.kind),
    );
    const readLive = (subscriptionId: ObservationSubscriptionId) =>
      sql
        .withTransaction(readActiveSubscriptionInTx(subscriptionId))
        .pipe(NodeSqliteClient.readOnly);

    const collect = Effect.fn("ObservationCollectors.collect")(function* (
      sub: ObservationSubscription,
    ) {
      const driver = selectObservationCollector(sub.sourceKind, pollDrivers);
      if (driver === undefined || driver.lifecycle !== "poll") return Number.POSITIVE_INFINITY;
      if (driver.definition.acceptsConfig?.(sub) === false) return Number.POSITIVE_INFINITY;
      const interval = driver.intervalMs(sub);
      if (interval === undefined) return Number.POSITIVE_INFINITY;
      const cursor = yield* readObservationLedgerCursor(sub.subscriptionId);
      const run = () => {
        if (!contributions.some((candidate) => candidate === driver))
          return driver.collect(sub, cursor);
        return collectContributedPoll(sub, cursor, driver, sink, hostActive).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        );
      };
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      if (driver.pace !== "interval") {
        yield* run();
        return now + interval;
      }
      const prior = attempted.get(sub.subscriptionId);
      const current = prior?.version === sub.version ? prior : undefined;
      const [backoff] = yield* sql<{ notBefore: number; failure: string | null }>`
        SELECT b.not_before_ms AS notBefore, b.failure FROM exodus_observation_collector_backoff b
        WHERE b.subscription_id = ${sub.subscriptionId} AND b.subscription_version = ${sub.version}
          AND (b.account_generation IS NULL OR EXISTS (
            SELECT 1 FROM exodus_external_accounts a
            WHERE a.credential_scope_key = ${sub.credentialScopeKey}
              AND a.status = 'active' AND a.secret_generation = b.account_generation
          ))
      `;
      // Keep the last good list and its cursor until an explicit repair advances the version.
      if (backoff?.failure === "layout_changed") return Number.POSITIVE_INFINITY;
      const last = Math.max(
        current?.startedAt ?? -Infinity,
        cursor === null || awaitsSubscriptionBaseline(cursor)
          ? -Infinity
          : Date.parse(cursor.syncedAt),
      );
      const checkpoint =
        current === undefined &&
        cursor !== null &&
        driver.definition.kind === calendarSourceDefinition.kind
          ? yield* readCalendarCollectionCheckpoint(sub.subscriptionId, cursor.version)
          : null;
      const pace =
        current?.interval ??
        ((checkpoint && calendarCheckpointHasWork(checkpoint)) ||
        (cursor !== null &&
          cursor.coveredThroughAt === null &&
          driver.definition.kind === mailSourceDefinition.kind &&
          (gmailConfigFromRecord(sub) !== undefined || imapConfigFromRecord(sub) !== undefined))
          ? CATCHUP_INTERVAL_MS
          : interval);
      const dueAt = observationPollDueAt(last, pace, backoff?.notBefore);
      if (now < dueAt) return dueAt;
      const next = { version: sub.version, startedAt: now, interval, continuations: 0 };
      attempted.set(sub.subscriptionId, next);
      if (yield* run()) {
        if ((current?.continuations ?? 0) < CATCHUP_BURST) {
          next.interval = CATCHUP_INTERVAL_MS;
          next.continuations = (current?.continuations ?? 0) + 1;
        } else {
          next.interval = Math.min(interval, CATCHUP_COOLDOWN_MS);
        }
      }
      return DateTime.toEpochMillis(yield* DateTime.now) + next.interval;
    });

    const supervisePush = Effect.fn("ObservationCollectors.supervisePush")(function* () {
      if (pushKinds.length === 0) return;
      const rows = yield* sql<{
        subscriptionId: ObservationSubscriptionId;
        status: "active" | "paused";
      }>`
        SELECT subscription_id AS subscriptionId, status FROM exodus_observation_subscriptions
        WHERE status IN ('active', 'paused') AND source_kind IN ${sql.in(pushKinds)}
          AND ${activeCollectionOwnerFilter(sql)}
        ORDER BY subscription_id
      `;
      const active = rows.filter(({ status }) => status === "active");
      const live = new Set(active.map(({ subscriptionId }) => subscriptionId));
      watch.pruneReceipts(live, new Set(rows.map(({ subscriptionId }) => subscriptionId)));
      for (const subscriptionId of pushSessions.keys()) {
        if (!live.has(subscriptionId)) yield* stopForUpdate(subscriptionId);
      }
      for (const { subscriptionId } of active) {
        const sub = yield* readLive(subscriptionId);
        if (sub === undefined) continue;
        const driver = selectObservationCollector(sub.sourceKind, pushDrivers);
        if (driver?.lifecycle !== "push") continue;
        const current = pushSessions.get(subscriptionId);
        if (driver.definition.acceptsConfig?.(sub) === false) {
          if (current) yield* stopForUpdate(subscriptionId);
          continue;
        }
        if (
          current?.version === sub.version &&
          current.collection.isActive() &&
          current.driver === driver &&
          (!driver.isCurrent || (yield* driver.isCurrent(sub)))
        )
          continue;
        if (current && !(yield* stopForUpdate(subscriptionId))) continue;
        const collection = bindObservationCollection(sink, sub, hostActive);
        yield* Effect.uninterruptibleMask((restore) =>
          restore(driver.start(sub)).pipe(
            Effect.provideService(ObservationFactSink, collection.sink),
            Effect.onError(() => Effect.sync(collection.release)),
            Effect.tap(() =>
              Effect.sync(() => {
                pushSessions.set(subscriptionId, { version: sub.version, driver, collection });
              }),
            ),
          ),
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Observation push collector start failed", { subscriptionId, error }),
          ),
        );
      }
    });

    const collectSubscriptions = Effect.fn("ObservationCollectors.collectSubscriptions")(
      function* () {
        yield* supervisePush().pipe(Effect.provideService(PhysicalResourceProjection, host));
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        if (dueHint !== undefined && (yield* dueHint.isIdle(nowMs))) return;
        const version = dueHint === undefined ? 0 : yield* dueHint.version;
        if (polledKinds.length === 0) {
          if (dueHint !== undefined)
            yield* dueHint.record(version, Number.POSITIVE_INFINITY, nowMs);
          return;
        }
        const active = yield* sql<{ subscriptionId: ObservationSubscriptionId; version: number }>`
      SELECT subscription_id AS subscriptionId, version FROM exodus_observation_subscriptions
      WHERE status = 'active' AND source_kind IN ${sql.in(polledKinds)}
        AND ${activeCollectionOwnerFilter(sql)}
      ORDER BY subscription_id
    `;
        const ids = new Set(active.map(({ subscriptionId }) => subscriptionId));
        for (const id of attempted.keys()) if (!ids.has(id)) attempted.delete(id);
        // A poll shares host reads only. Each subscription still validates and commits independently.
        const notices = yield* Effect.cached(Effect.suspend(host.readNotices));
        const memory = yield* Effect.cached(Effect.suspend(host.readMemoryHistory));
        const nextDueAts = yield* Effect.forEach(
          active,
          ({ subscriptionId, version: subscriptionVersion }) =>
            Effect.gen(function* () {
              // Only interval drivers enter attempted. Cursor and backoff can delay this
              // lower bound, never advance it. A new version always goes through readLive.
              const attempt = attempted.get(subscriptionId);
              if (attempt?.version === subscriptionVersion) {
                const earliest = observationPollDueAt(attempt.startedAt, attempt.interval);
                if (nowMs < earliest) return earliest;
              }
              const sub = yield* readLive(subscriptionId);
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
        ).pipe(
          Effect.provideService(PhysicalResourceProjection, {
            ...host,
            readNotices: () => notices,
            readMemoryHistory: () => memory,
          }),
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
    yield* scheduler.register(
      "observation-subscriptions",
      Effect.withFiber((fiber) => {
        if (closing || inFlight) return Effect.void;
        inFlight = fiber;
        return collectSubscriptions().pipe(
          Effect.provideService(ObservationFactSink, sink),
          Effect.provideService(OrchestrationEventStore, events),
          Effect.ensuring(
            Effect.sync(() => {
              inFlight = undefined;
            }),
          ),
        );
      }),
    );
    yield* scheduler.register("workflow-pull-request-observation", collectWorkflowWaitsDue());
    yield* registerAutomation();
    const activeFileSource = Effect.tryPromise({
      try: currentFile.ready,
      catch: () => new ObservationCollectorFailed({ detail: "Current file source unavailable" }),
    }).pipe(Effect.option);
    return Context.make(WorkspaceFileWatchReadout, { readReceipt: watch.readReceipt }).pipe(
      Context.add(EditorTranslation, translation),
      Context.add(CurrentFileSource, {
        read: Effect.fn("CurrentFileSource.read")(function* (input) {
          const source = yield* activeFileSource;
          if (Option.isNone(source)) return { state: "unavailable" } as const;
          return yield* source.value.readCurrentFile(input);
        }),
        readDisclosure: Effect.fn("CurrentFileSource.readDisclosure")(function* (input) {
          const source = yield* activeFileSource;
          if (Option.isNone(source)) return null;
          return yield* source.value.readEditorMaterial(input, baseDir);
        }),
      }),
    );
  }),
).pipe(Layer.provideMerge(layerDocumentExecutor));
