import {
  PositiveInt,
  ProjectId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import {
  ObservationChangeFeed,
  type ObservationConsumerScope,
  type ObservationFeedError,
} from "@exodus/observation-core/feed";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  advanceConsumerCursorInTx,
  readConsumerCursorInTx,
} from "../../observation/feed/observationConsumerCursor.ts";
import { observationPayloadDigest } from "../../observation/truth/observationStore.ts";
import {
  isSettled,
  PullRequestStanding,
  standingOf,
  type WorkflowForge,
  type WorkflowForgeError,
} from "./WorkflowForge.ts";
import type { WaitRow, WorkflowStore } from "../run/WorkflowStore.ts";
import { noteFor, stepReferences } from "../step/runReferences.ts";
import type { Woke } from "../definition/workflow.ts";
import { pollObservationFeedStep } from "./observationFeedWait.ts";

export const pullRequestWaitSubscriptionId = (runId: string, name: string) =>
  ObservationSubscriptionId.make(
    `workflow-pull-request:${observationPayloadDigest(JSON.stringify([runId, name]))}`,
  );

const PullRequestObservation = Schema.Struct({
  standing: PullRequestStanding,
  reference: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.String,
      key: Schema.String,
      address: Schema.Json,
      title: Schema.String,
      url: Schema.optionalKey(Schema.NullOr(Schema.String)),
      state: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
const readStanding = Schema.decodeUnknownOption(PullRequestObservation);
const decodeStanding = Schema.decodeUnknownEffect(PullRequestObservation);
const PullRequestWait = Schema.Struct({
  kind: Schema.Literal("pullRequest"),
  until: Schema.Literals(["checks", "merged", "closed"]),
  pullRequest: Schema.Union([
    Schema.Struct({ project: Schema.String, url: Schema.String }),
    Schema.Struct({
      projectId: ProjectId,
      host: Schema.String,
      repository: Schema.String,
      number: PositiveInt,
    }),
  ]),
});
const decodeWait = Schema.decodeUnknownOption(Schema.fromJsonString(PullRequestWait));
export const parsePullRequestWait = (json: string | null) => Option.getOrNull(decodeWait(json));

type WaitAdvanceError = ObservationFeedError | SqlError | Schema.SchemaError | WorkflowForgeError;

function makePullRequestFeedWait(
  store: WorkflowStore["Service"],
  feed: ObservationChangeFeed["Service"],
) {
  const noChecksSince = new Map<string, number>();
  return Effect.fn("WorkflowEngine.consumePullRequestWait")(function* (
    wait: WaitRow,
    watch: typeof PullRequestWait.Type,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const subscriptionId = pullRequestWaitSubscriptionId(wait.run_id, wait.name);
    const scope = {
      subscriptionId,
      consumer: "workflow",
      consumerId: subscriptionId,
      sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
    } satisfies ObservationConsumerScope;
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const saved = yield* readConsumerCursorInTx(scope);
          let cursor = saved;
          let woke: typeof Woke.Type | undefined;
          const latest: { observation?: typeof PullRequestObservation.Type } = {};
          while (true) {
            const step = yield* pollObservationFeedStep({
              scope,
              afterCursor: cursor,
              match: ({ payload, occurredAt }) => {
                const decoded = readStanding(payload);
                if (Option.isNone(decoded)) return false;
                latest.observation = decoded.value;
                const { standing } = decoded.value;
                const at = Date.parse(occurredAt);
                if (standing.checks !== "none") noChecksSince.delete(subscriptionId);
                else if (!noChecksSince.has(subscriptionId)) noChecksSince.set(subscriptionId, at);
                return isSettled(
                  watch.until,
                  standing,
                  at - (noChecksSince.get(subscriptionId) ?? at),
                );
              },
            }).pipe(Effect.provideService(ObservationChangeFeed, feed));
            cursor = step.nextCursor;
            if (step.kind === "matched") {
              const { standing } = yield* decodeStanding(step.fact.payload);
              woke = { expired: false, value: standing };
              break;
            }
            if (step.kind === "history_gap") {
              yield* Effect.logWarning(
                "Workflow pull request wait encountered an observation gap",
                {
                  runId: wait.run_id,
                  step: wait.name,
                  gap: step.gap,
                },
              );
              noChecksSince.delete(subscriptionId);
              break;
            }
            if (!step.hasMore) break;
          }
          if (cursor === null || cursor.token === saved?.token) return;
          if (woke !== undefined && !(yield* store.waitSignalled(wait.run_id, wait.name, woke)))
            return;
          yield* advanceConsumerCursorInTx(scope, cursor);
          const reference = latest.observation?.reference;
          if (reference !== undefined) yield* noteFor(store, wait.run_id, wait.name, reference);
          if (woke !== undefined) noChecksSince.delete(subscriptionId);
          return woke;
        }),
      )
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false));
  });
}

export const makePullRequestWaitSweep = Effect.fn("makePullRequestWaitSweep")(function* (input: {
  readonly store: WorkflowStore["Service"];
  readonly forge: WorkflowForge["Service"];
  readonly wake: (wait: WaitRow, value: typeof Woke.Type) => Effect.Effect<void>;
  readonly feed: Option.Option<ObservationChangeFeed["Service"]>;
}): Effect.fn.Return<Effect.Effect<void>, never, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const { store, forge, wake, feed } = input;
  const consume = Option.map(feed, (service) => makePullRequestFeedWait(store, service));
  const lookedAt = new Map<string, number>();
  const noChecksSince = new Map<string, number>();
  const poll = Effect.fn("WorkflowEngine.pollPullRequestWait")(function* (
    wait: WaitRow,
    watch: typeof PullRequestWait.Type,
  ) {
    const id = pullRequestWaitSubscriptionId(wait.run_id, wait.name);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const last = lookedAt.get(id);
    if (last !== undefined && now - last < 60_000) return;
    lookedAt.set(id, now);
    const detail = yield* forge.pullRequests
      .read(watch.pullRequest)
      .pipe(Effect.provideContext(stepReferences(store, wait.run_id, wait.name)));
    const standing = standingOf(detail);
    if (standing.checks !== "none") noChecksSince.delete(id);
    else if (!noChecksSince.has(id)) noChecksSince.set(id, now);
    if (!isSettled(watch.until, standing, now - (noChecksSince.get(id) ?? now))) return;
    const woke = { expired: false, value: standing };
    if (!(yield* store.waitSignalled(wait.run_id, wait.name, woke))) return;
    lookedAt.delete(id);
    noChecksSince.delete(id);
    return woke;
  });
  return Effect.gen(function* () {
    for (const wait of yield* store.watches) {
      const watch = parsePullRequestWait(wait.watch_json);
      if (watch === null) continue;
      const advance: Effect.Effect<typeof Woke.Type | undefined, WaitAdvanceError> = Option.isSome(
        consume,
      )
        ? consume.value(wait, watch).pipe(Effect.provideService(SqlClient.SqlClient, sql))
        : poll(wait, watch);
      const woke = yield* advance.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Workflow pull request wait could not advance", {
            runId: wait.run_id,
            step: wait.name,
            error,
          }).pipe(Effect.as(undefined)),
        ),
      );
      if (woke !== undefined) yield* wake(wait, woke);
    }
  }).pipe(Effect.withSpan("WorkflowEngine.fireWatches"));
});
