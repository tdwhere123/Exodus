import { assert, it } from "@effect/vitest";
import {
  EntityVersion,
  ObservationSubscriptionId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import type { ObservationFactBatch } from "@exodus/observation-core/collector";
import {
  ObservationChangeFeed,
  type ObservationConsumerScope,
  type ObservationFeedCursor,
} from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../src/observation/feed/ObservationFeedLive.ts";
import { readConsumerCursorInTx } from "../../../src/observation/feed/observationConsumerCursor.ts";
import * as WorkflowMilestoneFacts from "../../../src/observation/fact-sink/workflowMilestoneFacts.ts";
import {
  WorkflowMilestoneFactError,
  WorkflowMilestoneFactParticipant,
  type WorkflowMilestoneFactRecord,
} from "../../../src/observation/fact-sink/workflowAdmissionPort.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  recordObservationFactInTx,
} from "../../../src/observation/truth/observationStore.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import {
  unavailable,
  type PullRequestStanding,
} from "../../../src/workflow/observation/WorkflowForge.ts";
import {
  pollObservationFeedStep,
  waitForObservationFact,
} from "../../../src/workflow/observation/observationFeedWait.ts";
import {
  makePullRequestWaitSweep,
  pullRequestWaitSubscriptionId,
  writePullRequestCheckGrace,
} from "../../../src/workflow/observation/pullRequestFeedWait.ts";
import type { Woke } from "../../../src/workflow/definition/workflow.ts";

const t0 = "2026-11-27T00:00:00.000Z";
const t1 = "2026-11-27T00:01:00.000Z";
const t2 = "2026-11-27T00:02:00.000Z";
const subscriptionId = ObservationSubscriptionId.make("workflow-wait-sub");
const workflowScope = {
  consumer: "workflow",
  consumerId: "wait-consumer",
  subscriptionId,
} as const satisfies ObservationConsumerScope;

const runtimeLayer = Layer.mergeAll(
  ObservationFactSinkLive.layer,
  ObservationFeedLive.layer,
  WorkflowStore.layer,
).pipe(Layer.provideMerge(OrchestrationEventStore.layer));

const makeBatch = (
  keys: ReadonlyArray<string>,
  version: number,
  occurredAt = t0,
): ObservationFactBatch => ({
  subscriptionId,
  sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.workflow,
  facts: keys.map((dedupeKey) => ({
    dedupeKey,
    occurredAt,
    summary: `Fact ${dedupeKey}`,
    payload: { dedupeKey },
  })),
  nextCursor: {
    subscriptionId,
    cursorToken: `cursor-${version}`,
    coverageMode: "full_catchup",
    coveredFromAt: occurredAt,
    coveredThroughAt: occurredAt,
    historyGap: null,
    syncedAt: occurredAt,
    version: EntityVersion.make(version),
  },
  coverageInterval: {
    subscriptionId,
    cursorVersion: Revision.make(version),
    intervalOrdinal: 0,
    coverageMode: "full_catchup",
    coveredFromAt: occurredAt,
    coveredThroughAt: occurredAt,
    historyGap: null,
    recordedAt: occurredAt,
  },
});

const seedWorkflowSubscription = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, status, version, created_at, updated_at
    ) VALUES (
      ${subscriptionId}, ${BUILTIN_OBSERVATION_SOURCE_KINDS.workflow},
      'workflow:wait', 'user:workflow', 'all', 'user_private', 'user',
      'active', 1, ${t0}, ${t0}
    )
  `;
});

const cursorKey = "workflow-wait:cursor";

it.effect.each(["history gap", "failed collection", "uninterrupted"] as const)(
  "keeps a pull request wait tied to continuous observations (%s)",
  (interruption) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(t0));
      const store = yield* WorkflowStore.WorkflowStore;
      const feed = yield* ObservationChangeFeed;
      const sink = yield* ObservationFactSink;
      const runId = "waiting-for-review";
      const name = "checks";
      const url = "https://github.com/example/project/pull/12";
      const subscriptionId = pullRequestWaitSubscriptionId(runId, name);
      const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest;
      const scope = {
        consumer: "workflow",
        consumerId: subscriptionId,
        subscriptionId,
        sourceKind,
      } as const;
      yield* createSubscriptionInTx({
        subscriptionId,
        sourceKind,
        targetKey: url,
        credentialScopeKey: "project:review",
        filterDigest: "workflow-wait",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: t0,
        updatedAt: t0,
      });
      yield* store.runStarted({
        runId,
        workflow: "review",
        version: 1,
        engineTag: "review@1",
        idempotencyKey: runId,
        input: {},
      });
      yield* store.waitOpened({
        runId,
        name,
        workflow: "review",
        key: undefined,
        token: "wait-token",
        schemaJson: "{}",
        requestJson: null,
        watchJson: WorkflowStore.jsonText({
          kind: "pullRequest",
          until: "checks",
          pullRequest: { project: "project", url },
        }),
        deadline: "2026-11-27T00:10:00.000Z",
      });
      const standing = {
        state: "open",
        checks: "passing",
        mergeability: "mergeable",
        url,
      } satisfies PullRequestStanding;
      const batch = (version: number, at: string): ObservationFactBatch => {
        const base = makeBatch([], version, at);
        return {
          ...base,
          subscriptionId,
          sourceKind,
          nextCursor: { ...base.nextCursor, subscriptionId },
          coverageInterval: { ...base.coverageInterval, subscriptionId },
        };
      };
      const wakes: Array<typeof Woke.Type> = [];
      const sweep = yield* makePullRequestWaitSweep({
        store,
        forge: unavailable,
        feed: Option.some(feed),
        wake: (_wait, value) =>
          Effect.sync(() => {
            wakes.push(value);
          }),
      });
      if (interruption !== "history gap") {
        const start = Date.parse(t0);
        const noChecks = { ...standing, checks: "none" } as const;
        let revision: EntityVersion | null = null;
        for (let index = 0; index < 3; index++) {
          const now = start + index * 60_000;
          const at = DateTime.formatIso(DateTime.makeUnsafe(now));
          yield* TestClock.setTime(now);
          const result: { readonly cursor: { readonly version: EntityVersion } } =
            yield* sink.commit(
              {
                ...batch(index + 1, at),
                facts: [
                  {
                    dedupeKey: at,
                    occurredAt: at,
                    summary: "The same head still has no checks",
                    payload: { headSha: "stable-head", standing: noChecks },
                  },
                ],
              },
              revision,
            );
          revision = result.cursor.version;
        }
        yield* TestClock.setTime(start + 180_000);
        if (interruption === "failed collection") {
          const wait = yield* store.waitAt({ runId, wait: name });
          if (wait === undefined)
            return yield* Effect.die("Expected the pending pull request wait");
          yield* writePullRequestCheckGrace(wait, "invalidate");
        }
        // The old samples still cover two minutes, but cannot prove continuity across a failure.
        yield* sweep;
        assert.deepEqual(
          wakes,
          interruption === "uninterrupted" ? [{ expired: false, value: noChecks }] : [],
        );
        return;
      }
      yield* TestClock.setTime(Date.parse(t1));
      const historyGap = {
        reason: "Upstream history expired",
        gapFromAt: t0,
        gapThroughAt: t1,
        detectedAt: t1,
      };
      const gap = yield* sink.commit({ ...batch(1, t1), historyGap }, null);
      const expected = yield* pollObservationFeedStep({
        scope,
        afterCursor: null,
        match: () => false,
      });
      assert.equal(expected.kind, "history_gap");
      yield* sweep;
      assert.deepEqual(yield* readConsumerCursorInTx(scope), expected.nextCursor);
      assert.isNull((yield* store.waitAt({ runId, wait: name }))?.woke_json);
      assert.deepEqual(wakes, []);

      yield* TestClock.setTime(Date.parse(t2));
      yield* sink.commit(
        {
          ...batch(2, t2),
          facts: [
            {
              dedupeKey: "fresh-standing",
              occurredAt: t2,
              summary: "Checks passed",
              payload: { standing },
            },
          ],
        },
        gap.cursor.version,
      );
      yield* sweep;
      assert.deepEqual(wakes, [{ expired: false, value: standing }]);
      assert.isUndefined(yield* store.waitAt({ runId, wait: name }));
    }).pipe(Effect.provide(runtimeLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect("publishes a committed workflow milestone through the live fact participant", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(t0));
    const store = yield* WorkflowStore.WorkflowStore;
    yield* store.runStarted({
      runId: "live-milestone-run",
      workflow: "deploy",
      version: 1,
      engineTag: "deploy@1",
      idempotencyKey: "live-milestone",
      input: {},
    });
    const recorded = yield* pollObservationFeedStep({
      scope: {
        consumer: "workflow",
        consumerId: "live-milestone",
        subscriptionId: ObservationSubscriptionId.make("workflow:deploy"),
      },
      afterCursor: null,
      match: () => true,
    });
    assert.equal(recorded.kind, "matched");
    if (recorded.kind !== "matched") return yield* Effect.die("Expected live milestone");
    assert.equal(recorded.fact.dedupeKey, "workflow.run_started:live-milestone-run");
    assert.equal(recorded.fact.trustTier, "host_local");
  }).pipe(
    Effect.provide(
      runtimeLayer.pipe(
        Layer.provide(WorkflowMilestoneFacts.layer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);

it.effect("cancelling one live wait releases only its own commit subscription", () =>
  Effect.gen(function* () {
    yield* seedWorkflowSubscription;
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const sink = yield* ObservationFactSink;
    const listeners: PubSub.Subscription<void>[] = [];
    const watching = yield* Deferred.make<void>();
    const observed = ObservationFeedLive.layer.pipe(
      Layer.provide(
        Layer.succeed(OrchestrationEventStore.OrchestrationEventStore, {
          ...store,
          subscribeExodusCommits: store.subscribeExodusCommits.pipe(
            Effect.tap(({ commits }) => {
              listeners.push(commits);
              return listeners.length === 2 ? Deferred.succeed(watching, undefined) : Effect.void;
            }),
          ),
        }),
      ),
    );
    const wait = waitForObservationFact({
      scope: workflowScope,
      afterCursor: null,
      match: (fact) => fact.dedupeKey === "finished",
    });
    const active = () =>
      listeners.filter((listener) => Option.isSome(PubSub.remainingUnsafe(listener))).length;
    yield* Effect.gen(function* () {
      const cancelled = yield* Effect.forkScoped(wait);
      const remaining = yield* Effect.forkScoped(wait);
      yield* Deferred.await(watching);
      assert.equal(active(), 2);
      yield* Fiber.interrupt(cancelled);
      assert.equal(active(), 1);
      const first = yield* sink.commit(makeBatch(["pending"], 1), null);
      yield* sink.commit(makeBatch(["finished"], 2, t1), first.cursor.version);
      const result = yield* Fiber.join(remaining);
      assert.equal(result.kind, "matched");
      if (result.kind === "matched") assert.equal(result.fact.dedupeKey, "finished");
      assert.equal(active(), 0);
      assert.equal(listeners.length, 2);
    }).pipe(Effect.provide(Layer.fresh(observed)));
  }).pipe(Effect.provide(runtimeLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect("resumes after the matched fact when two matches share a page", () =>
  Effect.gen(function* () {
    yield* seedWorkflowSubscription;
    const sink = yield* ObservationFactSink;
    yield* sink.commit(makeBatch(["first", "second"], 1), null);
    const first = yield* pollObservationFeedStep({
      scope: workflowScope,
      afterCursor: null,
      match: () => true,
    });
    assert.equal(first.kind, "matched");
    if (first.kind !== "matched") return yield* Effect.die("Expected first match");
    assert.equal(first.fact.dedupeKey, "first");
    const second = yield* pollObservationFeedStep({
      scope: workflowScope,
      afterCursor: first.nextCursor,
      match: () => true,
    });
    assert.equal(second.kind, "matched");
    if (second.kind !== "matched") return yield* Effect.die("Expected second match");
    assert.equal(second.fact.dedupeKey, "second");
  }).pipe(Effect.provide(runtimeLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect("reports an earlier gap before a matching fact on the same page", () =>
  Effect.gen(function* () {
    yield* seedWorkflowSubscription;
    const sink = yield* ObservationFactSink;
    const historyGap = { reason: "Offline", gapFromAt: t0, gapThroughAt: t1, detectedAt: t1 };
    const first = yield* sink.commit({ ...makeBatch([], 1, t1), historyGap }, null);
    yield* sink.commit(makeBatch(["match"], 2, t2), first.cursor.version);
    const gap = yield* pollObservationFeedStep({
      scope: workflowScope,
      afterCursor: null,
      match: () => true,
    });
    assert.equal(gap.kind, "history_gap");
    if (gap.kind !== "history_gap") return yield* Effect.die("Expected earlier gap");
    assert.deepEqual(gap.gap, historyGap);
    const match = yield* pollObservationFeedStep({
      scope: workflowScope,
      afterCursor: gap.nextCursor,
      match: () => true,
    });
    assert.equal(match.kind, "matched");
  }).pipe(Effect.provide(runtimeLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);

it.effect(
  "consumes ObservationChangeFeed from null cursor, persists nextCursor, and resumes after restart without duplicates",
  () =>
    Effect.gen(function* () {
      yield* seedWorkflowSubscription;

      const phase1 = yield* Effect.gen(function* () {
        const sink = yield* ObservationFactSink;
        const sql = yield* SqlClient.SqlClient;
        const receipt = yield* sink.commit(makeBatch(["ignored-1", "target-1"], 1, t0), null);

        const initialPoll = yield* pollObservationFeedStep({
          scope: workflowScope,
          afterCursor: null,
          match: (fact) => fact.dedupeKey === "target-1",
          pageLimit: 1,
        });
        assert.equal(initialPoll.kind, "pending");
        if (initialPoll.kind !== "pending") return yield* Effect.die("Expected pending page");
        assert.isTrue(initialPoll.hasMore);

        const matched = yield* waitForObservationFact({
          scope: workflowScope,
          afterCursor: initialPoll.nextCursor,
          match: (fact) => fact.dedupeKey === "target-1",
          pageLimit: 1,
        });
        assert.equal(matched.kind, "matched");
        if (matched.kind !== "matched") return yield* Effect.die("Expected matched fact");
        assert.equal(matched.fact.dedupeKey, "target-1");

        yield* sql`
          INSERT INTO workflow_store (key, value_json, updated_at)
          VALUES (${cursorKey}, ${JSON.stringify(matched.nextCursor)}, ${t0})
        `;
        return { version: receipt.cursor.version };
      }).pipe(Effect.provide(runtimeLayer));

      yield* Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const sink = yield* ObservationFactSink;
          const [stored] = yield* sql<{ value_json: string }>`
            SELECT value_json FROM workflow_store WHERE key = ${cursorKey}
          `;
          const persistedCursor = JSON.parse(stored!.value_json) as ObservationFeedCursor;

          // Resuming from the persisted cursor sees no previously matched facts (trailing coverage metadata advances cleanly).
          const idle = yield* pollObservationFeedStep({
            scope: workflowScope,
            afterCursor: persistedCursor,
            match: () => true,
          });
          assert.equal(idle.kind, "pending");
          if (idle.kind !== "pending") return yield* Effect.die("Expected pending page");
          assert.isFalse(idle.hasMore);

          const settled = yield* pollObservationFeedStep({
            scope: workflowScope,
            afterCursor: idle.nextCursor,
            match: () => true,
          });
          assert.equal(settled.kind, "pending");
          assert.deepEqual(settled.nextCursor, idle.nextCursor);

          const waiter = yield* Effect.forkScoped(
            waitForObservationFact({
              scope: workflowScope,
              afterCursor: settled.nextCursor,
              match: (fact) => fact.dedupeKey.startsWith("target-"),
            }),
          );
          yield* Effect.yieldNow;

          yield* sink.commit(makeBatch(["target-2"], 2, t1), phase1.version);
          const resumed = yield* Fiber.join(waiter);
          assert.equal(resumed.kind, "matched");
          if (resumed.kind !== "matched") return yield* Effect.die("Expected second matched fact");
          assert.equal(resumed.fact.dedupeKey, "target-2");
          assert.notDeepEqual(resumed.nextCursor, persistedCursor);
        }).pipe(Effect.provide(runtimeLayer)),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "surfaces history_gap explicitly instead of silently skipping gaps when waiting on ObservationChangeFeed",
  () =>
    Effect.gen(function* () {
      yield* seedWorkflowSubscription;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const sink = yield* ObservationFactSink;
          const initial = yield* sink.commit(makeBatch(["before-gap"], 1, t0), null);
          const first = yield* waitForObservationFact({
            scope: workflowScope,
            afterCursor: null,
            match: (fact) => fact.dedupeKey === "before-gap",
          });
          assert.equal(first.kind, "matched");
          if (first.kind !== "matched") return yield* Effect.die("Expected initial match");

          const waiter = yield* Effect.forkScoped(
            waitForObservationFact({
              scope: workflowScope,
              afterCursor: first.nextCursor,
              match: (fact) => fact.dedupeKey === "after-gap",
            }),
          );
          yield* Effect.yieldNow;

          const historyGap = {
            reason: "Upstream event window expired",
            gapFromAt: t0,
            gapThroughAt: t1,
            detectedAt: t1,
          };
          const gapReceipt = yield* sink.commit(
            { ...makeBatch([], 2, t1), historyGap },
            initial.cursor.version,
          );

          const gapResult = yield* Fiber.join(waiter);
          assert.equal(gapResult.kind, "history_gap");
          if (gapResult.kind !== "history_gap") return yield* Effect.die("Expected history_gap");
          assert.deepEqual(gapResult.gap, historyGap);
          assert.isTrue(gapResult.coverage.hasHistoryGap);
          assert.deepEqual(gapResult.coverage.gaps, [historyGap]);
          assert.isNotNull(gapResult.nextCursor);

          yield* sink.commit(makeBatch(["after-gap"], 3, t2), gapReceipt.cursor.version);
          const recovered = yield* waitForObservationFact({
            scope: workflowScope,
            afterCursor: gapResult.nextCursor,
            match: (fact) => fact.dedupeKey === "after-gap",
          });
          assert.equal(recovered.kind, "matched");
          if (recovered.kind !== "matched") return yield* Effect.die("Expected post-gap match");
          assert.equal(recovered.fact.dedupeKey, "after-gap");
        }).pipe(Effect.provide(runtimeLayer)),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "delivers stable milestone id and payload to WorkflowMilestoneFactParticipant without MilestoneHub and rolls back atomically",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(t0));
      const sql = yield* SqlClient.SqlClient;
      const recorded: WorkflowMilestoneFactRecord[] = [];
      const milestoneSubscriptionId = ObservationSubscriptionId.make("workflow-milestones");
      const subscription = yield* createSubscriptionInTx({
        subscriptionId: milestoneSubscriptionId,
        sourceKind: "workflow",
        targetKey: "workflow:milestones",
        credentialScopeKey: "user:workflow",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: t0,
        updatedAt: t0,
      });

      const participant = {
        recordMilestoneInTx: (record: WorkflowMilestoneFactRecord) =>
          Effect.gen(function* () {
            recorded.push(record);
            const cursor = yield* readCursorInTx(milestoneSubscriptionId);
            yield* recordObservationFactInTx({
              subscriptionId: milestoneSubscriptionId,
              expectedSubscriptionVersion: subscription.version,
              dedupeKey: record.milestoneId,
              occurredAt: record.occurredAt,
              receivedAt: record.occurredAt,
              relayReceivedAt: null,
              summaryTitle: `${record.eventType} (${record.workflow})`,
              payload: record.payload,
              createdAt: record.occurredAt,
              cursor: {
                expectedVersion: cursor?.version ?? null,
                cursorValue: record.milestoneId,
                coverageMode: "latest_snapshot",
                coveredFromAt: record.occurredAt,
                coveredThroughAt: record.occurredAt,
                gapReason: null,
                lastSyncAt: record.occurredAt,
              },
            });
          }).pipe(
            Effect.mapError(
              (cause) =>
                new WorkflowMilestoneFactError({
                  message: "Failed to record workflow milestone observation fact.",
                  cause,
                }),
            ),
          ),
      };

      const store = yield* WorkflowStore.WorkflowStore;
      const runInput = {
        runId: "run-1",
        workflow: "deploy",
        version: 1,
        engineTag: "deploy@1",
        idempotencyKey: "key-1",
        input: {} as Schema.Json,
      };
      yield* store
        .runStarted(runInput)
        .pipe(Effect.provideService(WorkflowMilestoneFactParticipant, participant));
      yield* store
        .runStarted(runInput)
        .pipe(Effect.provideService(WorkflowMilestoneFactParticipant, participant));
      yield* store
        .waitOpened({
          runId: "run-1",
          name: "approve",
          workflow: "deploy",
          key: undefined,
          token: "tok-1",
          schemaJson: "{}",
          requestJson: WorkflowStore.jsonText({ title: "Approve deploy?" }),
          watchJson: null,
          deadline: null,
        })
        .pipe(Effect.provideService(WorkflowMilestoneFactParticipant, participant));
      yield* store
        .waitSignalled("run-1", "approve", { expired: false, value: true })
        .pipe(Effect.provideService(WorkflowMilestoneFactParticipant, participant));
      yield* store
        .runPaused("run-1", "waiting on CI")
        .pipe(Effect.provideService(WorkflowMilestoneFactParticipant, participant));
      const pausedRun = yield* store.run("run-1");
      yield* store
        .runBeginResume("run-1", {
          status: "paused",
          pauses: 1,
          updatedAt: pausedRun!.updated_at,
          allowHeld: true,
        })
        .pipe(Effect.provideService(WorkflowMilestoneFactParticipant, participant));
      yield* store
        .runEnded("run-1", "completed", null, { ok: true })
        .pipe(Effect.provideService(WorkflowMilestoneFactParticipant, participant));

      assert.deepStrictEqual(
        recorded.map((entry) => [entry.milestoneId, entry.eventType, entry.workflowRunId]),
        [
          ["workflow.run_started:run-1", "workflow.run_started", "run-1"],
          [`workflow.needs_input:run-1:approve:${t0}`, "workflow.needs_input", "run-1"],
          [`workflow.input_resolved:run-1:approve:${t0}`, "workflow.input_resolved", "run-1"],
          [`workflow.run_paused:run-1:${t0}`, "workflow.run_paused", "run-1"],
          [`workflow.run_resumed:run-1:${t0}`, "workflow.run_resumed", "run-1"],
          ["workflow.run_ended:run-1", "workflow.run_ended", "run-1"],
        ],
      );
      assert.deepStrictEqual(recorded[1]?.payload, {
        id: `workflow.needs_input:run-1:approve:${t0}`,
        occurredAt: t0,
        projectId: null,
        threadId: null,
        parentThreadId: null,
        actor: { type: "system" },
        isSubagentChild: false,
        workflowRunId: "run-1",
        workflow: "deploy",
        runTitle: "deploy key-1",
        parentWorkflowRunId: null,
        type: "workflow.needs_input",
        step: "approve",
        question: "Approve deploy?",
      });

      const endFact = yield* waitForObservationFact({
        scope: {
          consumer: "workflow",
          consumerId: "milestone-reader",
          subscriptionId: milestoneSubscriptionId,
        },
        afterCursor: null,
        match: (fact) => fact.dedupeKey === "workflow.run_ended:run-1",
      });
      assert.equal(endFact.kind, "matched");

      const failingParticipant = {
        recordMilestoneInTx: () =>
          Effect.fail(new WorkflowMilestoneFactError({ message: "milestone commit failure" })),
      };
      const exit = yield* Effect.exit(
        store
          .runStarted({
            runId: "run-rollback",
            workflow: "deploy",
            version: 1,
            engineTag: "deploy@1",
            idempotencyKey: "key-rollback",
            input: {},
          })
          .pipe(Effect.provideService(WorkflowMilestoneFactParticipant, failingParticipant)),
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.isUndefined(yield* store.run("run-rollback"));
      assert.deepStrictEqual(
        yield* sql`SELECT dedupe_key FROM exodus_observation_events WHERE dedupe_key LIKE '%run-rollback%'`,
        [],
      );
    }).pipe(Effect.provide(runtimeLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))),
);
