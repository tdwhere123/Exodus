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
  headSha: Schema.optionalKey(Schema.String),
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

export const PULL_REQUEST_POLL_MS = 60_000;
const MAX_CHECK_SAMPLE_GAP_MS = 90_000;
const CheckGrace = Schema.Struct({
  head: Schema.String,
  since: Schema.Number,
  seenAt: Schema.Number,
});
type CheckGrace = typeof CheckGrace.Type;
const CheckState = Schema.Struct({
  checkGrace: Schema.optionalKey(CheckGrace),
  checkInvalidatedAt: Schema.optionalKey(Schema.Number),
});
const readCheckState = Schema.decodeUnknownOption(Schema.fromJsonString(CheckState));
const checkStateOf = (watchJson: string | null): typeof CheckState.Type =>
  Option.getOrElse(readCheckState(watchJson), () => ({}));
const encodeCheckGrace = Schema.encodeSync(Schema.fromJsonString(CheckGrace));

function observeChecks(
  previous: CheckGrace | null,
  until: typeof PullRequestWait.Type.until,
  standing: PullRequestStanding,
  head: string | undefined,
  at: number,
) {
  if (standing.state !== "open" || standing.checks !== "none" || !head || until !== "checks")
    return { next: null, settled: isSettled(until, standing, 0) };
  if (previous?.head === head && at === previous.seenAt) return { next: previous, settled: false };
  const since =
    previous?.head === head &&
    at >= previous.seenAt &&
    at - previous.seenAt <= MAX_CHECK_SAMPLE_GAP_MS
      ? previous.since
      : at;
  return { next: { head, since, seenAt: at }, settled: isSettled(until, standing, at - since) };
}

export const writePullRequestCheckGrace = Effect.fn("WorkflowPullRequestWait.writeGrace")(
  function* (
    wait: Pick<WaitRow, "run_id" | "name" | "token">,
    next: CheckGrace | null | "invalidate",
  ) {
    const sql = yield* SqlClient.SqlClient;
    const json = next === null || next === "invalidate" ? null : encodeCheckGrace(next);
    const failedAt = next === "invalidate" ? DateTime.toEpochMillis(yield* DateTime.now) : null;
    yield* sql`
    UPDATE workflow_waits SET watch_json =
      CASE WHEN ${failedAt} IS NOT NULL THEN
              json_set(json_remove(watch_json, '$.checkGrace'), '$.checkInvalidatedAt', ${failedAt})
           WHEN ${json} IS NULL THEN json_remove(watch_json, '$.checkGrace')
           ELSE json_set(watch_json, '$.checkGrace', json(${json})) END
    WHERE run_id = ${wait.run_id} AND name = ${wait.name} AND token = ${wait.token}
      AND watch_json IS NOT NULL AND signalled_at IS NULL
  `;
  },
);

function makePullRequestFeedWait(
  store: WorkflowStore["Service"],
  feed: ObservationChangeFeed["Service"],
) {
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
          const [current] = yield* sql<{ watch_json: string }>`
            SELECT watch_json FROM workflow_waits
            WHERE run_id = ${wait.run_id} AND name = ${wait.name} AND token = ${wait.token}
              AND watch_json IS NOT NULL AND signalled_at IS NULL
          `;
          if (current === undefined) return;
          const { checkGrace, checkInvalidatedAt } = checkStateOf(current.watch_json);
          const saved = yield* readConsumerCursorInTx(scope);
          let cursor = saved;
          const priorGrace = checkGrace ?? null;
          let grace = priorGrace;
          let caughtUp = false;
          const latest: {
            observation?: typeof PullRequestObservation.Type;
            at?: number;
            settled?: boolean;
          } = {};
          while (true) {
            const step = yield* pollObservationFeedStep({
              scope,
              afterCursor: cursor,
              match: ({ payload, occurredAt }) => {
                const at = Date.parse(occurredAt);
                if (checkInvalidatedAt !== undefined && at <= checkInvalidatedAt) return false;
                const decoded = readStanding(payload);
                if (Option.isNone(decoded)) {
                  grace = null;
                  latest.settled = false;
                  return false;
                }
                const { standing, headSha } = decoded.value;
                const sample = observeChecks(grace, watch.until, standing, headSha, at);
                grace = sample.next;
                latest.observation = decoded.value;
                latest.at = at;
                latest.settled = sample.settled;
                // The next unread observation can name a new head or a changed check.
                return false;
              },
            }).pipe(Effect.provideService(ObservationChangeFeed, feed));
            cursor = step.nextCursor;
            if (step.kind === "history_gap") {
              yield* Effect.logWarning(
                "Workflow pull request wait encountered an observation gap",
                {
                  runId: wait.run_id,
                  step: wait.name,
                  gap: step.gap,
                },
              );
              grace = null;
              break;
            }
            if (step.kind !== "pending" || !step.hasMore) {
              caughtUp = true;
              break;
            }
          }
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const woke =
            caughtUp &&
            latest.settled &&
            latest.observation &&
            latest.at !== undefined &&
            now - latest.at <= MAX_CHECK_SAMPLE_GAP_MS
              ? { expired: false, value: latest.observation.standing }
              : undefined;
          if (woke === undefined && grace !== priorGrace)
            yield* writePullRequestCheckGrace(wait, grace);
          if (cursor === null || cursor.token === saved?.token) return;
          if (woke !== undefined && !(yield* store.waitSignalled(wait.run_id, wait.name, woke)))
            return;
          yield* advanceConsumerCursorInTx(scope, cursor);
          const reference = latest.observation?.reference;
          if (reference !== undefined) yield* noteFor(store, wait.run_id, wait.name, reference);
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
  const poll = Effect.fn("WorkflowEngine.pollPullRequestWait")(function* (
    wait: WaitRow,
    watch: typeof PullRequestWait.Type,
  ) {
    const id = pullRequestWaitSubscriptionId(wait.run_id, wait.name);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const last = lookedAt.get(id);
    if (last !== undefined && now - last < PULL_REQUEST_POLL_MS) return;
    lookedAt.set(id, now);
    const detail = yield* forge.pullRequests
      .read(watch.pullRequest)
      .pipe(Effect.provideContext(stepReferences(store, wait.run_id, wait.name)));
    const standing = standingOf(detail);
    const before = checkStateOf(wait.watch_json).checkGrace ?? null;
    const sample = observeChecks(before, watch.until, standing, detail.headSha, now);
    if (!sample.settled) {
      if (sample.next !== before) yield* writePullRequestCheckGrace(wait, sample.next);
      return;
    }
    const woke = { expired: false, value: standing };
    if (!(yield* store.waitSignalled(wait.run_id, wait.name, woke))) return;
    lookedAt.delete(id);
    return woke;
  });
  return Effect.gen(function* () {
    const waits = yield* store.watches;
    const active = new Set<string>(
      waits.map(({ run_id, name }) => pullRequestWaitSubscriptionId(run_id, name)),
    );
    for (const id of lookedAt.keys()) if (!active.has(id)) lookedAt.delete(id);
    for (const wait of waits) {
      const watch = parsePullRequestWait(wait.watch_json);
      if (watch === null) continue;
      const advance: Effect.Effect<typeof Woke.Type | undefined, WaitAdvanceError> = Option.isSome(
        consume,
      )
        ? consume.value(wait, watch).pipe(Effect.provideService(SqlClient.SqlClient, sql))
        : poll(wait, watch).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      const woke = yield* advance.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Workflow pull request wait could not advance", {
            runId: wait.run_id,
            step: wait.name,
            error,
          }).pipe(
            Effect.andThen(
              writePullRequestCheckGrace(wait, "invalidate").pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
                Effect.ignore,
              ),
            ),
            Effect.as(undefined),
          ),
        ),
      );
      if (woke !== undefined) yield* wake(wait, woke);
    }
  }).pipe(Effect.withSpan("WorkflowEngine.fireWatches"));
});
