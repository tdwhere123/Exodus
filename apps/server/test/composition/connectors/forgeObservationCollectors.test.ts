import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { issueCollectionConfig, issueSourceDefinition } from "@exodus/connector-issue/definition";
import {
  pullRequestCollectionConfig,
  pullRequestSourceDefinition,
} from "@exodus/connector-pull-request/definition";
import { ObservationSubscription } from "@exodus/contracts/observation";
import { PullRequestObservedSnapshot } from "@exodus/connector-pull-request/snapshot";
import {
  IssueTrackerKind,
  PullRequestState,
  type OrchestrationProjectShell,
  type PullRequestActor,
  type PullRequestComment,
} from "@exodus/contracts/workspace";
import { PositiveInt, ProjectId, RequestId } from "@exodus/contracts/protocol/identity";
import { ScopedObservationSubscription } from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import {
  layerFromDefinitions,
  EnvironmentSourceRegistry,
  type EnvironmentSourceDefinition,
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
  ProviderChangeRequest,
  ProviderChangeRequestActivity,
  ProviderChangeRequestDetail,
  PullRequestProviderApi,
} from "@exodus/source-control-core/server/PullRequestProvider";
import { driver as github } from "@exodus/source-control-github/server/driver";
import { fakeSourceControlDriverInstance } from "@exodus/source-control-testing/fakeSourceControlDriver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ServerSecretStore } from "../../../src/access/secrets/ServerSecretStore.ts";
import { makeForgeObservationCollectors } from "../../../src/composition/connectors/forgeObservationCollectors.ts";
import { collectConnectorBatch } from "../../../src/composition/connectors/collectConnectorBatch.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import {
  prepareSubscriptionTarget,
  updateSubscription,
} from "../../../src/observation/subscription/subscriptionCrud.ts";
import { readSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { seedPrivateWorkflowRule } from "../../observation/truth/observationLedger.testkit.ts";
import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../src/observation/feed/ObservationFeedLive.ts";
import { ObservationTruthQuery } from "@exodus/observation-core/feed";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import * as IssueTrackerBindings from "../../../src/workspace/source-control/issue/IssueTrackerBindings.ts";
import { RepositoryIdentityResolver } from "../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import { pullRequestReadScopeKey } from "../../../src/workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import {
  fromEntries,
  SourceControlDrivers,
} from "../../../src/composition/drivers/sourceControlBuiltInDrivers.ts";

const at = "2026-11-27T00:00:00.000Z";
const project = {
  id: ProjectId.make("forge-project"),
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
} satisfies OrchestrationProjectShell;
const owner = { kind: "project", projectId: project.id } as const;
const issueConfig = {
  tracker: IssueTrackerKind.make("github"),
  scope: "acme/exodus",
  issueKey: "42",
};
const prConfig = { host: "github.com", repository: "acme/exodus", number: PositiveInt.make(42) };
const budget = { maxFacts: PositiveInt.make(1), timeoutMs: PositiveInt.make(1_000) };
const activeScope = pullRequestReadScopeKey({
  projectId: project.id,
  credentialFingerprint: "current",
});
const rotatedScope = pullRequestReadScopeKey({
  projectId: project.id,
  credentialFingerprint: "rotated",
});

const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription);
const decodeIssueState = Schema.decodeUnknownEffect(Schema.Struct({ issueKey: Schema.String }));
const decodePrState = Schema.decodeUnknownEffect(PullRequestObservedSnapshot);
function subscription<Config>(
  definition: EnvironmentSourceDefinition<Config>,
  config: Config,
  credentialScopeKey: string,
) {
  return decodeSubscription({
    subscriptionId: "forge-subscription",
    sourceKind: definition.kind,
    config,
    configVersion: definition.configVersion,
    trustTier: definition.trustTier,
    audience: owner,
    hostScope: { owner, projectId: project.id, exclusiveBotId: null, credentialScopeKey },
    normalizedTarget: definition.normalizeTarget(config),
    normalizedFilter: definition.normalizeFilter(config),
    cursor: null,
    version: 1,
  });
}

const seedSubscription = (sql: SqlClient.SqlClient, sub: ScopedObservationSubscription) => sql`
  INSERT OR IGNORE INTO exodus_observation_subscriptions (
    subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
    owner_kind, owner_id, project_id, status, version, created_at, updated_at
  ) VALUES (
    ${sub.subscriptionId}, ${sub.sourceKind}, ${sub.normalizedTarget}, ${sub.hostScope.credentialScopeKey},
    ${sub.normalizedFilter}, 'project', ${project.id}, ${project.id}, 'active', 1, ${at}, ${at}
  )
`;

const issue = {
  key: "42",
  displayKey: "#42",
  title: "Issue beyond the first page",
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
} satisfies TrackerIssueDetail;

function prSummary(
  number: number,
  overrides: Partial<ProviderChangeRequest> = {},
): ProviderChangeRequest {
  return {
    number,
    title: `Pull request #${number}`,
    url: `https://github.com/acme/exodus/pull/${number}`,
    author: { login: "alice", name: "Alice", avatarUrl: null },
    headBranch: `feat/pr-${number}`,
    baseBranch: "main",
    state: PullRequestState.make("open"),
    isDraft: false,
    mergeability: "mergeable",
    additions: 10,
    deletions: 2,
    createdAt: at,
    updatedAt: at,
    closedAt: null,
    mergedAt: null,
    reviewRequestLogins: [],
    labels: [],
    reviewDecision: "review-required",
    checksState: "passing",
    ...overrides,
  };
}

function prDetail(
  number: number,
  overrides: Partial<ProviderChangeRequestDetail> = {},
): ProviderChangeRequestDetail {
  return {
    ...prSummary(number, overrides),
    headSha: "1111111111111111111111111111111111111111",
    body: "",
    changedFiles: 1,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    checks: [{ name: "unit", status: "success", description: null, url: null, required: true }],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    viewerPermissions: {
      actions: [],
      comment: true,
      resolve: true,
      verdicts: [],
      requestReviewers: false,
    },
    ...overrides,
  };
}

function prActivity(
  overrides: Partial<ProviderChangeRequestActivity> = {},
): ProviderChangeRequestActivity {
  return {
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreadsTruncated: false,
    reviewThreads: [],
    commits: [],
    ...overrides,
  };
}

function collectors(options?: {
  readonly databasePath?: string;
  readonly issues?: Partial<IssueTrackerApi>;
  readonly pullRequests?: Partial<PullRequestProviderApi>;
  readonly fingerprint?: () => string;
  readonly hasProject?: () => boolean;
}) {
  const calls = {
    issueLists: 0,
    issueListInputs: [] as Array<Parameters<IssueTrackerApi["listIssues"]>[0]>,
    issueReads: [] as Array<Parameters<IssueTrackerApi["getIssue"]>[0]>,
    credentials: [] as string[],
  };
  const lease: ForgeObservationCredential = {
    fingerprint: "current",
    use: (operation) => operation,
  };
  const instance = {
    ...fakeSourceControlDriverInstance(github.kind, {
      pullRequests: {
        getViewer: () => Effect.die("Unexpected pull request viewer read"),
        listChangeRequests: () => Effect.die("Unexpected pull request list"),
        getChangeRequest: () => Effect.die("Unexpected pull request read"),
        getChangeRequestActivity: () => Effect.succeed(prActivity()),
        ...options?.pullRequests,
      },
    }),
    issues: {
      kind: issueConfig.tracker,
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
      listIssues: (input: Parameters<IssueTrackerApi["listIssues"]>[0]) =>
        Effect.sync(() => {
          calls.issueLists++;
          calls.issueListInputs.push(input);
          return { items: [{ ...issue, key: "1" }], nextCursor: "second-page" };
        }),
      getIssue: (input: Parameters<IssueTrackerApi["getIssue"]>[0]) =>
        Effect.sync(() => {
          calls.issueReads.push(input);
          return issue;
        }),
      ...options?.issues,
    },
    observationCredential: (host: string) =>
      Effect.sync(() => {
        calls.credentials.push(host);
        return { ...lease, fingerprint: options?.fingerprint?.() ?? lease.fingerprint };
      }),
  } satisfies SourceControlDriverInstance;

  const baseDeps = Layer.mergeAll(
    Layer.succeed(SourceControlDrivers, fromEntries([{ driver: github, instance }])),
    Layer.succeed(ProjectStoreV2, {
      apply: () => Effect.die("Unexpected project write"),
      get: () => Effect.die("Unexpected project row read"),
      list: () => Effect.die("Unexpected project row list"),
      findActiveByWorkspaceRoot: () => Effect.die("Unexpected workspace lookup"),
      getShell: () =>
        options?.hasProject?.() === false ? Effect.succeedNone : Effect.succeedSome(project),
      listShells: () => Effect.die("Unexpected project shell list"),
    }),
    Layer.succeed(RepositoryIdentityResolver, {
      resolve: () => Effect.succeed(project.repositoryIdentity),
    }),
    Layer.succeed(ServerSecretStore, {
      get: () => Effect.succeedNone,
      set: () => Effect.die("Unexpected credential write"),
      create: () => Effect.die("Unexpected credential creation"),
      getOrCreateRandom: () => Effect.die("Unexpected credential generation"),
      remove: () => Effect.die("Unexpected credential removal"),
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Unexpected HTTP request")),
    ),
    NodeCrypto.layer,
  );

  const dbLayer = (
    options?.databasePath
      ? Sqlite.layerFromPath(options.databasePath).pipe(Layer.provide(NodeServices.layer))
      : Sqlite.layerMemory
  ).pipe(Layer.provide(layerSqliteMigrator));
  const ledgerDeps = Layer.mergeAll(
    OrchestrationEventStore.layer,
    layerFromDefinitions([pullRequestSourceDefinition, issueSourceDefinition]).pipe(Layer.orDie),
  );
  const sinkLayer = Layer.merge(ObservationFactSinkLive.layer, ObservationFeedLive.layer).pipe(
    Layer.provideMerge(ledgerDeps),
  );
  const ledgerLayer = Layer.mergeAll(baseDeps, IssueTrackerBindings.layer, sinkLayer).pipe(
    Layer.provideMerge(dbLayer),
  );
  const withLedger = <A, E, R>(
    use: (ctx: {
      readonly drivers: Effect.Success<ReturnType<typeof makeForgeObservationCollectors>>;
      readonly sql: SqlClient.SqlClient;
      readonly sink: ObservationFactSink["Service"];
      readonly truth: ObservationTruthQuery["Service"];
    }) => Effect.Effect<A, E, R>,
  ) => {
    return Effect.gen(function* () {
      const drivers = yield* makeForgeObservationCollectors();
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* ObservationFactSink;
      const truth = yield* ObservationTruthQuery;
      return yield* use({ drivers, sql, sink, truth });
    }).pipe(Effect.provide(ledgerLayer));
  };
  const make = Effect.gen(function* () {
    const context = yield* Layer.build(ledgerLayer);
    const drivers = yield* makeForgeObservationCollectors().pipe(Effect.provideContext(context));
    return {
      ...drivers,
      issue: {
        ...drivers.issue,
        collect: (...args: Parameters<typeof drivers.issue.collect>) =>
          Effect.gen(function* () {
            const [sub, cursor] = args;
            const sql = yield* SqlClient.SqlClient;
            yield* seedSubscription(sql, sub);
            const batch = yield* drivers.issue.collect(...args);
            const sink = yield* ObservationFactSink;
            yield* sink.commit(batch, cursor?.version ?? null);
            return batch;
          }).pipe(Effect.provideContext(context)),
      },
    };
  });
  return { make, withLedger, calls };
}

const decodeRecord = Schema.decodeUnknownSync(ObservationSubscription);
function record(
  sourceKind: string,
  fields: { targetKey: string; filterDigest: string; credentialScopeKey: string },
) {
  return decodeRecord({
    subscriptionId: "forge-subscription",
    sourceKind,
    ...fields,
    ownerKind: "project",
    ownerId: project.id,
    projectId: project.id,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: 1,
    createdAt: at,
    updatedAt: at,
  });
}

it.effect(
  "binds complete configurations to the current repository and reads back opaque filters",
  () =>
    Effect.gen(function* () {
      let fingerprint = "current";
      const labels = Array.from({ length: 15 }, (_, i) => `${"a".repeat(80)}-${i}`);
      const fixture = collectors({
        fingerprint: () => fingerprint,
        pullRequests: {
          getChangeRequest: () =>
            Effect.succeed(
              prDetail(42, {
                state: "closed",
                labels: labels.map((name) => ({ name, color: null })),
              }),
            ),
        },
      });
      const drivers = yield* fixture.make;
      const input = { projectId: project.id, sourceKind: "pull_request" as const };
      assert.isUndefined(
        yield* drivers.source.prepare({ ...input, config: { ...prConfig, host: "other.example" } }),
      );
      assert.isUndefined(
        yield* drivers.source.prepare({ ...input, config: { repository: "org/app" } }),
      );
      assert.isUndefined(
        yield* drivers.source.prepare({
          ...input,
          sourceKind: "issue",
          config: { ...issueConfig, scope: "acme/other" },
        }),
      );
      const pr = yield* drivers.source.prepare({
        ...input,
        config: { ...prConfig, watchFilter: { labels }, pollIntervalMs: 123456 },
      });
      assert.isDefined(pr);
      assert.equal(pr.credentialScopeKey, activeScope);
      assert.match(pr.filterDigest, /^sha256:/);
      const prRecord = record(pullRequestSourceDefinition.kind, pr);
      const decoded = pullRequestCollectionConfig(prRecord);
      assert.isDefined(decoded);
      assert.deepEqual(pr.config, decoded);
      assert.deepEqual(decoded.watchFilter?.labels, labels.toSorted());
      assert.equal(decoded.pollIntervalMs, 123456);
      assert.deepEqual(drivers.source.stored(prRecord), decoded);
      assert.isDefined(yield* drivers.source.verify(prRecord));
      assert.deepEqual(yield* drivers.source.prepare({ ...input, config: decoded }), pr);
      const result = yield* drivers.pullRequest.collect(
        subscription(pullRequestSourceDefinition, decoded, pr.credentialScopeKey),
        null,
        budget,
      );
      assert.equal(result.baselineSnapshot?.entities.length, 1);
      const snapshot = yield* decodePrState(result.baselineSnapshot?.entities[0]?.state);
      assert.equal(snapshot.state, "closed");
      assert.equal(snapshot.checks.overallState, "passing");
      assert.equal(snapshot.checks.requiredPassed, true);
      const ticket = yield* drivers.source.prepare({
        ...input,
        sourceKind: "issue",
        config: { ...issueConfig, filters: { state: "open" }, pollIntervalSeconds: 321 },
      });
      assert.isDefined(ticket);
      const ticketRecord = record("issue", ticket);
      const ticketConfig = issueCollectionConfig(ticketRecord);
      assert.isDefined(ticketConfig);
      assert.deepEqual(ticket.config, ticketConfig);
      assert.equal(ticketConfig.host, "github.com");
      assert.equal(ticketConfig.filters?.state, "open");
      assert.equal(ticketConfig.pollIntervalSeconds, 321);
      assert.isDefined(yield* drivers.source.verify(ticketRecord));
      assert.deepEqual(
        yield* drivers.source.prepare({ ...input, sourceKind: "issue", config: ticketConfig }),
        ticket,
      );
      const baseline = yield* drivers.issue.collect(
        subscription(issueSourceDefinition, ticketConfig, ticket.credentialScopeKey),
        null,
        budget,
      );
      assert.equal(baseline.baselineSnapshot?.entities.length, 1);
      fingerprint = "rotated";
      assert.isUndefined(yield* drivers.source.verify(prRecord));
      assert.isUndefined(yield* drivers.source.verify(ticketRecord));
    }),
);

it.effect("matches implicit and explicit Issue hosts only for the bound project repository", () =>
  Effect.gen(function* () {
    const { source } = yield* collectors({ fingerprint: () => "current" }).make;
    const config = { tracker: issueConfig.tracker, scope: issueConfig.scope };
    const implicit = record("issue", {
      targetKey: "issue:github:default:acme/exodus",
      filterDigest: issueSourceDefinition.normalizeFilter(config),
      credentialScopeKey: activeScope,
    });
    const explicit = {
      ...implicit,
      targetKey: JSON.stringify({ ...config, host: "github.com", label: "My issues" }),
    };
    const other = { ...implicit, targetKey: "issue:github:enterprise.example:acme/exodus" };
    for (const sub of [implicit, explicit]) {
      const verified = yield* source.verify(sub);
      assert.isDefined(verified);
      assert.equal(JSON.parse(verified.targetKey).host, "github.com");
      assert.isTrue(verified.matchesTarget(implicit));
      assert.isTrue(verified.matchesTarget(explicit));
      assert.isFalse(verified.matchesTarget(other));
      assert.isFalse(
        verified.matchesTarget({ ...implicit, targetKey: implicit.targetKey + "#42" }),
      );
    }
    assert.isUndefined(yield* source.verify(other));
  }),
);

it("accepts canonical short targets but rejects placeholders, missing projects and mismatched filters", () => {
  for (const [definition, targetKey, filterDigest] of [
    [
      issueSourceDefinition,
      issueSourceDefinition.normalizeTarget(issueConfig),
      issueSourceDefinition.normalizeFilter(issueConfig),
    ],
    [
      pullRequestSourceDefinition,
      pullRequestSourceDefinition.normalizeTarget(prConfig),
      pullRequestSourceDefinition.normalizeFilter(prConfig),
    ],
  ] as const) {
    const sub = record(definition.kind, {
      targetKey,
      filterDigest,
      credentialScopeKey: activeScope,
    });
    assert.isTrue(definition.admitSubscription?.(sub));
    assert.isFalse(definition.admitSubscription?.({ ...sub, filterDigest: "default" }));
    assert.isFalse(definition.admitSubscription?.({ ...sub, targetKey: "repo:org/app" }));
    assert.isFalse(definition.admitSubscription?.({ ...sub, projectId: null }));
  }
});

it.effect("discards in-flight results on credential rotation and project removal", () =>
  Effect.gen(function* () {
    let fingerprint = "current";
    let hasProject = true;
    const fixture = collectors({
      fingerprint: () => fingerprint,
      hasProject: () => hasProject,
      issues: {
        getIssue: () =>
          Effect.sync(() => {
            fingerprint = "rotated";
            return issue;
          }),
      },
      pullRequests: {
        getChangeRequest: () =>
          Effect.sync(() => {
            hasProject = false;
            return prDetail(42);
          }),
      },
    });
    const drivers = yield* fixture.make;
    const issueError = yield* Effect.flip(
      drivers.issue.collect(
        subscription(issueSourceDefinition, issueConfig, activeScope),
        null,
        budget,
      ),
    );
    assert.equal(issueError._tag, "auth_failed");
    fingerprint = "current";
    const prError = yield* Effect.flip(
      drivers.pullRequest.collect(
        subscription(pullRequestSourceDefinition, prConfig, activeScope),
        null,
        budget,
      ),
    );
    assert.equal(prError._tag, "auth_failed");
  }),
);

it.effect.each(["remove", "move", "rebind"] as const)(
  "discards a completed issue batch when the project changes before commit (%s)",
  (change) =>
    collectors().withLedger(({ drivers, sql }) =>
      Effect.gen(function* () {
        const scoped = subscription(issueSourceDefinition, issueConfig, activeScope);
        yield* seedSubscription(sql, scoped);
        yield* sql`
        INSERT INTO exodus_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES (${project.id},${project.title},${project.workspaceRoot},'[]',${at},${at})`;
        const sub = record(scoped.sourceKind, {
          targetKey: scoped.normalizedTarget,
          filterDigest: scoped.normalizedFilter,
          credentialScopeKey: activeScope,
        });
        const next =
          change === "remove"
            ? sql`UPDATE exodus_projects SET deleted_at = ${at}`
            : change === "move"
              ? sql`UPDATE exodus_projects SET workspace_root = '/changed'`
              : sql`INSERT INTO issue_tracker_bindings (project_id,tracker,scope,updated_at)
              VALUES (${project.id},'linear','EX',${at})`;
        const changing: typeof drivers.issue = {
          ...drivers.issue,
          collect: (...args) =>
            drivers.issue.collect(...args).pipe(Effect.tap(() => next.pipe(Effect.orDie))),
        };
        yield* collectConnectorBatch(sub, null, changing, issueConfig);
        assert.isEmpty(yield* sql`SELECT * FROM exodus_observation_cursors`);
        assert.isEmpty(yield* sql`SELECT * FROM exodus_observation_collector_backoff`);
        assert.isEmpty(yield* sql`SELECT * FROM exodus_observation_events`);
        assert.isEmpty(yield* sql`SELECT * FROM exodus_observation_entities`);
        assert.isEmpty(yield* sql`SELECT * FROM exodus_observation_deliveries`);
        yield* sql`UPDATE exodus_projects SET workspace_root = ${project.workspaceRoot}, deleted_at = NULL`;
        yield* sql`DELETE FROM issue_tracker_bindings`;
        yield* collectConnectorBatch(sub, null, drivers.issue, issueConfig);
        assert.lengthOf(yield* sql`SELECT * FROM exodus_observation_cursors`, 1);
      }),
    ),
);

const pollIssues = Effect.fn("ForgeFixture.pollIssues")(function* (
  drivers: Effect.Success<ReturnType<typeof makeForgeObservationCollectors>>,
  subscriptionId: ObservationSubscription["subscriptionId"],
) {
  const truth = yield* ObservationTruthQuery;
  const live = yield* readSubscriptionInTx(subscriptionId);
  assert.isDefined(live);
  const current = issueCollectionConfig(live);
  assert.isDefined(current);
  const cursor = yield* ObservationFeedLive.readObservationLedgerCursor(subscriptionId);
  yield* collectConnectorBatch(live, cursor, drivers.issue, current);
  yield* drainAutomationFeed();
  return yield* truth.readTruthSnapshot({ subscriptionId });
});

const editIssues = Effect.fn("ForgeFixture.editIssues")(function* (
  drivers: Effect.Success<ReturnType<typeof makeForgeObservationCollectors>>,
  scoped: ScopedObservationSubscription,
  targetKey: string,
  filterDigest = scoped.normalizedFilter,
) {
  const sql = yield* SqlClient.SqlClient;
  const registry = yield* EnvironmentSourceRegistry;
  const edit = {
    command: "observation.subscription.update",
    requestId: RequestId.make("edit-issue"),
    expectedVersion: scoped.version,
    payload: { subscriptionId: scoped.subscriptionId, targetKey, filterDigest },
  } as const;
  const prepared = yield* prepareSubscriptionTarget(edit, undefined, drivers.source, registry);
  assert.isDefined(prepared);
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      assert.isTrue(yield* prepared.projectCurrent);
      return yield* updateSubscription(
        edit,
        DateTime.formatIso(yield* DateTime.now),
        registry,
        prepared.binding,
      );
    }),
  );
});

it.effect.each(["label", "filter"] as const)(
  "does not reopen existing issues after editing the %s, but delivers a real addition",
  (change) => {
    const items = [issue];
    return collectors({
      issues: { listIssues: () => Effect.succeed({ items, nextCursor: null }) },
    }).withLedger(({ drivers, sql }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(at));
        const config = { tracker: issueConfig.tracker, scope: issueConfig.scope };
        const scoped = subscription(issueSourceDefinition, config, activeScope);
        const { subscriptionId } = scoped;
        yield* seedSubscription(sql, scoped);
        yield* sql`INSERT INTO exodus_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
          VALUES (${project.id},${project.title},${project.workspaceRoot},'[]',${at},${at})`;
        yield* seedPrivateWorkflowRule(subscriptionId, "issues-rule", at);
        const poll = pollIssues(drivers, subscriptionId);
        const before = yield* poll;
        assert.equal(before.entities[0]?.entityKey, "issue:github:github.com:acme/exodus#42");
        // A checkpoint created before the driver returned the bound host.
        if (change === "label") {
          yield* sql`UPDATE exodus_observation_entities SET entity_key='issue:github:default:acme/exodus#42'
            WHERE subscription_id=${subscriptionId}`;
        }
        const checked = yield* drivers.source.prepare({
          sourceKind: "issue",
          projectId: project.id,
          config: {
            ...config,
            host: "github.com",
            label: "Updated",
            ...(change === "filter" && { filters: { state: "open" } }),
          },
        });
        assert.isDefined(checked);
        const { targetKey, filterDigest } = checked;
        const result = yield* editIssues(drivers, scoped, targetKey, filterDigest);
        assert.equal(result.baselineReset, change === "filter");
        const after = yield* poll;
        assert.lengthOf(after.entities, 1);
        if (change === "label")
          assert.equal(after.entities[0]?.entityKey, "issue:github:default:acme/exodus#42");
        assert.isEmpty(after.recentFacts);
        const deliveries = sql<{
          channel: string;
        }>`SELECT channel FROM exodus_observation_deliveries
          WHERE subscription_id=${subscriptionId} ORDER BY channel`;
        assert.isEmpty(yield* deliveries);
        const later = "2026-11-27T00:01:00.000Z";
        yield* TestClock.setTime(Date.parse(later));
        items.push({ ...issue, key: "43", displayKey: "#43", createdAt: later, updatedAt: later });
        const added = yield* poll;
        assert.lengthOf(added.recentFacts, 1);
        assert.include(added.recentFacts[0]!.dedupeKey, "issue:issue_opened:");
        assert.deepEqual(yield* deliveries, [
          { channel: "deterministic_execution" },
          { channel: "notification_view" },
        ]);
        // Created before the edit, but only now matches the new state filter.
        items.push({ ...issue, key: "46", displayKey: "#46", updatedAt: later });
        const matched = yield* poll;
        assert.include(
          matched.recentFacts.map((fact) => fact.entityKey),
          "issue:github:github.com:acme/exodus#46",
        );
        assert.lengthOf(yield* deliveries, 4);
      }),
    );
  },
);

it.effect(
  "reopens during an Issue filter rebuild and delivers only post-reset creations on later pages",
  () =>
    Effect.gen(function* () {
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const resetAt = "2026-11-27T00:01:00.512Z";
      const later = "2026-11-27T00:02:00Z";
      const scoped = subscription(issueSourceDefinition, issueConfig, activeScope);
      const { subscriptionId } = scoped;
      const existing = (count: number, start: number) =>
        Array.from({ length: count }, (_, i) => ({ ...issue, key: String(i + start) }));
      let rebuilt = false;
      const fixture = collectors({
        databasePath: (yield* Path.Path).join(dir, "rebuild.sqlite"),
        issues: {
          getIssue: () => Effect.succeed(issue),
          listIssues: ({ cursor, limit: size }) => {
            if (!cursor)
              return Effect.succeed({
                items: existing(size, rebuilt ? 99 : 100),
                nextCursor: "second",
              });
            if (cursor === "second")
              return Effect.succeed({
                items: [issue, ...existing(size - 1, 200)],
                nextCursor: "last",
              });
            assert.equal(cursor, "last");
            return Effect.succeed({
              items: [
                { ...issue, key: "44", createdAt: "2026-11-27T00:01:00Z", updatedAt: later },
                { ...issue, key: "45", createdAt: resetAt, updatedAt: later },
                { ...issue, key: "43", createdAt: later, updatedAt: later },
              ],
              nextCursor: null,
            });
          },
        },
      });
      yield* fixture.withLedger(({ drivers, sql }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(at));
          yield* seedSubscription(sql, scoped);
          yield* sql`INSERT INTO exodus_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES (${project.id},${project.title},${project.workspaceRoot},'[]',${at},${at})`;
          yield* seedPrivateWorkflowRule(subscriptionId, "issues-rule", at);
          assert.lengthOf((yield* pollIssues(drivers, subscriptionId)).entities, 1);
          yield* TestClock.setTime(Date.parse(resetAt));
          const result = yield* editIssues(drivers, scoped, "issue:github:default:acme/exodus");
          assert.isTrue(result.baselineReset);
          const first = yield* pollIssues(drivers, subscriptionId);
          assert.include(first.cursor?.cursorToken ?? "", "second");
          assert.isEmpty(first.recentFacts);
        }),
      );
      yield* fixture.withLedger(({ drivers, sql }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(later) + 1000);
          const second = yield* pollIssues(drivers, subscriptionId);
          assert.include(second.cursor?.cursorToken ?? "", "last");
          assert.isEmpty(second.recentFacts);
          const deliveries = sql`SELECT channel FROM exodus_observation_deliveries ORDER BY channel`;
          assert.isEmpty(yield* deliveries);
          const last = yield* pollIssues(drivers, subscriptionId);
          assert.deepEqual(
            last.recentFacts.map((fact) => fact.entityKey),
            ["issue:github:github.com:acme/exodus#43"],
          );
          assert.include(last.recentFacts[0]!.dedupeKey, "issue:issue_opened:");
          assert.deepEqual(yield* deliveries, [
            { channel: "deterministic_execution" },
            { channel: "notification_view" },
          ]);
          rebuilt = true;
          const next = yield* pollIssues(drivers, subscriptionId);
          assert.include(
            next.recentFacts.map((fact) => fact.entityKey),
            "issue:github:github.com:acme/exodus#99",
          );
          assert.lengthOf(yield* deliveries, 4);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("refuses a rotated forge credential scope before any Issue or pull request read", () =>
  Effect.gen(function* () {
    const fixture = collectors();
    const drivers = yield* fixture.make;
    const issueError = yield* Effect.flip(
      drivers.issue.collect(
        subscription(issueSourceDefinition, issueConfig, rotatedScope),
        null,
        budget,
      ),
    );
    const prError = yield* Effect.flip(
      drivers.pullRequest.collect(
        subscription(pullRequestSourceDefinition, prConfig, rotatedScope),
        null,
        budget,
      ),
    );
    assert.equal(issueError._tag, "auth_failed");
    assert.equal(prError._tag, "auth_failed");
    assert.deepEqual(fixture.calls.credentials, ["github.com", "github.com"]);
    assert.equal(fixture.calls.issueLists, 0);
    assert.deepEqual(fixture.calls.issueReads, []);
  }),
);

it.effect(
  "resolves the project tracker host and reads an issue by key without listing the first page",
  () =>
    Effect.gen(function* () {
      const fixture = collectors();
      const drivers = yield* fixture.make;
      const result = yield* drivers.issue.collect(
        subscription(issueSourceDefinition, issueConfig, activeScope),
        null,
        budget,
      );
      assert.deepEqual(fixture.calls.issueReads, [
        {
          host: "github.com",
          cwd: project.workspaceRoot,
          scope: "acme/exodus",
          key: issue.key,
        },
      ]);
      assert.equal(fixture.calls.issueLists, 0);
      const state = result.baselineSnapshot?.entities[0]?.state;
      assert.equal((yield* decodeIssueState(state)).issueKey, issue.key);
    }),
);

it.effect(
  "forwards issue filters, finds matching issues on page two, and reports unread-page truncation",
  () =>
    Effect.gen(function* () {
      const listInputs: Array<Parameters<IssueTrackerApi["listIssues"]>[0]> = [];
      const pagedFixture = collectors({
        issues: {
          listIssues: (input) =>
            Effect.sync(() => {
              listInputs.push(input);
              if (input.cursor === undefined) {
                return {
                  items: [
                    {
                      ...issue,
                      key: "10",
                      displayKey: "#10",
                      state: { name: "Backlog", category: "open" },
                      labels: [{ name: "bug", color: null }],
                      assignees: [{ login: "alice", name: null, avatarUrl: null }],
                    },
                  ],
                  nextCursor: "page-2",
                };
              }
              return {
                items: [
                  {
                    ...issue,
                    key: "88",
                    displayKey: "#88",
                    state: { name: "In Progress", category: "open" },
                    labels: [{ name: "bug", color: null }],
                    assignees: [{ login: "alice", name: null, avatarUrl: null }],
                  },
                ],
                nextCursor: null,
              };
            }),
        },
      });
      const pagedDrivers = yield* pagedFixture.make;
      const listConfig = {
        tracker: issueConfig.tracker,
        scope: "acme/exodus",
        filters: {
          state: "open" as const,
          stateNames: ["In Progress"],
          labels: ["bug"],
          assignees: ["alice"],
        },
      };
      const pagedBatch = yield* pagedDrivers.issue.collect(
        subscription(issueSourceDefinition, listConfig, activeScope),
        null,
        budget,
      );
      assert.equal(listInputs.length, 2);
      assert.deepEqual(listInputs[0]?.labels, ["bug"]);
      assert.equal(listInputs[0]?.assignee, "alice");
      assert.isUndefined(listInputs[0]?.cursor);
      assert.equal(listInputs[1]?.cursor, "page-2");
      assert.equal(pagedBatch.baselineSnapshot?.entities.length, 1);
      assert.equal(
        (yield* decodeIssueState(pagedBatch.baselineSnapshot?.entities[0]?.state)).issueKey,
        "88",
      );
      assert.isUndefined(pagedBatch.historyGap);

      // When unread pages remain past the page cap with zero local matches, record a coverage gap.
      let truncatedCalls = 0;
      const truncatedInputs: Array<Parameters<IssueTrackerApi["listIssues"]>[0]> = [];
      const truncatedFixture = collectors({
        issues: {
          listIssues: (input) =>
            Effect.sync(() => {
              truncatedCalls += 1;
              truncatedInputs.push(input);
              return {
                items: [
                  {
                    ...issue,
                    key: String(truncatedCalls),
                    displayKey: `#${truncatedCalls}`,
                    state: { name: "Backlog", category: "open" },
                    labels: [{ name: "bug", color: null }],
                    assignees: [{ login: "bob", name: null, avatarUrl: null }],
                  },
                ],
                nextCursor: `page-${truncatedCalls + 1}`,
              };
            }),
        },
      });
      const truncatedDrivers = yield* truncatedFixture.make;
      const multiAssigneeConfig = {
        tracker: issueConfig.tracker,
        scope: "acme/exodus",
        filters: {
          state: "open" as const,
          stateNames: ["In Progress"],
          assignees: ["alice", "carol"],
        },
      };
      const truncatedBatch = yield* truncatedDrivers.issue.collect(
        subscription(issueSourceDefinition, multiAssigneeConfig, activeScope),
        null,
        budget,
      );
      assert.equal(truncatedCalls, 5);
      assert.isUndefined(truncatedInputs[0]?.assignee);
      assert.deepEqual(truncatedBatch.baselineSnapshot?.entities, []);
      assert.isDefined(truncatedBatch.historyGap);
      assert.isNotNull(truncatedBatch.coverageInterval.historyGap);
      assert.isNotNull(truncatedBatch.nextCursor.historyGap);
      assert.include(truncatedBatch.nextCursor.cursorToken ?? "", "page-6");
      const stalled = yield* collectors({
        issues: { listIssues: () => Effect.succeed({ items: [], nextCursor: "page-6" }) },
      }).make;
      const failed = yield* Effect.flip(
        stalled.issue.collect(
          subscription(issueSourceDefinition, multiAssigneeConfig, activeScope),
          truncatedBatch.nextCursor,
          budget,
        ),
      );
      assert.equal(failed._tag, "transient_unavailable");
    }),
);

it.effect(
  "observes comment-only PR activity with remarksComplete true and flags truncated activity",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:00:00.000Z")),
      );
      let activityComments: ReadonlyArray<PullRequestComment> = [];
      let commentsTruncated = false;

      const fixture = collectors({
        pullRequests: {
          getChangeRequest: () => Effect.succeed(prDetail(42)),
          getChangeRequestActivity: () =>
            Effect.succeed(
              prActivity({
                comments: activityComments,
                commentCount: activityComments.length,
                commentsTruncated,
              }),
            ),
        },
      });
      const drivers = yield* fixture.make;
      const sub = subscription(pullRequestSourceDefinition, prConfig, activeScope);

      const poll1 = yield* drivers.pullRequest.collect(sub, null, budget);
      assert.equal(poll1.facts.length, 0);
      assert.isUndefined(poll1.historyGap);

      activityComments = [
        {
          id: "comment-1",
          kind: "issue-comment",
          author: {
            login: "reviewer",
            name: "Reviewer",
            avatarUrl: null,
          } satisfies PullRequestActor,
          body: "Please add a regression test",
          createdAt: "2026-11-27T00:02:00.000Z",
          url: "https://github.com/acme/exodus/pull/42#issuecomment-1",
          path: null,
          reviewState: null,
        },
      ];
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:03:00.000Z")),
      );
      const poll2 = yield* drivers.pullRequest.collect(sub, poll1.nextCursor, budget);
      assert.equal(poll2.facts.length, 1);
      assert.isUndefined(poll2.historyGap);
      assert.isNull(poll2.coverageInterval.historyGap);
      const payload = poll2.facts[0]!.payload as { readonly eventType: string };
      assert.equal(payload.eventType, "remarks_added");
      const state = poll2.facts[0]!.stateSnapshot as {
        readonly remarks: { readonly complete: boolean };
      };
      assert.isTrue(state.remarks.complete);

      commentsTruncated = true;
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:04:00.000Z")),
      );
      const poll3 = yield* drivers.pullRequest.collect(sub, poll2.nextCursor, budget);
      assert.isDefined(poll3.historyGap);
      assert.include(poll3.historyGap?.reason ?? "", "incomplete");
    }),
);

it.effect(
  "applies explicit watchFilter.state to numbered PR subscriptions and ignores exact-limit non-truncated pages",
  () =>
    Effect.gen(function* () {
      const requestedLimits: number[] = [];
      const fixture = collectors({
        pullRequests: {
          listChangeRequests: (input) =>
            Effect.sync(() => {
              requestedLimits.push(input.limit);
              return {
                items: [prSummary(1), prSummary(2)],
                truncated: false,
                continues: false,
              };
            }),
          getChangeRequest: ({ number }) =>
            Effect.succeed(
              prDetail(number, {
                state:
                  number === 42 ? PullRequestState.make("closed") : PullRequestState.make("open"),
              }),
            ),
          getChangeRequestActivity: () => Effect.succeed(prActivity()),
        },
      });
      const drivers = yield* fixture.make;

      const closedFilteredOut = yield* drivers.pullRequest.collect(
        subscription(
          pullRequestSourceDefinition,
          { ...prConfig, watchFilter: { state: "open" } },
          activeScope,
        ),
        null,
        budget,
      );
      assert.equal(closedFilteredOut.baselineSnapshot?.entities.length, 0);

      const closedIncludedWithAll = yield* drivers.pullRequest.collect(
        subscription(
          pullRequestSourceDefinition,
          { ...prConfig, watchFilter: { state: "all" } },
          activeScope,
        ),
        null,
        budget,
      );
      assert.equal(closedIncludedWithAll.baselineSnapshot?.entities.length, 1);

      const repoSub = subscription(
        pullRequestSourceDefinition,
        { host: "github.com", repository: "acme/exodus" },
        activeScope,
      );
      const exactLimitBudget = {
        maxFacts: PositiveInt.make(2),
        timeoutMs: PositiveInt.make(1_000),
      };
      const exactPageBatch = yield* drivers.pullRequest.collect(repoSub, null, exactLimitBudget);
      assert.deepEqual(requestedLimits, [2]);
      assert.equal(exactPageBatch.baselineSnapshot?.entities.length, 2);
      assert.isUndefined(exactPageBatch.historyGap);
      assert.isNull(exactPageBatch.coverageInterval.historyGap);
    }),
);

it.effect(
  "recovers overflowed PR checkpoints from SQLite exodus_observation_baselines across polls",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:00:00.000Z")),
      );
      const prNumbers = Array.from({ length: 12 }, (_, idx) => idx + 1);
      let mergedNumber: number | null = null;
      const fixture = collectors({
        pullRequests: {
          listChangeRequests: () =>
            Effect.succeed({
              items: prNumbers.map((num) =>
                prSummary(num, {
                  title: `Long pull request baseline title number ${num} exceeding checkpoint capacity`,
                  ...(num === mergedNumber
                    ? {
                        state: PullRequestState.make("merged"),
                        mergedAt: "2026-11-27T00:05:00.000Z",
                      }
                    : {}),
                }),
              ),
              truncated: false,
              continues: false,
            }),
          getChangeRequest: ({ number }) =>
            Effect.succeed(
              prDetail(number, {
                title: `Long pull request baseline title number ${number} exceeding checkpoint capacity`,
                ...(number === mergedNumber
                  ? { state: PullRequestState.make("merged"), mergedAt: "2026-11-27T00:05:00.000Z" }
                  : {}),
              }),
            ),
          getChangeRequestActivity: () => Effect.succeed(prActivity()),
        },
      });

      yield* fixture.withLedger(({ drivers, sql, sink }) =>
        Effect.gen(function* () {
          const repoConfig = {
            host: "github.com",
            repository: "acme/exodus",
            watchFilter: { state: "all" as const },
          };
          const sub = subscription(pullRequestSourceDefinition, repoConfig, activeScope);

          yield* seedSubscription(sql, sub);

          const pollBudget = { maxFacts: PositiveInt.make(16), timeoutMs: PositiveInt.make(5_000) };
          const batch1 = yield* drivers.pullRequest.collect(sub, null, pollBudget);
          assert.equal(batch1.facts.length, 0);
          assert.isUndefined(batch1.historyGap);
          assert.include(batch1.nextCursor.cursorToken ?? "", '"baselineOverflow":true');
          yield* sink.commit(batch1, null);

          mergedNumber = 7;
          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:05:00.000Z")),
          );
          const batch2 = yield* drivers.pullRequest.collect(sub, batch1.nextCursor, pollBudget);
          assert.equal(batch2.facts.length, 1);
          assert.include(batch2.facts[0]!.dedupeKey, "#7:pull_request_merged:");
          assert.isUndefined(batch2.historyGap);
        }),
      );
    }),
);

it.effect(
  "resumes issue pagination across 5 non-matching pages to find page 6 and preserves earlier-page SQLite baselines",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:00:00.000Z")),
      );
      const listCursors: Array<string | undefined> = [];
      let includePageOneMatch = false;

      const fixture = collectors({
        issues: {
          listIssues: (input) =>
            Effect.sync(() => {
              listCursors.push(input.cursor);
              if (input.cursor === undefined) {
                return {
                  items: [
                    {
                      ...issue,
                      key: "10",
                      displayKey: "#10",
                      state: {
                        name: includePageOneMatch ? "In Progress" : "Backlog",
                        category: "open",
                      },
                    },
                  ],
                  nextCursor: "page-2",
                };
              }
              if (input.cursor === "page-6") {
                return {
                  items: [
                    {
                      ...issue,
                      key: "88",
                      displayKey: "#88",
                      state: { name: "In Progress", category: "open" },
                    },
                  ],
                  nextCursor: null,
                };
              }
              const pageNum = Number(input.cursor.replace("page-", ""));
              return {
                items: [
                  {
                    ...issue,
                    key: String(pageNum * 10),
                    displayKey: `#${pageNum * 10}`,
                    state: { name: "Backlog", category: "open" },
                  },
                ],
                nextCursor: `page-${pageNum + 1}`,
              };
            }),
        },
      });

      const listConfig = {
        tracker: issueConfig.tracker,
        scope: "acme/exodus",
        filters: { state: "open" as const, stateNames: ["In Progress"] },
      };
      const pollBudget = { maxFacts: PositiveInt.make(10), timeoutMs: PositiveInt.make(5_000) };

      const drivers = yield* fixture.make;
      const sub = subscription(issueSourceDefinition, listConfig, activeScope);

      // 5 non-matching pages stop at page 5 with continuation cursor "page-6" and record a gap.
      const poll1 = yield* drivers.issue.collect(sub, null, pollBudget);
      assert.deepEqual(listCursors, [undefined, "page-2", "page-3", "page-4", "page-5"]);
      assert.deepEqual(poll1.baselineSnapshot?.entities, []);
      assert.isDefined(poll1.historyGap);
      assert.include(poll1.nextCursor.cursorToken ?? "", '"trackerCursor":"page-6"');

      // Poll 2 resumes at "page-6", discovers #88, and resets trackerCursor back to null.
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:05:00.000Z")),
      );
      const poll2 = yield* drivers.issue.collect(sub, poll1.nextCursor, pollBudget);
      assert.deepEqual(listCursors.slice(5), ["page-6"]);
      assert.equal(poll2.facts.length, 1);
      assert.include(poll2.facts[0]!.dedupeKey, "issue:issue_opened:");
      assert.equal(
        (yield* decodeIssueState(poll2.baselineSnapshot?.entities[0]?.state)).issueKey,
        "88",
      );
      assert.isUndefined(poll2.historyGap);
      assert.isNull(poll2.coverageInterval.historyGap);
      assert.include(poll2.nextCursor.cursorToken ?? "", '"trackerCursor":null');

      // Poll 3 wraps back to page 1.
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:10:00.000Z")),
      );
      yield* drivers.issue.collect(sub, poll2.nextCursor, pollBudget);
      assert.equal(listCursors[6], undefined);

      // With SQLite ledger: page 1 match (#10) survives partial page-6 scan (#88) without re-opening.
      includePageOneMatch = true;
      listCursors.length = 0;
      yield* fixture.withLedger(({ drivers: ledgerDrivers, sql, sink, truth }) =>
        Effect.gen(function* () {
          yield* seedSubscription(sql, sub);

          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:15:00.000Z")),
          );
          const ledgerPoll1 = yield* ledgerDrivers.issue.collect(sub, null, pollBudget);
          assert.isFalse(ledgerPoll1.baselineSnapshot?.replacesPriorBaseline);
          assert.equal(ledgerPoll1.baselineSnapshot?.entities.length, 1);
          // Persist what the deployed encoder used to write, then resume from SQLite, not JS state.
          const inlineV1 =
            "issue-cursor:v1:" +
            JSON.stringify({
              trackerCursor: "page-6",
              baselineEstablished: true,
              snapshots: ledgerPoll1.baselineSnapshot!.entities.map((entity) => entity.state),
            });
          yield* sink.commit(
            { ...ledgerPoll1, nextCursor: { ...ledgerPoll1.nextCursor, cursorToken: inlineV1 } },
            null,
          );
          const storedV1 = (yield* truth.readTruthSnapshot({ subscriptionId: sub.subscriptionId }))
            .cursor;
          assert.equal(storedV1?.cursorToken, inlineV1);

          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:20:00.000Z")),
          );
          const ledgerPoll2 = yield* ledgerDrivers.issue.collect(sub, storedV1, pollBudget);
          assert.equal(ledgerPoll2.facts.length, 1);
          assert.equal(ledgerPoll2.facts[0]!.entityKey, "issue:github:github.com:acme/exodus#88");
          assert.isFalse(ledgerPoll2.baselineSnapshot?.replacesPriorBaseline);
          yield* sink.commit(ledgerPoll2, ledgerPoll1.nextCursor.version);

          const snapshot = yield* truth.readTruthSnapshot({ subscriptionId: sub.subscriptionId });
          assert.equal(
            snapshot.cursor?.cursorToken,
            'issue-cursor:v1:{"trackerCursor":null,"baselineEstablished":true,"baselineOverflow":true,"snapshots":[]}',
          );
          assert.deepEqual(
            snapshot.entities.map(({ entityKey }) => entityKey),
            ["issue:github:github.com:acme/exodus#10", "issue:github:github.com:acme/exodus#88"],
          );

          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T00:25:00.000Z")),
          );
          const ledgerPoll3 = yield* ledgerDrivers.issue.collect(sub, snapshot.cursor, pollBudget);
          assert.deepEqual(ledgerPoll3.facts, []);
        }),
      );
    }),
);

it.effect(
  "preserves the Issue ledger on a failed history read and records a missed close exactly once",
  () =>
    Effect.gen(function* () {
      let closed = false;
      let reads = 0;
      const fixture = collectors({
        issues: {
          getIssue: () =>
            Effect.sync(() => {
              reads++;
              return closed
                ? { ...issue, state: { name: "Closed", category: "closed" as const } }
                : issue;
            }),
        },
      });
      yield* fixture.withLedger(({ drivers, sql, sink, truth }) =>
        Effect.gen(function* () {
          const sub = subscription(issueSourceDefinition, issueConfig, activeScope);
          yield* seedSubscription(sql, sub);
          const snap = truth.readTruthSnapshot({ subscriptionId: sub.subscriptionId });
          const baseline = yield* drivers.issue.collect(sub, null, budget);
          yield* sink.commit(baseline, null);
          const before = yield* snap;
          closed = true;

          const poll = drivers.issue
            .collect(sub, baseline.nextCursor, budget)
            .pipe(Effect.flatMap((batch) => sink.commit(batch, baseline.nextCursor.version)));
          const [entity] = yield* sql<{ key: string; state: string }>`
            SELECT entity_key AS key, state_json AS state FROM exodus_observation_entities
            WHERE subscription_id = ${sub.subscriptionId} LIMIT 1
          `;
          assert.isDefined(entity);
          yield* sql`UPDATE exodus_observation_entities SET state_json = 'null'
            WHERE subscription_id = ${sub.subscriptionId} AND entity_key = ${entity!.key}`;
          assert.equal((yield* poll.pipe(Effect.flip))._tag, "transient_unavailable");
          yield* sql`UPDATE exodus_observation_entities SET state_json = ${entity!.state}
            WHERE subscription_id = ${sub.subscriptionId} AND entity_key = ${entity!.key}`;
          const [marker] = yield* sql<{ id: string; payload: string }>`
            SELECT event_id AS id, payload_json AS payload FROM exodus_observation_events
            WHERE subscription_id = ${sub.subscriptionId} AND is_baseline = 1 LIMIT 1
          `;
          assert.isDefined(marker);
          yield* sql`UPDATE exodus_observation_events SET payload_json = '{}' WHERE event_id = ${marker!.id}`;
          assert.equal((yield* poll.pipe(Effect.flip))._tag, "transient_unavailable");
          yield* sql`UPDATE exodus_observation_events SET payload_json = ${marker!.payload}
            WHERE event_id = ${marker!.id}`;
          assert.equal(reads, 1);
          const after = yield* snap;
          assert.deepEqual(after.cursor, before.cursor);
          assert.deepEqual(after.baseline, before.baseline);
          assert.deepEqual(after.entities, before.entities);
          assert.deepEqual(after.coverage, before.coverage);
          assert.deepEqual(after.recentFacts, before.recentFacts);

          const receipt = yield* poll;
          assert.equal(receipt.recordedCount, 1);
          assert.include(receipt.recordedFacts[0]!.dedupeKey, "issue:issue_closed:");
          const unchanged = yield* drivers.issue.collect(sub, receipt.cursor, budget);
          assert.deepEqual(unchanged.facts, []);
          yield* sink.commit(unchanged, receipt.cursor.version);
          assert.lengthOf((yield* snap).recentFacts, 1);
        }),
      );
    }),
);

it.effect("keeps PR overflow recovery scoped to a valid and visible current marker", () =>
  Effect.gen(function* () {
    const fixture = collectors({
      pullRequests: { getChangeRequest: () => Effect.succeed(prDetail(42)) },
    });
    yield* fixture.withLedger(({ drivers, sql, sink }) =>
      Effect.gen(function* () {
        const sub = subscription(pullRequestSourceDefinition, prConfig, activeScope);
        yield* seedSubscription(sql, sub);
        const initial = yield* drivers.pullRequest.collect(sub, null, budget);
        yield* sink.commit(initial, null);
        const overflowCursor = {
          ...initial.nextCursor,
          cursorToken: JSON.stringify({
            v: 1,
            providerToken: null,
            baselineOverflow: true,
            baselines: [],
          }),
        };
        const poll = drivers.pullRequest.collect(sub, overflowCursor, budget);
        assert.isUndefined((yield* poll).historyGap);
        const [marker] = yield* sql<{ id: string; payload: string }>`
          SELECT event_id AS id, payload_json AS payload FROM exodus_observation_events
          WHERE subscription_id = ${sub.subscriptionId} AND is_baseline = 1
        `;
        assert.isDefined(marker);
        yield* sql`UPDATE exodus_observation_events SET payload_json = '{}' WHERE event_id = ${marker!.id}`;
        assert.isDefined((yield* poll).historyGap);
        yield* sql`UPDATE exodus_observation_events SET payload_json = ${marker!.payload} WHERE event_id = ${marker!.id}`;
        yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 2 WHERE subscription_id = ${sub.subscriptionId}`;
        assert.isDefined((yield* poll).historyGap);
        yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 1 WHERE subscription_id = ${sub.subscriptionId}`;
        assert.isUndefined((yield* poll).historyGap);
        yield* sql`UPDATE exodus_source_refs SET deleted_at = ${at}
          WHERE source_id IN (SELECT source_id FROM exodus_observation_events WHERE event_id = ${marker!.id})`;
        assert.isDefined((yield* poll).historyGap);
      }),
    );
  }),
);
