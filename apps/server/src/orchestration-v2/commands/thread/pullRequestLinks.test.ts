import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthorizationFixture from "../../../exodus/authorization/Authorization.testkit.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import {
  PullRequestSharedObservation,
  makePullRequestSharedObservation,
} from "../../../pullRequest/observation/PullRequestSharedObservation.ts";
import {
  currentPullRequestWatchWake,
  isStalePullRequestWatchStamp,
  isStalePullRequestWatchWake,
  legacyPullRequestLink,
  makePullRequestLinkCommands,
  type MonitorPullRequestStamp,
  monitorPullRequestStamps,
  pullRequestSnapshotEndsWatch,
  syncedPullRequestWatch,
  withLegacyLinkedPullRequest,
  withPullRequestWatch,
  withUntil,
} from "./pullRequestLinks.ts";

const threadId = ThreadId.make("thread:pr-links-test");
const instanceId = ProviderInstanceId.make("pi");
const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");

const baseWatch: ThreadPullRequestWatch = {
  startedAt: "2026-08-01T10:00:00.000Z",
  headSha: "sha-1",
  failedChecks: [],
  passed: false,
  passedChecks: [],
  conflicting: false,
  awaitingBaseline: "all",
  checksPending: true,
  remarksThrough: "2026-08-01T10:00:00.000Z",
  remarkIds: [],
  wakes: 0,
};

function makeLink(number: number, watch?: ThreadPullRequestWatch): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "owner/repo",
    number,
    url: `https://github.com/owner/repo/pull/${number}`,
    source: "manual",
    linkedAt: "2026-08-01T09:00:00.000Z",
    snapshot: null,
    stack: null,
    ...(watch === undefined ? {} : { watch }),
  };
}

function makeWake(
  messageId: MessageId,
  source: NonNullable<OrchestrationV2ConversationMessage["notification"]>["source"],
): {
  readonly message: OrchestrationV2ConversationMessage;
  readonly run: OrchestrationV2Run;
} {
  const runId = RunId.make(`run:${messageId}`);
  return {
    message: {
      id: messageId,
      threadId,
      runId,
      nodeId: null,
      role: "user",
      text: "PR update",
      attachments: [],
      streaming: false,
      createdBy: "agent",
      creationSource: "server",
      notification: {
        source,
        outcome: "updated",
        summary: "PR update",
      },
      createdAt: now,
      updatedAt: now,
    },
    run: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "gpt-5" },
      providerThreadId: null,
      userMessageId: messageId,
      rootNodeId: null,
      activeAttemptId: null,
      status: "queued",
      requestedAt: now,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    },
  };
}

describe("commands/pullRequestLinks", () => {
  it("moves active watch into endedWatch when clearing and restores until changes cleanly", () => {
    const active = makeLink(10, baseWatch);
    const ended = withPullRequestWatch(active, undefined);
    assert.isUndefined(ended.watch);
    assert.deepEqual(ended.endedWatch, baseWatch);

    const merged = withUntil(baseWatch, "merged");
    assert.equal(merged.until, "merged");
    const checks = withUntil(merged, "checks");
    assert.isUndefined(checks.until);
  });

  it("clears checksPending on synced watch when a push reopened checks while read was in flight", () => {
    const existing: ThreadPullRequestWatch = {
      ...baseWatch,
      until: "merged",
      checksPending: undefined,
    };
    const next: ThreadPullRequestWatch = {
      ...baseWatch,
      until: undefined,
      checksPending: false,
    };
    const synced = syncedPullRequestWatch(existing, {
      watch: next,
      checksPendingBefore: true,
    });
    assert.equal(synced?.until, "merged");
    assert.isUndefined(synced?.checksPending);
  });

  it("treats merged or post-watch closed snapshots as ending the watch", () => {
    assert.isTrue(
      pullRequestSnapshotEndsWatch(
        {
          state: "merged",
          title: "PR",
          headBranch: "feat",
          baseBranch: "main",
          isDraft: false,
          updatedAt: "2026-08-01T09:00:00.000Z",
          syncedAt: "2026-08-01T09:00:00.000Z",
        },
        baseWatch.startedAt,
      ),
    );
    assert.isFalse(
      pullRequestSnapshotEndsWatch(
        {
          state: "closed",
          title: "PR",
          headBranch: "feat",
          baseBranch: "main",
          isDraft: false,
          updatedAt: "2026-08-01T09:00:00.000Z",
          syncedAt: "2026-08-01T09:00:00.000Z",
        },
        baseWatch.startedAt,
      ),
    );
    assert.isTrue(
      pullRequestSnapshotEndsWatch(
        {
          state: "closed",
          title: "PR",
          headBranch: "feat",
          baseBranch: "main",
          isDraft: false,
          updatedAt: "2026-08-01T11:00:00.000Z",
          syncedAt: "2026-08-01T11:00:00.000Z",
        },
        baseWatch.startedAt,
      ),
    );
  });

  it("filters stale stamps and rebuilds multi-PR wakes down to current PRs", () => {
    const link1 = makeLink(1, baseWatch);
    const link2 = makeLink(2, {
      ...baseWatch,
      startedAt: "2026-08-01T10:05:00.000Z",
      headSha: "sha-2-new",
    });
    const stamp1: MonitorPullRequestStamp = {
      host: "github.com",
      repository: "owner/repo",
      number: 1,
      watchStartedAt: baseWatch.startedAt,
      headSha: "sha-1",
      section: {
        text: "PR #1 failed",
        outcome: "failed",
        summary: "PR #1 failed",
      },
    };
    const stamp2Stale: MonitorPullRequestStamp = {
      host: "github.com",
      repository: "owner/repo",
      number: 2,
      watchStartedAt: "2026-08-01T10:05:00.000Z",
      headSha: "sha-2-old",
      section: {
        text: "PR #2 failed",
        outcome: "failed",
        summary: "PR #2 failed",
      },
    };
    const { message, run } = makeWake(MessageId.make("msg:wake"), {
      kind: "monitor",
      pullRequest: stamp1,
      otherPullRequests: [stamp2Stale],
    });
    const projection = {
      thread: { id: threadId, pullRequests: [link1, link2] } as never,
      messages: [message],
    };

    assert.equal(monitorPullRequestStamps(message.notification?.source).length, 2);
    assert.isFalse(isStalePullRequestWatchStamp(projection, stamp1));
    assert.isTrue(isStalePullRequestWatchStamp(projection, stamp2Stale));
    assert.isFalse(isStalePullRequestWatchWake(projection, run));

    const rebuilt = currentPullRequestWatchWake(projection, run);
    assert.isDefined(rebuilt);
    assert.equal(rebuilt?.text, "PR #1 failed");
    assert.equal(rebuilt?.notification?.source.kind, "monitor");
    if (rebuilt?.notification?.source.kind === "monitor") {
      assert.isUndefined(rebuilt.notification.source.otherPullRequests);
      assert.isUndefined(rebuilt.notification.source.pullRequest?.section);
    }

    const allStaleProjection = {
      thread: { id: threadId, pullRequests: [makeLink(1), link2] } as never,
      messages: [message],
    };
    assert.isTrue(isStalePullRequestWatchWake(allStaleProjection, run));
  });

  it("replaces legacy linked PR while preserving existing watch", () => {
    const oldLinked = {
      url: "https://github.com/owner/repo/pull/1",
      number: 1,
      repository: "owner/repo",
    };
    const newLinked = {
      url: "https://github.com/owner/repo/pull/2",
      number: 2,
      repository: "owner/repo",
    };
    const thread = {
      id: threadId,
      linkedPullRequest: oldLinked,
      pullRequests: [makeLink(1), makeLink(2, baseWatch), makeLink(3)],
    } as never;

    const legacy = legacyPullRequestLink(thread, newLinked as never, now);
    assert.deepEqual(legacy.watch, baseWatch);

    const updated = withLegacyLinkedPullRequest(thread, newLinked as never, now);
    assert.deepEqual(updated.linkedPullRequest, newLinked);
    assert.deepEqual(
      updated.pullRequests?.map((link) => link.number),
      [3, 2],
    );
    assert.deepEqual(updated.pullRequests?.find((link) => link.number === 2)?.watch, baseWatch);
  });

  it.effect(
    "commits Phase A watch baseline while suppressing Phase B wake dispatches for revoked or invalidated Exodus bindings",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const observation = yield* PullRequestSharedObservation;
        yield* AuthorizationFixture.seedMainBot();
        yield* AuthorizationFixture.grantProject("req-links-grant-1", {
          botId: AuthorizationFixture.botId,
          projectId: AuthorizationFixture.projectA,
        });

        const link = makeLink(12, baseWatch);
        const makeThread = (id: ThreadId, projectId: ProjectId) =>
          ({
            id,
            projectId,
            archivedAt: null,
            deletedAt: null,
            settledOverride: null,
            settledAt: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
            linkedPullRequest: null,
            pullRequests: [link],
          }) as never;

        const baselineMutations: Array<string> = [];
        const dispatchedMessages: Array<string> = [];
        const nativeThreadId = ThreadId.make("thread:native-links");

        const { dispatchPullRequestWatchSync } = makePullRequestLinkCommands({
          projectionStore: {
            getThread: (id: ThreadId) =>
              Effect.succeed(makeThread(id, AuthorizationFixture.projectA)),
          } as never,
          dispatchWatchSyncMutation: (mutation) =>
            Effect.sync(() => void baselineMutations.push(String(mutation.commandId))),
          dispatchMessage: (msg) =>
            Effect.sync(() => void dispatchedMessages.push(String(msg.messageId))),
        });

        const dispatchCommand = (id: ThreadId, commandSuffix: string) =>
          Effect.gen(function* () {
            const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
            const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
            yield* dispatchPullRequestWatchSync(
              {
                type: "thread.pull-request-watch.sync",
                commandId: CommandId.make(`cmd:watch:${commandSuffix}`),
                threadId: id,
                host: "github.com",
                repository: "owner/repo",
                number: 12,
                startedAt: baseWatch.startedAt,
                watch: { ...baseWatch, failedChecks: ["ci"] },
                wake: {
                  messageId: MessageId.make(`msg:${commandSuffix}`),
                  text: "PR #12 checks failed",
                  notification: {
                    source: { kind: "monitor" },
                    outcome: "failed",
                    summary: "PR #12 checks failed",
                  },
                },
              },
              events,
              effects,
            );
          });

        // 1. Authorized Exodus thread dispatches both Phase A mutation and Phase B wake.
        yield* dispatchCommand(AuthorizationFixture.threadId, "allowed");
        assert.deepStrictEqual(baselineMutations, ["cmd:watch:allowed"]);
        assert.deepStrictEqual(dispatchedMessages, ["msg:allowed"]);

        // 2. Revoked grant commits Phase A baseline mutation but suppresses Phase B wake!
        yield* AuthorizationFixture.revokeProject("req-links-revoke-1", {
          botId: AuthorizationFixture.botId,
          projectId: AuthorizationFixture.projectA,
          expectedVersion: 1,
        });
        yield* dispatchCommand(AuthorizationFixture.threadId, "revoked");
        assert.deepStrictEqual(baselineMutations, ["cmd:watch:allowed", "cmd:watch:revoked"]);
        assert.deepStrictEqual(dispatchedMessages, ["msg:allowed"]);

        // 3. Invalidated binding commits Phase A baseline mutation but suppresses Phase B wake!
        yield* AuthorizationFixture.grantProject("req-links-grant-2", {
          botId: AuthorizationFixture.botId,
          projectId: AuthorizationFixture.projectA,
          expectedVersion: 2,
        });
        yield* sql`
          UPDATE exodus_execution_bindings
          SET status = 'invalidated', invalidation_reason = 'test_invalidation'
          WHERE thread_id = ${AuthorizationFixture.threadId}
        `;
        yield* dispatchCommand(AuthorizationFixture.threadId, "invalidated");
        assert.deepStrictEqual(baselineMutations, [
          "cmd:watch:allowed",
          "cmd:watch:revoked",
          "cmd:watch:invalidated",
        ]);
        assert.deepStrictEqual(dispatchedMessages, ["msg:allowed"]);

        // 4. Native thread stays allowed across both Phase A and Phase B.
        yield* dispatchCommand(nativeThreadId, "native");
        assert.deepStrictEqual(dispatchedMessages, ["msg:allowed", "msg:native"]);

        const suppressions = yield* observation.wakeSuppressions();
        assert.strictEqual(suppressions.length, 2);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            AuthorizationFixture.layer,
            Layer.effect(PullRequestSharedObservation, makePullRequestSharedObservation()),
          ),
        ),
      ),
  );
});
