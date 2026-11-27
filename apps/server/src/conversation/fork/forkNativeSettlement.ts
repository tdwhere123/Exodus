import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import type { EventSinkV2 } from "../../execution/engine/commit/EventSink.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { reconcileNativeForkStatusInTx } from "./forkStore.ts";

export const makeNativeForkSettlement = Effect.fn("ExodusFork.makeNativeForkSettlement")(function* (
  eventSink: Pick<EventSinkV2["Service"], "withProviderBatch">,
) {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const events = Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore));

  const settleNativeFork =
    (threadId: ThreadId, strict: boolean) =>
    <A, E>(write: Effect.Effect<A, E>) => {
      if (!strict || sql === undefined || events === undefined) return write;
      return Effect.uninterruptibleMask((restore) =>
        eventSink
          .withProviderBatch(
            restore(
              Effect.gen(function* () {
                const result = yield* write;
                const now = DateTime.formatIso(yield* DateTime.now);
                const changed = yield* reconcileNativeForkStatusInTx(sql, events, threadId, now);
                return { result, changed };
              }),
            ),
          )
          .pipe(
            Effect.tap(({ changed }) => (changed ? events.notifyExodusCommitted : Effect.void)),
            Effect.map(({ result }) => result),
          ),
      );
    };
  return { sql, settleNativeFork };
});
