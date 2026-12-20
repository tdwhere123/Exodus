import { layerLiveDomainEventFixture } from "../../../../testkit/execution/liveDomainEventFixture.ts";
import {
  SourceControlProviderKind,
  type OrchestrationProjectShell,
} from "@exodus/contracts/workspace";
import {
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionDomainEvent, ExecutionThreadShell } from "@exodus/contracts/execution";
import { assert, describe, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as BackgroundPolicy from "../../../../../src/host/perception/BackgroundPolicy.ts";
import * as Scheduler from "../../../../../src/platform/clock/Scheduler.ts";
import * as ServerActivation from "../../../../../src/platform/lifecycle/serverActivation.ts";
import * as ProjectStore from "../../../../../src/workspace/project/store/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as GitManager from "../../../../../src/workspace/source-control/git/workflows/GitManager.ts";
import * as PullRequestService from "../../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import { ThreadLinkWrites } from "../../../../../src/execution/commands/thread/threadLinks.ts";
import * as ProjectionStore from "../../../../../src/execution/projection/ProjectionStore.ts";
import { pullRequestPorts } from "../../../../../src/execution/threads/sourceControlThreadPortLive.ts";
import * as ThreadPullRequestService from "../../../../../src/workspace/source-control/pull-request/sync/ThreadPullRequestService.ts";

const makeService = ThreadPullRequestService.make.pipe(Effect.provide(pullRequestPorts));

const NOW = "2026-09-01T12:00:00.000Z";
const PROJECT_ID = ProjectId.make("pr-idle-project");

function makeProject(): OrchestrationProjectShell {
  return {
    id: PROJECT_ID,
    title: "Project",
    workspaceRoot: "/workspace/project",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: NOW,
  };
}

function makeThreadShell(
  id: string,
  overrides: Partial<ExecutionThreadShell> = {},
): ExecutionThreadShell {
  const createdAt = DateTime.makeUnsafe(NOW);
  return {
    id: ThreadId.make(id),
    projectId: PROJECT_ID,
    title: id,
    providerInstanceId: ProviderInstanceId.make("pi"),
    modelSelection: { instanceId: ProviderInstanceId.make("pi"), model: "openai/gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make(id),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: createdAt,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const makeIdleHarness = Effect.fn("makeThreadPullRequestIdleHarness")(function* (input: {
  readonly withScheduler: boolean;
  readonly opportunistic: boolean;
  readonly initialThreads: ReadonlyArray<ExecutionThreadShell>;
}) {
  const activation = yield* Deferred.make<void>();
  const threadsRef = yield* Ref.make(input.initialThreads);
  const domainEvents = yield* Queue.unbounded<ExecutionDomainEvent>();
  const snapshotReads = yield* Ref.make(0);
  const branchLookups = yield* Ref.make(0);

  const deps = Layer.mergeAll(
    layerLiveDomainEventFixture(Stream.fromQueue(domainEvents)),
    Layer.succeed(ThreadLinkWrites, () => Effect.succeed({ sequence: 2, storedEvents: [] })),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getPullRequestSnapshot: ({ threadId }) =>
        Ref.update(snapshotReads, (n) => n + 1).pipe(
          Effect.andThen(Ref.get(threadsRef)),
          Effect.map((threads) => ({
            schemaVersion: 2,
            snapshotSequence: 1,
            threads: threads.filter((t) => threadId === undefined || t.id === threadId),
            archivedThreads: [],
          })),
        ),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      listShells: () => Effect.succeed([makeProject()]),
      getShell: () => Effect.succeedSome(makeProject()),
    }),
    Layer.mock(GitManager.GitManager)({
      branchPullRequest: () => Ref.update(branchLookups, (n) => n + 1).pipe(Effect.as(null)),
    }),
    Layer.mock(PullRequestService.PullRequestService)({
      notifyLinkedThreadsChanged: Effect.void,
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: () =>
        Effect.succeed({
          canonicalKey: "github.com/acme/project",
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: "git@github.com:acme/project.git",
          },
          provider: SourceControlProviderKind.make("github"),
          owner: "acme",
          name: "project",
        }),
    }),
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunOpportunisticWork: Effect.succeed(input.opportunistic),
    }),
    Layer.succeed(ServerActivation.ServerActivation, Deferred.await(activation)),
    Layer.succeed(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size).fill(3)),
    ),
    FileSystem.layerNoop({}),
    Path.layer,
  );

  return {
    activation,
    threadsRef,
    domainEvents,
    snapshotReads,
    branchLookups,
    layer: input.withScheduler ? Layer.merge(deps, Scheduler.layer) : deps,
  };
});

const advanceSeconds = Effect.fn("advanceSeconds")(function* (seconds: number) {
  for (let elapsed = 0; elapsed < seconds; elapsed += 5) {
    yield* TestClock.adjust("5 seconds");
  }
});

describe("ThreadPullRequestService idle scheduling", () => {
  it.effect.each([
    { withScheduler: false, opportunistic: false, label: "paused background work" },
    { withScheduler: true, opportunistic: false, label: "paused background work" },
    { withScheduler: false, opportunistic: true, label: "no unsettled branch threads" },
    { withScheduler: true, opportunistic: true, label: "no unsettled branch threads" },
  ])(
    "produces zero wakeups over 65+ seconds when $label (withScheduler=$withScheduler)",
    ({ withScheduler, opportunistic }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW));
          const thread = opportunistic
            ? makeThreadShell("branchless", { branch: null })
            : makeThreadShell("open-branch", { branch: "feature/idle" });
          const harness = yield* makeIdleHarness({
            withScheduler,
            opportunistic,
            initialThreads: [thread],
          });

          yield* Effect.gen(function* () {
            const service = yield* makeService;
            yield* service.start();
            yield* Deferred.succeed(harness.activation, undefined);
            yield* TestClock.adjust("1 millis");
            yield* service.drain;

            yield* Ref.set(harness.snapshotReads, 0);
            yield* Ref.set(harness.branchLookups, 0);

            yield* advanceSeconds(75);
            yield* service.drain;

            assert.strictEqual(yield* Ref.get(harness.snapshotReads), 0);
            assert.strictEqual(yield* Ref.get(harness.branchLookups), 0);
          }).pipe(Effect.provide(harness.layer));
        }),
      ),
  );

  it.effect.each([{ withScheduler: false }, { withScheduler: true }])(
    "wakes on checkpoint.captured turn event and returns to zero idle wakeups over 65+ seconds (withScheduler=$withScheduler)",
    ({ withScheduler }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW));
          const harness = yield* makeIdleHarness({
            withScheduler,
            opportunistic: true,
            initialThreads: [],
          });

          yield* Effect.gen(function* () {
            const service = yield* makeService;
            yield* service.start();
            yield* Deferred.succeed(harness.activation, undefined);
            yield* TestClock.adjust("1 millis");
            yield* service.drain;

            yield* Ref.set(harness.snapshotReads, 0);
            yield* advanceSeconds(70);
            yield* service.drain;
            assert.strictEqual(yield* Ref.get(harness.snapshotReads), 0);

            const activeThread = makeThreadShell("turn-branch", { branch: "feature/turn-end" });
            yield* Ref.set(harness.threadsRef, [activeThread]);
            yield* Queue.offer(harness.domainEvents, {
              type: "checkpoint.captured",
              id: EventId.make("evt-checkpoint-1"),
              threadId: activeThread.id,
              occurredAt: DateTime.makeUnsafe(NOW),
            } as unknown as ExecutionDomainEvent);
            yield* TestClock.adjust("1 millis");
            yield* service.drain;

            assert.strictEqual(yield* Ref.get(harness.branchLookups), 1);

            // Settle/clear branch, settle Scheduler's invalidation tick, then confirm zero idle wakeups.
            yield* Ref.set(harness.threadsRef, [
              makeThreadShell("turn-branch", {
                branch: "feature/turn-end",
                settledOverride: "settled",
                settledAt: DateTime.makeUnsafe(NOW),
              }),
            ]);
            yield* TestClock.adjust("2 seconds");
            yield* service.drain;
            yield* Ref.set(harness.snapshotReads, 0);
            yield* Ref.set(harness.branchLookups, 0);

            yield* advanceSeconds(75);
            yield* service.drain;

            assert.strictEqual(yield* Ref.get(harness.snapshotReads), 0);
            assert.strictEqual(yield* Ref.get(harness.branchLookups), 0);
          }).pipe(Effect.provide(harness.layer));
        }),
      ),
  );
});
