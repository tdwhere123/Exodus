import * as Stream from "effect/Stream";

import type {
  DomainProjectionStreamItem,
  DomainProjectionSubscribeRequest,
} from "@t3tools/contracts/exodus";

import {
  applyDomainProjectionStreamItem,
  domainProjectionSubscribeRequest,
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "./projectionReducer.ts";

export function followDomainProjection<E, R>(
  open: (
    request: DomainProjectionSubscribeRequest,
  ) => Stream.Stream<DomainProjectionStreamItem, E, R>,
): Stream.Stream<DomainProjectionState, E, R> {
  const go = (seed: DomainProjectionState): Stream.Stream<DomainProjectionState, E, R> =>
    Stream.suspend(() => {
      let current = seed;
      return open(domainProjectionSubscribeRequest(seed)).pipe(
        Stream.map((item) => {
          current = applyDomainProjectionStreamItem(current, item);
          return current;
        }),
        Stream.takeUntil((state) => state.resync !== null),
        Stream.concat(Stream.suspend(() => go(current))),
      );
    });
  return go(emptyDomainProjectionState);
}
