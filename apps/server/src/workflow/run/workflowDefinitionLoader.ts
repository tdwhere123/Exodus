// Loading, validating, and reconciling workflow definition files from disk.
import * as NodeAsyncHooks from "node:async_hooks";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the CommonJS cache is cleared in the same tick as the import.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import type {
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionFiles,
  WorkflowDefinitionProblem,
  WorkflowPlanProposalBase,
  WorkflowPlanConfirmationResult,
} from "@exodus/contracts/workflow";
import { WorkflowPlan } from "@exodus/contracts/workflow";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { compileWorkflowPlan } from "../definition/plan.ts";
import { registerApprovedWorkflowPlan } from "../definition/planRegistration.ts";
import { definitionProblems } from "../definition/registry.ts";
import { engineTag, text, type WorkflowDefinition } from "../definition/workflow.ts";
import { workflowTargetProblem } from "../signal/workflowTargetValidation.ts";

// A leading dot is how a file is kept out: a draft being checked, an editor's swap file.
// One name in the folder, never a path: the name is also the key a save and a removal go by.
export const DEFINITION_FILE =
  /^(?:[A-Za-z0-9_][\w.-]*\.(?:ts|mts|js|mjs)|[\p{L}][\p{L}\p{N}_-]{0,47}\.\d+\.flow\.json)$/u;
export const NAMING =
  "Name the file with letters, digits, dashes, underscores and dots, ending in .ts: for example release.ts.";

export class WorkflowDefinitionsLoadError extends Schema.TaggedError<WorkflowDefinitionsLoadError>()(
  "WorkflowDefinitionsLoadError",
  { module: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not load workflow definitions from ${this.module}.`;
  }
}

const isDefinition = (value: unknown): value is WorkflowDefinition =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as WorkflowDefinition).name === "string" &&
  typeof (value as WorkflowDefinition).version === "number" &&
  typeof (value as WorkflowDefinition).body === "function" &&
  // The engine walks these at start, and a file can export an object that only looks like one.
  Array.isArray((value as WorkflowDefinition).triggers) &&
  Array.isArray((value as WorkflowDefinition).resumeAfter);

// The API is handed to a file as globals, which the whole process shares, so files load one at
// a time. A load that was given up on still runs, so `Exodus.workflow` registers with the load whose
// code calls it, and with none once that load is over.
const loading = Semaphore.makeUnsafe(1);
// A file whose top-level code never settles would otherwise hold every later load. Real time,
// since importing a module is.
const LOAD_DEADLINE_MS = 20_000;

interface Evaluation {
  readonly registered: Array<unknown>;
  open: boolean;
}
const evaluating = new NodeAsyncHooks.AsyncLocalStorage<Evaluation>();
// Counts loads across runtimes: one started again would otherwise get back the modules of the last.
let loads = 0;
const nextLoadId = () => ++loads;
const required = NodeModule.createRequire(import.meta.url);

/** A file with no `import` or `export` loads as CommonJS, which Node keeps by path, not address. */
const forget = (file: string) => {
  delete required.cache[file];
  try {
    delete required.cache[NodeFS.realpathSync(file)];
  } catch {
    // Gone already, so nothing can be kept under its real path either.
  }
};

const within = <A>(work: Promise<A>, ms: number): Promise<A | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    // @effect-diagnostics-next-line globalTimers:off -- an import runs on real time, not a test clock.
    timer = setTimeout(resolve, ms, undefined);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

const evaluate = async (url: string, evaluation: Evaluation): Promise<ReadonlyArray<unknown>> => {
  const api = await import("../definition/api.ts");
  const { Duration, Effect: effect, Option: option, Schedule, Schema: schema, ...exodus } = api;
  const workflow = ((...input: Parameters<typeof api.workflow>) => {
    const current = evaluating.getStore();
    if (current === undefined || !current.open) {
      throw new Error(
        "Exodus.workflow was called after its file finished loading. Call it at the top of the file.",
      );
    }
    const definition = api.workflow(...input);
    current.registered.push(definition);
    return definition;
  }) as typeof api.workflow;
  Object.assign(globalThis, {
    Exodus: { ...exodus, workflow },
    Effect: effect,
    Schema: schema,
    Option: option,
    Duration,
    Schedule,
  });
  const loaded = (await evaluating.run(evaluation, () => import(url))) as {
    readonly default?: unknown;
    "module.exports"?: unknown;
  };
  // A file with no `import` or `export` loads as CommonJS, whose default is its `module.exports`:
  // an empty object unless the file set one, which says nothing about what it defines.
  const commonJs = "module.exports" in loaded;
  const exported =
    commonJs &&
    typeof loaded.default === "object" &&
    loaded.default !== null &&
    !Array.isArray(loaded.default) &&
    Object.keys(loaded.default).length === 0
      ? undefined
      : loaded.default;
  // One workflow exported by itself is as good as a list of one.
  const listed =
    exported === undefined
      ? []
      : Array.isArray(exported)
        ? exported
        : isDefinition(exported)
          ? [exported]
          : undefined;
  if (listed === undefined) {
    throw new Error(
      "The default export is not a workflow or a list of them. Call Exodus.workflow(…), or export what it returned.",
    );
  }
  return [...new Set([...evaluation.registered, ...listed])];
};

/**
 * The workflows a file defines: every `Exodus.workflow(…)` it calls, and any list it exports.
 * `load` tells one loading of a file from the next: Node keeps a module by its address, so the
 * same address would give back the file as it was the first time.
 */
export const loadDefinitions = Effect.fn("WorkflowRuntime.loadDefinitions")(function* (
  module: string,
  load = 0,
  deadlineMs = LOAD_DEADLINE_MS,
) {
  const path = yield* Path.Path;
  const file = path.resolve(module);
  const url = NodeURL.pathToFileURL(file).href + (load === 0 ? "" : `?${load}`);
  const definitions = yield* Effect.tryPromise({
    try: () => {
      const evaluation: Evaluation = { registered: [], open: true };
      forget(file);
      return within(evaluate(url, evaluation), deadlineMs).finally(() => {
        evaluation.open = false;
        forget(file);
      });
    },
    catch: (cause) => new WorkflowDefinitionsLoadError({ module, cause }),
  }).pipe(loading.withPermits(1));
  if (definitions === undefined) {
    return yield* new WorkflowDefinitionsLoadError({
      module,
      cause: `It did not finish loading within ${deadlineMs / 1000} seconds. Something at the top of the file waits for good.`,
    });
  }
  if (!definitions.every(isDefinition)) {
    return yield* new WorkflowDefinitionsLoadError({
      module,
      cause: "Something it exports is not a workflow. Export only what `Exodus.workflow` returned.",
    });
  }
  for (const definition of definitions) {
    const problem = workflowTargetProblem(definition);
    if (problem !== undefined) {
      return yield* new WorkflowDefinitionsLoadError({ module, cause: problem });
    }
  }
  return definitions;
});

/** What a load error says, with the line of `file` it points at when it names one. */
const loadProblem = (
  error: WorkflowDefinitionsLoadError,
  loadedFrom: string,
  file: string,
): WorkflowDefinitionProblem => {
  const cause = error.cause;
  const stack = cause instanceof Error ? (cause.stack ?? "") : "";
  const name = loadedFrom.split(/[\\/]/).at(-1) ?? loadedFrom;
  // Node names the place as `file:///…/name.ts:12` or `…/name.ts:12:5`, with a `?n` when reloaded.
  const at = stack.split(name).find((rest) => /^(\?\d+)?:\d+/.test(rest));
  const line = at === undefined ? undefined : Number(/^(?:\?\d+)?:(\d+)/.exec(at)?.[1]);
  return { message: text(cause), file, ...(line === undefined ? {} : { line }) };
};

/** The workflows the file at `from` defines, or what is wrong with it as the file `name`. */
export const loadDefinitionFile = Effect.fn("WorkflowRuntime.load")(function* <R>(
  fileSystem: FileSystem.FileSystem,
  services: Context.Context<R | Path.Path>,
  from: string,
  name: string,
) {
  if (name.endsWith(".flow.json")) {
    const parsed = yield* fileSystem.readFileString(from).pipe(
      Effect.flatMap((source) =>
        Effect.try({ try: () => compileWorkflowPlan(source, name), catch: text }),
      ),
      Effect.result,
    );
    return parsed._tag === "Success"
      ? ({ definitions: [parsed.success] as ReadonlyArray<WorkflowDefinition> } as const)
      : ({ problem: { message: text(parsed.failure), file: name } } as const);
  }
  const definitions = yield* loadDefinitions(from, nextLoadId()).pipe(
    Effect.provideContext(services),
    Effect.result,
  );
  return definitions._tag === "Failure"
    ? ({ problem: loadProblem(definitions.failure, from, name) } as const)
    : ({ definitions: definitions.success } as const);
});

/** What would run with these files, in the folder's order. */
export const gatheredDefinitions = (
  files: ReadonlyMap<string, ReadonlyArray<WorkflowDefinition>>,
) =>
  [...files]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([name, definitions]) => ({ name, definitions }));

export const definitionNames = (all: ReadonlyArray<string>) =>
  all.filter((entry) => DEFINITION_FILE.test(entry));

const refuseDefinitionName = (
  single: boolean,
  target: string,
  basename: string,
  name: string,
): WorkflowDefinitionProblem | undefined =>
  single && name !== basename
    ? { message: `This server reads its workflows from ${target} alone.` }
    : DEFINITION_FILE.test(name)
      ? undefined
      : { message: NAMING };

const definitionRefusal = (problems: ReadonlyArray<WorkflowDefinitionProblem>) => ({
  changed: false,
  problems,
});

export function reconcilePendingChanges(
  good: ReadonlyMap<string, ReadonlyArray<WorkflowDefinition>>,
  pending: ReadonlyMap<string, ReadonlyArray<WorkflowDefinition> | null>,
  held: Map<string, Array<WorkflowDefinitionProblem>>,
  runs: ReadonlyArray<{ readonly workflow: string; readonly version: number }>,
) {
  // A change that clashes is held back like a file that does not load: that file keeps its last
  // good version, a new one stays out, and every other change is taken.
  held.clear();
  let next = new Map(good);
  let problems: ReturnType<typeof definitionProblems> = [];
  let blamed = true;
  while (blamed) {
    blamed = false;
    next = new Map(good);
    for (const [name, definitions] of pending) {
      if (held.has(name)) continue;
      if (definitions === null) next.delete(name);
      else next.set(name, definitions);
    }
    problems = definitionProblems(gatheredDefinitions(next), runs, good);
    for (const { problem, files: involved, clash } of problems) {
      const changing = involved.filter((name) => pending.has(name) && !held.has(name));
      // Between new files that define the same workflow, the first in the folder's order stays.
      const culprits = clash && changing.length === involved.length ? changing.slice(1) : changing;
      for (const name of culprits) {
        held.set(name, [...(held.get(name) ?? []), { ...problem, file: name }]);
        blamed = true;
      }
    }
  }
  return { next, problems };
}

export const scanDefinitionFiles = Effect.fnUntraced(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly directory: string;
  readonly present: ReadonlyArray<string>;
  readonly seen: Map<string, string>;
  readonly pending: Map<string, ReadonlyArray<WorkflowDefinition> | null>;
  readonly broken: Map<string, WorkflowDefinitionProblem>;
  readonly load: (
    from: string,
    name: string,
  ) => Effect.Effect<
    | { readonly definitions: ReadonlyArray<WorkflowDefinition>; readonly problem?: never }
    | { readonly problem: WorkflowDefinitionProblem; readonly definitions?: never }
  >;
}) {
  let changed = false;
  for (const name of input.present) {
    const file = input.path.join(input.directory, name);
    const source = yield* input.fileSystem.readFileString(file).pipe(Effect.option);
    if (Option.isNone(source) || input.seen.get(name) === source.value) continue;
    input.seen.set(name, source.value);
    changed = true;
    const loaded = yield* input.load(file, name);
    if (loaded.definitions === undefined) {
      input.broken.set(name, loaded.problem);
      input.pending.delete(name);
      yield* Effect.logWarning("A workflow definitions file was not loaded", loaded.problem);
      continue;
    }
    input.broken.delete(name);
    input.pending.set(name, loaded.definitions);
  }
  for (const name of [...input.seen.keys()].filter((known) => !input.present.includes(known))) {
    input.seen.delete(name);
    input.pending.set(name, null);
    input.broken.delete(name);
    changed = true;
  }
  return changed;
});

export interface DefinitionFileOperationsDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly directory: string;
  readonly target: string;
  readonly single: boolean;
  readonly lock: Semaphore.Semaphore;
  readonly names: Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError>;
  readonly good: ReadonlyMap<string, ReadonlyArray<WorkflowDefinition>>;
  readonly broken: ReadonlyMap<string, WorkflowDefinitionProblem>;
  readonly held: ReadonlyMap<string, Array<WorkflowDefinitionProblem>>;
  readonly getExtraProblems: () => {
    readonly misnamed: ReadonlyArray<WorkflowDefinitionProblem>;
    readonly between: ReadonlyArray<WorkflowDefinitionProblem>;
  };
  readonly state: SubscriptionRef.SubscriptionRef<{ revision: number; problem: string | null }>;
  readonly unfinished: Effect.Effect<
    ReadonlyArray<{ readonly workflow: string; readonly version: number }>
  >;
  readonly load: (
    from: string,
    name: string,
  ) => Effect.Effect<
    | { readonly definitions: ReadonlyArray<WorkflowDefinition>; readonly problem?: never }
    | { readonly problem: WorkflowDefinitionProblem; readonly definitions?: never }
  >;
  readonly reload: () => Effect.Effect<boolean>;
}

const makeSaveHandler = (
  deps: DefinitionFileOperationsDeps,
  refused: (name: string) => WorkflowDefinitionProblem | undefined,
  wouldBreak: (
    change: (files: Map<string, ReadonlyArray<WorkflowDefinition>>) => void,
  ) => Effect.Effect<ReadonlyArray<WorkflowDefinitionProblem>>,
  taken: (name: string) => Effect.Effect<WorkflowDefinitionChangeResult>,
) =>
  Effect.fn("WorkflowRuntime.save")(function* (name: string, source: string) {
    const no = refused(name);
    if (no !== undefined) return definitionRefusal([no]);
    const file = deps.path.join(deps.directory, name);
    if (
      name.endsWith(".flow.json") &&
      (yield* deps.fileSystem.exists(file).pipe(Effect.orElseSucceed(() => true)))
    ) {
      return definitionRefusal([{ message: "Save changes as a new workflow version." }]);
    }
    // Beside the real file, so what it imports resolves the same way. The dot keeps it out.
    const draft = deps.path.join(
      deps.directory,
      `.${name}.check-${nextLoadId()}${deps.path.extname(name)}`,
    );
    const checked = yield* deps.fileSystem.writeFileString(draft, source).pipe(
      Effect.andThen(deps.load(draft, name)),
      Effect.ensuring(Effect.ignore(deps.fileSystem.remove(draft))),
      Effect.catchTags({
        PlatformError: (error) =>
          Effect.succeed({
            problem: { message: `Could not write in ${deps.directory}: ${text(error)}` },
          } as const),
      }),
    );
    if (!("definitions" in checked)) return definitionRefusal([checked.problem]);
    const definitions = checked.definitions;
    const problems = yield* wouldBreak((files) => files.set(name, definitions));
    if (problems.length > 0) return definitionRefusal(problems);
    const written = yield* deps.fileSystem
      .writeFileString(file, source, name.endsWith(".flow.json") ? { flag: "wx" } : {})
      .pipe(Effect.result);
    if (written._tag === "Failure") {
      return definitionRefusal([{ message: `Could not write ${file}: ${text(written.failure)}` }]);
    }
    return yield* taken(name);
  });

const makeRemoveHandler = (
  deps: DefinitionFileOperationsDeps,
  refused: (name: string) => WorkflowDefinitionProblem | undefined,
  wouldBreak: (
    change: (files: Map<string, ReadonlyArray<WorkflowDefinition>>) => void,
  ) => Effect.Effect<ReadonlyArray<WorkflowDefinitionProblem>>,
  taken: (name: string) => Effect.Effect<WorkflowDefinitionChangeResult>,
) =>
  Effect.fn("WorkflowRuntime.remove")(function* (name: string) {
    if (name.endsWith(".flow.json")) {
      return definitionRefusal([{ message: "Registered workflow plans are immutable." }]);
    }
    const no = deps.single
      ? { message: `This server reads its workflows from ${deps.target} alone.` }
      : refused(name);
    if (no !== undefined) return definitionRefusal([no]);
    const problems = yield* wouldBreak((files) => files.delete(name));
    if (problems.length > 0) return definitionRefusal(problems);
    const removed = yield* deps.fileSystem
      .remove(deps.path.join(deps.directory, name))
      .pipe(Effect.result);
    if (removed._tag === "Failure") {
      return definitionRefusal([{ message: `Could not delete ${name}: ${text(removed.failure)}` }]);
    }
    return yield* taken(name);
  });

const decodeLoadedPlanSource = Schema.decodeUnknownOption(Schema.fromJsonString(WorkflowPlan), {
  onExcessProperty: "error",
});
function loadedPlanDigest(
  name: string,
  source: string,
  definitions: ReadonlyArray<WorkflowDefinition>,
  problems: ReadonlyArray<WorkflowDefinitionProblem>,
) {
  const definition = definitions.length === 1 ? definitions[0] : undefined;
  const plan = definition?.plan;
  if (
    !definition ||
    !plan ||
    problems.length ||
    name !== `${plan.name}.${plan.version}.flow.json` ||
    engineTag(definition) !== `${plan.name}@${plan.version}`
  )
    return undefined;
  const disk = Option.getOrUndefined(decodeLoadedPlanSource(source));
  if (!disk) return undefined;
  const digest = canonicalJsonDigest(plan);
  return canonicalJsonDigest(disk) === digest ? digest : undefined;
}

export function makeDefinitionFileOperations(deps: DefinitionFileOperationsDeps): {
  readonly read: Effect.Effect<WorkflowDefinitionFiles>;
  readonly save: (name: string, source: string) => Effect.Effect<WorkflowDefinitionChangeResult>;
  readonly remove: (name: string) => Effect.Effect<WorkflowDefinitionChangeResult>;
  readonly registerPlan: (
    plan: WorkflowPlan,
    base: WorkflowPlanProposalBase,
  ) => Effect.Effect<WorkflowPlanConfirmationResult>;
} {
  const refused = (name: string) =>
    refuseDefinitionName(deps.single, deps.target, deps.path.basename(deps.target), name);
  const wouldBreak = Effect.fn("WorkflowRuntime.wouldBreak")(function* (
    change: (files: Map<string, ReadonlyArray<WorkflowDefinition>>) => void,
  ) {
    const files = new Map(deps.good);
    change(files);
    return definitionProblems(gatheredDefinitions(files), yield* deps.unfinished, deps.good).map(
      (entry) => entry.problem,
    );
  });
  /** What keeps a change to the file `name` from running, once it is made on disk. */
  const taken = Effect.fn("WorkflowRuntime.taken")(function* (name: string) {
    const listed = yield* deps.reload();
    const problem = deps.broken.get(name);
    const { between } = deps.getExtraProblems();
    return {
      changed: true,
      problems: listed
        ? [...(problem === undefined ? [] : [problem]), ...(deps.held.get(name) ?? []), ...between]
        : [
            {
              message: `${deps.directory} could not be read just now, so the change does not run yet.`,
            },
          ],
    };
  });
  const save = makeSaveHandler(deps, refused, wouldBreak, taken);
  const remove = makeRemoveHandler(deps, refused, wouldBreak, taken);
  const read = Effect.gen(function* () {
    const before = yield* SubscriptionRef.get(deps.state);
    const files = yield* Effect.forEach(yield* Effect.orElseSucceed(deps.names, () => []), (name) =>
      deps.fileSystem.readFileString(deps.path.join(deps.directory, name)).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.map((source) => {
          const problem = deps.broken.get(name);
          const definitions = deps.good.get(name) ?? [];
          const problems = [
            ...(problem === undefined ? [] : [problem]),
            ...(deps.held.get(name) ?? []),
          ];
          const digest = loadedPlanDigest(name, source, definitions, problems);
          return {
            name,
            source,
            workflows: definitions.map(engineTag),
            problems,
            ...(digest === undefined ? {} : { loadedPlanDigest: digest }),
          };
        }),
      ),
    );
    const at = yield* SubscriptionRef.get(deps.state);
    const { misnamed, between } = deps.getExtraProblems();
    // A file held back after it was deleted has no entry of its own to say so.
    const gone = [...deps.held]
      .filter(([name]) => !files.some((file) => file.name === name))
      .flatMap(([, problems]) => problems);
    const problems = [...misnamed, ...between, ...gone];
    const reviewedFiles =
      before.revision !== at.revision ||
      before.problem !== at.problem ||
      at.problem !== null ||
      problems.length > 0
        ? files.map(({ loadedPlanDigest: _loaded, ...file }) => file)
        : files;
    return {
      directory: deps.directory,
      single: deps.single,
      files: reviewedFiles,
      problems,
      ...at,
    };
  });
  return {
    read,
    registerPlan: (plan, base) =>
      deps.lock.withPermits(1)(
        registerApprovedWorkflowPlan({ read, save, reload: deps.reload }, plan, base),
      ),
    save: Effect.fn("WorkflowDefinitions.save")(function* (name, source) {
      return yield* deps.lock.withPermits(1)(save(name, source));
    }),
    remove: Effect.fn("WorkflowDefinitions.remove")(function* (name) {
      return yield* deps.lock.withPermits(1)(remove(name));
    }),
  };
}
