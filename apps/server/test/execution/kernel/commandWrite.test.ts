import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  RunId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionServerCommand } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as EventSink from "../../../src/execution/commit/EventSink.ts";
import * as Projections from "../../../src/execution/projection/ProjectionStore.ts";
import * as Receipts from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import type { CommandJournal } from "../../../src/execution/kernel/commandJournal.ts";
import { commandPayloadDigest } from "../../../src/execution/kernel/commandPlan.ts";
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
} satisfies ExecutionServerCommand;
const visit = {
  type: "thread.visit",
  commandId: message.commandId,
  threadId: message.threadId,
  visitedAt: DateTime.formatIso(now),
} satisfies ExecutionServerCommand;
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
    const receipts = yield* Receipts.UnifiedCommandReceiptStore;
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
      const receipts = yield* Receipts.UnifiedCommandReceiptStore;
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
      const receipts = yield* Receipts.UnifiedCommandReceiptStore;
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
    const receipts = yield* Receipts.UnifiedCommandReceiptStore;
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
      const receipts = yield* Receipts.UnifiedCommandReceiptStore;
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

it.effect(
  "rejects same-commandId same-thread same-type replays with a different payload while replaying identical payloads via real SQLite",
  () =>
    Effect.gen(function* () {
      const receipts = yield* Receipts.UnifiedCommandReceiptStore;
      const journal = yield* EventSink.EventSinkV2;
      const cmdId = CommandId.make("cmd:payload-digest-message");
      const firstCommand: ExecutionServerCommand = {
        ...message,
        commandId: cmdId,
        text: "original message body",
      };
      const committed = yield* executeCommand({
        ...noFollowUps,
        catchUpBeforeSend: () => Effect.void,
        command: firstCommand,
        journal,
        receipts,
        prepare: Effect.succeed({
          command: firstCommand,
          opening: false,
          snapshotId: undefined,
          plan: Effect.succeed({ events: [queueEvent], effects: [] }),
          beforeCommit: () => Effect.void,
        }),
      });
      assert.isUndefined(committed.replayed);

      // Identical payload replays idempotently.
      const replayed = yield* executeCommand({
        ...noFollowUps,
        command: { ...firstCommand },
        journal,
        receipts,
        prepare: Effect.die("identical replay must not re-prepare"),
      });
      assert.equal(replayed.replayed, true);
      assert.equal(replayed.sequence, committed.sequence);

      // Different text with the same commandId, threadId, and command type must conflict.
      const differentText = yield* executeCommand({
        ...noFollowUps,
        command: { ...firstCommand, text: "mutated message body" },
        journal,
        receipts,
        prepare: Effect.die("conflicting replay must not prepare"),
      }).pipe(Effect.flip);
      assert.equal(differentText._tag, "OrchestratorDispatchError");
      assert.include(String(differentText.cause), "different payload");

      // Different messageId with the same commandId, threadId, and command type must conflict.
      const differentMessageId = yield* executeCommand({
        ...noFollowUps,
        command: { ...firstCommand, messageId: MessageId.make("message-different") },
        journal,
        receipts,
        prepare: Effect.die("conflicting replay must not prepare"),
      }).pipe(Effect.flip);
      assert.equal(differentMessageId._tag, "OrchestratorDispatchError");
      assert.include(String(differentMessageId.cause), "different payload");

      // Receipt-only command with different payload must also conflict.
      const visitCmdId = CommandId.make("cmd:payload-digest-visit");
      const firstVisit: ExecutionServerCommand = {
        ...visit,
        commandId: visitCmdId,
        visitedAt: "2026-12-20T00:00:00.000Z",
      };
      yield* executeCommand({
        ...noFollowUps,
        owner: "organization",
        command: firstVisit,
        journal,
        receipts,
        prepare: Effect.succeed({
          command: firstVisit,
          opening: false,
          snapshotId: undefined,
          plan: Effect.succeed({ events: [], effects: [] }),
          beforeCommit: () => Effect.void,
        }),
      });
      const differentVisit = yield* executeCommand({
        ...noFollowUps,
        owner: "organization",
        command: { ...firstVisit, visitedAt: "2026-12-20T01:00:00.000Z" },
        journal,
        receipts,
        prepare: Effect.die("conflicting receipt-only replay must not prepare"),
      }).pipe(Effect.flip);
      assert.equal(differentVisit._tag, "OrchestratorDispatchError");
      assert.include(String(differentVisit.cause), "different payload");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "replays queue.reconcile-steer-clear after 24h event pruning via self-contained payloadHash and rejects conflicting payloads",
  () =>
    Effect.gen(function* () {
      const receipts = yield* Receipts.UnifiedCommandReceiptStore;
      const journal = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const steerClearCommand: ExecutionServerCommand = {
        type: "queue.reconcile-steer-clear",
        commandId: CommandId.make("cmd:steer-clear-self-contained"),
        threadId: message.threadId,
        interruptCommandId: CommandId.make("cmd:interrupt-1"),
        outcome: {
          status: "cleared",
          unreadMessageIds: [MessageId.make("steer-1")],
        },
      };
      const committed = yield* executeCommand({
        ...noFollowUps,
        owner: "steerClear",
        command: steerClearCommand,
        journal,
        receipts,
        prepare: Effect.succeed({
          command: steerClearCommand,
          opening: false,
          snapshotId: undefined,
          plan: Effect.succeed({
            events: [
              {
                type: "thread.queue-pause-updated",
                id: EventId.make("pause-steer-clear"),
                threadId: message.threadId,
                occurredAt: now,
                payload: {
                  version: 1,
                  hold: {
                    reason: "user_stop",
                    runId: RunId.make("run-stopped-1"),
                    pausedAt: now,
                    interruptCommandId: steerClearCommand.interruptCommandId,
                    steerClear: {
                      status: "reconciled",
                      messageIds: [MessageId.make("steer-1")],
                    },
                  },
                },
              },
            ],
            effects: [],
          }),
          beforeCommit: () => Effect.void,
        }),
      });

      // Simulate 24h event retention pruning deleting all domain events for this command.
      yield* sql`DELETE FROM exodus_domain_events WHERE command_id = ${steerClearCommand.commandId}`;
      const remainingEvents = yield* journal
        .readByCommandId({ commandId: steerClearCommand.commandId })
        .pipe(Stream.runCollect);
      assert.equal(Array.from(remainingEvents).length, 0);

      // Identical payload must still replay cleanly after event pruning.
      const replayed = yield* executeCommand({
        ...noFollowUps,
        owner: "steerClear",
        command: { ...steerClearCommand },
        journal,
        receipts,
        prepare: Effect.die("replayed steer-clear must not re-prepare"),
      });
      assert.equal(replayed.replayed, true);
      assert.equal(replayed.sequence, committed.sequence);

      // Conflicting outcome after event pruning must still be rejected.
      const conflictingOutcome = yield* executeCommand({
        ...noFollowUps,
        owner: "steerClear",
        command: {
          ...steerClearCommand,
          outcome: { status: "unknown" },
        },
        journal,
        receipts,
        prepare: Effect.die("conflicting steer-clear must not prepare"),
      }).pipe(Effect.flip);
      assert.equal(conflictingOutcome._tag, "OrchestratorDispatchError");
      assert.include(String(conflictingOutcome.cause), "different payload");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "includes substantive thread.create initialMessage payload in commandPayloadDigest while ignoring server-ephemeral messageId",
  () =>
    Effect.sync(() => {
      const baseCreate: Extract<ExecutionServerCommand, { readonly type: "thread.create" }> = {
        type: "thread.create",
        commandId: CommandId.make("cmd:thread-create-digest"),
        threadId: message.threadId,
        projectId: ProjectId.make("project-1"),
        title: "Digest check",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/fixture",
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
        initialMessage: {
          messageId: MessageId.make("msg-initial-1"),
          text: "First prompt",
          attachments: [],
          workspaceStrategy: { type: "root" },
        },
      };

      const sameSubstantiveDifferentMessageId: typeof baseCreate = {
        ...baseCreate,
        initialMessage: {
          ...baseCreate.initialMessage!,
          messageId: MessageId.make("msg-initial-2"),
        },
      };
      const mutatedInitialMessageText: typeof baseCreate = {
        ...baseCreate,
        initialMessage: {
          ...baseCreate.initialMessage!,
          text: "Mutated prompt",
        },
      };
      const omittedInitialMessage: typeof baseCreate = (({ initialMessage: _omitted, ...rest }) =>
        rest)(baseCreate);

      assert.equal(
        commandPayloadDigest(baseCreate),
        commandPayloadDigest(sameSubstantiveDifferentMessageId),
      );
      assert.notEqual(
        commandPayloadDigest(baseCreate),
        commandPayloadDigest(mutatedInitialMessageText),
      );
      assert.notEqual(
        commandPayloadDigest(baseCreate),
        commandPayloadDigest(omittedInitialMessage),
      );
    }),
);
