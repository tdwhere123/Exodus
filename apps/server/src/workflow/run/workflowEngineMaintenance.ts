// Reconciliation, cancelled-run cleanup, journal pruning, and sweep loop helpers for WorkflowEngine.
import * as Cause from "effect/Cause";
import {
  EntityAddress,
  EntityId,
  EntityType,
  type MessageStorage,
  type Sharding,
} from "effect/cluster";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type { WorkflowEngine } from "effect/workflow";

import {
  END_STEP,
  type EngineWorkflow,
  text,
  type Woke,
  type WorkflowDefinition,
} from "../definition/workflow.ts";
import { type EngineLink, forStep, type KeyValues } from "../step/stepServices.ts";
import { WorkflowForge } from "../observation/WorkflowForge.ts";
import type { WorkflowError } from "./Workflows.ts";
import * as WorkflowStore from "./WorkflowStore.ts";

export const SWEEP_EVERY = Duration.seconds(15);
export const RESUME_LOOK_EVERY = Duration.millis(25);
export const RESUME_LOOKS = 80;
export const END_TRIES = 5;
// How long a cancelled run's cleanup rests after each failed try before the sweep tries again.
const END_AFTER = ["5 minutes", "20 minutes", "80 minutes", "5 hours"] as const;
// An ended run's engine journal only answers replays that will not come; the run's own rows stay.
const PRUNE_AFTER = Duration.hours(1);
const PRUNE_BATCH = 100;
export const CANCEL_WAITS = Duration.seconds(30);

// The engine reads its own tables as BigInts. The rest of the server's queries must not.
export const plainCall =
  <Args extends ReadonlyArray<unknown>, A, E>(call: (...args: Args) => Effect.Effect<A, E>) =>
  (...args: Args) =>
    call(...args).pipe(Effect.provideService(SqlClient.SafeIntegers, false));

export function wrapPlainForge(trackers: WorkflowForge["Service"]) {
  return WorkflowForge.of({
    issues: {
      list: plainCall(trackers.issues.list),
      read: plainCall(trackers.issues.read),
      comment: plainCall(trackers.issues.comment),
      setState: plainCall(trackers.issues.setState),
      create: plainCall(trackers.issues.create),
    },
    pullRequests: {
      list: plainCall(trackers.pullRequests.list),
      listPage: plainCall(trackers.pullRequests.listPage),
      openedPage: plainCall(trackers.pullRequests.openedPage),
      read: plainCall(trackers.pullRequests.read),
      comment: plainCall(trackers.pullRequests.comment),
      act: plainCall(trackers.pullRequests.act),
    },
  });
}

/** When the sweep resumes a paused run; undefined once it has used up its tries. */
export function resumesAt(
  definitionByTag: ReadonlyMap<string, WorkflowDefinition>,
  row: WorkflowStore.RunRow,
) {
  if (row.status !== "paused" || Number(row.held) === 1) return undefined;
  const rest = definitionByTag.get(row.engine_tag)?.resumeAfter[Number(row.pauses) - 1];
  return rest === undefined
    ? undefined
    : DateTime.addDuration(DateTime.makeUnsafe(row.updated_at), Duration.fromInputUnsafe(rest));
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatTriggerText(trigger: WorkflowDefinition["triggers"][number]) {
  if (trigger.kind === "webhook") return `webhook ${trigger.name}`;
  if (trigger.kind !== "schedule") {
    return `new ${trigger.kind === "issues" ? "issues" : "pull requests"} in ${trigger.project}`;
  }
  if (trigger.schedule.type === "interval") {
    return `every ${Duration.format(Duration.millis(trigger.schedule.everyMs))}`;
  }
  const days = trigger.schedule.weekdays;
  return `daily at ${trigger.schedule.timeOfDay}${
    days === undefined ? "" : ` on ${days.map((day) => WEEKDAYS[day] ?? day).join(", ")}`
  }`;
}

export function buildWorkflowSummaries(
  registered: ReadonlyArray<readonly [WorkflowDefinition, EngineWorkflow]>,
  latest: (name: string) => readonly [WorkflowDefinition, EngineWorkflow] | undefined,
) {
  return [...new Set(registered.map(([definition]) => definition.name))].flatMap((name) => {
    const definition = latest(name)?.[0];
    if (!definition) return [];
    return [
      {
        name,
        automationVersions: registered.flatMap(([candidate]) =>
          candidate.name === name && !candidate.agent ? [candidate.version] : [],
        ),
        version: definition.version,
        triggers: definition.triggers.map(formatTriggerText),
      },
    ];
  });
}

export function makeReconciler(deps: {
  readonly byTag: ReadonlyMap<string, EngineWorkflow>;
  readonly resuming: ReadonlySet<string>;
  readonly sql: SqlClient.SqlClient;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly withEngine: <A, E>(
    effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>,
  ) => Effect.Effect<A, E>;
}) {
  /** A run the engine holds as failed while its row says it goes on: paused, after all. */
  return Effect.fn("WorkflowEngine.reconcile")(function* (row: WorkflowStore.RunRow) {
    if (deps.resuming.has(row.run_id)) return;
    const engine = deps.byTag.get(row.engine_tag);
    if (engine === undefined) return;
    const result = yield* deps.withEngine(engine.poll(row.run_id));
    if (
      Option.isNone(result) &&
      row.status === "running" &&
      row.input_json !== null &&
      row.idempotency_key.startsWith("observation:")
    ) {
      const deliveryId = row.idempotency_key.slice("observation:".length);
      const [admitted] = yield* deps.sql`
        SELECT 1 FROM exodus_observation_deliveries
        WHERE delivery_id = ${deliveryId} AND channel = 'deterministic_execution'
          AND status = 'admitted' AND execution_ref = ${row.run_id}
      `.pipe(Effect.orDie);
      if (admitted !== undefined) {
        yield* deps.withEngine(
          engine.execute(
            {
              idempotencyKey: row.idempotency_key,
              input: WorkflowStore.jsonValue(row.input_json),
            },
            { discard: true },
          ),
        );
      }
      return;
    }
    if (Option.isNone(result) || result.value._tag !== "Suspended") return;
    if (result.value.failed !== true) return;
    const cause = result.value.cause;
    // Held as it was: a run that waited for a person still does.
    yield* deps.store.runPaused(
      row.run_id,
      cause === undefined ? "A step failed." : text(Cause.squash(cause)),
    );
  });
}

export function makeCancelledRunFinalizer(deps: {
  readonly definitionByTag: ReadonlyMap<string, WorkflowDefinition>;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly keyValues: KeyValues["Service"];
  readonly link: EngineLink["Service"];
  readonly forge: WorkflowForge["Service"];
}) {
  // A cancelled run's body is gone, so its `onEnd` runs here, outside the engine. The sweep asks
  // again after a failure or a restart, and `ending` keeps the two from running it at once.
  const ending = new Map<string, { readonly workflow: string; readonly version: number }>();
  const endCancelled = Effect.fn("WorkflowEngine.endCancelled")(function* (
    row: WorkflowStore.RunRow,
  ) {
    const definition = deps.definitionByTag.get(row.engine_tag);
    if (definition?.onEnd === undefined || ending.has(row.run_id)) return;
    const onEnd = definition.onEnd;
    ending.set(row.run_id, { workflow: row.workflow, version: Number(row.version) });
    yield* Effect.gen(function* () {
      // A step still running would race the cleanup: a machine deleted before it is made.
      yield* deps.link.inFlight.settled(row.run_id);
      // The body may have run its own `onEnd` just as the run was cancelled: once is enough.
      const steps = yield* deps.store.steps(row.run_id);
      if (steps.some((step) => step.name === END_STEP && step.status === "completed")) return;
      yield* deps.store.stepStarted(row.run_id, END_STEP, "step");
      const payloadCodec = Schema.toCodecJson(definition.payload);
      const decode = Schema.decodeEffect(payloadCodec);
      yield* decode(row.input_json === null ? null : WorkflowStore.jsonValue(row.input_json)).pipe(
        Effect.flatMap((input) =>
          onEnd(input as never, {
            id: row.run_id,
            outcome: "cancelled",
            reason: row.detail ?? undefined,
          }),
        ),
        Effect.provideContext(
          forStep(deps.store, deps.keyValues, deps.link, deps.forge, row.run_id, END_STEP),
        ),
        // The sweep that runs it reads the engine's BigInts; the cleanup's own code must not.
        Effect.provideService(SqlClient.SafeIntegers, false),
        Effect.matchCauseEffect({
          onSuccess: () => deps.store.stepEnded(row.run_id, END_STEP, "completed", null),
          onFailure: (cause) =>
            deps.store.stepEnded(row.run_id, END_STEP, "failed", text(Cause.squash(cause))),
        }),
      );
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => ending.delete(row.run_id)).pipe(
          Effect.andThen(PubSub.publish(deps.store.changes, row.run_id)),
        ),
      ),
    );
  });
  return { ending, endCancelled };
}

export function makePruner(deps: {
  readonly messages: Option.Option<MessageStorage.MessageStorage["Service"]>;
  readonly sharding: Option.Option<Sharding.Sharding["Service"]>;
  readonly store: WorkflowStore.WorkflowStore["Service"];
}) {
  return Effect.fn("WorkflowEngine.prune")(function* (at: DateTime.Utc) {
    const messages = deps.messages;
    const sharding = deps.sharding;
    if (Option.isNone(messages) || Option.isNone(sharding)) return;
    const before = DateTime.formatIso(DateTime.subtractDuration(at, PRUNE_AFTER));
    for (const row of yield* deps.store.prunable(before, PRUNE_BATCH)) {
      const entityId = EntityId.make(row.run_id);
      const shardId = sharding.value.getShardId(entityId, "default");
      // Its sleeps are entities of their own under the same id.
      yield* Effect.forEach(
        [`Workflow/${row.engine_tag}`, "Workflow/-/DurableClock"],
        (type) =>
          messages.value.clearAddress(
            EntityAddress.make({ shardId, entityType: EntityType.make(type), entityId }),
          ),
        { discard: true },
      ).pipe(
        Effect.andThen(deps.store.enginePruned(row.run_id)),
        // Left unmarked, so the next sweep tries it again.
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not prune a workflow run's engine journal", cause),
        ),
      );
    }
  });
}

export const makeSweep = Effect.fn("WorkflowEngine.makeSweep")(function* (deps: {
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly byTag: ReadonlyMap<string, EngineWorkflow>;
  readonly definitionByTag: ReadonlyMap<string, WorkflowDefinition>;
  readonly link: EngineLink["Service"];
  readonly cancelling: ReadonlyMap<string, unknown>;
  readonly ending: ReadonlyMap<string, unknown>;
  readonly withEngine: <A, E>(
    effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>,
  ) => Effect.Effect<A, E>;
  readonly wake: (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) => Effect.Effect<void>;
  readonly cancel: (runId: string, reason?: string) => Effect.Effect<void, WorkflowError>;
  readonly stopSteps: (
    runId: string,
    threads: ReadonlyArray<{
      readonly threadId: string;
      readonly environment?: string;
      readonly turnId?: string;
    }>,
  ) => Effect.Effect<void>;
  readonly ended: (runId: string) => Effect.Effect<void>;
  readonly fireOpened: Effect.Effect<void>;
  readonly fireWatches: Effect.Effect<void>;
  readonly endCancelled: (row: WorkflowStore.RunRow) => Effect.Effect<void>;
  readonly reconcile: (row: WorkflowStore.RunRow) => Effect.Effect<void>;
  readonly resumeRun: (
    runId: string,
    pause?: WorkflowStore.RunRow,
  ) => Effect.Effect<void, WorkflowError>;
  readonly prune: (at: DateTime.Utc) => Effect.Effect<void>;
}) {
  const sweepLock = yield* Semaphore.make(1);
  const sweep = Effect.gen(function* () {
    for (const wait of yield* deps.store.waitsPastDeadline) {
      const woke = { expired: true, value: null };
      if (yield* deps.store.waitSignalled(wait.run_id, wait.name, woke))
        yield* deps.wake(wait, woke);
    }
    // A claim whose wake a crash swallowed: the wake is made again. Waking twice is harmless.
    for (const wait of yield* deps.store.waitsToWake) {
      if (wait.woke_json === null) continue;
      yield* deps.wake(wait, WorkflowStore.jsonValue(wait.woke_json) as typeof Woke.Type);
    }
    // A cancel that was cut short before it reached what the run had invoked.
    for (const child of yield* deps.store.orphans) {
      yield* Effect.ignore(deps.cancel(child.run_id, "the run that invoked it was cancelled"));
    }
    // A cancel cut short after the run was ended: what it had not stopped yet is stopped here.
    for (const row of yield* deps.store.cancelsCutShort(END_STEP)) {
      if (deps.cancelling.has(row.run_id) || deps.ending.has(row.run_id)) continue;
      const engine = deps.byTag.get(row.engine_tag);
      if (engine !== undefined) yield* deps.withEngine(engine.interrupt(row.run_id));
      yield* deps.stopSteps(row.run_id, yield* deps.store.runningThreads(row.run_id));
    }
    // A run that ended without its parent hearing of it. Telling twice is harmless.
    for (const child of yield* deps.store.untold) yield* deps.ended(child.run_id);
    yield* deps.store.mailExpire;
    yield* deps.fireOpened;
    yield* deps.fireWatches;
    const at = yield* DateTime.now;
    // A run with a step still going is ended by its cancel, which waits for that step.
    for (const row of yield* deps.store.runsToEnd(END_STEP, END_TRIES)) {
      const rest = END_AFTER[Number(row.end_attempts ?? 0) - 1];
      if (row.end_ended_at !== null && rest !== undefined) {
        const due = DateTime.addDuration(
          DateTime.makeUnsafe(row.end_ended_at),
          Duration.fromInputUnsafe(rest),
        );
        if (DateTime.isLessThan(at, due)) continue;
      }
      if (!deps.link.inFlight.busy(row.run_id)) yield* deps.endCancelled(row);
    }
    for (const row of yield* deps.store.everyRun("running")) yield* deps.reconcile(row);
    for (const row of yield* deps.store.everyRun("waiting")) yield* deps.reconcile(row);
    for (const row of yield* deps.store.everyRun("paused")) {
      const due = resumesAt(deps.definitionByTag, row);
      if (due === undefined || DateTime.isLessThan(at, due)) continue;
      yield* Effect.ignore(deps.resumeRun(row.run_id, row));
    }
    yield* deps.prune(at);
  }).pipe(sweepLock.withPermits(1), Effect.withSpan("Workflows.sweep"));
  return sweep;
});
