import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { SourceControlProviderKind, type PullRequestSummary } from "@exodus/contracts/workspace";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import * as AuthorizationFixture from "../../../../access/session/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../../../src/access/disclosure/SourceAuthorization.ts";
import {
  pullRequestReadFilterKey,
  pullRequestReadScopeKey,
  pullRequestSharedReadKey,
} from "../../../../../src/workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import {
  addBoundedSet,
  makePullRequestSharedReadCache,
  setBoundedMap,
} from "../../../../../src/workspace/source-control/pull-request/observation/PullRequestSharedReadCache.ts";
import { authorizePullRequestWake } from "../../../../../src/legacy-ade/pull-request-watch/PullRequestWakeAuthorization.ts";

const NOW = "2026-11-26T00:00:00.000Z";

function makeSummary(number: number, title: string): PullRequestSummary {
  return {
    provider: SourceControlProviderKind.make("github"),
    projectId: ProjectId.make("proj-1"),
    repository: "owner/repo",
    number,
    url: `https://github.com/owner/repo/pull/${number}`,
    title,
    state: "open",
    isDraft: false,
    headBranch: `feat-${number}`,
    baseBranch: "main",
    headSha: `sha-${number}`,
    updatedAt: NOW,
    closedAt: null,
    mergedAt: null,
    mergeability: "mergeable",
    checksState: "pending",
  };
}

describe("PullRequestSharedObservation", () => {
  it("normalizes canonical shared-read keys while isolating credentials, accounts, projects, and filters", () => {
    const scopeA = pullRequestSharedReadKey({
      target: { host: "GitHub.com", repository: "owner/repo.git", number: 42 },
      scope: { credentialFingerprint: "cred-alpha", projectId: ProjectId.make("proj-1") },
      filter: { operation: "summary", labels: ["CI", "bug", "ci"], extra: { b: 2, a: 1 } },
    });
    const scopeANormalized = pullRequestSharedReadKey({
      target: { host: "github.com", repository: "owner/repo", number: 42 },
      scope: { credentialFingerprint: "cred-alpha", projectId: ProjectId.make("proj-1") },
      filter: { operation: "summary", labels: ["bug", "ci"], extra: { a: 1, b: 2 } },
    });
    assert.strictEqual(scopeA.key, scopeANormalized.key);

    const differentCred = pullRequestSharedReadKey({
      target: { host: "github.com", repository: "owner/repo", number: 42 },
      scope: { credentialFingerprint: "cred-beta", projectId: ProjectId.make("proj-1") },
      filter: { operation: "summary", labels: ["bug", "ci"], extra: { a: 1, b: 2 } },
    });
    const differentCustomScope = pullRequestSharedReadKey({
      target: { host: "github.com", repository: "owner/repo", number: 42 },
      scope: {
        credentialFingerprint: "cred-alpha",
        credentialOrProjectScope: "bot-scope-b",
        projectId: ProjectId.make("proj-1"),
      },
      filter: { operation: "summary", labels: ["bug", "ci"], extra: { a: 1, b: 2 } },
    });
    const differentProject = pullRequestSharedReadKey({
      target: { host: "github.com", repository: "owner/repo", number: 42 },
      scope: { projectId: ProjectId.make("proj-2") },
      filter: { operation: "summary" },
    });
    const differentFilter = pullRequestSharedReadKey({
      target: { host: "github.com", repository: "owner/repo", number: 42 },
      scope: { credentialFingerprint: "cred-alpha", projectId: ProjectId.make("proj-1") },
      filter: { operation: "summary", state: "open", labels: ["bug", "ci"] },
    });
    const differentScopeOnly = pullRequestReadScopeKey({ credentialOrProjectScope: "scope-x" });
    const otherScopeOnly = pullRequestReadScopeKey({ credentialOrProjectScope: "scope-y" });

    assert.notStrictEqual(scopeA.key, differentCred.key);
    assert.notStrictEqual(scopeA.key, differentCustomScope.key);
    assert.notStrictEqual(scopeA.key, differentProject.key);
    assert.notStrictEqual(scopeA.key, differentFilter.key);
    assert.notStrictEqual(differentScopeOnly, otherScopeOnly);
    assert.notStrictEqual(
      pullRequestReadFilterKey({ operation: "stack", includeDetails: true }),
      pullRequestReadFilterKey({ operation: "stack", includeDetails: false }),
    );
  });

  it.effect(
    "coalesces concurrent and TTL-fresh shared reads while never sharing across credentials or filters",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const cache = makePullRequestSharedReadCache({ capacity: 4, ttlMs: 30_000 });
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const calls: Array<string> = [];

        const keyCredA = pullRequestSharedReadKey({
          target: { host: "github.com", repository: "owner/repo", number: 12 },
          scope: { credentialOrProjectScope: "cred-a" },
          filter: { operation: "summary" },
        });
        const keyCredB = pullRequestSharedReadKey({
          target: { host: "github.com", repository: "owner/repo", number: 12 },
          scope: { credentialOrProjectScope: "cred-b" },
          filter: { operation: "summary" },
        });
        const keyFilterClosed = pullRequestSharedReadKey({
          target: { host: "github.com", repository: "owner/repo", number: 12 },
          scope: { credentialOrProjectScope: "cred-a" },
          filter: { operation: "summary", state: "closed" },
        });

        const fiber1 = yield* cache
          .getOrFetch(
            keyCredA,
            Effect.gen(function* () {
              calls.push("cred-a");
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return makeSummary(12, "Cred A PR");
            }),
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);

        // Coalescing consumer in identical (target, credentialOrProjectScope, filter) joins in-flight read.
        const fiber2 = yield* cache
          .getOrFetch(
            keyCredA,
            Effect.sync(() => {
              calls.push("cred-a-should-not-run");
              return makeSummary(12, "Duplicate");
            }),
          )
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;

        // Consumers under another credential or another filter must perform isolated reads.
        const credBResult = yield* cache.getOrFetch(
          keyCredB,
          Effect.sync(() => {
            calls.push("cred-b");
            return makeSummary(12, "Cred B PR");
          }),
        );
        const filterResult = yield* cache.getOrFetch(
          keyFilterClosed,
          Effect.sync(() => {
            calls.push("filter-closed");
            return makeSummary(12, "Filtered PR");
          }),
        );

        yield* Deferred.succeed(release, undefined);
        const [r1, r2] = yield* Effect.all([Fiber.join(fiber1), Fiber.join(fiber2)]);
        assert.strictEqual(r1.title, "Cred A PR");
        assert.strictEqual(r2.title, "Cred A PR");
        assert.strictEqual(credBResult.title, "Cred B PR");
        assert.strictEqual(filterResult.title, "Filtered PR");
        assert.deepStrictEqual(calls, ["cred-a", "cred-b", "filter-closed"]);

        // Within TTL window, another consumer in cred-a hits the cache without a host call.
        yield* TestClock.adjust("15 seconds");
        const cachedR3 = yield* cache.getOrFetch(
          keyCredA,
          Effect.sync(() => {
            calls.push("cred-a-cached-should-not-run");
            return makeSummary(12, "Stale check");
          }),
        );
        assert.strictEqual(cachedR3.title, "Cred A PR");
        assert.strictEqual(calls.length, 3);

        // After TTL expires, cred-a performs a fresh host read.
        yield* TestClock.adjust("20 seconds");
        const refreshed = yield* cache.getOrFetch(
          keyCredA,
          Effect.sync(() => {
            calls.push("cred-a-refreshed");
            return makeSummary(12, "Refreshed PR");
          }),
        );
        assert.strictEqual(refreshed.title, "Refreshed PR");
        assert.strictEqual(calls.length, 4);
        const stats = yield* cache.stats();
        assert.strictEqual(stats.coalesced, 1);
        assert.strictEqual(stats.hits, 1);
        assert.strictEqual(stats.expirations, 1);
      }),
  );

  it.effect("evicts least-recently-used entries when exceeding bounded cache capacity", () =>
    Effect.gen(function* () {
      const cache = makePullRequestSharedReadCache({ capacity: 2, ttlMs: 60_000 });
      const keyFor = (number: number) =>
        pullRequestSharedReadKey({
          target: { host: "github.com", repository: "owner/repo", number },
          scope: { projectId: ProjectId.make("proj-bound") },
          filter: { operation: "summary" },
        });
      let reads = 0;
      const readPr = (number: number) =>
        cache.getOrFetch(
          keyFor(number),
          Effect.sync(() => {
            reads += 1;
            return makeSummary(number, `PR ${number}`);
          }),
        );

      yield* readPr(1);
      yield* readPr(2);
      yield* readPr(1); // Refresh LRU recency on #1.
      yield* readPr(3); // Must evict #2, keeping #1 and #3.

      assert.strictEqual(reads, 3);
      assert.isDefined(yield* cache.peek(keyFor(1)));
      assert.isUndefined(yield* cache.peek(keyFor(2)));
      assert.isDefined(yield* cache.peek(keyFor(3)));
      const stats = yield* cache.stats();
      assert.strictEqual(stats.size, 2);
      assert.strictEqual(stats.evictions, 1);

      const boundedMap = new Map<string, number>();
      for (let i = 0; i < 5; i++) setBoundedMap(boundedMap, `k-${i}`, i, 3);
      assert.deepStrictEqual([...boundedMap.keys()], ["k-2", "k-3", "k-4"]);

      const boundedSet = new Set<string>();
      for (let i = 0; i < 5; i++) addBoundedSet(boundedSet, `s-${i}`, 3);
      assert.deepStrictEqual([...boundedSet.values()], ["s-2", "s-3", "s-4"]);
    }),
  );

  it.effect(
    "verifies live Exodus binding, Bot lifecycle, and project grant via real SourceAuthorization and SQLite",
    () =>
      Effect.gen(function* () {
        const authorization = yield* SourceAuthorization.SourceAuthorization;
        const sql = yield* SqlClient.SqlClient;
        yield* AuthorizationFixture.seedMainBot();
        yield* AuthorizationFixture.grantProject("req-obs-grant-1", {
          botId: AuthorizationFixture.botId,
          projectId: AuthorizationFixture.projectA,
        });

        // 1. Authorized live Exodus-bound thread + active Bot + active grant -> allowed.
        const allowedLive = yield* authorizePullRequestWake({
          threadId: AuthorizationFixture.threadId,
          projectId: AuthorizationFixture.projectA,
          authorization,
          sql,
        });
        assert.deepStrictEqual(allowedLive, { allowed: true, subject: "exodus" });

        // 2. Native thread without Exodus binding -> allowed.
        const allowedNative = yield* authorizePullRequestWake({
          threadId: ThreadId.make("thread:native-unbound"),
          projectId: AuthorizationFixture.projectA,
          authorization,
          sql,
        });
        assert.deepStrictEqual(allowedNative, { allowed: true, subject: "native" });

        // 3. Revoke project grant -> denied before wake.
        yield* AuthorizationFixture.revokeProject("req-obs-revoke-1", {
          botId: AuthorizationFixture.botId,
          projectId: AuthorizationFixture.projectA,
          expectedVersion: 1,
        });
        const afterRevoke = yield* authorizePullRequestWake({
          threadId: AuthorizationFixture.threadId,
          projectId: AuthorizationFixture.projectA,
          authorization,
          sql,
        });
        assert.strictEqual(afterRevoke.allowed, false);

        // 4. Restore grant, then invalidate execution binding -> denied.
        yield* AuthorizationFixture.grantProject("req-obs-grant-2", {
          botId: AuthorizationFixture.botId,
          projectId: AuthorizationFixture.projectA,
          expectedVersion: 2,
        });
        yield* sql`
        UPDATE exodus_execution_bindings
        SET status = 'invalidated', invalidation_reason = 'test_invalidation'
        WHERE thread_id = ${AuthorizationFixture.threadId}
      `;
        const afterInvalidate = yield* authorizePullRequestWake({
          threadId: AuthorizationFixture.threadId,
          projectId: AuthorizationFixture.projectA,
          authorization,
          sql,
        });
        assert.deepStrictEqual(afterInvalidate, { allowed: false, reason: "binding_invalidated" });

        // 5. Restore binding validity, then archive Bot -> denied.
        yield* sql`
        UPDATE exodus_execution_bindings
        SET status = 'valid', invalidation_reason = NULL
        WHERE thread_id = ${AuthorizationFixture.threadId}
      `;
        yield* sql`
        UPDATE exodus_bots
        SET lifecycle = 'archived'
        WHERE bot_id = ${AuthorizationFixture.botId}
      `;
        const afterArchive = yield* authorizePullRequestWake({
          threadId: AuthorizationFixture.threadId,
          projectId: AuthorizationFixture.projectA,
          authorization,
          sql,
        });
        assert.deepStrictEqual(afterArchive, { allowed: false, reason: "bot_not_active" });
      }).pipe(Effect.provide(AuthorizationFixture.layer)),
  );
});
