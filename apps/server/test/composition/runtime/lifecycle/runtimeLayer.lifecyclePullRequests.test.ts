import { PullRequestProviderError } from "@exodus/source-control-core/server/PullRequestProvider";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  TurnItemId,
  ProjectId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  IssueTrackerKind,
  PullRequestOperationError,
  PullRequestUnavailableError,
  SourceControlProviderKind,
  type PullRequestDetail,
  type PullRequestWatchUntil,
} from "@exodus/contracts/workspace";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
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
import * as ProjectionReplay from "../../../testkit/execution/ProjectionReplay.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as PullRequestWatchReactor from "../../../../src/legacy-ade/pull-request-watch/PullRequestWatchReactor.ts";
import * as PullRequestService from "../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as ThreadManagementService from "../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as PullRequestSharedObservation from "../../../../src/workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import {
  layerTest,
  modelSelection,
  seedProject,
  watchedPullRequestDetail,
} from "../runtimeLayer.testkit.ts";

it.layer(layerTest)("OrchestrationV2LayerLive lifecycle - source control links and watches", (it) => {
  it.effect("keeps the branch pull request when linking another pull request", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      const threadId = ThreadId.make("branch-pr-link");
      const projectId = ProjectId.make("branch-pr-project");
      yield* seedProject({
        projectId,
        title: "PR links",
        workspaceRoot: "/workspace/pr-links",
        defaultModelSelection: null,
        createdAt: "2026-09-17T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("branch-pr-create"),
        threadId,
        projectId,
        title: "PR links",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature/pr-links",
        worktreePath: null,
      });
      const snapshot = yield* orchestrator.getShellSnapshot();
      yield* orchestrator.dispatch({
        type: "thread.pull-request.sync",
        commandId: CommandId.make("branch-pr-discover"),
        threadId,
        projectId,
        snapshotSequence: snapshot.snapshotSequence,
        expected: {
          workspaceRoot: "/workspace/pr-links",
          branch: "feature/pr-links",
          worktreePath: null,
          linkedPullRequest: null,
          branchPullRequest: null,
        },
        branchPullRequest: {
          projectId,
          repository: "pingdotgg/t3code",
          number: 1,
          url: "https://github.com/pingdotgg/t3code/pull/1",
        },
      });
      for (const [index, number] of [2, 2, 1, 3].entries()) {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`branch-pr-link-${index}`),
          threadId,
          host: "GitHub.com",
          repository: "Pingdotgg/T3code",
          number,
          url: `https://github.com/pingdotgg/t3code/pull/${number}`,
          source: "manual",
        });
        assert.deepEqual(
          (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.map((link) => link.number),
          number === 3 ? [1, 2, 3] : [1, 2],
        );
      }
      yield* orchestrator.dispatch({
        type: "thread.pull-request.unlink",
        commandId: CommandId.make("branch-pr-unlink"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 1,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("branch-pr-link-after-unlink"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 4,
        url: "https://github.com/pingdotgg/t3code/pull/4",
        source: "manual",
      });
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.map((link) => link.number),
        [2, 3, 4],
      );
    }),
  );

  it.effect("keeps the branch pull request beside one opened in another repository", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("repository-pr-project");
      yield* seedProject({
        projectId,
        title: "Repository PR links",
        workspaceRoot: "/workspace/repository-pr-links",
        defaultModelSelection: null,
        createdAt: "2026-09-17T00:00:00.000Z",
      });
      const linkedNumbers = Effect.fn("linkedNumbers")(function* (
        id: string,
        created: { readonly repository: string; readonly number: number },
      ) {
        const threadId = ThreadId.make(id);
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${id}-create`),
          threadId,
          projectId,
          title: "PR links",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "feature/pr-links",
          worktreePath: null,
        });
        const snapshot = yield* orchestrator.getShellSnapshot();
        yield* orchestrator.dispatch({
          type: "thread.pull-request.sync",
          commandId: CommandId.make(`${id}-discover`),
          threadId,
          projectId,
          snapshotSequence: snapshot.snapshotSequence,
          expected: {
            workspaceRoot: "/workspace/repository-pr-links",
            branch: "feature/pr-links",
            worktreePath: null,
            linkedPullRequest: null,
            branchPullRequest: null,
          },
          branchPullRequest: {
            projectId,
            repository: "pingdotgg/t3code",
            number: 1,
            url: "https://github.com/pingdotgg/t3code/pull/1",
          },
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`${id}-link`),
          threadId,
          host: "github.com",
          ...created,
          url: `https://github.com/${created.repository}/pull/${created.number}`,
          source: "created",
        });
        return (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.map(
          (link) => `${link.repository}#${link.number}`,
        );
      });

      assert.deepEqual(
        yield* linkedNumbers("repository-pr-other", { repository: "pingdotgg/api", number: 7 }),
        ["pingdotgg/t3code#1", "pingdotgg/api#7"],
      );
      // A branch that moved on to a new pull request does not drag the old one along.
      assert.deepEqual(
        yield* linkedNumbers("repository-pr-same", { repository: "pingdotgg/t3code", number: 2 }),
        ["pingdotgg/t3code#2"],
      );
    }),
  );

  it.effect("retains multiple pull requests and dismissed stack members through rebuilds", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      const threadId = ThreadId.make("runtime-multiple-pull-requests");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("multi-pr-create"),
        threadId,
        projectId: ProjectId.make("multi-pr-project"),
        title: "Stack",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "GitHub.com", repository: "Pingdotgg/T3code" };
      for (const number of [1, 2]) {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`multi-pr-link-${number}`),
          threadId,
          ...key,
          number,
          url: `https://github.com/pingdotgg/t3code/pull/${number}`,
          source: number === 1 ? "manual" : "stack",
        });
      }
      const linked = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(
        linked?.pullRequests?.map(({ host, repository, number }) => ({ host, repository, number })),
        [1, 2].map((number) => ({ host: "github.com", repository: "pingdotgg/t3code", number })),
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.unlink",
        commandId: CommandId.make("multi-pr-dismiss"),
        threadId,
        ...key,
        number: 2,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.unlink",
        commandId: CommandId.make("multi-pr-unlink"),
        threadId,
        ...key,
        number: 1,
      });
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.map(({ number, source }) => ({
          number,
          source,
        })),
        [{ number: 2, source: "stack-dismissed" }],
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("multi-pr-rediscover"),
        threadId,
        ...key,
        number: 2,
        url: "https://github.com/pingdotgg/t3code/pull/2",
        source: "stack",
      });
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "stack-dismissed",
      );
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "stack-dismissed",
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("multi-pr-restore"),
        threadId,
        ...key,
        number: 2,
        url: "https://github.com/pingdotgg/t3code/pull/2",
        source: "manual",
      });
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "manual",
      );
    }),
  );

  it.effect("links an issue, syncs its snapshot, and unlinks it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("runtime-issue-links");
      const projectId = ProjectId.make("issue-link-project");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("issue-link-create"),
        threadId,
        projectId,
        title: "Issue links",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = {
        tracker: IssueTrackerKind.make("github"),
        host: "GitHub.com",
        scope: "Pingdotgg/T3code",
        key: "42",
      };
      yield* orchestrator.dispatch({
        type: "thread.issue.link",
        commandId: CommandId.make("issue-link-1"),
        threadId,
        ...key,
        projectId,
        url: "https://github.com/pingdotgg/t3code/issues/42",
        displayKey: "#42",
        title: "Issue links",
        source: "manual",
      });
      // A second link of the same issue, spelled differently, is a no-op.
      yield* orchestrator.dispatch({
        type: "thread.issue.link",
        commandId: CommandId.make("issue-link-2"),
        threadId,
        ...key,
        host: "github.com",
        scope: "pingdotgg/t3code",
        projectId,
        url: "https://github.com/pingdotgg/t3code/issues/42",
        displayKey: "#42",
        title: "Issue links, renamed",
        source: "agent",
      });
      yield* worker.drain();
      const linked = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(
        linked?.issues?.map(({ host, scope, key, source, title }) => ({
          host,
          scope,
          key,
          source,
          title,
        })),
        [
          {
            host: "github.com",
            scope: "Pingdotgg/T3code",
            key: "42",
            source: "manual",
            title: "Issue links",
          },
        ],
      );
      yield* orchestrator.dispatch({
        type: "thread.issue.unlink",
        commandId: CommandId.make("issue-unlink"),
        threadId,
        ...key,
      });
      yield* worker.drain();
      assert.deepEqual((yield* orchestrator.getThreadShell(threadId))?.issues, []);
      assert.deepEqual((yield* orchestrator.getThreadProjection(threadId)).thread.issues, []);
    }),
  );

  it.effect("starts, records, and stops a pull request watch", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      const threadId = ThreadId.make("runtime-pull-request-watch");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-project"),
        title: "Watch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const url = "https://github.com/pingdotgg/t3code/pull/7";
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch,
      );

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-start"),
        threadId,
        ...key,
        watching: true,
        link: { url, source: "agent" },
      });
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "agent",
      );
      const started = yield* watchOf;
      assert.isDefined(started);
      if (started === undefined) return;

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("pr-watch-legacy-relink"),
        threadId,
        linkedPullRequest: { projectId: ProjectId.make("pr-watch-project"), ...key, url },
      });
      assert.deepEqual(yield* watchOf, started);

      const recorded = { ...started, headSha: "abc123", failedChecks: ["lint"], wakes: 1 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("pr-watch-record"),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: recorded,
      });
      assert.deepEqual(yield* watchOf, recorded);
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(yield* watchOf, recorded);

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-stop"),
        threadId,
        ...key,
        watching: false,
      });
      const late = yield* orchestrator
        .dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make("pr-watch-late-record"),
          threadId,
          ...key,
          startedAt: started.startedAt,
          watch: { ...recorded, wakes: 2 },
          wake: {
            messageId: MessageId.make("pr-watch-late-wake"),
            text: "Update",
            notification: { source: { kind: "monitor" }, outcome: "updated", summary: "#7" },
          },
        })
        .pipe(Effect.flip);
      assert.equal(late._tag, "OrchestratorDispatchError");
      assert.isUndefined(yield* watchOf);
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(messages, []);

      // A client start sends no CI state, so the link's last sync seeds it.
      yield* orchestrator.dispatch({
        type: "thread.pull-request-link.sync",
        commandId: CommandId.make("pr-watch-ci-running"),
        threadId,
        ...key,
        snapshot: {
          state: "open",
          title: "Watched pull request",
          headBranch: "feature",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-10-02T12:30:00.000Z",
          checksState: "pending",
        },
        stack: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-client-start"),
        threadId,
        ...key,
        watching: true,
      });
      assert.isTrue((yield* watchOf)?.checksPending);
    }),
  );

  it.effect("keeps how long a watch holds across reads until the agent changes it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      const threadId = ThreadId.make("runtime-pull-request-watch-until-merged");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-until-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-project"),
        title: "Watch until merged",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch,
      );
      const watch = (id: string, until?: PullRequestWatchUntil) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(id),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" },
          ...(until !== undefined && { until }),
        });

      yield* watch("pr-watch-until-start");
      assert.isUndefined((yield* watchOf)?.until);

      yield* watch("pr-watch-until-on", "merged");
      const started = yield* watchOf;
      assert.equal(started?.until, "merged");
      if (started === undefined) return;

      // A read that began before the agent set it must not drop it.
      const { until: _read, ...readBefore } = started;
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("pr-watch-until-record"),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: { ...readBefore, headSha: "abc123", checksPending: false },
      });
      assert.equal((yield* watchOf)?.until, "merged");
      assert.equal((yield* watchOf)?.headSha, "abc123");

      yield* watch("pr-watch-until-again");
      assert.equal((yield* watchOf)?.until, "merged");
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.equal((yield* watchOf)?.until, "merged");

      yield* watch("pr-watch-until-off", "checks");
      assert.isUndefined((yield* watchOf)?.until);
      assert.equal((yield* watchOf)?.headSha, "abc123");
    }),
  );

  it.effect.each(["manual", "automatic"])("settling ends every pull request watch: %s", (mode) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      const threadId = ThreadId.make(`pr-watch-settle-${mode}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-settle-create-${mode}`),
        threadId,
        projectId: ProjectId.make("pr-watch-settle-project"),
        title: "Settle watched PRs",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code" };
      for (const number of [7, 8]) {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-settle-start-${mode}-${number}`),
          threadId,
          ...key,
          number,
          watching: true,
          link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
        });
      }
      const before = yield* orchestrator.getThreadShell(threadId);
      const started = before?.pullRequests?.[0]?.watch;
      assert.isDefined(started);
      if (started === undefined || before === null) return;
      yield* orchestrator.dispatch({
        ...(mode === "manual"
          ? { type: "thread.settle" as const }
          : { type: "thread.auto-settle" as const, snapshotAt: before.updatedAt }),
        commandId: CommandId.make(`pr-watch-settle-${mode}`),
        threadId,
      });
      const expected = before.pullRequests?.map(({ watch, ...link }) => ({
        ...link,
        endedWatch: watch,
      }));
      assert.deepEqual((yield* orchestrator.getThreadShell(threadId))?.pullRequests, expected);
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual((yield* orchestrator.getThreadShell(threadId))?.pullRequests, expected);

      for (const wake of [
        undefined,
        {
          messageId: MessageId.make(`pr-watch-settle-late-wake-${mode}`),
          text: "Update",
          notification: {
            source: { kind: "monitor" as const },
            outcome: "updated" as const,
            summary: "#7",
          },
        },
      ]) {
        const late = yield* orchestrator
          .dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: CommandId.make(`pr-watch-settle-late-${mode}-${wake !== undefined}`),
            threadId,
            ...key,
            number: 7,
            startedAt: started.startedAt,
            watch: { ...started, headSha: "late", wakes: 1 },
            ...(wake === undefined ? {} : { wake }),
          })
          .pipe(Effect.flip);
        assert.equal(late._tag, "OrchestratorDispatchError");
      }
      const restart = {
        type: "thread.pull-request.watch" as const,
        threadId,
        ...key,
        number: 7,
        watching: true,
      };
      const blocked = yield* orchestrator
        .dispatch({
          ...restart,
          commandId: CommandId.make(`pr-watch-settle-blocked-${mode}`),
        })
        .pipe(Effect.flip);
      assert.equal(blocked._tag, "OrchestratorDispatchError");
      assert.deepEqual((yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages, []);
      yield* orchestrator.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make(`pr-watch-settle-unsettle-${mode}`),
        threadId,
        reason: "user",
      });
      yield* orchestrator.dispatch({
        ...restart,
        commandId: CommandId.make(`pr-watch-settle-restart-${mode}`),
      });
      assert.isDefined((yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch);
    }),
  );

  it.effect("archiving ends watches, and an archived thread cannot start one", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-archive");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-archive-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-archive-project"),
        title: "Archive watched PR",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = {
        type: "thread.pull-request.watch" as const,
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 7,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" as const },
      };
      const watched = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch !== undefined,
      );
      yield* orchestrator.dispatch({
        ...watch,
        commandId: CommandId.make("pr-watch-archive-start"),
      });
      assert.isTrue(yield* watched);

      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("pr-watch-archive"),
        threadId,
      });
      assert.isFalse(yield* watched);
      const refused = yield* orchestrator
        .dispatch({ ...watch, commandId: CommandId.make("pr-watch-archive-restart") })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "OrchestratorDispatchError");

      yield* orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("pr-watch-unarchive"),
        threadId,
      });
      assert.isFalse(yield* watched);
    }),
  );

  it.effect.each([
    { reason: "failed", activityFails: false },
    { reason: "not-found", activityFails: false },
    { reason: "failed", activityFails: true },
    { reason: "not-found", activityFails: true },
    { reason: "forbidden", activityFails: true },
    { reason: "cli-unauthenticated", activityFails: false },
  ] as const)(
    "handles repeated host read failures: $reason (activity fails: $activityFails)",
    ({ reason, activityFails }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make(
          `runtime-pull-request-watch-unreadable-${reason}-${activityFails}`,
        );
        const projectId = ProjectId.make(`pr-watch-unreadable-project-${reason}-${activityFails}`);
        yield* seedProject({
          projectId,
          title: "Watch unreadable",
          workspaceRoot: "/workspace/watch-unreadable",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-unreadable-create-${reason}-${activityFails}`),
          threadId,
          projectId,
          title: "Watch unreadable",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-unreadable-start-${reason}-${activityFails}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 8,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/8", source: "agent" },
        });
        let disconnected = false;
        let passed = false;
        let genericFailure = false;
        const activityFailures = yield* Queue.unbounded<void>();
        const readFailure = (operation: string, failure: typeof reason) =>
          failure === "cli-unauthenticated"
            ? new PullRequestUnavailableError({
                reason: failure,
                provider: SourceControlProviderKind.make("github"),
                requirement: "Run `gh auth login`.",
                cause: new Error("private subprocess output"),
              })
            : new PullRequestOperationError({
                operation,
                detail: "host read failed",
                cause: new PullRequestProviderError({
                  provider: SourceControlProviderKind.make("github"),
                  operation,
                  reason: failure,
                  detail: "host read failed",
                }),
              });
        const reactor = yield* PullRequestWatchReactor.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(PullRequestService.PullRequestService)({
                watchFingerprint: () => Effect.succeed(null),
                detail: () =>
                  genericFailure
                    ? Effect.die("host read failed")
                    : disconnected
                      ? (activityFails ? Queue.take(activityFailures) : Effect.void).pipe(
                          Effect.andThen(Effect.fail(readFailure("detail", reason))),
                        )
                      : Effect.succeed({
                          ...watchedPullRequestDetail({
                            projectId,
                            number: 8,
                            at: "2026-10-02T12:00:00.000Z",
                          }),
                          headSha: "abc1234def",
                          checks: [
                            {
                              name: "test",
                              status: passed ? ("success" as const) : ("pending" as const),
                              description: null,
                              url: null,
                              required: true,
                            },
                          ],
                        }),
                activity: () =>
                  disconnected && activityFails
                    ? Queue.offer(activityFailures, undefined).pipe(
                        Effect.andThen(Effect.fail(readFailure("activity", "failed"))),
                      )
                    : Effect.succeed({
                        comments: [],
                        commentCount: 0,
                        commentsTruncated: false,
                        reviewThreads: [],
                        commits: [],
                      }),
              }),
            ),
          ),
        );
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const sweep = reactor.sweep.pipe(Effect.andThen(worker.drain()));
        const summaries = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
        );
        yield* sweep;
        assert.deepEqual(yield* summaries, []);
        disconnected = true;
        for (let pass = 0; pass < 15; pass += 1) {
          genericFailure = reason === "failed" && (pass === 0 || (pass >= 2 && pass <= 8));
          yield* TestClock.adjust("2 minutes");
          yield* sweep;
        }

        const thread = yield* orchestrator.getThreadShell(threadId);
        if (reason !== "failed") {
          assert.isUndefined(thread?.pullRequests?.[0]?.watch);
          const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
          const stopped = messages.filter((message) => message.notification !== undefined);
          assert.deepEqual(
            stopped.map((message) => message.notification?.summary),
            [
              reason === "cli-unauthenticated"
                ? "#8: stopped watching, host not set up on the server"
                : "#8: stopped watching, could not read it",
            ],
          );
          if (reason === "cli-unauthenticated") {
            assert.include(stopped[0]?.text, "Run `gh auth login`.");
            assert.notInclude(stopped[0]?.text, "private subprocess output");
          }
          return;
        }
        assert.isDefined(thread?.pullRequests?.[0]?.watch);
        assert.deepEqual(yield* summaries, []);
        disconnected = false;
        genericFailure = false;
        passed = true;
        yield* sweep;
        assert.deepEqual(yield* summaries, ["#8: checks passed"]);
        yield* TestClock.adjust("10 minutes");
        yield* sweep;
        assert.deepEqual(yield* summaries, ["#8: checks passed"]);
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-unreadable-stop-${reason}-${activityFails}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 8,
          watching: false,
        });
        yield* worker.drain();
      }),
  );

  // regression: watched #26248 merged and its agent kept saying it was still watching
  it.effect("wakes once when a watched pull request merges, naming the merge commit", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-merged");
      const projectId = ProjectId.make("pr-watch-merged-project");
      yield* seedProject({
        projectId,
        title: "Watch merged",
        workspaceRoot: "/workspace/watch-merged",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-merged-create"),
        threadId,
        projectId,
        title: "Watch merged",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-merged-start"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 15,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/15", source: "agent" },
      });
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(PullRequestService.PullRequestService)({
              detail: () =>
                Effect.succeed({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 15,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  state: "merged" as const,
                  mergedAt: "2026-10-02T12:00:00.000Z",
                  mergeCommitSha: "3b2f958603a51d8c42c4ede02eee7b8cb310b2d9",
                  mergedBy: { login: "juliusmarminge", name: null, avatarUrl: null },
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
          ),
        ),
      );
      yield* reactor.sweep;
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;

      assert.isUndefined((yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch);
      const wakes = (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.filter(
        (message) => message.notification != null,
      );
      assert.deepEqual(
        wakes.map((message) => message.notification?.summary),
        ["#15: merged, stopped watching"],
      );
      assert.include(wakes[0]!.text, "merged into main by juliusmarminge as 3b2f958");
    }),
  );

  it.effect.each([
    // The agent's merge of #19 needs no wake, but its command did not close #20.
    { name: "completed", status: "completed", wakes: ["#20: closed, stopped watching"] },
    // A merge command that failed ended nothing itself.
    {
      name: "failed",
      status: "failed",
      wakes: ["#19: merged, stopped watching", "#20: closed, stopped watching"],
    },
    {
      name: "exit-1",
      status: "completed",
      exitCode: 1,
      wakes: ["#19: merged, stopped watching", "#20: closed, stopped watching"],
    },
    {
      name: "failure-output",
      status: "completed",
      output: "GraphQL: Pull request is not mergeable\n<exited with exit code 1>",
      wakes: ["#19: merged, stopped watching", "#20: closed, stopped watching"],
    },
  ] as const)(
    "ends a watch without a wake when the thread's own agent merged it ($name)",
    ({ name: key, status: ended, wakes: expected, ...result }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make(`runtime-pull-request-watch-own-merge-${key}`);
        const projectId = ProjectId.make(`pr-watch-own-merge-${key}-project`);
        yield* seedProject({
          projectId,
          title: "Watch own merge",
          workspaceRoot: `/workspace/watch-own-merge-${key}`,
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-own-merge-${key}-create`),
          threadId,
          projectId,
          title: "Watch own merge",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        for (const number of [19, 20]) {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`pr-watch-own-merge-${key}-start-${number}`),
            threadId,
            host: "github.com",
            repository: "pingdotgg/t3code",
            number,
            watching: true,
            link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
          });
        }

        const states = new Map<number, PullRequestDetail["state"]>([
          [19, "open"],
          [20, "open"],
        ]);
        const detailReads = yield* Queue.unbounded<number>();
        const agentRead = yield* Deferred.make<void>();
        // Each of the reactor's subscribers reads every event, as each event sink stream does.
        const agentEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>({ replay: 16 });
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.fresh(PullRequestSharedObservation.layer),
          Layer.mock(PullRequestService.PullRequestService)({
            detail: (input) =>
              Effect.sync(() => states.get(input.number)!).pipe(
                Effect.tap(() => Queue.offer(detailReads, input.number)),
                // Reads of an open pull request are slow, so the first sweep outlasts the merge.
                Effect.tap((state) => (state === "open" ? Effect.sleep("1 second") : Effect.void)),
                Effect.map((state) => ({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: input.number,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  state,
                })),
              ),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
            // A fingerprint that never changes, so only a forced read sees an end.
            watchFingerprint: () => Effect.succeed({ status: "steady", remarks: "" }),
            invalidate: () => Effect.void,
            changes: () => Stream.never,
          }),
          Layer.succeed(Orchestrator.OrchestratorV2, {
            ...orchestrator,
            streamDomainEvents: Stream.fromPubSub(agentEvents),
          }),
          // Only the read at a command's end asks for one thread's watches.
          Layer.effect(
            ProjectionStore.ProjectionStoreV2,
            Effect.map(ProjectionStore.ProjectionStoreV2, (store) => ({
              ...store,
              getThreadsWithPullRequests: (thread?: ThreadId) =>
                store
                  .getThreadsWithPullRequests(thread)
                  .pipe(
                    Effect.tap(() =>
                      thread === undefined ? Effect.void : Deferred.succeed(agentRead, undefined),
                    ),
                  ),
            })),
          ),
        );
        const runId = RunId.make(`run:${threadId}:1`);
        const command = (status: "running" | typeof ended) =>
          Effect.map(DateTime.now, (at): OrchestrationV2DomainEvent => ({
            type: "turn-item.updated",
            id: EventId.make(`event:${threadId}:merge-${status}`),
            threadId,
            runId,
            occurredAt: at,
            payload: {
              id: TurnItemId.make(`item:${threadId}:merge`),
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status,
              title: null,
              startedAt: at,
              completedAt: status === "completed" ? at : null,
              updatedAt: at,
              type: "command_execution",
              input: "gh pr merge 19 --squash",
              ...(status === "running" ? {} : result),
            },
          }));
        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* reactor.start();
        // The first sweep has read both as open, and has not recorded that yet.
        yield* Queue.take(detailReads);
        yield* Queue.take(detailReads);

        // While the agent merges #19, someone else closes #20.
        yield* PubSub.publish(agentEvents, yield* command("running"));
        states.set(19, "merged");
        states.set(20, "closed");
        // The command's end reads the thread's watches in full, after that sweep.
        yield* PubSub.publish(agentEvents, yield* command(ended));
        yield* Deferred.await(agentRead);
        yield* TestClock.adjust("1 second");
        yield* Queue.take(detailReads);
        yield* Queue.take(detailReads);
        // A sweep waits for that read to finish.
        yield* reactor.sweep;
        yield* worker.drain();
        const thread = yield* orchestrator.getThreadShell(threadId);
        assert.isTrue(thread?.pullRequests?.every((link) => link.watch === undefined));
        const wakes = (yield* orchestrator.getThreadRecords(threadId, [
          "messages",
        ])).messages.flatMap((message) => message.notification?.summary ?? []);
        assert.sameMembers(wakes, [...expected]);
      }),
  );

  it.effect("a pull request closed, reopened, and then merged wakes once for each end", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-reopened");
      const projectId = ProjectId.make("pr-watch-reopened-project");
      yield* seedProject({
        projectId,
        title: "Watch reopened",
        workspaceRoot: "/workspace/watch-reopened",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-reopened-create"),
        threadId,
        projectId,
        title: "Watch reopened",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 16 };
      const watch = (id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-reopened-${id}`),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/16", source: "agent" },
        });
      yield* watch("start");

      let state: PullRequestDetail["state"] = "closed";
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 16,
                at: "2026-10-02T12:00:00.000Z",
              }),
              state,
              checks: [{ name: "lint", status: "pending" as const, description: null, url: null }],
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
      const watching = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch !== undefined,
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* reactor.sweep;
      assert.deepEqual(yield* summaries, ["#16: closed, stopped watching"]);
      assert.isFalse(yield* watching);

      // Reopening does not restart the watch; the agent was told to watch again.
      state = "open";
      yield* watch("again");
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      assert.isTrue(yield* watching);
      assert.deepEqual(yield* summaries, ["#16: closed, stopped watching"]);

      // The link's own sync can see the merge before the watch reads it.
      state = "merged";
      yield* orchestrator.dispatch({
        type: "thread.pull-request-link.sync",
        commandId: CommandId.make("pr-watch-reopened-synced"),
        threadId,
        ...key,
        snapshot: {
          state: "merged",
          title: "Watched pull request",
          headBranch: "feature",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-10-02T12:30:00.000Z",
          mergedAt: "2026-10-02T12:30:00.000Z",
        },
        stack: null,
      });
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      assert.deepEqual(yield* summaries, [
        "#16: closed, stopped watching",
        "#16: merged, stopped watching",
      ]);
      assert.isFalse(yield* watching);
    }),
  );

  it.effect.each([
    // A transport failure, which an open pull request's watch outlasts.
    { name: "unreachable", reason: "failed" },
    // A rate limit pauses the watch before its detail read.
    { name: "rate-limited", reason: "rate-limited" },
  ] as const)(
    "wakes from a merged snapshot when the host cannot be read ($name)",
    ({ name, reason }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectId = ProjectId.make(`pr-watch-merged-unreadable-${name}-project`);
        yield* seedProject({
          projectId,
          title: "Watch merged unreadable",
          workspaceRoot: `/workspace/watch-merged-unreadable-${name}`,
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        const key = { host: "github.com", repository: "pingdotgg/t3code", number: 8 };
        // Another thread watches the same pull request, before its own link syncs.
        const [merged, unsynced] = (["merged", "unsynced"] as const).map((which) =>
          ThreadId.make(`runtime-pull-request-watch-merged-unreadable-${name}-${which}`),
        ) as [ThreadId, ThreadId];
        for (const threadId of [merged, unsynced]) {
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${threadId}-create`),
            threadId,
            projectId,
            title: "Watch merged unreadable",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`${threadId}-start`),
            threadId,
            ...key,
            watching: true,
            link: { url: "https://github.com/pingdotgg/t3code/pull/8", source: "agent" },
          });
        }
        yield* orchestrator.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`${merged}-synced`),
          threadId: merged,
          ...key,
          snapshot: {
            state: "merged",
            title: "Watched pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: "2026-10-02T12:30:00.000Z",
            mergedAt: "2026-10-02T12:30:00.000Z",
          },
          stack: null,
        });
        const failure = (operation: string) =>
          new PullRequestOperationError({
            operation,
            detail: "host unreadable",
            cause: new PullRequestProviderError({
              provider: SourceControlProviderKind.make("github"),
              operation,
              reason,
              detail: "host unreadable",
            }),
          });
        const reactor = yield* PullRequestWatchReactor.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(PullRequestService.PullRequestService)({
                watchFingerprint: () =>
                  reason === "rate-limited"
                    ? Effect.fail(failure("watchFingerprint"))
                    : Effect.succeed(null),
                invalidate: () => Effect.void,
                detail: () => Effect.fail(failure("detail")),
                activity: () => Effect.fail(failure("activity")),
              }),
            ),
          ),
        );
        yield* reactor.sweep;
        yield* TestClock.adjust("10 minutes");
        yield* reactor.sweep;

        const watchOf = (threadId: ThreadId) =>
          Effect.map(
            orchestrator.getThreadShell(threadId),
            (thread) => thread?.pullRequests?.[0]?.watch,
          );
        assert.isUndefined(yield* watchOf(merged));
        assert.isDefined(yield* watchOf(unsynced));
        const wakes = (yield* orchestrator.getThreadRecords(merged, ["messages"])).messages.filter(
          (message) => message.notification != null,
        );
        assert.deepEqual(
          wakes.map((message) => message.notification?.summary),
          ["#8: merged, stopped watching"],
        );
        assert.include(wakes[0]!.text, "merged into main, so");
      }),
  );

  it.effect("ends a watch on a closed pull request whose activity cannot be read", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-closed-unreadable");
      const projectId = ProjectId.make("pr-watch-closed-unreadable-project");
      yield* seedProject({
        projectId,
        title: "Watch closed unreadable",
        workspaceRoot: "/workspace/watch-closed-unreadable",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-closed-unreadable-create"),
        threadId,
        projectId,
        title: "Watch closed unreadable",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-closed-unreadable-start"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 8,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/8", source: "agent" },
      });
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(PullRequestService.PullRequestService)({
              watchFingerprint: () => Effect.succeed(null),
              detail: () =>
                Effect.succeed({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 8,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  state: "closed" as const,
                }),
              activity: () => Effect.die("host unreachable"),
            }),
          ),
        ),
      );
      yield* reactor.sweep;

      const thread = yield* orchestrator.getThreadShell(threadId);
      assert.isUndefined(thread?.pullRequests?.[0]?.watch);
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(
        messages.flatMap((message) => message.notification?.summary ?? []),
        ["#8: closed, stopped watching"],
      );
    }),
  );

  it.effect.each([
    // Failures from before the watch stay baseline, even with checks still running.
    {
      label: "finished failing",
      atStart: "failing",
      reads: [
        { lint: "failure", test: "success" },
        { lint: "failure", test: "success" },
      ],
      told: [[], []],
    },
    {
      label: "failing and still running",
      atStart: "failing",
      reads: [
        { lint: "failure", test: "pending" },
        { lint: "failure", test: "failure" },
      ],
      told: [[], ["test"]],
    },
    // Pending CI had no failure, so one the first read finds landed after the start.
    {
      label: "pending",
      atStart: "pending",
      reads: [
        { lint: "failure", test: "pending" },
        { lint: "failure", test: "failure" },
      ],
      told: [["lint"], ["test"]],
    },
  ] as const)(
    "reports only failures after a watch that starts on $label CI",
    ({ label, atStart, reads, told }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make(`runtime-pull-request-watch-start-${label}`);
        const projectId = ProjectId.make("pr-watch-start-project");
        yield* seedProject({
          projectId,
          title: "Watch start",
          workspaceRoot: "/workspace/watch-start",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-start-create-${label}`),
          threadId,
          projectId,
          title: "Watch start",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = { host: "github.com", repository: "pingdotgg/t3code", number: 13 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`pr-watch-start-link-${label}`),
          threadId,
          ...key,
          url: "https://github.com/pingdotgg/t3code/pull/13",
          source: "manual",
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`pr-watch-start-sync-${label}`),
          threadId,
          ...key,
          snapshot: {
            state: "open",
            title: "Watched pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: "2026-10-02T12:00:00.000Z",
            checksState: atStart,
          },
          stack: null,
        });
        // A client start, which carries no CI state of its own.
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-start-watch-${label}`),
          threadId,
          ...key,
          watching: true,
        });

        let read = 0;
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.fresh(PullRequestSharedObservation.layer),
          Layer.mock(PullRequestService.PullRequestService)({
            detail: () =>
              Effect.sync(() => ({
                ...watchedPullRequestDetail({
                  projectId,
                  number: 13,
                  at: "2026-10-02T12:00:00.000Z",
                }),
                headSha: "ad70160aaa",
                checks: Object.entries(reads[read]!).map(([name, status]) => ({
                  name,
                  status,
                  description: null,
                  url: null,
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
        const texts = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) => messages.map((message) => message.text),
        );
        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
        for (const [index, names] of told.entries()) {
          read = index;
          const before = (yield* texts).length;
          if (index > 0) yield* TestClock.adjust("10 minutes");
          yield* reactor.sweep;
          yield* worker.drain();
          const wakes = (yield* texts).slice(before);
          assert.equal(wakes.length, names.length === 0 ? 0 : 1);
          // The finished section lists every failing check, so only the failed one counts here.
          const failedSections = wakes.map((text) => text.split("- Every check has finished")[0]!);
          for (const name of ["lint", "test"]) {
            assert.equal(
              failedSections.some((text) => text.includes(`  - ${name}`)),
              names.includes(name as never),
              `read ${index} told ${name}`,
            );
          }
        }
      }),
  );

  it.effect("baselines a new watch across restarts and reports later changes", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-told");
      const projectId = ProjectId.make("pr-watch-told-project");
      yield* seedProject({
        projectId,
        title: "Watch told",
        workspaceRoot: "/workspace/watch-told",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-told-create"),
        threadId,
        projectId,
        title: "Watch told",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = (on: boolean, id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-told-${id}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 12,
          watching: on,
          link: { url: "https://github.com/pingdotgg/t3code/pull/12", source: "agent" },
        });
      yield* watch(true, "start");

      let headSha = "ad70160aaa";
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
              headSha,
              checks: ["lint", "test"].map((name) => ({
                name,
                status: "success" as const,
                description: null,
                url: null,
                required: true,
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
      assert.deepEqual(yield* summaries, []);
      const baseline = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.equal(baseline?.headSha, headSha);
      assert.isTrue(baseline?.passed);
      assert.deepEqual(baseline?.passedChecks, ["lint", "test"]);
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      const restarted = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      headSha = "bbbbbbbbbb";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      yield* watch(false, "stop");
      yield* watch(true, "again");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      headSha = "cccccccccc";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed", "#12: checks passed"]);
      yield* watch(false, "end");
    }),
  );

  it.effect("keeps a pull request watch its agent started after asking to settle", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("runtime-layer-settle-then-watch-project");
      const threadId = ThreadId.make("runtime-layer-settle-then-watch-thread");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-settle-then-watch-create"),
        threadId,
        projectId,
        title: "Settle then watch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-settle-then-watch",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-settle-then-watch-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-settle-then-watch-message"),
        text: "Settle this thread, then watch the pull request.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0];
      if (run === undefined) return yield* Effect.die(new Error("Run missing."));

      // The deferred settle `settleThread` forks for its own agent's active run.
      const settleRequest = yield* threadManagement
        .settleAfterRun({ projectId, threadId, runId: run.id })
        .pipe(Effect.forkChild);
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("runtime-layer-settle-then-watch-watch"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 7,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" },
      });
      assert.isDefined((yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch);

      const now = yield* DateTime.now;
      yield* eventSink.write({
        commandId: CommandId.make("runtime-layer-settle-then-watch-completed"),
        events: [
          {
            id: EventId.make("runtime-layer-settle-then-watch-completed"),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      yield* Fiber.join(settleRequest);

      const shell = yield* orchestrator.getThreadShell(threadId);
      assert.isDefined(shell?.pullRequests?.[0]?.watch);
      assert.isNull(shell?.settledOverride ?? null);
    }),
  );
});
