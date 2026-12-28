import { EventId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { cancelEndedProjectOperationsInTx } from "./projectGrantRequestStore.ts";

// An interrupted Pi invocation cannot consume a later decision. Reconcile from
// durable run state on startup and after stops, including disconnected clients.
export const reconcileProjectOperations = Effect.fn("ProjectOperations.reconcile")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const changed = yield* sql.withTransaction(
    Effect.gen(function* () {
      const { changes } = yield* cancelEndedProjectOperationsInTx();
      if (!changes.length) return false;
      const occurredAt = DateTime.formatIso(yield* DateTime.now);
      yield* events.appendExodusEvents(
        changes.map((change) => ({
          eventId: EventId.make(uuidV4Unsafe()),
          requestId: null,
          occurredAt,
          change,
        })),
      );
      return true;
    }),
  );
  if (changed) yield* events.notifyExodusCommitted;
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const events = yield* OrchestrationEventStore;
    yield* forkParked(
      Effect.gen(function* () {
        const afterSequence = yield* events.latestApplicationSequence;
        yield* reconcileProjectOperations();
        yield* Stream.runForEach(events.streamApplicationEvents({ afterSequence }), (stored) => {
          if (
            !("event" in stored) ||
            stored.event.type !== "run.updated" ||
            !stored.event.payload.completedAt
          )
            return Effect.void;
          return reconcileProjectOperations();
        });
      }).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Project approval reconciliation will retry", { cause }),
        ),
        Effect.retry(Schedule.spaced("1 second")),
      ),
    );
  }),
);
