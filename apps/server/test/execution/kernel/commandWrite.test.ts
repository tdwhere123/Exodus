import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ServerCommand } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as EventSink from "../../../src/execution/engine/commit/EventSink.ts";
import * as Projections from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as Receipts from "../../../src/execution/kernel/CommandReceiptStore.ts";
import type { CommandJournal } from "../../../src/execution/kernel/commandJournal.ts";
import { executeCommand } from "../../../src/execution/kernel/commandWrite.ts";

const now = DateTime.makeUnsafe("2026-12-20T00:00:00Z");
const message = {
  type: "message.dispatch",
  commandId: CommandId.make("write"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("message"),
  text: "next",
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
  createdBy: "user",
  creationSource: "web",
} satisfies OrchestrationV2ServerCommand;
const visit = {
  type: "thread.visit",
  commandId: message.commandId,
  threadId: message.threadId,
  visitedAt: DateTime.formatIso(now),
} satisfies OrchestrationV2ServerCommand;
const testStores = Layer.mergeAll(EventStore.layer, Projections.layer, Receipts.layer).pipe(
  Layer.provideMerge(Sqlite.layerMemory),
);
const testLayer = EventSink.layer.pipe(Layer.provideMerge(testStores));
const queueEvent = {
  type: "thread.queue-pause-updated" as const,
  id: EventId.make("pause"),
  threadId: message.threadId,
  occurredAt: now,
  payload: { version: 1, hold: null },
};
const noFollowUps = {
  owner: "internal" as const,
  catchUpBeforeSend: () => Effect.die("no queue catch-up expected"),
  offerDeliveries: () => Effect.die("no delivery expected"),
  advanceAfterSteer: () => Effect.die("no advancement expected"),
  startAcceptedQueue: () => Effect.void,
};

it.effect("rejects a misrouted send before queue catch-up or planning", () =>
  Effect.gen(function* () {
    const receipts = yield* Receipts.CommandReceipts;
    const journal = yield* EventSink.EventSinkV2;
    const denied = yield* executeCommand({
      ...noFollowUps,
      owner: "access",
      command: message,
      journal,
      receipts,
      prepare: Effect.succeed({
        command: message,
        opening: false,
        snapshotId: undefined,
        plan: Effect.die("access writer cannot dispatch messages"),
        beforeCommit: () => Effect.die("no commit expected"),
      }),
    }).pipe(Effect.flip);
    assert.equal(denied._tag, "OrchestratorDispatchError");
    const receipt = yield* receipts.getByCommandId(message.commandId);
    assert.equal(Option.getOrThrow(receipt).status, "rejected");
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "rejects a dedicated writer command before shared preparation and replays its denial",
  () =>
    Effect.gen(function* () {
      const receipts = yield* Receipts.CommandReceipts;
      const journal = yield* EventSink.EventSinkV2;
      const input = { command: visit, journal, receipts, ...noFollowUps };
      const denied = yield* executeCommand({
        ...input,
        prepare: Effect.die("dedicated writes cannot reach shared preparation"),
      }).pipe(Effect.flip);
      assert.equal(denied._tag, "OrchestratorDispatchError");
      const receipt = yield* receipts.getByCommandId(visit.commandId);
      assert.isTrue(Option.isSome(receipt));
      if (Option.isSome(receipt)) {
        assert.equal(receipt.value.status, "rejected");
        assert.equal(receipt.value.commandType, visit.type);
        assert.equal(receipt.value.threadId, visit.threadId);
      }
      const replay = yield* executeCommand({
        ...input,
        prepare: Effect.die("a recorded denial must replay before planning"),
      }).pipe(Effect.flip);
      assert.equal(replay._tag, "OrchestratorCommandPreviouslyRejectedError");
      const events = yield* journal
        .readByCommandId({ commandId: visit.commandId })
        .pipe(Stream.runCollect);
      assert.equal(Array.from(events).length, 0);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "persists an empty visit receipt and replays it without preparing or accepting another target",
  () =>
    Effect.gen(function* () {
      const receipts = yield* Receipts.CommandReceipts;
      const journal = yield* EventSink.EventSinkV2;
      const input = {
        command: visit,
        journal,
        receipts,
        ...noFollowUps,
        owner: "organization" as const,
      };
      const first = yield* executeCommand({
        ...input,
        prepare: Effect.succeed({
          command: visit,
          opening: false,
          snapshotId: undefined,
          plan: Effect.succeed({ events: [], effects: [] }),
          beforeCommit: () => Effect.void,
        }),
      });
      assert.deepEqual(first.storedEvents, []);
      const receipt = yield* receipts.getByCommandId(visit.commandId);
      assert.isTrue(Option.isSome(receipt));
      const refused = yield* executeCommand({
        ...input,
        owner: "retention",
        prepare: Effect.die("another thread writer must not prepare or replay the visit"),
      }).pipe(Effect.flip);
      assert.equal(refused._tag, "OrchestratorDispatchError");
      const replay = yield* executeCommand({ ...input, prepare: Effect.die("must replay first") });
      assert.equal(replay.replayed, true);
      assert.equal(replay.sequence, first.sequence);
      const conflict = yield* executeCommand({
        ...input,
        command: { ...visit, threadId: ThreadId.make("other") },
        prepare: Effect.die("cannot prepare an id owned by another target"),
      }).pipe(Effect.flip);
      assert.equal(conflict._tag, "OrchestratorCommandIdConflictError");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("replays a steer receipt won during planning without advancing the queue again", () =>
  Effect.gen(function* () {
    const receipts = yield* Receipts.CommandReceipts;
    const journal = yield* EventSink.EventSinkV2;
    const command = { ...message, steerFollowUpOfRunId: RunId.make("previous") };
    const advances = yield* Ref.make(0);
    const input = {
      command,
      journal,
      receipts,
      ...noFollowUps,
      advanceAfterSteer: () => Ref.update(advances, (count) => count + 1),
    };
    const result = yield* executeCommand({
      ...input,
      prepare: Effect.succeed({
        command,
        opening: false,
        snapshotId: undefined,
        plan: Effect.succeed({ events: [queueEvent], effects: [] }),
        beforeCommit: () =>
          Effect.gen(function* () {
            const inserted = yield* receipts
              .insertIfAbsent({
                commandId: command.commandId,
                threadId: command.threadId,
                commandType: command.type,
                acceptedAt: now,
                resultSequence: 7,
                status: "accepted",
                error: null,
              })
              .pipe(Effect.orDie);
            assert.isTrue(inserted);
          }),
      }),
    });
    const replay = yield* executeCommand({ ...input, prepare: Effect.die("already committed") });
    assert.deepEqual(result, replay);
    assert.equal(result.sequence, 7);
    assert.equal(yield* Ref.get(advances), 0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["ordinary", "steer", "opening", "continuation", "failed-commit"] as const)(
  "%s sends advance only at the owned transaction phase",
  (kind) =>
    Effect.gen(function* () {
      const phases = yield* Ref.make<string[]>([]);
      const record = (phase: string) => Ref.update(phases, (values) => [...values, phase]);
      const command =
        kind === "steer" || kind === "failed-commit"
          ? { ...message, steerFollowUpOfRunId: RunId.make("previous") }
          : kind === "continuation"
            ? { ...message, restartContinuationOfRunId: RunId.make("previous") }
            : message;
      const receipts = yield* Receipts.CommandReceipts;
      const journal: CommandJournal = {
        commitCommand: () =>
          record("commit").pipe(
            Effect.andThen(
              kind === "failed-commit"
                ? Effect.fail(
                    new EventSink.EventSinkWriteError({
                      eventCount: 1,
                      commandId: command.commandId,
                    }),
                  )
                : Effect.succeed({
                    committed: true,
                    storedEvents: [
                      { sequence: 1, commandId: command.commandId, event: queueEvent },
                    ],
                    cancelledEffectCount: 0,
                    receipt: {
                      commandId: command.commandId,
                      threadId: command.threadId,
                      commandType: command.type,
                      acceptedAt: now,
                      resultSequence: 1,
                      status: "accepted" as const,
                      error: null,
                    },
                  }),
            ),
          ),
        commitRejectedCommand: () => Effect.die("no rejection expected"),
        latestSequence: () => Effect.die("not an empty plan"),
        readByCommandId: () => Stream.die("not a replay"),
      };
      const result = yield* executeCommand({
        command,
        journal,
        receipts,
        ...noFollowUps,
        catchUpBeforeSend: () => record("catch-up"),
        advanceAfterSteer: () => record("advance"),
        prepare: record("prepare").pipe(
          Effect.as({
            command,
            opening: kind === "opening",
            snapshotId: undefined,
            plan: Effect.succeed({ events: [queueEvent], effects: [] }),
            beforeCommit: () => record("before-commit"),
          }),
        ),
      }).pipe(Effect.exit);
      assert.equal(Exit.isFailure(result), kind === "failed-commit");
      assert.deepEqual(
        yield* Ref.get(phases),
        kind === "ordinary"
          ? ["prepare", "catch-up", "before-commit", "commit"]
          : kind === "steer"
            ? ["prepare", "before-commit", "commit", "advance"]
            : ["prepare", "before-commit", "commit"],
      );
    }).pipe(Effect.provide(testLayer)),
);
