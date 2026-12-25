import { EXODUS_OBSERVATION_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import type { BotId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  isRpcClientError,
  subscribeDynamicMapped,
  subscriptionRetryDelay,
} from "../../transport/rpc/client.ts";
import {
  applyObservationProjectionStreamItem,
  emptyObservationProjectionState,
  observationProjectionSubscribeRequest,
  type ObservationProjectionState,
  type ObservationProjectionStreamItem,
} from "../truth/state.ts";

const OBSERVATION_RETRY_DELAY = "250 millis";

function isOnlyRpcClientError(cause: {
  readonly reasons: ReadonlyArray<{ readonly _tag: string; readonly error?: unknown }>;
}): boolean {
  return (
    cause.reasons.length > 0 &&
    cause.reasons.every((reason) => reason._tag === "Fail" && isRpcClientError(reason.error))
  );
}

function observationFollower(filter?: {
  readonly subscriptionId?: ObservationSubscriptionId;
  readonly botId?: BotId;
}) {
  let current = emptyObservationProjectionState;
  let retries = 0;
  // Preserve the resume cursor across stream interruptions while marking the
  // projection as replaying until the subscription catches up.
  const pause = Stream.suspend(() => {
    if (current.cursor === null || current.resync !== null || current.replaying)
      return Stream.empty;
    current = { ...current, replaying: true };
    return Stream.succeed(current);
  });
  return {
    request: () => observationProjectionSubscribeRequest(current, filter),
    apply: <E, R>(stream: Stream.Stream<ObservationProjectionStreamItem, E, R>) =>
      Stream.concat(
        pause,
        stream.pipe(
          Stream.map((update) => {
            const next = applyObservationProjectionStreamItem(current, update);
            if (
              next.pendingSnapshot === null &&
              next.resync === null &&
              (next.cursor !== current.cursor ||
                update.kind === "snapshot" ||
                (update.kind === "snapshotPage" && update.isLastPage))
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
      Effect.sleep(subscriptionRetryDelay(OBSERVATION_RETRY_DELAY, retries++)),
    ),
  };
}

const visibleObservationStates = <E, R>(stream: Stream.Stream<ObservationProjectionState, E, R>) =>
  stream.pipe(
    Stream.filter((state) => state.pendingSnapshot === null),
    Stream.changesWith(Object.is),
  );

export function followObservationProjection<E, R>(
  open: (
    request: ReturnType<typeof observationProjectionSubscribeRequest>,
  ) => Stream.Stream<ObservationProjectionStreamItem, E, R>,
  filter?: {
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly botId?: BotId;
  },
): Stream.Stream<ObservationProjectionState, E, R> {
  return Stream.suspend(() => {
    const follower = observationFollower(filter);
    const attempt = Stream.suspend(() =>
      follower.apply(open(follower.request())).pipe(
        Stream.catchCause((cause) =>
          isOnlyRpcClientError(cause) ? Stream.empty : Stream.failCause(cause),
        ),
        Stream.concat(Stream.fromEffect(follower.waitBeforeRetry).pipe(Stream.drain)),
      ),
    );
    return attempt.pipe(Stream.forever, visibleObservationStates);
  });
}

export function subscribeObservationProjection(filter?: {
  readonly subscriptionId?: ObservationSubscriptionId;
  readonly botId?: BotId;
}) {
  const follower = observationFollower(filter);
  return Stream.suspend(() => {
    return subscribeDynamicMapped(
      EXODUS_OBSERVATION_QUERY_METHODS.subscribe,
      () => Effect.sync(follower.request),
      (_session, _input, stream) => follower.apply(stream),
      { waitBeforeRetryOnEnd: follower.waitBeforeRetry },
    ).pipe(visibleObservationStates);
  });
}
