import { layerLiveDomainEventFixture } from "../../../testkit/execution/liveDomainEventFixture.ts";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings as ContractServerSettings,
} from "@exodus/contracts/host";
import { type OrchestrationProjectShell } from "@exodus/contracts/workspace";
import { ProjectId, ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import { assert, describe, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as Scheduler from "../../../../src/platform/clock/Scheduler.ts";
import * as ServerActivation from "../../../../src/platform/lifecycle/serverActivation.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import * as ProjectSetupScriptRunner from "../../../../src/workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as GitManager from "../../../../src/workspace/source-control/git/workflows/GitManager.ts";
import * as PullRequestService from "../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as TerminalManager from "../../../../src/workspace/terminal/Manager.ts";
import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ThreadSettlementService from "../../../../src/execution/engine/reactions/ThreadSettlementService.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;
const PROJECT_ID = ProjectId.make("settlement-idle-project");

type Candidate = ProjectionStore.ProjectionSettlementCandidate;

function makeCandidate(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell & Candidate> = {},
): Candidate {
  const createdAt = DateTime.makeUnsafe(NOW_MS - 10 * DAY_MS);
  const latestUserMessageAt =
    overrides.latestUserMessageAt ?? DateTime.makeUnsafe(NOW_MS - 3 * DAY_MS);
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
    hasActionableProposedPlan: false,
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
    latestUserMessageAt,
    latestUserAuthoredMessageAt: latestUserMessageAt,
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

const makeIdleHarness = Effect.fn("makeThreadSettlementIdleHarness")(function* (input: {
  readonly withScheduler: boolean;
  readonly settings?: Partial<ContractServerSettings>;
  readonly initialCandidates: ReadonlyArray<Candidate>;
}) {
  const activation = yield* Deferred.make<void>();
  const candidatesRef = yield* Ref.make(input.initialCandidates);
  const candidateReads = yield* Ref.make(0);
  const branchLookups = yield* Ref.make(0);
  const dispatchedSettles = yield* Ref.make<Array<ThreadId>>([]);
  const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const settingsChanges = yield* Queue.unbounded<ContractServerSettings>();
  const mergedPullRequests = yield* Queue.unbounded<PullRequestService.PullRequestMergeEvent>();
  const refreshes = yield* Queue.unbounded<number>();
  const settingsValue: ContractServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    ...input.settings,
  };
  const project: OrchestrationProjectShell = {
    id: PROJECT_ID,
    title: "Project",
    workspaceRoot: "/workspace/project",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-05-01T00:00:00.000Z",
    updatedAt: "2026-05-01T00:00:00.000Z",
  };

  const baseDeps = Layer.mergeAll(
    Layer.mock(ProjectStore.ProjectStoreV2)({
      listShells: () => Effect.succeed([project]),
      getShell: (id) => Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getSettlementCandidates: (threadId) =>
        Ref.update(candidateReads, (n) => n + 1).pipe(
          Effect.andThen(Ref.get(candidatesRef)),
          Effect.map((list) =>
            list.filter(
              (item) =>
                item.settledOverride === null && (threadId === undefined || item.id === threadId),
            ),
          ),
        ),
      getThreadsWithPullRequests: () => Effect.succeed([]),
      getThread: (threadId) =>
        Effect.die(new Error(`Unexpected projection getThread: ${threadId}`)),
    }),
    layerLiveDomainEventFixture(Stream.fromPubSub(domainEvents)),
    Layer.mock(Orchestrator.OrchestratorV2)({
      dispatch: (command) =>
        command.type === "thread.auto-settle"
          ? Ref.update(dispatchedSettles, (ids) => [...ids, command.threadId]).pipe(
              Effect.andThen(
                Ref.update(candidatesRef, (list) =>
                  list.map((c) =>
                    c.id === command.threadId ? { ...c, settledOverride: "settled" as const } : c,
                  ),
                ),
              ),
              Effect.as({ sequence: 2, storedEvents: [] }),
            )
          : Effect.succeed({ sequence: 2, storedEvents: [] }),
    }),
    Layer.mock(TerminalManager.TerminalManager)({
      closeOnSettle: () => Effect.void,
      hasActiveSubprocess: () => Effect.succeed(false),
    }),
    Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
      runForThread: () => Effect.succeed({ status: "no-script" as const }),
    }),
    Layer.mock(GitManager.GitManager)({
      branchPullRequest: () => Ref.update(branchLookups, (n) => n + 1).pipe(Effect.as(null)),
      invalidateStatus: () => Effect.void,
    }),
    Layer.mock(PullRequestService.PullRequestService)({
      summary: () => Effect.die(new Error("Unexpected PR summary call")),
      subscribeMerges: Effect.succeed(Stream.fromQueue(mergedPullRequests)),
      subscribeRefreshes: Stream.fromQueue(refreshes),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(settingsValue),
      subscribeChanges: Effect.succeed(Stream.fromQueue(settingsChanges)),
    }),
    Layer.succeed(ServerActivation.ServerActivation, Deferred.await(activation)),
    Layer.succeed(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size).fill(4)),
    ),
    FileSystem.layerNoop({ exists: () => Effect.succeed(false) }),
    Path.layer,
  );

  const serviceLayer = input.withScheduler
    ? Layer.effect(
        ThreadSettlementService.ThreadSettlementServiceV2,
        ThreadSettlementService.make,
      ).pipe(Layer.provide(baseDeps), Layer.provide(Scheduler.layer))
    : Layer.effect(
        ThreadSettlementService.ThreadSettlementServiceV2,
        ThreadSettlementService.make,
      ).pipe(Layer.provide(baseDeps));

  return {
    activation,
    candidateReads,
    branchLookups,
    dispatchedSettles,
    layer: input.withScheduler ? Layer.merge(serviceLayer, Scheduler.layer) : serviceLayer,
  };
});

const advanceSeconds = Effect.fn("advanceSettlementSeconds")(function* (seconds: number) {
  for (let elapsed = 0; elapsed < seconds; elapsed += 5) {
    yield* TestClock.adjust("5 seconds");
  }
});

describe("ThreadSettlementService idle scheduling", () => {
  it.effect.each([{ withScheduler: false }, { withScheduler: true }])(
    "produces zero polling wakeups over 65+ seconds when empty or auto-settlement disabled (withScheduler=$withScheduler)",
    ({ withScheduler }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MS);
          const harness = yield* makeIdleHarness({
            withScheduler,
            settings: { sidebarAutoSettleAfterDays: null, sidebarAutoSettleOnMerge: false },
            initialCandidates: [],
          });

          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
            yield* service.start();
            yield* Deferred.succeed(harness.activation, undefined);
            yield* TestClock.adjust("1 millis");
            yield* service.drain;

            yield* Ref.set(harness.candidateReads, 0);
            yield* Ref.set(harness.branchLookups, 0);

            yield* advanceSeconds(75);
            yield* service.drain;

            assert.strictEqual(yield* Ref.get(harness.candidateReads), 0);
            assert.strictEqual(yield* Ref.get(harness.branchLookups), 0);
          }).pipe(Effect.provide(harness.layer));
        }),
      ),
  );

  it.effect.each([{ withScheduler: false }, { withScheduler: true }])(
    "sleeps with zero wakeups until concrete inactivity deadline at +70s, settles once, and returns to 0 wakeups (withScheduler=$withScheduler)",
    ({ withScheduler }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MS);
          const inactiveMessageAt = DateTime.makeUnsafe(NOW_MS - DAY_MS + 70_000);
          const harness = yield* makeIdleHarness({
            withScheduler,
            settings: { sidebarAutoSettleAfterDays: 1, sidebarAutoSettleOnMerge: false },
            initialCandidates: [
              makeCandidate("idle-thread", {
                latestUserMessageAt: inactiveMessageAt,
                latestUserAuthoredMessageAt: inactiveMessageAt,
              }),
            ],
          });

          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
            yield* service.start();
            yield* Deferred.succeed(harness.activation, undefined);
            yield* TestClock.adjust("1 millis");
            yield* service.drain;

            assert.deepStrictEqual(yield* Ref.get(harness.dispatchedSettles), []);
            yield* Ref.set(harness.candidateReads, 0);

            // Advance 65 seconds before the 70s inactivity deadline: 0 wakeups expected.
            yield* advanceSeconds(65);
            yield* service.drain;
            assert.strictEqual(yield* Ref.get(harness.candidateReads), 0);
            assert.deepStrictEqual(yield* Ref.get(harness.dispatchedSettles), []);

            // Advance past the concrete 70s inactivity deadline: wakes and settles once.
            yield* TestClock.adjust("6 seconds");
            yield* service.drain;
            assert.deepStrictEqual(yield* Ref.get(harness.dispatchedSettles), [
              ThreadId.make("idle-thread"),
            ]);

            // Once settled, no periodic polling occurs over another 75+ seconds.
            yield* Ref.set(harness.candidateReads, 0);
            yield* advanceSeconds(75);
            yield* service.drain;
            assert.strictEqual(yield* Ref.get(harness.candidateReads), 0);
          }).pipe(Effect.provide(harness.layer));
        }),
      ),
  );

  it.effect.each([{ withScheduler: false }, { withScheduler: true }])(
    "sleeps with zero wakeups until concrete snooze deadline at +70s, wakes at expiry, and returns to 0 wakeups (withScheduler=$withScheduler)",
    ({ withScheduler }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MS);
          const snoozeDeadline = NOW_MS + 70_000;
          const harness = yield* makeIdleHarness({
            withScheduler,
            settings: { sidebarAutoSettleAfterDays: 1, sidebarAutoSettleOnMerge: false },
            initialCandidates: [
              makeCandidate("snoozed-thread", {
                snoozedUntil: DateTime.makeUnsafe(snoozeDeadline),
                snoozedAt: DateTime.makeUnsafe(NOW_MS - 1_000),
              }),
            ],
          });

          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
            yield* service.start();
            yield* Deferred.succeed(harness.activation, undefined);
            yield* TestClock.adjust("1 millis");
            yield* service.drain;

            yield* Ref.set(harness.candidateReads, 0);

            // Advance 65 seconds before the 70s snooze expiry: 0 wakeups expected.
            yield* advanceSeconds(65);
            yield* service.drain;
            assert.strictEqual(yield* Ref.get(harness.candidateReads), 0);

            // Advance past the concrete 70s expiry: wakes once to re-evaluate snooze deadline.
            yield* TestClock.adjust("6 seconds");
            yield* service.drain;
            assert.isAtLeast(yield* Ref.get(harness.candidateReads), 1);

            // Next inactivity threshold is 1 day later, so zero wakeups occur over another 75+ seconds.
            yield* Ref.set(harness.candidateReads, 0);
            yield* advanceSeconds(75);
            yield* service.drain;
            assert.strictEqual(yield* Ref.get(harness.candidateReads), 0);
          }).pipe(Effect.provide(harness.layer));
        }),
      ),
  );
});
