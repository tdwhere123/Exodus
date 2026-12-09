import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";

import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";

/** Subscribe before the initial read: commits during the query remain queued. */
export const waitForExodusCommit = <A, E, R>(
  read: Effect.Effect<A, E, R>,
  ready: (value: A) => boolean,
  budget: "8 seconds" | "10 seconds",
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore;
      const { commits } = yield* store.subscribeExodusCommits;
      let value = yield* read;
      while (!ready(value)) {
        yield* PubSub.take(commits);
        value = yield* read;
      }
      return value;
    }),
  ).pipe(Effect.timeout(budget));
