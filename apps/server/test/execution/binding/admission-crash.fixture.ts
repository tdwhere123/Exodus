import * as Effect from "effect/Effect";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";

import { EffectOutboxV2 } from "../../../src/execution/engine/journal/EffectOutbox.ts";
import { OrchestrationEffectWorkerV2 } from "../../../src/execution/engine/effects/EffectWorker.ts";
import { admitFixture } from "./Admission.testkit.ts";
import { recoveryLayer } from "./AdmissionRecovery.testkit.ts";

const [dbPath, phase] = process.argv.slice(2);
if (!dbPath || !process.send) throw new Error("Expected a database path and IPC.");
const pauseForKill = Effect.sync(() => process.send?.(phase)).pipe(Effect.andThen(Effect.never));

NodeRuntime.runMain(
  Effect.gen(function* () {
    if (phase === "before-commit") {
      yield* admitFixture(undefined, { beforeCommit: pauseForKill });
    } else if (phase === "after-commit") {
      yield* admitFixture();
      return yield* pauseForKill;
    } else if (phase === "mid-effect") {
      const receipt = yield* admitFixture();
      const outbox = yield* EffectOutboxV2;
      const succeed = outbox.succeed;
      // Pause after the real native receipt commits and before the effect worker can settle.
      Object.assign(outbox, {
        succeed: (input: Parameters<typeof succeed>[0]) =>
          input.effectId === `${receipt.receiptId}:0`
            ? Effect.andThen(pauseForKill, succeed(input))
            : succeed(input),
      });
      const worker = yield* OrchestrationEffectWorkerV2;
      yield* worker.runOnce();
    } else {
      return yield* Effect.die("Unknown crash phase");
    }
    return yield* Effect.die("Expected the parent to terminate the fixture");
  }).pipe(Effect.provide(recoveryLayer(dbPath))),
);
