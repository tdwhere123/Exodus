import { assert, describe, it } from "@effect/vitest";
import { IssueTrackerKind } from "@exodus/contracts/workspace";
import {
  EntityVersion,
  ObservationEventId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  ObservationCollectBudget,
  ObservationFactBatch,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import { ObservationTruthQuery, ObservationTruthSnapshot } from "@exodus/observation-core/feed";
import { ObservationCommitReceipt, ObservationFactSink } from "@exodus/observation-core/sink";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  ObservationCursor,
  ObservationSourceKind,
} from "@exodus/observation-core/source";
import { IssueTrackerError } from "@exodus/source-control-core/server/IssueTracker";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  IssueObservationReadPortError,
  makeIssueCollectorDriver,
  type IssueObservationReadError,
  type IssueObservationReadPort,
  type IssueObservationReadResult,
} from "../src/collector.ts";
import { normalizeIssueFilterDigest } from "../src/definition.ts";
import { decodeIssueObservedSnapshot } from "../src/snapshot.ts";

const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeBudget = Schema.decodeUnknownSync(ObservationCollectBudget, {
  onExcessProperty: "error",
});
const decodeFactBatch = Schema.decodeUnknownSync(ObservationFactBatch, {
  onExcessProperty: "error",
});
const decodeCommitReceipt = Schema.decodeUnknownSync(ObservationCommitReceipt, {
  onExcessProperty: "error",
});
const decodeCursor = Schema.decodeUnknownSync(ObservationCursor, {
  onExcessProperty: "error",
});
const decodeTruthSnapshot = Schema.decodeUnknownSync(ObservationTruthSnapshot, {
  onExcessProperty: "error",
});

const EPOCH_T1 = 1_795_737_600_000;
const EPOCH_T2 = 1_795_737_900_000;
const EPOCH_T3 = 1_795_738_200_000;
const EPOCH_T4 = 1_795_738_500_000;

const T0 = ObservationInstant.make("2026-11-26T23:55:00.000Z");
const T1 = ObservationInstant.make("2026-11-27T00:00:00.000Z");
const T2 = ObservationInstant.make("2026-11-27T00:05:00.000Z");
const T3 = ObservationInstant.make("2026-11-27T00:10:00.000Z");

const githubTracker = IssueTrackerKind.make("github");

function makeSubscription(
  overrides?: Partial<{
    readonly sourceKind: ObservationSourceKind;
    readonly trustTier: "external_untrusted" | "host_local";
    readonly configVersion: number;
    readonly config: Record<string, Schema.Json>;
  }>,
): ScopedObservationSubscription {
  const defaultConfig = {
    tracker: "github",
    host: "github.com",
    scope: "acme/exodus",
    filters: { state: "all", labels: ["bug"] },
    pollIntervalSeconds: 300,
  } as const;
  return decodeSubscription({
    hostScope: {
      owner: { kind: "project", projectId: "proj-issues" },
      credentialScopeKey: "github:github.com:user-a",
      projectId: "proj-issues",
      exclusiveBotId: null,
    },
    subscriptionId: "sub-issue-collector",
    sourceKind: overrides?.sourceKind ?? BUILTIN_OBSERVATION_SOURCE_KINDS.issue,
    trustTier: overrides?.trustTier ?? "external_untrusted",
    configVersion: overrides?.configVersion ?? 1,
    config: (overrides?.config ?? defaultConfig) as Record<string, Schema.Json>,
    normalizedTarget: "issue:github:github.com:acme/exodus",
    normalizedFilter: normalizeIssueFilterDigest({
      tracker: githubTracker,
      host: "github.com",
      scope: "acme/exodus",
      filters: { state: "all", labels: ["bug"] },
      pollIntervalSeconds: 300,
    }),
    audience: { kind: "project", projectId: "proj-issues" },
    cursor: null,
    version: 1,
  });
}

const issue42Initial = decodeIssueObservedSnapshot({
  issueKey: "42",
  displayKey: "#42",
  title: "Collect issue transitions",
  state: "Open",
  stateCategory: "open",
  labels: ["bug"],
  assignees: ["alice"],
  commentCount: 1,
  latestCommentId: "c1",
  latestCommentFingerprint: "sha256:c1",
  updatedAt: T0,
});

describe("makeIssueCollectorDriver", () => {
  it("exposes a strictly read-only IssueObservationReadPort with zero write methods", () => {
    const readPort: IssueObservationReadPort = {
      readIssueSnapshot: () =>
        Effect.succeed({
          snapshots: [issue42Initial],
          coverageMode: "latest_snapshot",
        }),
    };
    const keys = Object.keys(readPort);
    assert.deepEqual(keys, ["readIssueSnapshot"]);
    for (const forbidden of ["create", "comment", "update", "setState", "setReaction", "close"]) {
      assert.isFalse(forbidden in readPort);
    }
  });

  it.effect(
    "handles initial baseline, incremental diffs, unchanged polls, new discoveries, and sink commits",
    () =>
      Effect.gen(function* () {
        let currentResult: IssueObservationReadResult = {
          snapshots: [issue42Initial],
          coverageMode: "latest_snapshot",
          nextCursorToken: "tracker-tok-1",
        };
        const seenCursors: Array<string | null> = [];
        const readPort: IssueObservationReadPort = {
          readIssueSnapshot: (_target, cursor) => {
            seenCursors.push(cursor?.cursorToken ?? null);
            return Effect.succeed(currentResult);
          },
        };
        const driver = makeIssueCollectorDriver(readPort);
        const subscription = makeSubscription();
        const budget = decodeBudget({ maxFacts: 20, timeoutMs: 5_000 });

        yield* TestClock.setTime(EPOCH_T1);
        const batch1 = decodeFactBatch(yield* driver.collect(subscription, null, budget));
        assert.deepEqual(batch1.facts, []);
        assert.strictEqual(batch1.nextCursor.version, 1);
        assert.strictEqual(batch1.baselineSnapshot?.entities.length, 1);
        assert.deepEqual(seenCursors, [null]);

        currentResult = {
          snapshots: [
            {
              ...issue42Initial,
              state: "Closed",
              stateCategory: "closed",
              closeReason: "completed",
              labels: ["bug", "verified"],
              updatedAt: T2,
            },
          ],
          coverageMode: "full_catchup",
          nextCursorToken: "tracker-tok-2",
        };
        yield* TestClock.setTime(EPOCH_T2);
        const batch2 = decodeFactBatch(
          yield* driver.collect(subscription, batch1.nextCursor, budget),
        );
        assert.deepEqual(seenCursors, [null, "tracker-tok-1"]);
        assert.strictEqual(batch2.facts.length, 2);
        assert.strictEqual(batch2.nextCursor.version, 2);
        assert.strictEqual(batch2.coverageInterval.cursorVersion, 2);
        assert.isTrue(
          batch2.facts.every((fact) =>
            (fact.correlationHints ?? []).every((hint) => hint.authorizing === false),
          ),
        );

        yield* TestClock.setTime(EPOCH_T3);
        const batch3 = decodeFactBatch(
          yield* driver.collect(subscription, batch2.nextCursor, budget),
        );
        assert.deepEqual(batch3.facts, []);
        assert.strictEqual(batch3.nextCursor.version, 3);

        const issue43 = decodeIssueObservedSnapshot({
          issueKey: "43",
          displayKey: "#43",
          title: "Newly filed issue",
          state: "Open",
          stateCategory: "open",
          labels: ["bug"],
          assignees: [],
          commentCount: 0,
          latestCommentId: null,
          latestCommentFingerprint: null,
          updatedAt: T3,
        });
        currentResult = {
          snapshots: [...currentResult.snapshots, issue43],
          coverageMode: "latest_snapshot",
          nextCursorToken: "tracker-tok-3",
        };
        yield* TestClock.setTime(EPOCH_T4);
        const batch4 = decodeFactBatch(
          yield* driver.collect(subscription, batch3.nextCursor, budget),
        );
        assert.strictEqual(batch4.facts.length, 1);
        assert.include(batch4.facts[0]!.dedupeKey, "issue:issue_opened:");
        assert.strictEqual(batch4.baselineSnapshot?.entities.length, 2);

        const committed: Array<ObservationFactBatch> = [];
        const sinkLayer = Layer.succeed(
          ObservationFactSink,
          ObservationFactSink.of({
            commit: (batch) => {
              committed.push(batch);
              return Effect.succeed(
                decodeCommitReceipt({
                  subscriptionId: batch.subscriptionId,
                  sourceKind: batch.sourceKind,
                  cursor: batch.nextCursor,
                  recordedCount: batch.facts.length,
                  duplicateCount: 0,
                  recordedFacts: batch.facts.map((fact, idx) => ({
                    dedupeKey: fact.dedupeKey,
                    eventId: ObservationEventId.make(`ev-${idx + 1}`),
                    sourceRef: {
                      sourceId: SourceId.make(`src-${idx + 1}`),
                      revision: Revision.make(1),
                    },
                    status: "recorded",
                  })),
                  committedAt: T3,
                  baselineUpdated: batch.baselineSnapshot !== undefined,
                }),
              );
            },
          }),
        );
        const receipt = yield* ObservationFactSink.pipe(
          Effect.flatMap((sink) => sink.commit(batch2, batch1.nextCursor.version)),
          Effect.provide(sinkLayer),
        );
        assert.strictEqual(receipt.recordedCount, 2);
        assert.isTrue(receipt.baselineUpdated);
        assert.strictEqual(committed.length, 1);
      }),
  );

  it.effect(
    "reads prior baselines from ObservationTruthQuery when cursor uses opaque tracker tokens",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH_T2);
        const subscription = makeSubscription();
        const priorCursor = decodeCursor({
          subscriptionId: subscription.subscriptionId,
          cursorToken: "opaque-remote-cursor",
          coverageMode: "latest_snapshot",
          coveredFromAt: T0,
          coveredThroughAt: T1,
          historyGap: null,
          syncedAt: T1,
          version: 1,
        });
        const truthLayer = Layer.succeed(
          ObservationTruthQuery,
          ObservationTruthQuery.of({
            readTruthSnapshot: ({ subscriptionId }) =>
              Effect.succeed(
                decodeTruthSnapshot({
                  subscriptionId,
                  sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.issue,
                  trustTier: "external_untrusted",
                  cursor: priorCursor,
                  coverage: {
                    cursor: priorCursor,
                    intervals: [],
                    hasHistoryGap: false,
                    latestGap: null,
                  },
                  baseline: {
                    baselineId: "issue-baseline:v1:prior",
                    capturedAt: T1,
                    replacesPriorBaseline: true,
                    entities: [
                      {
                        entityKey: "issue:github:github.com:acme/exodus#42",
                        state: issue42Initial as unknown as Schema.Json,
                        observedAt: T1,
                      },
                    ],
                  },
                  entities: [
                    {
                      subscriptionId,
                      entityKey: "issue:github:github.com:acme/exodus#42",
                      state: issue42Initial as unknown as Schema.Json,
                      sourceRef: {
                        sourceId: SourceId.make("src-baseline-1"),
                        revision: Revision.make(1),
                      },
                      observedAt: T1,
                      updatedAt: T1,
                    },
                  ],
                  recentFacts: [],
                  capturedAt: T1,
                }),
              ),
            listFacts: () =>
              Effect.succeed({
                facts: [],
                nextCursor: null,
                hasMore: false,
                coverage: { intervals: [], gaps: [], hasHistoryGap: false },
              }),
            readCoverage: () =>
              Effect.succeed({
                cursor: priorCursor,
                intervals: [],
                hasHistoryGap: false,
                latestGap: null,
              }),
          }),
        );

        const driver = makeIssueCollectorDriver({
          readIssueSnapshot: () =>
            Effect.succeed({
              snapshots: [
                { ...issue42Initial, title: "Updated via truth query baseline", updatedAt: T2 },
              ],
              coverageMode: "latest_snapshot",
              nextCursorToken: "opaque-remote-cursor-2",
            }),
        });
        const batch = yield* driver
          .collect(subscription, priorCursor, decodeBudget({ maxFacts: 10, timeoutMs: 5_000 }))
          .pipe(Effect.provide(truthLayer));
        assert.strictEqual(batch.facts.length, 1);
        assert.include(batch.facts[0]!.dedupeKey, "issue:issue_title_updated:");
      }),
  );

  it.effect(
    "propagates explicit historyGap, preserves confirmed gaps across latest_snapshot, and respects maxFacts",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH_T1);
        const subscription = makeSubscription();
        const driver = makeIssueCollectorDriver({
          readIssueSnapshot: (_target, cursor) => {
            if (cursor === null) {
              return Effect.succeed({
                snapshots: [issue42Initial],
                coverageMode: "latest_snapshot",
                historyGap: {
                  reason: "Tracker timeline truncated older events",
                  gapFromAt: T0,
                  gapThroughAt: T1,
                  detectedAt: T1,
                },
              });
            }
            return Effect.succeed({
              snapshots: [
                {
                  ...issue42Initial,
                  state: "Closed",
                  stateCategory: "closed",
                  labels: ["bug", "done"],
                  assignees: ["bob"],
                  updatedAt: T2,
                },
              ],
              coverageMode: "latest_snapshot",
            });
          },
        });

        const first = yield* driver.collect(
          subscription,
          null,
          decodeBudget({ maxFacts: 10, timeoutMs: 5_000 }),
        );
        assert.strictEqual(first.historyGap?.reason, "Tracker timeline truncated older events");
        assert.strictEqual(
          first.nextCursor.historyGap?.reason,
          "Tracker timeline truncated older events",
        );

        yield* TestClock.setTime(EPOCH_T2);
        const second = yield* driver.collect(
          subscription,
          first.nextCursor,
          decodeBudget({ maxFacts: 1, timeoutMs: 5_000 }),
        );
        assert.strictEqual(second.facts.length, 1);
        assert.include(second.historyGap?.reason ?? "", "Fact budget (1) truncated transitions");
        assert.strictEqual(second.nextCursor.historyGap?.reason, second.historyGap?.reason);

        yield* TestClock.setTime(EPOCH_T3);
        const third = yield* driver.collect(
          subscription,
          second.nextCursor,
          decodeBudget({ maxFacts: 10, timeoutMs: 5_000 }),
        );
        assert.strictEqual(third.nextCursor.historyGap?.reason, second.historyGap?.reason);
      }),
  );

  it.effect(
    "records a coverage gap when readResult.truncated is true and clears interval gaps on a clean follow-up",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH_T1);
        const subscription = makeSubscription();
        let truncated = true;
        const driver = makeIssueCollectorDriver({
          readIssueSnapshot: () =>
            Effect.succeed({
              snapshots: [],
              coverageMode: "latest_snapshot",
              nextCursorToken: truncated ? "page-6" : null,
              ...(truncated
                ? {
                    truncated: true,
                    truncationReason: "Issue listing reached pagination budget before reading all pages",
                  }
                : {}),
            }),
        });

        const first = decodeFactBatch(
          yield* driver.collect(subscription, null, decodeBudget({ maxFacts: 5, timeoutMs: 5_000 })),
        );
        assert.deepEqual(first.facts, []);
        assert.strictEqual(
          first.historyGap?.reason,
          "Issue listing reached pagination budget before reading all pages",
        );
        assert.strictEqual(first.coverageInterval.historyGap?.reason, first.historyGap?.reason);
        assert.strictEqual(first.nextCursor.historyGap?.reason, first.historyGap?.reason);

        truncated = false;
        yield* TestClock.setTime(EPOCH_T2);
        const second = decodeFactBatch(
          yield* driver.collect(
            subscription,
            first.nextCursor,
            decodeBudget({ maxFacts: 5, timeoutMs: 5_000 }),
          ),
        );
        assert.isUndefined(second.historyGap);
        assert.isNull(second.coverageInterval.historyGap);
        assert.strictEqual(second.nextCursor.historyGap?.reason, first.historyGap?.reason);
      }),
  );

  it.effect(
    "defers excess multi-issue transitions under maxFacts without losing baselines across polls",
    () =>
      Effect.gen(function* () {
        const issue43 = decodeIssueObservedSnapshot({
          issueKey: "43",
          title: "Second issue",
          state: "Open",
          stateCategory: "open",
          labels: [],
          assignees: [],
          commentCount: 0,
          latestCommentId: null,
          latestCommentFingerprint: null,
          updatedAt: T0,
        });
        let changed = false;
        const driver = makeIssueCollectorDriver({
          readIssueSnapshot: () =>
            Effect.succeed({
              snapshots: changed
                ? [
                    { ...issue42Initial, title: "Updated 42", updatedAt: T2 },
                    { ...issue43, title: "Updated 43", updatedAt: T2 },
                  ]
                : [issue42Initial, issue43],
              coverageMode: "full_catchup",
            }),
        });
        const subscription = makeSubscription();
        yield* TestClock.setTime(EPOCH_T1);
        const baseBatch = yield* driver.collect(
          subscription,
          null,
          decodeBudget({ maxFacts: 10, timeoutMs: 5_000 }),
        );

        changed = true;
        yield* TestClock.setTime(EPOCH_T2);
        const capped = yield* driver.collect(
          subscription,
          baseBatch.nextCursor,
          decodeBudget({ maxFacts: 1, timeoutMs: 5_000 }),
        );
        assert.strictEqual(capped.facts.length, 1);
        assert.strictEqual(capped.facts[0]!.entityKey, "issue:github:github.com:acme/exodus#42");
        assert.isUndefined(capped.historyGap);

        yield* TestClock.setTime(EPOCH_T3);
        const catchup = yield* driver.collect(
          subscription,
          capped.nextCursor,
          decodeBudget({ maxFacts: 1, timeoutMs: 5_000 }),
        );
        assert.strictEqual(catchup.facts.length, 1);
        assert.strictEqual(catchup.facts[0]!.entityKey, "issue:github:github.com:acme/exodus#43");
      }),
  );

  it.effect(
    "maps tracker and port errors cleanly and rejects invalid subscriptions without reading",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH_T1);
        let readCalls = 0;
        let nextError: IssueObservationReadError | null = null;
        const driver = makeIssueCollectorDriver({
          readIssueSnapshot: () => {
            readCalls += 1;
            return Effect.fail(nextError!);
          },
        });
        const subscription = makeSubscription();
        const budget = decodeBudget({ maxFacts: 10, timeoutMs: 5_000 });

        nextError = new IssueTrackerError({
          tracker: githubTracker,
          operation: "listIssues",
          reason: "rate-limited",
          detail: "API quota exhausted",
          retryAt: EPOCH_T1 + 60_000,
        });
        const rateLimited = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(rateLimited._tag, "rate_limited");
        if (rateLimited._tag === "rate_limited") {
          assert.strictEqual(rateLimited.retryAfterMs, 60_000);
          assert.strictEqual(
            rateLimited.retryAt,
            ObservationInstant.make("2026-11-27T00:01:00.000Z"),
          );
        }

        nextError = new IssueTrackerError({
          tracker: githubTracker,
          operation: "listIssues",
          reason: "unauthenticated",
          detail: "Bad credentials",
        });
        const authFailed = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(authFailed._tag, "auth_failed");

        nextError = new IssueTrackerError({
          tracker: githubTracker,
          operation: "listIssues",
          reason: "not-found",
          detail: "Repository not found",
        });
        const notFound = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(notFound._tag, "invalid_config");
        if (notFound._tag === "invalid_config") {
          assert.strictEqual(notFound.field, "scope");
        }

        nextError = new IssueTrackerError({
          tracker: githubTracker,
          operation: "listIssues",
          reason: "missing-tool",
          detail: "gh missing",
        });
        const missingTool = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(missingTool._tag, "transient_unavailable");

        nextError = IssueObservationReadPortError.make({
          _tag: "transient_unavailable",
          retryAfterMs: 5_000,
        });
        const portTransient = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(portTransient._tag, "transient_unavailable");

        nextError = IssueObservationReadPortError.make({
          _tag: "rate_limited",
          retryAfterMs: 12_000,
          retryAt: T2,
        });
        const portRateLimited = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(portRateLimited._tag, "rate_limited");

        nextError = IssueObservationReadPortError.make({
          _tag: "auth_failed",
          reason: "Token expired",
        });
        const portAuthFailed = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(portAuthFailed._tag, "auth_failed");

        nextError = IssueObservationReadPortError.make({
          _tag: "invalid_config",
          field: "scope",
        });
        const portInvalidConfig = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(portInvalidConfig._tag, "invalid_config");

        nextError = new IssueTrackerError({
          tracker: githubTracker,
          operation: "listIssues",
          reason: "failed",
          detail: "Upstream 502",
        });
        const trackerFailed = yield* Effect.flip(driver.collect(subscription, null, budget));
        assert.strictEqual(trackerFailed._tag, "transient_unavailable");

        const callsBeforeValidation = readCalls;
        const badKind = makeSubscription({
          sourceKind: ObservationSourceKind.make("vendor.unknown"),
        });
        const unsupported = yield* Effect.flip(driver.collect(badKind, null, budget));
        assert.strictEqual(unsupported._tag, "unsupported_source_kind");

        const badTrustTier = makeSubscription({ trustTier: "host_local" });
        const invalidTrust = yield* Effect.flip(driver.collect(badTrustTier, null, budget));
        assert.strictEqual(invalidTrust._tag, "invalid_config");

        const mismatchedCursor = decodeCursor({
          subscriptionId: "other-subscription",
          cursorToken: null,
          coverageMode: "latest_snapshot",
          coveredFromAt: null,
          coveredThroughAt: null,
          historyGap: null,
          syncedAt: T1,
          version: EntityVersion.make(1),
        });
        const badCursor = yield* Effect.flip(
          driver.collect(subscription, mismatchedCursor, budget),
        );
        assert.strictEqual(badCursor._tag, "invalid_config");
        assert.strictEqual(readCalls, callsBeforeValidation);
      }),
  );
});
