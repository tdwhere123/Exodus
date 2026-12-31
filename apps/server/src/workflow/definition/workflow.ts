// The author-facing primitives. A workflow body is replayed after a restart, so anything that
// touches the world goes through `step`; these are all a body may use.
import * as Cause from "effect/Cause";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Activity, DurableClock, Workflow } from "effect/workflow";

import { assignedAgent, checkOptions, durationOf, type AgentAssignment } from "./options.ts";
import { EngineLink, forStep, type InStep, KeyValues, Runs } from "../step/stepServices.ts";
import {
  checkTriggers,
  type OpenedTrigger,
  type ScheduleTrigger,
  type Trigger,
  type WebhookTrigger,
} from "./triggers.ts";
import type { WorkflowAgentAssignment } from "../step/WorkflowAgents.ts";
import { unavailable, WorkflowForge } from "../observation/WorkflowForge.ts";
import * as WorkflowStore from "../run/WorkflowStore.ts";
import {
  ANY_JSON,
  ChildEnd,
  claim,
  encodeFailure,
  END_STEP,
  type InRun,
  journaled,
  Outcome,
  RunContext,
  StepFailed,
  text,
  unstorable,
  untypedResult,
  waitClaimed,
  WorkflowStop,
} from "./workflowJournal.ts";

export { jsonSchemaOf } from "./workflowJsonSchema.ts";
export {
  ChildEnd,
  END_STEP,
  type InRun,
  StepFailed,
  Woke,
  WorkflowStop,
  claim,
  journaled,
  text,
  wait,
  waitAs,
  wakeOf,
} from "./workflowJournal.ts";

export interface StepRetry {
  /** How many more times to try before the run is paused. */
  readonly times: number;
  readonly schedule?: Schedule.Schedule<unknown, unknown>;
}
// Once, unless asked: a step that posts or merges must not do it again after a lost reply.
const DEFAULT_RETRY: StepRetry = { times: 0 };

const checkStepOptions = (what: string, options: { readonly retry?: StepRetry | undefined }) => {
  checkOptions(what, options, ["returns", "retry"]);
  checkOptions(`${what}'s retry`, options?.retry, ["times", "schedule"]);
};

/** How `step.try` ended: its value, or why it failed once its retries were used up. */
export type StepAttempt<A> =
  | { readonly outcome: "done"; readonly value: A }
  | { readonly outcome: "failed"; readonly reason: string };

const attemptOf = <A, I>(returns: Schema.Codec<A, I>) =>
  Schema.Union([
    Schema.Struct({ outcome: Schema.Literal("done"), value: returns }),
    Schema.Struct({ outcome: Schema.Literal("failed"), reason: Schema.String }),
  ]);

/**
 * Do something once per run. The result is stored, and a replay returns the stored result.
 *
 * A failure is retried by `retry`, then pauses the run at this step: resuming the run runs the step
 * again. Nothing in the body can catch that. For a failure the workflow decides about, use
 * `step.try`.
 */
export const step = Object.assign(
  <A, I, E>(
    name: string,
    options: { readonly returns: Schema.Codec<A, I>; readonly retry?: StepRetry },
    code: Effect.Effect<A, E, InStep>,
  ): Effect.Effect<A, never, InRun> => {
    checkStepOptions(`step("${name}")`, options);
    return Effect.orDie(stepAs(claim(name), name, options, code));
  },
  {
    /** As `step`, but a failure left after the retries comes back as `failed` with the reason. */
    try: <A, I, E>(
      name: string,
      options: { readonly returns: Schema.Codec<A, I>; readonly retry?: StepRetry },
      code: Effect.Effect<A, E, InStep>,
    ): Effect.Effect<StepAttempt<A>, never, InRun> => {
      checkStepOptions(`step.try("${name}")`, options);
      return Effect.orDie(
        stepAs(
          claim(name),
          name,
          { returns: attemptOf(options.returns), retry: options.retry },
          code,
          (tried) =>
            tried.pipe(
              Effect.map((value): StepAttempt<A> => ({ outcome: "done", value })),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.failCause(cause as Cause.Cause<never>)
                  : Effect.succeed<StepAttempt<A>>({
                      outcome: "failed",
                      reason: text(Cause.squash(cause)),
                    }),
              ),
            ),
        ),
      );
    },
  },
);

const stepAs = <A, I, X, E>(
  claimed: Effect.Effect<RunContext["Service"], never, InRun>,
  name: string,
  options: { readonly returns: Schema.Codec<A, I>; readonly retry?: StepRetry | undefined },
  code: Effect.Effect<X, E, InStep>,
  // What the step makes of its tries: by default their value, or their failure.
  settle: (tried: Effect.Effect<X, E>) => Effect.Effect<A, E> = (tried) =>
    tried as unknown as Effect.Effect<A, E>,
): Effect.Effect<A, StepFailed, InRun> =>
  Effect.flatMap(claimed, (run) => {
    const retry = options.retry ?? DEFAULT_RETRY;
    const resultCodec = Schema.toCodecJson(options.returns);
    const encodeResult = Schema.encodeEffect(resultCodec);
    // Made per try, so a retry numbers its signals from the start again and counts as an attempt.
    const execute = Effect.andThen(
      run.store.stepStarted(run.runId, name, "step"),
      Effect.suspend(() => Effect.provideContext(code, run.forStep(name))),
    );
    return journaled(
      run,
      name,
      `step/${name}`,
      options.returns,
      settle(
        retry.times === 0
          ? execute
          : Effect.retry(execute, {
              times: retry.times,
              ...(retry.schedule === undefined ? {} : { schedule: retry.schedule }),
            }),
      ),
    ).pipe(
      // Only project the journal's success. Replay repairs a crash before this write
      // without executing the step again.
      Effect.tap((value) =>
        Effect.flatMap(
          Effect.catch(encodeResult(value), (error) => unstorable(error, value)),
          (json) =>
            run.store.stepEnded(
              run.runId,
              name,
              "completed",
              null,
              json === undefined ? undefined : { value: json as Schema.Json },
            ),
        ),
      ),
    );
  });

/** A sleep that survives a restart. */
export const sleep = Effect.fn("workflow.sleep")(function* (
  name: string,
  duration: Duration.Input,
): Effect.fn.Return<void, never, InRun> {
  const length = durationOf(`sleep("${name}")`, duration);
  const run = yield* claim(name);
  // Listed like any step, with when it wakes, so a run that sleeps for days says so.
  yield* Activity.make({
    name: `sleep/${name}/open`,
    execute: Effect.gen(function* () {
      const wakes = DateTime.addDuration(yield* DateTime.now, length);
      yield* run.store.stepStarted(run.runId, name, "sleep");
      yield* run.store.stepDetail(run.runId, name, DateTime.formatIso(wakes));
      yield* run.store.runStatus(run.runId, "waiting", `sleep ${name}`);
    }),
  });
  // Effect keeps a short sleep in memory, where a restart would start it over.
  yield* DurableClock.sleep({
    name: `sleep/${name}`,
    duration: length,
    inMemoryThreshold: Duration.zero,
  });
  yield* Activity.make({
    name: `sleep/${name}/close`,
    execute: Effect.andThen(
      run.store.stepEnded(run.runId, name, "completed", null),
      run.store.runResumed(run.runId),
    ),
  });
});

/** End the run by the workflow's own decision. It ends as `stopped`, which is not a failure. */
export const stop = (reason: string): Effect.Effect<never, WorkflowStop> =>
  Effect.fail(new WorkflowStop({ reason }));

/**
 * End the run because it was not this workflow's to do: a webhook delivery it ignores, a pull
 * request it opened itself. It ends as `skipped`, which lists leave out unless asked. Use `stop`
 * for a run that did something and then decided to end.
 */
export const skip = (reason: string): Effect.Effect<never, WorkflowStop> =>
  Effect.fail(new WorkflowStop({ reason, skipped: true }));

/** Name the run in lists. Defaults to the workflow's name and the run's key. */
export const title = (
  value: string,
  ...rest: ReadonlyArray<never>
): Effect.Effect<void, never, InRun> => {
  // Files are not type-checked, so `title("name", text)` would title the run "name".
  if (typeof value !== "string" || rest.length > 0) {
    throw new Error("title takes only the text, as in title(`Release ${name}`), and no step name.");
  }
  return Effect.flatMap(RunContext, (current) => {
    // Numbered by how many came before in the body, which a replay walks the same way.
    let n = 0;
    while (current.names.has(`title/${n}`)) n++;
    const name = `title/${n}`;
    return Effect.flatMap(claim(name), (run) =>
      Activity.make({ name, execute: run.store.runTitle(run.runId, value) }),
    );
  }).pipe(Effect.orDie);
};

export interface WorkflowDefinition<P = never, A = unknown> {
  readonly plan?: import("@exodus/contracts/workflow").WorkflowPlan;
  /** Types only: what a run is started with and what it returns, for `start` and `invoke`. */
  readonly "~types"?: { readonly payload: (payload: P) => void; readonly returns: A };
  readonly name: string;
  readonly version: number;
  readonly payload: Schema.Codec<unknown, unknown>;
  readonly returns: Schema.Codec<unknown, unknown>;
  /** How long a paused run rests before it is resumed by itself, per pause in a row. */
  readonly resumeAfter: ReadonlyArray<Duration.Input>;
  readonly triggers: ReadonlyArray<ScheduleTrigger | WebhookTrigger | OpenedTrigger>;
  readonly deduplicateByInput?: boolean;
  readonly agent?: WorkflowAgentAssignment | undefined;
  /** Fails with the reason as text: by here nothing reads the error but a person. */
  readonly onEnd:
    | ((payload: never, end: RunEnd) => Effect.Effect<void, string, InStep>)
    | undefined;
  readonly body: (
    payload: never,
    run: { readonly id: string },
  ) => Effect.Effect<unknown, StepFailed | WorkflowStop, InRun>;
}

/** How a run ended, as its `onEnd` is told. A paused run has not ended. */
export interface RunEnd {
  readonly id: string;
  readonly outcome: "completed" | "stopped" | "skipped" | "cancelled";
  readonly reason: string | undefined;
}

/**
 * Run another workflow as part of this one and wait for how it ends. The other run is a run of
 * its own, listed and resumable by itself; cancelling this run cancels it. A run that paused has
 * not ended, so this waits on while someone resumes it.
 */
export const invoke = <P, A>(
  name: string,
  workflow: WorkflowDefinition<P, A>,
  payload: P,
  options?: { readonly key?: string },
): Effect.Effect<
  | { readonly outcome: "completed"; readonly value: A }
  | { readonly outcome: "stopped" | "skipped" | "cancelled"; readonly reason: string },
  never,
  InRun
> => {
  // Files are not type-checked, and a name would start nothing until its first step failed.
  if (typeof workflow !== "object" || workflow === null || typeof workflow.name !== "string") {
    return Effect.die(
      new Error(
        `invoke takes the workflow definition, not its name: invoke("${name}", …) was given ${JSON.stringify(workflow)}. Pass what workflow(…) returned.`,
      ),
    );
  }
  checkOptions(`invoke("${name}")`, options, ["key"]);
  return Effect.orDie(invokeAs(name, workflow, payload, options));
};

const invokeAs = Effect.fn("workflow.invoke")(function* <P, A>(
  name: string,
  workflow: WorkflowDefinition<P, A>,
  payload: P,
  options?: { readonly key?: string },
): Effect.fn.Return<
  | { readonly outcome: "completed"; readonly value: A }
  | { readonly outcome: "stopped" | "skipped" | "cancelled"; readonly reason: string },
  StepFailed,
  InRun
> {
  // Taken before the child starts: a name already used would refuse the wait after the start.
  const run = yield* claim(name);
  yield* step(
    `${name}/start`,
    { returns: Schema.String },
    Effect.flatMap(Runs, (runs) =>
      runs.start(workflow.name, payload, {
        version: workflow.version,
        idempotencyKey: options?.key ?? `${run.runId}/${name}`,
        parent: { runId: run.runId, wait: name },
      }),
    ).pipe(Effect.map((started) => started.runId)),
  );
  const ended = yield* waitClaimed(run, "wait", name, { returns: ChildEnd });
  if (Option.isNone(ended)) {
    return yield* new StepFailed({ step: name, reason: "the wait ended without an outcome" });
  }
  if (ended.value.outcome !== "completed") {
    return { outcome: ended.value.outcome, reason: ended.value.reason ?? "" };
  }
  const returnsCodec = Schema.toCodecJson(workflow.returns);
  const decode = Schema.decodeEffect(returnsCodec);
  const value = yield* decode(ended.value.value).pipe(
    Effect.mapError((error) => new StepFailed({ step: name, reason: text(error) })),
  );
  return { outcome: "completed", value: value as A };
});

const END_RETRY: StepRetry = { times: 3, schedule: Schedule.exponential("2 seconds") };

const DEFAULT_RESUME_AFTER: ReadonlyArray<Duration.Input> = [
  "5 minutes",
  "20 minutes",
  "80 minutes",
];

/**
 * A workflow: a name, a version, and a body.
 *
 * A run keeps the version it started with. To change the order of steps or the shape of a stored
 * result, register the new body under a higher version and keep the old one registered until its
 * runs have ended.
 */
export const workflow = <P, PI, A = void, AI = void, EndError = never>(
  name: string,
  options: {
    readonly version: number;
    readonly payload: Schema.Codec<P, PI>;
    readonly returns?: Schema.Codec<A, AI>;
    readonly resumeAfter?: ReadonlyArray<Duration.Input>;
    /** What starts a run by itself. Each must give what `payload` takes. */
    readonly triggers?: ReadonlyArray<Trigger<P>>;
    /** Independent starts of this version with the same encoded target and inputs are one action.
     * Include the event identity in the payload when each occurrence needs its own run. */
    readonly deduplicateByInput?: boolean;
    /** The Bot and target authorized by the locally installed definition. */
    readonly agent?: AgentAssignment;
    /** Releases resources by run ID even if the body never acquired them. */
    readonly onEnd?: (payload: P, end: RunEnd) => Effect.Effect<unknown, EndError, InStep>;
  },
  body: (
    payload: P,
    run: { readonly id: string },
  ) => Effect.Effect<A, StepFailed | WorkflowStop, InRun>,
): WorkflowDefinition<P, A> => {
  checkOptions(`workflow("${name}")`, options, [
    "version",
    "payload",
    "returns",
    "resumeAfter",
    "triggers",
    "deduplicateByInput",
    "agent",
    "onEnd",
  ]);
  if (!Schema.isSchema(options.payload)) {
    throw new Error(`workflow("${name}") requires a payload schema.`);
  }
  if (options.returns !== undefined && !Schema.isSchema(options.returns)) {
    throw new Error(`workflow("${name}") returns must be a schema.`);
  }
  // Read once now, so a duration that does not parse fails the file and not a paused run later.
  for (const rest of options.resumeAfter ?? [])
    durationOf(`workflow("${name}")'s resumeAfter`, rest);
  checkTriggers(name, options.triggers ?? []);
  if (options.deduplicateByInput !== undefined && typeof options.deduplicateByInput !== "boolean") {
    throw new Error(`workflow("${name}") deduplicateByInput must be a boolean.`);
  }
  return definitionOf(name, options, body);
};

const definitionOf = <P, PI, A, AI, EndError>(
  name: string,
  options: Parameters<typeof workflow<P, PI, A, AI, EndError>>[1],
  body: Parameters<typeof workflow<P, PI, A, AI, EndError>>[2],
): WorkflowDefinition<P, A> => ({
  name,
  version: options.version,
  payload: options.payload as Schema.Codec<unknown, unknown>,
  // Without a schema the result is whatever JSON the body returned: dropping it would be a
  // surprise, and a value that is not JSON pauses the run with the reason.
  returns: (options.returns ?? ANY_JSON) as Schema.Codec<unknown, unknown>,
  resumeAfter: options.resumeAfter ?? DEFAULT_RESUME_AFTER,
  triggers: options.triggers ?? [],
  deduplicateByInput: options.deduplicateByInput ?? false,
  agent: assignedAgent(options.agent),
  onEnd:
    options.onEnd === undefined
      ? undefined
      : (payload, end) => options.onEnd!(payload, end).pipe(Effect.asVoid, Effect.mapError(text)),
  body,
});

export const engineTag = (definition: Pick<WorkflowDefinition, "name" | "version">) =>
  `${definition.name}@${definition.version}`;

export const engineWorkflow = (definition: WorkflowDefinition) =>
  Workflow.make(engineTag(definition), {
    payload: { idempotencyKey: Schema.String, input: Schema.Json },
    idempotencyKey: (payload) => payload.idempotencyKey,
    success: Outcome,
    error: Schema.Union([StepFailed, WorkflowStop]),
    // A failure parks the run instead of ending it; only an explicit resume wakes it.
  }).annotate(Workflow.SuspendOnFailure, true);
export type EngineWorkflow = ReturnType<typeof engineWorkflow>;

// Runs directly inside engine.toLayer so the workflow engine's own span stays outermost.
const executeWorkflowRun = Effect.fnUntraced(function* (
  definition: WorkflowDefinition,
  decodePayload: (input: Schema.Json) => Effect.Effect<unknown, Schema.SchemaError>,
  encodeResult: (value: unknown) => Effect.Effect<unknown, Schema.SchemaError>,
  payload: { readonly idempotencyKey: string; readonly input: Schema.Json },
  runId: string,
) {
  const store = yield* WorkflowStore.WorkflowStore;
  if (payload.idempotencyKey.startsWith("observation:")) {
    const pin = yield* store.approvedPlanDigest(runId);
    if (pin !== null && (!definition.plan || canonicalJsonDigest(definition.plan) !== pin))
      return yield* Effect.die(new Error("Approved workflow plan content has changed."));
  }
  const keyValues = yield* KeyValues;
  const link = yield* EngineLink;
  const forge = Option.getOrElse(yield* Effect.serviceOption(WorkflowForge), () => unavailable);
  yield* Activity.make({
    name: "run/begin",
    execute: store.runStarted({
      runId,
      workflow: definition.name,
      version: definition.version,
      engineTag: engineTag(definition),
      idempotencyKey: payload.idempotencyKey,
      input: payload.input,
    }),
  });
  const input = (yield* Effect.orDie(decodePayload(payload.input))) as never;
  const outcome = yield* definition.body(input, { id: runId }).pipe(
    Effect.flatMap((value) =>
      definition.returns === ANY_JSON
        ? untypedResult(value)
        : encodeResult(value).pipe(
            Effect.mapError(
              (error) =>
                new Error(
                  `The run's result does not fit its returns: ${encodeFailure("the run's result", error, value)}`,
                ),
            ),
            Effect.orDie,
          ),
    ),
    Effect.map((value): typeof Outcome.Type => ({
      outcome: "completed",
      value: (value ?? null) as Schema.Json,
    })),
    Effect.catchTags({
      WorkflowStop: (stopped) =>
        Effect.succeed<typeof Outcome.Type>({
          outcome: stopped.skipped === true ? "skipped" : "stopped",
          value: null,
          reason: stopped.reason,
        }),
    }),
    // A step like any other: a cleanup that fails pauses the run, and resuming tries it again.
    Effect.tap((ended) =>
      definition.onEnd === undefined
        ? Effect.void
        : stepAs(
            claim(END_STEP, true),
            END_STEP,
            // A cleanup is safe to run again, and has nobody else to try it.
            { returns: Schema.Void, retry: END_RETRY },
            definition.onEnd(input, {
              id: runId,
              outcome: ended.outcome,
              reason: ended.reason,
            }),
          ),
    ),
    Effect.provideService(
      RunContext,
      RunContext.of({
        runId,
        workflow: definition.name,
        store,
        names: new Set(),
        forStep: (name) => forStep(store, keyValues, link, forge, runId, name),
        inFlight: link.inFlight,
      }),
    ),
  );
  yield* Activity.make({
    name: "run/end",
    execute: Effect.asVoid(
      store.runEnded(runId, outcome.outcome, outcome.reason ?? null, outcome.value),
    ),
  });
  yield* Activity.make({
    name: "run/told",
    execute: Effect.suspend(() => link.current?.ended(runId) ?? Effect.void),
  });
  return outcome;
});

export const layerDefinition = (definition: WorkflowDefinition, engine: EngineWorkflow) => {
  const payloadCodec = Schema.toCodecJson(definition.payload);
  const decodePayload = Schema.decodeEffect(payloadCodec);
  const returnsCodec = Schema.toCodecJson(definition.returns);
  const encodeResult = Schema.encodeUnknownEffect(returnsCodec);
  return engine.toLayer((payload, runId) =>
    executeWorkflowRun(definition, decodePayload, encodeResult, payload, runId).pipe(
      // A failing step marked the run paused itself. What reaches here otherwise is the body
      // breaking outside a step: a duplicate name, a payload that no longer decodes.
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.flatMap(WorkflowStore.WorkflowStore, (store) =>
              store.runPaused(runId, text(Cause.squash(cause))),
            ),
      ),
    ),
  );
};
