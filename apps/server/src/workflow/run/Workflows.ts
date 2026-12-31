import {
  WorkflowQuestion,
  type WorkflowCounts,
  type WorkflowHook,
  type WorkflowRunReference,
  type WorkflowRunsSnapshot,
  type WorkflowSummary,
} from "@exodus/contracts/workflow";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { WebhookRequest } from "../definition/triggers.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import type { TriggerCoverageMode, TriggerCursorCoverage } from "./WorkflowStore.ts";

export type { TriggerCoverageMode, TriggerCursorCoverage };

/** Hook ids of workflows start with this; a scheduled task's hook id never does. */
export const HOOK_PREFIX = "wf-";

// The dot between the two parts is never in either, so no two hooks share an id.
const hookPart = (part: string) => encodeURIComponent(part).replaceAll(".", "%2E");
/** The id of the hook `name` of `workflow`, which its URL and its secret are kept by. */
export const hookId = (workflow: string, name: string) =>
  `${HOOK_PREFIX}${hookPart(workflow)}.${hookPart(name)}`;

export class WorkflowNotRegisteredError extends Schema.TaggedError<WorkflowNotRegisteredError>()(
  "WorkflowNotRegisteredError",
  { workflow: Schema.String, version: Schema.optional(Schema.Number) },
) {
  override get message(): string {
    return this.version === undefined
      ? `No workflow named ${this.workflow} is registered.`
      : `Version ${this.version} of workflow ${this.workflow} is not registered.`;
  }
}

export class WorkflowRunNotFoundError extends Schema.TaggedError<WorkflowRunNotFoundError>()(
  "WorkflowRunNotFoundError",
  { runId: Schema.String },
) {
  override get message(): string {
    return `Workflow run ${this.runId} was not found.`;
  }
}

export class WorkflowInputError extends Schema.TaggedError<WorkflowInputError>()(
  "WorkflowInputError",
  { problem: Schema.String },
) {
  override get message(): string {
    return this.problem;
  }
}

export { WorkflowQuestion };

export type WorkflowError =
  | WorkflowNotRegisteredError
  | WorkflowRunNotFoundError
  | WorkflowInputError;

export class Workflows extends Context.Service<
  Workflows,
  {
    /** Start a run. A second start with the same key is the same run. */
    readonly start: (
      workflow: string,
      input: unknown,
      options: {
        readonly idempotencyKey: string;
        /** The run that started this one and the optional wait that hears how it ends. */
        readonly parent?: WorkflowStore.RunParent;
        /** The version to run, when the caller holds a definition. Without it, the newest. */
        readonly version?: number;
      },
    ) => Effect.Effect<{ readonly runId: string }, WorkflowError>;
    /**
     * Say that something a run waits on happened. `delivered` woke a wait; `buffered` is kept for
     * a wait that has not opened yet, for `ttl` (seven days by default).
     */
    readonly signal: (
      address: WorkflowStore.SignalAddress,
      value: Schema.Json,
      options: { readonly id: string; readonly ttl?: Duration.Input },
    ) => Effect.Effect<"delivered" | "buffered", WorkflowInputError>;
    /**
     * Answer the question a run asks a person. One answer per time it is asked: a second, a
     * double click, wakes nothing and is not kept for later.
     */
    readonly answer: (
      runId: string,
      name: string,
      value: Schema.Json,
    ) => Effect.Effect<void, WorkflowInputError>;
    /** Run a paused run's failed step again. */
    readonly resume: (runId: string) => Effect.Effect<void, WorkflowError>;
    readonly cancel: (runId: string, reason?: string) => Effect.Effect<void, WorkflowError>;
    readonly get: (runId: string) => Effect.Effect<
      {
        readonly run: WorkflowStore.WorkflowRun;
        readonly plan?: import("@exodus/contracts/workflow").WorkflowPlan;
        readonly planInput?: Schema.Json;
        readonly steps: ReadonlyArray<WorkflowStore.WorkflowStep>;
        readonly references: ReadonlyArray<WorkflowRunReference>;
      },
      WorkflowRunNotFoundError | WorkflowInputError
    >;
    readonly list: (filter?: {
      readonly status?: WorkflowStore.WorkflowRunStatus;
    }) => Effect.Effect<ReadonlyArray<WorkflowStore.WorkflowRun>, WorkflowInputError>;
    /** The run once `done` holds for it. Looks now, then on every change to the run. */
    readonly waitFor: (
      runId: string,
      done: (run: WorkflowStore.WorkflowRun) => boolean,
    ) => Effect.Effect<WorkflowStore.WorkflowRun>;
    /** The questions runs are waiting on a person to answer, oldest first. */
    readonly questions: Effect.Effect<ReadonlyArray<WorkflowQuestion>, WorkflowInputError>;
    /** What each run that has not ended is a run of, however many: no list limit applies. */
    readonly unfinished: Effect.Effect<
      ReadonlyArray<{ readonly workflow: string; readonly version: number }>
    >;
    /** The hook URLs of the registered workflows. */
    readonly hooks: Effect.Effect<ReadonlyArray<WorkflowHook>, WorkflowInputError>;
    /**
     * Start the run a request to a hook asks for. Nothing, for a hook or token that is not known.
     * `deliveryId` names the delivery when its carrier vouches for one, so its retry is one run.
     */
    readonly deliver: (delivery: {
      readonly hookId: string;
      readonly token: string;
      readonly request: WebhookRequest;
      readonly deliveryId?: string;
    }) => Effect.Effect<Option.Option<{ readonly runId: string }>, WorkflowError>;
    /** What workflows keep in the store under keys starting with `prefix`, for a person to see. */
    readonly stored: (
      prefix: string,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly key: string; readonly value: Schema.Json }>,
      WorkflowInputError
    >;
    /** Set a key of the store from outside a run, as a person flipping a switch does. */
    readonly storeSet: (key: string, value: Schema.Json) => Effect.Effect<void, WorkflowInputError>;
    readonly storeDelete: (key: string) => Effect.Effect<void, WorkflowInputError>;
    /** Persisted cursor coverage records for workflow triggers (`full_catchup`, `latest_snapshot`, `history_gap`). */
    readonly triggerCursorCoverage: (
      triggerId?: string,
    ) => Effect.Effect<ReadonlyArray<TriggerCursorCoverage>, WorkflowInputError>;
    /** Recent runs and open questions, now and again after every change. */
    readonly watch: Stream.Stream<WorkflowRunsSnapshot>;
    /** How much is going on, now and again whenever a count changes. */
    readonly counts: Stream.Stream<WorkflowCounts>;
    /**
     * Deliver timeouts to waits past their deadline, drop expired mail, and resume paused runs
     * whose rest is over. Runs by itself every few seconds.
     */
    readonly sweep: Effect.Effect<void>;
  }
>()("@exodus/server/workflow/run/Workflows") {}

const WATCH_SETTLE = "100 millis";

const toRunRow = (
  row: WorkflowStore.RunRow,
  hasTag: (engineTag: string) => boolean,
  resumesAt: (row: WorkflowStore.RunRow) => string | null,
): WorkflowStore.WorkflowRun => ({
  runId: row.run_id,
  workflow: row.workflow,
  version: Number(row.version),
  title: row.title,
  status: row.status,
  detail: row.detail,
  result: row.result_json === null ? null : WorkflowStore.jsonValue(row.result_json),
  pauses: Number(row.pauses),
  retired: row.ended_at === null && !hasTag(row.engine_tag),
  resumesAt: resumesAt(row),
  parentRunId: row.parent_run_id,
  parentStep: row.parent_wait,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
  endedAt: row.ended_at,
});

export interface StoreReadOptions {
  readonly planFor?: (tag: string) => import("@exodus/contracts/workflow").WorkflowPlan | undefined;
  readonly workflows?: ReadonlyArray<WorkflowSummary>;
  readonly hasTag?: (engineTag: string) => boolean;
  readonly resumesAt?: (row: WorkflowStore.RunRow) => string | null;
}

/** Shared read-only workflow queries and change streams backed directly by `WorkflowStore`. */
export const readFromStore = (
  store: WorkflowStore.WorkflowStore["Service"],
  options?: StoreReadOptions,
) => {
  const hasTag = options?.hasTag ?? (() => false);
  const resumesAt = options?.resumesAt ?? (() => null);
  const workflows = options?.workflows ?? [];
  const toRun = (row: WorkflowStore.RunRow) => toRunRow(row, hasTag, resumesAt);
  const questions = Effect.flatMap(store.requests, (waits) =>
    Effect.forEach(
      waits.filter((wait) => wait.request_json !== null),
      (wait) =>
        Effect.map(store.latestThread(wait.run_id), (thread) => ({
          runId: wait.run_id,
          name: wait.name,
          request: WorkflowStore.jsonValue(wait.request_json ?? "null"),
          askedAt: wait.opened_at,
          thread,
        })),
    ),
  );
  const snapshot = Effect.all({
    workflows: Effect.succeed(workflows),
    runs: Effect.map(store.runs(undefined), (rows) => rows.map(toRun)),
    questions,
  });
  const watch: Workflows["Service"]["watch"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribed before the first look, so a change in between is not missed.
      const changes = yield* PubSub.subscribe(store.changes);
      return Stream.concat(
        Stream.fromEffect(snapshot),
        // A run writes several rows per step; one list answers a burst of them.
        Stream.fromSubscription(changes).pipe(
          Stream.debounce(WATCH_SETTLE),
          Stream.mapEffect(() => snapshot),
        ),
      );
    }),
  );
  const counts: Workflows["Service"]["counts"] = Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* PubSub.subscribe(store.changes);
      return Stream.concat(
        Stream.fromEffect(store.counts),
        Stream.fromSubscription(changes).pipe(
          Stream.debounce(WATCH_SETTLE),
          Stream.mapEffect(() => store.counts),
        ),
        // Most changes move no count, and a badge has no use for hearing of those.
      ).pipe(Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)));
    }),
  );
  return {
    toRun,
    get: Effect.fn("Workflows.get")(function* (runId: string) {
      const row = yield* store.run(runId);
      if (row === undefined) return yield* new WorkflowRunNotFoundError({ runId });
      const steps = yield* store.steps(runId, true);
      const plan = options?.planFor?.(row.engine_tag);
      return {
        run: toRun(row),
        ...(plan
          ? {
              plan,
              ...(row.input_json === null
                ? {}
                : { planInput: WorkflowStore.jsonValue(row.input_json) }),
            }
          : {}),
        references: yield* store.references(runId),
        steps: steps.map((step) => ({
          name: step.name,
          kind: step.kind,
          status: step.status,
          attempts: Number(step.attempts),
          detail: step.detail,
          threadId: step.thread_id,
          environmentId: step.environment_id,
          ...(step.modelEvidence === undefined ? {} : { modelEvidence: step.modelEvidence }),
          result: step.result_json === null ? null : WorkflowStore.jsonValue(step.result_json),
          said: step.said,
          startedAt: step.started_at,
          endedAt: step.ended_at,
        })),
      };
    }),
    list: Effect.fn("Workflows.list")(function* (filter?: {
      readonly status?: WorkflowStore.WorkflowRunStatus;
    }) {
      return (yield* store.runs(filter?.status)).map(toRun);
    }),
    waitFor: Effect.fn("Workflows.waitFor")(function* (
      runId: string,
      done: (run: WorkflowStore.WorkflowRun) => boolean,
    ) {
      // Subscribed before the first look, so a change in between is not missed.
      const changes = yield* PubSub.subscribe(store.changes);
      while (true) {
        const row = yield* store.run(runId);
        if (row !== undefined) {
          const mapped = toRun(row);
          if (done(mapped)) return mapped;
        }
        yield* Effect.repeat(PubSub.take(changes), { until: (changed) => changed === runId });
      }
    }, Effect.scoped),
    questions,
    stored: Effect.fn("Workflows.stored")(function* (prefix: string) {
      return yield* store.stored(prefix);
    }),
    triggerCursorCoverage: Effect.fn("Workflows.triggerCursorCoverage")(function* (
      triggerId?: string,
    ) {
      return yield* store.triggerCursorCoverage(triggerId);
    }),
    watch,
    counts,
  };
};

export const initialOpenedCursorCoverage = (
  nowIso: string,
): WorkflowStore.TriggerCursorCoverageInput => ({
  watermarkAt: nowIso,
  coverageMode: "latest_snapshot",
  gapReason: null,
  coveredFromAt: nowIso,
  coveredToAt: nowIso,
  gapFromAt: null,
  gapToAt: null,
  observedCount: 0,
  updatedAt: nowIso,
});

const millisOf = (at: string) =>
  Option.match(DateTime.make(at), { onNone: () => undefined, onSome: DateTime.toEpochMillis });

export const analyzeOpenedPoll = <Entry extends { readonly createdAt: string }>(
  entries: ReadonlyArray<Entry>,
  since: string,
  sinceMillis: number,
  nowIso: string,
  pageLimit: number,
  incomplete?: boolean,
) => {
  const dated = entries.flatMap((entry) => {
    const created = millisOf(entry.createdAt);
    return created === undefined ? [] : [{ entry, created }];
  });
  const oldestCreated = dated.reduce<number | undefined>(
    (min, item) => (min === undefined || item.created < min ? item.created : min),
    undefined,
  );
  // From the mark on, not after it: two items can share a moment. As times, since a
  // host writes them in its own format and the mark is ours.
  const fresh = dated
    .filter((item) => item.created >= sinceMillis)
    .toSorted((a, b) => a.created - b.created);
  const saturated =
    incomplete ??
    (entries.length >= pageLimit && (oldestCreated === undefined || oldestCreated >= sinceMillis));
  const oldestIso =
    oldestCreated === undefined ? null : DateTime.formatIso(DateTime.makeUnsafe(oldestCreated));
  // An incomplete updated-order scan proves no contiguous span in creation time.
  const coveredFromAt = incomplete ? null : saturated ? oldestIso : since;
  const makeCoverage = (
    watermarkAt: string,
    coveredToAt: string | null,
  ): WorkflowStore.TriggerCursorCoverageInput => ({
    watermarkAt,
    coverageMode: saturated ? "history_gap" : "full_catchup",
    gapReason: saturated ? "poll_page_saturated" : null,
    coveredFromAt,
    coveredToAt,
    gapFromAt: saturated ? since : null,
    gapToAt: incomplete
      ? nowIso < since
        ? since
        : nowIso
      : saturated
        ? (oldestIso ?? nowIso)
        : null,
    observedCount: entries.length,
    updatedAt: nowIso,
  });
  return {
    fresh,
    saturated,
    emptyCoverage: makeCoverage(since, saturated ? coveredFromAt : nowIso),
    coverageFor: (createdIso: string) =>
      incomplete ? makeCoverage(since, null) : makeCoverage(createdIso, createdIso),
  };
};

const refuse = Effect.fn("Workflows.disabled")(function* () {
  return yield* new WorkflowInputError({
    problem:
      "This server defines no workflows yet. Add a file to the workflows folder of its Exodus home.",
  });
});

/** The service with nothing registered and no engine behind it. */
export const disabled = Workflows.of({
  start: refuse,
  signal: refuse,
  answer: refuse,
  resume: refuse,
  cancel: refuse,
  get: Effect.fn("Workflows.get")(function* (runId) {
    return yield* new WorkflowRunNotFoundError({ runId });
  }),
  list: Effect.fn("Workflows.list")(function* () {
    return yield* Effect.succeed<ReadonlyArray<WorkflowStore.WorkflowRun>>([]);
  }),
  waitFor: Effect.fn("Workflows.waitFor")(function* () {
    return yield* Effect.never;
  }),
  questions: Effect.succeed([]),
  unfinished: Effect.succeed([]),
  hooks: Effect.succeed([]),
  deliver: Effect.fn("Workflows.deliver")(function* () {
    return yield* Effect.succeed(Option.none<{ readonly runId: string }>());
  }),
  stored: Effect.fn("Workflows.stored")(function* () {
    return yield* Effect.succeed<ReadonlyArray<{ key: string; value: Schema.Json }>>([]);
  }),
  storeSet: refuse,
  storeDelete: refuse,
  triggerCursorCoverage: Effect.fn("Workflows.triggerCursorCoverage")(function* () {
    return yield* Effect.succeed<ReadonlyArray<TriggerCursorCoverage>>([]);
  }),
  watch: Stream.concat(Stream.make({ workflows: [], runs: [], questions: [] }), Stream.never),
  counts: Stream.concat(Stream.make({ needsYou: 0, active: 0, total: 0 }), Stream.never),
  sweep: Effect.void,
});
export const layerDisabled = Layer.succeed(Workflows, disabled);

/** Read-only dormant service backed by `WorkflowStore` when no definitions or active runs need an engine. */
export const dormant = (store: WorkflowStore.WorkflowStore["Service"]): Workflows["Service"] =>
  Workflows.of({
    ...disabled,
    ...readFromStore(store),
    unfinished: store.unfinished,
  });

/** Delegate all `Workflows` methods to `current` except the caller's own `waitFor`, `watch`, and `counts`. */
export const forward = (
  current: Effect.Effect<Workflows["Service"]>,
  streams: Pick<Workflows["Service"], "waitFor" | "watch" | "counts">,
): Workflows["Service"] =>
  Workflows.of({
    start: Effect.fn("Workflows.start")(function* (...input) {
      return yield* (yield* current).start(...input);
    }),
    signal: Effect.fn("Workflows.signal")(function* (...input) {
      return yield* (yield* current).signal(...input);
    }),
    answer: Effect.fn("Workflows.answer")(function* (...input) {
      return yield* (yield* current).answer(...input);
    }),
    resume: Effect.fn("Workflows.resume")(function* (...input) {
      return yield* (yield* current).resume(...input);
    }),
    cancel: Effect.fn("Workflows.cancel")(function* (...input) {
      return yield* (yield* current).cancel(...input);
    }),
    get: Effect.fn("Workflows.get")(function* (...input) {
      return yield* (yield* current).get(...input);
    }),
    list: Effect.fn("Workflows.list")(function* (...input) {
      return yield* (yield* current).list(...input);
    }),
    waitFor: streams.waitFor,
    questions: Effect.flatMap(current, (live) => live.questions),
    unfinished: Effect.flatMap(current, (live) => live.unfinished),
    hooks: Effect.flatMap(current, (live) => live.hooks),
    deliver: Effect.fn("Workflows.deliver")(function* (...input) {
      return yield* (yield* current).deliver(...input);
    }),
    stored: Effect.fn("Workflows.stored")(function* (...input) {
      return yield* (yield* current).stored(...input);
    }),
    storeSet: Effect.fn("Workflows.storeSet")(function* (...input) {
      return yield* (yield* current).storeSet(...input);
    }),
    storeDelete: Effect.fn("Workflows.storeDelete")(function* (...input) {
      return yield* (yield* current).storeDelete(...input);
    }),
    triggerCursorCoverage: Effect.fn("Workflows.triggerCursorCoverage")(function* (...input) {
      return yield* (yield* current).triggerCursorCoverage(...input);
    }),
    watch: streams.watch,
    counts: streams.counts,
    sweep: Effect.flatMap(current, (live) => live.sweep),
  });

export const OFF =
  'Workflows are off on this server. Turn them on in its Settings → Labs → Workflows, or without a desktop, set "workflowsEnabled": true in userdata/settings.json in its Exodus home (~/.exodus-release by default).';

const refuseOff = Effect.fn("Workflows.off")(function* () {
  return yield* new WorkflowInputError({ problem: OFF });
});

/**
 * The service while workflows are off: every request is refused, and a hook answers as one that
 * is not there.
 */
export const off = Workflows.of({
  ...disabled,
  start: refuseOff,
  signal: refuseOff,
  answer: refuseOff,
  resume: refuseOff,
  cancel: refuseOff,
  get: refuseOff,
  list: refuseOff,
  questions: refuseOff(),
  hooks: refuseOff(),
  stored: refuseOff,
  storeSet: refuseOff,
  storeDelete: refuseOff,
  triggerCursorCoverage: refuseOff,
});
