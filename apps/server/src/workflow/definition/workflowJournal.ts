// Run context, journaled step execution, and durable wait primitives shared across workflow definitions.
import { claimBufferedSignal } from "../signal/workflowMailbox.ts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { Activity, DurableDeferred, type WorkflowEngine } from "effect/workflow";

import { checkOptions } from "./options.ts";
import { jsonSchemaOf } from "./workflowJsonSchema.ts";
import type { InFlight, InStep } from "../step/stepServices.ts";
import type { WorkflowAgents } from "../step/WorkflowAgents.ts";
import * as WorkflowStore from "../run/WorkflowStore.ts";

/** The step `onEnd` runs as. */
export const END_STEP = "onEnd";

/** A step that could not be completed. Its run is paused until someone resumes it. */
export class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", {
  step: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return `${this.step}: ${this.reason}`;
  }
}

/** The workflow's own decision to end without a result. */
export class WorkflowStop extends Schema.TaggedError<WorkflowStop>()("WorkflowStop", {
  reason: Schema.String,
  /** The run was never for this workflow to do, which lists leave out. */
  skipped: Schema.optional(Schema.Boolean),
}) {
  override get message(): string {
    return this.reason;
  }
}

/** What the primitives need from the run they are called in. */
export class RunContext extends Context.Service<
  RunContext,
  {
    readonly runId: string;
    readonly workflow: string;
    readonly store: WorkflowStore.WorkflowStore["Service"];
    /** Names used so far in this pass over the body: two steps with one name would share a result. */
    readonly names: Set<string>;
    /** What the code of the step `name` may use. */
    readonly forStep: (name: string) => Context.Context<InStep>;
    /** The steps running now, which a cancelled run's cleanup waits for. */
    readonly inFlight: InFlight;
  }
>()("@exodus/server/workflow/definition/workflowJournal/RunContext") {}

/** What a workflow body may require: the run it is in, the engine, and somewhere to run agents. */
export type InRun =
  | RunContext
  | WorkflowAgents
  | WorkflowEngine.WorkflowEngine
  | WorkflowEngine.WorkflowInstance;

/** Takes `name` for one step of the run. Step results and the step list are both kept by name. */
export const claim = (name: string, cleanup = false) =>
  Effect.flatMap(RunContext, (run) => {
    // The cleanup step's name is its own, or a body step would take it and cleanup never run.
    if (name === END_STEP && !cleanup) {
      return Effect.die(
        new Error(
          `"${END_STEP}" is the name of workflow ${run.workflow}'s cleanup step. Name this step something else.`,
        ),
      );
    }
    if (run.names.has(name)) {
      return Effect.die(
        new Error(
          `Two steps in workflow ${run.workflow} are named "${name}". Names are unique in a run.`,
        ),
      );
    }
    run.names.add(name);
    return Effect.succeed(run);
  });

/** An error as one line for a person, with what caused it when the error only wraps something. */
export const text = (error: unknown): string => {
  if (typeof error === "string") return error.slice(0, 2000);
  if (typeof error !== "object" || error === null) return String(error);
  // Also an error that came back from the journal, which is its fields and no longer an Error.
  const fields = error as {
    readonly message?: unknown;
    readonly reason?: unknown;
    cause?: unknown;
  };
  const message =
    typeof fields.message === "string" && fields.message !== ""
      ? fields.message
      : typeof fields.reason === "string"
        ? fields.reason
        : "Unknown error";
  return (fields.cause === undefined ? message : `${message}: ${text(fields.cause)}`).slice(
    0,
    2000,
  );
};

// What a workflow without `returns` returns: any JSON value, or nothing.
export const ANY_JSON = Schema.UndefinedOr(Schema.Json);

/** Where in `value` JSON cannot hold what it finds, with `undefined` counted only when `strict`. */
const notJson = (value: unknown, at: string, strict: boolean): string | undefined => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? undefined : `${at} is ${value}`;
  if (value === undefined) return strict ? `${at} is undefined` : undefined;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = notJson(item, `${at}[${index}]`, strict);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const proto = typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  if (proto !== Object.prototype && proto !== null) {
    return `${at} is ${typeof value === "object" ? (proto?.constructor?.name ?? "an object") : `a ${typeof value}`}`;
  }
  for (const [key, field] of Object.entries(value as object)) {
    const found = notJson(field, `${at}.${key}`, strict);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** A value that did not encode, said with where JSON could not hold it, which `Schema.Json` omits. */
export const encodeFailure = (what: string, error: unknown, value: unknown) => {
  const where = notJson(value, what, true);
  return where === undefined ? text(error) : `${text(error)}: ${where}`;
};

/** A step result the journal cannot store, which fails the step it came from. */
export const unstorable = (error: unknown, value: unknown) =>
  Effect.die(new Error(encodeFailure("the result", error, value)));

/** What a run without `returns` returns, read as `JSON.stringify` reads it. */
export const untypedResult = (value: unknown): Effect.Effect<Schema.Json> => {
  const where = notJson(value, "the run's result", false);
  if (where !== undefined) return Effect.die(new Error(`The run's result is not JSON: ${where}.`));
  return Effect.succeed(
    value === undefined ? null : (JSON.parse(JSON.stringify(value)) as Schema.Json),
  );
};

/**
 * One journaled action of the step `name`: it happens once, and a replay returns what it stored.
 * A failure marks the step failed and pauses the run here; resuming the run executes it again.
 */
export const journaled = <A, I, E>(
  run: RunContext["Service"],
  name: string,
  action: string,
  returns: Schema.Codec<A, I>,
  execute: Effect.Effect<A, E>,
  // The run waits for a person after this fails, not for `resumeAfter`.
  held = false,
) => {
  const codec = Schema.toCodecJson(returns);
  const encodable = Schema.encodeEffect(codec);
  return Activity.make({
    name: action,
    success: returns,
    error: StepFailed,
    execute: run.inFlight.track(run.runId, execute).pipe(
      // A result the journal cannot store is this step's failure, found before it is journaled.
      Effect.tap((value) => Effect.catch(encodable(value), (error) => unstorable(error, value))),
      // The engine reads its own 64-bit ids as BigInt. What a step calls must not inherit that.
      Effect.provideService(SqlClient.SafeIntegers, false),
      // Also a step that dies: left as a defect the engine would park the run without a word.
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause as Cause.Cause<never>)
          : Effect.fail(new StepFailed({ step: name, reason: text(Cause.squash(cause)) })),
      ),
      Effect.tapError((error) =>
        Effect.andThen(
          run.store.stepEnded(run.runId, name, "failed", error.reason),
          run.store.runPaused(run.runId, error.message, held),
        ),
      ),
    ),
  });
};

/** How an invoked run ended, as its parent's wait receives it. */
export const ChildEnd = Schema.Struct({
  outcome: Schema.Literals(["completed", "stopped", "skipped", "cancelled"]),
  value: Schema.Json,
  reason: Schema.optional(Schema.String),
});

export const Outcome = Schema.Struct({
  outcome: Schema.Literals(["completed", "stopped", "skipped"]),
  value: Schema.Json,
  reason: Schema.optional(Schema.String),
});

export const Woke = Schema.Struct({ expired: Schema.Boolean, value: Schema.Json });
export const wakeOf = (name: string) => DurableDeferred.make(`wait/${name}`, { success: Woke });

/** `wait`, also as the question a person answers: `request` is what an inbox shows them. */
export const waitAs = Effect.fn("workflow.wait")(function* <A, I>(
  kind: "wait" | "ask",
  name: string,
  options: WaitOptions<A, I>,
): Effect.fn.Return<Option.Option<A>, StepFailed, InRun> {
  return yield* waitClaimed(yield* claim(name), kind, name, options);
});

interface WaitOptions<A, I> {
  readonly returns: Schema.Codec<A, I>;
  readonly timeout?: Duration.Input | undefined;
  readonly channel?: string | undefined;
  readonly request?: Schema.Json | undefined;
  /** What the engine looks at to end the wait by itself. */
  readonly watch?: Schema.Json | undefined;
}

// Internal helper called by waitAs and invokeAs inside their own spans.
export const waitClaimed = Effect.fnUntraced(function* <A, I>(
  run: RunContext["Service"],
  kind: "wait" | "ask",
  name: string,
  options: WaitOptions<A, I>,
): Effect.fn.Return<Option.Option<A>, StepFailed, InRun> {
  const here: WorkflowStore.SignalAddress = { runId: run.runId, wait: name };
  const schema = jsonSchemaOf(options.returns);
  const codec = Schema.toCodecJson(options.returns);
  const decode = Schema.decodeEffect(codec);
  const fits = (value: Schema.Json) => Effect.result(decode(value));
  const addresses: ReadonlyArray<WorkflowStore.SignalAddress> =
    options.channel === undefined
      ? [here]
      : [here, { workflow: run.workflow, channel: options.channel }];
  // Whatever arrived early is delivered now, checked as this wait reads it. The mail goes only
  // after the wake: waking twice is harmless, and losing the signal is not.
  const deliverEarly = Effect.fnUntraced(function* (
    wake: ReturnType<typeof wakeOf>,
    token: DurableDeferred.Token,
  ) {
    const woke = yield* claimBufferedSignal(run.store, addresses, run.runId, name, fits);
    if (woke !== undefined) yield* DurableDeferred.succeed(wake, { token, value: woke });
  });
  const first = wakeOf(name);
  const firstToken = yield* DurableDeferred.token(first);
  yield* Activity.make({
    name: `wait/${name}/open`,
    execute: Effect.gen(function* () {
      const deadline =
        options.timeout === undefined
          ? null
          : DateTime.formatIso(
              DateTime.addDuration(yield* DateTime.now, Duration.fromInputUnsafe(options.timeout)),
            );
      yield* run.store.stepStarted(run.runId, name, kind);
      yield* run.store.waitOpened({
        runId: run.runId,
        name,
        workflow: run.workflow,
        key: options.channel,
        token: firstToken,
        schemaJson: WorkflowStore.jsonText(schema),
        requestJson: options.request === undefined ? null : WorkflowStore.jsonText(options.request),
        watchJson: options.watch === undefined ? null : WorkflowStore.jsonText(options.watch),
        deadline,
      });
      yield* run.store.runStatus(run.runId, "waiting", name);
      yield* deliverEarly(first, firstToken);
    }),
  });
  // A value that fit the wait's JSON Schema can still fail its codec. It was not for this wait,
  // so the wait opens again under a fresh wake instead of breaking the run on every replay.
  let wake = first;
  for (let again = 1; ; again++) {
    const woke = yield* DurableDeferred.await(wake);
    const value = woke.expired ? undefined : yield* fits(woke.value);
    if (value !== undefined && Result.isFailure(value)) {
      const problem = `It was signalled with a value it cannot read, and waits again: ${text(value.failure)}`;
      wake = wakeOf(`${name}/again/${again}`);
      const token = yield* DurableDeferred.token(wake);
      const next = wake;
      yield* Activity.make({
        name: `wait/${name}/again/${again}`,
        execute: Effect.gen(function* () {
          yield* run.store.waitReopened(run.runId, name, token);
          yield* run.store.stepDetail(run.runId, name, problem.slice(0, 2000));
          yield* deliverEarly(next, token);
        }),
      });
      continue;
    }
    yield* Activity.make({
      name: `wait/${name}/close`,
      execute: Effect.gen(function* () {
        yield* run.store.waitClosed(run.runId, name);
        yield* run.store.stepEnded(
          run.runId,
          name,
          "completed",
          woke.expired ? "timed out" : null,
          woke.expired ? undefined : { value: woke.value },
        );
        yield* run.store.runResumed(run.runId);
      }),
    });
    return value === undefined ? Option.none() : Option.some(value.success);
  }
});

/**
 * Sleep until something outside signals this wait; `None` when the timeout passes first.
 * Addressed by run and wait name, or by `channel` (scoped to the workflow's name) when the sender
 * cannot know the run. A signal sent before the wait opened is delivered when it opens.
 */
export const wait = <A, I>(
  name: string,
  options: {
    readonly returns: Schema.Codec<A, I>;
    readonly timeout?: Duration.Input;
    readonly channel?: string;
  },
): Effect.Effect<Option.Option<A>, never, InRun> => {
  checkOptions(`wait("${name}")`, options, ["returns", "timeout", "channel"]);
  return Effect.orDie(waitAs("wait", name, options));
};
