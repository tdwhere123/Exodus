import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { ExecutionDomainEvent } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { OrchestrationEffectWorkerV2 } from "../../../../src/execution/effects/EffectWorker.ts";
import {
  InternalCommandWrites,
  QueueRecoveryWrites,
} from "../../../../src/execution/kernel/writeAuthority.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import { ExecutionOutbox } from "../../../../src/execution/outbox/EffectOutbox.ts";
import { ProviderAdapterSteerRunError } from "../../../../src/execution/policy/runtime/providerRuntimeErrors.ts";
import type { ProviderAdapterV2SessionRuntime } from "../../../../src/execution/policy/runtime/providerRuntimeTypes.ts";
import { liveCommittedEvents } from "../../../testkit/execution/liveDomainEventFixture.ts";
import { nextTurnSelectionHarness } from "./steeringHarness.testkit.ts";

const handledId = MessageId.make("handled");
const uncertainId = MessageId.make("uncertain");
const queuedId = MessageId.make("queued");
const lostId = MessageId.make("lost");
const messageIds = [handledId, uncertainId, queuedId, lostId];

const receipt: ProviderAdapterV2SessionRuntime["steerTurn"] = ({
  message,
  providerThread,
  providerTurnId,
}) => {
  if (message.messageId === lostId)
    return Effect.fail(
      new ProviderAdapterSteerRunError({
        driver: providerThread.driver,
        providerThreadId: providerThread.id,
        providerTurnId,
        cause: "Connection dropped after writing the prompt",
      }),
    );
  return Effect.succeed({
    status:
      message.messageId === handledId
        ? "handled"
        : message.messageId === queuedId
          ? "queued"
          : "unknown",
  });
};

const observe = (predicate: (event: ExecutionDomainEvent) => boolean) =>
  liveCommittedEvents.pipe(
    Stream.filter(predicate),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkScoped({ startImmediately: true }),
  );

it.effect.each(["completed", "stopped"] as const)(
  "settles individual receipts without native events and honors late consumption when %s",
  (ending) =>
    Effect.gen(function* () {
      const { startFirstTurn, started, steered, layer, events } = yield* nextTurnSelectionHarness(
        "individual-steer-" + ending,
        true,
        Effect.void,
        true,
        undefined,
        receipt,
      );
      yield* Effect.gen(function* () {
        const dispatch = yield* InternalCommandWrites;
        const reads = yield* ProjectionStoreV2;
        const worker = yield* OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const turn = started[0]!;
        const read = reads.getThreadProjection(threadId);
        for (const messageId of messageIds) {
          const command = {
            type: "message.dispatch",
            threadId,
            commandId: CommandId.make("send-" + messageId),
            messageId,
            text: messageId,
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "steer_active", targetRunId: turn.runId },
          } as const;
          yield* dispatch(command);
          yield* worker.drain();
          assert.isTrue((yield* dispatch(command)).replayed);
        }
        const receipts = read.pipe(
          Effect.map(({ turnItems }) =>
            turnItems.flatMap((item) =>
              item.type === "user_message" && messageIds.includes(item.messageId)
                ? [[item.messageId, item.status, item.steerReceipt]]
                : [],
            ),
          ),
        );
        assert.deepEqual(yield* receipts, [
          [handledId, "completed", "handled"],
          [uncertainId, "pending", "unknown"],
          [queuedId, "pending", "queued"],
          [lostId, "pending", "unknown"],
        ]);
        const effects = yield* (yield* ExecutionOutbox).listByCommandId(
          CommandId.make("send-" + lostId),
        );
        assert.deepEqual(
          effects.map((effect) => [effect.outcomeCode, effect.attemptCount]),
          [["unknown_native_effect", 1]],
        );
        const interruptCommandId = CommandId.make("stop");
        if (ending === "stopped") {
          yield* dispatch({
            type: "run.interrupt",
            commandId: interruptCommandId,
            threadId,
            runId: turn.runId,
          });
          assert.deepEqual((yield* read).thread.queuePause?.hold?.steerClear, {
            status: "pending",
            messageIds: [uncertainId, queuedId, lostId],
          });
        } else {
          const waiting = yield* observe(
            (event) => event.type === "run.updated" && event.payload.status === "waiting",
          );
          const disposed = yield* observe(
            (event) =>
              event.type === "turn-item.updated" &&
              event.payload.type === "user_message" &&
              event.payload.messageId === queuedId &&
              event.payload.status === "interrupted",
          );
          yield* Queue.offer(events, turn.settle("completed", yield* DateTime.now));
          yield* Fiber.join(waiting);
          yield* worker.drain();
          yield* Fiber.join(disposed);
        }
        const consumed = yield* observe(
          (event) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "user_message" &&
            event.payload.messageId === uncertainId &&
            event.payload.steerReceipt === "consumed",
        );
        const late = {
          type: "steer.updated",
          driver: ProviderDriverKind.make("pi"),
          threadId,
          providerTurnId: turn.admitted.providerTurnId,
          messageId: uncertainId,
          status: "consumed",
        } as const;
        yield* Queue.offer(events, late);
        yield* Fiber.join(consumed);
        yield* Queue.offer(events, { ...late, status: "queued" });
        if (ending === "stopped") {
          yield* (yield* QueueRecoveryWrites).reconcileSteerClear({
            threadId,
            interruptCommandId,
            outcome: { status: "cleared", unreadMessageIds: [uncertainId, queuedId] },
          });
        }
        yield* worker.drain();
        const after = yield* read;
        if (ending === "stopped")
          assert.deepEqual(after.thread.queuePause?.hold?.steerClear, {
            status: "reconciled",
            messageIds: [queuedId],
          });
        assert.deepEqual((yield* receipts)[1], [uncertainId, "completed", "consumed"]);
        assert.deepEqual(
          (yield* receipts)[2],
          ending === "completed"
            ? [queuedId, "interrupted", "unknown"]
            : [queuedId, "pending", "cleared"],
        );
        assert.deepEqual(
          after.runs.map((run) => run.userMessageId),
          ending === "completed" ? [turn.message.messageId] : [turn.message.messageId, queuedId],
        );
        assert.deepEqual(steered, messageIds);
        assert.lengthOf(started, 1);
      }).pipe(Effect.provide(layer));
    }),
);
