import {
  ObservationChangeFeed,
  type ObservationChangeFeedEvent,
  type ObservationConsumerScope,
  type ObservationFactRecord,
  type ObservationFeedCoverage,
  type ObservationFeedCursor,
  type ObservationFeedError,
  type ObservationFeedPage,
} from "@exodus/observation-core/feed";
import type { ObservationHistoryGap } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

const DEFAULT_PAGE_LIMIT = 64;
const MAX_PAGE_LIMIT = 256;

const normalizePageLimit = (pageLimit?: number): number =>
  Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.trunc(pageLimit ?? DEFAULT_PAGE_LIMIT) || 1));

export interface ObservationFeedWaitInput {
  readonly scope: ObservationConsumerScope;
  readonly afterCursor: ObservationFeedCursor | null;
  readonly match: (fact: ObservationFactRecord) => boolean;
  readonly pageLimit?: number | undefined;
}

export type ObservationFeedWaitResult =
  | {
      readonly kind: "matched";
      readonly fact: ObservationFactRecord;
      readonly nextCursor: ObservationFeedCursor;
      readonly coverage: ObservationFeedCoverage;
    }
  | {
      readonly kind: "history_gap";
      readonly gap: ObservationHistoryGap;
      readonly nextCursor: ObservationFeedCursor | null;
      readonly coverage: ObservationFeedCoverage;
    };

export type ObservationFeedPollResult =
  | ObservationFeedWaitResult
  | {
      readonly kind: "pending";
      readonly nextCursor: ObservationFeedCursor | null;
      readonly hasMore: boolean;
      readonly coverage: ObservationFeedCoverage;
    };

const evaluatePage = (
  page: ObservationFeedPage,
  match: (fact: ObservationFactRecord) => boolean,
): Effect.Effect<ObservationFeedPollResult, ObservationFeedError> => {
  const matched = page.facts.find(match);
  if (matched !== undefined) {
    if (page.nextCursor === null) {
      return Effect.fail({ _tag: "internal_fault" } as const);
    }
    return Effect.succeed({
      kind: "matched",
      fact: matched,
      nextCursor: page.nextCursor,
      coverage: page.coverage,
    });
  }
  const gap = page.coverage.gaps[0];
  if (gap !== undefined) {
    return Effect.succeed({
      kind: "history_gap",
      gap,
      nextCursor: page.nextCursor,
      coverage: page.coverage,
    });
  }
  return Effect.succeed({
    kind: "pending",
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
    coverage: page.coverage,
  });
};

const evaluateStreamEvent =
  (match: (fact: ObservationFactRecord) => boolean) =>
  (
    event: ObservationChangeFeedEvent,
  ): Effect.Effect<Result.Result<ObservationFeedWaitResult, void>, ObservationFeedError> => {
    switch (event._tag) {
      case "facts":
        return Effect.map(evaluatePage(event.page, match), (evaluated) =>
          evaluated.kind === "pending" ? Result.failVoid : Result.succeed(evaluated),
        );
      case "gap_detected":
        return Effect.succeed(
          Result.succeed({
            kind: "history_gap",
            gap: event.gap,
            nextCursor: event.cursor,
            coverage: { intervals: [], gaps: [event.gap], hasHistoryGap: true },
          }),
        );
      case "resync_required":
        return Effect.fail({ _tag: "invalid_cursor", reason: "expired" } as const);
    }
  };

export const pollObservationFeedStep = Effect.fn("Workflows.pollObservationFeedStep")(function* (
  input: ObservationFeedWaitInput,
): Effect.fn.Return<ObservationFeedPollResult, ObservationFeedError, ObservationChangeFeed> {
  const feed = yield* ObservationChangeFeed;
  const page = yield* feed.readAfter(
    input.scope,
    input.afterCursor,
    normalizePageLimit(input.pageLimit),
  );
  return yield* evaluatePage(page, input.match);
});

export const waitForObservationFact = Effect.fn("Workflows.waitForObservationFact")(function* (
  input: ObservationFeedWaitInput,
): Effect.fn.Return<ObservationFeedWaitResult, ObservationFeedError, ObservationChangeFeed> {
  const feed = yield* ObservationChangeFeed;
  let cursor = input.afterCursor;
  while (true) {
    const step = yield* pollObservationFeedStep({
      scope: input.scope,
      afterCursor: cursor,
      match: input.match,
      ...(input.pageLimit === undefined ? {} : { pageLimit: input.pageLimit }),
    });
    if (step.kind === "matched" || step.kind === "history_gap") {
      return step;
    }
    cursor = step.nextCursor;
    if (!step.hasMore) break;
  }
  const found = yield* feed.subscribe(input.scope, cursor).pipe(
    Stream.mapEffect(evaluateStreamEvent(input.match)),
    Stream.filterMap((result) => result),
    Stream.runHead,
  );
  if (Option.isNone(found)) {
    return yield* Effect.fail({ _tag: "internal_fault" } as const);
  }
  return found.value;
});
