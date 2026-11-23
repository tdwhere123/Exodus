import {
  EXODUS_WS_METHODS,
  type DomainProjectionStreamItem,
  type DomainProjectionSubscribeRequest,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { isRpcClientError, subscribeDynamic, subscriptionRetryDelay } from "../rpc/client.ts";
import {
  applyDomainProjectionStreamItem,
  domainProjectionSubscribeRequest,
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "./projectionReducer.ts";

const RETRY_DELAY = "250 millis";
const needsSnapshot = (state: DomainProjectionState) =>
  state.resync !== null && state.pendingSnapshot === null;

export function followDomainProjection<E, R>(
  open: (
    request: DomainProjectionSubscribeRequest,
  ) => Stream.Stream<DomainProjectionStreamItem, E, R>,
): Stream.Stream<DomainProjectionState, E, R> {
  return Stream.suspend(() => {
    let current = emptyDomainProjectionState;
    let retries = 0;
    const attempt = Stream.suspend(() =>
      open(domainProjectionSubscribeRequest(current)).pipe(
        Stream.map((item) => {
          const next = applyDomainProjectionStreamItem(current, item);
          if (next.cursor !== current.cursor) retries = 0;
          current = next;
          return current;
        }),
        Stream.takeUntil(needsSnapshot),
        Stream.catchCause((cause) =>
          cause.reasons.length > 0 &&
          cause.reasons.every((reason) => reason._tag === "Fail" && isRpcClientError(reason.error))
            ? Stream.empty
            : Stream.failCause(cause),
        ),
        Stream.concat(
          Stream.fromEffect(
            Effect.suspend(() => Effect.sleep(subscriptionRetryDelay(RETRY_DELAY, retries++))),
          ).pipe(Stream.drain),
        ),
      ),
    );
    return attempt.pipe(
      Stream.forever,
      Stream.filter((state) => state.pendingSnapshot === null),
      Stream.changesWith(Object.is),
    );
  });
}

export function subscribeDomainProjection() {
  return Stream.unwrap(
    Effect.gen(function* () {
      let current = emptyDomainProjectionState;
      let generation = 0;
      let requestedGeneration = -1;
      let retries = 0;
      const pulses = yield* Queue.sliding<number>(1);
      const resubscribe = Stream.fromQueue(pulses).pipe(
        Stream.mapEffect((requested) =>
          Effect.sleep(subscriptionRetryDelay(RETRY_DELAY, retries++)).pipe(Effect.as(requested)),
        ),
        Stream.filter((requested) => requested === generation),
      );

      return subscribeDynamic(
        EXODUS_WS_METHODS.subscribeProjection,
        () =>
          Effect.sync(() => {
            generation++;
            return domainProjectionSubscribeRequest(current);
          }),
        { resubscribe },
      ).pipe(
        Stream.mapEffect((item) =>
          Effect.gen(function* () {
            const next = applyDomainProjectionStreamItem(current, item);
            if (next.cursor !== current.cursor) retries = 0;
            current = next;
            if (needsSnapshot(current) && requestedGeneration !== generation) {
              requestedGeneration = generation;
              yield* Queue.offer(pulses, generation);
            }
            return current;
          }),
        ),
        Stream.filter((state) => state.pendingSnapshot === null),
        Stream.changesWith(Object.is),
      );
    }),
  );
}
