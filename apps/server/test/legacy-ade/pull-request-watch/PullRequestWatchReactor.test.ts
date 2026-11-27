import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  PullRequestDetail,
  SourceControlProviderKind,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts/workspace";
import type { OrchestrationV2ServerCommand } from "@exodus/contracts/execution";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as AuthorizationFixture from "../../access/session/Authorization.testkit.ts";
import {
  PullRequestSharedObservation,
  makePullRequestSharedObservation,
  type PullRequestObservationFact,
} from "../../../src/workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import * as PullRequestService from "../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as PullRequestWatchReactor from "../../../src/legacy-ade/pull-request-watch/PullRequestWatchReactor.ts";

const NOW = "2026-11-26T10:00:00.000Z";
const STARTED_AT = "2026-11-26T09:50:00.000Z";

type WatchSyncCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "thread.pull-request-watch.sync" }
>;

const testRandom = SecureRandom.make((size) => new Uint8Array(size).fill(7));

function makeWatch(overrides: Partial<ThreadPullRequestWatch> = {}): ThreadPullRequestWatch {
  return {
    startedAt: STARTED_AT,
    headSha: "sha-1",
    failedChecks: [],
    passed: false,
    passedChecks: [],
    conflicting: false,
    awaitingBaseline: "all",
    checksPending: true,
    remarksThrough: STARTED_AT,
    remarkIds: [],
    wakes: 0,
    ...overrides,
  };
}

function makeWatchLink(
  number: number,
  watch: ThreadPullRequestWatch = makeWatch(),
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "owner/repo",
    number,
    url: `https://github.com/owner/repo/pull/${number}`,
    source: "agent",
    linkedAt: STARTED_AT,
    snapshot: null,
    stack: null,
    watch,
  };
}

function makeDetail(number: number, overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    provider: SourceControlProviderKind.make("github"),
    capabilities: {
      diff: true,
      comment: true,
      actions: [],
      mergeMethods: [],
      search: false,
      checksAlwaysReport: true,
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    viewerPermissions: {
      actions: [],
      comment: true,
      resolve: true,
      verdicts: [],
      requestReviewers: false,
    },
    projectId: ProjectId.make("project-watch-test"),
    projectTitle: "Watch test",
    workspaceRoot: "/workspace/watch",
    repository: "owner/repo",
    number,
    url: `https://github.com/owner/repo/pull/${number}`,
    title: `PR #${number}`,
    body: "",
    author: null,
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    rebaseRequired: false,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    headBranch: `feat-${number}`,
    headSha: "sha-1",
    baseBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [{ name: "ci", status: "pending", description: null, url: null, required: true }],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    ...overrides,
  };
}

const makeWatchHarness = Effect.fn("makePullRequestWatchTestHarness")(function* (options: {
  readonly initialThreads: ReadonlyArray<ProjectionStore.ProjectionThreadPullRequests>;
  readonly onDetail: (number: number) => PullRequestDetail;
}) {
  const threadsRef = yield* Ref.make(options.initialThreads);
  const detailCallsRef = yield* Ref.make<Array<number>>([]);
  const dispatchesRef = yield* Ref.make<Array<WatchSyncCommand>>([]);

  const layer = PullRequestWatchReactor.layer.pipe(
    Layer.provideMerge(AuthorizationFixture.layer),
    Layer.provideMerge(
      Layer.effect(PullRequestSharedObservation, makePullRequestSharedObservation()),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(SecureRandom.SecureRandom, testRandom),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadsWithPullRequests: (threadId) =>
            Ref.get(threadsRef).pipe(
              Effect.map((threads) =>
                threadId === undefined ? threads : threads.filter((t) => t.id === threadId),
              ),
            ),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          dispatch: (command) => {
            if (command.type !== "thread.pull-request-watch.sync") {
              return Effect.die(new Error(`Unexpected command: ${command.type}`));
            }
            return Ref.update(dispatchesRef, (items) => [...items, command]).pipe(
              Effect.andThen(
                Ref.update(threadsRef, (threads) =>
                  threads.map((thread) =>
                    thread.id !== command.threadId
                      ? thread
                      : {
                          ...thread,
                          pullRequests: (thread.pullRequests ?? []).map((link) =>
                            link.number !== command.number
                              ? link
                              : {
                                  ...link,
                                  ...(command.watch === null
                                    ? { watch: undefined }
                                    : { watch: command.watch }),
                                },
                          ),
                        },
                  ),
                ),
              ),
              Effect.as({ sequence: 1, storedEvents: [] }),
            );
          },
        }),
        Layer.mock(PullRequestService.PullRequestService)({
          watchFingerprint: () => Effect.succeed(null),
          invalidate: () => Effect.void,
          detail: (ref) =>
            Ref.update(detailCallsRef, (calls) => [...calls, ref.number]).pipe(
              Effect.as(options.onDetail(ref.number)),
            ),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreadsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      ),
    ),
  );

  return { layer, threadsRef, detailCallsRef, dispatchesRef };
});

describe("PullRequestWatchReactor", () => {
  it.effect(
    "shares host detail reads between a watched thread and standalone observer while observer-only targets emit Phase A facts with zero wakes",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        let pr7Status: "pending" | "failure" = "pending";
        let pr9Status: "pending" | "success" = "pending";
        const pr9DetailCalls: Array<number> = [];
        const pr7ObserverFacts: Array<PullRequestObservationFact> = [];
        const pr9ObserverFacts: Array<PullRequestObservationFact> = [];

        const nativeThread: ProjectionStore.ProjectionThreadPullRequests = {
          id: ThreadId.make("thread:native-watch"),
          projectId: AuthorizationFixture.projectA,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: ThreadId.make("thread:native-watch"),
          },
          settledOverride: null,
          settledAt: null,
          pullRequests: [makeWatchLink(7)],
        };

        const harness = yield* makeWatchHarness({
          initialThreads: [nativeThread],
          onDetail: (number) =>
            makeDetail(number, {
              checks: [
                { name: "ci", status: pr7Status, description: null, url: null, required: true },
              ],
            }),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          const observation = yield* PullRequestSharedObservation;
          const streamFiber = yield* observation.streamFacts.pipe(
            Stream.take(3),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          yield* reactor.registerWatchObserver({
            subscriberId: "obs:pr7-shared",
            target: { host: "github.com", repository: "owner/repo", number: 7 },
            projectId: AuthorizationFixture.projectA,
            onFact: (fact) => {
              pr7ObserverFacts.push(fact);
            },
          });

          yield* reactor.registerWatchObserver({
            subscriberId: "obs:pr9-botless",
            target: { host: "github.com", repository: "owner/repo", number: 9 },
            credentialOrProjectScope: "botless-watch-scope",
            readDetail: (target) =>
              Effect.sync(() => {
                pr9DetailCalls.push(target.number);
                return makeDetail(target.number, {
                  checks: [
                    { name: "ci", status: pr9Status, description: null, url: null, required: true },
                  ],
                });
              }),
            onFact: (fact) => {
              pr9ObserverFacts.push(fact);
            },
          });

          // Pass 1 establishes baselines.
          yield* reactor.sweep;
          assert.deepStrictEqual(yield* Ref.get(harness.detailCallsRef), [7]);
          assert.deepStrictEqual(pr9DetailCalls, [9]);

          // Advance past SWEEP_MINUTES & transition PR #7 to failure and PR #9 to success.
          pr7Status = "failure";
          pr9Status = "success";
          yield* TestClock.adjust("2 minutes");
          yield* reactor.sweep;

          // PR #7 only performed ONE detail read per sweep, shared with obs:pr7-shared.
          assert.deepStrictEqual(yield* Ref.get(harness.detailCallsRef), [7, 7]);
          assert.deepStrictEqual(pr9DetailCalls, [9, 9]);
          assert.strictEqual(pr7ObserverFacts.length, 1);
          assert.isTrue(
            pr7ObserverFacts[0]!.changes.some((change) => change.kind === "checks-failed"),
          );
          assert.strictEqual(pr9ObserverFacts.length, 1);
          assert.isTrue(
            pr9ObserverFacts[0]!.changes.some((change) => change.kind === "checks-passed"),
          );

          // Botless observer PR #9 never dispatches a thread wake command.
          const dispatches = yield* Ref.get(harness.dispatchesRef);
          assert.isTrue(dispatches.every((cmd) => cmd.number === 7));
          assert.strictEqual(dispatches.filter((cmd) => cmd.wake !== undefined).length, 1);

          yield* Fiber.join(streamFiber);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("commits a live Exodus watch update without a native wake command", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW));
      const id = AuthorizationFixture.threadId;
      const projectId = AuthorizationFixture.projectA;
      const harness = yield* makeWatchHarness({
        initialThreads: [
          {
            id,
            projectId,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
            settledOverride: null,
            settledAt: null,
            pullRequests: [makeWatchLink(11, makeWatch({ awaitingBaseline: "checks" }))],
          },
        ],
        onDetail: (number) => makeDetail(number, { mergeability: "conflicting" }),
      });
      yield* Effect.gen(function* () {
        yield* AuthorizationFixture.seedMainBot();
        yield* AuthorizationFixture.grantProject("req-live-watch-grant", {
          botId: AuthorizationFixture.botId,
          projectId,
        });
        const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
        yield* reactor.sweep;
        const [command] = yield* Ref.get(harness.dispatchesRef);
        assert.isTrue(command?.watch?.conflicting);
        assert.isUndefined(command?.wake);
        assert.deepEqual(yield* reactor.wakeSuppressions(), []);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "commits Phase A watch baseline & observation facts while suppressing Phase B wakes when grant revoked, binding invalidated, or Bot archived",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        let prState: "open" | "merged" = "open";
        let checkStatus: "pending" | "failure" | "success" = "pending";
        let headSha = "sha-1";

        const exodusThread: ProjectionStore.ProjectionThreadPullRequests = {
          id: AuthorizationFixture.threadId,
          projectId: AuthorizationFixture.projectA,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: AuthorizationFixture.threadId,
          },
          settledOverride: null,
          settledAt: null,
          pullRequests: [makeWatchLink(11)],
        };

        const harness = yield* makeWatchHarness({
          initialThreads: [exodusThread],
          onDetail: (number) =>
            makeDetail(number, {
              state: prState,
              headSha,
              ...(prState === "merged" ? { mergedAt: NOW, mergeCommitSha: "merge-sha" } : {}),
              checks: [
                { name: "ci", status: checkStatus, description: null, url: null, required: true },
              ],
            }),
        });

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          const observation = yield* PullRequestSharedObservation;

          yield* AuthorizationFixture.seedMainBot();
          yield* AuthorizationFixture.grantProject("req-watch-grant-1", {
            botId: AuthorizationFixture.botId,
            projectId: AuthorizationFixture.projectA,
          });

          const streamedFacts: Array<PullRequestObservationFact> = [];
          const collectFiber = yield* observation.streamFacts.pipe(
            Stream.runForEach((fact) => Effect.sync(() => void streamedFacts.push(fact))),
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          // Sweep 1: initial pending baseline while authorized -> no wake yet.
          yield* reactor.sweep;
          assert.strictEqual((yield* Ref.get(harness.dispatchesRef)).length, 1);
          assert.strictEqual((yield* reactor.wakeSuppressions()).length, 0);

          // Revoke project grant, then CI fails -> Phase A baseline + fact commit, Phase B wake SUPPRESSED!
          yield* AuthorizationFixture.revokeProject("req-watch-revoke-1", {
            botId: AuthorizationFixture.botId,
            projectId: AuthorizationFixture.projectA,
            expectedVersion: 1,
          });
          checkStatus = "failure";
          yield* TestClock.adjust("2 minutes");
          yield* reactor.sweep;

          const afterRevoke = yield* Ref.get(harness.dispatchesRef);
          const revokeCmd = afterRevoke.at(-1)!;
          assert.isUndefined(revokeCmd.wake);
          assert.deepStrictEqual(revokeCmd.watch?.failedChecks, ["ci"]);
          assert.isTrue(
            streamedFacts.some((f) => f.changes.some((c) => c.kind === "checks-failed")),
          );

          // Re-grant project, then invalidate binding -> push new head & checks pass -> Phase A commits, Phase B SUPPRESSED!
          yield* AuthorizationFixture.grantProject("req-watch-grant-2", {
            botId: AuthorizationFixture.botId,
            projectId: AuthorizationFixture.projectA,
            expectedVersion: 2,
          });
          yield* sql`
            UPDATE exodus_execution_bindings
            SET status = 'invalidated', invalidation_reason = 'test_invalidation'
            WHERE thread_id = ${AuthorizationFixture.threadId}
          `;
          headSha = "sha-2";
          checkStatus = "success";
          yield* TestClock.adjust("10 minutes");
          yield* reactor.sweep;

          const afterInvalidate = yield* Ref.get(harness.dispatchesRef);
          const invalidateCmd = afterInvalidate.at(-1)!;
          assert.isUndefined(invalidateCmd.wake);
          assert.strictEqual(invalidateCmd.watch?.headSha, "sha-2");
          assert.strictEqual(invalidateCmd.watch?.passed, true);

          // Restore binding, archive Bot, then PR merges -> Phase A ends watch (watch: null) & emits merged fact, Phase B wake SUPPRESSED!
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
          prState = "merged";
          yield* TestClock.adjust("10 minutes");
          yield* reactor.sweep;

          const afterArchive = yield* Ref.get(harness.dispatchesRef);
          const archiveCmd = afterArchive.at(-1)!;
          assert.isUndefined(archiveCmd.wake);
          assert.isNull(archiveCmd.watch);
          assert.isTrue(streamedFacts.some((f) => f.terminalReason === "merged"));

          const suppressions = yield* reactor.wakeSuppressions();
          assert.strictEqual(suppressions.length, 3);
          assert.isTrue(suppressions.some((s) => s.reason === "binding_invalidated"));
          assert.isTrue(suppressions.some((s) => s.reason === "bot_not_active"));

          yield* Fiber.interrupt(collectFiber);
        }).pipe(Effect.provide(harness.layer));
      }),
  );
});
