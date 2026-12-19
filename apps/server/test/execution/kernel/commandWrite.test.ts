import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { writeCommand } from "../../../src/execution/kernel/commandWrite.ts";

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
const result = { storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent> };

it.effect("replays a receipt before snapshot preparation or any queue advancement", () =>
  Effect.gen(function* () {
    const replayed = yield* writeCommand({
      receipt: Effect.succeedSome("accepted"),
      replay: (receipt) =>
        Effect.sync(() => {
          assert.equal(receipt, "accepted");
          return result;
        }),
      prepare: Effect.die("must not prepare a new dispatch"),
      catchUpBeforeSend: () => Effect.die("must not catch up on replay"),
      offerDeliveries: () => Effect.die("no delegated delivery"),
      advanceAfterSteer: () => Effect.die("must not advance on replay"),
    });
    assert.strictEqual(replayed, result);
  }),
);

it.effect.each(["ordinary", "steer", "opening", "continuation", "receipt-only"] as const)(
  "%s sends advance only at their owned phase",
  (kind) =>
    Effect.gen(function* () {
      const phases = yield* Ref.make<string[]>([]);
      const record = (phase: string) => Ref.update(phases, (values) => [...values, phase]);
      const command =
        kind === "steer" || kind === "receipt-only"
          ? { ...message, steerFollowUpOfRunId: RunId.make("previous") }
          : kind === "continuation"
            ? { ...message, restartContinuationOfRunId: RunId.make("previous") }
            : message;
      yield* writeCommand({
        receipt: Effect.succeed(Option.none<string>()),
        replay: () => Effect.die("no receipt"),
        prepare: record("prepare").pipe(
          Effect.as({
            command,
            opening: kind === "opening",
            commit: record("commit").pipe(
              Effect.as({ result, runFollowUps: kind !== "receipt-only" }),
            ),
          }),
        ),
        catchUpBeforeSend: () => record("catch-up"),
        offerDeliveries: () => Effect.die("no delegated delivery"),
        advanceAfterSteer: () => record("advance"),
      });
      assert.deepEqual(
        yield* Ref.get(phases),
        kind === "ordinary"
          ? ["prepare", "catch-up", "commit"]
          : kind === "steer"
            ? ["prepare", "commit", "advance"]
            : ["prepare", "commit"],
      );
    }),
);

it.effect("a rejected steer commit cannot advance the queue", () =>
  Effect.gen(function* () {
    const failure = yield* writeCommand({
      receipt: Effect.succeed(Option.none<string>()),
      replay: () => Effect.die("no receipt"),
      prepare: Effect.succeed({
        command: { ...message, steerFollowUpOfRunId: RunId.make("previous") },
        opening: false,
        commit: Effect.fail("denied"),
      }),
      catchUpBeforeSend: () => Effect.die("steer cannot overtake its commit"),
      offerDeliveries: () => Effect.die("no delegated delivery"),
      advanceAfterSteer: () => Effect.die("denied commit cannot advance"),
    }).pipe(Effect.flip);
    assert.equal(failure, "denied");
  }),
);
