import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";

import { checkOutput, rejectionText } from "../../execution/engine/policy/messages/runOutput.ts";
import type { Woke } from "../definition/workflow.ts";
import * as WorkflowStore from "../run/WorkflowStore.ts";
import { WorkflowInputError, type Workflows } from "../run/Workflows.ts";

const DEFAULT_SIGNAL_TTL = Duration.days(7);

export function makeWorkflowSignals(
  store: WorkflowStore.WorkflowStore["Service"],
  wake: (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) => Effect.Effect<void>,
) {
  const signal: Workflows["Service"]["signal"] = Effect.fn("Workflows.signal")(
    function* (address, value, options) {
      // A sender's retry of a signal that already woke a wait is not a second signal.
      if (yield* store.signalSeen(options.id)) return "delivered" as const;
      const expiresAt = DateTime.formatIso(
        DateTime.addDuration(
          yield* DateTime.now,
          Duration.fromInputUnsafe(options.ttl ?? DEFAULT_SIGNAL_TTL),
        ),
      );
      const valueJson = WorkflowStore.jsonText(value);
      const woke = { expired: false, value };
      // One signal per wait: a wait another signal took first sends this one to the next.
      while (true) {
        const wait = yield* store.waitAt(address);
        if (wait === undefined) break;
        const schema = WorkflowStore.jsonValue(wait.schema_json) as Record<string, Schema.Json>;
        const checked = yield* checkOutput(schema, valueJson);
        if (Result.isFailure(checked)) {
          return yield* new WorkflowInputError({
            problem: `The value does not fit what ${wait.name} waits for. ${rejectionText(checked.failure)}`,
          });
        }
        if (
          yield* store.waitSignalled(wait.run_id, wait.name, woke, { id: options.id, expiresAt })
        ) {
          yield* wake(wait, woke);
          return "delivered" as const;
        }
        // Refused for its id: the same signal, sent again at once, woke a wait.
        if (yield* store.signalSeen(options.id)) return "delivered" as const;
      }
      if (yield* store.signalSeen(options.id)) return "delivered" as const;
      yield* store.mailPut({ signalId: options.id, address, valueJson, expiresAt });
      // The wait may have opened and looked for mail between the look above and this write.
      while (true) {
        const late = yield* store.waitAt(address);
        if (late === undefined) return "buffered" as const;
        const schema = WorkflowStore.jsonValue(late.schema_json) as Record<string, Schema.Json>;
        // Kept for a wait it fits; this one, the oldest on the channel, is not it.
        if (Result.isFailure(yield* checkOutput(schema, valueJson))) return "buffered" as const;
        const outcome = yield* store.mailDeliver(
          options.id,
          late.run_id,
          late.name,
          woke,
          expiresAt,
        );
        if (outcome === "delivered") {
          yield* wake(late, woke);
          return "delivered" as const;
        }
        // If this copy was replaced or expired, only a committed receipt proves delivery.
        if (outcome === "gone")
          return (yield* store.signalSeen(options.id))
            ? ("delivered" as const)
            : ("buffered" as const);
      }
    },
  );
  const answer: Workflows["Service"]["answer"] = Effect.fn("Workflows.answer")(
    function* (runId, name, value) {
      const wait = yield* store.waitAt({ runId, wait: name });
      // Answered already, or never asked: kept, it would answer whatever asks there next.
      if (wait === undefined || wait.request_json === null) return;
      // Named by this asking of the question, so every answer to it is one signal.
      yield* signal({ runId, wait: name }, value, { id: `answer:${wait.token}` });
    },
  );
  return { signal, answer };
}
