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
  type ObservationBaselineEntitySnapshot,
  ObservationCollectBudget,
  type ObservationCollectorError,
  ObservationFactBatch,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import { ObservationCommitReceipt, ObservationFactSink } from "@exodus/observation-core/sink";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  ObservationCursor,
  ObservationSourceKind,
} from "@exodus/observation-core/source";
import { IssueTrackerError } from "@exodus/source-control-core/server/IssueTracker";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Result from "effect/Result";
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

// The unit host commits each successful poll; unlike the real SQLite host it keeps only
// the current entity map and cursor. A failed collection is never made visible here.
function issuePollFixture(port: IssueObservationReadPort, resetAt?: ObservationInstant) {
  const entities = new Map<string, ObservationBaselineEntitySnapshot>();
  let cursor: ObservationCursor | null = null;
  const driver = makeIssueCollectorDriver(port, () =>
    Effect.succeed({
      baselineEstablished: cursor !== null || entities.size > 0,
      ...(resetAt && cursor === null && { resetAt }),
      entities: [...entities.values()],
    }),
  );
  return {
    collectAndCommit: (...args: Parameters<typeof driver.collect>) =>
      driver.collect(...args).pipe(
        Effect.tap((batch) =>
          Effect.sync(() => {
            cursor = batch.nextCursor;
            const baseline = batch.baselineSnapshot;
            if (baseline?.replacesPriorBaseline) entities.clear();
            for (const entity of baseline?.entities ?? []) entities.set(entity.entityKey, entity);
          }),
        ),
      ),
  };
}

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
        const driver = issuePollFixture(readPort);
        const subscription = makeSubscription();
        const budget = decodeBudget({ maxFacts: 20, timeoutMs: 5_000 });

        yield* TestClock.setTime(EPOCH_T1);
        const batch1 = decodeFactBatch(yield* driver.collectAndCommit(subscription, null, budget));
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
          yield* driver.collectAndCommit(subscription, batch1.nextCursor, budget),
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
          yield* driver.collectAndCommit(subscription, batch2.nextCursor, budget),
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
          yield* driver.collectAndCommit(subscription, batch3.nextCursor, budget),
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

  it.effect("reads prior baselines from the ledger when cursor uses opaque tracker tokens", () =>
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
      const readCheckpoint = () =>
        Effect.succeed({
          baselineEstablished: true,
          entities: [
            {
              entityKey: "issue:github:github.com:acme/exodus#42",
              state: issue42Initial as unknown as Schema.Json,
            },
          ],
        });
      const driver = makeIssueCollectorDriver(
        {
          readIssueSnapshot: () =>
            Effect.succeed({
              snapshots: [
                { ...issue42Initial, title: "Updated via truth query baseline", updatedAt: T2 },
              ],
              coverageMode: "latest_snapshot",
              nextCursorToken: "opaque-remote-cursor-2",
            }),
        },
        readCheckpoint,
      );
      const batch = yield* driver.collect(
        subscription,
        priorCursor,
        decodeBudget({ maxFacts: 10, timeoutMs: 5_000 }),
      );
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
        const driver = issuePollFixture({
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

        const first = yield* driver.collectAndCommit(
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
        const second = yield* driver.collectAndCommit(
          subscription,
          first.nextCursor,
          decodeBudget({ maxFacts: 1, timeoutMs: 5_000 }),
        );
        assert.strictEqual(second.facts.length, 1);
        assert.include(second.historyGap?.reason ?? "", "Fact budget (1) truncated transitions");
        assert.strictEqual(second.nextCursor.historyGap?.reason, second.historyGap?.reason);

        yield* TestClock.setTime(EPOCH_T3);
        const third = yield* driver.collectAndCommit(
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
        const driver = issuePollFixture({
          readIssueSnapshot: () =>
            Effect.succeed({
              snapshots: [],
              coverageMode: "latest_snapshot",
              nextCursorToken: truncated ? "page-6" : null,
              ...(truncated
                ? {
                    truncated: true,
                    truncationReason:
                      "Issue listing reached pagination budget before reading all pages",
                  }
                : {}),
            }),
        });

        const first = decodeFactBatch(
          yield* driver.collectAndCommit(
            subscription,
            null,
            decodeBudget({ maxFacts: 5, timeoutMs: 5_000 }),
          ),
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
          yield* driver.collectAndCommit(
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
    "resumes multi-page issue scans from saved continuation cursors while preserving earlier-page baselines",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH_T1);
        const subscription = makeSubscription();
        const budget = decodeBudget({ maxFacts: 10, timeoutMs: 5_000 });
        const issue43 = decodeIssueObservedSnapshot({
          issueKey: "43",
          displayKey: "#43",
          title: "Page 6 match",
          state: "Open",
          stateCategory: "open",
          labels: ["bug"],
          assignees: ["alice"],
          commentCount: 0,
          latestCommentId: null,
          latestCommentFingerprint: null,
          updatedAt: T2,
        });
        const seenCursors: Array<string | null> = [];
        let pageOneHasMatch = false;
        const driver = issuePollFixture({
          readIssueSnapshot: (_target, cursor) => {
            const token = cursor?.cursorToken ?? null;
            seenCursors.push(token);
            if (token === null) {
              return Effect.succeed({
                snapshots: pageOneHasMatch ? [issue42Initial] : [],
                coverageMode: "latest_snapshot",
                nextCursorToken: "page-6",
                truncated: true,
                truncationReason:
                  "Issue listing exceeded pagination budget before reading all pages",
              });
            }
            if (token === "page-6") {
              return Effect.succeed({
                snapshots: [issue43],
                coverageMode: "latest_snapshot",
                nextCursorToken: null,
                truncated: false,
              });
            }
            return Effect.die(`Unexpected cursor token: ${token}`);
          },
        });

        // Poll 1: 5 empty pages -> truncated at page 5 with continuation cursor "page-6" and gap.
        const poll1 = decodeFactBatch(yield* driver.collectAndCommit(subscription, null, budget));
        assert.deepEqual(poll1.facts, []);
        assert.isDefined(poll1.historyGap);
        assert.include(poll1.nextCursor.cursorToken ?? "", "page-6");

        // Poll 2: resumes at "page-6", discovers page-6 match, resets provider cursor to null.
        yield* TestClock.setTime(EPOCH_T2);
        const poll2 = decodeFactBatch(
          yield* driver.collectAndCommit(subscription, poll1.nextCursor, budget),
        );
        assert.strictEqual(poll2.facts.length, 1);
        assert.include(poll2.facts[0]!.dedupeKey, "issue:issue_opened:");
        assert.strictEqual(poll2.facts[0]!.entityKey, "issue:github:github.com:acme/exodus#43");
        assert.isUndefined(poll2.historyGap);
        assert.isNull(poll2.coverageInterval.historyGap);
        assert.isFalse(poll2.baselineSnapshot?.replacesPriorBaseline);

        // Poll 3: wraps back to page 1 (cursor null), discovers issue42, preserves issue43 baseline.
        pageOneHasMatch = true;
        yield* TestClock.setTime(EPOCH_T3);
        const poll3 = decodeFactBatch(
          yield* driver.collectAndCommit(subscription, poll2.nextCursor, budget),
        );
        assert.strictEqual(poll3.facts.length, 1);
        assert.strictEqual(poll3.facts[0]!.entityKey, "issue:github:github.com:acme/exodus#42");
        assert.isFalse(poll3.baselineSnapshot?.replacesPriorBaseline);

        // Poll 4: resumes at "page-6", sees issue43 unchanged -> zero facts, preserves issue42 baseline.
        yield* TestClock.setTime(EPOCH_T4);
        const poll4 = decodeFactBatch(
          yield* driver.collectAndCommit(subscription, poll3.nextCursor, budget),
        );
        assert.deepEqual(poll4.facts, []);
        assert.isFalse(poll4.baselineSnapshot?.replacesPriorBaseline);

        // Poll 5: wraps back to page 1 with issue42 unchanged -> zero duplicate facts!
        yield* TestClock.setTime(EPOCH_T4 + 60_000);
        const poll5 = decodeFactBatch(
          yield* driver.collectAndCommit(subscription, poll4.nextCursor, budget),
        );
        assert.deepEqual(poll5.facts, []);
        assert.deepEqual(seenCursors, [null, "page-6", null, "page-6", null]);
      }),
  );

  it.effect("retains the gap but ends a truncated rebuild without a continuation", () =>
    Effect.gen(function* () {
      const sub = makeSubscription();
      const budget = decodeBudget({ maxFacts: 1, timeoutMs: 5_000 });
      const driver = issuePollFixture(
        {
          readIssueSnapshot: (_target, cursor) =>
            Effect.succeed({
              coverageMode: "latest_snapshot",
              nextCursorToken: null,
              truncated: true,
              snapshots: cursor ? [{ ...issue42Initial, createdAt: T0, updatedAt: T2 }] : [],
            }),
        },
        T1,
      );
      yield* TestClock.setTime(EPOCH_T3);
      const base = yield* driver.collectAndCommit(sub, null, budget);
      assert.isDefined(base.historyGap);
      const next = yield* driver.collectAndCommit(sub, base.nextCursor, budget);
      assert.lengthOf(next.facts, 1);
    }),
  );

  it.effect("stops a multi-poll cursor cycle and resumes the same rebuild after repair", () =>
    Effect.gen(function* () {
      const sub = makeSubscription();
      const budget = decodeBudget({ maxFacts: 1, timeoutMs: 5_000 });
      const pages = new Map<string | null, string>([
        [null, "prefix"],
        ["prefix", "A"],
        ["A", "B"],
        ["B", "C"],
        ["C", "A"],
      ]);
      const driver = issuePollFixture(
        {
          readIssueSnapshot: (_target, cursor) =>
            Effect.succeed({
              coverageMode: "latest_snapshot",
              nextCursorToken: pages.get(cursor?.cursorToken ?? null) ?? null,
              snapshots: pages.size ? [] : [{ ...issue42Initial, createdAt: T0, updatedAt: T2 }],
            }),
        },
        T1,
      );
      yield* TestClock.setTime(EPOCH_T3);
      let cursor: ObservationCursor | null = null;
      for (let i = 0; i < 16; i++) {
        const result: Result.Result<ObservationFactBatch, ObservationCollectorError> =
          yield* Effect.result(driver.collectAndCommit(sub, cursor, budget));
        if (result._tag === "Failure") {
          assert.equal(result.failure._tag, "transient_unavailable");
          assert.isAtLeast(i, pages.size);
          pages.clear();
          const repaired = yield* driver.collectAndCommit(sub, cursor, budget);
          assert.isEmpty(repaired.facts);
          assert.lengthOf(repaired.baselineSnapshot!.entities, 1);
          return;
        }
        cursor = result.success.nextCursor;
      }
      assert.fail("the repeated A → B → C continuation was never rejected");
    }),
  );

  it.effect("accepts long opaque continuations and their reuse in a new scan", () =>
    Effect.gen(function* () {
      const sub = makeSubscription();
      const budget = decodeBudget({ maxFacts: 1, timeoutMs: 5_000 });
      const page = (i: number) => (i === 0 ? null : String(i).padStart(2400, "x"));
      let cursor: ObservationCursor | null = null;
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i <= 64; i++) {
          const driver = issuePollFixture({
            readIssueSnapshot: (_target, prior) => {
              assert.equal(prior?.cursorToken ?? null, page(i));
              return Effect.succeed({
                coverageMode: "latest_snapshot",
                nextCursorToken: i === 64 ? null : page(i + 1),
                snapshots: [],
              });
            },
          });
          cursor = (yield* driver.collectAndCommit(sub, cursor, budget)).nextCursor;
        }
      }
    }),
  );

  it.effect("rejects an oversized continuation instead of committing a partial reset cursor", () =>
    Effect.gen(function* () {
      const driver = issuePollFixture(
        {
          readIssueSnapshot: () =>
            Effect.succeed({
              snapshots: [],
              coverageMode: "latest_snapshot",
              nextCursorToken: "a".repeat(4096),
            }),
        },
        T1,
      );
      const error = yield* Effect.flip(
        driver.collectAndCommit(
          makeSubscription(),
          null,
          decodeBudget({ maxFacts: 1, timeoutMs: 5_000 }),
        ),
      );
      assert.equal(error._tag, "transient_unavailable");
    }),
  );

  it.effect(
    "does not spend the post-reset fact budget on old issues or lose a deferred creation",
    () =>
      Effect.gen(function* () {
        const sub = makeSubscription();
        const budget = decodeBudget({ maxFacts: 1, timeoutMs: 5_000 });
        const driver = issuePollFixture(
          {
            readIssueSnapshot: (_target, cursor) =>
              Effect.succeed({
                coverageMode: "latest_snapshot",
                ...(!cursor ? { nextCursorToken: "last", truncated: true } : {}),
                snapshots:
                  cursor?.cursorToken === "last"
                    ? [
                        { ...issue42Initial, createdAt: T0, updatedAt: T3 },
                        { ...issue42Initial, issueKey: "43", createdAt: T2, updatedAt: T2 },
                        { ...issue42Initial, issueKey: "44", createdAt: T3, updatedAt: T3 },
                        { ...issue42Initial, issueKey: "45", createdAt: T0, updatedAt: T3 },
                      ]
                    : [],
              }),
          },
          T1,
        );
        yield* TestClock.setTime(EPOCH_T3);
        const base = yield* driver.collectAndCommit(sub, null, budget);
        const first = yield* driver.collectAndCommit(sub, base.nextCursor, budget);
        const second = yield* driver.collectAndCommit(sub, first.nextCursor, budget);
        const done = yield* driver.collectAndCommit(sub, second.nextCursor, budget);
        assert.deepEqual(
          [first, second, done].map((batch) => batch.facts.map((fact) => fact.entityKey)),
          [
            ["issue:github:github.com:acme/exodus#43"],
            ["issue:github:github.com:acme/exodus#44"],
            [],
          ],
        );
        assert.lengthOf(second.baselineSnapshot!.entities, 4);
        assert.isEmpty(done.baselineSnapshot!.entities);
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
        const driver = issuePollFixture({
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
        const baseBatch = yield* driver.collectAndCommit(
          subscription,
          null,
          decodeBudget({ maxFacts: 10, timeoutMs: 5_000 }),
        );

        changed = true;
        yield* TestClock.setTime(EPOCH_T2);
        const capped = yield* driver.collectAndCommit(
          subscription,
          baseBatch.nextCursor,
          decodeBudget({ maxFacts: 1, timeoutMs: 5_000 }),
        );
        assert.strictEqual(capped.facts.length, 1);
        assert.strictEqual(capped.facts[0]!.entityKey, "issue:github:github.com:acme/exodus#42");
        assert.isUndefined(capped.historyGap);

        yield* TestClock.setTime(EPOCH_T3);
        const catchup = yield* driver.collectAndCommit(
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
        const driver = issuePollFixture({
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
        const rateLimited = yield* Effect.flip(driver.collectAndCommit(subscription, null, budget));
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
        const authFailed = yield* Effect.flip(driver.collectAndCommit(subscription, null, budget));
        assert.strictEqual(authFailed._tag, "auth_failed");

        nextError = new IssueTrackerError({
          tracker: githubTracker,
          operation: "listIssues",
          reason: "not-found",
          detail: "Repository not found",
        });
        const notFound = yield* Effect.flip(driver.collectAndCommit(subscription, null, budget));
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
        const missingTool = yield* Effect.flip(driver.collectAndCommit(subscription, null, budget));
        assert.strictEqual(missingTool._tag, "transient_unavailable");

        nextError = IssueObservationReadPortError.make({
          _tag: "transient_unavailable",
          retryAfterMs: 5_000,
        });
        const portTransient = yield* Effect.flip(
          driver.collectAndCommit(subscription, null, budget),
        );
        assert.strictEqual(portTransient._tag, "transient_unavailable");

        nextError = IssueObservationReadPortError.make({
          _tag: "rate_limited",
          retryAfterMs: 12_000,
          retryAt: T2,
        });
        const portRateLimited = yield* Effect.flip(
          driver.collectAndCommit(subscription, null, budget),
        );
        assert.strictEqual(portRateLimited._tag, "rate_limited");

        nextError = IssueObservationReadPortError.make({
          _tag: "auth_failed",
          reason: "Token expired",
        });
        const portAuthFailed = yield* Effect.flip(
          driver.collectAndCommit(subscription, null, budget),
        );
        assert.strictEqual(portAuthFailed._tag, "auth_failed");

        nextError = IssueObservationReadPortError.make({
          _tag: "invalid_config",
          field: "scope",
        });
        const portInvalidConfig = yield* Effect.flip(
          driver.collectAndCommit(subscription, null, budget),
        );
        assert.strictEqual(portInvalidConfig._tag, "invalid_config");

        nextError = new IssueTrackerError({
          tracker: githubTracker,
          operation: "listIssues",
          reason: "failed",
          detail: "Upstream 502",
        });
        const trackerFailed = yield* Effect.flip(
          driver.collectAndCommit(subscription, null, budget),
        );
        assert.strictEqual(trackerFailed._tag, "transient_unavailable");

        const callsBeforeValidation = readCalls;
        const badKind = makeSubscription({
          sourceKind: ObservationSourceKind.make("vendor.unknown"),
        });
        const unsupported = yield* Effect.flip(driver.collectAndCommit(badKind, null, budget));
        assert.strictEqual(unsupported._tag, "unsupported_source_kind");

        const badTrustTier = makeSubscription({ trustTier: "host_local" });
        const invalidTrust = yield* Effect.flip(
          driver.collectAndCommit(badTrustTier, null, budget),
        );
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
          driver.collectAndCommit(subscription, mismatchedCursor, budget),
        );
        assert.strictEqual(badCursor._tag, "invalid_config");
        assert.strictEqual(readCalls, callsBeforeValidation);
      }),
  );
});
