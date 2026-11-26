import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@exodus/contracts";
import {
  BindingId,
  ConversationId,
  ExecutionSnapshotId,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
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
  type PullRequestWatchNotice,
} from "./pullRequestWatchDelivery.ts";

const NOW = "2026-11-26T10:00:00.000Z";
const STARTED_AT = "2026-11-26T09:50:00.000Z";

type WatchSyncCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "thread.pull-request-watch.sync" }
>;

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

const dispatchWatch = Effect.fn("PullRequestWatchDeliveryFixture.dispatch")(function* (input: {
  readonly threadId: ThreadId;
  readonly includeWake: boolean;
}) {
  const sql = yield* SqlClient.SqlClient;
  const watch = makeWatch();
  const link = makeWatchLink(watch);
  const commands = yield* Ref.make<Array<WatchSyncCommand>>([]);
  const sends = yield* Ref.make<Array<{ readonly botId: unknown; readonly text: string }>>([]);
  const commandId = CommandId.make("command:pr-watch-delivery");
  const eventId = EventId.make("event:pr-watch-link");
  const notice: PullRequestWatchNotice = {
    target: {
      thread: { id: input.threadId, projectId: projectA },
      link,
      watch,
    },
    next: { ...watch, wakes: 1 },
    payload: { checks: "updated" },
    ...(input.includeWake ? { wake: nativeWake } : {}),
  };
  const admitted = yield* dispatchPullRequestWatchBatch({
    items: [notice],
    commandId,
    messageId: MessageId.make("message:pr-watch-delivery"),
    dispatch: (command) => {
      if (command.type !== "thread.pull-request-watch.sync") {
        return Effect.die(new Error(`Unexpected command: ${command.type}`));
      }
      return Ref.update(commands, (items) => [...items, command]).pipe(
        Effect.as({
          sequence: 1,
          storedEvents: [
            {
              sequence: 1,
              commandId,
              event: {
                id: eventId,
                type: "thread.pull-request-link-updated" as const,
                threadId: input.threadId,
                occurredAt: DateTime.makeUnsafe(NOW),
                payload: link,
              },
            },
          ],
        }),
      );
    },
    sql,
    authorization: undefined,
    main: {
      send: (sendInput) =>
        Ref.update(sends, (items) => [
          ...items,
          { botId: sendInput.botId, text: sendInput.text },
        ]).pipe(
          Effect.as({
            result: {
              snapshotId: ExecutionSnapshotId.make("snapshot:pr-watch"),
              threadId: input.threadId,
            },
          }),
        ),
    },
    onSuppressed: () => Effect.void,
  });
  return {
    admitted,
    commands: yield* Ref.get(commands),
    sends: yield* Ref.get(sends),
    facts: yield* sql<{ eventId: string }>`
      SELECT event_id AS eventId FROM exodus_observation_events
      WHERE subscription_id = ${`pull-request-watches:${projectA}`}
    `,
    wakes: yield* sql<{ status: string; reason: string | null }>`
      SELECT status, reason FROM exodus_observation_deliveries WHERE channel = 'bot_wake'
    `,
  };
});

it.effect("admits a projectless Main watch wake and records observation facts", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const threadId = yield* seedWatchThread("bot_main", { projectless: true });
    const result = yield* dispatchWatch({ threadId, includeWake: true });
    assert.isTrue(result.admitted);
    assert.lengthOf(result.facts, 1);
    assert.lengthOf(result.sends, 1);
    assert.equal(result.sends[0]?.botId, botId);
    assert.equal(result.commands[0]?.wake, undefined);
    assert.deepEqual(
      result.wakes.map(({ status }) => status),
      ["admitted"],
    );
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect.each(["bot_fork", "ephemeral_worker", "room_member"] as const)(
  "records watch facts and a native wake for a %s binding without a Main denial",
  (kind) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW));
      const threadId = yield* seedWatchThread(kind);
      const result = yield* dispatchWatch({ threadId, includeWake: true });
      assert.isTrue(result.admitted);
      assert.lengthOf(result.facts, 1);
      assert.lengthOf(result.sends, 0);
      assert.isDefined(result.commands[0]?.wake);
      assert.deepEqual(result.wakes, []);
    }).pipe(Effect.provide(authorizationLayer)),
);

it.effect("records watch facts without a bot wake when the notice has no wake", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const threadId = yield* seedWatchThread("bot_main");
    const result = yield* dispatchWatch({ threadId, includeWake: false });
    assert.isFalse(result.admitted);
    assert.lengthOf(result.facts, 1);
    assert.lengthOf(result.sends, 0);
    assert.equal(result.commands[0]?.wake, undefined);
    assert.deepEqual(result.wakes, []);
  }).pipe(Effect.provide(authorizationLayer)),
);
