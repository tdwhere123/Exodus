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
  resolveIssuePollIntervalMs,
} from "@exodus/connector-issue/definition";
import { newsSourceDefinition } from "@exodus/connector-news/definition";
import {
  pullRequestSourceDefinition,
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
  readObservationLedgerBaselineState,
  readObservationLedgerCursor,
} from "../../observation/feed/ObservationFeedLive.ts";
import {
  ObservationCollectorContributions,
  ObservationCollectorFailed,
  mountObservationCollectors,
  selectObservationCollector,
  type PollObservationCollector,
  type PushObservationCollector,
} from "../../observation/collectorDriverRegistry.ts";
import { builtinObservationSourceDefinitions } from "../../observation/subscription/builtinSourceCatalog.ts";
import { sourceKindAliases } from "../../observation/subscription/sourceKindSupport.ts";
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
import { PhysicalResourceProjection } from "../../host/admission/PhysicalResourceProjection.ts";
import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import {
  issueCollectionConfig,
  makeForgeObservationCollectors,
  pullRequestCollectionConfig,
} from "./forgeObservationCollectors.ts";
import { makeWorkflowWaitCollector } from "../runtime/workflowWaitCollector.ts";
import {
  newsCollectionConfig,
  NewsObservationTransport,
  newsPollIntervalMs,
} from "./newsObservationCollector.ts";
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
import { collectConnectorBatch } from "./collectConnectorBatch.ts";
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
    for (const driver of collectors) {
      const builtin = polls.find(({ kind }) => kind === driver.definition.kind);
      if (builtin && builtin !== driver.definition)
        return yield* Effect.die(new Error("Conflicting observation definition: " + builtin.kind));
      definitions.push(driver.definition);
    }
    for (const definition of polls) {
      if (!definitions.includes(definition)) definitions.push(definition);
    }
    return Layer.merge(
      layerFromDefinitions(definitions).pipe(Layer.orDie),
      Layer.succeed(RegisteredCollectors, { collectors }),
    );
  }),
);

const HOST_POLL_INTERVAL_MS = 5_000;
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

export const layerObservationCollectors = Layer.effectContext(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { baseDir } = yield* ServerConfig;
    const sink = yield* ObservationFactSink;
    const host = yield* PhysicalResourceProjection;
    const scheduler = yield* Scheduler;
    const forge = yield* WorkflowForge;
    const drivers = yield* makeForgeObservationCollectors();
    const gmailDriver = gmailObservationCollector(yield* GmailObservationTransport);
    const calendarDriver = yield* CalendarObservationTransport;
    const newsDriver = yield* NewsObservationTransport;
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
    const pushSessions = new Map<
      ObservationSubscriptionId,
      { version: number; driver: PushObservationCollector<ObservationFactSink> }
    >();
    const releasePush = (
      id: ObservationSubscriptionId,
      driver: PushObservationCollector<ObservationFactSink>,
    ) =>
      driver.stop(id).pipe(
        Effect.provideService(ObservationFactSink, sink),
        Effect.tap(() => Effect.sync(() => pushSessions.delete(id))),
      );
    const stopForUpdate = (
      id: ObservationSubscriptionId,
      driver: PushObservationCollector<ObservationFactSink>,
    ) =>
      releasePush(id, driver).pipe(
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
    let inFlight: Fiber.Fiber<unknown, unknown> | undefined;
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        closing = true;
        if (inFlight) yield* Fiber.interrupt(inFlight);
        yield* Effect.forEach(
          pushSessions,
          ([id, { driver }]) =>
            releasePush(id, driver).pipe(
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
        Effect.provideService(PhysicalResourceProjection, host),
      );
    const polls: Record<
      keyof typeof pollDefinitions,
      Omit<PollObservationCollector, "lifecycle" | "definition">
    > = {
      host: {
        intervalMs: () => HOST_POLL_INTERVAL_MS,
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
      (key): PollObservationCollector => ({
        lifecycle: "poll",
        definition: pollDefinitions[key],
        ...polls[key],
      }),
    );
    const workspaceFiles: PushObservationCollector = {
      lifecycle: "push",
      definition: workspaceFileSourceDefinition,
      start: (subscription) =>
        watch
          .start(subscription, {
            readBaselineState: readObservationLedgerBaselineState,
            readCursor: readObservationLedgerCursor,
            readSubscription: readSubscriptionInTx,
          })
          .pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(ObservationFactSink, sink),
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
    const { mounted, ambiguous } = mountObservationCollectors({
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
        .withTransaction(
          Effect.gen(function* () {
            const live = yield* readSubscriptionInTx(subscriptionId);
            return live?.status === "active" && (yield* hasActiveOwningBotInTx(live))
              ? live
              : undefined;
          }),
        )
        .pipe(NodeSqliteClient.readOnly);

    const collect = Effect.fn("ObservationCollectors.collect")(function* (
      sub: ObservationSubscription,
    ) {
      const driver = selectObservationCollector(sub.sourceKind, pollDrivers);
      if (driver === undefined || driver.lifecycle !== "poll") return Number.POSITIVE_INFINITY;
      const interval = driver.intervalMs(sub);
      if (interval === undefined) return Number.POSITIVE_INFINITY;
      const cursor = yield* readObservationLedgerCursor(sub.subscriptionId);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      if (driver.pace !== "interval") {
        yield* driver.collect(sub, cursor);
        return now + interval;
      }
      const prior = attempted.get(sub.subscriptionId);
      const current = prior?.version === sub.version ? prior : undefined;
      const [backoff] = yield* sql<{ notBefore: number }>`
        SELECT b.not_before_ms AS notBefore FROM exodus_observation_collector_backoff b
        WHERE b.subscription_id = ${sub.subscriptionId} AND b.subscription_version = ${sub.version}
          AND (b.account_generation IS NULL OR EXISTS (
            SELECT 1 FROM exodus_external_accounts a
            WHERE a.credential_scope_key = ${sub.credentialScopeKey}
              AND a.status = 'active' AND a.secret_generation = b.account_generation
          ))
      `;
      const last = Math.max(
        current?.startedAt ?? -Infinity,
        cursor === null ? -Infinity : Date.parse(cursor.syncedAt),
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
      if (yield* driver.collect(sub, cursor)) {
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
          AND ${activeOwningBotsFilter(sql)}
        ORDER BY subscription_id
      `;
      const active = rows.filter(({ status }) => status === "active");
      const live = new Set(active.map(({ subscriptionId }) => subscriptionId));
      watch.pruneReceipts(live, new Set(rows.map(({ subscriptionId }) => subscriptionId)));
      for (const [subscriptionId, { driver }] of pushSessions) {
        if (!live.has(subscriptionId)) yield* stopForUpdate(subscriptionId, driver);
      }
      for (const { subscriptionId } of active) {
        const sub = yield* readLive(subscriptionId);
        if (sub === undefined) continue;
        const driver = selectObservationCollector(sub.sourceKind, pushDrivers);
        if (driver?.lifecycle !== "push") continue;
        const current = pushSessions.get(subscriptionId);
        if (current?.version === sub.version && current.driver === driver) continue;
        if (current && !(yield* stopForUpdate(subscriptionId, current.driver))) continue;
        yield* Effect.uninterruptibleMask((restore) =>
          restore(driver.start(sub)).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                pushSessions.set(subscriptionId, { version: sub.version, driver });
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

    const dueHint = yield* ObservationPollDueHint;
    const collectSubscriptions = Effect.fn("ObservationCollectors.collectSubscriptions")(
      function* () {
        yield* supervisePush();
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        if (dueHint !== undefined && (yield* dueHint.isIdle(nowMs))) return;
        const version = dueHint === undefined ? 0 : yield* dueHint.version;
        if (polledKinds.length === 0) {
          if (dueHint !== undefined)
            yield* dueHint.record(version, Number.POSITIVE_INFINITY, nowMs);
          return;
        }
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
    yield* scheduler.register(
      "observation-subscriptions",
      Effect.withFiber((fiber) => {
        if (closing || inFlight) return Effect.void;
        inFlight = fiber;
        return collectSubscriptions().pipe(
          Effect.provideService(ObservationFactSink, sink),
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
