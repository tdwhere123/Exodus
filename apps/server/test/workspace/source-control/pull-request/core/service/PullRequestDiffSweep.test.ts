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

it.effect("reads a workspace larger than one search in chunks, and merges them", () =>
  Effect.gen(function* () {
    const asked: Array<number> = [];
    const service = yield* makeService({
      projects: Array.from({ length: 101 }, (_, index) =>
        project({
          id: `p${index}`,
          title: `repo ${index}`,
          workspaceRoot: `/w${index}`,
          repository: `acme/repo${index}`,
        }),
      ),
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequestsAcross: (input) => {
            asked.push(input.repositories.length);
            return Effect.succeed({
              items: input.repositories.map((repository, index) =>
                batchedChangeRequest(index + 1, repository, "2026-07-02T00:00:00Z"),
              ),
              truncated: false,
            });
          },
        }),
      ],
    });

    const result = yield* service.list({ state: "open" });

    assert.deepStrictEqual(asked, [100, 1]);
    assert.strictEqual(result.entries.length, 101);
  }),
);

it.effect("reads the fresh diff when detail or summary discovers a changed revision", () =>
  Effect.gen(function* () {
    const summaryStarted = yield* Deferred.make<void>();
    const releaseSummary = yield* Deferred.make<void>();
    let revision = "2026-07-02T00:00:00Z";
    let patch = "old patch";
    let diffCalls = 0;
    const reference = { projectId: "p1" as ProjectId, repository: "acme/web", number: 1 };
    const service = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          getChangeRequest: () =>
            Effect.sync(() => ({ ...hostedChangeRequest("body"), updatedAt: revision })),
          getChangeRequestSummary: () =>
            Effect.gen(function* () {
              const result = changeRequest(1, revision);
              yield* Deferred.succeed(summaryStarted, undefined);
              yield* Deferred.await(releaseSummary);
              return result;
            }),
          getDiff: () =>
            Effect.sync(() => {
              diffCalls += 1;
              return { patch, truncated: false, nextCursor: null };
            }),
        }),
      ],
    });

    const coldSummary = yield* service.summary(reference).pipe(Effect.forkChild());
    yield* Deferred.await(summaryStarted);
    yield* service.detail(reference);
    assert.strictEqual((yield* service.diff(reference)).patch, "old patch");
    revision = "2026-07-02T00:01:00Z";
    patch = "new patch";
    yield* TestClock.adjust("61 seconds");
    yield* service.detail(reference);
    yield* Effect.yieldNow;
    assert.strictEqual((yield* service.detail(reference)).updatedAt, revision);
    yield* Deferred.succeed(releaseSummary, undefined);
    yield* Fiber.join(coldSummary);
    yield* service.summary(reference, { recoverTransientFailure: false });
    assert.strictEqual((yield* service.diff(reference)).patch, "new patch");
    assert.strictEqual(diffCalls, 2);

    revision = "2026-07-02T00:02:00Z";
    patch = "summary-discovered patch";
    yield* TestClock.adjust("61 seconds");
    yield* service.summary(reference, { recoverTransientFailure: false });
    assert.strictEqual((yield* service.diff(reference)).patch, patch);
    assert.strictEqual(diffCalls, 3);
  }),
);

it.effect("keeps a withheld file's read out of the page's cached diff", () =>
  Effect.gen(function* () {
    const provider = fakePullRequestProvider(SourceControlProviderKind.make("github"), {
      getDiff: (input) =>
        Effect.succeed({
          patch: input.path === undefined ? "page" : `file ${input.path}`,
          truncated: input.path === undefined,
          nextCursor: null,
        }),
    });
    const service = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [provider],
    });
    const ref = { projectId: "p1" as ProjectId, repository: "acme/web", number: 10 };
    assert.strictEqual((yield* service.diff(ref)).patch, "page");
    assert.strictEqual(
      (yield* service.diff({ ...ref, path: "sdk.patch" })).patch,
      "file sdk.patch",
    );
    assert.strictEqual((yield* service.diff(ref)).patch, "page");

    // A host that would answer with its whole diff must not be cached as one file's.
    const wholeDiffOnly = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [
        { ...provider, capabilities: { ...provider.capabilities, withheldFileDiff: false } },
      ],
    });
    const error = yield* Effect.flip(wholeDiffOnly.diff({ ...ref, path: "sdk.patch" }));
    assert.strictEqual(error._tag, "PullRequestOperationError");
  }),
);

it.effect(
  "opening detail preserves enriched linked summaries and updates draft and diff fields",
  () =>
    Effect.gen(function* () {
      const reference = { projectId: "p1" as ProjectId, repository: "acme/web", number: 1 };
      const service = yield* makeService({
        projects: [
          project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        ],
        providers: [
          fakePullRequestProvider(SourceControlProviderKind.make("github"), {
            getChangeRequestSummary: () =>
              Effect.succeed({
                ...changeRequest(1, "2026-07-02T00:00:00Z"),
                isDraft: true,
                rebaseRequired: false,
                reviewDecision: "approved",
                checksState: "passing",
              }),
            getChangeRequest: () =>
              Effect.succeed({
                ...hostedChangeRequest("body", 14),
                deletions: 3,
                changedFiles: 5,
                mergeability: "conflicting",
                rebaseRequired: true,
              }),
          }),
        ],
      });
      yield* service.summary(reference);
      const detail = yield* service.detail(reference);
      const summary = yield* service.summary(reference);
      assert.strictEqual(detail.rebaseRequired, true);
      assert.strictEqual(summary.rebaseRequired, true);
      assert.strictEqual(summary.isDraft, false);
      assert.deepStrictEqual(summary.author, detail.author);
      assert.strictEqual(summary.additions, 14);
      assert.strictEqual(summary.deletions, 3);
      assert.strictEqual(summary.changedFiles, 5);
      assert.strictEqual(summary.mergeability, "conflicting");
      assert.strictEqual(summary.reviewDecision, "approved");
      assert.strictEqual(summary.checksState, "passing");
    }),
);

it.effect("partial host viewed writes invalidate marks but keep the diff cached", () =>
  Effect.gen(function* () {
    let diffReads = 0;
    const states = new Map<string, "viewed" | "unviewed">([
      ["a.ts", "unviewed"],
      ["b.ts", "unviewed"],
    ]);
    const service = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          capabilities: {
            ...fakePullRequestProvider(SourceControlProviderKind.make("github")).capabilities,
            viewedFiles: "host",
          },
          getDiff: () =>
            Effect.sync(() => {
              diffReads += 1;
              return { patch: "@@", truncated: false, nextCursor: null };
            }),
          getFilesViewed: () =>
            Effect.sync(() => ({
              files: [...states].map(([path, state]) => ({ path, state })),
              truncated: false,
            })),
          setFilesViewed: () =>
            Effect.gen(function* () {
              states.set("a.ts", "viewed");
              return yield* new PullRequestProviderError({
                provider: SourceControlProviderKind.make("github"),
                operation: "setFilesViewed",
                reason: "failed",
                detail: "Second mutation refused",
              });
            }),
        }),
      ],
    });
    const ref = { projectId: "p1" as ProjectId, repository: "acme/web", number: 10 };
    yield* service.diff(ref);
    assert.deepStrictEqual((yield* service.filesViewed(ref)).files, [
      { path: "a.ts", state: "unviewed" },
      { path: "b.ts", state: "unviewed" },
    ]);
    yield* Effect.flip(
      service.setFilesViewed({
        ...ref,
        files: [...states.keys()].map((path) => ({ path, viewed: true })),
      }),
    );
    yield* service.diff(ref);
    assert.strictEqual(diffReads, 1);
    assert.deepStrictEqual((yield* service.filesViewed(ref)).files, [
      { path: "a.ts", state: "viewed" },
      { path: "b.ts", state: "unviewed" },
    ]);
  }),
);

it.effect("tracks environment viewed files by revision and refuses a baseline it cannot read", () =>
  Effect.gen(function* () {
    const revisions = new Map([
      ["alpha.ts", "b485fe5"],
      ["beta.ts", "5851425"],
      ["café notes.txt", "6dd9855"],
      ["deleted.txt", "0000000"],
      ["renamed.txt", ""],
    ]);
    let unreadable = false;
    let revisionReads = 0;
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
        {
          ...environmentViewedProvider(revisions, []),
          getFileRevisions: (input) =>
            Effect.suspend(() => {
              revisionReads++;
              return unreadable
                ? Effect.fail(
                    new PullRequestProviderError({
                      provider: SourceControlProviderKind.make("gitlab"),
                      operation: "getFileRevisions",
                      reason: "failed",
                      detail: "The diff exceeded the output limit.",
                    }),
                  )
                : Effect.succeed({
                    revisions: new Map(
                      input.paths.map((path) => [path, revisions.get(path) ?? ""] as const),
                    ),
                    complete: true,
                  });
            }),
        },
      ],
    });
    const reference = GITLAB_REFERENCE;
    const paths = [...revisions.keys()];
    yield* service.setFilesViewed({
      ...reference,
      files: paths.map((path) => ({ path, viewed: true })),
    });
    assert.deepStrictEqual(
      new Map((yield* service.filesViewed(reference)).files.map((file) => [file.path, file.state])),
      new Map(paths.map((path) => [path, "viewed"])),
    );
    assert.strictEqual(revisionReads, 1);

    revisions.set("alpha.ts", "aabbccd");
    yield* service.invalidate({ reference });
    assert.deepStrictEqual(
      new Map((yield* service.filesViewed(reference)).files.map((file) => [file.path, file.state])),
      new Map(paths.map((path) => [path, path === "alpha.ts" ? "dismissed" : "viewed"])),
    );
    yield* service.setFilesViewed({
      ...reference,
      files: [{ path: "beta.ts", viewed: false }],
    });
    assert.isFalse(
      (yield* service.filesViewed(reference)).files.some((file) => file.path === "beta.ts"),
    );

    unreadable = true;
    yield* service.invalidate({ reference });
    yield* service.setFilesViewed({
      ...reference,
      files: [{ path: "beta.ts", viewed: true }],
    });
    unreadable = false;
    yield* service.invalidate({ reference });
    assert.deepStrictEqual(
      (yield* service.filesViewed(reference)).files.find((file) => file.path === "beta.ts"),
      { path: "beta.ts", state: "viewed" },
    );
  }),
);

it.effect("keeps hosted Forgejo marks with their repository instead of the serving checkout", () =>
  Effect.gen(function* () {
    const projects = [
      project({
        id: "p1",
        title: "first repository",
        workspaceRoot: "/first",
        repository: "reviewer/first",
        provider: SourceControlProviderKind.make("forgejo"),
        host: "forge.example",
        remoteUrl: "https://forge.example:3000/reviewer/first.git",
      }),
    ];
    const service = yield* makeService({
      projects,
      providers: [
        {
          ...environmentViewedProvider(new Map([["same.ts", "blob"]]), []),
          kind: SourceControlProviderKind.make("forgejo"),
        },
      ],
      resolveHandle: ({ context }) =>
        Effect.succeed({
          context: {
            ...context!,
            provider: {
              kind: SourceControlProviderKind.make("forgejo"),
              name: "Forgejo",
              baseUrl: "https://forge.example:3000",
            },
          },
          provider: undefined as never,
        }),
    });
    const first = {
      projectId: "p1" as ProjectId,
      host: "forge.example:3000",
      repository: "reviewer/first",
      number: 1,
    };
    const second = { ...first, repository: "reviewer/second" };
    const files = [{ path: "same.ts", viewed: true }];
    yield* service.setFilesViewed({ ...first, files });
    assert.deepStrictEqual((yield* service.filesViewed(second)).files, []);
    yield* service.setFilesViewed({ ...second, files });
    yield* service.setFilesViewed({ ...first, files: [{ path: "same.ts", viewed: false }] });
    assert.deepStrictEqual((yield* service.filesViewed(second)).files, [
      { path: "same.ts", state: "viewed" },
    ]);

    projects.push(
      project({
        id: "p2",
        title: "second repository",
        workspaceRoot: "/second",
        repository: "reviewer/second",
        provider: SourceControlProviderKind.make("forgejo"),
        host: "forge.example",
        remoteUrl: "https://forge.example:3000/reviewer/second.git",
      }),
    );
    assert.deepStrictEqual(
      (yield* service.filesViewed({ ...second, projectId: "p2" as ProjectId })).files,
      [{ path: "same.ts", state: "viewed" }],
    );
    projects.push(
      project({
        id: "ssh",
        title: "second repository over SSH",
        workspaceRoot: "/ssh",
        repository: "reviewer/second",
        provider: SourceControlProviderKind.make("forgejo"),
        host: "ssh.forge.example",
        remoteUrl: "git@ssh.forge.example:reviewer/second.git",
      }),
    );
    assert.deepStrictEqual(
      (yield* service.filesViewed({ ...second, projectId: "ssh" as ProjectId })).files,
      [{ path: "same.ts", state: "viewed" }],
    );
  }),
);

it.effect("keeps viewed files itself for a host that keeps none of its own", () =>
  Effect.gen(function* () {
    const asked: Array<ReadonlyArray<string>> = [];
    const service = yield* environmentViewedService(
      new Map([
        ["src/a.ts", "blob-a"],
        ["src/b.ts", "blob-b"],
      ]),
      asked,
    );

    const empty = yield* service.filesViewed(GITLAB_REFERENCE);
    assert.deepStrictEqual(empty, { files: [], truncated: false });
    assert.deepStrictEqual(asked, []);

    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [
        { path: "src/a.ts", viewed: true },
        { path: "src/b.ts", viewed: true },
      ],
    });
    const marked = yield* service.filesViewed(GITLAB_REFERENCE);

    assert.deepStrictEqual(
      [...marked.files].toSorted((left, right) => left.path.localeCompare(right.path)),
      [
        { path: "src/a.ts", state: "viewed" },
        { path: "src/b.ts", state: "viewed" },
      ],
    );
    assert.strictEqual(marked.truncated, false);
    assert.deepStrictEqual(
      asked.map((paths) => [...paths].toSorted()),
      [["src/a.ts", "src/b.ts"]],
    );
  }),
);

it.effect("records shown revisions until the reader ticks the pushed version", () =>
  Effect.gen(function* () {
    const asked: Array<ReadonlyArray<string>> = [];
    const revisions = new Map([
      ["src/a.ts", "pushed-a"],
      ["src/b.ts", "current-b"],
    ]);
    const service = yield* environmentViewedService(revisions, asked);

    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [
        { path: "src/a.ts", viewed: true, revision: "shown-a" },
        { path: "src/b.ts", viewed: true },
      ],
    });
    assert.deepStrictEqual(asked, [["src/b.ts"]]);
    yield* service.invalidate({ reference: GITLAB_REFERENCE });
    assert.deepStrictEqual((yield* service.filesViewed(GITLAB_REFERENCE)).files, [
      { path: "src/a.ts", state: "dismissed" },
      { path: "src/b.ts", state: "viewed" },
    ]);

    const reads = asked.length;
    revisions.set("src/a.ts", "pushed-a-again");
    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [{ path: "src/a.ts", viewed: true, revision: "pushed-a-again" }],
    });
    assert.strictEqual(asked.length, reads);
    assert.deepStrictEqual((yield* service.filesViewed(GITLAB_REFERENCE)).files, [
      { path: "src/a.ts", state: "viewed" },
      { path: "src/b.ts", state: "viewed" },
    ]);
  }),
);

it.effect("keeps a deleted file cleared, which the head has no version of at all", () =>
  Effect.gen(function* () {
    const service = yield* environmentViewedService(new Map(), []);

    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [{ path: "src/gone.ts", viewed: true }],
    });
    yield* service.invalidate({ reference: GITLAB_REFERENCE });
    const marked = yield* service.filesViewed(GITLAB_REFERENCE);

    assert.deepStrictEqual(marked.files, [{ path: "src/gone.ts", state: "viewed" }]);
  }),
);

it.effect("leaves a mark alone when the host could not say what the head has of it", () =>
  Effect.gen(function* () {
    const revisions = new Map([
      ["src/a.ts", "blob-a"],
      ["src/past-the-cut.ts", "blob-b"],
    ]);
    const service = yield* environmentViewedService(
      revisions,
      [],
      new Set(["src/past-the-cut.ts"]),
    );

    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [
        { path: "src/a.ts", viewed: true },
        { path: "src/past-the-cut.ts", viewed: true },
      ],
    });
    revisions.set("src/a.ts", "blob-a-again");
    yield* service.invalidate({ reference: GITLAB_REFERENCE });
    const marked = yield* service.filesViewed(GITLAB_REFERENCE);

    assert.deepStrictEqual(
      [...marked.files].toSorted((left, right) => left.path.localeCompare(right.path)),
      [
        { path: "src/a.ts", state: "dismissed" },
        { path: "src/past-the-cut.ts", state: "viewed" },
      ],
    );
  }),
);

it.effect("reports a file pushed to after the diff the reader ticked was drawn as changed", () =>
  Effect.gen(function* () {
    const revisions = new Map([["src/a.ts", "shown-a"]]);
    const service = yield* environmentViewedService(revisions, []);

    yield* service.filesViewed(GITLAB_REFERENCE);
    yield* TestClock.adjust("61 seconds");
    revisions.set("src/a.ts", "pushed-a");
    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [{ path: "src/a.ts", viewed: true, revision: "shown-a" }],
    });
    yield* service.invalidate({ reference: GITLAB_REFERENCE });

    assert.deepStrictEqual((yield* service.filesViewed(GITLAB_REFERENCE)).files, [
      { path: "src/a.ts", state: "dismissed" },
    ]);
  }),
);

it.effect("forgets what the head had of a marked file once a mutation moves the head", () =>
  Effect.gen(function* () {
    const revisions = new Map([["src/a.ts", "blob-a"]]);
    const service = yield* environmentViewedService(revisions, []);

    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [{ path: "src/a.ts", viewed: true }],
    });
    revisions.set("src/a.ts", "blob-a-again");
    yield* service.runAction({ ...GITLAB_REFERENCE, action: "merge" });

    assert.deepStrictEqual((yield* service.filesViewed(GITLAB_REFERENCE)).files, [
      { path: "src/a.ts", state: "dismissed" },
    ]);
  }),
);

it.effect("finishes two presses on one file in the order they were made", () =>
  Effect.gen(function* () {
    const held = yield* Deferred.make<void>();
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
          capabilities: {
            diff: true,
            comment: true,
            actions: ["merge"],
            mergeMethods: ["merge"],
            search: true,
            reactions: true,
            viewedFiles: "environment",
            review: FULL_REVIEW,
            reviewers: FULL_REVIEWERS,
          },
          getFilesViewed: () => Effect.die("the host keeps no marks of its own"),
          setFilesViewed: () => Effect.die("the host keeps no marks of its own"),
          getFileRevisions: (input) =>
            Deferred.await(held).pipe(
              Effect.as({ revisions: new Map(input.paths.map((path) => [path, "blob-a"])) }),
            ),
        }),
      ],
    });

    const tick = yield* service
      .setFilesViewed({
        ...GITLAB_REFERENCE,
        files: [{ path: "src/a.ts", viewed: true }],
      })
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("1 second");
    const untick = yield* service
      .setFilesViewed({
        ...GITLAB_REFERENCE,
        files: [{ path: "src/a.ts", viewed: false }],
      })
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("1 second");
    yield* Deferred.succeed(held, undefined);
    yield* Fiber.join(tick);
    yield* Fiber.join(untick);

    const marked = yield* service.filesViewed(GITLAB_REFERENCE);
    assert.deepStrictEqual(marked.files, []);
  }),
);

it.effect("keeps the marks of two Azure repositories of the same name apart", () =>
  Effect.gen(function* () {
    const service = yield* azureViewedService(AZURE_PAIR);

    yield* service.setFilesViewed({
      ...AZURE_PLATFORM,
      files: [{ path: "src/a.ts", viewed: true }],
    });

    assert.deepStrictEqual((yield* service.filesViewed(AZURE_PLATFORM)).files, [
      { path: "src/a.ts", state: "viewed" },
    ]);
    assert.deepStrictEqual((yield* service.filesViewed(AZURE_OTHER)).files, []);
  }),
);

it.effect("keeps environment marks apart from another change request's", () =>
  Effect.gen(function* () {
    const service = yield* environmentViewedService(new Map([["src/a.ts", "blob-a"]]), []);

    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [{ path: "src/a.ts", viewed: true }],
    });
    const other = yield* service.filesViewed({ ...GITLAB_REFERENCE, number: 2 });

    assert.deepStrictEqual(other.files, []);
  }),
);

it.effect("keeps one reader's marks on a host that names nobody", () =>
  Effect.gen(function* () {
    const service = yield* environmentViewedServiceWithViewer(
      new Map([["src/a.ts", "blob-a"]]),
      () => Effect.succeed(""),
    );

    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: [{ path: "src/a.ts", viewed: true }],
    });

    assert.deepStrictEqual((yield* service.filesViewed(GITLAB_REFERENCE)).files, [
      { path: "src/a.ts", state: "viewed" },
    ]);
  }),
);

it.effect("carries a bounded number of its own marks and says it held more", () =>
  Effect.gen(function* () {
    const asked: Array<ReadonlyArray<string>> = [];
    const paths = Array.from(
      { length: PullRequestFilesViewed.MAX_FILES_VIEWED_ROWS + 40 },
      (_, at) => `src/f${String(at).padStart(4, "0")}.ts`,
    );
    const service = yield* environmentViewedService(
      new Map(paths.map((path) => [path, "blob"] as const)),
      asked,
    );

    yield* service.setFilesViewed({
      ...GITLAB_REFERENCE,
      files: paths.map((path) => ({ path, viewed: true })),
    });
    const read = yield* service.filesViewed(GITLAB_REFERENCE);

    assert.lengthOf(read.files, PullRequestFilesViewed.MAX_FILES_VIEWED_ROWS);
    assert.strictEqual(read.truncated, true);
  }),
);

it.effect("authorizes cold source reads with paginated paths without fetching patch hunks", () =>
  Effect.gen(function* () {
    const pages: Array<string | undefined> = [];
    const contents: Array<string> = [];
    const service = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          getDiff: () => Effect.die("Membership must not fetch patch hunks"),
          getDiffFilePaths: (input) =>
            Effect.sync(() => {
              pages.push(input.cursor);
              return input.cursor === undefined
                ? { files: [{ oldPath: "before.ts", newPath: "after.ts" }], nextCursor: "next" }
                : { files: [{ oldPath: "gone.ts", newPath: "gone.ts" }], nextCursor: null };
            }),
          getDiffFileContents: (input) =>
            Effect.sync(() => {
              contents.push(`${input.oldPath}->${input.newPath}`);
              return { oldContents: "before", newContents: "after" };
            }),
        }),
      ],
    });
    const ref = { projectId: "p1" as ProjectId, repository: "acme/web", number: 1 };
    yield* service.diffFileContents({
      ...ref,
      changeType: "rename-changed",
      oldPath: "before.ts",
      newPath: "after.ts",
    });
    yield* service.diffFileContents({
      ...ref,
      changeType: "deleted",
      oldPath: "gone.ts",
      newPath: "gone.ts",
    });
    for (const [oldPath, newPath] of [
      [".env", ".env"],
      ["../after.ts", "../after.ts"],
      ["secret.ts", "after.ts"],
    ] as const) {
      const error = yield* service
        .diffFileContents({ ...ref, changeType: "change", oldPath, newPath })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "not-found");
    }
    assert.deepStrictEqual(pages, [undefined, "next"]);
    assert.deepStrictEqual(contents, ["before.ts->after.ts", "gone.ts->gone.ts"]);
  }),
);

it.effect.each(["commit", "credential", "expiry", "refresh"] as const)(
  "keeps cold metadata membership in its original scope through an in-flight %s",
  (boundary) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let credential = "broad";
      let pathReads = 0;
      let contentReads = 0;
      const service = yield* makeService({
        projects: [
          project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        ],
        providers: [
          fakePullRequestProvider(SourceControlProviderKind.make("github"), {
            withVerifiedCredential: (_, use) =>
              Effect.suspend(() =>
                use({ accountId: "101", viewer: "octocat", credentialFingerprint: credential }),
              ),
            getDiff: () => Effect.die("Membership must not fetch patch hunks"),
            getDiffFilePaths: (input) =>
              Effect.gen(function* () {
                assert.strictEqual(input.cwd, "/a");
                assert.strictEqual(input.host, "github.com");
                assert.strictEqual(input.repository, "acme/web");
                if (++pathReads !== 1) return { files: [], nextCursor: null };
                assert.strictEqual(
                  input.commit,
                  boundary === "commit" ? "a".repeat(40) : undefined,
                );
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(release);
                return {
                  files: [{ oldPath: "private.ts", newPath: "private.ts" }],
                  nextCursor: null,
                };
              }),
            getDiffFileContents: () =>
              Effect.sync(() => {
                contentReads += 1;
                return { oldContents: "old", newContents: "new" };
              }),
          }),
        ],
      });
      const input = {
        projectId: "p1" as ProjectId,
        repository: "acme/web",
        number: 1,
        host: "github.com",
        expectedAccountId: "101",
        changeType: "change" as const,
        oldPath: "private.ts",
        newPath: "private.ts",
      };
      const initial = boundary === "commit" ? { ...input, commit: "a".repeat(40) } : input;
      const loading = yield* Effect.forkChild(
        service.withRoutingCredential(initial, service.diffFileContents(initial)),
      );
      yield* Deferred.await(started);
      if (boundary === "expiry") yield* TestClock.adjust("61 seconds");
      if (boundary === "refresh") yield* service.invalidate({ reference: input });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(loading);
      if (boundary === "credential") credential = "restricted";
      const error = yield* service
        .withRoutingCredential(input, service.diffFileContents(input))
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "not-found");
      assert.strictEqual(pathReads, 2);
      assert.strictEqual(contentReads, 1);
    }),
);

it.effect(
  "reuses loaded oversized diff slices to expand only files the change request changes",
  () =>
    Effect.gen(function* () {
      const read: Array<string> = [];
      const diffReads: Array<string | undefined> = [];
      const service = yield* makeService({
        projects: [
          project({
            id: "p1",
            title: "t3code",
            workspaceRoot: "/a",
            repository: "pingdotgg/t3code",
          }),
        ],
        providers: [
          fakePullRequestProvider(SourceControlProviderKind.make("github"), {
            getDiff: (input) =>
              Effect.sync(() => {
                diffReads.push(input.cursor);
                return input.cursor === undefined
                  ? {
                      patch: [
                        "diff --git a/src/old.ts b/src/new.ts",
                        "rename from src/old.ts",
                        "rename to src/new.ts",
                        "--- a/src/old.ts",
                        "+++ b/src/new.ts",
                        `+${"x".repeat(300_000)}`,
                        "",
                      ].join("\n"),
                      truncated: false,
                      nextCursor: "2",
                    }
                  : {
                      patch: [
                        "diff --git a/gone.md b/gone.md",
                        "deleted file mode 100644",
                        "--- a/gone.md",
                        "+++ /dev/null",
                        `-${"x".repeat(300_000)}`,
                        "",
                      ].join("\n"),
                      truncated: false,
                      nextCursor: null,
                    };
              }),
            getDiffFileContents: (input) =>
              Effect.sync(() => {
                read.push(`${input.oldPath}->${input.newPath}`);
                return { oldContents: "old", newContents: "new" };
              }),
          }),
        ],
      });
      const ref = { projectId: "p1" as ProjectId, repository: "pingdotgg/t3code", number: 1 };

      yield* service.diff(ref);
      yield* service.diff({ ...ref, cursor: "2" });

      yield* service.diffFileContents({
        ...ref,
        changeType: "rename-changed",
        oldPath: "src/old.ts",
        newPath: "src/new.ts",
      });
      yield* service.diffFileContents({
        ...ref,
        changeType: "deleted",
        oldPath: "gone.md",
        newPath: "gone.md",
      });
      const outside = yield* service
        .diffFileContents({ ...ref, changeType: "deleted", oldPath: ".env", newPath: ".env" })
        .pipe(Effect.flip);
      const halfRename = yield* service
        .diffFileContents({
          ...ref,
          changeType: "change",
          oldPath: "src/secret.ts",
          newPath: "src/new.ts",
        })
        .pipe(Effect.flip);

      assert.strictEqual(outside._tag, "PullRequestOperationError");
      assert.strictEqual(halfRename._tag, "PullRequestOperationError");
      assert.deepStrictEqual(read, ["src/old.ts->src/new.ts", "gone.md->gone.md"]);
      assert.deepStrictEqual(diffReads, [undefined, "2"]);
    }),
);

// Refresh and expiry are covered by the in-flight test below; repository and number share the ref key.
it.effect.each(["commit", "credential"] as const)(
  "does not reuse loaded diff membership after changing %s",
  (boundary) =>
    Effect.gen(function* () {
      let credential = "broad";
      let diffReads = 0;
      let contentReads = 0;
      const service = yield* makeService({
        projects: [
          project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        ],
        providers: [
          fakePullRequestProvider(SourceControlProviderKind.make("github"), {
            withVerifiedCredential: (_, use) =>
              Effect.suspend(() =>
                use({ accountId: "101", viewer: "octocat", credentialFingerprint: credential }),
              ),
            getDiff: () =>
              Effect.sync(() => ({
                patch:
                  ++diffReads === 1
                    ? `diff --git a/private.ts b/private.ts\n--- a/private.ts\n+++ b/private.ts\n+${"x".repeat(300_000)}\n`
                    : "",
                truncated: false,
                nextCursor: null,
              })),
            getDiffFileContents: () =>
              Effect.sync(() => {
                contentReads += 1;
                return { oldContents: "old", newContents: "new" };
              }),
          }),
        ],
      });
      const ref = {
        projectId: "p1" as ProjectId,
        repository: "acme/web",
        number: 1,
        host: "github.com",
        expectedAccountId: "101",
      };
      // Load at a commit and expand without one so the commit must be part of the membership key.
      const loaded = boundary === "commit" ? { ...ref, commit: "a".repeat(40) } : ref;
      yield* service.withRoutingCredential(loaded, service.diff(loaded));
      if (boundary === "credential") credential = "restricted";
      const input = {
        ...ref,
        changeType: "change" as const,
        oldPath: "private.ts",
        newPath: "private.ts",
      };
      const error = yield* service
        .withRoutingCredential(input, service.diffFileContents(input))
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "PullRequestOperationError");
      assert.strictEqual(error.reason, "not-found");
      assert.strictEqual(diffReads, 2);
      assert.strictEqual(contentReads, 0);
    }),
);

it.effect.each(["expiry", "commit expiry", "cache hit", "commit cache hit", "refresh"] as const)(
  "keeps a loaded diff's original membership scope through an in-flight %s",
  (boundary) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let diffReads = 0;
      const service = yield* makeService({
        projects: [
          project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
        ],
        providers: [
          fakePullRequestProvider(SourceControlProviderKind.make("github"), {
            getDiff: () =>
              Effect.gen(function* () {
                if (++diffReads !== 1) return { patch: "", truncated: false, nextCursor: null };
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(release);
                return {
                  patch: `diff --git a/private.ts b/private.ts\n--- a/private.ts\n+++ b/private.ts\n+${"x".repeat(300_000)}\n`,
                  truncated: false,
                  nextCursor: null,
                };
              }),
            getDiffFileContents: () => Effect.succeed({ oldContents: "old", newContents: "new" }),
          }),
        ],
      });
      const ref = {
        projectId: "p1" as ProjectId,
        repository: "acme/web",
        number: 1,
        ...(boundary.includes("commit") ? { commit: "a".repeat(40) } : {}),
      };
      const loading = yield* Effect.forkChild(service.diff(ref));
      yield* Deferred.await(started);
      if (boundary === "expiry") yield* TestClock.adjust("61 seconds");
      else if (boundary === "commit expiry") yield* TestClock.adjust("11 minutes");
      else if (boundary.includes("cache hit")) yield* TestClock.adjust("30 seconds");
      else yield* service.invalidate({ reference: ref });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(loading);
      if (boundary.includes("cache hit")) {
        yield* service.diff(ref);
        yield* service.diff(ref);
        yield* TestClock.adjust(boundary.includes("commit") ? "9 minutes" : "29 seconds");
        assert.deepStrictEqual(
          yield* service.diffFileContents({
            ...ref,
            changeType: "change",
            oldPath: "private.ts",
            newPath: "private.ts",
          }),
          { oldContents: "old", newContents: "new" },
        );
        assert.strictEqual(diffReads, 1);
        yield* TestClock.adjust(boundary.includes("commit") ? "1 minute" : "2 seconds");
      }
      const error = yield* service
        .diffFileContents({
          ...ref,
          changeType: "change",
          oldPath: "private.ts",
          newPath: "private.ts",
        })
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "PullRequestOperationError");
      assert.strictEqual(error.reason, "not-found");
      assert.strictEqual(diffReads, 2);
    }),
);
