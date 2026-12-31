// The workflow service on Effect's workflow engine. Loaded only when workflows are enabled: the
// engine's modules are not worth their load time on a server that registers none.
import { ClusterWorkflowEngine, MessageStorage, Sharding, SingleRunner } from "effect/cluster";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import type * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { DurableDeferred, WorkflowEngine } from "effect/workflow";

import { ObservationChangeFeed } from "@exodus/observation-core/feed";
import { checkOutput } from "../../execution/policy/messages/runOutput.ts";
import {
  END_STEP,
  type EngineWorkflow,
  engineTag,
  engineWorkflow,
  layerDefinition,
  wakeOf,
  type Woke,
  type WorkflowDefinition,
} from "../definition/workflow.ts";
import {
  EngineLink,
  KeyValues,
  layerEngineLink,
  layerKeyValues,
  layerRunAgents,
} from "../step/stepServices.ts";
import { makeOpenedTriggerSweep, makeTriggerAccounting } from "../observation/triggerAccounting.ts";
import type { TriggerRunScope } from "../signal/runScope.ts";
import { WorkflowAgents, type WorkflowAgentError } from "../step/WorkflowAgents.ts";
import { unavailable, WorkflowForge } from "../observation/WorkflowForge.ts";
import {
  readFromStore,
  WorkflowNotRegisteredError,
  WorkflowRunNotFoundError,
  Workflows,
} from "./Workflows.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import { workflowTargetProblem } from "../signal/workflowTargetValidation.ts";
import { makeWorkflowCausality } from "../signal/workflowCausality.ts";
import { registerWorkflowSchedules } from "../observation/workflowScheduleSubscriptions.ts";
import { makeWorkflowSignals } from "../signal/workflowSignals.ts";
import { makePullRequestWaitSweep } from "../observation/pullRequestFeedWait.ts";
import {
  buildWorkflowSummaries,
  CANCEL_WAITS,
  END_TRIES,
  makeCancelledRunFinalizer,
  makePruner,
  makeReconciler,
  makeSweep,
  plainCall,
  RESUME_LOOK_EVERY,
  RESUME_LOOKS,
  resumesAt,
  SWEEP_EVERY,
  wrapPlainForge,
} from "./workflowEngineMaintenance.ts";
import { makeWebhookHandlers, makeWorkflowStart } from "./workflowEngineStart.ts";

function makeResumeRun(deps: {
  readonly byTag: ReadonlyMap<string, EngineWorkflow>;
  readonly definitionByTag: ReadonlyMap<string, WorkflowDefinition>;
  readonly resuming: Set<string>;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly requireRun: (
    runId: string,
  ) => Effect.Effect<WorkflowStore.RunRow, WorkflowRunNotFoundError>;
  readonly withEngine: <A, E>(
    effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>,
  ) => Effect.Effect<A, E>;
  readonly wake: (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) => Effect.Effect<void>;
}) {
  const locks = new Map<string, { readonly gate: Semaphore.Semaphore; waiters: number }>();
  const withRunLock = <A, E, R>(runId: string, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        let entry = locks.get(runId);
        if (entry === undefined) {
          entry = { gate: Semaphore.makeUnsafe(1), waiters: 0 };
          locks.set(runId, entry);
        }
        entry.waiters += 1;
        return entry;
      }),
      (entry) => entry.gate.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.waiters -= 1;
          if (entry.waiters === 0 && locks.get(runId) === entry) locks.delete(runId);
        }),
    );

  /** With `pause`, the sweep's own resume, which only resumes that pause and not a later one. */
  return Effect.fn("WorkflowEngine.resumeRun")(function* (
    runId: string,
    pause?: WorkflowStore.RunRow,
  ) {
    const initial = yield* deps.requireRun(runId);
    const engine = deps.byTag.get(initial.engine_tag);
    if (engine === undefined) {
      return yield* new WorkflowNotRegisteredError({ workflow: initial.engine_tag });
    }
    const definition = deps.definitionByTag.get(initial.engine_tag);
    if (definition?.agent?.target.kind === "main") {
      const steps = yield* deps.store.steps(runId);
      const step = steps.find(
        (candidate) => candidate.kind === "agent" && candidate.status !== "completed",
      );
      const problem = workflowTargetProblem(definition, step?.name);
      if (problem !== undefined) return yield* problem;
    }
    if (initial.ended_at !== null) return;
    // Capture the exact pause/run snapshot before serializing so a stale concurrent resume cannot
    // unlock or wake a newer pause that happened after this caller was invoked.
    const expected: WorkflowStore.BeginResumeExpected =
      pause === undefined
        ? {
            status: initial.status,
            pauses: Number(initial.pauses),
            updatedAt: initial.updated_at,
            allowHeld: true,
          }
        : {
            status: "paused",
            pauses: Number(pause.pauses),
            updatedAt: pause.updated_at,
            allowHeld: false,
          };

    const resumed = yield* withRunLock(
      runId,
      Effect.gen(function* () {
        const row = yield* deps.requireRun(runId);
        if (
          row.ended_at !== null ||
          row.status !== expected.status ||
          Number(row.pauses) !== expected.pauses ||
          row.updated_at !== expected.updatedAt ||
          (!expected.allowHeld && Number(row.held) !== 0)
        ) {
          return false;
        }
        deps.resuming.add(runId);
        return yield* Effect.gen(function* () {
          // The step marks its run paused from inside the engine a moment before the engine records
          // the failure. Wait for suspension before mutating `workflow_runs`, so a timeout or poll
          // failure never unlocks `held` or leaves the row running.
          const polled = yield* deps.withEngine(engine.poll(runId)).pipe(
            Effect.repeat({
              until: (result) => Option.isSome(result) && result.value._tag === "Suspended",
              schedule: Schedule.spaced(RESUME_LOOK_EVERY),
              times: RESUME_LOOKS,
            }),
          );
          if (Option.isNone(polled) || polled.value._tag !== "Suspended") return false;
          // Unlock `held = 0` atomically with a durable held-resume mark BEFORE waking the engine:
          // a resumed Worker immediately sees `held = 0`, an in-process `engine.resume` failure
          // restores the prior pause/held state, and a crash before `engine.resume` is put back
          // as `held = 1` by reconciliation without auto-resuming.
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const begun = yield* deps.store.runBeginResume(runId, expected);
              if (begun === undefined) return false;
              yield* deps.withEngine(engine.resume(runId)).pipe(
                Effect.onError(() =>
                  Effect.ignore(
                    Effect.gen(function* () {
                      const after = yield* deps.withEngine(engine.poll(runId));
                      if (Option.isSome(after) && after.value._tag === "Suspended") {
                        yield* deps.store.runAbortResume(runId, begun);
                      }
                    }),
                  ),
                ),
              );
              if (begun.heldToken !== null) {
                yield* deps.store.runFinishResume(runId, begun.heldToken);
              }
              return true;
            }),
          );
        }).pipe(Effect.ensuring(Effect.sync(() => deps.resuming.delete(runId))));
      }),
    );
    // Read once `resuming` is clear, so a wake held back meanwhile is among them. Route through
    // `wake` so a run that immediately paused again is not woken by an old claimed wait.
    if (!resumed) return;
    for (const wait of yield* deps.store.waitsClaimed(runId)) {
      yield* deps.wake(wait, WorkflowStore.jsonValue(wait.woke_json ?? "null") as typeof Woke.Type);
    }
  });
}

function makeCancelRun(deps: {
  readonly byTag: ReadonlyMap<string, EngineWorkflow>;
  readonly cancelling: Map<string, { readonly workflow: string; readonly version: number }>;
  readonly scope: Scope.Scope;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly requireRun: (
    runId: string,
  ) => Effect.Effect<WorkflowStore.RunRow, WorkflowRunNotFoundError>;
  readonly withEngine: <A, E>(
    effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>,
  ) => Effect.Effect<A, E>;
  readonly ended: (runId: string) => Effect.Effect<void>;
  readonly stopSteps: (
    runId: string,
    threads: ReadonlyArray<{
      readonly threadId: string;
      readonly environment?: string;
      readonly turnId?: string;
    }>,
  ) => Effect.Effect<void>;
  readonly endCancelled: (row: WorkflowStore.RunRow) => Effect.Effect<void>;
}): Workflows["Service"]["cancel"] {
  const cancel: Workflows["Service"]["cancel"] = Effect.fn("Workflows.cancel")(
    function* (runId, reason) {
      const row = yield* deps.requireRun(runId);
      if (row.ended_at !== null) return;
      const engine = deps.byTag.get(row.engine_tag);
      deps.cancelling.set(runId, { workflow: row.workflow, version: Number(row.version) });
      yield* Effect.gen(function* () {
        // Ended first, so nothing the run still does can be recorded as its outcome. A run that
        // finished in the meantime keeps its own ending, and its cleanup is its own. Not cut off
        // midway: the engine would go on with a cancelled run, or its parent wait forever.
        const cancelled = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            if (!(yield* deps.store.runEnded(runId, "cancelled", reason ?? null, null)))
              return false;
            if (engine !== undefined) yield* deps.withEngine(engine.interrupt(runId));
            yield* deps.ended(runId);
            return true;
          }),
        );
        if (!cancelled) return;
        // No new reviewed Worker can be admitted after the terminal commit.
        yield* deps.stopSteps(runId, yield* deps.store.runningThreads(runId));
        // What this run invoked was part of it.
        yield* Effect.forEach(
          yield* deps.store.children(runId),
          (child) => Effect.ignore(cancel(child.run_id, reason)),
          { discard: true },
        );
        // Waited for briefly, so the caller usually hears of a run that is cleaned up. A cleanup
        // can take minutes; it goes on by itself, and the sweep finishes one that is cut short.
        const cleanup = yield* Effect.forkIn(
          deps.endCancelled({ ...row, detail: reason ?? null }),
          deps.scope,
        );
        yield* Fiber.join(cleanup).pipe(Effect.timeoutOption(CANCEL_WAITS));
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => deps.cancelling.delete(runId)).pipe(
            Effect.andThen(PubSub.publish(deps.store.changes, runId)),
          ),
        ),
      );
    },
  );
  return cancel;
}

function makeWorkflowSignalTools(deps: {
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly definitionByTag: ReadonlyMap<string, WorkflowDefinition>;
  readonly claimBroadcast: (
    senderRunId: string,
    wait: WorkflowStore.WaitRow,
    woke: typeof Woke.Type,
    definitions: ReadonlyMap<string, WorkflowDefinition>,
  ) => Effect.Effect<boolean>;
  readonly wake: (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) => Effect.Effect<void>;
  readonly stopTurn: (thread: {
    readonly threadId: string;
    readonly environment?: string;
    readonly turnId?: string;
  }) => Effect.Effect<"stopped" | "ended", WorkflowAgentError>;
}) {
  const { signal, answer } = makeWorkflowSignals(deps.store, deps.wake);
  const signalAll = Effect.fn("WorkflowEngine.signalAll")(function* (
    address: { readonly channel: string; readonly workflow?: string | undefined },
    value: Schema.Json,
    senderRunId: string,
  ) {
    const valueJson = WorkflowStore.jsonText(value);
    let woken = 0;
    for (const wait of yield* deps.store.waitsOn(address.channel, address.workflow)) {
      const schema = WorkflowStore.jsonValue(wait.schema_json) as Record<string, Schema.Json>;
      // A wait this value does not fit was not waiting for it; the others are still woken.
      if (Result.isFailure(yield* checkOutput(schema, valueJson))) continue;
      const woke = { expired: false, value };
      if (!(yield* deps.claimBroadcast(senderRunId, wait, woke, deps.definitionByTag))) continue;
      yield* deps.wake(wait, woke);
      woken++;
    }
    return woken;
  });
  /** Tell the run that invoked this one, if one did, how it ended. */
  const ended = Effect.fn("WorkflowEngine.ended")(function* (runId: string) {
    const row = yield* deps.store.run(runId);
    if (row === undefined || row.parent_run_id === null || row.parent_wait === null) return;
    if (row.ended_at === null) return;
    yield* signal(
      { runId: row.parent_run_id, wait: row.parent_wait },
      {
        outcome: row.status,
        value: row.result_json === null ? null : WorkflowStore.jsonValue(row.result_json),
        ...(row.detail === null ? {} : { reason: row.detail }),
      },
      { id: `${runId}/ended` },
    ).pipe(Effect.ignore);
  });
  /** A step in flight cannot be interrupted, so the agent it waits on is stopped instead. */
  const stopSteps = Effect.fn("WorkflowEngine.stopSteps")(function* (
    runId: string,
    threads: ReadonlyArray<Parameters<typeof deps.stopTurn>[0]>,
  ) {
    yield* Effect.forEach(threads, (thread) => Effect.ignore(deps.stopTurn(thread)), {
      discard: true,
    });
    yield* deps.store.stepsCancelled(runId, END_STEP);
  });
  return { signal, answer, signalAll, ended, stopSteps };
}

type TriggerAccounting = Effect.Success<ReturnType<typeof makeTriggerAccounting>>;

const registerEngineTriggers = Effect.fnUntraced(function* (deps: {
  readonly registered: ReadonlyArray<readonly [WorkflowDefinition, EngineWorkflow]>;
  readonly latest: (name: string) => readonly [WorkflowDefinition, EngineWorkflow] | undefined;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly forge: WorkflowForge["Service"];
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly observations: TriggerAccounting;
  readonly start: ReturnType<typeof makeWorkflowStart>;
  readonly wake: (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) => Effect.Effect<void>;
}) {
  const latestDefinitions = [
    ...new Set(deps.registered.map(([definition]) => definition.name)),
  ].map((name) => deps.latest(name)![0]);
  // Only direct tracker triggers keep workflow-local polling cursors.
  yield* deps.store.triggersKeep(
    latestDefinitions.flatMap((definition) =>
      definition.triggers.flatMap((trigger) =>
        trigger.kind === "webhook" || trigger.kind === "schedule"
          ? []
          : [`${definition.name}/${trigger.id}`],
      ),
    ),
  );
  yield* registerWorkflowSchedules(latestDefinitions);
  const fireOpened = makeOpenedTriggerSweep({
    store: deps.store,
    definitions: latestDefinitions,
    start: deps.start,
    forge: deps.forge,
    record: deps.observations.record,
    recordPolled: deps.observations.recordPolled,
  });
  const fireWatches = yield* makePullRequestWaitSweep({
    store: deps.store,
    forge: deps.forge,
    wake: deps.wake,
    feed: yield* Effect.serviceOption(ObservationChangeFeed),
  });
  const { hooks, deliver } = yield* makeWebhookHandlers({
    latestDefinitions,
    store: deps.store,
    random: deps.random,
    observations: deps.observations,
    start: deps.start,
  });
  return { fireOpened, fireWatches, hooks, deliver };
});

const wireWorkflowService = Effect.fnUntraced(function* (deps: {
  readonly registered: ReadonlyArray<readonly [WorkflowDefinition, EngineWorkflow]>;
  readonly byTag: ReadonlyMap<string, EngineWorkflow>;
  readonly definitionByTag: ReadonlyMap<string, WorkflowDefinition>;
  readonly latest: (name: string) => readonly [WorkflowDefinition, EngineWorkflow] | undefined;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly keyValues: KeyValues["Service"];
  readonly link: EngineLink["Service"];
  readonly observations: TriggerAccounting;
  readonly restrictRunScope: (
    runId: string,
    scope: TriggerRunScope,
  ) => Effect.Effect<TriggerRunScope>;
  readonly start: ReturnType<typeof makeWorkflowStart>;
  readonly hooks: ReadonlyArray<{
    readonly workflow: string;
    readonly name: string;
    readonly path: string;
  }>;
  readonly deliver: Workflows["Service"]["deliver"];
  readonly signal: Workflows["Service"]["signal"];
  readonly signalAll: ReturnType<typeof makeWorkflowSignalTools>["signalAll"];
  readonly answer: Workflows["Service"]["answer"];
  readonly resume: Workflows["Service"]["resume"];
  readonly cancel: Workflows["Service"]["cancel"];
  readonly ended: ReturnType<typeof makeWorkflowSignalTools>["ended"];
  readonly sweep: Workflows["Service"]["sweep"];
  readonly cancelling: ReadonlyMap<string, { readonly workflow: string; readonly version: number }>;
  readonly ending: ReadonlyMap<string, { readonly workflow: string; readonly version: number }>;
}) {
  const storeReaders = readFromStore(deps.store, {
    workflows: buildWorkflowSummaries(deps.registered, deps.latest),
    planFor: (tag) => deps.definitionByTag.get(tag)?.plan,
    hasTag: (tag) => deps.byTag.has(tag),
    resumesAt: (row) => {
      const due = resumesAt(deps.definitionByTag, row);
      return due === undefined ? null : DateTime.formatIso(due);
    },
  });
  // Steps were registered before this engine existed; now they can reach it.
  deps.link.current = {
    signal: deps.signal,
    signalAll: deps.signalAll,
    start: deps.start,
    ended: deps.ended,
    runScope: (runId) =>
      Effect.flatMap(deps.observations.runScope(runId), (scope) =>
        deps.restrictRunScope(runId, scope),
      ),
    cancel: (runId, reason) => deps.cancel(runId, reason),
    list: Effect.fn("WorkflowEngine.list")(function* (filter) {
      return (yield* deps.store.runsWhere(filter)).map((row) => ({
        id: row.run_id,
        workflow: row.workflow,
        key: row.idempotency_key,
        title: row.title,
        status: row.status,
        detail: row.detail,
        startedAt: row.started_at,
        endedAt: row.ended_at,
      }));
    }),
  };
  // Sweep runs when definitions are registered or unfinished runs still need supervision.
  const shouldSweep =
    deps.registered.length > 0 ||
    (yield* deps.store.unfinished).length > 0 ||
    (yield* deps.store.cancelsCutShort(END_STEP)).length > 0;
  if (shouldSweep) {
    yield* deps.sweep.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Workflow sweep failed", cause)),
      Effect.andThen(Effect.sleep(SWEEP_EVERY)),
      Effect.forever,
      Effect.forkScoped,
    );
  }
  return Workflows.of({
    start: deps.start,
    hooks: Effect.succeed(deps.hooks.map(({ workflow, name, path }) => ({ workflow, name, path }))),
    // A cancelled run whose cleanup has not worked yet still needs its version to run it.
    unfinished: Effect.map(
      Effect.all([deps.store.unfinished, deps.store.runsToEnd(END_STEP, END_TRIES)]),
      ([open, pendingEnd]) => [
        ...open,
        ...deps.cancelling.values(),
        ...deps.ending.values(),
        ...pendingEnd
          .filter((row) => deps.definitionByTag.get(row.engine_tag)?.onEnd !== undefined)
          .map((row) => ({ workflow: row.workflow, version: Number(row.version) })),
      ],
    ),
    deliver: deps.deliver,
    signal: deps.signal,
    answer: deps.answer,
    resume: deps.resume,
    cancel: deps.cancel,
    get: storeReaders.get,
    list: storeReaders.list,
    waitFor: storeReaders.waitFor,
    questions: storeReaders.questions,
    counts: storeReaders.counts,
    stored: storeReaders.stored,
    storeSet: Effect.fn("Workflows.storeSet")(function* (key, value) {
      yield* deps.keyValues.set(key, WorkflowStore.jsonText(value));
    }),
    storeDelete: Effect.fn("Workflows.storeDelete")(function* (key) {
      yield* deps.keyValues.delete(key);
    }),
    triggerCursorCoverage: storeReaders.triggerCursorCoverage,
    watch: storeReaders.watch,
    sweep: deps.sweep,
  });
});

const assembleEngineWorkers = Effect.fnUntraced(function* (deps: {
  readonly registered: ReadonlyArray<readonly [WorkflowDefinition, EngineWorkflow]>;
  readonly byTag: ReadonlyMap<string, EngineWorkflow>;
  readonly definitionByTag: ReadonlyMap<string, WorkflowDefinition>;
  readonly latest: (name: string) => readonly [WorkflowDefinition, EngineWorkflow] | undefined;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly keyValues: KeyValues["Service"];
  readonly link: EngineLink["Service"];
  readonly forge: WorkflowForge["Service"];
  readonly scope: Scope.Scope;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly observations: TriggerAccounting;
  readonly messages: Option.Option<MessageStorage.MessageStorage["Service"]>;
  readonly sharding: Option.Option<Sharding.Sharding["Service"]>;
  readonly stopTurn: (thread: {
    readonly threadId: string;
    readonly environment?: string;
    readonly turnId?: string;
  }) => Effect.Effect<"stopped" | "ended", WorkflowAgentError>;
  readonly withEngine: <A, E>(
    effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>,
  ) => Effect.Effect<A, E>;
  readonly requireRun: (
    runId: string,
  ) => Effect.Effect<WorkflowStore.RunRow, WorkflowRunNotFoundError>;
  readonly wake: (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) => Effect.Effect<void>;
  readonly resuming: Set<string>;
  readonly start: ReturnType<typeof makeWorkflowStart>;
  readonly claimBroadcast: (
    senderRunId: string,
    wait: WorkflowStore.WaitRow,
    woke: typeof Woke.Type,
    definitions: ReadonlyMap<string, WorkflowDefinition>,
  ) => Effect.Effect<boolean>;
}) {
  const { fireOpened, fireWatches, hooks, deliver } = yield* registerEngineTriggers({
    registered: deps.registered,
    latest: deps.latest,
    store: deps.store,
    forge: deps.forge,
    random: deps.random,
    observations: deps.observations,
    start: deps.start,
    wake: deps.wake,
  });
  const resumeRun = makeResumeRun({
    byTag: deps.byTag,
    definitionByTag: deps.definitionByTag,
    resuming: deps.resuming,
    store: deps.store,
    requireRun: deps.requireRun,
    withEngine: deps.withEngine,
    wake: deps.wake,
  });
  const reconcile = makeReconciler({
    byTag: deps.byTag,
    resuming: deps.resuming,
    sql: deps.sql,
    store: deps.store,
    withEngine: deps.withEngine,
  });
  const { ending, endCancelled } = makeCancelledRunFinalizer({
    definitionByTag: deps.definitionByTag,
    store: deps.store,
    keyValues: deps.keyValues,
    link: deps.link,
    forge: deps.forge,
  });
  const prune = makePruner({ messages: deps.messages, sharding: deps.sharding, store: deps.store });
  const { signal, answer, signalAll, ended, stopSteps } = makeWorkflowSignalTools({
    store: deps.store,
    definitionByTag: deps.definitionByTag,
    claimBroadcast: deps.claimBroadcast,
    wake: deps.wake,
    stopTurn: deps.stopTurn,
  });
  const cancelling = new Map<string, { readonly workflow: string; readonly version: number }>();
  const cancel = makeCancelRun({
    byTag: deps.byTag,
    cancelling,
    scope: deps.scope,
    store: deps.store,
    requireRun: deps.requireRun,
    withEngine: deps.withEngine,
    ended,
    stopSteps,
    endCancelled,
  });
  const sweep = yield* makeSweep({
    store: deps.store,
    byTag: deps.byTag,
    definitionByTag: deps.definitionByTag,
    link: deps.link,
    cancelling,
    ending,
    withEngine: deps.withEngine,
    wake: deps.wake,
    cancel,
    stopSteps,
    ended,
    fireOpened,
    fireWatches,
    endCancelled,
    reconcile,
    resumeRun,
    prune,
  });
  return {
    hooks,
    deliver,
    resumeRun,
    signal,
    answer,
    signalAll,
    ended,
    cancel,
    cancelling,
    ending,
    sweep,
  };
});

const make = Effect.fn("WorkflowEngine.make")(function* (
  registered: ReadonlyArray<readonly [WorkflowDefinition, EngineWorkflow]>,
) {
  const store = yield* WorkflowStore.WorkflowStore;
  const sql = yield* SqlClient.SqlClient;
  const keyValues = yield* KeyValues;
  const link = yield* EngineLink;
  const forge = wrapPlainForge(
    Option.getOrElse(yield* Effect.serviceOption(WorkflowForge), () => unavailable),
  );
  const messages = yield* Effect.serviceOption(MessageStorage.MessageStorage);
  const sharding = yield* Effect.serviceOption(Sharding.Sharding);
  const scope = yield* Scope.Scope;
  const stopTurn = plainCall((yield* WorkflowAgents).interrupt);
  const random = yield* SecureRandom.SecureRandom;
  const context = yield* Effect.context<WorkflowEngine.WorkflowEngine>();
  // The engine keeps 64-bit ids, which this SQLite client only reads when asked for BigInts.
  const withEngine = <A, E>(effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>) =>
    effect.pipe(
      Effect.provideContext(context),
      Effect.provideService(SqlClient.SafeIntegers, true),
    );
  const byTag = new Map(registered.map(([, engine]) => [engine._tag, engine] as const));
  const definitionByTag = new Map(
    registered.map(([definition]) => [engineTag(definition), definition] as const),
  );
  const observations = yield* makeTriggerAccounting(store, definitionByTag);
  const latest = (name: string) =>
    registered
      .filter(([definition]) => definition.name === name)
      .toSorted(([left], [right]) => right.version - left.version)[0];
  const requireRun = Effect.fn("WorkflowEngine.requireRun")(function* (runId: string) {
    const row = yield* store.run(runId);
    if (row === undefined) return yield* new WorkflowRunNotFoundError({ runId });
    return row;
  });
  const send = (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) =>
    withEngine(
      DurableDeferred.succeed(wakeOf(wait.name), {
        token: wait.token as DurableDeferred.Token,
        value,
      }),
    );
  const resuming = new Set<string>();
  const wake = Effect.fnUntraced(function* (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) {
    if (resuming.has(wait.run_id) || (yield* store.run(wait.run_id))?.status === "paused") return;
    yield* send(wait, value);
  });
  const { checkChildStartInTx, claimBroadcast, restrictRunScope } = yield* makeWorkflowCausality(
    sql,
    store,
    definitionByTag,
  );
  const start = makeWorkflowStart({
    registered,
    byTag,
    definitionByTag,
    latest,
    store,
    sql,
    observations,
    withEngine,
    checkChildStartInTx,
  });
  const workers = yield* assembleEngineWorkers({
    registered,
    byTag,
    definitionByTag,
    latest,
    store,
    sql,
    keyValues,
    link,
    forge,
    scope,
    random,
    observations,
    messages,
    sharding,
    stopTurn,
    withEngine,
    requireRun,
    wake,
    resuming,
    start,
    claimBroadcast,
  });
  return yield* wireWorkflowService({
    registered,
    byTag,
    definitionByTag,
    latest,
    store,
    keyValues,
    link,
    observations,
    restrictRunScope,
    start,
    hooks: workers.hooks,
    deliver: workers.deliver,
    signal: workers.signal,
    signalAll: workers.signalAll,
    answer: workers.answer,
    resume: (runId) => workers.resumeRun(runId),
    cancel: workers.cancel,
    ended: workers.ended,
    sweep: workers.sweep,
    cancelling: workers.cancelling,
    ending: workers.ending,
  });
});

/**
 * The workflow service with these definitions registered, on the SQLite database provided to it.
 * Only one process may run this layer against a database.
 */
export const layer = (
  definitions: ReadonlyArray<WorkflowDefinition>,
  store: typeof WorkflowStore.layer = WorkflowStore.layer,
) => {
  const registered = definitions.map(
    (definition) => [definition, engineWorkflow(definition)] as const,
  );
  const layerDefinitions = Layer.mergeAll(
    Layer.empty,
    ...registered.flatMap(([definition, engine]) =>
      workflowTargetProblem(definition) === undefined ? [layerDefinition(definition, engine)] : [],
    ),
  );
  return Layer.effect(Workflows, make(registered)).pipe(
    Layer.provide(layerDefinitions.pipe(Layer.provide(layerRunAgents))),
    Layer.provide(store),
    Layer.provide(Layer.merge(layerKeyValues, layerEngineLink)),
    Layer.provide(
      registered.length === 0
        ? WorkflowEngine.layerMemory
        : ClusterWorkflowEngine.layer.pipe(
            // Merged so the sweep can prune ended runs' journals from the same storage.
            Layer.provideMerge(SingleRunner.layer({ runnerStorage: "sql" })),
          ),
    ),
    Layer.provide(Layer.succeed(SqlClient.SafeIntegers, true)),
  );
};
