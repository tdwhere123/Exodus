import { assert, it } from "@effect/vitest";
import { SourceControlProviderKind } from "@exodus/contracts/workspace";
import { ObservationInstant } from "@exodus/contracts/observation";
import { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import {
  ObservationCollectBudget,
  ObservationFactBatch,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  ObservationCursor,
  ObservationSourceKind,
} from "@exodus/observation-core/source";
import { PullRequestProviderError } from "@exodus/source-control-core/server/PullRequestProvider";
import { SourceControlRateLimitPausedError } from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  PullRequestObservationReadError,
  type PullRequestObservationReadPort,
  type PullRequestReadTarget,
  type PullRequestSnapshotReadResult,
  makePullRequestCollectorDriver,
} from "../src/collector.ts";
import { normalizePullRequestFilter } from "../src/definition.ts";
import {
  type PullRequestObservedSnapshot,
  summarizePullRequestChecks,
  summarizePullRequestRemarks,
} from "../src/snapshot.ts";

const T0 = ObservationInstant.make("2026-11-26T00:00:00.000Z");
const T1 = ObservationInstant.make("2026-11-26T00:05:00.000Z");
const T2 = ObservationInstant.make("2026-11-26T00:10:00.000Z");

const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeBudget = Schema.decodeUnknownSync(ObservationCollectBudget, {
  onExcessProperty: "error",
});
const decodeCursor = Schema.decodeUnknownSync(ObservationCursor, {
  onExcessProperty: "error",
});
const decodeBatch = Schema.decodeUnknownSync(ObservationFactBatch, {
  onExcessProperty: "error",
});

const SUB_ID = ObservationSubscriptionId.make("sub-pr-42");

const subscription = decodeSubscription({
  hostScope: {
    owner: { kind: "project", projectId: "proj-1" },
    credentialScopeKey: "github:github.com:user-a",
    projectId: "proj-1",
    exclusiveBotId: null,
  },
  subscriptionId: SUB_ID,
  sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
  trustTier: "external_untrusted",
  configVersion: 1,
  config: {
    host: "github.com",
    repository: "acme/exodus",
    number: 42,
    watchFilter: { viewerLogin: "exodus-bot" },
  },
  normalizedTarget: "pr:github.com/acme/exodus#42",
  normalizedFilter: normalizePullRequestFilter({ watchFilter: { viewerLogin: "exodus-bot" } }),
  audience: { kind: "project", projectId: "proj-1" },
  cursor: null,
  version: 1,
});

const budget = decodeBudget({ maxFacts: 10, timeoutMs: 5_000 });

function makeSnapshot(
  overrides: Partial<PullRequestObservedSnapshot> = {},
): PullRequestObservedSnapshot {
  return {
    provider: SourceControlProviderKind.make("github"),
    host: "github.com",
    repository: "acme/exodus",
    number: 42,
    url: "https://github.com/acme/exodus/pull/42",
    title: "Watch PR",
    state: "open",
    isDraft: false,
    headBranch: "feat/watch",
    baseBranch: "main",
    headSha: "1111111111111111111111111111111111111111",
    authorLogin: "alice",
    checks: summarizePullRequestChecks([
      { name: "unit", status: "pending", description: null, url: null, required: true },
    ]),
    reviewDecision: "review-required",
    mergeability: "mergeable",
    rebaseRequired: false,
    remarks: summarizePullRequestRemarks({ complete: true, remarks: [] }),
    updatedAt: T0,
    mergedAt: null,
    closedAt: null,
    ...overrides,
  };
}

it("keeps PullRequestObservationReadPort strictly read-only with zero write methods", () => {
  const readPort: PullRequestObservationReadPort = {
    readPullRequestSnapshot: () =>
      Effect.succeed({
        snapshots: [makeSnapshot()],
        coverageMode: "full_catchup",
        cursorToken: "etag-1",
      }),
  };

  const keys = Object.keys(readPort);
  assert.deepEqual(keys, ["readPullRequestSnapshot"]);
  for (const forbidden of [
    "comment",
    "submitReview",
    "runAction",
    "merge",
    "close",
    "approve",
    "setLabels",
    "replyToThread",
  ]) {
    assert.isFalse(forbidden in readPort);
  }
});

it.effect(
  "performs first-baseline capture, incremental diffing, unchanged polls, and round-trips through ObservationFactBatch",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T0)));
      const seenCursors: Array<string | null> = [];
      const seenTargets: Array<PullRequestReadTarget> = [];
      let step = 0;

      const readPort: PullRequestObservationReadPort = {
        readPullRequestSnapshot: (target, cursor) => {
          seenTargets.push(target);
          seenCursors.push(cursor?.cursorToken ?? null);
          step += 1;
          if (step <= 2) {
            return Effect.succeed({
              snapshots: [makeSnapshot()],
              coverageMode: "full_catchup",
              cursorToken: `etag-${step}`,
            });
          }
          return Effect.succeed({
            snapshots: [
              makeSnapshot({
                updatedAt: T2,
                checks: summarizePullRequestChecks([
                  {
                    name: "unit",
                    status: "failure",
                    description: "failed",
                    url: null,
                    required: true,
                  },
                ]),
                remarks: summarizePullRequestRemarks({
                  complete: true,
                  remarks: [
                    {
                      id: "c1",
                      kind: "issue-comment",
                      author: { login: "reviewer", name: null, avatarUrl: null },
                      body: "Please check logs",
                      createdAt: T2,
                      url: null,
                      path: null,
                      reviewState: null,
                    },
                  ],
                }),
              }),
            ],
            coverageMode: "full_catchup",
            cursorToken: "etag-3",
          });
        },
      };

      const driver = makePullRequestCollectorDriver(readPort);

      const batch1 = decodeBatch(yield* driver.collect(subscription, null, budget));
      assert.strictEqual(batch1.facts.length, 0);
      assert.strictEqual(batch1.nextCursor.version, 1);
      assert.strictEqual(batch1.nextCursor.coverageMode, "full_catchup");
      assert.isUndefined(batch1.historyGap);
      assert.strictEqual(batch1.baselineSnapshot?.entities.length, 1);
      assert.strictEqual(seenTargets[0]?.number, 42);

      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T1)));
      const batch2 = decodeBatch(yield* driver.collect(subscription, batch1.nextCursor, budget));
      assert.strictEqual(batch2.facts.length, 0);
      assert.strictEqual(batch2.nextCursor.version, 2);
      assert.strictEqual(seenCursors[1], "etag-1");

      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T2)));
      const batch3 = decodeBatch(yield* driver.collect(subscription, batch2.nextCursor, budget));
      assert.strictEqual(batch3.facts.length, 2);
      assert.strictEqual(batch3.nextCursor.version, 3);
      assert.strictEqual(batch3.facts[0]?.correlationHints?.[0]?.authorizing, false);
      assert.strictEqual(seenCursors[2], "etag-2");

      // The same provider changes after a subscription reset establish a fresh baseline.
      const reset = { ...batch2.nextCursor, cursorToken: null };
      const rebuilt = yield* driver.collect(subscription, reset, budget);
      assert.isEmpty(rebuilt.facts);
      assert.strictEqual(rebuilt.baselineSnapshot?.entities.length, 1);
      assert.strictEqual(rebuilt.nextCursor.version, 3);
    }),
);

it.effect(
  "records explicit historyGap on unreadable cursor, truncated read, budget cap, and preserves prior gaps",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T1)));
      let mode: "clean" | "truncated" | "multi-change" = "clean";

      const readPort: PullRequestObservationReadPort = {
        readPullRequestSnapshot: () => {
          if (mode === "truncated") {
            return Effect.succeed({
              snapshots: [makeSnapshot({ updatedAt: T1 })],
              coverageMode: "full_catchup",
              cursorToken: "etag-t",
              truncated: true,
              truncationReason: "Host page limit reached",
            } satisfies PullRequestSnapshotReadResult);
          }
          if (mode === "multi-change") {
            return Effect.succeed({
              snapshots: [
                makeSnapshot({
                  updatedAt: T2,
                  state: "merged",
                  mergedAt: T2,
                  mergeability: "conflicting",
                  checks: summarizePullRequestChecks([
                    { name: "unit", status: "failure", description: "err", url: null },
                  ]),
                }),
              ],
              coverageMode: "full_catchup",
              cursorToken: "etag-m",
            });
          }
          return Effect.succeed({
            snapshots: [makeSnapshot({ updatedAt: T1 })],
            coverageMode: "full_catchup",
            cursorToken: "etag-clean",
          });
        },
      };

      const driver = makePullRequestCollectorDriver(readPort);

      const legacyCursor = decodeCursor({
        subscriptionId: SUB_ID,
        cursorToken: "legacy-opaque-cursor",
        coverageMode: "full_catchup",
        coveredFromAt: T0,
        coveredThroughAt: T0,
        historyGap: null,
        syncedAt: T0,
        version: 1,
      });
      const reseeded = decodeBatch(yield* driver.collect(subscription, legacyCursor, budget));
      assert.strictEqual(reseeded.facts.length, 0);
      assert.strictEqual(reseeded.nextCursor.coverageMode, "latest_snapshot");
      assert.isDefined(reseeded.historyGap);
      assert.isNotNull(reseeded.nextCursor.historyGap);
      assert.isNotNull(reseeded.coverageInterval.historyGap);

      const cleanFollowup = decodeBatch(
        yield* driver.collect(subscription, reseeded.nextCursor, budget),
      );
      assert.isUndefined(cleanFollowup.historyGap);
      assert.isNull(cleanFollowup.coverageInterval.historyGap);
      assert.isNotNull(cleanFollowup.nextCursor.historyGap);

      mode = "truncated";
      const truncatedBatch = decodeBatch(
        yield* driver.collect(subscription, cleanFollowup.nextCursor, budget),
      );
      assert.strictEqual(truncatedBatch.historyGap?.reason, "Host page limit reached");

      mode = "multi-change";
      const cappedBudget = decodeBudget({ maxFacts: 1, timeoutMs: 5_000 });
      const cappedBatch = decodeBatch(
        yield* driver.collect(subscription, truncatedBatch.nextCursor, cappedBudget),
      );
      assert.strictEqual(cappedBatch.facts.length, 1);
      assert.include(cappedBatch.historyGap?.reason ?? "", "maxFacts");
    }),
);

it.effect("marks cursor baseline overflow as a historyGap and re-seeds safely on next poll", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T1)));
    const largeSnapshotSet = Array.from({ length: 12 }, (_, idx) =>
      makeSnapshot({
        number: idx + 1,
        url: `https://github.com/acme/exodus/pull/${idx + 1}`,
        title: `Large pull request baseline entry number ${idx + 1} with long title padding`,
        updatedAt: T1,
      }),
    );

    const driver = makePullRequestCollectorDriver({
      readPullRequestSnapshot: () =>
        Effect.succeed({
          snapshots: largeSnapshotSet,
          coverageMode: "full_catchup",
          cursorToken: "etag-many",
        }),
    });

    const first = decodeBatch(yield* driver.collect(subscription, null, budget));
    assert.strictEqual(first.facts.length, 0);
    assert.strictEqual(first.nextCursor.coverageMode, "latest_snapshot");
    assert.include(first.historyGap?.reason ?? "", "cursor checkpoint capacity");

    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T2)));
    const followup = decodeBatch(yield* driver.collect(subscription, first.nextCursor, budget));
    assert.strictEqual(followup.facts.length, 0);
    assert.include(followup.historyGap?.reason ?? "", "exceeded cursor storage bounds");
  }),
);

it.effect("maps read, provider, rate-limit, and config errors to ObservationCollectorError", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(1_000_000);
    let nextFailure:
      | PullRequestObservationReadError
      | PullRequestProviderError
      | SourceControlRateLimitPausedError = new PullRequestObservationReadError({
      reason: "rate_limited",
      detail: "Secondary limit hit",
      retryAfterMs: 30_000,
    });

    const driver = makePullRequestCollectorDriver({
      readPullRequestSnapshot: () => Effect.fail(nextFailure),
    });

    const err1 = yield* Effect.flip(driver.collect(subscription, null, budget));
    assert.strictEqual(err1._tag, "rate_limited");
    if (err1._tag === "rate_limited") assert.strictEqual(err1.retryAfterMs, 30_000);

    nextFailure = new SourceControlRateLimitPausedError({
      provider: SourceControlProviderKind.make("github"),
      host: "github.com",
      retryAt: 1_045_000,
    });
    const err2 = yield* Effect.flip(driver.collect(subscription, null, budget));
    assert.strictEqual(err2._tag, "rate_limited");
    if (err2._tag === "rate_limited") assert.strictEqual(err2.retryAfterMs, 45_000);

    nextFailure = new PullRequestProviderError({
      provider: SourceControlProviderKind.make("github"),
      operation: "getChangeRequest",
      reason: "unauthenticated",
      detail: "Token expired",
    });
    const err3 = yield* Effect.flip(driver.collect(subscription, null, budget));
    assert.strictEqual(err3._tag, "auth_failed");

    nextFailure = new PullRequestProviderError({
      provider: SourceControlProviderKind.make("github"),
      operation: "getChangeRequest",
      reason: "failed",
      detail: "502 Bad Gateway",
    });
    const err4 = yield* Effect.flip(driver.collect(subscription, null, budget));
    assert.strictEqual(err4._tag, "transient_unavailable");

    nextFailure = new PullRequestObservationReadError({
      reason: "invalid_target",
      detail: "Bad repository slug",
      field: "repository",
    });
    const err5 = yield* Effect.flip(driver.collect(subscription, null, budget));
    assert.strictEqual(err5._tag, "invalid_config");

    const wrongSourceSub = decodeSubscription({
      ...subscription,
      sourceKind: ObservationSourceKind.make("vendor.other"),
    });
    const err6 = yield* Effect.flip(driver.collect(wrongSourceSub, null, budget));
    assert.strictEqual(err6._tag, "unsupported_source_kind");

    const mismatchedCursor = decodeCursor({
      subscriptionId: ObservationSubscriptionId.make("sub-other"),
      cursorToken: null,
      coverageMode: "full_catchup",
      coveredFromAt: T0,
      coveredThroughAt: T0,
      historyGap: null,
      syncedAt: T0,
      version: 1,
    });
    const err7 = yield* Effect.flip(driver.collect(subscription, mismatchedCursor, budget));
    assert.strictEqual(err7._tag, "invalid_config");
  }),
);

it.effect(
  "recovers overflowed PR baselines via readPersistedBaselines and emits subsequent transition facts",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T1)));
      const initialSet = Array.from({ length: 12 }, (_, idx) =>
        makeSnapshot({
          number: idx + 1,
          url: `https://github.com/acme/exodus/pull/${idx + 1}`,
          title: `Overflow baseline PR #${idx + 1} with long title to exceed inline cursor limit`,
          updatedAt: T1,
        }),
      );
      let persisted: ReadonlyArray<PullRequestObservedSnapshot> | null = null;
      let currentSet = initialSet;

      const driver = makePullRequestCollectorDriver({
        readPullRequestSnapshot: () =>
          Effect.succeed({
            snapshots: currentSet,
            coverageMode: "full_catchup",
            cursorToken: "etag-overflow",
          }),
        readPersistedBaselines: () => Effect.succeed(persisted),
      });

      const first = decodeBatch(yield* driver.collect(subscription, null, budget));
      assert.strictEqual(first.facts.length, 0);
      assert.isUndefined(first.historyGap);
      assert.strictEqual(first.nextCursor.coverageMode, "full_catchup");
      assert.include(first.nextCursor.cursorToken ?? "", '"baselineOverflow":true');

      persisted =
        first.baselineSnapshot?.entities.map(
          (entity) => entity.state as PullRequestObservedSnapshot,
        ) ?? null;

      currentSet = initialSet.map((snap) =>
        snap.number === 7
          ? makeSnapshot({
              ...snap,
              updatedAt: T2,
              state: "merged",
              mergedAt: T2,
            })
          : snap,
      );
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T2)));
      const recovered = decodeBatch(yield* driver.collect(subscription, first.nextCursor, budget));
      assert.strictEqual(recovered.facts.length, 1);
      assert.include(recovered.facts[0]!.dedupeKey, "#7:pull_request_merged:");
      assert.isUndefined(recovered.historyGap);

      // When persisted baselines are unavailable, overflow stays unverified and records a gap.
      persisted = null;
      const unrecoverable = decodeBatch(
        yield* driver.collect(subscription, recovered.nextCursor, budget),
      );
      assert.strictEqual(unrecoverable.facts.length, 0);
      assert.include(unrecoverable.historyGap?.reason ?? "", "exceeded cursor storage bounds");
    }),
);

it.effect(
  "retains prior baselines for PRs deferred past maxFacts so transitions emit on the next unchanged poll",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T0)));
      const pr1 = makeSnapshot({
        number: 1,
        url: "https://github.com/acme/exodus/pull/1",
        updatedAt: T0,
      });
      const pr2 = makeSnapshot({
        number: 2,
        url: "https://github.com/acme/exodus/pull/2",
        updatedAt: T0,
      });
      let snapshots = [pr1, pr2];

      const driver = makePullRequestCollectorDriver({
        readPullRequestSnapshot: () =>
          Effect.succeed({
            snapshots,
            coverageMode: "full_catchup",
            cursorToken: "etag-pr-budget",
          }),
      });

      const poll1 = decodeBatch(yield* driver.collect(subscription, null, budget));
      assert.strictEqual(poll1.facts.length, 0);

      // Both PR #1 (1 fact) and PR #2 (2 facts) change under maxFacts = 2.
      snapshots = [
        makeSnapshot({ ...pr1, state: "merged", mergedAt: T1, updatedAt: T1 }),
        makeSnapshot({
          ...pr2,
          state: "merged",
          mergedAt: T1,
          mergeability: "conflicting",
          updatedAt: T1,
        }),
      ];
      const tightBudget = decodeBudget({ maxFacts: 2, timeoutMs: 5_000 });
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T1)));
      const poll2 = decodeBatch(yield* driver.collect(subscription, poll1.nextCursor, tightBudget));
      assert.strictEqual(poll2.facts.length, 1);
      assert.include(poll2.facts[0]!.dedupeKey, "#1:pull_request_merged:");
      assert.include(poll2.historyGap?.reason ?? "", "maxFacts");

      // Poll 3 with unchanged snapshots must deliver both deferred transitions for PR #2.
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(T2)));
      const poll3 = decodeBatch(yield* driver.collect(subscription, poll2.nextCursor, tightBudget));
      assert.strictEqual(poll3.facts.length, 2);
      assert.isTrue(poll3.facts.every((fact) => fact.dedupeKey.includes("#2:")));
      assert.isUndefined(poll3.historyGap);
    }),
);
