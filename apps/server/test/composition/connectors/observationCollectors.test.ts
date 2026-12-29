// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synthetic CalDAV registry digest.
import * as NodeCrypto from "node:crypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeCalendarCollectorDriver } from "@exodus/connector-calendar/collector";
import {
  calendarSourceDefinition,
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
} from "@exodus/connector-calendar/definition";
import {
  NEWS_DEFAULT_POLL_INTERVAL_SECONDS,
  newsSourceDefinition,
  normalizeNewsFilterDigest,
} from "@exodus/connector-news/definition";
import {
  makeNewsSource,
  NewsObservationTransport,
} from "../../../src/composition/connectors/newsObservationCollector.ts";
import type { NewsFeedExchange } from "@exodus/connector-news/collector";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { makeExternalAccountHandlers } from "../../../src/transport/ws/handlers/externalAccountHandlers.ts";
import { EXODUS_OBSERVATION_SOURCE_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import { encodeRegistryConfig } from "@exodus/shared/observation/registryConfig";
import { NewsSource, queryNewsSource } from "../../../src/observation/subscription/newsSource.ts";
import {
  ObservationCrud,
  layerObservationCrud,
} from "../../../src/automation/rule/observationCrudService.ts";
import * as CommandAdmission from "../../../src/execution/binding/CommandAdmission.ts";
import * as EffectOutbox from "../../../src/execution/outbox/EffectOutbox.ts";
import { CalendarObservationTransport } from "../../../src/composition/connectors/calendarObservationCollector.ts";
import {
  ObservationInstant,
  IMAP_CONNECTOR_KIND,
  IMAP_READONLY_SCOPE,
  normalizeImapFilter,
} from "@exodus/contracts/observation";
import {
  dispatchDisclosureCommand,
  verifyLiveSourceDisclosureInTx,
} from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import { readSnapshotInTx } from "../../../src/observation/awareness/observationProjectionRows.ts";
import * as ObservationQuery from "../../../src/observation/awareness/observationQuery.ts";
import { GrantSourceDisclosureCommand } from "@exodus/contracts/automation";
import {
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
} from "../../access/session/Authorization.testkit.ts";
import {
  createSubscription,
  setSubscriptionStatus,
  updateSubscription,
} from "../../../src/observation/subscription/subscriptionCrud.ts";
import {
  batch,
  externalKind,
  seedPrivateWorkflowRule,
} from "../../observation/truth/observationLedger.testkit.ts";
import {
  ObservationProcessGeneration,
  readSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { reconcileObservationSubscriptionsOnStartup } from "../../../src/automation/delivery/observationRecovery.ts";
import { observeWorkerStarts, workerServices } from "./observationWorker.testkit.ts";
import { AutomationGrants } from "../../../src/automation/grant/automationGrants.ts";
import { ObservationChangeFeed } from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";
import * as Schema from "effect/Schema";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { SecretResolver } from "@exodus/secret-provider-core/server/SecretResolver";
import { ImapObservationTransport } from "../../../src/composition/connectors/imapObservationCollector.ts";
import { OutboundDnsLookup } from "../../../src/platform/http/outboundUrlGuard.ts";

import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as PlatformCrypto from "@effect/platform-node/NodeCrypto";
import {
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  mailSourceDefinition,
  normalizeMailFilter,
} from "@exodus/connector-mail/definition";
import type { GmailExchange } from "@exodus/connector-mail/gmail-sync";
import { issueSourceDefinition } from "@exodus/connector-issue/definition";
import { pullRequestSourceDefinition } from "@exodus/connector-pull-request/definition";
import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import {
  BotId,
  NonNegativeInt,
  EntityVersion,
  RequestId,
  type SourceId,
  ObservationSubscriptionId,
  ObservationRuleId,
  PositiveInt,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import {
  IssueTrackerKind,
  PullRequestState,
  type OrchestrationProjectShell,
} from "@exodus/contracts/workspace";
import {
  defineEnvironmentSource,
  defineRegistrySource,
  EnvironmentSourceRegistry,
  ObservationSourceKind,
} from "@exodus/observation-core/source";
import type {
  ForgeObservationCredential,
  SourceControlDriverInstance,
} from "@exodus/source-control-core/server/driver";
import type {
  IssueTrackerApi,
  TrackerIssueDetail,
} from "@exodus/source-control-core/server/IssueTracker";
import type {
  ProviderChangeRequestActivity,
  ProviderChangeRequestDetail,
  PullRequestProviderApi,
} from "@exodus/source-control-core/server/PullRequestProvider";
import { driver as github } from "@exodus/source-control-github/server/driver";
import { fakeSourceControlDriverInstance } from "@exodus/source-control-testing/fakeSourceControlDriver";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  ExternalAccountRegistry,
  layer as externalAccountRegistryLayer,
} from "../../../src/access/secrets/externalAccountRegistry.ts";
import {
  externalAccountCredentialScopeKey,
  OAuthTokenManager,
} from "../../../src/access/secrets/oauthTokenManager.ts";
import { GmailObservationTransport } from "../../../src/composition/connectors/gmailObservationCollector.ts";
import { ServerSecretStore } from "../../../src/access/secrets/ServerSecretStore.ts";
import { setDeletionBarrierInTx } from "../../../src/bot/lifecycle/lifecycleStore.ts";
import {
  ObservationCollectorContributions,
  ObservationCollectorFailed,
  type PollObservationCollector,
  type PushObservationCollector,
} from "../../../src/observation/collectorDriverRegistry.ts";
import {
  WORKSPACE_FILE_FACT_LIMIT,
  workspaceFileFilterDigest,
  workspaceFileSourceDefinition,
  workspaceFileTargetKey,
} from "../../../src/workspace/files/observation/workspaceFileSource.ts";
import { WorkspaceFileWatchReadout } from "../../../src/workspace/files/observation/workspaceFileWatch.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import {
  layerObservationCollectors,
  layerForgeObservation,
  layerObservationSources,
} from "../../../src/composition/connectors/observationCollectors.ts";
import {
  fromEntries,
  SourceControlDrivers,
} from "../../../src/composition/drivers/sourceControlBuiltInDrivers.ts";
import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  PhysicalResourceProjection,
  type PhysicalResourceAdmissionProjectionSnapshot,
} from "../../../src/host/admission/PhysicalResourceProjection.ts";
import { hostPerceptionSourceDefinition } from "../../../src/host/perception/hostTransitionCollector.ts";
import { HOST_POLL_INTERVAL_MS } from "../../../src/host/perception/telemetry/HostResources.ts";
import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../src/observation/feed/ObservationFeedLive.ts";
import * as DueHint from "../../../src/platform/clock/DueHint.ts";
import { Scheduler, layer as liveScheduler } from "../../../src/platform/clock/Scheduler.ts";
import { ObservationPollDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import { ServerActivation } from "../../../src/platform/lifecycle/serverActivation.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import { RepositoryIdentityResolver } from "../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as IssueTrackerBindings from "../../../src/workspace/source-control/issue/IssueTrackerBindings.ts";
import { pullRequestReadScopeKey } from "../../../src/workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import { unavailable, WorkflowForge } from "../../../src/workflow/observation/WorkflowForge.ts";

const at = "2026-11-27T00:00:00.000Z";
const projectId = ProjectId.make("collector-project");
const project: OrchestrationProjectShell = {
  id: projectId,
  title: "Exodus",
  workspaceRoot: "/test/acme/exodus",
  repositoryIdentity: {
    canonicalKey: "github.com/acme/exodus",
    owner: "acme",
    name: "exodus",
    provider: github.kind,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/acme/exodus.git",
    },
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: at,
  updatedAt: at,
};
const activeScope = pullRequestReadScopeKey({ projectId, credentialFingerprint: "current" });

const issueConfigJson = JSON.stringify({
  tracker: "github",
  host: "github.com",
  scope: "acme/exodus",
  issueKey: "42",
});
const prConfigJson = JSON.stringify({
  host: "github.com",
  repository: "acme/exodus",
  number: 42,
});
const issueFilterDigest = issueSourceDefinition.normalizeFilter({
  tracker: IssueTrackerKind.make("github"),
  host: "github.com",
  scope: "acme/exodus",
  issueKey: "42",
});
const prFilterDigest = pullRequestSourceDefinition.normalizeFilter({
  host: "github.com",
  repository: "acme/exodus",
  number: PositiveInt.make(42),
});

const issueDetail: TrackerIssueDetail = {
  key: "42",
  displayKey: "#42",
  title: "Collect issue",
  url: "https://github.com/acme/exodus/issues/42",
  author: null,
  state: { name: "Open", category: "open" },
  createdAt: at,
  updatedAt: at,
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  body: "",
  viewer: null,
  viewerPermissions: {
    setState: false,
    comment: false,
    edit: false,
    labels: false,
    assignees: false,
  },
  states: [],
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
};

const prDetail: ProviderChangeRequestDetail = {
  number: 42,
  title: "Pull request #42",
  url: "https://github.com/acme/exodus/pull/42",
  author: { login: "alice", name: "Alice", avatarUrl: null },
  headBranch: "feat/pr-42",
  baseBranch: "main",
  state: PullRequestState.make("open"),
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 1,
  createdAt: at,
  updatedAt: at,
  closedAt: null,
  mergedAt: null,
  reviewRequestLogins: [],
  labels: [],
  reviewDecision: "review-required",
  checksState: "passing",
  headSha: "1111111111111111111111111111111111111111",
  body: "",
  changedFiles: 1,
  reviewers: [],
  checks: [],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: true,
    verdicts: [],
    requestReviewers: false,
  },
};

const prActivity: ProviderChangeRequestActivity = {
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreadsTruncated: false,
  reviewThreads: [],
  commits: [],
};

const hostResources: HostResourcesSnapshot = {
  epoch: "epoch-1",
  revision: 1,
  sampledAt: DateTime.toEpochMillis(DateTime.makeUnsafe(at)),
  freshness: { status: "fresh", maxStalenessMs: 10_000 },
  measurementScope: {
    containment: "host_only",
    cgroupPath: null,
    memoryDomain: "host_mem_available",
  },
  provenance: {
    cpuUtilization: "os_sysinfo",
    cpuCount: "os_sysinfo",
    availableMemoryBytes: "proc_meminfo",
    totalMemoryBytes: "os_sysinfo",
    cgroupHeadroom: "unknown",
  },
  cpuUtilization: 0.25,
  cpuCount: 4,
  availableMemoryBytes: 8_000_000_000,
  totalMemoryBytes: 16_000_000_000,
};

const hostSnapshot: PhysicalResourceAdmissionProjectionSnapshot = {
  hostResources,
  epoch: "epoch-1",
  revision: 1,
  reservedBytes: 0,
  availableBytes: 8_000_000_000,
  operations: [],
  notices: [],
};

const seedBot = Effect.fn("ObservationCollectorsTest.seedBot")(function* (
  botId: BotId,
  lifecycle: "active" | "archived" | "deleting" | "deleted",
  deletionBarrierAt: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
      version, created_at, updated_at
    ) VALUES (
      ${botId}, ${`Bot ${botId}`}, NULL, '#22aa88', ${lifecycle}, ${deletionBarrierAt}, 0,
      1, ${at}, ${at}
    )
  `;
});

const seedSubscription = Effect.fn("ObservationCollectorsTest.seedSubscription")(function* (input: {
  readonly filterDigest?: string;
  readonly subscriptionId: string;
  readonly sourceKind: string;
  readonly ownerKind: "user_private" | "project" | "bot_private";
  readonly ownerId: string;
  readonly projectId: ProjectId | null;
  readonly exclusiveBotId: BotId | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  const isIssue = input.sourceKind === issueSourceDefinition.kind;
  const isPr = input.sourceKind === pullRequestSourceDefinition.kind;
  const targetKey = isIssue
    ? issueConfigJson
    : isPr
      ? prConfigJson
      : hostPerceptionSourceDefinition.normalizeTarget({});
  const filterDigest =
    input.filterDigest ?? (isIssue ? issueFilterDigest : isPr ? prFilterDigest : "host-perception");
  const credScope = isIssue || isPr ? activeScope : "host:local";
  if (input.projectId === project.id)
    yield* sql`
    INSERT OR IGNORE INTO exodus_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES (${project.id},${project.title},${project.workspaceRoot},'[]',${at},${at})`;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, project_id, exclusive_bot_id, status, version, created_at, updated_at
    ) VALUES (
      ${input.subscriptionId}, ${input.sourceKind}, ${targetKey}, ${credScope}, ${filterDigest},
      ${input.ownerKind}, ${input.ownerId}, ${input.projectId}, ${input.exclusiveBotId},
      'active', 1, ${at}, ${at}
    )
  `;
});

function buildCollectorTestHarness(options?: {
  readonly push?: readonly PushObservationCollector<ObservationFactSink>[];
  readonly poll?: PollObservationCollector<ObservationFactSink>;
  readonly database?: SqlClient.SqlClient;
  readonly activateLiveScheduler?: Effect.Effect<void>;
  readonly onGetIssue?: (
    input: Parameters<IssueTrackerApi["getIssue"]>[0],
  ) => Effect.Effect<TrackerIssueDetail>;
  readonly onGetPr?: (
    input: Parameters<PullRequestProviderApi["getChangeRequest"]>[0],
  ) => Effect.Effect<ProviderChangeRequestDetail>;
  readonly onReadHost?: PhysicalResourceProjection["Service"]["readNotices"];
  readonly readMemoryHistory?: PhysicalResourceProjection["Service"]["readMemoryHistory"];
  readonly pollDueHint?: DueHint.DueHint;
  readonly news?: typeof NewsObservationTransport.Service;
  readonly gmail?: GmailExchange;
  readonly calendar?: typeof CalendarObservationTransport.Service;
  readonly imap?: typeof ImapObservationTransport.Service;
  readonly readFixtureSecret?: ServerSecretStore["Service"]["get"];
}) {
  const registered = new Map<string, Effect.Effect<void>>();
  const lease: ForgeObservationCredential = { fingerprint: "current", use: (op) => op };
  const calls = { issueReads: 0, prReads: 0, hostReads: 0 };
  const instance = {
    ...fakeSourceControlDriverInstance(github.kind, {
      pullRequests: {
        getViewer: () => Effect.die("Unexpected pull request viewer read"),
        listChangeRequests: () => Effect.die("Unexpected pull request list"),
        getChangeRequest: (input) => {
          calls.prReads += 1;
          return options?.onGetPr ? options.onGetPr(input) : Effect.succeed(prDetail);
        },
        getChangeRequestActivity: () => Effect.succeed(prActivity),
      },
    }),
    issues: {
      kind: IssueTrackerKind.make("github"),
      capabilities: {
        create: false,
        edit: false,
        comment: false,
        labels: false,
        assignees: false,
        reactions: false,
        templates: false,
        linkedPullRequests: false,
        events: false,
        search: false,
      },
      getViewer: () => Effect.die("Unexpected issue viewer read"),
      getComments: () => Effect.die("Unexpected issue comment read"),
      listIssues: () => Effect.die("Unexpected issue list"),
      getIssue: (input) => {
        calls.issueReads += 1;
        return options?.onGetIssue ? options.onGetIssue(input) : Effect.succeed(issueDetail);
      },
    },
    observationCredential: () => Effect.succeed(lease),
  } satisfies SourceControlDriverInstance;

  const dbLayer = options?.database
    ? Layer.succeed(SqlClient.SqlClient, options.database)
    : Sqlite.layerMemory.pipe(Layer.provide(layerSqliteMigrator));
  const sourcesLayer = layerObservationSources.pipe(
    Layer.provide(
      Layer.succeed(ObservationCollectorContributions, {
        collectors: [...(options?.push ?? []), ...(options?.poll ? [options.poll] : [])],
      }),
    ),
  );
  const sinkLayer = Layer.merge(ObservationFactSinkLive.layer, ObservationFeedLive.layer).pipe(
    Layer.provideMerge(Layer.mergeAll(OrchestrationEventStore.layer, sourcesLayer)),
  );
  const schedulerLayer = Layer.succeed(Scheduler, {
    register: <E, R>(name: string, runDueWork: Effect.Effect<void, E, R>) =>
      Effect.gen(function* () {
        const ctx = yield* Effect.context<R>();
        registered.set(name, runDueWork.pipe(Effect.provideContext(ctx), Effect.ignore));
      }),
  });
  const baseDeps = Layer.mergeAll(
    Layer.succeed(SourceControlDrivers, fromEntries([{ driver: github, instance }])),
    Layer.mock(ProjectService)({}),
    Layer.succeed(ProjectStoreV2, {
      apply: () => Effect.die("Unexpected project write"),
      get: () => Effect.die("Unexpected project read"),
      list: () => Effect.die("Unexpected project list"),
      findActiveByWorkspaceRoot: () => Effect.die("Unexpected workspace lookup"),
      getShell: () => Effect.succeedSome(project),
      listShells: () => Effect.die("Unexpected project shell list"),
    }),
    Layer.succeed(RepositoryIdentityResolver, {
      resolve: () => Effect.succeed(project.repositoryIdentity ?? null),
    }),
    Layer.succeed(ServerSecretStore, {
      get: options?.readFixtureSecret ?? (() => Effect.succeedNone),
      set: () => Effect.die("Unexpected secret write"),
      create: () => Effect.die("Unexpected secret create"),
      getOrCreateRandom: () => Effect.die("Unexpected secret gen"),
      remove: () => Effect.die("Unexpected secret remove"),
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Unexpected HTTP")),
    ),
    Layer.succeed(WorkflowForge, unavailable),
    Layer.succeed(PhysicalResourceProjection, {
      readSnapshot: () => Effect.die("Collectors must not load execution ownership"),
      readMemoryHistory: options?.readMemoryHistory ?? (() => Effect.die("Unexpected sampling")),
      readNotices: () => {
        calls.hostReads += 1;
        return options?.onReadHost ? options.onReadHost() : Effect.succeed(hostSnapshot);
      },
      subscribeSnapshot: () => Stream.empty,
    }),
    Layer.succeed(ServerActivation, options?.activateLiveScheduler ?? Effect.never),
    options?.activateLiveScheduler
      ? liveScheduler.pipe(
          Layer.provide(Layer.succeed(ServerActivation, options.activateLiveScheduler)),
        )
      : schedulerLayer,
    Layer.succeed(
      GmailObservationTransport,
      options?.gmail ?? (() => Effect.die("Unexpected Gmail read")),
    ),
    Layer.succeed(ObservationPollDueHint, options?.pollDueHint),
    ...(options?.news ? [Layer.succeed(NewsObservationTransport, options.news)] : []),
    ...(options?.calendar === undefined
      ? []
      : [Layer.succeed(CalendarObservationTransport, options.calendar)]),
    Layer.succeed(
      ImapObservationTransport,
      options?.imap ?? (() => Promise.reject(new Error("Unexpected IMAP read"))),
    ),
    Layer.succeed(OutboundDnsLookup, { resolve: () => Effect.succeed(["1.1.1.1"]) }),
    Layer.succeed(SecretResolver, {
      read: () => Effect.succeed(["synthetic-password"]),
      label: () => Effect.succeed("Synthetic keychain"),
      invalidate: () => Effect.void,
    }),
    PlatformCrypto.layer,
  );
  const infraLayer = Layer.mergeAll(
    baseDeps,
    IssueTrackerBindings.layer,
    sinkLayer,
    ServerConfig.layerTest(process.cwd(), { prefix: "collector-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ).pipe(Layer.provideMerge(dbLayer));
  const fullLayer = layerObservationCollectors.pipe(
    Layer.provideMerge(layerForgeObservation),
    Layer.provideMerge(infraLayer),
  );
  return {
    calls,
    runPollCycle: () =>
      registered.get("observation-subscriptions") ?? Effect.die("Collector not registered"),
    layer: fullLayer,
  };
}

it.effect("keeps retained host notices visible without running paused-period work on resume", () =>
  Effect.gen(function* () {
    const start = Date.parse(at);
    yield* TestClock.setTime(start);
    const id = ObservationSubscriptionId.make("host-resume");
    let snapshot = hostSnapshot;
    const harness = buildCollectorTestHarness({ onReadHost: () => Effect.succeed(snapshot) });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedSubscription({
        subscriptionId: id,
        sourceKind: hostPerceptionSourceDefinition.kind,
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
      });
      yield* seedPrivateWorkflowRule(id, "host-work", at);
      yield* harness.runPollCycle();
      yield* sql`UPDATE exodus_observation_subscriptions SET status='paused',version=2 WHERE subscription_id=${id}`;
      yield* TestClock.adjust(5000);
      yield* harness.runPollCycle();
      const resumed = DateTime.formatIso(yield* DateTime.now);
      yield* sql`UPDATE exodus_observation_subscriptions SET status='active',version=3,updated_at=${resumed} WHERE subscription_id=${id}`;
      snapshot = {
        ...hostSnapshot,
        notices: [4000, 5000, 6000, 7000].map((ms, i) => ({
          kind: "wait_entered" as const,
          epoch: i === 3 ? "previous-host" : hostSnapshot.epoch,
          revision: i + 1,
          noticeId: "test:" + i,
          operationId: "build",
          summary: "Waiting",
          occurredAt: DateTime.makeUnsafe(start + ms),
        })),
      };
      yield* TestClock.adjust(5000);
      yield* harness.runPollCycle();
      yield* drainAutomationFeed();
      assert.deepEqual(
        yield* sql`SELECT e.dedupe_key AS notice,d.status
        FROM exodus_observation_events e LEFT JOIN exodus_observation_deliveries d
          ON d.subscription_id=e.subscription_id AND EXISTS (SELECT 1 FROM json_each(d.event_ids_json) WHERE value=e.event_id)
        WHERE e.subscription_id=${id} AND e.is_baseline=0 ORDER BY e.dedupe_key`,
        [
          { notice: "test:0", status: "suppressed_offline" },
          { notice: "test:1", status: "suppressed_offline" },
          { notice: "test:2", status: "pending" },
          { notice: "test:3", status: "suppressed_offline" },
        ],
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("shares host samples per poll and records only confirmed memory transitions", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(at));
    const history: HostResourcesSnapshot[] = [];
    let samples = 0;
    const harness = buildCollectorTestHarness({
      readMemoryHistory: () =>
        Effect.sync(() => {
          samples++;
          return history;
        }),
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* harness.runPollCycle();
      assert.equal(samples, 0);
      for (let i = 0; i < 10; i++) {
        yield* seedSubscription({
          subscriptionId: "memory-" + i,
          sourceKind: hostPerceptionSourceDefinition.kind,
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          exclusiveBotId: null,
          filterDigest: hostPerceptionSourceDefinition.normalizeFilter({
            belowBytes: 2000 + i,
            belowSeconds: 5,
            recoverBytes: 3000,
            recoverSeconds: 5,
          }),
        });
      }
      const counts = sql`SELECT json_extract(e.payload_json, '$.kind') AS kind, count(*) AS n
        FROM exodus_observation_deliveries d JOIN exodus_observation_events e
        ON d.coalesce_key=e.event_id WHERE d.channel='notification_view' GROUP BY kind ORDER BY kind`;
      for (const availableMemoryBytes of [1000, 1000, 1000, 4000, 4000, 4000]) {
        if (history.length) yield* TestClock.adjust(5000);
        history.push({
          ...hostResources,
          revision: history.length + 1,
          sampledAt: Date.parse(at) + history.length * 5000,
          availableMemoryBytes,
        });
        yield* harness.runPollCycle();
        assert.equal(samples, history.length);
        if (history.length === 1) assert.equal((yield* counts).length, 0);
      }
      assert.deepEqual(yield* counts, [
        { kind: "memory_low", n: 10 },
        { kind: "memory_recovered", n: 10 },
      ]);
      assert.equal(harness.calls.hostReads, 0);
      yield* sql`UPDATE exodus_observation_subscriptions SET status='paused', version=version+1`;
      yield* harness.runPollCycle();
      assert.equal(samples, history.length);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("retries a lone active subscription after a temporary collection failure", () =>
  Effect.gen(function* () {
    const now = Date.parse(at);
    yield* TestClock.setTime(now);
    const pollDueHint = DueHint.make();
    let failedOnce = false;
    const harness = buildCollectorTestHarness({
      pollDueHint,
      onReadHost: () => {
        if (failedOnce) return Effect.succeed(hostSnapshot);
        failedOnce = true;
        return Effect.fail({ _tag: "internal_fault" });
      },
    });
    yield* Effect.gen(function* () {
      yield* seedSubscription({
        subscriptionId: "sub-host-retry",
        sourceKind: hostPerceptionSourceDefinition.kind,
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
      });
      yield* harness.runPollCycle();
      assert.equal(pollDueHint.peekDueAtMs(), now + 5_000);
      yield* TestClock.adjust(4_999);
      yield* harness.runPollCycle();
      assert.equal(harness.calls.hostReads, 1);
      yield* TestClock.adjust(1);
      yield* harness.runPollCycle();
      assert.equal(harness.calls.hostReads, 2);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect(
  "excludes archived, barriered, and deleted Bot subscriptions from ordinary polls while collecting shared ones",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(at)));
      const harness = buildCollectorTestHarness();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const activeBot = BotId.make("bot-active");
        const archivedBot = BotId.make("bot-archived");
        const barrierBot = BotId.make("bot-barrier");
        const deletedBot = BotId.make("bot-deleted");
        yield* seedBot(activeBot, "active");
        yield* seedBot(archivedBot, "archived");
        yield* seedBot(barrierBot, "active");
        yield* seedBot(deletedBot, "deleted", at);
        yield* setDeletionBarrierInTx(barrierBot, at);

        yield* seedSubscription({
          subscriptionId: "sub-issue-barrier-private",
          sourceKind: issueSourceDefinition.kind,
          ownerKind: "bot_private",
          ownerId: barrierBot,
          projectId,
          exclusiveBotId: barrierBot,
        });
        yield* seedSubscription({
          subscriptionId: "sub-pr-barrier-exclusive",
          sourceKind: pullRequestSourceDefinition.kind,
          ownerKind: "project",
          ownerId: projectId,
          projectId,
          exclusiveBotId: barrierBot,
        });
        yield* seedSubscription({
          subscriptionId: "sub-host-archived",
          sourceKind: hostPerceptionSourceDefinition.kind,
          ownerKind: "bot_private",
          ownerId: archivedBot,
          projectId: null,
          exclusiveBotId: null,
        });
        yield* seedSubscription({
          subscriptionId: "sub-issue-deleted",
          sourceKind: issueSourceDefinition.kind,
          ownerKind: "project",
          ownerId: projectId,
          projectId,
          exclusiveBotId: deletedBot,
        });
        yield* seedSubscription({
          subscriptionId: "sub-issue-active-bot",
          sourceKind: issueSourceDefinition.kind,
          ownerKind: "bot_private",
          ownerId: activeBot,
          projectId,
          exclusiveBotId: activeBot,
        });
        yield* seedSubscription({
          subscriptionId: "sub-pr-shared",
          sourceKind: pullRequestSourceDefinition.kind,
          ownerKind: "project",
          ownerId: projectId,
          projectId,
          exclusiveBotId: null,
        });
        yield* seedSubscription({
          subscriptionId: "sub-host-shared",
          sourceKind: hostPerceptionSourceDefinition.kind,
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          exclusiveBotId: null,
        });

        yield* harness.runPollCycle();

        assert.deepEqual(harness.calls, { issueReads: 1, prReads: 1, hostReads: 1 });
        const committedCursors = yield* sql<{ subscriptionId: ObservationSubscriptionId }>`
        SELECT subscription_id AS subscriptionId FROM exodus_observation_cursors ORDER BY subscription_id
      `;
        assert.deepEqual(
          committedCursors.map(({ subscriptionId }) => subscriptionId),
          ["sub-host-shared", "sub-issue-active-bot", "sub-pr-shared"],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect(
  "blocks in-flight forge and host commits and skips queued polls when a Bot deletion barrier commits mid-cycle",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(at)));
      const blockerStarted = yield* Deferred.make<void>();
      const issueStarted = yield* Deferred.make<void>();
      const prStarted = yield* Deferred.make<void>();
      const hostStarted = yield* Deferred.make<void>();
      const releaseAll = yield* Deferred.make<void>();

      let issueCallCount = 0;
      const seenIssueKeys: string[] = [];
      const harness = buildCollectorTestHarness({
        onGetIssue: () =>
          Effect.gen(function* () {
            issueCallCount += 1;
            const idx = issueCallCount;
            seenIssueKeys.push(`call-${idx}`);
            if (idx === 1) yield* Deferred.succeed(blockerStarted, undefined);
            else yield* Deferred.succeed(issueStarted, undefined);
            yield* Deferred.await(releaseAll);
            return issueDetail;
          }),
        onGetPr: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(prStarted, undefined);
            yield* Deferred.await(releaseAll);
            return prDetail;
          }),
        onReadHost: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(hostStarted, undefined);
            yield* Deferred.await(releaseAll);
            return hostSnapshot;
          }),
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const botIssue = BotId.make("bot-inflight-issue");
        const botPr = BotId.make("bot-inflight-pr");
        const botHost = BotId.make("bot-inflight-host");
        const botQueued = BotId.make("bot-queued-issue");
        for (const botId of [botIssue, botPr, botHost, botQueued]) {
          yield* seedBot(botId, "active");
        }

        // Order by subscription_id ensures 01..04 fill concurrency=4 while 05 waits behind them.
        yield* seedSubscription({
          subscriptionId: "sub-01-shared-issue",
          sourceKind: issueSourceDefinition.kind,
          ownerKind: "project",
          ownerId: projectId,
          projectId,
          exclusiveBotId: null,
        });
        yield* seedSubscription({
          subscriptionId: "sub-02-bot-issue",
          sourceKind: issueSourceDefinition.kind,
          ownerKind: "bot_private",
          ownerId: botIssue,
          projectId,
          exclusiveBotId: botIssue,
        });
        yield* seedSubscription({
          subscriptionId: "sub-03-bot-pr",
          sourceKind: pullRequestSourceDefinition.kind,
          ownerKind: "project",
          ownerId: projectId,
          projectId,
          exclusiveBotId: botPr,
        });
        yield* seedSubscription({
          subscriptionId: "sub-04-bot-host",
          sourceKind: hostPerceptionSourceDefinition.kind,
          ownerKind: "bot_private",
          ownerId: botHost,
          projectId: null,
          exclusiveBotId: null,
        });
        yield* seedSubscription({
          subscriptionId: "sub-05-queued-issue",
          sourceKind: issueSourceDefinition.kind,
          ownerKind: "bot_private",
          ownerId: botQueued,
          projectId,
          exclusiveBotId: botQueued,
        });

        const fiber = yield* Effect.forkChild(harness.runPollCycle());
        yield* Effect.all([
          Deferred.await(blockerStarted),
          Deferred.await(issueStarted),
          Deferred.await(prStarted),
          Deferred.await(hostStarted),
        ]);

        // Commit deletion barriers while 02..04 are mid-poll and 05 has not started yet.
        yield* sql.withTransaction(
          Effect.forEach(
            [botIssue, botPr, botHost, botQueued],
            (id) => setDeletionBarrierInTx(id, at),
            {
              discard: true,
            },
          ),
        );
        yield* Deferred.succeed(releaseAll, undefined);
        yield* Fiber.join(fiber);

        assert.deepEqual(seenIssueKeys, ["call-1", "call-2"]);
        assert.deepEqual(harness.calls, { issueReads: 2, prReads: 1, hostReads: 1 });

        const committedCursors = yield* sql<{ subscriptionId: ObservationSubscriptionId }>`
        SELECT subscription_id AS subscriptionId FROM exodus_observation_cursors ORDER BY subscription_id
      `;
        assert.deepEqual(
          committedCursors.map(({ subscriptionId }) => subscriptionId),
          ["sub-01-shared-issue"],
        );
        const committedEvents = yield* sql<{ subscriptionId: ObservationSubscriptionId }>`
        SELECT subscription_id AS subscriptionId FROM exodus_observation_events ORDER BY subscription_id
      `;
        assert.deepEqual(
          committedEvents.map(({ subscriptionId }) => subscriptionId),
          ["sub-01-shared-issue"],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
);

const gmailFixtureAccount = "gmail-fixture";
const gmailFixtureScope = externalAccountCredentialScopeKey(
  GMAIL_CONNECTOR_KIND,
  gmailFixtureAccount,
);
const gmailFixtureStart = ObservationSubscriptionId.make("gmail-fixture-subscription");

const seedGmailCollector = Effect.fn("Test.seedGmailCollector")(function* (
  filter = normalizeMailFilter({ accountId: gmailFixtureAccount }),
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_external_accounts (
      account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
      secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
    ) VALUES (${gmailFixtureAccount}, ${GMAIL_CONNECTOR_KIND}, 'synthetic',
      ${JSON.stringify([GMAIL_READONLY_SCOPE])}, ${gmailFixtureScope}, 'active',
      1, 1, 'https://unused.invalid/authorize', 'https://unused.invalid/token', ${at}, ${at})
  `;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, status, version, created_at, updated_at
    ) VALUES (${gmailFixtureStart}, ${mailSourceDefinition.kind},
      ${"gmail:" + gmailFixtureAccount}, ${gmailFixtureScope}, ${filter},
      'user_private', 'user', 'active', 1, ${at}, ${at})
  `;
});

it.effect(
  "runs Gmail through the common scheduler with one private baseline and no automatic delivery",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const operations: string[] = [];
      const harness = buildCollectorTestHarness({
        gmail: (_cfg, _scope, op) =>
          Effect.sync(() => {
            operations.push(op.kind);
            return {
              status: 200 as const,
              body: op.kind === "profile" ? { historyId: "200" } : {},
            };
          }),
      });
      yield* Effect.gen(function* () {
        yield* seedGmailCollector();
        yield* harness.runPollCycle();
        yield* harness.runPollCycle();
        assert.deepEqual(operations, ["profile", "list"]);
        const sql = yield* SqlClient.SqlClient;
        const [cursor] = yield* sql<{ version: number }>`
        SELECT version FROM exodus_observation_cursors WHERE subscription_id = ${gmailFixtureStart}
      `;
        assert.strictEqual(cursor?.version, 1);
        const deliveries =
          yield* sql`SELECT 1 FROM exodus_observation_deliveries WHERE subscription_id = ${gmailFixtureStart}`;
        assert.deepEqual(deliveries, []);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect(
  "publishes only matching Gmail additions to the redacted owner inbox and stops on revoke",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const reads: string[] = [];
      const harness = buildCollectorTestHarness({
        gmail: (_cfg, _scope, op) => {
          reads.push(op.kind);
          const ok = (body: unknown) => Effect.succeed({ status: 200 as const, body });
          if (op.kind === "profile") return ok({ historyId: "10" });
          if (op.kind === "list") return ok({ messages: [{ id: "earlier" }] });
          if (op.kind === "history")
            return ok({
              historyId: "11",
              history:
                op.start === "10"
                  ? [
                      {
                        id: "11",
                        labelsRemoved: [{ message: { id: "earlier" } }],
                        messagesAdded: [{ message: { id: "fresh" } }],
                      },
                    ]
                  : [],
            });
          return ok({
            id: op.id,
            threadId: "t",
            labelIds: ["INBOX"],
            payload: { headers: [{ name: "Subject", value: "Synthetic private mail" }] },
          });
        },
      });
      yield* Effect.gen(function* () {
        yield* seedGmailCollector();
        const sql = yield* SqlClient.SqlClient;
        const snapshot = () =>
          sql.withTransaction(
            readSnapshotInTx(
              sql,
              { subscriptionId: gmailFixtureStart },
              ProjectionCursor.make({ streamId: "gmail-test", sequence: NonNegativeInt.make(0) }),
            ),
          );
        yield* harness.runPollCycle();
        assert.deepEqual((yield* snapshot()).deliveries, []);
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        const result = yield* snapshot();
        assert.equal(result.deliveries.length, 1);
        const [notice] = result.deliveries;
        assert(notice);
        assert.equal(notice.channel, "notification_view");
        assert.equal(notice.status, "delivered");
        assert.isNull(notice.ruleId);
        const fresh = result.events.find((event) => event.eventId === notice.eventIds[0]);
        assert(fresh);
        assert.equal(fresh.dedupeKey, "gmail-history:11:fresh");
        assert.deepEqual(notice.sourceRefs, [fresh.sourceRef]);
        assert.equal(fresh.summaryTitle, "Private observation event");
        assert.notInclude(JSON.stringify(result), "Synthetic private mail");
        yield* sql`UPDATE exodus_external_accounts SET status = 'revoked', revoked_at = ${at}
          WHERE account_id = ${gmailFixtureAccount}`;
        const count = reads.length;
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal(reads.length, count);
        assert.equal((yield* snapshot()).deliveries.length, 1);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect.each([
  "revoked",
  "scope removed",
  "scope removed before rate limit",
  "credential invalidated",
] as const)(
  "refuses a late mail batch when account authority changes during the read (%s)",
  (mode) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const entered = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const harness = buildCollectorTestHarness({
        gmail: (_cfg, _scope, op) =>
          op.kind === "profile"
            ? Effect.succeed({ status: 200, body: { historyId: "200" } })
            : Effect.gen(function* () {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(finish);
                if (mode === "credential invalidated")
                  return yield* Effect.fail({ _tag: "auth_failed" as const });
                if (mode === "scope removed before rate limit")
                  return yield* Effect.fail({
                    _tag: "rate_limited" as const,
                    retryAfterMs: 60_000,
                  });
                return { status: 200 as const, body: {} };
              }),
      });
      yield* Effect.gen(function* () {
        yield* seedGmailCollector();
        const sql = yield* SqlClient.SqlClient;
        const poll = yield* Effect.forkChild(harness.runPollCycle());
        yield* Deferred.await(entered);
        if (mode === "revoked") {
          yield* sql`UPDATE exodus_external_accounts
            SET status = 'revoked', revoked_at = ${at}, secret_generation = 2, published_generation = NULL
            WHERE account_id = ${gmailFixtureAccount}`;
        } else if (mode === "credential invalidated") {
          yield* sql`UPDATE exodus_external_accounts
            SET status = 'pending', secret_generation = 2, published_generation = NULL
            WHERE account_id = ${gmailFixtureAccount}`;
        } else {
          yield* sql`UPDATE exodus_external_accounts SET scopes_json = '[]'
            WHERE account_id = ${gmailFixtureAccount}`;
        }
        yield* Deferred.succeed(finish, undefined);
        yield* Fiber.join(poll);
        const cursors =
          yield* sql`SELECT 1 FROM exodus_observation_cursors WHERE subscription_id = ${gmailFixtureStart}`;
        const facts =
          yield* sql`SELECT 1 FROM exodus_observation_events WHERE subscription_id = ${gmailFixtureStart}`;
        assert.deepEqual(cursors, []);
        assert.deepEqual(facts, []);
        assert.deepEqual(
          yield* sql`SELECT failure, account_generation FROM exodus_external_collection_health
            WHERE subscription_id = ${gmailFixtureStart}`,
          mode === "credential invalidated"
            ? [{ failure: "auth_failed", account_generation: 2 }]
            : [],
        );
        assert.deepEqual(
          yield* sql`SELECT 1 FROM exodus_observation_collector_backoff WHERE subscription_id = ${gmailFixtureStart}`,
          [],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect(
  "polls IMAP on the Gmail external.mail scheduler without committing after revocation",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const accountId = "scheduler-imap-fixture";
      const subId = "scheduler-imap-subscription";
      const scopeKey = externalAccountCredentialScopeKey(IMAP_CONNECTOR_KIND, accountId);
      let connections = 0;
      let revoke: (() => Promise<unknown>) | undefined;
      const harness = buildCollectorTestHarness({
        readFixtureSecret: () =>
          Effect.succeedSome(
            new TextEncoder().encode(
              JSON.stringify({
                hostname: "imap.fixture.invalid",
                user: "fixture",
                passwordReference: { provider: "test-keychain", reference: "fixture" },
              }),
            ),
          ),
        imap: async (options, collect) => {
          connections++;
          await options.authorize();
          assert.equal(options.endpoint.hostname, "imap.fixture.invalid");
          assert.equal(options.endpoint.address, "1.1.1.1");
          const out = await collect({
            status: { uidValidity: 42, uidNext: 1 + connections },
            search: async (_from, last) => [last],
            read: async (uid) => ({
              uid,
              messageId: "id" + uid,
              threadId: "thread",
              timeMs: 0,
              subject: "Fixture",
              sender: "sender",
              attachments: [],
              text: "pure data",
            }),
          });
          await revoke?.();
          return out;
        },
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
        INSERT INTO exodus_external_accounts (
          account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
          secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
        ) VALUES (${accountId}, ${IMAP_CONNECTOR_KIND}, 'synthetic', ${JSON.stringify([IMAP_READONLY_SCOPE])},
          ${scopeKey}, 'active', 1, 1, NULL, NULL, ${at}, ${at})
      `;
        yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) VALUES (${subId}, ${mailSourceDefinition.kind}, ${"imap:" + accountId}, ${scopeKey},
          ${normalizeImapFilter({ accountId, mailbox: "INBOX" })},
          'user_private', 'user', 'active', 1, ${at}, ${at})
      `;
        yield* harness.runPollCycle();
        yield* harness.runPollCycle();
        assert.equal(connections, 1, "poll pacing shares the existing schedule");
        const cursor = sql<{
          version: number;
        }>`SELECT version FROM exodus_observation_cursors WHERE subscription_id=${subId}`;
        assert.equal((yield* cursor)[0]?.version, 1);
        const facts = sql`SELECT dedupe_key FROM exodus_observation_events WHERE subscription_id=${subId}`;
        const notices = sql`SELECT * FROM exodus_observation_deliveries WHERE channel='notification_view'`;
        assert.deepEqual(yield* notices, []);
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        const baselineFacts = yield* facts;
        assert.equal(baselineFacts.length, 2);
        assert.equal((yield* notices).length, 1);
        assert.notInclude(JSON.stringify(yield* notices), "pure data");
        const readReturned = Promise.withResolvers<void>();
        const revoked = Promise.withResolvers<void>();
        revoke = () => {
          readReturned.resolve();
          return revoked.promise;
        };
        yield* TestClock.adjust("16 minutes");
        const poll = yield* Effect.forkChild(harness.runPollCycle());
        yield* Effect.promise(() => readReturned.promise);
        yield* sql`
        UPDATE exodus_external_accounts SET status='revoked', secret_generation=2, published_generation=NULL, revoked_at=${at}
        WHERE account_id=${accountId}
      `.pipe(Effect.ensuring(Effect.sync(() => revoked.resolve())));
        yield* Fiber.join(poll);
        assert.equal(connections, 3);
        assert.equal(
          (yield* cursor)[0]?.version,
          2,
          "the late batch cannot advance the cursor after revoke",
        );
        assert.deepEqual(yield* facts, baselineFacts);
        assert.equal((yield* notices).length, 1);
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal(connections, 3, "no new connection after revoke");
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect.each(["mixed snapshot", "cancel after pagination", "expired sync token"] as const)(
  "delivers only confirmed, still-due calendar reminders: %s",
  (scenario) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const accountId = "fixture-reminders";
      const scopeKey = externalAccountCredentialScopeKey(CALENDAR_GOOGLE_CONNECTOR_KIND, accountId);
      const config = { access: "google", accountId, reminderLeadMinutes: 60 } as const;
      const event = (id: string, start = "2026-11-27T00:50:00Z") => ({
        id,
        iCalUID: id,
        status: "confirmed",
        summary: "Private reminder fixture",
        start: { dateTime: start },
        end: { dateTime: "2026-11-27T04:00:00Z" },
      });
      const cancelled = { id: "soon", status: "cancelled" };
      const ok = (page: unknown) => ({
        status: 200,
        headers: {},
        body: new TextEncoder().encode(JSON.stringify(page)),
      });
      let rebuilding = false;
      const calendar = makeCalendarCollectorDriver({
        perform: (request) =>
          Effect.sync(() => {
            if (request.kind !== "google") throw new Error("expected Google request");
            const { syncToken, pageToken } = request.query;
            if (syncToken === "expired") {
              rebuilding = true;
              return { status: 410, headers: {}, body: new Uint8Array() };
            }
            if (syncToken !== undefined)
              return ok({
                items:
                  syncToken === "confirm" && scenario === "cancel after pagination"
                    ? [cancelled]
                    : [],
                nextSyncToken: "ready",
              });
            const later = event("later", "2026-11-27T03:00:00Z");
            if (scenario === "expired sync token" && !rebuilding)
              return ok({ items: [later], nextSyncToken: "expired" });
            if (scenario === "cancel after pagination") {
              // The driver has a four-request budget. The live delta can cancel a staged reminder.
              const page = Number(pageToken ?? "0");
              if (page < 4)
                return ok({
                  items: page === 0 ? [event("soon")] : [],
                  nextPageToken: String(page + 1),
                });
            }
            return ok({
              items: [
                later,
                event("soon"),
                ...(rebuilding ? [event("past-by-confirmation", "2026-11-27T00:20:00Z")] : []),
              ],
              nextSyncToken: "confirm",
            });
          }),
      });
      const harness = buildCollectorTestHarness({ calendar });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const scopes = JSON.stringify([CALENDAR_GOOGLE_READONLY_SCOPE]);
        yield* sql`
          INSERT INTO exodus_external_accounts (
            account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
            secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
          ) VALUES (${accountId}, ${CALENDAR_GOOGLE_CONNECTOR_KIND}, 'synthetic', ${scopes},
            ${scopeKey}, 'active', 1, 1, 'https://fixture.invalid/authorize', 'https://fixture.invalid/token', ${at}, ${at})
        `;
        yield* sql`
          INSERT INTO exodus_observation_subscriptions (
            subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
            owner_kind, owner_id, status, version, created_at, updated_at
          ) VALUES ('due', ${calendarSourceDefinition.kind}, ${normalizeCalendarTarget(config)}, ${scopeKey},
            ${normalizeCalendarFilterDigest(config)}, 'user_private', 'user', 'active', 1, ${at}, ${at})
        `;
        const notices = sql`
          SELECT json_extract(e.payload_json, '$.factKind') AS kind, json_extract(e.payload_json, '$.uid') AS uid
          FROM exodus_observation_deliveries d JOIN exodus_observation_events e ON d.coalesce_key=e.event_id
          WHERE d.channel='notification_view' AND d.status='delivered' AND d.subscription_id='due'
        `;
        for (let poll = 0; poll < 4; poll++) {
          if (poll) yield* TestClock.adjust("16 minutes");
          yield* harness.runPollCycle();
          if (scenario !== "mixed snapshot" && poll < 2) {
            assert.deepEqual(yield* notices, []);
          } else {
            assert.deepEqual(yield* notices, [
              {
                kind:
                  scenario === "cancel after pagination" ? "event_cancelled" : "upcoming_reminder",
                uid: "soon",
              },
            ]);
          }
        }
        const snapshot = yield* sql.withTransaction(
          readSnapshotInTx(
            sql,
            { subscriptionId: ObservationSubscriptionId.make("due") },
            ProjectionCursor.make({ streamId: "reminder-test", sequence: NonNegativeInt.make(0) }),
          ),
        );
        assert.equal(snapshot.deliveries.length, 1);
        const [notice] = snapshot.deliveries;
        assert(notice);
        assert.isNull(notice.ruleId);
        const linked = snapshot.events.find((item) => item.eventId === notice.eventIds[0]);
        assert(linked);
        assert.deepEqual(notice.sourceRefs, [linked.sourceRef]);
        assert.notInclude(JSON.stringify(snapshot), "Private reminder fixture");
        const created = yield* sql`
          SELECT event_id FROM exodus_observation_events
          WHERE subscription_id='due' AND json_extract(payload_json, '$.factKind')='event_created'
        `;
        assert.equal(created.length, rebuilding ? 3 : 2);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect(
  "rejects a fetched Google Calendar page if the account is revoked before the scheduler commits",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const accountId = "synthetic-calendar-fixture";
      const subId = "calendar-revocation-subscription";
      const scopeKey = externalAccountCredentialScopeKey(CALENDAR_GOOGLE_CONNECTOR_KIND, accountId);
      const config = { access: "google", accountId, reminderLeadMinutes: 15 } as const;
      let loads = 0;
      let revoke: Effect.Effect<unknown> = Effect.void;
      const calendar = makeCalendarCollectorDriver({
        perform: (input) =>
          Effect.gen(function* () {
            assert.equal(input.kind, "google");
            loads++;
            yield* revoke;
            return {
              status: 200,
              headers: {},
              body: new TextEncoder().encode(
                JSON.stringify({
                  items: [
                    {
                      id: "event-" + loads,
                      iCalUID: "event-" + loads,
                      summary: "Private fixture appointment",
                      status: "confirmed",
                      // The late page contains both a live change and an already due reminder.
                      start: {
                        dateTime: loads === 3 ? "2026-11-27T00:55:00Z" : "2026-11-28T09:00:00Z",
                      },
                      end: { dateTime: "2026-11-28T10:00:00Z" },
                    },
                  ],
                  nextSyncToken: "synthetic-sync-" + loads,
                }),
              ),
            };
          }),
      });
      const harness = buildCollectorTestHarness({ calendar });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const scopes = '["' + CALENDAR_GOOGLE_READONLY_SCOPE + '"]';
        yield* sql`
        INSERT INTO exodus_external_accounts (
          account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
          secret_generation, published_generation, authorize_url, token_url, created_at, updated_at, revoked_at
        ) VALUES (${accountId}, ${CALENDAR_GOOGLE_CONNECTOR_KIND}, 'synthetic', ${scopes},
          ${scopeKey}, 'revoked', 1, 1, 'https://fixture.invalid/authorize', 'https://fixture.invalid/token', ${at}, ${at}, ${at})
      `;
        yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) VALUES (${subId}, ${calendarSourceDefinition.kind}, ${normalizeCalendarTarget(config)}, ${scopeKey},
          ${normalizeCalendarFilterDigest(config)}, 'user_private', 'user', 'active', 1, ${at}, ${at})
      `;
        yield* harness.runPollCycle();
        assert.equal(loads, 0, "a revoked account must never be called");
        yield* sql`UPDATE exodus_external_accounts SET status='active', revoked_at=NULL WHERE account_id=${accountId}`;
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal(loads, 1, "control: a live account advances its cursor");
        const versions = sql<{
          version: number;
        }>`SELECT version FROM exodus_observation_cursors WHERE subscription_id=${subId}`;
        assert.equal((yield* versions)[0]?.version, 1);
        const captured = sql`SELECT cursor_version FROM exodus_calendar_checkpoints WHERE subscription_id=${subId}`;
        const notices = sql`SELECT * FROM exodus_observation_deliveries WHERE channel='notification_view'`;
        assert.deepEqual(yield* notices, []);
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal((yield* notices).length, 1);
        assert.notInclude(JSON.stringify(yield* notices), "Private fixture appointment");
        const firstCheckpoint = yield* captured;
        assert.equal(firstCheckpoint.length, 1);
        revoke = sql`
        UPDATE exodus_external_accounts SET status='revoked', secret_generation=2, published_generation=NULL, revoked_at=${at}
        WHERE account_id=${accountId}
      `.pipe(Effect.orDie);
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal(loads, 3, "the late page was fetched");
        assert.equal((yield* notices).length, 1);
        assert.equal((yield* versions)[0]?.version, 2, "a revoked late page cannot commit");
        assert.deepEqual(yield* captured, firstCheckpoint, "checkpoint must not advance either");
      }).pipe(Effect.provide(harness.layer));
    }),
);

const feedUrl = "https://fixture.invalid/feed";
const feedBody = new TextEncoder().encode(
  '<rss version="2.0"><channel><item><title>First</title><guid>a</guid></item>' +
    "<item><title>Second</title><guid>b</guid></item></channel></rss>",
);
const subscribeFeed = Effect.fn("ObservationCollectorsTest.subscribeFeed")(function* (
  requestId: string,
  titleIncludes: string,
) {
  const registry = yield* EnvironmentSourceRegistry;
  const sql = yield* SqlClient.SqlClient;
  const { subscription } = yield* sql.withTransaction(
    createSubscription(
      {
        command: "observation.subscription.create",
        requestId: RequestId.make(requestId),
        payload: {
          sourceKind: newsSourceDefinition.kind,
          targetKey: feedUrl,
          filterDigest: normalizeNewsFilterDigest({ feedUrl, titleIncludes }),
          credentialScopeKey: "user:news",
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          exclusiveBotId: null,
        },
      },
      ObservationInstant.make(at),
      registry,
    ),
  );
  return subscription.subscriptionId;
});

it.effect.each(["idle", "shared", "filtered", "host and feed"] as const)(
  "bounds scheduled scans and conditional feed reads for %s",
  (scenario) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const activate = yield* Deferred.make<void>();
      const pollDueHint = DueHint.make();
      using polls = vi.spyOn(pollDueHint, "isIdle");
      const { trace, queries } = traceSqlRouting();
      let inFlight = 0;
      let peak = 0;
      const reads: number[] = [];
      const h = buildCollectorTestHarness({
        activateLiveScheduler: Deferred.await(activate),
        pollDueHint,
        news: {
          get: ({ url, headers }) =>
            Effect.gen(function* () {
              assert.equal(url, feedUrl);
              const unchanged = headers["if-none-match"] === '"snapshot"';
              const bytes = unchanged ? new Uint8Array() : feedBody;
              reads.push(bytes.length);
              peak = Math.max(peak, ++inFlight);
              if (scenario === "filtered") yield* Effect.sleep(10);
              inFlight--;
              return {
                finalUrl: url,
                status: unchanged ? 304 : 200,
                headers: { etag: '"snapshot"', "content-type": "application/rss+xml" },
                body: bytes,
              };
            }),
        },
      });
      yield* Effect.gen(function* () {
        const ids = new Map<ObservationSubscriptionId, string>();
        if (scenario !== "idle") {
          const id = yield* subscribeFeed("first", "first");
          ids.set(id, "First");
          assert.equal(yield* subscribeFeed("duplicate", "first"), id);
          if (scenario === "filtered") {
            const second = yield* subscribeFeed("second", "second");
            assert.notEqual(id, second);
            ids.set(second, "Second");
          }
        }
        const mixed = scenario === "host and feed";
        if (mixed)
          yield* seedSubscription({
            subscriptionId: "alerts",
            sourceKind: hostPerceptionSourceDefinition.kind,
            ownerKind: "user_private",
            ownerId: "user",
            projectId: null,
            exclusiveBotId: null,
          });
        queries.length = 0;
        yield* Deferred.succeed(activate, undefined);
        const minutes = mixed ? 1 : 60;
        const elapsed = minutes * 60_000;
        yield* TestClock.adjust(elapsed - 1);
        const scans = queries.filter(
          ({ query }) =>
            query.includes("FROM exodus_observation_subscriptions") &&
            query.includes("source_kind IN"),
        );
        const pollScans = scans.filter(({ query }) =>
          query.includes("WHERE status = 'active'"),
        ).length;
        const backoffReads = queries.filter(({ query }) =>
          query.includes("SELECT b.not_before_ms"),
        ).length;
        const ticks = polls.mock.calls.length;
        process.stderr.write(
          JSON.stringify({
            kind: "observation-poll-measurement",
            scenario,
            minutes,
            ticks,
            pollScans,
            pushScans: scans.length - pollScans,
            backoffReads,
            peak,
            hostReads: h.calls.hostReads,
            responseBytes: reads.reduce((n, bytes) => n + bytes, 0),
            requests: reads.length,
            unchanged: reads.filter((bytes) => bytes === 0).length,
          }) + "\n",
        );
        assert.isAbove(pollScans, 0);
        assert.isAtMost(pollScans, ticks);
        const hostPolls = mixed ? Math.ceil(elapsed / HOST_POLL_INTERVAL_MS) : 0;
        const periods = Math.ceil(elapsed / (NEWS_DEFAULT_POLL_INTERVAL_SECONDS * 1000));
        const calibrations = Math.ceil(elapsed / DueHint.DUE_HINT_MAX_AGE_MS);
        // A frequent host check must not re-read a feed's backoff before its interval.
        assert.equal(backoffReads, periods * ids.size);
        // Startup and a newly earlier deadline can each schedule another idle callback.
        assert.isAtMost(ticks, 2 + calibrations + hostPolls + (ids.size ? periods : 0));
        assert.equal(h.calls.hostReads, hostPolls);
        assert.equal(inFlight, 0);
        assert.equal(reads.length, ids.size ? periods : 0);
        assert.isAtMost(peak, 1);
        assert.isAtMost(reads.filter((bytes) => bytes > 0).length, ids.size);
        const beforeConsumers = reads.length;
        const feed = yield* ObservationChangeFeed;
        for (const [subscriptionId, title] of ids) {
          const cursor = yield* ObservationFeedLive.readObservationLedgerCursor(subscriptionId);
          assert.equal(cursor?.version, periods);
          for (const consumer of ["awareness", "workflow"] as const) {
            const page = yield* feed.readAfter(
              { consumer, consumerId: consumer, subscriptionId },
              null,
              PositiveInt.make(10),
            );
            assert.deepEqual(
              page.facts.map((fact) => fact.summary),
              [title],
            );
          }
        }
        assert.equal(reads.length, beforeConsumers);
        if (mixed) {
          const subscriptionId = [...ids.keys()][0]!;
          const registry = yield* EnvironmentSourceRegistry;
          const sql = yield* SqlClient.SqlClient;
          yield* sql.withTransaction(
            updateSubscription(
              {
                command: "observation.subscription.update",
                expectedVersion: EntityVersion.make(1),
                requestId: RequestId.make("edit-filter"),
                payload: {
                  subscriptionId,
                  filterDigest: normalizeNewsFilterDigest({ feedUrl, titleIncludes: "second" }),
                },
              },
              DateTime.formatIso(yield* DateTime.now),
              registry,
            ),
          );
          yield* pollDueHint.invalidate;
          yield* TestClock.adjust("100 millis");
          assert.deepEqual(reads, [feedBody.length, feedBody.length]);
          assert.equal(
            (yield* ObservationFeedLive.readObservationLedgerCursor(subscriptionId))?.version,
            3,
          );
        }
      }).pipe(Effect.provide(h.layer), trace);
    }),
);

it.effect(
  "honors news retry-after, releases interrupted requests and resumes on the next poll",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const started = yield* Deferred.make<void>();
      let requests = 0;
      let cancelled = 0;
      const h = buildCollectorTestHarness({
        pollDueHint: DueHint.make(),
        news: {
          get: ({ url }) =>
            Effect.gen(function* () {
              requests++;
              if (requests === 2) {
                yield* Deferred.succeed(started, undefined);
                return yield* Effect.never.pipe(
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      cancelled++;
                    }),
                  ),
                );
              }
              const limited = requests === 1;
              return {
                finalUrl: url,
                status: limited ? 429 : requests === 4 ? 503 : 200,
                headers: { "retry-after": "1800", "content-type": "application/rss+xml" },
                body: limited ? new Uint8Array() : feedBody,
              };
            }),
        },
      });
      yield* Effect.gen(function* () {
        const id = yield* subscribeFeed("retry", "first");
        const cursor = ObservationFeedLive.readObservationLedgerCursor(id);
        const query = yield* ObservationQuery.ObservationQuery;
        const before = yield* query.snapshot({ subscriptionId: id });
        const status = query
          .getSubscription({ subscriptionId: id })
          .pipe(Effect.map(({ subscription }) => subscription?.collection));
        assert.isUndefined(yield* status);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const events = yield* OrchestrationEventStore.OrchestrationEventStore;
            const { commits } = yield* events.subscribeExodusCommits;
            yield* h.runPollCycle();
            assert.equal(yield* PubSub.remaining(commits), 1);
          }),
        );
        const limited = yield* status;
        assert.deepEqual(limited, {
          lastAttemptAt: at,
          lastSuccessAt: null,
          failure: "rate_limited",
          retryAt: "2026-11-27T00:30:00.000Z",
        });
        const replay = yield* query
          .subscribeStream({ subscriptionId: id, after: before.cursor })
          .pipe(
            Stream.takeUntil((item) => item.kind === "synchronized"),
            Stream.runCollect,
          );
        assert.isTrue(
          replay.some(
            (item) =>
              item.kind === "delta" &&
              item.delta.change.kind === "upsert" &&
              item.delta.change.entity.entity === "subscription" &&
              item.delta.change.entity.value.collection?.failure === "rate_limited",
          ),
        );
        assert.deepEqual(
          (yield* query.snapshot({ subscriptionId: id })).subscriptions[0]?.collection,
          limited,
        );
        yield* TestClock.adjust("15 minutes");
        yield* h.runPollCycle();
        assert.equal(requests, 1);
        assert.isNull(yield* cursor);
        yield* TestClock.adjust("15 minutes");
        const running = yield* Effect.forkChild(h.runPollCycle());
        yield* Deferred.await(started);
        yield* Fiber.interrupt(running);
        assert.equal(cancelled, 1);
        assert.isNull(yield* cursor);
        assert.deepEqual(yield* status, limited);
        yield* h.runPollCycle();
        assert.equal(requests, 2);
        yield* TestClock.adjust("15 minutes");
        yield* h.runPollCycle();
        assert.equal(requests, 3);
        assert.equal((yield* cursor)?.version, 1);
        const success = yield* status;
        assert.deepEqual(success, {
          lastAttemptAt: "2026-11-27T00:45:00.000Z",
          lastSuccessAt: "2026-11-27T00:45:00.000Z",
          failure: null,
          retryAt: null,
        });
        yield* TestClock.adjust("15 minutes");
        yield* h.runPollCycle();
        assert.deepEqual(yield* status, {
          lastAttemptAt: "2026-11-27T01:00:00.000Z",
          lastSuccessAt: "2026-11-27T00:45:00.000Z",
          failure: "unavailable",
          retryAt: null,
        });
        assert.equal((yield* cursor)?.version, 1);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE exodus_observation_subscriptions SET version = version + 1 WHERE subscription_id = ${id}`;
        assert.isUndefined(yield* status);
      }).pipe(Effect.provide(ObservationQuery.layer.pipe(Layer.provideMerge(h.layer))));
    }),
);

it.effect(
  "verifies a selected region before saving and delivers every live transition, including a return to the original value",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const subscriptionId = ObservationSubscriptionId.make("personal-status");
      let status = "Online";
      let layout = "service";
      let reads = 0;
      const exchange: NewsFeedExchange = {
        get: ({ url }) =>
          Effect.sync(() => ({
            finalUrl: url,
            status: 200,
            headers: { "content-type": "text/html" },
            body: new TextEncoder().encode(
              `<main><p id="${layout}">${status}<time>${++reads}</time></p></main>`,
            ),
          })),
      };
      const source = makeNewsSource(exchange);
      const harness = buildCollectorTestHarness({ news: exchange });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const crud = yield* ObservationCrud;
        const request = { kind: "preview", feedUrl, regionText: "Online" } as const;
        const denied = yield* queryNewsSource(source, undefined, request);
        assert.equal(denied.status, "restricted");
        assert.equal(reads, 0);
        const selected = (yield* queryNewsSource(source, operatorPrincipal, request))
          .candidates[0]!;
        assert.isDefined(selected.regionKey);
        const { targetKey, filterDigest, credentialScopeKey } = selected;
        const create = (key: string) =>
          crud.dispatchCommand({
            command: "observation.subscription.create",
            requestId: RequestId.make(key),
            payload: {
              subscriptionId,
              sourceKind: newsSourceDefinition.kind,
              targetKey,
              filterDigest,
              credentialScopeKey,
              ownerKind: "user_private",
              ownerId: "user",
              projectId: null,
            },
          });
        layout = "other";
        assert.equal((yield* create("changed-before-save")).outcome.kind, "error");
        assert.isEmpty(yield* sql`SELECT * FROM exodus_observation_subscriptions`);
        layout = "service";
        assert.equal((yield* create("region")).outcome.kind, "success");
        yield* seedPrivateWorkflowRule(subscriptionId, "region-watch", at);
        const deliveries = sql`SELECT channel FROM exodus_observation_deliveries ORDER BY channel`;
        const poll = TestClock.adjust("16 minutes").pipe(
          Effect.andThen(harness.runPollCycle()),
          Effect.andThen(drainAutomationFeed()),
        );
        yield* poll;
        yield* poll;
        assert.isEmpty(yield* deliveries);
        status = "Offline";
        yield* poll;
        yield* poll;
        status = "Online";
        yield* poll;
        assert.deepEqual(yield* deliveries, [
          { channel: "deterministic_execution" },
          { channel: "deterministic_execution" },
          { channel: "notification_view" },
          { channel: "notification_view" },
        ]);
        const cursor = ObservationFeedLive.readObservationLedgerCursor(subscriptionId);
        const lastGood = yield* cursor;
        layout = "other";
        yield* poll;
        assert.deepEqual(yield* cursor, lastGood);
        assert.lengthOf(yield* deliveries, 4);
      }).pipe(
        Effect.provideService(NewsSource, source),
        Effect.provide(
          layerObservationCrud.pipe(
            Layer.provide(CommandAdmission.layer.pipe(Layer.provide(EffectOutbox.layer))),
            Layer.provideMerge(harness.layer),
          ),
        ),
      );
    }),
);

it.effect(
  "keeps the last good page list until a verified repair establishes a silent baseline",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const page = "https://fixture.invalid/blog";
      const subscriptionId = ObservationSubscriptionId.make("personal-list");
      let tag = "ul";
      let rows = ["one", "two"];
      let title = "three";
      let reads = 0;
      const exchange: NewsFeedExchange = {
        get: ({ url }) =>
          Effect.sync(() => {
            reads++;
            assert.equal(url, page);
            return {
              finalUrl: url,
              status: 200,
              headers: { "content-type": "text/html" },
              body: new TextEncoder().encode(
                `<${tag}>${rows
                  .map(
                    (name, index) =>
                      `<li><a href="/posts/${name}">${index ? "" : '<span class="pin">Top</span>'}${name === "three" ? title : name}<time>${reads}</time></a></li>`,
                  )
                  .join("")}<li class="ad"><a href="/posts/ad${reads}">Ad</a></li></${tag}>`,
              ),
            };
          }),
      };
      const source = makeNewsSource(exchange);
      const h = buildCollectorTestHarness({ news: exchange });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const crud = yield* ObservationCrud;
        const preview = { kind: "preview", feedUrl: page } as const;
        const choices = yield* queryNewsSource(source, operatorPrincipal, preview);
        assert.equal(choices.status, "no_feed");
        const samples = {
          ...preview,
          examples: [choices.examples![0]!.url, choices.examples![1]!.url],
        } as const;
        const selected = (yield* queryNewsSource(source, operatorPrincipal, samples))
          .candidates[0]!;
        const { targetKey, filterDigest, credentialScopeKey } = selected;
        const save = yield* crud.dispatchCommand({
          command: "observation.subscription.create",
          requestId: RequestId.make("static-list"),
          payload: {
            subscriptionId,
            sourceKind: newsSourceDefinition.kind,
            targetKey,
            filterDigest,
            credentialScopeKey,
            ownerKind: "user_private",
            ownerId: "user",
            projectId: null,
          },
        });
        assert.equal(save.outcome.kind, "success");
        const cursor = ObservationFeedLive.readObservationLedgerCursor(subscriptionId);
        const poll = TestClock.adjust("16 minutes").pipe(Effect.andThen(h.runPollCycle()));
        const notices = sql`SELECT * FROM exodus_observation_deliveries`;
        yield* h.runPollCycle();
        assert.isEmpty(yield* notices);
        rows = ["two", "three", "one"];
        yield* poll;
        assert.lengthOf(yield* notices, 1);
        const changes = sql`
          SELECT summary_title AS title, payload_json ->> '$.change' AS kind
          FROM exodus_observation_events WHERE subscription_id = ${subscriptionId} AND is_baseline = 0
          ORDER BY received_at, event_id
        `;
        const before = yield* changes;
        rows.reverse();
        yield* poll;
        assert.deepEqual(yield* changes, before);
        title = "three revised";
        yield* poll;
        assert.deepEqual(yield* changes, [...before, { title, kind: "revised" }]);
        assert.lengthOf(yield* notices, 1);
        const prior = yield* cursor;
        tag = "ol";
        rows.push("while-away");
        yield* poll;
        assert.deepEqual(yield* cursor, prior);
        const stopped = reads;
        yield* poll;
        assert.equal(reads, stopped);
        const repair = (digest: string, requestId: string) =>
          crud.dispatchCommand({
            command: "observation.subscription.update",
            requestId: RequestId.make(requestId),
            expectedVersion: EntityVersion.make(1),
            payload: { subscriptionId, filterDigest: digest },
          });
        assert.notEqual((yield* repair(filterDigest, "stale-layout")).outcome.kind, "success");
        const next = (yield* queryNewsSource(source, operatorPrincipal, samples)).candidates[0]!;
        assert.notEqual(next.listKey, selected.listKey);
        assert.equal((yield* repair(next.filterDigest, "repaired-layout")).outcome.kind, "success");
        yield* poll;
        assert.lengthOf(yield* notices, 1);
        rows.push("after-repair");
        yield* poll;
        assert.lengthOf(yield* notices, 2);
        const repaired = yield* cursor;
        rows = ["one", "two"];
        yield* poll;
        assert.deepEqual(yield* cursor, repaired);
        const pause = yield* crud.dispatchCommand({
          command: "observation.subscription.pause",
          requestId: RequestId.make("pause-layout"),
          expectedVersion: EntityVersion.make(2),
          payload: { subscriptionId },
        });
        assert.equal(pause.outcome.kind, "success");
        const resume = yield* crud.dispatchCommand({
          command: "observation.subscription.resume",
          requestId: RequestId.make("resume-layout"),
          expectedVersion: EntityVersion.make(3),
          payload: { subscriptionId },
        });
        assert.equal(resume.outcome.kind, "error");
        const checked = yield* crud.dispatchCommand({
          command: "observation.subscription.update",
          requestId: RequestId.make("accept-smaller-list"),
          expectedVersion: EntityVersion.make(3),
          payload: { subscriptionId, filterDigest: next.filterDigest },
        });
        assert.equal(checked.outcome.kind, "success");
        assert.equal((yield* cursor)?.cursorToken, null);
      }).pipe(
        Effect.provideService(NewsSource, source),
        Effect.provide(
          layerObservationCrud.pipe(
            Layer.provide(CommandAdmission.layer.pipe(Layer.provide(EffectOutbox.layer))),
            Layer.provideMerge(h.layer),
          ),
        ),
      );
    }),
);

it.effect(
  "notifies once per new matching RSS item, without backfill, orphan facts or bot wakes",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      let extra = "";
      const requests: string[] = [];
      const page = "https://fixture.invalid/blog";
      const exchange: NewsFeedExchange = {
        get: ({ url }) =>
          Effect.sync(() => {
            requests.push(url);
            return {
              finalUrl: url,
              status: 200,
              headers: { "content-type": url === page ? "text/html" : "application/rss+xml" },
              body: new TextEncoder().encode(
                url === page
                  ? '<link rel="alternate" type="application/rss+xml" href="/feed">'
                  : '<rss version="2.0"><channel><item><title>Good baseline</title><guid>baseline</guid></item>' +
                      extra +
                      "</channel></rss>",
              ),
            };
          }),
      };
      const source = makeNewsSource(exchange);
      const harness = buildCollectorTestHarness({ news: exchange });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const preview = yield* queryNewsSource(source, operatorPrincipal, {
          kind: "preview",
          feedUrl: page,
          titleIncludes: "good",
          pollIntervalSeconds: 901,
          maxItems: 7,
        });
        const selected = preview.candidates[0]!;
        assert.equal(selected.targetKey, feedUrl);
        assert.deepEqual(selected.samples, ["Good baseline"]);
        assert.isEmpty(yield* sql`SELECT * FROM exodus_observation_subscriptions`);
        const { targetKey, filterDigest, credentialScopeKey } = selected;
        const crud = yield* ObservationCrud;
        const create = {
          command: "observation.subscription.create",
          requestId: RequestId.make("private-feed"),
          payload: {
            sourceKind: newsSourceDefinition.kind,
            targetKey,
            filterDigest,
            credentialScopeKey,
            ownerKind: "user_private",
            ownerId: "user",
            projectId: null,
          },
        } as const;
        const save = crud.dispatchCommand(create).pipe(Effect.provideService(NewsSource, source));
        const receipt = yield* save;
        assert.equal(receipt.outcome.kind, "success");
        assert.deepEqual(yield* save, receipt);
        assert.deepEqual(requests, [page, feedUrl, feedUrl]);
        const poll = TestClock.adjust("16 minutes").pipe(Effect.andThen(harness.runPollCycle()));
        const deliveries = sql`SELECT * FROM exodus_observation_deliveries`;
        yield* harness.runPollCycle();
        assert.deepEqual(requests, [page, feedUrl, feedUrl, feedUrl]);
        assert.equal((yield* sql`SELECT * FROM exodus_observation_cursors`).length, 1);
        assert.deepEqual(yield* deliveries, []);
        extra =
          "<item><title>Good fresh</title><guid>fresh</guid><description>Private details</description></item>" +
          "<item><title>Bad</title></item>" +
          "<item><title>Good backfill</title><pubDate>2020-01-01T00:00:00Z</pubDate></item>";
        yield* sql`CREATE TRIGGER refuse_notice BEFORE INSERT ON exodus_observation_deliveries
        BEGIN SELECT RAISE(ABORT,'simulated failure'); END`;
        yield* poll;
        assert.deepEqual(yield* deliveries, []);
        assert.equal((yield* sql`SELECT * FROM exodus_observation_events`).length, 1);
        yield* sql`DROP TRIGGER refuse_notice`;
        yield* poll;
        yield* poll;
        const rows = yield* deliveries;
        assert.equal(rows.length, 1);
        assert.notInclude(JSON.stringify(rows), "Private details");
        const notices = yield* sql`SELECT d.channel, d.rule_id, d.execution_ref, e.summary_title
        FROM exodus_observation_deliveries d JOIN exodus_observation_events e ON d.coalesce_key=e.event_id`;
        assert.deepEqual(notices, [
          {
            channel: "notification_view",
            rule_id: null,
            execution_ref: null,
            summary_title: "Good fresh",
          },
        ]);
        extra =
          extra.replace("Good fresh", "Good corrected") +
          "<item><title>Good unidentified</title></item>";
        yield* poll;
        assert.equal((yield* deliveries).length, 1);
        yield* sql`UPDATE exodus_observation_subscriptions SET status='paused'`;
        extra += "<item><title>Good ignored</title><guid>paused</guid></item>";
        yield* poll;
        assert.equal((yield* deliveries).length, 1);
        yield* sql`UPDATE exodus_observation_subscriptions SET status='active', version=version+2`;
        yield* poll;
        extra += "<item><title>Good after process loss</title><guid>restarted</guid></item>";
        yield* poll.pipe(Effect.provideService(ObservationProcessGeneration, "restarted"));
        assert.equal((yield* deliveries).length, 1);
        // Notifications and automation eligibility are independent. A later
        // baseline must not relabel a previously observed live article.
        assert.deepEqual(
          yield* sql`
          SELECT summary_title AS title,
            json_extract(fact_details_json, '$.automationTiming.offlineBatch') IS NOT NULL AS offline
          FROM exodus_observation_events ORDER BY summary_title
        `,
          [
            { title: "Good after process loss", offline: 1 },
            { title: "Good backfill", offline: 1 },
            { title: "Good baseline", offline: 1 },
            { title: "Good corrected", offline: 0 },
            { title: "Good fresh", offline: 0 },
            { title: "Good ignored", offline: 1 },
            { title: "Good unidentified", offline: 0 },
          ],
        );
        assert.isTrue(requests.slice(1).every((url) => url === feedUrl));
      }).pipe(
        Effect.provide(
          layerObservationCrud.pipe(
            Layer.provide(CommandAdmission.layer.pipe(Layer.provide(EffectOutbox.layer))),
            Layer.provideMerge(harness.layer),
          ),
        ),
      );
    }),
);

it.effect(
  "notifies project Issue and PR transitions, not baselines, private Bot facts or repeated reads",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      let changed = false;
      const harness = buildCollectorTestHarness({
        onGetIssue: () =>
          Effect.succeed(changed ? { ...issueDetail, title: "New title" } : issueDetail),
        onGetPr: () =>
          Effect.succeed(
            changed
              ? { ...prDetail, headSha: "2222222222222222222222222222222222222222" }
              : prDetail,
          ),
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const bot = BotId.make("private-issue");
        yield* seedBot(bot, "active");
        for (const [id, kind] of [
          ["issue", issueSourceDefinition.kind],
          ["pr", pullRequestSourceDefinition.kind],
        ] as const) {
          yield* seedSubscription({
            subscriptionId: id,
            sourceKind: kind,
            ownerKind: "project",
            ownerId: projectId,
            projectId,
            exclusiveBotId: null,
          });
        }
        yield* seedSubscription({
          subscriptionId: "private",
          sourceKind: issueSourceDefinition.kind,
          ownerKind: "bot_private",
          ownerId: bot,
          projectId,
          exclusiveBotId: bot,
        });
        const notices = sql`
        SELECT d.subscription_id AS sub,
          coalesce(json_extract(e.payload_json,'$.eventType'), json_extract(e.payload_json,'$.transition.kind')) AS change
        FROM exodus_observation_deliveries d JOIN exodus_observation_events e ON d.coalesce_key=e.event_id
        WHERE d.channel='notification_view' ORDER BY sub, change
      `;
        yield* harness.runPollCycle();
        assert.deepEqual(yield* notices, []);
        const query = yield* ObservationQuery.ObservationQuery;
        for (const id of ["issue", "pr"]) {
          const { subscription } = yield* query.getSubscription({
            subscriptionId: ObservationSubscriptionId.make(id),
          });
          assert.deepEqual(subscription?.collection, {
            lastAttemptAt: at,
            lastSuccessAt: at,
            failure: null,
            retryAt: null,
          });
        }
        changed = true;
        for (let i = 0; i < 2; i++) {
          yield* TestClock.adjust("16 minutes");
          yield* harness.runPollCycle();
        }
        assert.deepEqual(yield* notices, [
          { sub: "issue", change: "issue_title_updated" },
          { sub: "pr", change: "checks_passed" },
          { sub: "pr", change: "head_updated" },
        ]);
      }).pipe(Effect.provide(ObservationQuery.layer.pipe(Layer.provideMerge(harness.layer))));
    }),
);

it.effect("keeps direct ICS and CalDAV changes separate even for the same event UID", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(at));
    const url = "https://fixture.invalid/cal/";
    let revision = 1;
    const calendar = makeCalendarCollectorDriver({
      perform: (request) => {
        const body =
          request.kind === "webdav" && request.method !== "GET"
            ? '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/cal/event.ics</d:href></d:response><d:sync-token>urn:sync:' +
              revision +
              "</d:sync-token></d:multistatus>"
            : [
                "BEGIN:VCALENDAR",
                "VERSION:2.0",
                "BEGIN:VEVENT",
                "UID:same-uid",
                "DTSTART:20261128T000000Z",
                "DTEND:20261128T010000Z",
                "SUMMARY:Private revision " + revision,
                "END:VEVENT",
                "END:VCALENDAR",
                "",
              ].join("\r\n");
        return Effect.succeed({
          status: body.startsWith("<") ? 207 : 200,
          headers: {},
          body: new TextEncoder().encode(body),
        });
      },
    });
    const harness = buildCollectorTestHarness({ calendar });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const body = JSON.stringify({
        access: "caldav",
        calendarUrl: url,
        username: "fixture-user",
        credential: JSON.stringify({ provider: "fixture", reference: "caldav/fixture" }),
      });
      const digest = NodeCrypto.createHash("sha256").update(body).digest("hex");
      const ics = { access: "ics", feedUrl: url } as const;
      for (const [id, cred, filter] of [
        ["ics", "user:calendar", normalizeCalendarFilterDigest(ics)],
        ["dav", "registry:" + digest, "registry:v1:" + digest + ":" + body],
      ] as const) {
        yield* sql`
          INSERT INTO exodus_observation_subscriptions (
            subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
            owner_kind, owner_id, status, version, created_at, updated_at
          ) VALUES (${id}, ${calendarSourceDefinition.kind}, ${url}, ${cred}, ${filter},
            'user_private', 'user', 'active', 1, ${at}, ${at})
        `;
      }
      const notices = sql`SELECT subscription_id FROM exodus_observation_deliveries WHERE channel='notification_view' ORDER BY subscription_id`;
      yield* harness.runPollCycle();
      assert.deepEqual(yield* notices, []);
      assert.equal((yield* sql`SELECT * FROM exodus_calendar_checkpoints`).length, 2);
      revision++;
      for (let i = 0; i < 2; i++) {
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
      }
      assert.deepEqual(yield* notices, [{ subscription_id: "dav" }, { subscription_id: "ics" }]);
    }).pipe(Effect.provide(harness.layer));
  }),
);

const seedPush = (
  driver: Pick<PushObservationCollector, "definition">,
  subscriptionId = "fixture-push",
) =>
  seedSubscription({
    subscriptionId,
    sourceKind: driver.definition.kind,
    ownerKind: "project",
    ownerId: projectId,
    projectId,
    exclusiveBotId: null,
  });

const mountWorkspaceFileWatch = Effect.fn("ObservationCollectorTest.mountWorkspaceFileWatch")(
  function* (root: string, runPollCycle: () => Effect.Effect<void>) {
    const fs = yield* FileSystem.FileSystem;
    const directory = root + "/watched";
    yield* fs.makeDirectory(directory);
    const sql = yield* SqlClient.SqlClient;
    const watch = yield* WorkspaceFileWatchReadout;
    const id = ObservationSubscriptionId.make("workspace-recovery");
    const receipt = () => watch.readReceipt(id, EntityVersion.make(1));
    const config = { projectId, directory, includeGlobs: ["*.md"] };
    yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Files', ${root}, '[]', ${at}, ${at})
  `;
    yield* seedSubscription({
      subscriptionId: id,
      sourceKind: workspaceFileSourceDefinition.kind,
      ownerKind: "project",
      ownerId: projectId,
      projectId,
      exclusiveBotId: null,
    });
    yield* sql`UPDATE exodus_observation_subscriptions
    SET target_key = ${workspaceFileTargetKey(config)}, filter_digest = ${workspaceFileFilterDigest(config)},
      credential_scope_key = 'host-local' WHERE subscription_id = ${id}`;
    yield* runPollCycle();
    assert.equal(receipt()?.state, "watching");
    return { id, directory, receipt };
  },
);

it.live("remounts a replaced directory at the same revision and stops on project revocation", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const harness = buildCollectorTestHarness({ pollDueHint: DueHint.make() });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { id, directory, receipt } = yield* mountWorkspaceFileWatch(root, harness.runPollCycle);
      // A moved directory can leave a live native listener attached to the wrong inode.
      yield* fs.rename(directory, root + "/old");
      yield* harness.runPollCycle();
      assert.deepEqual(receipt(), { state: "failed", failure: "directory_unavailable" });
      const interrupted = yield* ObservationFeedLive.readObservationLedgerCursor(id);
      assert.equal(interrupted?.historyGap?.gapThroughAt, null);
      yield* fs.makeDirectory(directory);
      yield* fs.writeFileString(directory + "/missed.md", "offline");
      yield* harness.runPollCycle();
      assert.equal(receipt()?.state, "watching");
      const recovered = yield* ObservationFeedLive.readObservationLedgerCursor(id);
      assert.equal(recovered?.historyGap?.detectedAt, interrupted?.historyGap?.detectedAt);
      assert.isString(recovered?.historyGap?.gapThroughAt);
      yield* sql`UPDATE exodus_projects SET workspace_root = ${root + "/old"} WHERE project_id = ${projectId}`;
      // The native callback must drop its handle even before the next reconciliation.
      yield* fs.writeFileString(directory + "/revoked.md", "revoked");
      yield* Effect.promise(() =>
        vi.waitFor(
          () => assert.deepEqual(receipt(), { state: "failed", failure: "watch_unavailable" }),
          {
            timeout: 3000,
          },
        ),
      );
      yield* harness.runPollCycle();
      assert.deepEqual(receipt(), { state: "failed", failure: "not_authorized" });
      assert.isEmpty(
        yield* sql`SELECT 1 FROM exodus_observation_events
        WHERE subscription_id = ${id} AND is_baseline = 0`,
      );
    }).pipe(Effect.provide(harness.layer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live.each(["project removal", "subscription change"] as const)(
  "stops a paged file reconciliation after %s and resumes from the durable page",
  (change) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const harness = buildCollectorTestHarness();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { id, directory } = yield* mountWorkspaceFileWatch(root, harness.runPollCycle);
        yield* sql`UPDATE exodus_observation_subscriptions SET status='paused', version=2 WHERE subscription_id=${id}`;
        yield* harness.runPollCycle();
        for (let i = 0; i <= WORKSPACE_FILE_FACT_LIMIT; i++) {
          yield* fs.writeFileString(directory + "/" + i + ".md", String(i));
        }
        yield* sql`UPDATE exodus_observation_subscriptions SET status='active', version=3 WHERE subscription_id=${id}`;
        // The first page and the invalidation become visible at the same transaction boundary.
        const invalidate =
          change === "project removal"
            ? sql`UPDATE exodus_projects SET deleted_at = updated_at`
            : sql`UPDATE exodus_observation_subscriptions SET version=4 WHERE subscription_id=NEW.subscription_id`;
        yield* sql`CREATE TEMP TRIGGER invalidate_watch AFTER UPDATE ON exodus_observation_cursors
          BEGIN ${invalidate}; END`;
        yield* harness.runPollCycle();
        const facts = sql`SELECT event_id FROM exodus_observation_events WHERE subscription_id=${id} AND is_baseline=0`;
        assert.lengthOf(yield* facts, WORKSPACE_FILE_FACT_LIMIT);
        yield* sql`DROP TRIGGER invalidate_watch`;
        yield* sql`UPDATE exodus_projects SET deleted_at=NULL WHERE project_id=${projectId}`;
        yield* harness.runPollCycle();
        assert.lengthOf(yield* facts, WORKSPACE_FILE_FACT_LIMIT + 1);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("releases a push session on host scope exit and remounts in a fresh scope", () =>
  Effect.gen(function* () {
    const events: string[] = [];
    let owns = false;
    const driver: PushObservationCollector = {
      lifecycle: "push",
      definition: hostPerceptionSourceDefinition,
      start: () =>
        Effect.sync(() => {
          assert.isFalse(owns);
          owns = true;
          events.push("start");
        }),
      stop: () =>
        Effect.sync(() => {
          assert.isTrue(owns);
          owns = false;
          events.push("stop");
        }),
    };
    for (let i = 0; i < 2; i++) {
      const h = buildCollectorTestHarness({ push: [driver] });
      yield* Effect.gen(function* () {
        yield* seedPush(driver);
        yield* h.runPollCycle();
        yield* h.runPollCycle();
        assert.isTrue(owns);
      }).pipe(Effect.provide(h.layer));
      assert.isFalse(owns);
    }
    assert.deepEqual(events, ["start", "stop", "start", "stop"]);
  }),
);
it.effect(
  "keeps old push ownership until stop succeeds on revision, and retries inactive teardown",
  () =>
    Effect.gen(function* () {
      const events: string[] = [];
      let fail = 0;
      const driver: PushObservationCollector = {
        lifecycle: "push",
        definition: hostPerceptionSourceDefinition,
        start: (sub) =>
          Effect.sync(() => {
            events.push("start" + sub.version);
          }),
        stop: () =>
          Effect.suspend(() => {
            events.push("stop");
            return fail-- > 0
              ? Effect.fail(new ObservationCollectorFailed({ detail: "fixture transient close" }))
              : Effect.void;
          }),
      };
      const h = buildCollectorTestHarness({ push: [driver] });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedPush(driver);
        yield* h.runPollCycle();
        fail = 1;
        yield* sql`UPDATE exodus_observation_subscriptions SET version=2 WHERE subscription_id='fixture-push'`;
        yield* h.runPollCycle();
        assert.deepEqual(events, ["start1", "stop"]);
        yield* h.runPollCycle();
        assert.deepEqual(events, ["start1", "stop", "stop", "start2"]);
        fail = 1;
        yield* sql`UPDATE exodus_observation_subscriptions SET status='paused', version=3 WHERE subscription_id='fixture-push'`;
        yield* h.runPollCycle();
        yield* h.runPollCycle();
        yield* h.runPollCycle();
      }).pipe(Effect.provide(h.layer));
      assert.deepEqual(events, ["start1", "stop", "stop", "start2", "stop", "stop"]);
    }),
);
it.effect(
  "disposes the originally mounted driver when a seeded persisted kind is reclassified",
  () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const driver = (
        id: string,
        definition: PushObservationCollector["definition"],
      ): PushObservationCollector => ({
        lifecycle: "push",
        definition,
        start: () =>
          Effect.sync(() => {
            events.push(id + " start");
          }),
        stop: () =>
          Effect.sync(() => {
            events.push(id + " stop");
          }),
      });
      const a = driver("a", hostPerceptionSourceDefinition),
        b = driver("b", { ...hostPerceptionSourceDefinition, kind: externalKind });
      const h = buildCollectorTestHarness({ push: [a, b] });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedPush(a);
        yield* h.runPollCycle();
        // A persisted-data compatibility case. Public subscription updates do not change source kind.
        yield* sql`UPDATE exodus_observation_subscriptions SET version=2,source_kind=${b.definition.kind} WHERE subscription_id='fixture-push'`;
        yield* h.runPollCycle();
      }).pipe(Effect.provide(h.layer));
      assert.deepEqual(events, ["a start", "a stop", "b start", "b stop"]);
    }),
);

it.effect("retries a transient shutdown error and releases an actual local handle", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const handleScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
      Scope.close(scope, Exit.void),
    );
    let handle: FileSystem.File | undefined;
    let tries = 0;
    const driver: PushObservationCollector = {
      lifecycle: "push",
      definition: hostPerceptionSourceDefinition,
      start: () =>
        fs.open(import.meta.filename, { flag: "r" }).pipe(
          Effect.provideService(Scope.Scope, handleScope),
          Effect.orDie,
          Effect.tap((file) =>
            Effect.sync(() => {
              handle = file;
            }),
          ),
          Effect.asVoid,
        ),
      stop: () =>
        Effect.suspend(() => {
          if (++tries === 1)
            return Effect.fail(new ObservationCollectorFailed({ detail: "fixture close busy" }));
          return Scope.close(handleScope, Exit.void);
        }),
    };
    const h = buildCollectorTestHarness({ push: [driver] });
    const file = yield* Effect.gen(function* () {
      yield* seedPush(driver, "fixture-handle");
      yield* h.runPollCycle();
      if (handle === undefined) return yield* Effect.die("fixture did not open its handle");
      assert.equal((yield* handle.stat).type, "File");
      return handle;
    }).pipe(Effect.provide(h.layer));
    assert.equal(tries, 2);
    const closed = yield* file.stat.pipe(Effect.exit);
    assert.equal(closed._tag, "Failure");
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

it.effect("reports failed shutdown after bounded attempts and still releases other sessions", () =>
  Effect.gen(function* () {
    const events: string[] = [];
    const driver: PushObservationCollector = {
      lifecycle: "push",
      definition: hostPerceptionSourceDefinition,
      start: () => Effect.void,
      stop: (id) =>
        Effect.suspend(() => {
          events.push(id);
          return id.endsWith("fails")
            ? Effect.fail(new ObservationCollectorFailed({ detail: "fixture always busy" }))
            : Effect.void;
        }),
    };
    const h = buildCollectorTestHarness({ push: [driver] });
    const exit = yield* Effect.gen(function* () {
      for (const id of ["fixture-fails", "fixture-ok"]) yield* seedPush(driver, id);
      yield* h.runPollCycle();
    }).pipe(Effect.provide(h.layer), Effect.exit);
    assert.equal(exit._tag, "Failure");
    assert.deepEqual(events.toSorted(), ["fixture-fails", "fixture-fails", "fixture-ok"]);
  }),
);
it.effect(
  "interrupts and joins a cooperative stuck close, with one retry and no detached stop task",
  () =>
    Effect.gen(function* () {
      let started = 0,
        finished = 0;
      const entered = yield* Deferred.make<void>();
      const driver: PushObservationCollector = {
        lifecycle: "push",
        definition: hostPerceptionSourceDefinition,
        start: () => Effect.void,
        stop: () =>
          Effect.suspend(() => {
            started++;
            return Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(
                Effect.sync(() => {
                  finished++;
                }),
              ),
            );
          }),
      };
      const h = buildCollectorTestHarness({ push: [driver] });
      const handle = yield* Effect.gen(function* () {
        yield* seedPush(driver, "fixture-slow");
        yield* h.runPollCycle();
      }).pipe(Effect.provide(h.layer), Effect.exit, Effect.forkChild);
      yield* Deferred.await(entered);
      yield* TestClock.adjust("11 seconds");
      const exit = yield* Fiber.join(handle);
      assert.equal(exit._tag, "Failure");
      assert.equal(started, 2);
      assert.equal(finished, 2);
    }),
);

it.effect(
  "joins a real scheduler's in-flight push startup before disposing previously acquired drivers",
  () =>
    Effect.gen(function* () {
      const activate = yield* Deferred.make<void>(),
        starting = yield* Deferred.make<void>(),
        cleaning = yield* Deferred.make<void>(),
        allow = yield* Deferred.make<void>();
      const journal: string[] = [];
      const driver: PushObservationCollector = {
        lifecycle: "push",
        definition: hostPerceptionSourceDefinition,
        start: (sub) =>
          sub.subscriptionId === "fixture-b"
            ? Deferred.succeed(starting, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(
                  Deferred.succeed(cleaning, undefined).pipe(
                    Effect.andThen(Deferred.await(allow)),
                    Effect.andThen(Effect.sync(() => journal.push("b start joined"))),
                  ),
                ),
              )
            : Effect.sync(() => {
                journal.push("a online");
              }),
        stop: () =>
          Effect.sync(() => {
            journal.push("a closed");
          }),
      };
      const h = buildCollectorTestHarness({
        push: [driver],
        activateLiveScheduler: Deferred.await(activate),
      });
      const owner = yield* Effect.gen(function* () {
        yield* seedPush(driver, "fixture-a");
        yield* seedPush(driver, "fixture-b");
        yield* Deferred.succeed(activate, undefined);
        yield* Deferred.await(starting);
      }).pipe(Effect.provide(h.layer), Effect.forkChild);
      yield* Deferred.await(cleaning);
      const before = [...journal];
      yield* Deferred.succeed(allow, undefined);
      yield* Fiber.join(owner);
      assert.deepEqual(before, ["a online"]);
      assert.deepEqual(journal, ["a online", "b start joined", "a closed"]);
    }),
);

it.effect(
  "the host fences a previously admitted callback even if the scheduler has not joined it",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>(),
        first = yield* Deferred.make<void>(),
        release = yield* Deferred.make<void>();
      const caller = yield* Effect.scope;
      const order: string[] = [];
      let running: Fiber.Fiber<void> | undefined;
      const driver: PushObservationCollector = {
        lifecycle: "push",
        definition: hostPerceptionSourceDefinition,
        start: (sub) =>
          sub.subscriptionId.endsWith("b")
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(
                  Deferred.succeed(first, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.andThen(
                      Effect.sync(() => {
                        order.push("b joined");
                      }),
                    ),
                  ),
                ),
              )
            : Effect.sync(() => {
                order.push("a online");
              }),
        stop: () =>
          Effect.sync(() => {
            order.push("a stopped");
          }).pipe(Effect.andThen(Deferred.succeed(first, undefined)), Effect.asVoid),
      };
      const h = buildCollectorTestHarness({ push: [driver] });
      const host = yield* Effect.gen(function* () {
        yield* seedPush(driver, "fixture-a");
        yield* seedPush(driver, "fixture-b");
        running = yield* Effect.forkIn(h.runPollCycle(), caller);
        yield* Deferred.await(started);
      }).pipe(Effect.provide(h.layer), Effect.forkChild);
      yield* Deferred.await(first);
      const atShutdown = [...order];
      yield* Deferred.succeed(release, undefined);
      if (running) yield* Fiber.interrupt(running);
      yield* Fiber.join(host);
      assert.deepEqual(atShutdown, ["a online"]);
      assert.deepEqual(order, ["a online", "b joined", "a stopped"]);
    }),
);

it.effect(
  "reports Gmail failures without advancing the cursor and keeps gaps visible after recovery",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      let mode: "ok" | "auth_failed" | "rate_limited" | "gap" = "auth_failed";
      const harness = buildCollectorTestHarness({
        gmail: (_cfg, _scope, op) => {
          if (mode === "auth_failed" || mode === "rate_limited") return Effect.fail({ _tag: mode });
          if (op.kind === "history" && mode === "gap")
            return Effect.succeed({ status: 404 as const });
          return Effect.succeed({
            status: 200 as const,
            body: op.kind === "list" ? {} : { historyId: mode === "gap" ? "207" : "200" },
          });
        },
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedGmailCollector();
        const accounts = yield* Effect.service(ExternalAccountRegistry).pipe(
          Effect.provide(
            externalAccountRegistryLayer.pipe(Layer.provide(Layer.mock(OAuthTokenManager)({}))),
          ),
        );
        const read = accounts.list().pipe(Effect.map((rows) => rows[0]?.collections?.[0]));
        assert.equal((yield* read)?.state, "awaiting_sync");
        yield* harness.runPollCycle();
        assert.deepEqual(yield* read, {
          subscriptionId: gmailFixtureStart,
          state: "auth_failed",
          lastSuccessAt: null,
          lastFailureAt: at,
          hasHistoryGap: false,
        });
        assert.deepEqual(
          yield* sql`SELECT 1 FROM exodus_observation_cursors WHERE subscription_id = ${gmailFixtureStart}`,
          [],
        );
        yield* sql`UPDATE exodus_external_accounts SET secret_generation = 3, published_generation = 3 WHERE account_id = ${gmailFixtureAccount}`;
        assert.equal((yield* read)?.state, "awaiting_sync");
        mode = "ok";
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        const recovered = yield* read;
        assert.equal(recovered?.state, "recovered");
        assert.equal(recovered?.lastFailureAt, at);
        assert.isNotNull(recovered?.lastSuccessAt);
        // Starting another OAuth attempt leaves the current credential in service.
        yield* sql`UPDATE exodus_external_accounts SET secret_generation = 4 WHERE account_id = ${gmailFixtureAccount}`;
        mode = "rate_limited";
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal((yield* read)?.state, "rate_limited");
        assert.equal((yield* read)?.lastSuccessAt, recovered?.lastSuccessAt);
        yield* sql`UPDATE exodus_external_accounts SET secret_generation = 5, published_generation = 5 WHERE account_id = ${gmailFixtureAccount}`;
        assert.equal((yield* read)?.state, "awaiting_sync");
        assert.isNull((yield* read)?.lastSuccessAt);
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal((yield* read)?.state, "rate_limited");
        assert.isNull((yield* read)?.lastSuccessAt);
        assert.deepEqual(
          yield* sql`SELECT last_success_at, last_complete_at FROM exodus_external_collection_health
            WHERE subscription_id = ${gmailFixtureStart}`,
          [{ last_success_at: null, last_complete_at: null }],
        );
        mode = "gap";
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal((yield* read)?.state, "recovered");
        assert.equal((yield* read)?.hasHistoryGap, true);
        yield* sql`UPDATE exodus_observation_subscriptions SET status = 'paused' WHERE subscription_id = ${gmailFixtureStart}`;
        assert.equal((yield* read)?.state, "paused");
        yield* sql`UPDATE exodus_external_accounts SET status = 'revoked', revoked_at = ${at} WHERE account_id = ${gmailFixtureAccount}`;
        assert.equal((yield* read)?.state, "revoked");
        assert.deepEqual(
          yield* sql`SELECT 1 FROM exodus_observation_deliveries WHERE subscription_id = ${gmailFixtureStart}`,
          [],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect(
  "keeps one matching paused Gmail change for authorized history without alerting or executing",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const sender = "sender@example.invalid";
      const seen: string[] = [];
      const harness = buildCollectorTestHarness({
        gmail: (_config, _scope, op) => {
          seen.push(
            op.kind === "history"
              ? "history:" + op.start
              : op.kind === "message"
                ? "message:" + op.id
                : op.kind,
          );
          const ok = (body: unknown) => Effect.succeed({ status: 200 as const, body });
          if (op.kind === "profile") return ok({ historyId: "200" });
          if (op.kind === "list") return ok({});
          if (op.kind === "history") {
            // Gmail can announce one addition as both a message and a label change.
            const added = ["match", "different", "archived"].map((id) => ({ message: { id } }));
            const row = { id: "201", messagesAdded: added, labelsAdded: [added[0]] };
            return ok({ historyId: "201", history: op.start === "200" ? [row] : [] });
          }
          if (op.kind !== "message") return Effect.die("Unexpected Gmail operation");
          const value = op.id === "different" ? "other@example.invalid" : "A <" + sender + ">";
          return ok({
            id: op.id,
            threadId: "mail",
            labelIds: op.id === "archived" ? [] : ["INBOX"],
            payload: { headers: [{ name: "From", value }] },
          });
        },
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const registry = yield* EnvironmentSourceRegistry;
        const subscriptionId = gmailFixtureStart;
        const reader = BotId.make("reader");
        const other = BotId.make("observer");
        yield* seedBot(reader, "active");
        yield* seedBot(other, "active");
        yield* seedGmailCollector(
          normalizeMailFilter({ accountId: gmailFixtureAccount, label: "INBOX", sender }),
        );
        yield* harness.runPollCycle();
        const change = (
          command: "observation.subscription.pause" | "observation.subscription.resume",
          expectedVersion: EntityVersion,
        ) =>
          sql.withTransaction(
            setSubscriptionStatus(
              {
                command,
                expectedVersion,
                payload: { subscriptionId },
                requestId: RequestId.make(command),
              },
              ObservationInstant.make(at),
              registry,
            ),
          );
        const paused = yield* change("observation.subscription.pause", EntityVersion.make(1));
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.deepEqual(seen, ["profile", "list"]);
        yield* change("observation.subscription.resume", paused.subscription.version);
        // A deterministic private rule is independent of granting any Bot access.
        yield* seedPrivateWorkflowRule(subscriptionId, "mail-notice", at);
        // Two messages fit a collection pass; re-read the partial page and poll once after catch-up.
        for (let poll = 0; poll < 3; poll++) {
          yield* TestClock.adjust("16 minutes");
          yield* harness.runPollCycle();
          yield* drainAutomationFeed();
        }
        assert.equal(seen.at(-1), "history:201");
        assert.deepEqual(seen.filter((step) => step.startsWith("message:")).sort(), [
          "message:archived",
          "message:different",
          "message:match",
        ]);
        const events = yield* sql<{ key: string; source: SourceId }>`
          SELECT dedupe_key AS key, source_id AS source FROM exodus_observation_events
          WHERE subscription_id=${subscriptionId} AND is_baseline = 0
        `;
        assert.deepEqual(
          events.map((event) => event.key),
          ["gmail-history:201:match"],
        );
        const row = events[0];
        assert(row);
        const source = yield* lookupFormalSource(row.source);
        assert(source);
        const access = (targetBotId: BotId) =>
          sql
            .withTransaction(verifyLiveSourceDisclosureInTx({ targetBotId, source }))
            .pipe(Effect.map((r) => r.decision));
        assert.equal(yield* access(reader), "deny");
        const granted = yield* dispatchDisclosureCommand({
          command: GrantSourceDisclosureCommand,
          requestId: RequestId.make("mail-consent"),
          payload: { targetBotId: reader, subscriptionId },
        });
        assert.equal(granted.outcome.kind, "success");
        assert.equal(yield* access(reader), "allow");
        assert.equal(yield* access(other), "deny");
        const deliveries = yield* sql`
          SELECT e.dedupe_key AS key, d.channel, d.status FROM exodus_observation_deliveries d
          JOIN json_each(d.event_ids_json) ids
          JOIN exodus_observation_events e ON e.event_id = ids.value
          WHERE d.subscription_id=${subscriptionId}
        `;
        assert.deepEqual(deliveries, [
          { key: row.key, channel: "deterministic_execution", status: "suppressed_offline" },
        ]);
      }).pipe(
        Effect.provide(
          layerSourceAuthorizationWithFolders(layerNoScratchProjects).pipe(
            Layer.provideMerge(harness.layer),
          ),
        ),
      );
    }),
);

it.effect(
  "keeps saved file subscriptions with the receipt owner in either contribution order",
  () =>
    Effect.gen(function* () {
      const starts: string[] = [];
      const contribution = (name: string): PushObservationCollector => ({
        lifecycle: "push",
        definition: workspaceFileSourceDefinition,
        start: () =>
          Effect.sync(() => {
            starts.push(name);
          }),
        stop: () => Effect.void,
      });
      const a = contribution("a");
      const b = contribution("b");
      for (const push of [
        [a, b],
        [b, a],
      ]) {
        const harness = buildCollectorTestHarness({ push });
        yield* Effect.gen(function* () {
          const watch = yield* WorkspaceFileWatchReadout;
          // A stale config must fail on its provider, even if a replacement would accept it.
          yield* seedPush(a);
          yield* harness.runPollCycle();
          assert.equal(
            watch.readReceipt(ObservationSubscriptionId.make("fixture-push"), EntityVersion.make(1))
              ?.state,
            "failed",
          );
          assert.deepEqual(starts, []);
        }).pipe(Effect.provide(harness.layer));
      }
    }),
);

it.effect.each([
  "backlog",
  "revoked during backlog",
  "restart",
  "resume",
  "rule resume",
  "explicit catchup",
  "empty last page",
  "restart during catchup",
  "UIDVALIDITY changed",
] as const)("catches up a 17-message IMAP backlog in bounded bursts: %s", (scenario) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(at));
    const accountId = "catchup-imap-fixture";
    const subId = "catchup-imap-subscription";
    const scopeKey = externalAccountCredentialScopeKey(IMAP_CONNECTOR_KIND, accountId);
    let uidNext = 1;
    let uidValidity = 7;
    let connections = 0;
    const harness = buildCollectorTestHarness({
      readFixtureSecret: () =>
        Effect.succeedSome(
          new TextEncoder().encode(
            JSON.stringify({
              hostname: "imap.fixture.invalid",
              user: "fixture",
              passwordReference: { provider: "test-keychain", reference: "fixture" },
            }),
          ),
        ),
      imap: async (options, collect) => {
        connections++;
        await options.authorize();
        return collect({
          status: { uidValidity, uidNext },
          search: async (first, last) =>
            Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i),
          read: async (uid) => {
            if (scenario === "empty last page" && uid === 17) return null;
            return {
              uid,
              messageId: "id" + uid,
              threadId: "thread",
              timeMs: 0,
              subject: "Fixture",
              sender: "sender",
              attachments: [],
              text: "pure data",
            };
          },
        });
      },
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO exodus_external_accounts (
          account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
          secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
        ) VALUES (${accountId}, ${IMAP_CONNECTOR_KIND}, 'synthetic', ${JSON.stringify([IMAP_READONLY_SCOPE])},
          ${scopeKey}, 'active', 1, 1, NULL, NULL, ${at}, ${at})
      `;
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) VALUES (${subId}, ${mailSourceDefinition.kind}, ${"imap:" + accountId}, ${scopeKey},
          ${normalizeImapFilter({ accountId, mailbox: "INBOX" })},
          'user_private', 'user', 'active', 1, ${at}, ${at})
      `;
      const arrivals = sql<{ n: number }>`
          SELECT COUNT(*) AS n FROM exodus_observation_events
          WHERE subscription_id=${subId} AND is_baseline = 0`;
      const cursor = sql<{ token: string; covered: string | null }>`
          SELECT cursor_value AS token, covered_through_at AS covered
          FROM exodus_observation_cursors WHERE subscription_id=${subId}`;
      const subscriptionId = ObservationSubscriptionId.make(subId);
      const sub = yield* readSubscriptionInTx(subscriptionId);
      assert(sub);
      const interrupted = scenario !== "backlog" && scenario !== "revoked during backlog";
      const restarted = scenario === "restart during catchup";
      const catchup =
        scenario === "explicit catchup" ||
        scenario === "empty last page" ||
        restarted ||
        scenario === "UIDVALIDITY changed";
      const starts = yield* observeWorkerStarts(sub, catchup);
      // Empty first bounded snapshot keeps the normal idle rhythm.
      yield* scenario === "restart" || catchup
        ? harness
            .runPollCycle()
            .pipe(Effect.provideService(ObservationProcessGeneration, "prior-process"))
        : harness.runPollCycle();
      assert.equal(yield* starts, 0);
      assert.equal(connections, 1);
      yield* TestClock.adjust("11 seconds");
      yield* harness.runPollCycle();
      assert.equal(connections, 1, "an idle mailbox is not polled early");

      uidNext = 18;
      yield* TestClock.adjust("15 minutes");
      if (scenario === "resume") {
        const registry = yield* EnvironmentSourceRegistry;
        for (const command of [
          "observation.subscription.pause",
          "observation.subscription.resume",
        ] as const) {
          yield* sql.withTransaction(
            setSubscriptionStatus(
              {
                command,
                expectedVersion: EntityVersion.make(
                  command === "observation.subscription.pause" ? 1 : 2,
                ),
                payload: { subscriptionId },
                requestId: RequestId.make(command),
              },
              ObservationInstant.make(DateTime.formatIso(yield* DateTime.now)),
              registry,
            ),
          );
        }
      } else if (scenario === "rule resume") {
        const grants = yield* AutomationGrants;
        for (const paused of [true, false]) {
          const receipt = yield* grants.dispatchCommand({
            command: "automation.setPaused",
            requestId: RequestId.make("pause-rule-" + paused),
            expectedVersion: EntityVersion.make(paused ? 1 : 2),
            payload: { subscriptionId, ruleId: ObservationRuleId.make("rule:collector"), paused },
          });
          assert.equal(receipt.outcome.kind, "success");
        }
      } else if (interrupted) {
        yield* reconcileObservationSubscriptionsOnStartup(DateTime.formatIso(yield* DateTime.now));
      }
      const firstPage = harness.runPollCycle().pipe(Effect.andThen(starts));
      if (interrupted) {
        const firstStarts = yield* restarted
          ? firstPage.pipe(Effect.provideService(ObservationProcessGeneration, "first-page"))
          : firstPage;
        assert.equal(firstStarts, 0);
      } else yield* harness.runPollCycle();
      assert.equal(connections, 2);
      assert.equal((yield* arrivals)[0]?.n, 8);
      assert.equal((yield* cursor)[0]?.covered, null);
      if (interrupted) uidNext = 19;
      if (restarted) {
        yield* reconcileObservationSubscriptionsOnStartup(DateTime.formatIso(yield* DateTime.now));
        assert.equal(yield* starts, 0);
      }
      if (scenario === "UIDVALIDITY changed") {
        uidValidity++;
        yield* TestClock.adjust("11 seconds");
        yield* harness.runPollCycle();
        assert.equal(yield* starts, 0);
        assert.deepEqual(
          yield* sql`SELECT status FROM exodus_observation_deliveries WHERE rule_id='rule:collector'`,
          [{ status: "suppressed_offline" }],
        );
        return;
      }

      if (scenario === "revoked during backlog") {
        yield* sql`
          UPDATE exodus_external_accounts SET status='revoked', secret_generation=2, published_generation=NULL, revoked_at=${at}
          WHERE account_id=${accountId}`;
        for (let i = 0; i < 4; i++) {
          yield* TestClock.adjust("11 seconds");
          yield* harness.runPollCycle();
        }
        assert.equal(connections, 2, "catch-up never reconnects a revoked account");
        assert.equal((yield* arrivals)[0]?.n, 8);
        return;
      }

      // Still behind: the next bounded round runs after the short catch-up interval.
      yield* TestClock.adjust("11 seconds");
      yield* harness.runPollCycle();
      assert.equal(connections, 3);
      assert.equal((yield* arrivals)[0]?.n, 16);
      if (interrupted) assert.equal(yield* starts, 0);
      if (restarted) uidNext++;
      yield* TestClock.adjust("11 seconds");
      yield* harness.runPollCycle();
      assert.equal(connections, 4);
      const expected = scenario === "empty last page" ? 16 : restarted ? 18 : 17;
      assert.equal((yield* arrivals)[0]?.n, expected);
      if (interrupted) {
        const allowed = catchup ? 1 : 0;
        assert.equal(yield* starts, allowed);
        if (catchup) {
          assert.deepEqual(
            yield* sql`SELECT status, json_array_length(event_ids_json) AS members
              FROM exodus_observation_deliveries WHERE rule_id='rule:collector'`,
            [{ status: "admitted", members: expected }],
          );
        }
        const [offline] = yield* sql<{ n: number }>`
            SELECT count(*) AS n FROM exodus_observation_events
            WHERE json_extract(fact_details_json,'$.automationTiming.offlineBatch')='imap:7:v1'`;
        assert.equal(offline?.n, scenario === "rule resume" ? 0 : expected);
        if (scenario === "rule resume") {
          assert.deepEqual(
            yield* sql`SELECT count(*) AS n FROM exodus_observation_deliveries
              WHERE status='suppressed_offline'`,
            [{ n: 17 }],
          );
        }
        yield* TestClock.adjust("11 seconds");
        yield* harness.runPollCycle();
        assert.equal((yield* arrivals)[0]?.n, expected + 1);
        assert.equal(yield* starts, allowed + 1);
        yield* TestClock.adjust("16 minutes");
        yield* harness.runPollCycle();
        assert.equal(yield* starts, allowed + 1);
        return;
      }
      assert.notEqual((yield* cursor)[0]?.covered, null, "caught up");

      // Caught up: back to the normal interval.
      yield* TestClock.adjust("11 seconds");
      yield* harness.runPollCycle();
      assert.equal(connections, 4, "no early poll once caught up");
      yield* TestClock.adjust("15 minutes");
      yield* harness.runPollCycle();
      assert.equal(connections, 5);
    }).pipe(Effect.provide(workerServices.pipe(Layer.provideMerge(harness.layer))));
  }),
);

it.effect("bounds IMAP catch-up bursts with a cooldown while a backlog remains", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(at));
    const accountId = "burst-imap-fixture";
    const subId = "burst-imap-subscription";
    const scopeKey = externalAccountCredentialScopeKey(IMAP_CONNECTOR_KIND, accountId);
    let uidNext = 1;
    let connections = 0;
    const harness = buildCollectorTestHarness({
      readFixtureSecret: () =>
        Effect.succeedSome(
          new TextEncoder().encode(
            JSON.stringify({
              hostname: "imap.fixture.invalid",
              user: "fixture",
              passwordReference: { provider: "test-keychain", reference: "fixture" },
            }),
          ),
        ),
      imap: async (options, collect) => {
        connections++;
        await options.authorize();
        return collect({
          status: { uidValidity: 7, uidNext },
          search: async (first, last) =>
            Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i),
          read: async (uid) => ({
            uid,
            messageId: "id" + uid,
            threadId: "thread",
            timeMs: 0,
            subject: "Fixture",
            sender: "sender",
            attachments: [],
            text: "pure data",
          }),
        });
      },
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO exodus_external_accounts (
          account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
          secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
        ) VALUES (${accountId}, ${IMAP_CONNECTOR_KIND}, 'synthetic', ${JSON.stringify([IMAP_READONLY_SCOPE])},
          ${scopeKey}, 'active', 1, 1, NULL, NULL, ${at}, ${at})
      `;
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) VALUES (${subId}, ${mailSourceDefinition.kind}, ${"imap:" + accountId}, ${scopeKey},
          ${normalizeImapFilter({ accountId, mailbox: "INBOX" })},
          'user_private', 'user', 'active', 1, ${at}, ${at})
      `;
      yield* harness.runPollCycle();
      assert.equal(connections, 1);
      uidNext = 1 + 8 * 20;
      yield* TestClock.adjust("15 minutes");
      yield* harness.runPollCycle();
      assert.equal(connections, 2);
      // Six fast continuations follow the first backlog round.
      for (let i = 0; i < 6; i++) {
        yield* TestClock.adjust("11 seconds");
        yield* harness.runPollCycle();
      }
      assert.equal(connections, 8);
      yield* TestClock.adjust("11 seconds");
      yield* harness.runPollCycle();
      assert.equal(connections, 8, "the burst is capped");
      yield* TestClock.adjust("50 seconds");
      yield* harness.runPollCycle();
      assert.equal(connections, 9, "catch-up resumes after the cooldown");
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("keeps authority and notifications with managed connectors before mounting", () =>
  Effect.gen(function* () {
    const conflicting = { ...newsSourceDefinition, kind: mailSourceDefinition.kind };
    for (const definition of [
      mailSourceDefinition,
      calendarSourceDefinition,
      issueSourceDefinition,
      pullRequestSourceDefinition,
      newsSourceDefinition,
      { ...mailSourceDefinition, kind: externalKind },
      conflicting,
    ]) {
      const poll: PollObservationCollector = {
        definition,
        lifecycle: "poll",
        pace: "due",
        intervalMs: () => 1_000,
        collect: () => Effect.void,
      };
      const push: PushObservationCollector = {
        definition,
        lifecycle: "push",
        start: () => Effect.void,
        stop: () => Effect.void,
      };
      for (const driver of [poll, push]) {
        const sources = layerObservationSources.pipe(
          Layer.provide(Layer.succeed(ObservationCollectorContributions, { collectors: [driver] })),
        );
        const exit = yield* Effect.exit(Effect.provide(EnvironmentSourceRegistry, sources));
        assert(Exit.isFailure(exit));
        const error = Cause.squash(exit.cause);
        assert(error instanceof Error);
        assert.equal(
          error.message,
          (definition === conflicting
            ? "Conflicting observation definition: "
            : "Observation source requires a managed connector: ") + definition.kind,
        );
      }
    }
  }),
);

it.effect("invalidates pending contributions and stops listening when a project is deleted", () =>
  Effect.gen(function* () {
    const handles: ObservationFactSink["Service"][] = [];
    let stops = 0;
    const driver: PushObservationCollector<ObservationFactSink> = {
      lifecycle: "push",
      definition: { ...hostPerceptionSourceDefinition, kind: externalKind },
      start: () =>
        Effect.gen(function* () {
          handles.push(yield* ObservationFactSink);
        }),
      stop: () =>
        Effect.sync(() => {
          stops++;
        }),
    };
    const harness = buildCollectorTestHarness({ push: [driver] });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const subscriptionId = ObservationSubscriptionId.make("project-push");
      yield* seedPush(driver, subscriptionId);
      yield* harness.runPollCycle();
      const commit = (key: string, version: number) =>
        handles[0]!.commit(
          batch([key], version, { sourceKind: externalKind, subscriptionId }),
          version === 1 ? null : EntityVersion.make(version - 1),
        );
      yield* commit("before", 1);
      const pending = commit("after", 2);
      yield* sql`UPDATE exodus_projects SET deleted_at = ${at} WHERE project_id = ${projectId}`;
      assert.equal((yield* Effect.flip(pending))._tag, "collection_invalidated");
      yield* harness.runPollCycle();
      yield* harness.runPollCycle();
      assert.equal(stops, 1);
      assert.lengthOf(handles, 1);
      assert.equal(
        (yield* ObservationFeedLive.readObservationLedgerCursor(subscriptionId))?.version,
        1,
      );
      assert.deepEqual(
        yield* sql`SELECT dedupe_key AS key FROM exodus_observation_events
        WHERE subscription_id = ${subscriptionId}`,
        [{ key: "before" }],
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("rejects pending push commits after pause, handle replacement or owner revocation", () =>
  Effect.gen(function* () {
    const subscriptionId = ObservationSubscriptionId.make("pending-push");
    const ownerId = BotId.make("pending-owner");
    const sourceKind = hostPerceptionSourceDefinition.kind;
    const handles: ObservationFactSink["Service"][] = [];
    let stops = 0;
    let current = true;
    const harness = buildCollectorTestHarness({
      push: [
        {
          lifecycle: "push",
          definition: hostPerceptionSourceDefinition,
          start: () =>
            Effect.gen(function* () {
              handles.push(yield* ObservationFactSink);
              current = true;
            }),
          isCurrent: () => Effect.succeed(current),
          stop: () =>
            Effect.sync(() => {
              stops++;
            }),
        },
      ],
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const registry = yield* EnvironmentSourceRegistry;
      yield* seedBot(ownerId, "active");
      yield* seedSubscription({
        subscriptionId,
        sourceKind,
        ownerKind: "bot_private",
        ownerId,
        projectId: null,
        exclusiveBotId: null,
      });
      const change = (
        command: "observation.subscription.pause" | "observation.subscription.resume",
        version: number,
      ) =>
        sql.withTransaction(
          setSubscriptionStatus(
            {
              command,
              expectedVersion: EntityVersion.make(version),
              payload: { subscriptionId },
              requestId: RequestId.make(command),
            },
            ObservationInstant.make(at),
            registry,
          ),
        );
      const commit = (i: number) =>
        handles[i]!.commit(batch(["pending"], 1, { sourceKind, subscriptionId }), null);
      yield* harness.runPollCycle();
      const pending = commit(0);
      yield* change("observation.subscription.pause", 1);
      assert.equal((yield* Effect.flip(pending))._tag, "subscription_inactive");
      yield* change("observation.subscription.resume", 2);
      assert.equal((yield* Effect.flip(pending))._tag, "collection_invalidated");
      yield* harness.runPollCycle();
      current = false;
      yield* harness.runPollCycle();
      assert.equal(stops, 2);
      assert.equal((yield* Effect.flip(commit(1)))._tag, "collection_invalidated");
      const delayed = commit(2);
      yield* setDeletionBarrierInTx(ownerId, at);
      assert.equal((yield* Effect.flip(delayed))._tag, "collection_invalidated");
      yield* harness.runPollCycle();
      assert.equal(stops, 3);
      assert.isNull(yield* ObservationFeedLive.readObservationLedgerCursor(subscriptionId));
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect(
  "loads a public release filter from the catalog and preserves history across driver changes",
  () =>
    Effect.gen(function* () {
      const database = yield* SqlClient.SqlClient;
      const subscriptionId = ObservationSubscriptionId.make("release-list");
      const sourceKind = ObservationSourceKind.make("external.releases");
      const url = "https://example.org/releases.json";
      const now = ObservationInstant.make(at);
      const manifest = Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Array(Schema.Struct({ channel: Schema.String, tag: Schema.String })),
        ),
      );
      let response = '[{"channel":"nightly","tag":"first"}]';
      const reads: string[] = [];
      const mount = (version?: number) => {
        const definition = defineRegistrySource({
          kind: sourceKind,
          trustTier: "external_untrusted",
          configVersion: PositiveInt.make(version ?? 1),
          configSchema: Schema.Struct({
            url: Schema.Literal(url),
            channel: Schema.Literals(["stable", "beta", "nightly"]),
          }),
          supportedCoverageModes: ["latest_snapshot"],
        });
        const poll: PollObservationCollector<ObservationFactSink> = {
          definition,
          lifecycle: "poll",
          pace: "due",
          intervalMs: () => 1_000,
          collect: (sub, cursor) =>
            Effect.gen(function* () {
              const config = definition.readConfig(sub);
              assert(config);
              reads.push(config.channel);
              const releases = yield* manifest(response).pipe(
                Effect.mapError(
                  () => new ObservationCollectorFailed({ detail: "Invalid release manifest" }),
                ),
              );
              const release = releases.find((item) => item.channel === config.channel);
              assert(release);
              const prior = cursor?.cursorToken;
              if (prior === release.tag) return;
              const next = batch(prior ? [release.tag] : [], (cursor?.version ?? 0) + 1, {
                sourceKind,
                subscriptionId,
              });
              const sink = yield* ObservationFactSink;
              yield* sink
                .commit(
                  {
                    ...next,
                    nextCursor: {
                      ...next.nextCursor,
                      cursorToken: release.tag,
                      coverageMode: "latest_snapshot",
                    },
                    coverageInterval: { ...next.coverageInterval, coverageMode: "latest_snapshot" },
                  },
                  cursor?.version ?? null,
                )
                .pipe(Effect.orDie);
            }),
        };
        const harness = buildCollectorTestHarness(version ? { database, poll } : { database });
        return {
          definition,
          run: harness.runPollCycle,
          layer: ObservationQuery.layer.pipe(Layer.provideMerge(harness.layer)),
        };
      };
      const original = mount(3);
      const edit = (
        expectedVersion: EntityVersion,
        filter: ReturnType<typeof encodeRegistryConfig>,
      ) =>
        Effect.flatMap(EnvironmentSourceRegistry, (registry) =>
          database.withTransaction(
            updateSubscription(
              {
                command: "observation.subscription.update",
                expectedVersion,
                payload: { subscriptionId, ...filter },
                requestId: RequestId.make("edit-release-filter"),
              },
              now,
              registry,
            ),
          ),
        );
      const history = Effect.gen(function* () {
        const query = yield* ObservationQuery.ObservationQuery;
        const page = yield* query.queryHistory({ kind: "events", subscriptionId });
        assert(page.kind === "events");
        return page.items.map((event) => event.dedupeKey);
      });
      const revised = yield* Effect.gen(function* () {
        const handlers = yield* makeExternalAccountHandlers();
        const { sources } = yield* handlers[EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.catalog]();
        const catalog = sources.find((source) => source.kind === sourceKind);
        assert(catalog);
        assert.deepEqual(
          catalog.fields.map((field) => field.name),
          ["url", "channel"],
        );
        const registry = yield* EnvironmentSourceRegistry;
        const { subscription } = yield* database.withTransaction(
          createSubscription(
            {
              command: "observation.subscription.create",
              requestId: RequestId.make("subscribe-releases"),
              payload: {
                subscriptionId,
                sourceKind,
                ownerKind: "user_private",
                ownerId: "user",
                projectId: null,
                ...encodeRegistryConfig({ channel: "beta", url }, catalog.configVersion),
              },
            },
            now,
            registry,
          ),
        );
        const query = yield* ObservationQuery.ObservationQuery;
        const { subscription: stored } = yield* query.getSubscription({ subscriptionId });
        assert(stored);
        assert.deepEqual(original.definition.readConfig(stored), { url, channel: "beta" });
        const values = { url, channel: "nightly" };
        const filter = encodeRegistryConfig(values, catalog.configVersion);
        for (const invalid of [
          encodeRegistryConfig(values, 2),
          encodeRegistryConfig({ url, channel: "unsupported" }, 3),
          encodeRegistryConfig({ ...values, hidden: "no" }, 3),
          { ...filter, targetKey: "https://example.org/elsewhere" },
          { ...filter, credentialScopeKey: "other" },
        ]) {
          assert.equal(
            (yield* Effect.flip(edit(subscription.version, invalid)))._tag,
            "target_invalidated",
          );
        }
        const updated = yield* edit(subscription.version, filter);
        assert.isTrue(updated.baselineReset);
        const status = query
          .getSubscription({ subscriptionId })
          .pipe(Effect.map(({ subscription }) => subscription?.collection));
        assert.isUndefined(yield* status);
        yield* original.run();
        assert.deepEqual(yield* history, []);
        const baseline = yield* status;
        assert.isString(baseline?.lastSuccessAt);
        yield* TestClock.adjust(1_000);
        const firstResponse = response;
        response = "invalid manifest";
        yield* original.run();
        const failed = yield* status;
        assert.equal(failed?.failure, "unavailable");
        assert.equal(failed?.lastSuccessAt, baseline?.lastSuccessAt);
        assert.notEqual(failed?.lastAttemptAt, baseline?.lastAttemptAt);
        yield* TestClock.adjust(1_000);
        response = firstResponse;
        yield* original.run();
        const unchanged = yield* status;
        assert.isNull(unchanged?.failure);
        assert.notEqual(unchanged?.lastSuccessAt, baseline?.lastSuccessAt);
        assert.deepEqual(yield* history, []);
        response = '[{"channel":"beta","tag":"skip"},{"channel":"nightly","tag":"second"}]';
        yield* original.run();
        assert.deepEqual(yield* history, ["second"]);
        return updated.subscription;
      }).pipe(Effect.provide(original.layer));
      for (const version of [undefined, 3, 4]) {
        const host = mount(version);
        yield* Effect.gen(function* () {
          const query = yield* ObservationQuery.ObservationQuery;
          const result = yield* query.getSubscription({ subscriptionId });
          assert.equal(result.supported, version !== undefined);
          assert.equal(result.subscription?.filterDigest, revised.filterDigest);
          yield* host.run();
          assert.deepEqual(yield* history, ["second"]);
          assert.equal(reads.length, version === undefined ? 4 : 5);
          if (version === 4) {
            const invalid = yield* Effect.flip(
              edit(revised.version, encodeRegistryConfig({ url, channel: "nightly" }, 3)),
            );
            assert.equal(invalid._tag, "target_invalidated");
            const repaired = yield* edit(
              revised.version,
              encodeRegistryConfig({ url, channel: "stable" }, version),
            );
            assert.isTrue(repaired.baselineReset);
            response = '[{"channel":"stable","tag":"pre-existing"}]';
            yield* host.run();
            assert.deepEqual(yield* history, ["second"]);
          }
        }).pipe(Effect.provide(host.layer));
      }
      assert.deepEqual(reads, ["nightly", "nightly", "nightly", "nightly", "nightly", "stable"]);
    }).pipe(Effect.provide(Sqlite.layerMemory.pipe(Layer.provide(layerSqliteMigrator)))),
);

it.effect(
  "uses one contributed driver for subscription, collection, restart recovery and Worker claim",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const definition = defineEnvironmentSource({
        kind: externalKind,
        trustTier: "external_untrusted",
        configVersion: PositiveInt.make(1),
        configSchema: Schema.String,
        supportedCoverageModes: ["push_stream"],
        normalizeTarget: (value) => value,
        normalizeFilter: () => "all",
      });
      let count = 0;
      const driver: PushObservationCollector<ObservationFactSink> = {
        definition,
        lifecycle: "push",
        start: (sub) =>
          Effect.gen(function* () {
            count++;
            const sink = yield* ObservationFactSink;
            yield* sink
              .commit(
                batch(["one"], 1, {
                  subscriptionId: sub.subscriptionId,
                  sourceKind: definition.kind,
                }),
                null,
              )
              .pipe(Effect.orDie);
          }),
        stop: () => Effect.void,
      };
      const harness = buildCollectorTestHarness({ push: [driver] });
      yield* Effect.gen(function* () {
        const registry = yield* EnvironmentSourceRegistry;
        assert.equal(yield* registry.requireForExecution(externalKind), definition);
        const { subscription } = yield* createSubscription(
          {
            command: "observation.subscription.create",
            requestId: RequestId.make("subscribe-custom"),
            payload: {
              subscriptionId: ObservationSubscriptionId.make("fixture-custom"),
              sourceKind: externalKind,
              targetKey: "fixture",
              filterDigest: "all",
              credentialScopeKey: "user:fixture",
              ownerKind: "user_private",
              ownerId: "user",
              projectId: null,
              exclusiveBotId: null,
            },
          },
          ObservationInstant.make(at),
          registry,
        );
        const starts = yield* observeWorkerStarts(subscription, true);
        yield* harness.runPollCycle();
        yield* harness.runPollCycle();
        assert.equal(count, 1);
        yield* drainAutomationFeed();
        yield* TestClock.adjust("1 minute");
        yield* reconcileObservationSubscriptionsOnStartup(DateTime.formatIso(yield* DateTime.now));
        assert.equal(
          (yield* ObservationFeedLive.readObservationLedgerCursor(subscription.subscriptionId))
            ?.historyGap?.reason,
          "Source continuity across process loss is unverified.",
        );
        assert.equal(yield* starts, 1);
        assert.equal(yield* starts, 1);
      }).pipe(Effect.provide(workerServices.pipe(Layer.provideMerge(harness.layer))));
      const conflict = layerObservationSources.pipe(
        Layer.provide(
          Layer.succeed(ObservationCollectorContributions, { collectors: [driver, { ...driver }] }),
        ),
      );
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(Effect.provide(EnvironmentSourceRegistry, conflict))),
      );
    }),
);
