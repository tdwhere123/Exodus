import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import {
  PullRequestOperationError,
  type PullRequestCheck,
  type PullRequestComment,
  type PullRequestDetail,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EffectWorker from "../../../../src/execution/engine/effects/EffectWorker.ts";
import * as EventSink from "../../../../src/execution/engine/commit/EventSink.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as PullRequestWatchReactor from "../../../../src/legacy-ade/pull-request-watch/PullRequestWatchReactor.ts";
import { PULL_REQUEST_WATCH_WAKE_LIMIT } from "../../../../src/legacy-ade/pull-request-watch/pullRequestWatch.ts";
import * as PullRequestService from "../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as PullRequestSharedObservation from "../../../../src/workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import {
  layerTest,
  modelSelection,
  seedProject,
  watchedPullRequestDetail,
} from "../runtimeLayer.testkit.ts";

it.layer(layerTest)("OrchestrationV2LayerLive lifecycle - pull request watch delivery", (it) => {
  it.effect.each([
    ["an idle", false],
    ["a busy", true],
  ] as const)(
    "wakes %s thread once for a pass that changed several of its pull requests",
    ([, busy]) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make(`runtime-pull-request-watch-pass-${busy}`);
        const projectId = ProjectId.make(`pr-watch-pass-project-${busy}`);
        yield* seedProject({
          projectId,
          title: "Watch pass",
          workspaceRoot: "/workspace/watch-pass",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-pass-create-${busy}`),
          threadId,
          projectId,
          title: "Watch pass",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const numbers = [12, 13, 14];
        for (const number of numbers) {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`pr-watch-pass-start-${busy}-${number}`),
            threadId,
            host: "github.com",
            repository: "pingdotgg/t3code",
            number,
            watching: true,
            link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
          });
        }
        if (busy) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("pr-watch-pass-busy"),
            threadId,
            messageId: MessageId.make("pr-watch-pass-busy"),
            text: "Keep this run active.",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          });
        }
        let status: "pending" | "failure" = "pending";
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.fresh(PullRequestSharedObservation.layer),
          Layer.mock(PullRequestService.PullRequestService)({
            detail: (input) =>
              Effect.sync(() => ({
                ...watchedPullRequestDetail({
                  projectId,
                  number: input.number,
                  at: "2026-10-02T12:00:00.000Z",
                }),
                headSha: `head${input.number}`,
                checks: [{ name: "test", status, description: null, url: null, required: true }],
              })),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
          }),
        );

        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
        yield* reactor.sweep;
        status = "failure";
        yield* reactor.sweep;
        const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
        const wakes = messages.filter((message) => message.notification !== undefined);
        const stamps = wakes.map(({ notification }) =>
          notification?.source.kind === "monitor"
            ? [notification.source.pullRequest, ...(notification.source.otherPullRequests ?? [])]
                .map((stamp) => stamp?.number)
                .toSorted()
            : [],
        );
        assert.deepEqual(stamps, [numbers]);
        for (const number of numbers) assert.include(wakes[0]!.text, `#${number}`);
        if (!busy) return;

        // A pull request unwatched while the wake waited leaves it; the others still start.
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-pass-stop-12"),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 12,
          watching: false,
        });
        const active = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("pr-watch-pass-interrupt"),
          threadId,
          runId: active.id,
        });
        yield* orchestrator.resumeQueuedRuns;
        const paused = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(paused.runs.find((run) => run.userMessageId === wakes[0]!.id)?.status, "queued");
        const pause = paused.thread.queuePause!;
        assert.isNotNull(pause.hold);
        const resume = {
          type: "queue.resume",
          commandId: CommandId.make("pr-watch-pass-resume"),
          threadId,
          expectedPauseVersion: pause.version,
        } as const;
        yield* orchestrator.dispatch(resume);
        const after = yield* orchestrator.getThreadProjection(threadId);
        const woken = after.messages.find((message) => message.id === wakes[0]!.id)!;
        assert.notInclude(woken.text, "#12");
        for (const number of [13, 14]) assert.include(woken.text, `#${number}`);
        assert.equal(
          after.runs.find((run) => run.userMessageId === woken.id)?.status,
          "starting",
        );
      }),
  );

  it.effect(
    "records when a watched PR's checks finish, unless a push cleared that during the read",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("runtime-pull-request-watch-quiet");
        const projectId = ProjectId.make("pr-watch-quiet-project");
        yield* seedProject({
          projectId,
          title: "Watch quiet",
          workspaceRoot: "/workspace/watch-quiet",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-watch-quiet-create"),
          threadId,
          projectId,
          title: "Watch quiet",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        // Two watches, as with a stack, so news on both wakes the thread once for both.
        for (const number of [17, 18]) {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`pr-watch-quiet-start-${number}`),
            threadId,
            host: "github.com",
            repository: "pingdotgg/t3code",
            number,
            watching: true,
            link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
          });
        }

        let e2e: PullRequestCheck["status"] = "pending";
        let comments: ReadonlyArray<PullRequestComment> = [];
        let gate: {
          readonly started: Deferred.Deferred<void>;
          readonly release: Deferred.Deferred<void>;
        } | null = null;
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.fresh(PullRequestSharedObservation.layer),
          Layer.mock(PullRequestService.PullRequestService)({
            detail: (input) =>
              Effect.gen(function* () {
                if (gate !== null) {
                  yield* Deferred.succeed(gate.started, undefined);
                  yield* Deferred.await(gate.release);
                }
                return {
                  ...watchedPullRequestDetail({
                    projectId,
                    number: input.number,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  checks: [
                    { name: "test", status: "failure" as const, description: null, url: null },
                    { name: "e2e", status: e2e, description: null, url: null },
                  ],
                };
              }),
            activity: () =>
              Effect.sync(() => ({
                comments,
                commentCount: comments.length,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              })),
          }),
        );
        const summaries = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
        );
        const checksPending = Effect.map(orchestrator.getThreadShell(threadId), (thread) => {
          const answers = (thread?.pullRequests ?? []).map((link) => link.watch?.checksPending);
          assert.lengthOf(answers, 2);
          assert.strictEqual(answers[0], answers[1]);
          return answers[0];
        });

        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
        yield* reactor.sweep;
        assert.deepEqual(yield* summaries, []);
        assert.isTrue(yield* checksPending);
        const reopen = (id: string) =>
          orchestrator.dispatch({
            type: "thread.pull-request-watch.checks-reopen",
            commandId: CommandId.make(`pr-watch-quiet-${id}`),
            threadId,
          });
        // A push forgets a running answer too, so a read begun before it cannot settle it.
        yield* reopen("push-pending");
        assert.isUndefined(yield* checksPending);

        e2e = "success";
        yield* TestClock.adjust("10 minutes");
        yield* reactor.sweep;
        assert.deepEqual(yield* summaries, ["#17: checks finished; #18: checks finished"]);
        assert.isFalse(yield* checksPending);

        // A push clears the answer while a read with news is in flight. That read's answer is the
        // old head's, so the answer stays cleared while its news still wakes the agent.
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        gate = { started, release };
        comments = [
          {
            id: "comment-1",
            kind: "issue-comment",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Looks good once CI passes.",
            createdAt: "2999-01-01T00:00:00.000Z",
            url: null,
            path: null,
            reviewState: null,
          },
        ];
        yield* TestClock.adjust("10 minutes");
        const inFlight = yield* reactor.sweep.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(started);
        yield* reopen("push");
        // Another push before the watch read again finds nothing to clear, which is fine.
        yield* reopen("push-again");
        gate = null;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(inFlight);
        assert.lengthOf(yield* summaries, 2);
        assert.isUndefined(yield* checksPending);

        // The next sweep reads it again though nothing on the host changed.
        yield* TestClock.adjust("2 minutes");
        yield* reactor.sweep;
        assert.isFalse(yield* checksPending);
      }),
  );

  it.effect.each(["pending", "action-required"] as const)("recovers %s watches", (initialStatus) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make(`runtime-pull-request-watch-owed-${initialStatus}`);
      const projectId = ProjectId.make(`pr-watch-owed-project-${initialStatus}`);
      yield* seedProject({
        projectId,
        title: "Watch owed",
        workspaceRoot: "/workspace/watch-owed",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-owed-create-${initialStatus}`),
        threadId,
        projectId,
        title: "Watch owed",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = (on: boolean, id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-owed-${initialStatus}-${id}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 12,
          watching: on,
          link: { url: "https://github.com/pingdotgg/t3code/pull/12", source: "agent" },
        });
      yield* watch(true, "start");

      let remainingStatus: "pending" | "action-required" | "success" = initialStatus;
      const approval = initialStatus === "action-required";
      const runUrl = "https://github.com/pingdotgg/t3code/actions/runs/123";
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 12,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha: "ad70160aaa",
              checks: ["lint", "test"].map((name) => ({
                name,
                status: name === "test" ? remainingStatus : ("success" as const),
                description: null,
                url: name === "test" ? `${runUrl}/job/7` : null,
                required: name === "lint",
              })),
            })),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const summaries = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
      );

      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* reactor.sweep;
      yield* worker.drain();
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.[
          approval ? "awaitingApproval" : "owedChecks"
        ],
        approval ? [runUrl] : ["test"],
      );
      // The fresh reactor reloads the nonempty obligation from the persisted watch.
      const restarted = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      // A new watch on the same pull request knows what the last one told, and that its checks
      // were still running. A finished answer may be an older head's, so it reads again.
      yield* watch(false, "stop");
      yield* watch(true, "again");
      assert.strictEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.checksPending,
        approval ? undefined : true,
      );
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.[
          approval ? "awaitingApproval" : "owedChecks"
        ],
        approval ? [runUrl] : ["test"],
      );
      remainingStatus = "success";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.owedChecks,
        [],
      );
      yield* watch(false, "end");
    }),
  );

  // regression: #21155 comment wake budget pauses comment wakes without losing watch state
  it.effect("a watch that reaches the comment limit pauses comment wakes while continuing to watch", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-limit");
      const projectId = ProjectId.make("pr-watch-limit-project");
      yield* seedProject({
        projectId,
        title: "Watch limit",
        workspaceRoot: "/workspace/watch-limit",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-limit-create"),
        threadId,
        projectId,
        title: "Watch limit",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 13 };
      const watch = (id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-limit-${id}`),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/13", source: "agent" },
        });
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0],
      );
      yield* watch("start");
      const started = (yield* watchOf)?.watch;
      assert.isDefined(started);
      if (started === undefined) return;
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("pr-watch-limit-told"),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: {
          ...started,
          headSha: "abc1234def",
          passed: true,
          passedChecks: ["lint"],
          wakes: PULL_REQUEST_WATCH_WAKE_LIMIT - 1,
        },
      });

      let status: "pending" | "success" = "pending";
      const commentAt = DateTime.formatIso(
        DateTime.add(DateTime.makeUnsafe(started.startedAt), { seconds: 1 }),
      );
      const extraCommentAt = DateTime.formatIso(
        DateTime.add(DateTime.makeUnsafe(started.startedAt), { seconds: 2 }),
      );
      const comments = [
        {
          id: "reviewer-comment",
          kind: "issue-comment" as const,
          author: { login: "reviewer", name: null, avatarUrl: null },
          body: "One more thing.",
          createdAt: commentAt,
          url: "https://github.com/pingdotgg/t3code/pull/13#comment",
          path: null,
          reviewState: null,
        },
      ];
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({ projectId, number: 13, at: commentAt }),
              checks: [{ name: "lint", status, description: null, url: null, required: true }],
            })),
          activity: () =>
            Effect.sync(() => ({
              comments: [...comments],
              commentCount: comments.length,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            })),
        }),
      );
      const summaries = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* reactor.sweep;
      const atLimit = yield* watchOf;
      assert.isDefined(atLimit?.watch);
      assert.isFalse(atLimit?.watch?.passed);
      assert.equal(atLimit?.watch?.wakes, PULL_REQUEST_WATCH_WAKE_LIMIT);
      assert.deepEqual(yield* summaries, ["#13: new comments"]);

      // A further comment-only update advances observation without emitting another wake.
      comments.push({
        id: "reviewer-comment-after-limit",
        kind: "issue-comment" as const,
        author: { login: "reviewer", name: null, avatarUrl: null },
        body: "Still commenting.",
        createdAt: extraCommentAt,
        url: "https://github.com/pingdotgg/t3code/pull/13#comment-2",
        path: null,
        reviewState: null,
      });
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      const paused = yield* watchOf;
      assert.isDefined(paused?.watch);
      assert.equal(paused?.watch?.wakes, PULL_REQUEST_WATCH_WAKE_LIMIT);
      assert.deepEqual(paused?.watch?.remarkIds, ["reviewer-comment-after-limit"]);
      assert.deepEqual(yield* summaries, ["#13: new comments"]);

      // Non-comment progress resets the comment wake budget while the same watch stays active.
      status = "success";
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      assert.equal((yield* watchOf)?.watch?.wakes, 0);
      assert.deepEqual(yield* summaries, [
        "#13: new comments",
        "#13: checks passed",
      ]);
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-limit-end"),
        threadId,
        ...key,
        watching: false,
      });
    }),
  );

  // regression: #23701 a head no check runs on never woke the watch
  it.effect("wakes once when no checks report on the head, without saying they passed", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-no-checks");
      const projectId = ProjectId.make("pr-watch-no-checks-project");
      yield* seedProject({
        projectId,
        title: "Watch no checks",
        workspaceRoot: "/workspace/watch-no-checks",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-no-checks-create"),
        threadId,
        projectId,
        title: "Watch no checks",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 14 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-no-checks-start"),
        threadId,
        ...key,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/14", source: "agent" },
      });

      // A docs-only push that path filters keep every workflow off.
      let headSha = "6074dd48ff";
      let checks: PullRequestDetail["checks"] = [];
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 14,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha,
              checks,
            })),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const wakes = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) =>
          messages.filter(
            (message) => message.notification !== undefined && message.notification !== null,
          ),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      const anHourOfSweeps = Effect.gen(function* () {
        for (let pass = 0; pass < 6; pass++) {
          yield* reactor.sweep;
          yield* TestClock.adjust("10 minutes");
        }
        yield* reactor.sweep;
      });

      yield* anHourOfSweeps;
      const told = yield* wakes;
      assert.equal(told.length, 1, "one wake for a head with no checks");
      assert.notMatch(told[0]!.text, /\bpass/i);
      assert.notEqual(told[0]!.notification?.outcome, "completed");

      // An empty read on a head whose checks were seen is a failed read, not "no checks".
      headSha = "7777777777";
      checks = [{ name: "lint", status: "pending", description: null, url: null, required: true }];
      // Without a fingerprint, a quiet pull request is read again only once the reread is due.
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      checks = [];
      yield* anHourOfSweeps;
      assert.equal((yield* wakes).length, 1);

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-no-checks-end"),
        threadId,
        ...key,
        watching: false,
      });
    }),
  );

  it.effect(
    "reads a watched pull request when the host reports a change, and wakes once per change",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("runtime-pull-request-watch-host-event");
        const projectId = ProjectId.make("pr-watch-host-event-project");
        yield* seedProject({
          projectId,
          title: "Watch host events",
          workspaceRoot: "/workspace/watch-host-event",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-watch-host-event-create"),
          threadId,
          projectId,
          title: "Watch host events",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = { host: "github.com", repository: "pingdotgg/t3code", number: 15 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-host-event-start"),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/15", source: "agent" },
        });

        let checks: PullRequestDetail["checks"] = [
          { name: "lint", status: "pending", description: null, url: null, required: true },
        ];
        let fingerprints = 0;
        const events = yield* Queue.unbounded<void>();
        const following = yield* Deferred.make<void>();
        const detailReads = yield* Queue.unbounded<void>();
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.fresh(PullRequestSharedObservation.layer),
          Layer.mock(PullRequestService.PullRequestService)({
            detail: () =>
              Queue.offer(detailReads, undefined).pipe(
                Effect.as({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 15,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  headSha: "aaaaaaaaaa",
                  checks,
                }),
              ),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
            // A fresh fingerprint every time, so every pass reads the detail.
            watchFingerprint: () =>
              Effect.sync(() => ({ status: String(++fingerprints), remarks: "" })),
            invalidate: () => Effect.void,
            changes: () =>
              Stream.fromEffectDrain(Deferred.succeed(following, undefined)).pipe(
                Stream.concat(Stream.fromQueue(events)),
              ),
          }),
        );
        const wakes = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) =>
            messages.filter(
              (message) => message.notification !== undefined && message.notification !== null,
            ),
        );
        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* reactor.start();
        // The feed starts after the first sweep has read the pull request.
        yield* Deferred.await(following);
        yield* Queue.take(detailReads);

        checks = [
          { name: "lint", status: "failure", description: null, url: null, required: true },
        ];
        yield* Queue.offer(events, undefined);
        // The clock never moves, so no sweep can be the one that reads the failure.
        yield* Queue.take(detailReads);
        // Nothing new: this read must compare against the watch the last one recorded.
        yield* Queue.offer(events, undefined);
        yield* Queue.take(detailReads);
        // A sweep waits for the change read in flight.
        yield* reactor.sweep;
        yield* worker.drain();
        const woken = yield* wakes;
        assert.lengthOf(woken, 1);
        assert.include(woken[0]!.notification?.summary ?? "", "failed");

        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-host-event-end"),
          threadId,
          ...key,
          watching: false,
        });
      }),
  );

  it.effect(
    "reads a pull request when its watch starts, so checks that pass before a sweep wake",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const threadId = ThreadId.make("runtime-pull-request-watch-start-read");
        const projectId = ProjectId.make("pr-watch-start-read-project");
        yield* seedProject({
          projectId,
          title: "Watch start read",
          workspaceRoot: "/workspace/watch-start-read",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-watch-start-read-create"),
          threadId,
          projectId,
          title: "Watch start read",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });

        let checks: PullRequestDetail["checks"] = [
          { name: "lint", status: "pending", description: null, url: null, required: true },
        ];
        const detailReads = yield* Queue.unbounded<void>();
        const watchListings = yield* Queue.unbounded<void>();
        const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>({ replay: 16 });
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.fresh(PullRequestSharedObservation.layer),
          Layer.mock(PullRequestService.PullRequestService)({
            // Earlier tests can leave watches in other projects; only this one's reads count.
            detail: (input) =>
              (input.projectId === projectId
                ? Queue.offer(detailReads, undefined)
                : Effect.void
              ).pipe(
                Effect.as({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 16,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  headSha: "bbbbbbbbbb",
                  checks,
                }),
              ),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
            invalidate: () => Effect.void,
            changes: () => Stream.never,
          }),
          // Each subscriber reads every event, as each event sink stream does, and replay means one
          // that subscribes late misses none.
          Layer.mock(Orchestrator.OrchestratorV2)({
            dispatch: orchestrator.dispatch,
            streamDomainEvents: Stream.fromPubSub(domainEvents),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadsWithPullRequests: (id) =>
              projections
                .getThreadsWithPullRequests(id)
                .pipe(Effect.tap(() => Queue.offer(watchListings, undefined))),
          }),
        );
        const wakes = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) =>
            messages.filter(
              (message) => message.notification !== undefined && message.notification !== null,
            ),
        );
        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* reactor.start();
        // The first sweep listed watches before this one existed, so it cannot be the read below.
        yield* Queue.take(watchListings);

        const key = { host: "github.com", repository: "pingdotgg/t3code", number: 16 };
        const started = yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-start-read-start"),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/16", source: "agent" },
        });
        yield* PubSub.publishAll(
          domainEvents,
          started.storedEvents.map((stored) => stored.event),
        );
        // The clock never moves, so no sweep can be the read that sees the checks running.
        yield* Queue.take(detailReads);

        checks = [
          { name: "lint", status: "success", description: null, url: null, required: true },
        ];
        // A sweep waits for the watch-start read in flight.
        yield* reactor.sweep;
        yield* worker.drain();
        const woken = yield* wakes;
        assert.lengthOf(woken, 1);
        assert.equal(woken[0]!.notification?.summary, "#16: checks passed");

        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-start-read-end"),
          threadId,
          ...key,
          watching: false,
        });
        yield* worker.drain();
      }),
  );

  it.effect("wakes for checks that complete after the no-checks notice on the same head", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-late-checks");
      const projectId = ProjectId.make("pr-watch-late-checks-project");
      yield* seedProject({
        projectId,
        title: "Watch late checks",
        workspaceRoot: "/workspace/watch-late-checks",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-late-checks-create"),
        threadId,
        projectId,
        title: "Watch late checks",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 14 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-late-checks-start"),
        threadId,
        ...key,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/14", source: "agent" },
      });

      const headSha = "6074dd48ff";
      let checks: PullRequestDetail["checks"] = [];
      let activityUnavailable = false;
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 14,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha,
              checks,
            })),
          activity: () =>
            activityUnavailable
              ? Effect.die("comments unavailable")
              : Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
        }),
      );
      const wakes = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) =>
          messages.filter(
            (message) => message.notification !== undefined && message.notification !== null,
          ),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const sweep = reactor.sweep.pipe(Effect.andThen(worker.drain()));
      yield* sweep;
      assert.lengthOf(yield* wakes, 0);
      yield* TestClock.adjust("20 minutes");
      yield* sweep;
      const noChecks = yield* wakes;
      assert.lengthOf(noChecks, 1);
      assert.include(noChecks[0]!.text, "No checks have reported");
      assert.equal(noChecks[0]!.notification?.outcome, "updated");

      checks = [{ name: "lint", status: "pending", description: null, url: null, required: true }];
      yield* TestClock.adjust("10 minutes");
      yield* sweep;
      assert.lengthOf(yield* wakes, 1);

      activityUnavailable = true;
      checks = [{ name: "lint", status: "success", description: null, url: null, required: true }];
      yield* TestClock.adjust("10 minutes");
      yield* sweep;
      const completed = yield* wakes;
      assert.lengthOf(completed, 2);
      assert.equal(completed[1]!.notification?.summary, "#14: checks passed");
      assert.include(completed[1]!.text, "All 1 required check passed on 6074dd4.");
      assert.equal(completed[1]!.notification?.outcome, "completed");

      yield* TestClock.adjust("1 hour");
      yield* sweep;
      const settled = yield* wakes;
      assert.lengthOf(settled, 2);
      assert.lengthOf(
        settled.filter((message) => message.text.includes("No checks have reported")),
        1,
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-late-checks-end"),
        threadId,
        ...key,
        watching: false,
      });
      yield* worker.drain();
    }),
  );

  it.effect.each([true, false])(
    "reads a quiet head when its no-checks notice comes due (fingerprint: %s)",
    (fingerprinted) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make(`runtime-pull-request-watch-due-${fingerprinted}`);
        const projectId = ProjectId.make(`pr-watch-due-project-${fingerprinted}`);
        yield* seedProject({
          projectId,
          title: "Watch no-checks deadline",
          workspaceRoot: "/workspace/watch-due",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-due-create-${fingerprinted}`),
          threadId,
          projectId,
          title: "Watch no-checks deadline",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = { host: "github.com", repository: "pingdotgg/t3code", number: 14 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-due-start-${fingerprinted}`),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/14", source: "agent" },
        });

        let reads = 0;
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.fresh(PullRequestSharedObservation.layer),
          Layer.mock(PullRequestService.PullRequestService)({
            // The host reports the same fingerprint throughout, so only the deadline can prompt a read.
            watchFingerprint: () =>
              Effect.succeed(fingerprinted ? { status: "quiet", remarks: "none" } : null),
            invalidate: () => Effect.void,
            detail: () =>
              Effect.sync(() => {
                reads++;
                return {
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 14,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  headSha: "6074dd48ff",
                  checks: [],
                };
              }),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
          }),
        );
        const wakes = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) =>
            messages.filter((message) => message.text.includes("No checks have reported")),
        );
        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const sweep = reactor.sweep.pipe(Effect.andThen(worker.drain()));

        yield* sweep;
        yield* TestClock.adjust("10 minutes");
        yield* sweep;
        assert.lengthOf(yield* wakes, 0);

        yield* TestClock.adjust("6 minutes");
        yield* sweep;
        const told = yield* wakes;
        assert.lengthOf(told, 1);
        assert.include(told[0]!.text, "after 16 minutes");

        // The notice clears the deadline, so the watch returns to its quiet cadence.
        const readsAfterNotice = reads;
        yield* TestClock.adjust("2 minutes");
        yield* sweep;
        assert.equal(reads, readsAfterNotice);
        assert.lengthOf(yield* wakes, 1);

        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-due-end-${fingerprinted}`),
          threadId,
          ...key,
          watching: false,
        });
        yield* worker.drain();
      }),
  );

  it.effect.each([true, false])(
    "rereads pending checks only on a fingerprint change when it covers them (covers: %s)",
    (coversDetail) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make(`runtime-pull-request-watch-covers-${coversDetail}`);
        const projectId = ProjectId.make(`pr-watch-covers-project-${coversDetail}`);
        yield* seedProject({
          projectId,
          title: "Watch pending checks",
          workspaceRoot: "/workspace/watch-covers",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-covers-create-${coversDetail}`),
          threadId,
          projectId,
          title: "Watch pending checks",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = { host: "gitlab.com", repository: "acme/web", number: 15 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-covers-start-${coversDetail}`),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://gitlab.com/acme/web/-/merge_requests/15", source: "agent" },
        });

        let reads = 0;
        let status = "running";
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.fresh(PullRequestSharedObservation.layer),
          Layer.mock(PullRequestService.PullRequestService)({
            watchFingerprint: () => Effect.sync(() => ({ status, remarks: "none", coversDetail })),
            invalidate: () => Effect.void,
            detail: (input) =>
              Effect.sync(() => {
                // Watches left by earlier cases in this layer are swept too.
                if (input.projectId === projectId) reads++;
                return {
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 15,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  headSha: "6074dd48ff",
                  checks: [
                    {
                      name: "lint",
                      status: "pending",
                      description: null,
                      url: null,
                      required: true,
                    },
                  ],
                };
              }),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
          }),
        );
        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const sweep = reactor.sweep.pipe(Effect.andThen(worker.drain()));

        yield* sweep;
        yield* TestClock.adjust("2 minutes");
        yield* sweep;
        assert.equal(reads, coversDetail ? 1 : 2);

        status = "passed";
        yield* TestClock.adjust("2 minutes");
        yield* sweep;
        assert.equal(reads, coversDetail ? 2 : 3);

        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-covers-end-${coversDetail}`),
          threadId,
          ...key,
          watching: false,
        });
        yield* worker.drain();
      }),
  );

  // regression: #21155 watching a pull request again repeated news the thread already got
  it.effect("watching a dismissed stack layer again keeps what its last watch told", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-dismissed");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-dismissed-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-dismissed-project"),
        title: "Watch dismissed",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 14 };
      const url = "https://github.com/pingdotgg/t3code/pull/14";
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch,
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("pr-watch-dismissed-link"),
        threadId,
        ...key,
        url,
        source: "stack",
      });
      const watching = (on: boolean, id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-dismissed-${id}`),
          threadId,
          ...key,
          watching: on,
          link: { url, source: "agent" },
        });
      yield* watching(true, "start");
      const started = yield* watchOf;
      assert.isDefined(started);
      if (started === undefined) return;
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("pr-watch-dismissed-told"),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: { ...started, headSha: "abc1234def", passed: true, passedChecks: ["lint"] },
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.unlink",
        commandId: CommandId.make("pr-watch-dismissed-unlink"),
        threadId,
        ...key,
      });
      yield* watching(true, "again");
      const again = yield* watchOf;
      assert.equal(again?.headSha, "abc1234def");
      assert.isTrue(again?.passed);
      yield* watching(false, "end");
    }),
  );

  it.effect("persists each merge queue removal wake across reactor restarts", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("queue-removal-watch");
      const projectId = ProjectId.make("queue-removal-project");
      yield* seedProject({
        projectId,
        title: "Queue removal",
        workspaceRoot: "/workspace/watch",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("queue-removal-create"),
        threadId,
        projectId,
        title: "Queue removal",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("queue-removal-start"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 7,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" },
      });
      let removal: PullRequestDetail["mergeQueueRemoval"];
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          watchFingerprint: () =>
            Effect.succeed({ status: removal?.id ?? "green", remarks: "none" }),
          invalidate: () => Effect.void,
          detail: () =>
            Effect.succeed({
              ...watchedPullRequestDetail({ projectId, number: 7, at: "2026-10-02T12:00:00.000Z" }),
              checks: [{ name: "lint", status: "success", description: null, url: null }],
              ...(removal === undefined ? {} : { mergeQueueRemoval: removal }),
            }),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* reactor.sweep;
      yield* worker.drain();
      removal = {
        id: "first",
        removedAt: "2000-01-01T00:00:00Z",
        reason: "Required checks failed",
      };
      yield* reactor.sweep;
      yield* worker.drain();
      const persisted = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.equal(persisted?.mergeQueueRemovalId, "first");
      const restarted = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* worker.drain();
      removal = { ...removal, id: "second" };
      yield* restarted.sweep;
      yield* worker.drain();
      yield* restarted.sweep;
      yield* worker.drain();
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      const removals = messages.filter(
        (message) => message.notification?.summary === "#7: removed from merge queue",
      );
      assert.lengthOf(removals, 2);
      for (const message of removals) {
        assert.equal(message.notification?.outcome, "failed");
        assert.include(message.text, "Required checks failed");
      }
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch
          ?.mergeQueueRemovalId,
        "second",
      );
    }),
  );

  it.effect.each([
    "single page",
    "paginated",
    "page failure",
    "repeated cursor",
    "missing comments",
    "thread list truncated",
    "hidden reply",
  ])("wakes a watched thread once: %s", (mode) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make(`runtime-pull-request-watch-wake-${mode}`);
      const projectId = ProjectId.make(`pr-watch-wake-project-${mode}`);
      yield* seedProject({
        projectId,
        title: "Watch wake",
        workspaceRoot: "/workspace/watch",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-wake-create-${mode}`),
        threadId,
        projectId,
        title: "Watch wake",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const url = "https://github.com/pingdotgg/t3code/pull/7";
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make(`pr-watch-wake-link-${mode}`),
        threadId,
        ...key,
        url,
        source: "agent",
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`pr-watch-wake-start-${mode}`),
        threadId,
        ...key,
        watching: true,
      });

      const at = "2026-10-02T12:00:00.000Z";
      const detail = watchedPullRequestDetail({ projectId, number: key.number, at });
      const initialWatch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.isDefined(initialWatch);
      const remark: PullRequestComment = {
        id: "review-1",
        kind: "review-comment",
        author: { login: "reviewer", name: null, avatarUrl: null },
        body: "One more thing.",
        createdAt: "2999-01-01T00:00:03.000Z",
        url: null,
        path: "src/index.ts",
        reviewState: null,
      };
      const firstTen = Array.from({ length: 10 }, (_, index) => ({
        ...remark,
        id: `old-${index}`,
        createdAt: "1900-01-01T00:00:00.000Z",
      }));
      const eleventh = {
        ...remark,
        id: "reply-11",
        body: "Eleventh reply.",
        createdAt: "2999-01-01T00:00:01.000Z",
      };
      const twelfth = {
        ...remark,
        id: "reply-12",
        body: "Twelfth reply.",
        createdAt: "2999-01-01T00:00:02.000Z",
      };
      const incomplete = mode !== "single page" && mode !== "paginated" && mode !== "hidden reply";
      let recovering = false;
      let pagesRead = 0;
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(PullRequestService.PullRequestService)({
              detail: () => Effect.succeed(detail),
              activity: () =>
                Effect.succeed({
                  comments:
                    mode === "single page"
                      ? [remark]
                      : [...firstTen, { ...remark, kind: "issue-comment" }],
                  commentCount: mode === "single page" ? 1 : 13,
                  commentsTruncated: mode !== "single page",
                  reviewThreadsTruncated: mode === "thread list truncated" && !recovering,
                  reviewThreads:
                    mode === "single page"
                      ? []
                      : [
                          {
                            id: "review-thread",
                            path: "src/index.ts",
                            line: 1,
                            side: "right",
                            isResolved: false,
                            isOutdated: false,
                            comments: firstTen,
                            commentCount: mode === "hidden reply" ? 13 : 12,
                            nextCommentsCursor: "after-10",
                          },
                        ],
                  commits: [],
                }),
              threadComments: (input) => {
                pagesRead += 1;
                assert.equal(input.threadId, "review-thread");
                if (input.cursor === "after-10") {
                  return Effect.succeed({ comments: [eleventh], nextCursor: "after-11" });
                }
                assert.equal(input.cursor, "after-11");
                if (!recovering && mode === "page failure") {
                  return Effect.fail(
                    new PullRequestOperationError({
                      operation: "threadComments",
                      detail: "Page unavailable",
                    }),
                  );
                }
                if (!recovering && mode === "repeated cursor") {
                  return Effect.succeed({ comments: [eleventh], nextCursor: "after-11" });
                }
                if (!recovering && mode === "missing comments") {
                  return Effect.succeed({ comments: [], nextCursor: null });
                }
                return Effect.succeed({
                  comments: [eleventh, twelfth],
                  nextCursor: null,
                  ...(mode === "hidden reply" ? { hiddenCount: 1 } : {}),
                });
              },
            }),
          ),
        ),
      );
      if (incomplete) {
        yield* reactor.sweep;
        const held = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
        assert.equal(held?.remarksThrough, initialWatch?.remarksThrough);
        assert.deepEqual(held?.remarkIds, initialWatch?.remarkIds);
        assert.deepEqual(held?.failedChecks, ["lint"]);
        const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
        assert.deepEqual(messages, []);
        yield* TestClock.adjust("1 millis");
        recovering = true;
      }
      yield* reactor.sweep;
      const pagesBefore = pagesRead;
      yield* reactor.sweep;
      assert.equal(pagesRead, pagesBefore);

      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(
        messages.flatMap((message) =>
          message.notification === undefined ? [] : [message.notification.summary],
        ),
        ["#7: new comments"],
      );
      if (mode !== "single page") {
        const wake = messages.at(-1);
        assert.include(wake?.text ?? "", "3 new comments");
        assert.include(wake?.text ?? "", "Eleventh reply.");
        assert.include(wake?.text ?? "", "Twelfth reply.");
      }
      const watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.equal(watch?.remarksThrough, remark.createdAt);
      assert.deepEqual(watch?.remarkIds, [remark.id]);
      assert.deepEqual(
        { headSha: watch?.headSha, failedChecks: watch?.failedChecks, wakes: watch?.wakes },
        { headSha: "abc1234def", failedChecks: ["lint"], wakes: 1 },
      );
    }),
  );

  const createWatchedThread = Effect.fnUntraced(function* (name: string, reopened = false) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`pr-wake-${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`${threadId}-create`),
      threadId,
      projectId: ProjectId.make(`${threadId}-project`),
      title: "Watch wake",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: process.cwd(),
    });
    const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`${threadId}-watch`),
      threadId,
      ...key,
      watching: true,
      link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" },
    });
    let watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
    assert.isDefined(watch);
    const snapshotSyncedAt = reopened
      ? DateTime.formatIso(yield* DateTime.now)
      : "2026-10-02T12:00:00.000Z";
    if (reopened) {
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make(`${threadId}-end-watch`),
        threadId,
        ...key,
        startedAt: watch.startedAt,
        watch: null,
      });
      yield* TestClock.adjust("1 millis");
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`${threadId}-rewatch`),
        threadId,
        ...key,
        watching: true,
      });
      watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.isDefined(watch);
    }
    return { threadId, key, watch, snapshotSyncedAt };
  });

  it.effect.each([
    "unwatch",
    "unlink",
    "new watch",
    "merged",
    "closed",
    "newer head",
    "comments then newer head",
    "comment limit",
    "still watching",
    "closed notice",
    "closed notice unlinked and relinked",
    "reopened",
  ] as const)("revalidates a queued pull-request wake before promotion: %s", (mode) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const { threadId, key, watch, snapshotSyncedAt } = yield* createWatchedThread(
        `queued-${mode}`,
        mode === "reopened",
      );
      const finalNotice =
        mode === "closed notice" || mode === "closed notice unlinked and relinked";
      const deliverable =
        mode === "still watching" ||
        mode === "closed notice" ||
        mode === "reopened" ||
        mode === "comments then newer head" ||
        mode === "comment limit";
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}-active`),
        threadId,
        messageId: MessageId.make(`${threadId}-active`),
        text: "Active work",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      const wakeMessageId = MessageId.make(`${threadId}-wake`);
      const recordedWatch = { ...watch, headSha: "abc123", wakes: 1 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make(`${threadId}-wake`),
        threadId,
        ...key,
        startedAt: watch.startedAt,
        watch: finalNotice ? null : recordedWatch,
        wake: {
          messageId: wakeMessageId,
          text: finalNotice ? "Closed, stopped watching" : "Checks failed",
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: finalNotice ? "#7: closed, stopped watching" : "#7: checks failed",
          },
          ...(mode === "comments then newer head" || mode === "comment limit"
            ? { includesRemarks: true }
            : {}),
        },
      });
      const userMessageId = MessageId.make(`${threadId}-user`);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}-user`),
        threadId,
        messageId: userMessageId,
        text: "User follow-up",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "queue_after_active" },
      });
      const before = yield* orchestrator.getThreadProjection(threadId);
      const activeRun = before.runs.find((run) => run.status === "starting");
      const wakeRun = before.runs.find((run) => run.userMessageId === wakeMessageId);
      const userRun = before.runs.find((run) => run.userMessageId === userMessageId);
      assert.isDefined(activeRun);
      assert.isDefined(wakeRun);
      assert.isDefined(userRun);
      assert.equal(wakeRun.status, "queued");
      assert.equal(userRun.status, "queued");

      if (mode === "unwatch" || mode === "new watch") {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`${threadId}-unwatch`),
          threadId,
          ...key,
          watching: false,
        });
        if (mode === "new watch") {
          yield* TestClock.adjust("1 millis");
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`${threadId}-rewatch`),
            threadId,
            ...key,
            watching: true,
          });
          const restarted = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]
            ?.watch;
          assert.isDefined(restarted);
          assert.notEqual(restarted.startedAt, watch.startedAt);
          yield* orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: CommandId.make(`${threadId}-same-head`),
            threadId,
            ...key,
            startedAt: restarted.startedAt,
            watch: { ...restarted, headSha: recordedWatch.headSha },
          });
        }
      } else if (mode === "unlink" || mode === "closed notice unlinked and relinked") {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.unlink",
          commandId: CommandId.make(`${threadId}-unlink`),
          threadId,
          ...key,
        });
        if (mode === "closed notice unlinked and relinked") {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.link",
            commandId: CommandId.make(`${threadId}-relink`),
            threadId,
            ...key,
            url: "https://github.com/pingdotgg/t3code/pull/7",
            source: "manual",
          });
        }
      } else if (
        mode === "merged" ||
        mode === "closed" ||
        mode === "closed notice" ||
        mode === "reopened"
      ) {
        yield* orchestrator.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`${threadId}-snapshot`),
          threadId,
          ...key,
          snapshot: {
            state: mode === "merged" ? "merged" : "closed",
            title: "Watched pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            // A delayed sync can still report the closure from before this watch restarted.
            syncedAt: snapshotSyncedAt,
          },
          stack: null,
        });
      } else if (mode === "comment limit") {
        yield* orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-exhausted`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: null,
          endedWatch: recordedWatch,
          wake: {
            messageId: MessageId.make(`${threadId}-exhausted`),
            text: "New comments, stopped watching",
            notification: {
              source: { kind: "monitor" },
              outcome: "updated",
              summary: "#7: new comments, stopped watching",
            },
            includesRemarks: true,
          },
        });
      } else if (mode === "newer head" || mode === "comments then newer head") {
        yield* orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-advance`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: { ...recordedWatch, headSha: "def456" },
        });
      }

      const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
      const completedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}-completed`),
            type: "run.updated",
            threadId,
            runId: activeRun.id,
            ...(activeRun.rootNodeId === null ? {} : { nodeId: activeRun.rootNodeId }),
            providerInstanceId: activeRun.providerInstanceId,
            occurredAt: completedAt,
            payload: { ...activeRun, status: "completed", completedAt },
          },
        ],
      });
      yield* eventSink.stream({ threadId, afterSequence }).pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "run.updated" && stored.event.payload.status === "starting",
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        after.runs.find((run) => run.id === wakeRun.id)?.status,
        deliverable ? "starting" : "cancelled",
      );
      assert.equal(
        after.runs.find((run) => run.id === userRun.id)?.status,
        deliverable ? "queued" : "starting",
      );
      if (!deliverable) {
        assert.equal(
          after.attempts.find((attempt) => attempt.id === wakeRun.activeAttemptId)?.status,
          "cancelled",
        );
        assert.equal(
          after.nodes.find((node) => node.id === wakeRun.rootNodeId)?.status,
          "cancelled",
        );
        assert.isFalse(after.turnItems.some((item) => item.runId === wakeRun.id));
      }
      assert.deepEqual(
        after.messages
          .filter((message) => message.id === wakeMessageId)
          .map((message) => message.notification?.summary),
        [finalNotice ? "#7: closed, stopped watching" : "#7: checks failed"],
      );
    }),
  );

  it.effect.each(["open", "merged", "closed", "closed notice", "reopened"] as const)(
    "revalidates a pull-request wake before idle dispatch: %s",
    (mode) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, key, watch, snapshotSyncedAt } = yield* createWatchedThread(
          `idle-${mode}`,
          mode === "reopened",
        );
        yield* orchestrator.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`${threadId}-snapshot`),
          threadId,
          ...key,
          snapshot: {
            state: mode === "closed notice" || mode === "reopened" ? "closed" : mode,
            title: "Watched pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: snapshotSyncedAt,
          },
          stack: null,
        });
        const wakeMessageId = MessageId.make(`${threadId}-wake`);
        yield* orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-wake`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: mode === "closed notice" ? null : { ...watch, headSha: "abc123", wakes: 1 },
          wake: {
            messageId: wakeMessageId,
            text: mode === "closed notice" ? "Closed, stopped watching" : "Checks failed",
            notification: {
              source: { kind: "monitor" },
              outcome: "updated",
              summary:
                mode === "closed notice" ? "#7: closed, stopped watching" : "#7: checks failed",
            },
          },
        });
        const after = yield* orchestrator.getThreadProjection(threadId);
        const deliverable = mode === "open" || mode === "closed notice" || mode === "reopened";
        assert.deepEqual(
          after.runs.map((run) => [run.userMessageId, run.status]),
          deliverable ? [[wakeMessageId, "starting"]] : [],
        );
        assert.deepEqual(
          after.messages.map((message) => message.id),
          deliverable ? [wakeMessageId] : [],
        );
      }),
  );

  it.effect("reads each watched PR as soon as its own fingerprint lands", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("pr-watch-pipeline-project");
      yield* seedProject({
        projectId,
        title: "Watch pipeline",
        workspaceRoot: "/workspace/watch-pipeline",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      for (const number of [21, 22]) {
        const threadId = ThreadId.make(`runtime-pull-request-watch-pipeline-${number}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-pipeline-create-${number}`),
          threadId,
          projectId,
          title: "Watch pipeline",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-pipeline-start-${number}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number,
          watching: true,
          link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
        });
      }
      const at = "2026-10-02T12:00:00.000Z";
      const readHead = (number: number) =>
        orchestrator
          .getThreadShell(ThreadId.make(`runtime-pull-request-watch-pipeline-${number}`))
          .pipe(Effect.map((thread) => thread?.pullRequests?.[0]?.watch?.headSha));
      // #21's host answers only after #22 has been read, so waiting on every fingerprint first
      // never finishes.
      const read22 = yield* Deferred.make<void>();
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          watchFingerprint: (input) =>
            input.number === 21
              ? Deferred.await(read22).pipe(Effect.as(null))
              : Effect.succeed(null),
          detail: (input) =>
            (input.number === 22 ? Deferred.succeed(read22, undefined) : Effect.void).pipe(
              Effect.as(watchedPullRequestDetail({ projectId, number: input.number, at })),
            ),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* reactor.sweep;
      assert.equal(yield* readHead(21), "abc1234def");
      assert.equal(yield* readHead(22), "abc1234def");
    }),
  );
});
