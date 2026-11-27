import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { issueSourceDefinition } from "@exodus/connector-issue/definition";
import { pullRequestSourceDefinition } from "@exodus/connector-pull-request/definition";
import { IssueTrackerKind, type OrchestrationProjectShell } from "@exodus/contracts/workspace";
import { PositiveInt, ProjectId } from "@exodus/contracts/protocol/identity";
import { ScopedObservationSubscription } from "@exodus/observation-core/collector";
import type { EnvironmentSourceDefinition } from "@exodus/observation-core/source";
import type { ForgeObservationCredential, SourceControlDriverInstance } from "@exodus/source-control-core/server/driver";
import type { IssueTrackerApi, TrackerIssueDetail } from "@exodus/source-control-core/server/IssueTracker";
import { driver as github } from "@exodus/source-control-github/server/driver";
import { fakeSourceControlDriverInstance } from "@exodus/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { ServerSecretStore } from "../../../src/access/secrets/ServerSecretStore.ts";
import { makeForgeObservationCollectors } from "../../../src/composition/connectors/forgeObservationCollectors.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import * as IssueTrackerBindings from "../../../src/workspace/source-control/issue/IssueTrackerBindings.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { RepositoryIdentityResolver } from "../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import { pullRequestReadScopeKey } from "../../../src/workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import { SourceControlDrivers } from "../../../src/composition/drivers/sourceControlBuiltInDrivers.ts";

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
const issueConfig = { tracker: IssueTrackerKind.make("github"), scope: "acme/exodus", issueKey: "42" };
const prConfig = { host: "github.com", repository: "acme/exodus", number: PositiveInt.make(42) };
const budget = { maxFacts: PositiveInt.make(1), timeoutMs: PositiveInt.make(1_000) };
const activeScope = pullRequestReadScopeKey({ projectId: project.id, credentialFingerprint: "current" });
const rotatedScope = pullRequestReadScopeKey({ projectId: project.id, credentialFingerprint: "rotated" });

const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription);
const decodeIssueState = Schema.decodeUnknownEffect(Schema.Struct({ issueKey: Schema.String }));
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
  viewerPermissions: { setState: false, comment: false, edit: false, labels: false, assignees: false },
  states: [],
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
} satisfies TrackerIssueDetail;

function collectors() {
  const calls = {
    issueLists: 0,
    issueReads: [] as Array<Parameters<IssueTrackerApi["getIssue"]>[0]>,
    credentials: [] as string[],
  };
  const lease: ForgeObservationCredential = { fingerprint: "current", use: (operation) => operation };
  const instance = {
    ...fakeSourceControlDriverInstance(github.kind, {
      pullRequests: {
        getViewer: () => Effect.die("Unexpected pull request viewer read"),
        listChangeRequests: () => Effect.die("Unexpected pull request list"),
        getChangeRequest: () => Effect.die("Unexpected pull request read"),
      },
    }),
    issues: {
      kind: issueConfig.tracker,
      capabilities: {
        create: false, edit: false, comment: false, labels: false, assignees: false,
        reactions: false, templates: false, linkedPullRequests: false, events: false, search: false,
      },
      getViewer: () => Effect.die("Unexpected issue viewer read"),
      getComments: () => Effect.die("Unexpected issue comment read"),
      listIssues: () => Effect.sync(() => {
        calls.issueLists++;
        return { items: [{ ...issue, key: "1" }], nextCursor: "second-page" };
      }),
      getIssue: (input: Parameters<IssueTrackerApi["getIssue"]>[0]) => Effect.sync(() => {
        calls.issueReads.push(input);
        return issue;
      }),
    },
    observationCredential: (host: string) => Effect.sync(() => {
      calls.credentials.push(host);
      return lease;
    }),
  } satisfies SourceControlDriverInstance;

  const make = makeForgeObservationCollectors().pipe(
    Effect.provideService(SourceControlDrivers, [{ driver: github, instance }]),
    Effect.provideService(ProjectStoreV2, {
      apply: () => Effect.die("Unexpected project write"),
      get: () => Effect.die("Unexpected project row read"),
      list: () => Effect.die("Unexpected project row list"),
      findActiveByWorkspaceRoot: () => Effect.die("Unexpected workspace lookup"),
      getShell: () => Effect.succeedSome(project),
      listShells: () => Effect.die("Unexpected project shell list"),
    }),
    Effect.provideService(RepositoryIdentityResolver, { resolve: () => Effect.succeed(project.repositoryIdentity) }),
    Effect.provideService(ServerSecretStore, {
      get: () => Effect.succeedNone,
      set: () => Effect.die("Unexpected credential write"),
      create: () => Effect.die("Unexpected credential creation"),
      getOrCreateRandom: () => Effect.die("Unexpected credential generation"),
      remove: () => Effect.die("Unexpected credential removal"),
    }),
    Effect.provideService(HttpClient.HttpClient, HttpClient.make(() => Effect.die("Unexpected HTTP request"))),
    Effect.provide(Layer.merge(
      IssueTrackerBindings.layer.pipe(Layer.provide(Sqlite.layerMemory)),
      NodeCrypto.layer,
    )),
  );
  return { make, calls };
}

it.effect("refuses a rotated forge credential scope before any Issue or pull request read", () =>
  Effect.gen(function* () {
    const fixture = collectors();
    const drivers = yield* fixture.make;
    const issueError = yield* Effect.flip(
      drivers.issue.collect(subscription(issueSourceDefinition, issueConfig, rotatedScope), null, budget),
    );
    const prError = yield* Effect.flip(
      drivers.pullRequest.collect(subscription(pullRequestSourceDefinition, prConfig, rotatedScope), null, budget),
    );
    assert.equal(issueError._tag, "auth_failed");
    assert.equal(prError._tag, "auth_failed");
    assert.deepEqual(fixture.calls.credentials, ["github.com", "github.com"]);
    assert.equal(fixture.calls.issueLists, 0);
    assert.deepEqual(fixture.calls.issueReads, []);
  }),
);

it.effect("resolves the project tracker host and reads an issue by key without listing the first page", () =>
  Effect.gen(function* () {
    const fixture = collectors();
    const drivers = yield* fixture.make;
    const result = yield* drivers.issue.collect(
      subscription(issueSourceDefinition, issueConfig, activeScope), null, budget,
    );
    assert.deepEqual(fixture.calls.issueReads, [{
      host: "github.com", cwd: project.workspaceRoot, scope: "acme/exodus", key: issue.key,
    }]);
    assert.equal(fixture.calls.issueLists, 0);
    const state = result.baselineSnapshot?.entities[0]?.state;
    assert.equal((yield* decodeIssueState(state)).issueKey, issue.key);
  }),
);
