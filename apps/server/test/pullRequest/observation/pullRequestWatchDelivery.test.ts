import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ThreadId,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts";
import {
  BindingId,
  ConversationId,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import {
  botId,
  grantProject,
  insertBinding,
  insertConversation,
  layer as authorizationLayer,
  mainCaller,
  projectA,
  roomCaller,
  seedMainBot,
  seedRoomMember,
  seedWorker,
  workerCaller,
} from "../../exodus/authorization/Authorization.testkit.ts";
import {
  dispatchPullRequestWatchBatch,
  PullRequestWatchFactBatch,
  writePullRequestWatchFactsInTx,
  type PullRequestWatchNotice,
} from "../../../src/pullRequest/observation/pullRequestWatchDelivery.ts";

const NOW = "2026-11-26T10:00:00.000Z";
const STARTED_AT = "2026-11-26T09:50:00.000Z";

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

function makeWatchLink(watch: ThreadPullRequestWatch = makeWatch()): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "owner/repo",
    number: 42,
    url: "https://github.com/owner/repo/pull/42",
    source: "agent",
    linkedAt: STARTED_AT,
    snapshot: null,
    stack: null,
    watch,
  };
}

const nativeWake: NonNullable<PullRequestWatchNotice["wake"]> = () => ({
  text: "Pull request #42 changed",
  notification: {
    source: { kind: "monitor" },
    outcome: "updated",
    summary: "#42: checks updated",
  },
});

const seedWatchThread = Effect.fn("PullRequestWatchDeliveryFixture.seed")(function* (
  kind: "bot_main" | "bot_fork" | "ephemeral_worker" | "room_member",
  options?: { readonly projectless?: boolean },
) {
  yield* seedMainBot();
  yield* grantProject("grant-pr-watch");
  const sql = yield* SqlClient.SqlClient;
  if (kind === "bot_main") {
    yield* sql`
      INSERT INTO exodus_current_bindings (
        binding_id, conversation_id, bot_id, binding_kind, version, updated_at
      ) VALUES (${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 1, ${NOW})
    `;
    if (options?.projectless === true) {
      yield* sql`
        UPDATE exodus_execution_bindings SET project_id = NULL
        WHERE binding_id = ${mainCaller.bindingId}
      `;
    }
    return mainCaller.threadId;
  }
  if (kind === "ephemeral_worker") {
    yield* seedWorker();
    return workerCaller.threadId;
  }
  if (kind === "room_member") {
    yield* seedRoomMember();
    return roomCaller.threadId;
  }
  const conversationId = ConversationId.make("conversation:fork-watch");
  const threadId = ThreadId.make("thread:fork-watch");
  yield* insertConversation(conversationId, "fork", botId, null);
  yield* insertBinding({
    bindingId: BindingId.make("binding:fork-watch"),
    conversationId,
    botId,
    kind: "bot_fork",
    projectId: projectA,
    threadId,
  });
  return threadId;
});


const dispatchWatch = Effect.fn("PullRequestWatchDeliveryFixture.dispatch")(function* (
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const watch = makeWatch();
  const link = makeWatchLink(watch);
  const commandId = CommandId.make("command:pr-watch-delivery");
  const event = {
    id: EventId.make("event:pr-watch-link"),
    type: "thread.pull-request-link-updated" as const,
    threadId,
    occurredAt: DateTime.makeUnsafe(NOW),
    payload: link,
  };
  return yield* dispatchPullRequestWatchBatch({
    items: [{
      target: { thread: { id: threadId, projectId: projectA }, link, watch },
      next: watch,
      payload: { checks: "updated" },
      wake: nativeWake,
    }],
    commandId,
    messageId: MessageId.make("message:pr-watch-delivery"),
    dispatch: (command) => Effect.gen(function* () {
      assert.equal(command.type, "thread.pull-request-watch.sync");
      if (command.type !== "thread.pull-request-watch.sync") return yield* Effect.die("Unexpected command");
      assert.isUndefined(command.wake);
      const batch = yield* PullRequestWatchFactBatch;
      assert.equal(batch?.commandId, commandId);
      yield* sql.withTransaction(
        writePullRequestWatchFactsInTx([event], batch?.items ?? []),
      ).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
      return { sequence: 1, storedEvents: [{ sequence: 1, commandId, event }] };
    }),
    sql,
    authorization: undefined,
    onSuppressed: () => Effect.void,
  });
});

it.effect.each(["bot_main", "bot_fork", "ephemeral_worker", "room_member"] as const)(
  "records the committed watch update without a native wake for a %s binding",
  (kind) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW));
      const threadId = yield* seedWatchThread(kind, { projectless: kind === "bot_main" });
      assert.isFalse(yield* dispatchWatch(threadId));
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`
        SELECT dedupe_key AS dedupeKey FROM exodus_observation_events
        WHERE subscription_id = ${`pull-request-watches:${projectA}`}
      `, [{ dedupeKey: "event:pr-watch-link" }]);
      assert.deepEqual(yield* sql`
        SELECT channel, status FROM exodus_observation_deliveries
      `, [{ channel: "notification_view", status: "delivered" }]);
    }).pipe(Effect.provide(authorizationLayer)),
);
