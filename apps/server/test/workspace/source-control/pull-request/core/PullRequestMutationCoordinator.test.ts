import { PullRequestMutationSync } from "../../../../../src/workspace/source-control/pull-request/core/PullRequestMutationCoordinator.ts";
import { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  SourceControlProviderKind,
  type OrchestrationProjectShell,
  type ThreadPullRequestKey,
} from "@exodus/contracts/workspace";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host/settings";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  PullRequestProviderError,
  type ProviderChangeRequestDetail,
  type PullRequestProviderApi,
} from "@exodus/source-control-core/server/PullRequestProvider";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import {
  fakePullRequestProvider,
  fakeSourceControlProvider,
} from "@exodus/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as PullRequestFilesViewed from "../../../../../src/workspace/source-control/pull-request/review/PullRequestFilesViewed.ts";
import * as SqlitePersistence from "../../../../../src/platform/sqlite/Sqlite.ts";
import * as ProjectService from "../../../../../src/workspace/project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../../../../../src/host/settings/serverSettings.ts";
import * as SourceControlProviderRegistry from "../../../../../src/workspace/source-control/forge/SourceControlProviderRegistry.ts";
import * as PullRequestMutationCoordinator from "../../../../../src/workspace/source-control/pull-request/core/PullRequestMutationCoordinator.ts";
import * as PullRequestProviderRegistry from "../../../../../src/workspace/source-control/pull-request/core/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../../../../../src/workspace/source-control/pull-request/core/PullRequestReadCache.ts";
import * as PullRequestReviewGuideService from "../../../../../src/workspace/source-control/pull-request/review/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as PullRequestSharedObservation from "../../../../../src/workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import { pullRequestSharedReadKey } from "../../../../../src/workspace/source-control/pull-request/core/pullRequestSyncKey.ts";

const timestamp = "2026-07-01T00:00:00.000Z";
const github = SourceControlProviderKind.make("github");
const key = { host: "github.com", number: 7, repository: "acme/web" };
const reference = { projectId: ProjectId.make("web"), ...key };
const hostlessReference = {
  projectId: reference.projectId,
  number: reference.number,
  repository: reference.repository,
};
const project: OrchestrationProjectShell = {
  id: reference.projectId,
  title: "Web",
  workspaceRoot: "/test/web",
  repositoryIdentity: {
    canonicalKey: "github.com/acme/web",
    provider: github,
    displayName: "acme/web",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/acme/web.git",
    },
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: timestamp,
  updatedAt: timestamp,
};
const changeRequest = {
  number: key.number,
  title: "Update the web app",
  body: "",
  url: "https://github.com/acme/web/pull/7",
  author: { login: "author", name: null, avatarUrl: null },
  headBranch: "feature",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
  closedAt: null,
  mergedAt: null,
  reviewRequestLogins: [],
  labels: [],
  reviewers: [],
  checks: [],
  mergeCapabilities: { merge: true, squash: false, rebase: false },
  viewerPermissions: {
    actions: ["close"],
    comment: true,
    resolve: false,
    verdicts: ["comment"],
    requestReviewers: false,
  },
} satisfies ProviderChangeRequestDetail;
const credential = { accountId: "101", viewer: "verified-viewer", credentialFingerprint: "test" };
const lookupFailed = ProjectId.make("lookup-failed");

function coordinatorLayer(options: {
  readonly provider?: Partial<PullRequestProviderApi>;
  readonly requestSync?: (key: ThreadPullRequestKey) => Effect.Effect<void>;
}) {
  const projects = Layer.mock(ProjectService.ProjectService)({
    listShells: () => Effect.succeed([project]),
    getShell: (projectId) =>
      projectId === lookupFailed
        ? Effect.fail(
            new ProjectService.ProjectOperationError({
              operation: "read-project",
              projectId,
              cause: new Error("Project lookup failed"),
            }),
          )
        : Effect.succeed(projectId === project.id ? Option.some(project) : Option.none()),
  });
  const sqlite = SqlitePersistence.layerMemory;
  const pullRequests = PullRequestService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        projects,
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
          get: (kind) => Effect.succeed(fakeSourceControlProvider(kind)),
          resolveLink: () => undefined,
        }),
        Layer.succeed(
          PullRequestProviderRegistry.PullRequestProviderRegistry,
          PullRequestProviderRegistry.fromProviders([
            fakePullRequestProvider(github, {
              withVerifiedCredential: (_input, use) => use(credential),
              ...options.provider,
            }),
          ]),
        ),
        SourceControlRateLimit.layer,
        PullRequestFilesViewed.layer.pipe(Layer.provide(sqlite)),
        Layer.effect(PullRequestReadCache.PullRequestReadCache, PullRequestReadCache.make).pipe(
          Layer.provide(
            Layer.mergeAll(KeyValueStore.layerMemory, NodeServices.layer, NodeCrypto.layer),
          ),
        ),
      ),
    ),
  );
  return PullRequestMutationCoordinator.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        pullRequests,
        projects,
        sqlite,
        Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
        Layer.mock(PullRequestMutationSync)({
          requestSync: options.requestSync ?? (() => Effect.void),
        }),
      ),
    ),
  );
}

it.effect("verifies the viewer and scopes interactive quota to detail and activity reads", () => {
  const scopes: Array<[string, boolean]> = [];
  return Effect.gen(function* () {
    const coordinator = yield* PullRequestMutationCoordinator.PullRequestMutationCoordinator;
    const pinned = { ...reference, expectedAccountId: credential.accountId };
    const rejected = yield* Effect.flip(
      coordinator.detail({ ...pinned, expectedAccountId: "202" }),
    );
    expect(rejected).toMatchObject({
      _tag: "PullRequestOperationError",
      operation: "routeIdentity",
    });
    expect(scopes).toEqual([["verify", false]]);

    expect((yield* coordinator.preview(pinned)).title).toBe(changeRequest.title);
    expect((yield* coordinator.detail(pinned)).viewer).toBe(credential.viewer);
    expect((yield* coordinator.activity(pinned)).commentCount).toBe(0);
    expect(scopes).toEqual([
      ["verify", false],
      ["verify", false],
      ["preview", false],
      ["verify", false],
      ["detail", true],
      ["verify", false],
      ["activity", true],
    ]);
  }).pipe(
    Effect.provide(
      coordinatorLayer({
        provider: {
          withVerifiedCredential: (input, use) =>
            Effect.flatMap(SourceControlRateLimit.Interactive, (interactive) => {
              expect(input).toEqual({
                cwd: project.workspaceRoot,
                host: key.host,
                repository: key.repository,
              });
              scopes.push(["verify", interactive]);
              return use(credential);
            }),
          getChangeRequest: () =>
            Effect.map(SourceControlRateLimit.Interactive, (interactive) => {
              scopes.push(["detail", interactive]);
              return changeRequest;
            }),
          getChangeRequestActivity: () =>
            Effect.map(SourceControlRateLimit.Interactive, (interactive) => {
              scopes.push(["activity", interactive]);
              return {
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              };
            }),
          getChangeRequestPreview: () =>
            Effect.map(SourceControlRateLimit.Interactive, (interactive) => {
              scopes.push(["preview", interactive]);
              return changeRequest;
            }),
        },
      }),
    ),
  );
});

it.effect(
  "requests sync after successful actions and preserves a verified action's failure",
  () => {
    const events: Array<ThreadPullRequestKey | string> = [];
    const providerError = new PullRequestProviderError({
      provider: github,
      operation: "runAction",
      reason: "failed",
      detail: "The provider rejected the update.",
    });
    return Effect.gen(function* () {
      const coordinator = yield* PullRequestMutationCoordinator.PullRequestMutationCoordinator;
      const input = {
        ...reference,
        expectedAccountId: credential.accountId,
        action: "close",
        replyWithSummary: true,
      } as const;
      expect(
        yield* Effect.flip(coordinator.runAction({ ...input, expectedAccountId: "202" })),
      ).toMatchObject({ _tag: "PullRequestOperationError", operation: "routeIdentity" });
      expect(yield* coordinator.runAction(input)).toMatchObject({
        number: key.number,
        state: "closed",
      });
      yield* coordinator.runAction({ ...hostlessReference, action: "close" });
      expect(
        yield* Effect.flip(coordinator.runAction({ ...input, number: key.number + 1 })),
      ).toMatchObject({
        _tag: "PullRequestOperationError",
        operation: "runAction",
        cause: providerError,
      });
      expect(events).toEqual(["action", key, "action", key, "action"]);
    }).pipe(
      Effect.provide(
        coordinatorLayer({
          provider: {
            runAction: ({ number }) =>
              Effect.suspend(() => {
                events.push("action");
                return number === key.number
                  ? Effect.succeed({ ...changeRequest, state: "closed" })
                  : Effect.fail(providerError);
              }),
          },
          requestSync: (requested) => Effect.sync(() => void events.push(requested)),
        }),
      ),
    );
  },
);

it.effect(
  "notifies readers on full invalidation and only syncs a resolvable targeted reference",
  () => {
    const requestedKeys: Array<ThreadPullRequestKey> = [];
    return Effect.gen(function* () {
      const coordinator = yield* PullRequestMutationCoordinator.PullRequestMutationCoordinator;
      yield* coordinator.invalidate({ reference, filesViewedOnly: true });
      yield* coordinator.invalidate({});
      yield* coordinator.invalidate({
        reference: { ...hostlessReference, projectId: lookupFailed },
      });
      expect(requestedKeys).toEqual([]);
      yield* coordinator.invalidate({ reference: hostlessReference });
      yield* coordinator.invalidate({ reference: { ...reference, projectId: lookupFailed } });
      expect(requestedKeys).toEqual([key, key]);
      expect(Option.isSome(yield* Stream.runHead(coordinator.subscribeRefreshes))).toBe(true);
    }).pipe(
      Effect.provide(
        coordinatorLayer({
          requestSync: (requested) => Effect.sync(() => void requestedKeys.push(requested)),
        }),
      ),
    );
  },
);

it.effect("resolves linked threads through SQLite and returns an empty result without a key", () =>
  Effect.gen(function* () {
    const coordinator = yield* PullRequestMutationCoordinator.PullRequestMutationCoordinator;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("linked");
    const payload = JSON.stringify({
      pullRequests: [{ ...key, source: "manual", url: changeRequest.url }],
    });
    yield* sql`
      INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
        ${threadId}, json_set(${payload},
          '$.id', ${threadId},
          '$.projectId', ${project.id},
          '$.title', 'Linked thread',
          '$.runtimeMode', 'full-access',
          '$.interactionMode', 'default',
          '$.createdAt', ${timestamp},
          '$.updatedAt', ${timestamp}
        )
      )
    `;
    const linked = {
      threads: [
        {
          id: threadId,
          projectId: project.id,
          title: "Linked thread",
          archivedAt: null,
          settled: false,
        },
      ],
    };
    expect(yield* coordinator.linkedThreads(hostlessReference)).toEqual(linked);
    expect(
      yield* coordinator.linkedThreads({
        ...reference,
        host: "GitHub.COM",
        repository: "ACME/Web",
        projectId: lookupFailed,
      }),
    ).toEqual(linked);
    expect(
      yield* coordinator.linkedThreads({ ...hostlessReference, projectId: lookupFailed }),
    ).toEqual({ threads: [] });
    expect(
      yield* coordinator.linkedThreads({
        ...hostlessReference,
        projectId: ProjectId.make("missing"),
      }),
    ).toEqual({ threads: [] });
  }).pipe(Effect.provide(coordinatorLayer({}))),
);

it.effect("invalidates matching targets in PullRequestSharedObservation.readCache", () =>
  Effect.gen(function* () {
    const coordinator = yield* PullRequestMutationCoordinator.PullRequestMutationCoordinator;
    const observation = yield* PullRequestSharedObservation.PullRequestSharedObservation;
    const cacheKey = pullRequestSharedReadKey({
      target: key,
      scope: { projectId: project.id },
      filter: { operation: "summary" },
    });
    yield* observation.readCache.getOrFetch(cacheKey, Effect.succeed({ stale: true }));
    expect(yield* observation.readCache.peek(cacheKey)).toEqual({ stale: true });
    yield* coordinator.invalidate({ reference });
    expect(yield* observation.readCache.peek(cacheKey)).toBeUndefined();
  }).pipe(
    Effect.provide(
      coordinatorLayer({}).pipe(Layer.provideMerge(PullRequestSharedObservation.layer)),
    ),
  ),
);
