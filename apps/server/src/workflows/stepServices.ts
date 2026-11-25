// Host services for workflow runs, trigger observations, and their steps.
import { ProjectId } from "@exodus/contracts";
import {
  EntityVersion,
  ObservationDeliveryId,
  ObservationSubscriptionId,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  createSubscriptionInTx,
  readCursorInTx,
  recordDeliveryInTx,
  recordObservationFactInTx,
  upsertCursorInTx,
} from "../exodus/observation/observationStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { nextScheduledRunAt } from "../scheduledTasks/Schedule.ts";
import { checkOptions, isProjectPath } from "./options.ts";
import { type StepReferences, stepReferences } from "./runReferences.ts";
import type { OpenedTrigger, ScheduleTrigger, WebhookTrigger } from "./triggers.ts";
import { WorkflowAgentError, WorkflowAgents } from "./WorkflowAgents.ts";
import {
  WorkflowForge,
  WorkflowForgeWriteScope,
  type WorkflowWriteScope,
} from "./WorkflowForge.ts";
import { type WorkflowError, WorkflowInputError } from "./Workflows.ts";
import type {
  RunParent,
  SignalAddress,
  TriggerCoverageMode,
  TriggerCursorCoverageInput,
  WorkflowRunStatus,
  WorkflowStore,
} from "./WorkflowStore.ts";

type ObservedTrigger = ScheduleTrigger | WebhookTrigger | OpenedTrigger;

interface TriggerFact {
  readonly key: string;
  readonly occurredAt: string;
  readonly title: string;
  readonly payload: Schema.Json;
}

const triggerTarget = (workflow: string, trigger: ObservedTrigger) =>
  JSON.stringify([workflow, trigger.kind, trigger.kind === "webhook" ? trigger.name : trigger.id]);
const triggerSubscription = (target: string, projectId: ProjectId | null) =>
  ObservationSubscriptionId.make(JSON.stringify([target, projectId]));

interface TriggerRunScope extends WorkflowWriteScope {
  readonly requiresBot: boolean;
}

export const makeTriggerAccounting = Effect.fn("WorkflowTriggers.makeAccounting")(function* (
  store: WorkflowStore["Service"],
  definitions: ReadonlyMap<string, { readonly triggers: ReadonlyArray<ObservedTrigger> }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const projects = Option.getOrUndefined(
    yield* Effect.serviceOption(ProjectService.ProjectService),
  );
  const enabled =
    (yield* sql`
    SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'exodus_observation_subscriptions'
  `).length > 0;
  const projectIdOf = Effect.fn("WorkflowTriggers.projectId")(function* (project: string) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found =
      projects === undefined ? Option.none() : yield* projects.getByWorkspaceRoot(project);
    return Option.isSome(found) && found.value.deletedAt === null ? found.value.id : undefined;
  });
  const runScope = Effect.fn("WorkflowTriggers.runScope")(function* (
    runId: string,
  ): Effect.fn.Return<TriggerRunScope> {
    const row = yield* store.run(runId);
    if (row === undefined || row.idempotency_key.startsWith("hook:"))
      return { allowedProjectIds: [], requiresBot: true };
    const key = row.idempotency_key;
    if (!key.startsWith("trigger:")) return { requiresBot: false };
    const trigger = definitions
      .get(row.engine_tag)
      ?.triggers.find(
        (candidate) =>
          candidate.kind !== "webhook" &&
          key.startsWith(`trigger:${row.workflow}/${candidate.id}:`),
      );
    if (trigger?.kind === "schedule") return { requiresBot: true };
    const projectId =
      trigger !== undefined && "project" in trigger
        ? yield* projectIdOf(trigger.project).pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
    return { allowedProjectIds: projectId === undefined ? [] : [projectId], requiresBot: true };
  });

  const record = Effect.fn("WorkflowTriggers.recordObservation")(function* (
    workflow: string,
    trigger: ObservedTrigger,
    coverage: TriggerCursorCoverageInput,
    fact?: TriggerFact,
  ) {
    if (!enabled) return undefined;
    const projectId = "project" in trigger ? yield* projectIdOf(trigger.project) : null;
    if (projectId === undefined) {
      return yield* new WorkflowInputError({
        problem: "The workflow trigger's project could not be resolved.",
      });
    }
    const targetKey = triggerTarget(workflow, trigger);
    const subscriptionId = triggerSubscription(targetKey, projectId);
    const sourceKind =
      trigger.kind === "issues"
        ? "issue"
        : trigger.kind === "pullRequests"
          ? "pull_request"
          : trigger.kind;
    const receivedAt = coverage.updatedAt;
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const [stored] = yield* sql<{ status: string; version: EntityVersion }>`
        SELECT status, version FROM exodus_observation_subscriptions
        WHERE subscription_id = ${subscriptionId}
      `;
          const subscription =
            stored ??
            (yield* createSubscriptionInTx({
              subscriptionId,
              sourceKind,
              targetKey,
              credentialScopeKey: projectId === null ? "workflow" : `project:${projectId}`,
              filterDigest: targetKey,
              ownerKind: projectId === null ? "user_private" : "project",
              ownerId: projectId ?? "user",
              projectId,
              exclusiveBotId: null,
              schedule:
                trigger.kind === "schedule"
                  ? {
                      ...trigger.schedule,
                      ...("weekdays" in trigger.schedule && trigger.schedule.weekdays !== undefined
                        ? { weekdays: [...trigger.schedule.weekdays] }
                        : {}),
                    }
                  : null,
              // The workflow sweep already owns due processing for this subscription.
              nextDueAt: null,
              status: "active",
              createdAt: receivedAt,
              updatedAt: receivedAt,
            }));
          if (subscription.status !== "active") {
            return yield* new WorkflowInputError({
              problem: "The workflow observation subscription is inactive.",
            });
          }
          const existing = yield* readCursorInTx(subscriptionId);
          const cursor = {
            expectedVersion: existing?.version ?? null,
            cursorValue: coverage.watermarkAt,
            coverageMode: coverage.coverageMode,
            coveredFromAt: coverage.coveredFromAt,
            coveredThroughAt: coverage.coveredToAt,
            gapReason: coverage.gapReason,
            lastSyncAt: receivedAt,
          };
          const saveCursor = upsertCursorInTx({
            ...cursor,
            subscriptionId,
            expectedSubscriptionVersion: subscription.version,
          });
          if (fact === undefined) {
            yield* saveCursor;
            return undefined;
          }
          const result = yield* recordObservationFactInTx({
            subscriptionId,
            expectedSubscriptionVersion: subscription.version,
            cursor,
            dedupeKey: fact.key,
            occurredAt: fact.occurredAt,
            receivedAt,
            relayReceivedAt: null,
            summaryTitle: fact.title.trim().slice(0, 256) || "Workflow trigger",
            payload: fact.payload,
            createdAt: receivedAt,
          });
          if (result.kind === "duplicate" && trigger.kind !== "webhook") yield* saveCursor;
          return result.event;
        }),
      )
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(SqlClient.SafeIntegers, false),
      );
  });

  const admitDelivery = Effect.fn("WorkflowTriggers.admitDelivery")(function* (
    event: NonNullable<Effect.Success<ReturnType<typeof record>>>,
    runId: string,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const [active] = yield* sql`
      SELECT 1 FROM exodus_observation_subscriptions
      WHERE subscription_id = ${event.subscriptionId} AND status = 'active'
    `;
    if (active === undefined) {
      return yield* new WorkflowInputError({
        problem: "The workflow observation subscription is inactive.",
      });
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* recordDeliveryInTx({
      deliveryId: ObservationDeliveryId.make(`${event.eventId}:workflow`),
      subscriptionId: event.subscriptionId,
      ruleId: null,
      channel: "deterministic_execution",
      coalesceKey: event.dedupeKey,
      eventIds: [event.eventId],
      sourceRefs: [event.sourceRef],
      status: "admitted",
      executionRef: runId,
      reason: null,
      createdAt: now,
      updatedAt: now,
    });
  });
  const recordPolled = (...args: Parameters<typeof record>) =>
    record(...args).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("Could not record a workflow trigger observation", {
            workflow: args[0],
            error,
          }),
          false,
        ),
      ),
    );
  return { record, recordPolled, admitDelivery, runScope };
});

export const scheduleCursorCoverage = (
  schedule: ScheduleTrigger["schedule"],
  now: DateTime.Zoned,
  due: string | undefined,
  missedFixed: boolean,
): { readonly nextUtc: string; readonly coverage: TriggerCursorCoverageInput } | undefined => {
  const next = nextScheduledRunAt(schedule, now);
  if (next === null) return undefined;
  const nextUtc = DateTime.formatIso(DateTime.toUtc(next));
  const nowUtc = DateTime.formatIso(DateTime.toUtc(now));
  const build = (
    coverageMode: TriggerCoverageMode,
    gapReason: string | null,
    coveredFromAt: string,
    coveredToAt: string,
    gapFromAt: string | null = null,
    gapToAt: string | null = null,
  ): TriggerCursorCoverageInput => ({
    watermarkAt: nextUtc,
    coverageMode,
    gapReason,
    coveredFromAt,
    coveredToAt,
    gapFromAt,
    gapToAt,
    observedCount: null,
    updatedAt: nowUtc,
  });
  if (due === undefined)
    return { nextUtc, coverage: build("latest_snapshot", null, nowUtc, nowUtc) };
  if (missedFixed) {
    return {
      nextUtc,
      coverage: build("history_gap", "missed_fixed_time_window", nowUtc, nowUtc, due, nowUtc),
    };
  }
  const dueAt = DateTime.makeUnsafe(due);
  const missedIntervals =
    schedule.type === "interval" &&
    DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) >= schedule.everyMs;
  const firstMissed =
    missedIntervals && schedule.type === "interval"
      ? DateTime.formatIso(
          DateTime.addDuration(DateTime.toUtc(dueAt), Duration.millis(schedule.everyMs)),
        )
      : null;
  return {
    nextUtc,
    coverage: build(
      missedIntervals ? "history_gap" : "full_catchup",
      missedIntervals ? "missed_schedule_intervals" : null,
      due,
      missedIntervals ? due : nowUtc,
      firstMissed,
      missedIntervals ? nowUtc : null,
    ),
  };
};

/** The shared store as rows of JSON text. `store` puts schemas on top. */
export class KeyValues extends Context.Service<
  KeyValues,
  {
    readonly get: (key: string) => Effect.Effect<string | undefined>;
    readonly set: (key: string, valueJson: string) => Effect.Effect<void>;
    readonly delete: (key: string) => Effect.Effect<void>;
    readonly list: (
      prefix: string,
    ) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly valueJson: string }>>;
    readonly transaction: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("@exodus/server/workflows/stepServices/KeyValues") {}

export type SendSignal = (
  address: SignalAddress,
  value: Schema.Json,
  options: { readonly id: string; readonly ttl?: Duration.Input },
) => Effect.Effect<"delivered" | "buffered", WorkflowInputError>;

/** Everyone who waits on a key, in one workflow or in all of them. */
export interface EveryoneAt {
  readonly channel: string;
  readonly workflow?: string | undefined;
}
export type SendSignalToAll = (address: EveryoneAt, value: Schema.Json) => Effect.Effect<number>;

/** A run as a step of another run sees it. `key` is what it was started with. */
export interface RunSummary {
  readonly id: string;
  readonly workflow: string;
  readonly key: string;
  readonly title: string;
  readonly status: WorkflowRunStatus;
  readonly detail: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
}
export interface RunFilter {
  readonly workflow?: string | undefined;
  readonly status?: WorkflowRunStatus | undefined;
  readonly keyPrefix?: string | undefined;
}

/** Signals from the step that is running. Its signals are numbered, so a retry sends the same ones. */
export class Signals extends Context.Service<
  Signals,
  {
    readonly sendAll: SendSignalToAll;
    readonly send: (
      address: SignalAddress,
      value: Schema.Json,
      options?: { readonly id?: string; readonly ttl?: Duration.Input },
    ) => Effect.Effect<"delivered" | "buffered", WorkflowInputError>;
  }
>()("@exodus/server/workflows/stepServices/Signals") {}

export type StartRun = (
  workflow: string,
  input: unknown,
  options: {
    readonly idempotencyKey: string;
    readonly parent?: RunParent;
    /** The version the caller was written against. Without it, the newest registered. */
    readonly version?: number;
  },
) => Effect.Effect<{ readonly runId: string }, WorkflowError>;

export type CancelRun = (runId: string, reason: string) => Effect.Effect<void, WorkflowError>;
export type ListRuns = (filter: RunFilter) => Effect.Effect<ReadonlyArray<RunSummary>>;

/** Other runs, from the step that is running: starting, finding and cancelling them. */
export class Runs extends Context.Service<
  Runs,
  { readonly start: StartRun; readonly cancel: CancelRun; readonly list: ListRuns }
>()("@exodus/server/workflows/stepServices/Runs") {}

export type InStep = KeyValues | Signals | Runs | WorkflowForge | StepReferences;

/**
 * What a step needs of the engine, which exists only once the engine does, while the workflows
 * that use it are registered before. The engine fills this in when it starts.
 */
export class EngineLink extends Context.Service<
  EngineLink,
  {
    current:
      | {
          readonly signal: SendSignal;
          readonly signalAll: SendSignalToAll;
          readonly start: StartRun;
          readonly cancel: CancelRun;
          readonly list: ListRuns;
          /** Tell the run that invoked `runId`, if one did, how it ended. */
          readonly ended: (runId: string) => Effect.Effect<void>;
          readonly runScope: (runId: string) => Effect.Effect<TriggerRunScope>;
        }
      | undefined;
    /** The steps of each run that are running in this process right now. */
    readonly inFlight: InFlight;
  }
>()("@exodus/server/workflows/stepServices/EngineLink") {}
export interface InFlight {
  readonly track: <A, E, R>(
    runId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  /** Whether a step of `runId` is running now. */
  readonly busy: (runId: string) => boolean;
  /** Waits until no step of `runId` is running. */
  readonly settled: (runId: string) => Effect.Effect<void>;
}

// A step cannot be interrupted, so whatever cleans up after a cancelled run waits for it here.
const makeInFlight = (): InFlight => {
  const running = new Map<string, { count: number; idle: Deferred.Deferred<void> }>();
  return {
    track: (runId, effect) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const entry = running.get(runId) ?? { count: 0, idle: Deferred.makeUnsafe<void>() };
          entry.count++;
          running.set(runId, entry);
          return entry;
        }),
        () => effect,
        (entry) =>
          Effect.suspend(() => {
            if (--entry.count > 0) return Effect.void;
            running.delete(runId);
            return Deferred.succeed(entry.idle, undefined);
          }),
      ),
    busy: (runId) => running.has(runId),
    settled: (runId) =>
      Effect.suspend(() => {
        const entry = running.get(runId);
        return entry === undefined ? Effect.void : Deferred.await(entry.idle);
      }),
  };
};

export const layerEngineLink = Layer.sync(EngineLink, () => ({
  current: undefined,
  inFlight: makeInFlight(),
}));

const engineOf = (link: EngineLink["Service"]) =>
  link.current === undefined
    ? Effect.die(new Error("The workflow engine is not up."))
    : Effect.succeed(link.current);

export const layerRunAgents = Layer.effect(
  WorkflowAgents,
  Effect.gen(function* () {
    const agents = yield* WorkflowAgents;
    const link = yield* EngineLink;
    return WorkflowAgents.of({
      ...agents,
      start: Effect.fn("WorkflowTriggers.startAgent")(function* (input) {
        if (link.current === undefined) {
          return yield* new WorkflowAgentError({
            reason: "Workflow authorization is unavailable.",
          });
        }
        const scope = yield* link.current.runScope(input.origin.runId);
        if (scope.requiresBot && input.botId === undefined) {
          return yield* new WorkflowAgentError({
            reason: "A triggered workflow agent requires an explicitly assigned Bot.",
          });
        }
        const allowed = scope.allowedProjectIds;
        return yield* agents.start(
          allowed === undefined
            ? input
            : {
                ...input,
                allowedProjectIds: allowed.filter(
                  (projectId) => input.allowedProjectIds?.includes(projectId) ?? true,
                ),
              },
        );
      }),
    });
  }),
);

/**
 * The services for the step `name` of `runId`. Each signal it sends is the two, where it goes,
 * and how many it sent there before, so a retry that sends the same again is not new. What it
 * touches through the forge is kept against it.
 */
export const forStep = (
  store: WorkflowStore["Service"],
  keyValues: KeyValues["Service"],
  link: EngineLink["Service"],
  forge: WorkflowForge["Service"],
  runId: string,
  name: string,
): Context.Context<InStep> => {
  const owner = `${runId}/${name}`;
  const sent = new Map<string, number>();
  const writeScope = Effect.flatMap(engineOf(link), (engine) => engine.runScope(runId));
  return Context.make(KeyValues, keyValues).pipe(
    Context.add(WorkflowForge, forge),
    Context.add(WorkflowForgeWriteScope, writeScope),
    Context.merge(stepReferences(store, runId, name)),
    Context.add(
      Signals,
      Signals.of({
        send: Effect.fn("Signals.send")(function* (address, value, options) {
          const { signal: send } = yield* engineOf(link);
          const to = (
            "runId" in address
              ? ["run", address.runId, address.wait]
              : ["key", address.workflow, address.channel]
          )
            .map(encodeURIComponent)
            .join("/");
          const before = sent.get(to) ?? 0;
          sent.set(to, before + 1);
          return yield* send(address, value, {
            id: options?.id ?? `${owner}/signal/${to}/${before}`,
            ...(options?.ttl === undefined ? {} : { ttl: options.ttl }),
          });
        }),
        sendAll: Effect.fn("Signals.sendAll")(function* (address, value) {
          const engine = yield* engineOf(link);
          return yield* engine.signalAll(address, value);
        }),
      }),
    ),
    Context.add(
      Runs,
      Runs.of({
        start: Effect.fn("Runs.start")(function* (workflow, input, options) {
          const engine = yield* engineOf(link);
          return yield* engine.start(workflow, input, options);
        }),
        cancel: Effect.fn("Runs.cancel")(function* (target, reason) {
          // Cancelling interrupts the run, and this step is the run: it would cut itself off
          // halfway through the cancel.
          if (target === runId) {
            return yield* Effect.die(
              new Error("A run cannot cancel itself. End it from its body with `stop`."),
            );
          }
          const engine = yield* engineOf(link);
          return yield* engine.cancel(target, reason);
        }),
        list: Effect.fn("Runs.list")(function* (filter) {
          const engine = yield* engineOf(link);
          return yield* engine.list(filter);
        }),
      }),
    ),
  );
};

export const layerKeyValues = Layer.effect(
  KeyValues,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // LIKE would read `%` and `_` in a prefix as patterns; a range does not.
    const after = (prefix: string) => `${prefix}\u{10FFFF}`;
    return KeyValues.of({
      get: Effect.fn("KeyValues.get")(function* (key) {
        const rows = yield* sql<{ value_json: string }>`
          SELECT value_json FROM workflow_store WHERE key = ${key}
        `.pipe(Effect.orDie);
        return rows[0]?.value_json;
      }),
      set: Effect.fn("KeyValues.set")(function* (key, valueJson) {
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO workflow_store (key, value_json, updated_at)
          VALUES (${key}, ${valueJson}, ${at})
          ON CONFLICT (key) DO UPDATE
          SET value_json = excluded.value_json, updated_at = excluded.updated_at
        `.pipe(Effect.orDie);
      }),
      delete: Effect.fn("KeyValues.delete")(function* (key) {
        yield* sql`DELETE FROM workflow_store WHERE key = ${key}`.pipe(Effect.orDie);
      }),
      list: Effect.fn("KeyValues.list")(function* (prefix) {
        const rows = yield* sql<{ key: string; value_json: string }>`
          SELECT key, value_json FROM workflow_store
          WHERE key >= ${prefix} AND key < ${after(prefix)} ORDER BY key
        `.pipe(Effect.orDie);
        return rows.map((row) => ({ key: row.key, valueJson: row.value_json }));
      }),
      transaction: Effect.fn("KeyValues.transaction")(function* (effect) {
        return yield* sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die }));
      }),
    });
  }),
);

/** A value that no longer fits its schema, or never did. */
export class StoreValueError extends Schema.TaggedError<StoreValueError>()("StoreValueError", {
  key: Schema.String,
  problem: Schema.String,
}) {
  override get message(): string {
    return `The stored value at ${this.key} does not fit its schema: ${this.problem}`;
  }
}

/**
 * One key of the store, with the schema of what it holds. `update` reads and writes as one
 * action, so two runs counting on the same key never lose a count; returning `undefined` from it
 * deletes the key.
 */
const entry = <A, I>(key: string, schema: Schema.Codec<A, I>) => {
  const codec = Schema.fromJsonString(Schema.toCodecJson(schema));
  const decode = Schema.decodeEffect(codec);
  const encode = Schema.encodeEffect(codec);
  const invalid = (error: unknown) => new StoreValueError({ key, problem: String(error) });
  const read = (store: KeyValues["Service"]) =>
    Effect.flatMap(store.get(key), (text) =>
      text === undefined
        ? Effect.succeed(Option.none<A>())
        : Effect.mapBoth(decode(text), { onFailure: invalid, onSuccess: Option.some }),
    );
  const write = (store: KeyValues["Service"], value: A) =>
    encode(value).pipe(
      Effect.mapError(invalid),
      Effect.flatMap((text) => store.set(key, text)),
    );
  return {
    key,
    get: Effect.flatMap(KeyValues, read),
    set: (value: A) => Effect.flatMap(KeyValues, (store) => write(store, value)),
    delete: Effect.flatMap(KeyValues, (store) => store.delete(key)),
    update: (change: (current: Option.Option<A>) => A | undefined) =>
      Effect.flatMap(KeyValues, (store) =>
        store.transaction(
          Effect.gen(function* () {
            const next = change(yield* read(store));
            if (next === undefined) {
              yield* store.delete(key);
              return Option.none<A>();
            }
            yield* write(store, next);
            return Option.some(next);
          }),
        ),
      ),
  };
};

/** Every key that starts with `prefix`, in key order, with what it holds. */
const entries = <A, I>(prefix: string, schema: Schema.Codec<A, I>) => {
  const codec = Schema.fromJsonString(Schema.toCodecJson(schema));
  const decode = Schema.decodeEffect(codec);
  return Effect.flatMap(KeyValues, (store) =>
    Effect.flatMap(store.list(prefix), (rows) =>
      Effect.forEach(rows, (row) =>
        Effect.mapBoth(decode(row.valueJson), {
          onFailure: (error) => new StoreValueError({ key: row.key, problem: String(error) }),
          onSuccess: (value) => ({ key: row.key, value }),
        }),
      ),
    ),
  );
};

/** Several reads and writes as one: all of them happen, or none. */
const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(KeyValues, (store) => store.transaction(effect));

/**
 * State that outlives a run and is shared by every workflow on this server. Use it inside `step`
 * or `onEnd`: what it returns changes over time, so the body itself must not read it.
 */
export const store = { entry, entries, transaction };

/** A workflow by its name or its definition, wherever one is named. */
export type WorkflowName = string | { readonly name: string };

/** A workflow handle with the identity and payload type `start` needs. */
export interface WorkflowReference<P = never> {
  readonly "~types"?: { readonly payload: (payload: P) => void };
  readonly name: string;
  readonly version: number;
}

const nameOf = (workflow: WorkflowName) =>
  typeof workflow === "string" ? workflow : workflow.name;

/**
 * Wake a run that waits: `{ runId, wait }` for one wait of one run, `{ workflow, channel }` for
 * whichever run of a workflow waits on a channel. Inside `step` or `onEnd` only.
 */
export const signal = (
  address:
    | { readonly runId: string; readonly wait: string }
    | { readonly workflow: WorkflowName; readonly channel: string },
  value: Schema.Json,
  options?: { readonly id?: string; readonly ttl?: Duration.Input },
) =>
  Effect.flatMap(Signals, (signals) => {
    checkOptions(
      "signal's address",
      address,
      "runId" in address ? ["runId", "wait"] : ["workflow", "channel"],
    );
    checkOptions("signal", options, ["id", "ttl"]);
    return signals.send(
      "runId" in address
        ? address
        : { workflow: nameOf(address.workflow), channel: address.channel },
      value,
      options,
    );
  });

/**
 * Start a run of another workflow and go on without it. The same `key` is the same run. Inside
 * `step` or `onEnd` only; to wait for the run's result, use `invoke` in the body instead.
 */
export const start = <P>(
  workflow: WorkflowReference<P>,
  payload: P,
  options: { readonly key: string },
) =>
  Effect.flatMap(Runs, (runs) => {
    checkOptions("start", options, ["key"]);
    return runs.start(workflow.name, payload, {
      idempotencyKey: options.key,
      version: workflow.version,
    });
  });

/**
 * Wake every run that waits on `channel`, in one workflow or, without `workflow`, in all of them.
 * Returns how many it woke. Nothing is kept for a wait that opens later, so a run that waits on
 * a condition checks the condition in a step first, and gives its wait a timeout to check again.
 * Inside `step` or `onEnd` only.
 */
export const signalAll = (
  address: { readonly channel: string; readonly workflow?: WorkflowName },
  value: Schema.Json,
) =>
  Effect.flatMap(Signals, (signals) => {
    checkOptions("signalAll's address", address, ["channel", "workflow"]);
    return signals.sendAll(
      {
        channel: address.channel,
        workflow: address.workflow === undefined ? undefined : nameOf(address.workflow),
      },
      value,
    );
  });

/**
 * Cancel another run, as a person would: its agents are stopped, its questions withdrawn, what
 * it invoked is cancelled, and its `onEnd` runs. A run that has ended is left alone. Inside
 * `step` or `onEnd` only.
 */
export const cancel = (runId: string, reason: string) =>
  Effect.flatMap(Runs, (runs) => runs.cancel(runId, reason));

/**
 * Find runs: of one workflow, in one status, or started with a key that begins with `keyPrefix`.
 * Newest first, 500 at most. Inside `step` or `onEnd` only: the answer changes over time.
 */
export const runs = (filter?: {
  readonly workflow?: WorkflowName;
  readonly status?: WorkflowRunStatus;
  readonly keyPrefix?: string;
}) =>
  Effect.flatMap(Runs, (all) => {
    checkOptions("runs", filter, ["workflow", "status", "keyPrefix"]);
    return all.list({
      workflow: filter?.workflow === undefined ? undefined : nameOf(filter.workflow),
      status: filter?.status,
      keyPrefix: filter?.keyPrefix,
    });
  });
