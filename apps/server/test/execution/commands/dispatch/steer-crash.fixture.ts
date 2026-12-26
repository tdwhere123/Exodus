import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { CommandId, MessageId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { EventSinkV2 } from "../../../../src/execution/commit/EventSink.ts";
import { OrchestrationEffectWorkerV2 } from "../../../../src/execution/effects/EffectWorker.ts";
import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { databaseLayer } from "../../binding/Admission.testkit.ts";
import { nextTurnSelectionHarness } from "./steeringHarness.testkit.ts";

const [dbPath, cwd, phase] = process.argv.slice(2);
if (!dbPath || !cwd || !phase || !process.send) throw new Error("Expected storage, phase and IPC.");
const pause = Effect.sync(() => process.send?.(phase)).pipe(Effect.andThen(Effect.never));
const ids = [MessageId.make("one"), MessageId.make("two")];

NodeRuntime.runMain(
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, startFirstTurn, started } = yield* nextTurnSelectionHarness(
        {
          name: "stop-recovery",
          cwd,
          storage: { databaseLayer: databaseLayer(dbPath), runEffectWorker: false },
        },
        true,
        Effect.succeed({ status: "cleared", unreadMessageIds: ids }),
        true,
        undefined,
        () => Effect.succeed({ status: "queued" }),
      );
      return yield* Effect.gen(function* () {
        const dispatch = yield* InternalCommandWrites;
        const worker = yield* OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const runId = started[0]!.runId;
        for (const messageId of ids) {
          yield* dispatch({
            type: "message.dispatch",
            threadId,
            commandId: CommandId.make("steer-" + messageId),
            messageId,
            text: messageId,
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "steer_active", targetRunId: runId },
          });
        }
        yield* worker.drain();
        yield* dispatch({
          type: "run.interrupt",
          threadId,
          runId,
          commandId: CommandId.make("stop"),
        });
        if (phase === "pending") return yield* pause;
        const sink = yield* EventSinkV2;
        const commit = sink.commitCommand;
        // Suspend only after SQLite has committed the first returned message, before the second.
        Object.assign(sink, {
          commitCommand: (input: Parameters<typeof commit>[0]) =>
            commit(input).pipe(
              Effect.tap(() =>
                input.events.some(
                  (event) => event.type === "run.created" && event.payload.userMessageId === ids[0],
                )
                  ? pause
                  : Effect.void,
              ),
            ),
        });
        yield* worker.drain();
        return yield* Effect.die("Expected the first return to commit");
      }).pipe(Effect.provide(layer));
    }),
  ),
);
