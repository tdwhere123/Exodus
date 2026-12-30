import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import type { PhysicalResourceAdmission, ResourceRequest } from "./resourceAdmission.ts";

export class ResourceReservationError extends Schema.TaggedError<ResourceReservationError>()(
  "ResourceReservationError",
  { reason: Schema.String },
) {}

/** Host-owned work and managed subprocesses share the broker's queue and scoped release. */
export const reserveHeavyOperation = Effect.fn("PhysicalResourceAdmission.reserveHeavyOperation")(
  function* (
    broker: PhysicalResourceAdmission["Service"],
    input: { readonly cwd: string; readonly runId: string },
  ) {
    const sessionId = uuidV4Unsafe();
    const request = { ...input, sessionId, workload: { kind: "script" } } as const;
    const { reserved, send, finish } = yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const reserved = yield* broker.handle({
          ...request,
          action: "reserve",
          operationId: sessionId,
        });
        if (reserved.epoch === undefined || reserved.operationId === undefined)
          return yield* new ResourceReservationError({ reason: reserved.reason });
        const lease = { ...request, epoch: reserved.epoch, operationId: reserved.operationId };
        const send = (action: ResourceRequest["action"], pid?: number) =>
          broker.handle({ ...lease, action, ...(pid === undefined ? {} : { pid }) });
        // Success waits for the same drain that the scope guarantees on failure or cancellation.
        const finish = yield* Effect.cached(
          Effect.gen(function* () {
            const settled = yield* send("finish");
            if (settled.status !== 200)
              return yield* new ResourceReservationError({ reason: settled.reason });
          }),
        );
        return { reserved, send, finish };
      }),
      ({ finish }) =>
        finish.pipe(
          Effect.catch((error) => Effect.logWarning("Heavy operation cleanup", error.reason)),
        ),
    );
    let permit = reserved;
    while (permit.status === 202) {
      yield* Effect.sleep("500 millis");
      permit = yield* send("reserve");
    }
    if (permit.status !== 200)
      return yield* new ResourceReservationError({ reason: permit.reason });
    const renew = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep("5 seconds");
        const heartbeat = yield* send("renew");
        if (heartbeat.status !== 200)
          return yield* new ResourceReservationError({ reason: heartbeat.reason });
      }
    });
    return {
      send,
      supervise: <A, E, R>(work: Effect.Effect<A, E, R>) =>
        Effect.raceFirst(work, renew).pipe(Effect.tap(() => Effect.uninterruptible(finish))),
    };
  },
);
