import { layerLiveDomainEventFixture } from "../../../../testkit/execution/liveDomainEventFixture.ts";
import {
  SourceControlProviderKind,
  type PullRequestRef,
  type PullRequestSummary,
  type ThreadPullRequestKey,
  type ThreadPullRequestLink,
  type ThreadPullRequestSnapshot,
} from "@exodus/contracts/workspace";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionDomainEvent } from "@exodus/contracts/execution";
import { assert, describe, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as Scheduler from "../../../../../src/platform/clock/Scheduler.ts";
import * as ServerActivation from "../../../../../src/platform/lifecycle/serverActivation.ts";
import * as GitManager from "../../../../../src/workspace/source-control/git/workflows/GitManager.ts";
import * as PullRequestService from "../../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import {
  PullRequestSharedObservation,
  makePullRequestSharedObservation,
} from "../../../../../src/workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import { ThreadLinkWrites } from "../../../../../src/execution/commands/thread/threadLinks.ts";
import * as ProjectionStore from "../../../../../src/execution/projection/ProjectionStore.ts";
import { pullRequestPorts } from "../../../../../src/execution/threads/sourceControlThreadPortLive.ts";
import * as PullRequestSyncReactor from "../../../../../src/workspace/source-control/pull-request/sync/PullRequestSyncReactor.ts";
import { type PullRequestTestThread } from "../../../../testkit/execution/pullRequestFixtures.ts";

const NOW = "2026-08-28T12:00:00.000Z";
const PROJECT_ID = ProjectId.make("idle-sync-project");
const testCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(2));

function makeLink(
  number: number,
  snapshot: Partial<ThreadPullRequestSnapshot> | null = null,
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "owner/repository",
    number,
    url: `https://github.com/owner/repository/pull/${number}`,
    source: "manual",
    linkedAt: "2026-08-10T00:00:00.000Z",
    snapshot:
      snapshot === null
        ? null
        : {
            state: "open",
            title: "Pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: NOW,
            syncedAt: NOW,
            ...snapshot,
          },
    stack: null,
  };
}

function makeThread(
  id: string,
  overrides: Partial<PullRequestTestThread> = {},
): PullRequestTestThread {
  return {
    id: ThreadId.make(id),
    projectId: PROJECT_ID,
    title: id,
    modelSelection: {
      instanceId: ProviderInstanceId.make("pi"),
      model: "openai/gpt-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    latestUserMessageAt: "2026-08-20T00:00:00.000Z",
    ...overrides,
  };
}

const makeIdleHarness = Effect.fn("makePullRequestSyncIdleHarness")(function* (input: {
  readonly withScheduler: boolean;
  readonly initialThreads: ReadonlyArray<PullRequestTestThread>;
  readonly summaryState?: () => "open" | "merged";
}) {
  const activation = yield* Deferred.make<void>();
  const threadsRef = yield* Ref.make(input.initialThreads);
  const domainEvents = yield* Queue.unbounded<ExecutionDomainEvent>();
  const stateChanges = yield* Queue.unbounded<ThreadPullRequestKey>();
  const snapshotReads = yield* Ref.make(0);
  const summaryCalls = yield* Ref.make<Array<PullRequestRef>>([]);

  const baseDeps = Layer.mergeAll(
    Layer.effect(PullRequestSharedObservation, makePullRequestSharedObservation()),
    Layer.mock(PullRequestService.PullRequestService)({
      withSharedProjectReads: (effect) => effect,
      batchesReads: () => Effect.succeed(true),
      summary: (ref) =>
        Ref.update(summaryCalls, (calls) => [...calls, ref]).pipe(
          Effect.as({
            provider: SourceControlProviderKind.make("github"),
            projectId: ref.projectId,
            repository: ref.repository,
            number: ref.number,
            title: "Pull request",
            url: `https://github.com/${ref.repository}/pull/${ref.number}`,
            state: input.summaryState?.() ?? "merged",
            headBranch: "feature",
            baseBranch: "main",
            updatedAt: NOW,
            mergedAt: (input.summaryState?.() ?? "merged") === "merged" ? NOW : null,
          } satisfies PullRequestSummary),
        ),
      stack: () => Effect.succeed(null),
      invalidate: () => Effect.void,
      subscribeStateChanges: Effect.succeed(Stream.fromQueue(stateChanges)),
    }),
    Layer.mock(GitManager.GitManager)({
      subscribePullRequestStateChanges: Effect.succeed(Stream.empty),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThreadsWithPullRequests: (threadId) =>
        Ref.update(snapshotReads, (n) => n + 1).pipe(
          Effect.andThen(Ref.get(threadsRef)),
          Effect.map((threads) =>
            threads
              .filter(
                (thread) =>
                  (threadId === undefined || thread.id === threadId) &&
                  thread.archivedAt === null &&
                  thread.pullRequests.length > 0,
              )
              .map((thread) => ({
                id: thread.id,
                projectId: thread.projectId,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: thread.id,
                },
                settledOverride: thread.settledOverride,
                settledAt: thread.settledAt === null ? null : DateTime.makeUnsafe(thread.settledAt),
                pullRequests: thread.pullRequests,
              })),
          ),
        ),
    }),
    layerLiveDomainEventFixture(Stream.fromQueue(domainEvents)),
    Layer.succeed(ThreadLinkWrites, (command) =>
      command.type === "thread.pull-request-link.sync"
        ? Ref.update(threadsRef, (threads) =>
            threads.map((thread) =>
              thread.id !== command.threadId
                ? thread
                : {
                    ...thread,
                    pullRequests: thread.pullRequests.map((link) =>
                      link.number === command.number
                        ? {
                            ...link,
                            snapshot: command.snapshot ?? link.snapshot,
                            stack: command.stack ?? link.stack,
                          }
                        : link,
                    ),
                  },
            ),
          ).pipe(Effect.as({ sequence: 1, storedEvents: [] }))
        : Effect.succeed({
            sequence: 1,
            storedEvents: [],
          }),
    ),
    Layer.succeed(ServerActivation.ServerActivation, Deferred.await(activation)),
    Layer.succeed(SecureRandom.SecureRandom, testCrypto),
  );

  const reactorLayer = input.withScheduler
    ? PullRequestSyncReactor.layer.pipe(
        Layer.provide(pullRequestPorts),
        Layer.provide(baseDeps),
        Layer.provide(Scheduler.layer),
      )
    : PullRequestSyncReactor.layer.pipe(Layer.provide(pullRequestPorts), Layer.provide(baseDeps));

  return {
    activation,
    threadsRef,
    domainEvents,
    snapshotReads,
    summaryCalls,
    layer: input.withScheduler ? Layer.merge(reactorLayer, Scheduler.layer) : reactorLayer,
  };
});

const advanceSecondsNoWake = Effect.fn("advanceSecondsNoWake")(function* (seconds: number) {
  for (let elapsed = 0; elapsed < seconds; elapsed += 5) {
    yield* TestClock.adjust("5 seconds");
  }
});

describe("PullRequestSyncReactor idle scheduling", () => {
  it.effect.each([{ withScheduler: false }, { withScheduler: true }])(
    "produces zero wakeups over 65+ seconds when empty or only finalized/settled PRs exist (withScheduler=$withScheduler)",
    ({ withScheduler }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW));
          const settledOpen = makeThread("settled", {
            settledOverride: "settled",
            settledAt: NOW,
            pullRequests: [makeLink(10, { state: "open" })],
          });
          const mergedFinal = makeThread("merged", {
            pullRequests: [makeLink(11, { state: "merged", mergedAt: NOW })],
          });
          const harness = yield* makeIdleHarness({
            withScheduler,
            initialThreads: [settledOpen, mergedFinal],
          });

          yield* Effect.gen(function* () {
            const reactor = yield* PullRequestSyncReactor.PullRequestSyncReactor;
            yield* reactor.start();
            yield* Deferred.succeed(harness.activation, undefined);
            yield* TestClock.adjust("1 millis");
            yield* reactor.drain;

            yield* Ref.set(harness.snapshotReads, 0);
            yield* Ref.set(harness.summaryCalls, []);

            yield* advanceSecondsNoWake(75);
            yield* reactor.drain;

            assert.strictEqual(yield* Ref.get(harness.snapshotReads), 0);
            assert.deepStrictEqual(yield* Ref.get(harness.summaryCalls), []);
          }).pipe(Effect.provide(harness.layer));
        }),
      ),
  );

  it.effect.each([{ withScheduler: false }, { withScheduler: true }])(
    "wakes on link event, syncs merged snapshot, and returns to zero wakeups over 65+ seconds (withScheduler=$withScheduler)",
    ({ withScheduler }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW));
          const harness = yield* makeIdleHarness({
            withScheduler,
            initialThreads: [],
            summaryState: () => "merged",
          });

          yield* Effect.gen(function* () {
            const reactor = yield* PullRequestSyncReactor.PullRequestSyncReactor;
            yield* reactor.start();
            yield* Deferred.succeed(harness.activation, undefined);
            yield* TestClock.adjust("1 millis");
            yield* reactor.drain;

            yield* Ref.set(harness.snapshotReads, 0);
            yield* advanceSecondsNoWake(70);
            yield* reactor.drain;
            assert.strictEqual(yield* Ref.get(harness.snapshotReads), 0);

            const unsynced = makeLink(42, null);
            const threadId = ThreadId.make("active-link");
            yield* Ref.set(harness.threadsRef, [
              makeThread(threadId, { pullRequests: [unsynced] }),
            ]);
            yield* Queue.offer(harness.domainEvents, {
              type: "thread.pull-request-link-updated",
              id: EventId.make("evt-link-42"),
              threadId,
              runId: RunId.make("run-link-42"),
              messageId: MessageId.make("msg-link-42"),
              occurredAt: DateTime.makeUnsafe(NOW),
              payload: unsynced,
            } as unknown as ExecutionDomainEvent);
            yield* TestClock.adjust("1 millis");
            yield* reactor.drain;
            assert.strictEqual((yield* Ref.get(harness.summaryCalls)).length, 1);

            yield* Ref.set(harness.snapshotReads, 0);
            yield* Ref.set(harness.summaryCalls, []);
            yield* advanceSecondsNoWake(75);
            yield* reactor.drain;

            assert.strictEqual(yield* Ref.get(harness.snapshotReads), 0);
            assert.deepStrictEqual(yield* Ref.get(harness.summaryCalls), []);
          }).pipe(Effect.provide(harness.layer));
        }),
      ),
  );
});
