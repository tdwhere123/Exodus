import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type {
  DomainProjectionStreamItem,
  DomainProjectionSubscribeRequest,
} from "@exodus/contracts/protocol/projection";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  isRpcClientError,
  subscribeDynamicMapped,
  subscriptionRetryDelay,
} from "../../transport/rpc/client.ts";
import {
  applyDomainProjectionStreamItem,
  domainProjectionSubscribeRequest,
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "./projectionReducer.ts";

const RETRY_DELAY = "250 millis";
function projectionFollower() {
  let current = emptyDomainProjectionState;
  let retries = 0;
  // The RPC can end independently of a healthy socket. Preserve the resume cursor
  // while withholding live controls until this subscription catches up.
  const pause = Stream.suspend(() => {
    if (current.cursor === null || current.resync !== null || current.replaying)
      return Stream.empty;
    current = { ...current, replaying: true };
    return Stream.succeed(current);
  });
  return {
    request: () => domainProjectionSubscribeRequest(current),
    apply: <E, R>(stream: Stream.Stream<DomainProjectionStreamItem, E, R>) =>
      Stream.concat(
        pause,
        stream.pipe(
          Stream.map((item) => {
            const next = applyDomainProjectionStreamItem(current, item);
            if (
              next.pendingSnapshot === null &&
              next.resync === null &&
              (next.cursor !== current.cursor ||
                (item.kind === "snapshot" && item.last) ||
                item.kind === "synchronized")
            ) {
              retries = 0;
            }
            current = next;
            return current;
          }),
          Stream.takeUntil((state) => state.resync !== null && state.pendingSnapshot === null),
          Stream.catchCause((cause) => Stream.concat(pause, Stream.failCause(cause))),
          Stream.concat(pause),
        ),
      ),
    waitBeforeRetry: Effect.suspend(() =>
      Effect.sleep(subscriptionRetryDelay(RETRY_DELAY, retries++)),
    ),
  };
}

const visibleStates = <E, R>(stream: Stream.Stream<DomainProjectionState, E, R>) =>
  stream.pipe(
    Stream.filter((state) => state.pendingSnapshot === null),
    Stream.changesWith(Object.is),
  );

export function followDomainProjection<E, R>(
  open: (
    request: DomainProjectionSubscribeRequest,
  ) => Stream.Stream<DomainProjectionStreamItem, E, R>,
): Stream.Stream<DomainProjectionState, E, R> {
  return Stream.suspend(() => {
    const follower = projectionFollower();
    const attempt = Stream.suspend(() =>
      follower.apply(open(follower.request())).pipe(
        Stream.catchCause((cause) =>
          cause.reasons.length > 0 &&
          cause.reasons.every((reason) => reason._tag === "Fail" && isRpcClientError(reason.error))
            ? Stream.empty
            : Stream.failCause(cause),
        ),
        Stream.concat(Stream.fromEffect(follower.waitBeforeRetry).pipe(Stream.drain)),
      ),
    );
    return attempt.pipe(Stream.forever, visibleStates);
  });
}

export function subscribeDomainProjection() {
  // The subscription belongs to one verified subject partition. Retain its cursor
  // when identity verification pauses and resumes the transport stream.
  const follower = projectionFollower();
  return Stream.suspend(() => {
    return subscribeDynamicMapped(
      EXODUS_WS_METHODS.subscribeProjection,
      () => Effect.sync(follower.request),
      (_session, _input, stream) => follower.apply(stream),
      { waitBeforeRetryOnEnd: follower.waitBeforeRetry },
    ).pipe(visibleStates);
  });
}
