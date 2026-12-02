import {
  SourceControlProviderKind,
  PullRequestOperationError,
  type OrchestrationProjectShell,
  type PullRequestReviewCapabilities,
  type PullRequestReviewerCapabilities,
} from "@exodus/contracts/workspace";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { assert, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host/settings";
import type { ServerSettings } from "@exodus/contracts/host";
import * as ServerSettingsService from "../../../../../../src/host/settings/serverSettings.ts";

import * as ProjectService from "../../../../../../src/workspace/project/store/ProjectService.ts";
import * as SqlitePersistence from "../../../../../../src/platform/sqlite/Sqlite.ts";
import * as PullRequestFilesViewed from "../../../../../../src/workspace/source-control/pull-request/review/PullRequestFilesViewed.ts";
import * as RepositoryIdentityResolver from "../../../../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as SourceControlProviderRegistry from "../../../../../../src/workspace/source-control/forge/SourceControlProviderRegistry.ts";
import type { SourceControlProvider } from "@exodus/source-control-core/server/SourceControlProvider";
import { isSshRemoteUrl } from "@exodus/shared/sourceControl";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import { fakePullRequestProvider } from "@exodus/source-control-testing/fakeSourceControlDriver";
import {
  PullRequestProviderError,
  type ProviderChangeRequest,
  type PullRequestProviderApi,
} from "@exodus/source-control-core/server/PullRequestProvider";
import * as PullRequestProviderRegistry from "../../../../../../src/workspace/source-control/pull-request/core/PullRequestProviderRegistry.ts";
import * as PullRequestService from "../../../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as PullRequestReadCache from "../../../../../../src/workspace/source-control/pull-request/core/PullRequestReadCache.ts";

import {
  AZURE_OTHER,
  AZURE_PAIR,
  AZURE_PLATFORM,
  FULL_REVIEW,
  FULL_REVIEWERS,
  GITLAB_REFERENCE,
  azureViewedService,
  batchedChangeRequest,
  changeRequest,
  environmentViewedProvider,
  environmentViewedService,
  environmentViewedServiceWithViewer,
  hostedChangeRequest,
  keyedByCanonicalKey,
  makeService,
  project,
  requestFailed,
  unusable,
} from "./PullRequestServiceHarness.ts";

it.effect(
  "keeps listing freshness tied to read start when filtered reads finish out of order",
  () =>
    Effect.gen(function* () {
      const olderStarted = yield* Deferred.make<void>();
      const releaseOlder = yield* Deferred.make<void>();
      let reads = 0;
      const updatedAt = "2026-07-02T00:00:00Z";
      const service = yield* makeService({
        projects: [
          project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        ],
        providers: [
          fakePullRequestProvider(SourceControlProviderKind.make("github"), {
            listChangeRequests: ({ filters }) =>
              Effect.gen(function* () {
                reads += 1;
                const older = filters?.checks === "failing";
                if (older) {
                  yield* Deferred.succeed(olderStarted, undefined);
                  yield* Deferred.await(releaseOlder);
                }
                return {
                  items: [
                    {
                      ...changeRequest(1, updatedAt),
                      checksState: older ? ("failing" as const) : ("passing" as const),
                      mergeability: older ? ("mergeable" as const) : ("conflicting" as const),
                    },
                  ],
                  truncated: false,
                  continues: false,
                };
              }),
          }),
        ],
      });
      const olderInput = { state: "open" as const, filters: { checks: "failing" as const } };
      const newerInput = { state: "open" as const, filters: { checks: "passing" as const } };

      const olderRead = yield* service.list(olderInput).pipe(Effect.forkChild());
      yield* Deferred.await(olderStarted);
      yield* TestClock.adjust("1 second");
      const newer = yield* service.list(newerInput);
      yield* Deferred.succeed(releaseOlder, undefined);
      const older = yield* Fiber.join(olderRead);

      assert.strictEqual(older.entries[0]?.checksState, "failing");
      assert.strictEqual(older.entries[0]?.mergeability, "mergeable");
      assert.strictEqual(newer.entries[0]?.checksState, "passing");
      assert.strictEqual(newer.entries[0]?.mergeability, "conflicting");
      assert.strictEqual(typeof older.entries[0]?.observedAt, "number");
      assert.strictEqual(typeof newer.entries[0]?.observedAt, "number");
      assert.isBelow(older.entries[0]!.observedAt!, newer.entries[0]!.observedAt!);

      const cachedOlder = yield* service.list(olderInput);
      assert.strictEqual(cachedOlder.entries[0]?.observedAt, older.entries[0]?.observedAt);
      assert.strictEqual(reads, 2);
    }),
);

it.effect("reads a host's repositories in one search, and files the rows back under each", () =>
  Effect.gen(function* () {
    const asked: Array<ReadonlyArray<string>> = [];
    const separately: string[] = [];
    const service = yield* makeService({
      projects: [
        project({ id: "p1", title: "t3code", workspaceRoot: "/a", repository: "pingdotgg/t3code" }),
        project({ id: "p2", title: "web", workspaceRoot: "/b", repository: "acme/web" }),
        project({
          id: "p3",
          title: "on gitlab",
          workspaceRoot: "/c",
          repository: "group/project",
          provider: SourceControlProviderKind.make("gitlab"),
        }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequests: ({ repository }) => {
            separately.push(repository);
            return Effect.succeed({ items: [], truncated: false, continues: true });
          },
          listChangeRequestsAcross: (input) => {
            asked.push(input.repositories);
            return Effect.succeed({
              items: [
                batchedChangeRequest(1, "acme/web", "2026-07-03T00:00:00Z"),
                batchedChangeRequest(2, "pingdotgg/t3code", "2026-07-02T00:00:00Z"),
              ],
              truncated: false,
            });
          },
        }),
        fakePullRequestProvider(SourceControlProviderKind.make("gitlab"), {
          listChangeRequests: ({ repository }) => {
            separately.push(repository);
            return Effect.succeed({
              items: [changeRequest(3, "2026-07-01T00:00:00Z")],
              truncated: false,
              continues: true,
            });
          },
        }),
      ],
    });

    const result = yield* service.list({ state: "open" });

    assert.deepStrictEqual(asked, [["pingdotgg/t3code", "acme/web"]]);
    assert.deepStrictEqual(separately, ["group/project"]);
    assert.deepStrictEqual(
      result.entries.map((entry) => [entry.projectId, entry.number]),
      [
        ["p2", 1],
        ["p1", 2],
        ["p3", 3],
      ],
    );
  }),
);

it.effect("carries every repository of a slice on from the oldest row in it", () =>
  Effect.gen(function* () {
    const service = yield* makeService({
      projects: [
        project({ id: "p1", title: "t3code", workspaceRoot: "/a", repository: "pingdotgg/t3code" }),
        project({ id: "p2", title: "web", workspaceRoot: "/b", repository: "acme/web" }),
        project({ id: "p3", title: "docs", workspaceRoot: "/c", repository: "acme/docs" }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequestsAcross: () =>
            Effect.succeed({
              items: [
                batchedChangeRequest(1, "acme/web", "2026-07-03T00:00:00Z"),
                batchedChangeRequest(2, "pingdotgg/t3code", "2026-07-02T00:00:00Z"),
                batchedChangeRequest(3, "acme/web", "2026-07-02T00:00:00Z"),
              ],
              truncated: true,
              unresolved: ["acme/docs"],
            }),
        }),
      ],
    });

    const result = yield* service.list({ state: "open" });

    assert.isTrue(result.truncated);
    assert.deepStrictEqual(result.nextCursors, {
      "github.com pingdotgg/t3code": "2026-07-02T00:00:00Z|1|2",
      "github.com acme/web": "2026-07-02T00:00:00Z|2|3",
    });
  }),
);

it.effect("carries a slice on without sending the rows it already sent", () =>
  Effect.gen(function* () {
    const cursors: Array<unknown> = [];
    const service = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequestsAcross: (input) => {
            cursors.push(input.cursor);
            return Effect.succeed({
              items: [
                batchedChangeRequest(3, "acme/web", "2026-07-02T00:00:00Z"),
                batchedChangeRequest(4, "acme/web", "2026-07-02T00:00:00Z"),
              ],
              truncated: true,
            });
          },
        }),
      ],
    });

    const result = yield* service.list({
      state: "open",
      cursors: { "github.com acme/web": "2026-07-02T00:00:00Z|1|3" },
    });

    assert.deepStrictEqual(cursors, [
      {
        updatedBefore: "2026-07-02T00:00:00Z",
        delivered: 1,
        seenAt: [{ repository: "acme/web", number: 3 }],
      },
    ]);
    assert.deepStrictEqual(
      result.entries.map((entry) => entry.number),
      [4],
    );
    assert.deepStrictEqual(result.nextCursors, {
      "github.com acme/web": "2026-07-02T00:00:00Z|2|3,4",
    });
  }),
);

it.effect("asks on its own for a repository a search could not vouch for", () =>
  Effect.gen(function* () {
    const separately: string[] = [];
    const service = yield* makeService({
      projects: [
        project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        project({ id: "p2", title: "docs", workspaceRoot: "/b", repository: "acme/docs" }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequests: ({ repository }) => {
            separately.push(repository);
            return repository === "acme/docs"
              ? Effect.fail(requestFailed)
              : Effect.succeed({ items: [], truncated: false, continues: true });
          },
          listChangeRequestsAcross: () =>
            Effect.succeed({
              items: [batchedChangeRequest(1, "acme/web", "2026-07-03T00:00:00Z")],
              truncated: false,
              unresolved: ["acme/docs"],
            }),
        }),
      ],
    });

    const result = yield* service.list({ state: "open" });

    assert.deepStrictEqual(separately, ["acme/docs"]);
    assert.deepStrictEqual(result.errors, [
      {
        projectId: "p2" as ProjectId,
        projectTitle: "docs",
        message: "acme/docs could not be read.",
      },
    ]);
    assert.deepStrictEqual(
      result.entries.map((entry) => entry.number),
      [1],
    );
  }),
);

it.effect("believes a search's silence about a repository it vouches for", () =>
  Effect.gen(function* () {
    const separately: string[] = [];
    const service = yield* makeService({
      projects: [
        project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        project({ id: "p2", title: "docs", workspaceRoot: "/b", repository: "acme/docs" }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequests: ({ repository }) => {
            separately.push(repository);
            return Effect.succeed({ items: [], truncated: false, continues: true });
          },
          listChangeRequestsAcross: () =>
            Effect.succeed({
              items: [batchedChangeRequest(1, "acme/web", "2026-07-03T00:00:00Z")],
              truncated: false,
            }),
        }),
      ],
    });

    const result = yield* service.list({ state: "open" });

    assert.deepStrictEqual(separately, []);
    assert.deepStrictEqual(
      result.entries.map((entry) => entry.number),
      [1],
    );
  }),
);

it.effect("fills in the line counts for the rows it is given", () =>
  Effect.gen(function* () {
    const asked: Array<unknown> = [];
    const service = yield* makeService({
      projects: [
        project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        project({
          id: "p2",
          title: "on gitlab",
          workspaceRoot: "/b",
          repository: "group/project",
          provider: SourceControlProviderKind.make("gitlab"),
        }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequestStats: (input) => {
            asked.push(input.changeRequests);
            return Effect.succeed([
              { repository: "acme/web", number: 1, additions: 12, deletions: 3 },
            ]);
          },
        }),
        fakePullRequestProvider(SourceControlProviderKind.make("gitlab")),
      ],
    });

    const result = yield* service.listStats({
      refs: [
        { projectId: "p1" as ProjectId, repository: "acme/web", number: 1 },
        { projectId: "p1" as ProjectId, repository: "acme/web", number: 2 },
        { projectId: "p2" as ProjectId, repository: "group/project", number: 3 },
        { projectId: "p1" as ProjectId, repository: "evil/repo", number: 4 },
      ],
    });

    assert.deepStrictEqual(asked, [
      [
        { repository: "acme/web", number: 1 },
        { repository: "acme/web", number: 2 },
      ],
    ]);
    assert.deepStrictEqual(result.stats, [
      {
        projectId: "p1" as ProjectId,
        repository: "acme/web",
        number: 1,
        additions: 12,
        deletions: 3,
      },
    ]);
  }),
);

it.effect("asks Azure for checks when its detail came back with none", () =>
  Effect.gen(function* () {
    let reads = 0;
    const reference = { projectId: "p1" as ProjectId, repository: "web", number: 1 };
    const service = yield* makeService({
      projects: [
        project({
          id: "p1",
          title: "web",
          workspaceRoot: "/a",
          repository: "web",
          provider: "azure-devops",
        }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("azure-devops"), {
          getChangeRequest: () => Effect.succeed(hostedChangeRequest("Description")),
          getChangeRequestChecks: () =>
            Effect.sync(() => {
              reads += 1;
              return { state: "open" as const, checks: [] };
            }),
        }),
      ],
    });
    yield* service.detail(reference);
    yield* service.checks(reference);
    expect(reads).toBe(1);
  }),
);

it.effect("keeps a row of a host that ignored the filters if any name of a label group holds", () =>
  Effect.gen(function* () {
    const sized = (number: number, updatedAt: string, ...names: ReadonlyArray<string>) => ({
      ...changeRequest(number, updatedAt),
      labels: names.map((name) => ({ name, color: null })),
    });
    const service = yield* makeService({
      projects: [
        project({
          id: "p1",
          title: "web",
          workspaceRoot: "/a",
          repository: "acme/web",
          provider: SourceControlProviderKind.make("gitlab"),
        }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("gitlab"), {
          listChangeRequests: () =>
            Effect.succeed({
              items: [
                sized(1, "2026-07-04T00:00:00Z", "size:S", "bug"),
                sized(2, "2026-07-03T00:00:00Z", "size:XS", "bug"),
                sized(3, "2026-07-02T00:00:00Z", "size:L", "bug"),
                sized(4, "2026-07-01T00:00:00Z", "size:S"),
              ],
              truncated: false,
              continues: false,
            }),
        }),
      ],
    });

    const result = yield* service.list({
      state: "open",
      filters: { labels: [["size:S", "size:XS"], ["bug"]] },
    });

    assert.deepStrictEqual(
      result.entries.map((entry) => entry.number),
      [1, 2],
    );
  }),
);

it.effect("keeps reading a host's thinned-out slices until a filtered page is full", () =>
  Effect.gen(function* () {
    const reads: Array<number> = [];
    const rows = Array.from({ length: 40 }, (_, index) => ({
      ...changeRequest(index + 1, `2026-07-${String(40 - index).padStart(2, "0")}T00:00:00Z`),
      labels: index % 2 === 0 ? [{ name: "bug", color: null }] : [],
    }));
    const service = yield* makeService({
      projects: [
        project({
          id: "p1",
          title: "on gitlab",
          workspaceRoot: "/a",
          repository: "group/project",
          provider: SourceControlProviderKind.make("gitlab"),
        }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("gitlab"), {
          listChangeRequests: (input) => {
            const delivered = input.cursor?.delivered ?? 0;
            reads.push(delivered);
            return Effect.succeed({
              items: rows.slice(delivered, delivered + input.limit),
              truncated: delivered + input.limit < rows.length,
              continues: true,
            });
          },
        }),
      ],
    });

    const bugs = yield* service.list({ state: "open", limit: 4, filters: { labels: [["bug"]] } });
    assert.deepStrictEqual(
      bugs.entries.map((entry) => entry.number),
      [1, 3, 5, 7],
    );
    assert.deepStrictEqual(reads, [0, 4]);

    reads.length = 0;
    const none = yield* service.list({
      state: "open",
      limit: 4,
      filters: { labels: [["missing"]] },
    });
    assert.deepStrictEqual(none.entries, []);
    assert.strictEqual(reads.length, 5);
    assert.match(Object.values(none.nextCursors)[0] ?? "", /\|20\|/);
  }),
);

it.effect("hands a host's own resume position back on the next read", () =>
  Effect.gen(function* () {
    const resumed: Array<string | undefined> = [];
    const service = yield* makeService({
      projects: [
        project({
          id: "p1",
          title: "on gitlab",
          workspaceRoot: "/a",
          repository: "group/project",
          provider: SourceControlProviderKind.make("gitlab"),
        }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("gitlab"), {
          listChangeRequests: (input) => {
            resumed.push(input.cursor?.resumeAfter);
            return Effect.succeed({
              items: [changeRequest(resumed.length, "2026-07-02T00:00:00Z")],
              truncated: true,
              continues: true,
              resumeAfter: `2026-07-01T00:00:00.000Z~${resumed.length}`,
            });
          },
        }),
      ],
    });

    const first = yield* service.list({ state: "open", limit: 1 });
    yield* service.list({ state: "open", limit: 1, cursors: first.nextCursors });
    assert.deepStrictEqual(resumed, [undefined, "2026-07-01T00:00:00.000Z~1"]);
  }),
);

it.effect("judges review and checks filters only on a host that summarises them", () =>
  Effect.gen(function* () {
    const service = yield* makeService({
      projects: [
        project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        project({
          id: "p2",
          title: "on gitlab",
          workspaceRoot: "/b",
          repository: "group/project",
          provider: SourceControlProviderKind.make("gitlab"),
        }),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequests: () =>
            Effect.succeed({
              items: [
                {
                  ...changeRequest(1, "2026-07-02T00:00:00Z"),
                  reviewDecision: null,
                  checksState: "failing" as const,
                },
                {
                  ...changeRequest(2, "2026-07-02T00:00:00Z"),
                  reviewDecision: "approved" as const,
                  checksState: null,
                },
              ],
              truncated: false,
              continues: true,
            }),
        }),
        fakePullRequestProvider(SourceControlProviderKind.make("gitlab"), {
          listChangeRequests: () =>
            Effect.succeed({
              items: [changeRequest(3, "2026-07-02T00:00:00Z")],
              truncated: false,
              continues: true,
            }),
        }),
      ],
    });

    const none = yield* service.list({ state: "open", filters: { review: "none" } });
    assert.deepStrictEqual(none.entries.map((entry) => entry.number).toSorted(), [1, 3]);

    const approved = yield* service.list({ state: "open", filters: { review: "approved" } });
    assert.deepStrictEqual(approved.entries.map((entry) => entry.number).toSorted(), [2, 3]);

    const failing = yield* service.list({ state: "open", filters: { checks: "failing" } });
    assert.deepStrictEqual(failing.entries.map((entry) => entry.number).toSorted(), [1, 3]);

    const passing = yield* service.list({ state: "open", filters: { checks: "passing" } });
    assert.deepStrictEqual(passing.entries.map((entry) => entry.number).toSorted(), [3]);
  }),
);

it.effect("keeps Azure continuation cursors separate for repositories with the same name", () =>
  Effect.gen(function* () {
    const seen: string[] = [];
    const service = yield* makeService({
      projects: ["org-a", "org-b"].map((organization) =>
        project({
          id: organization,
          title: organization,
          workspaceRoot: `/${organization}`,
          repository: `${organization}/project/_git/web`,
          provider: SourceControlProviderKind.make("azure-devops"),
          host: "dev.azure.com",
        }),
      ),
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("azure-devops"), {
          ...keyedByCanonicalKey,
          listChangeRequests: (input) =>
            Effect.sync(() => {
              seen.push(input.cwd);
              return {
                items: [changeRequest(7, "2026-07-02T00:00:00Z")],
                truncated: true,
                continues: true,
              };
            }),
        }),
      ],
    });
    const first = yield* service.list({ state: "open" });
    assert.lengthOf(Object.keys(first.nextCursors), 2);
    const key = Object.keys(first.nextCursors).find((key) => key.includes("org-b"))!;
    seen.length = 0;
    yield* service.list({ state: "open", cursors: { [key]: first.nextCursors[key]! } });
    assert.deepStrictEqual(seen, ["/org-b"]);
  }),
);
