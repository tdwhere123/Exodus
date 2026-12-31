// Workflows in the running server: every file in one folder defines some, and the folder can
// change while the server runs. A file that loads replaces what it defined before; one that does
// not keeps its last good version running. With no enabled definitions and no unfinished runs the
// engine stays dormant and read-only history is served straight from WorkflowStore.
import type {
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionFiles,
  WorkflowDefinitionProblem,
  WorkflowPlan,
  WorkflowPlanProposalBase,
  WorkflowPlanConfirmationResult,
} from "@exodus/contracts/workflow";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { StartupBarrierRegistry } from "../../execution/recovery/startupBarriers.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { END_STEP, engineTag, text, type WorkflowDefinition } from "../definition/workflow.ts";
import { registerWorkflowSchedules } from "../observation/workflowScheduleSubscriptions.ts";
import type * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowAgentThreads from "../step/WorkflowAgentThreads.ts";
import * as WorkflowForge from "../observation/WorkflowForge.ts";
import * as Workflows from "./Workflows.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import {
  DEFINITION_FILE,
  definitionNames,
  gatheredDefinitions,
  loadDefinitionFile,
  makeDefinitionFileOperations,
  NAMING,
  reconcilePendingChanges,
  scanDefinitionFiles,
} from "./workflowDefinitionLoader.ts";

export { loadDefinitions, WorkflowDefinitionsLoadError } from "./workflowDefinitionLoader.ts";

/** A folder of definition files, or one file, in place of the folder in the Exodus home. */
const definitionsOverride = Config.String("EXODUS_WORKFLOWS").pipe(Config.option);

// An editor saves in several writes, and a save from here is followed by its own file event.
const RELOAD_SETTLE = "300 millis";
// How often a change held back by unfinished runs is tried again, so it goes in once they end.
const HELD_RETRY = "15 seconds";
// A folder that could not be listed is looked at again, since no file event may follow.
const LIST_RETRY = "30 seconds";

/** The definition files of this server, for a person to read and change. */
export class WorkflowDefinitions extends Context.Service<
  WorkflowDefinitions,
  {
    /** The files as they are on disk now, with what is wrong with them. */
    readonly read: Effect.Effect<WorkflowDefinitionFiles>;
    /**
     * Verify `source` as the file `name`, and when nothing is wrong write it and run it from now
     * on. A file that was written can still fail to run, and then says why.
     */
    readonly save: (name: string, source: string) => Effect.Effect<WorkflowDefinitionChangeResult>;
    /** Take a file away, unless runs still need what it defines. */
    readonly remove: (name: string) => Effect.Effect<WorkflowDefinitionChangeResult>;
    readonly registerPlan: (
      plan: WorkflowPlan,
      base: WorkflowPlanProposalBase,
    ) => Effect.Effect<WorkflowPlanConfirmationResult>;
  }
>()("@exodus/server/workflow/run/WorkflowRuntime/WorkflowDefinitions") {}

const forkRuntimeWatchers = Effect.fnUntraced(function* (deps: {
  readonly outer: Scope.Scope;
  readonly lock: Semaphore.Semaphore;
  readonly fileSystem: FileSystem.FileSystem;
  readonly directory: string;
  readonly storeChanges: PubSub.Subscription<string>;
  readonly hasHeld: () => boolean;
  readonly shouldCheckDormancy: () => boolean;
  readonly isEngineBusy: () => Effect.Effect<boolean>;
  readonly reload: () => Effect.Effect<boolean>;
  readonly retireToDormant: () => Effect.Effect<void>;
}) {
  // Apply held removals or retire an engine kept alive only by an active run as soon as it ends.
  yield* Stream.fromSubscription(deps.storeChanges).pipe(
    Stream.runForEach(() =>
      Effect.gen(function* () {
        if (!deps.hasHeld() && !deps.shouldCheckDormancy()) return;
        if (yield* deps.isEngineBusy()) return;
        yield* deps.lock.withPermits(1)(
          Effect.gen(function* () {
            if (yield* deps.isEngineBusy()) return;
            if (deps.hasHeld()) yield* deps.reload();
            else if (deps.shouldCheckDormancy()) yield* deps.retireToDormant();
          }),
        );
      }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Checking workflow dormancy failed", Cause.pretty(cause)),
    ),
    Effect.forkIn(deps.outer),
  );

  // The folder, not a file: an editor that saves by renaming replaces the file it was watching.
  yield* deps.fileSystem.watch(deps.directory).pipe(
    Stream.debounce(RELOAD_SETTLE),
    Stream.runForEach(() =>
      deps.lock
        .withPermits(1)(deps.reload())
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Reloading workflow definitions failed", Cause.pretty(cause)),
          ),
        ),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Workflow definitions are not watched for changes", Cause.pretty(cause)),
    ),
    Effect.forkIn(deps.outer),
  );

  yield* Effect.sleep(HELD_RETRY).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        deps.hasHeld() ? deps.lock.withPermits(1)(deps.reload()) : Effect.void,
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Reloading workflow definitions failed", Cause.pretty(cause)),
    ),
    Effect.forever,
    Effect.forkIn(deps.outer),
  );
});

function makeEngineLifecycle<E, R>(deps: {
  readonly outer: Scope.Scope;
  readonly services: Context.Context<R>;
  readonly directory: string;
  readonly sql: SqlClient.SqlClient;
  readonly dormant: Workflows.Workflows["Service"];
  readonly hasActiveRuns: Effect.Effect<boolean>;
  readonly buildLayer: (
    definitions: ReadonlyArray<WorkflowDefinition>,
  ) => Effect.Effect<Layer.Layer<Workflows.Workflows, E, R>>;
}) {
  let ready = Deferred.makeUnsafe<Workflows.Workflows["Service"]>();
  let engineScope: Scope.Closeable | undefined;
  let running: ReadonlyArray<WorkflowDefinition> = [];

  const build = Effect.fn("WorkflowRuntime.build")(function* (
    definitions: ReadonlyArray<WorkflowDefinition>,
  ) {
    const scope = yield* Scope.fork(deps.outer);
    const layer = yield* deps.buildLayer(definitions);
    const built = yield* Effect.suspend(() => Layer.buildWithScope(layer, scope)).pipe(
      Effect.provideContext(deps.services),
      Effect.exit,
    );
    if (Exit.isFailure(built)) yield* Scope.close(scope, Exit.void);
    else engineScope = scope;
    return built;
  });

  const boot = Effect.fn("WorkflowRuntime.boot")(
    function* (definitions: ReadonlyArray<WorkflowDefinition>) {
      const next = Deferred.makeUnsafe<Workflows.Workflows["Service"]>();
      ready = next;
      const previous = running;
      if (engineScope !== undefined) yield* Scope.close(engineScope, Exit.void);
      engineScope = undefined;
      running = [];
      if (definitions.length === 0 && !(yield* deps.hasActiveRuns)) {
        const cleared = yield* registerWorkflowSchedules([]).pipe(
          Effect.provideService(SqlClient.SqlClient, deps.sql),
          Effect.exit,
        );
        yield* Deferred.succeed(next, deps.dormant);
        return Exit.isFailure(cleared)
          ? `Could not retire workflow schedules: ${Cause.pretty(cleared.cause)}`
          : null;
      }
      const built = yield* build(definitions);
      if (Exit.isSuccess(built)) {
        running = definitions;
        yield* Deferred.succeed(next, Context.get(built.value, Workflows.Workflows));
        if (definitions.length > 0) {
          yield* Effect.logInfo("Workflows registered", {
            directory: deps.directory,
            workflows: definitions.map(engineTag),
          });
        }
        return null;
      }
      // What ran before comes back, so definitions that cannot start take nothing down.
      const restored =
        previous.length > 0 || (yield* deps.hasActiveRuns) ? yield* build(previous) : undefined;
      if (restored !== undefined && Exit.isSuccess(restored)) {
        running = previous;
        yield* Deferred.succeed(next, Context.get(restored.value, Workflows.Workflows));
      } else {
        // Nobody may be left waiting on an engine that never came up.
        yield* Deferred.succeed(next, deps.dormant);
      }
      return `The workflow engine did not start: ${text(Cause.squash(built.cause))}`;
    },
    // Once `ready` is replaced it must be settled, or every caller waits on it for good.
    Effect.uninterruptible,
  );

  return {
    boot,
    current: Effect.suspend(() => Deferred.await(ready)),
    isReadyDone: () => Deferred.isDone(ready),
    shouldCheckDormancy: () => engineScope !== undefined && running.length === 0,
    isBusy: () =>
      Effect.flatMap(Deferred.await(ready), (live) =>
        running.length > 0
          ? Effect.map(live.unfinished, (runs) => runs.length > 0)
          : Effect.map(
              Effect.all([deps.hasActiveRuns, live.unfinished]),
              ([active, pendingEnd]) => active || pendingEnd.length > 0,
            ),
      ),
    unfinished: Effect.suspend(() =>
      running.length === 0
        ? Effect.succeed([])
        : Effect.flatMap(Deferred.await(ready), (service) => service.unfinished),
    ),
  };
}

const detectMisnamedEntries = (
  entries: ReadonlyArray<string>,
  previous: ReadonlyArray<WorkflowDefinitionProblem>,
) => {
  const misnamed = entries
    .filter(
      (entry) => /^[^.].*\.(ts|mts|js|mjs|flow\.json)$/.test(entry) && !DEFINITION_FILE.test(entry),
    )
    .map((entry) => ({ message: `It is not loaded. ${NAMING}`, file: entry }));
  const renamed =
    misnamed.map((problem) => problem.file).join("/") !==
    previous.map((problem) => problem.file).join("/");
  const newlyFound = misnamed.filter(
    (problem) => !previous.some((known) => known.file === problem.file),
  );
  return { misnamed, renamed, newlyFound };
};

function createLiveWorkflowService(
  current: Effect.Effect<Workflows.Workflows["Service"]>,
  state: SubscriptionRef.SubscriptionRef<{ revision: number; problem: string | null }>,
) {
  const followed = <A>(pick: (service: Workflows.Workflows["Service"]) => Stream.Stream<A>) =>
    SubscriptionRef.changes(state).pipe(
      Stream.switchMap((at) =>
        Stream.unwrap(Effect.map(current, pick)).pipe(Stream.map((value) => [value, at] as const)),
      ),
    );
  return Workflows.forward(current, {
    waitFor: Effect.fn("Workflows.waitFor")(function* (...input) {
      while (true) {
        const { revision } = yield* SubscriptionRef.get(state);
        const live = yield* current;
        const reloaded = SubscriptionRef.changes(state).pipe(
          Stream.filter((at) => at.revision !== revision),
          Stream.runHead,
        );
        const waited = yield* live
          .waitFor(...input)
          .pipe(Effect.asSome, Effect.raceFirst(Effect.as(reloaded, Option.none())));
        if (Option.isSome(waited)) return waited.value;
      }
    }),
    watch: followed((live) => live.watch).pipe(
      Stream.map(([snapshot, at]) => ({ ...snapshot, definition: at })),
    ),
    counts: followed((live) => live.counts).pipe(Stream.map(([counts]) => counts)),
  });
}

const updateReportedProblems = Effect.fnUntraced(function* (
  state: SubscriptionRef.SubscriptionRef<{ revision: number; problem: string | null }>,
  problems: ReadonlyArray<WorkflowDefinitionProblem>,
) {
  const told = (problem: WorkflowDefinitionProblem) =>
    problem.file === undefined ? problem.message : `${problem.file}: ${problem.message}`;
  yield* SubscriptionRef.update(state, (current) => ({
    revision: current.revision + 1,
    problem: problems.length === 0 ? null : problems.map(told).join("\n"),
  }));
});

function createReloadController(deps: {
  readonly outer: Scope.Scope;
  readonly lock: Semaphore.Semaphore;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly directory: string;
  readonly entries: Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError>;
  readonly lifecycle: ReturnType<typeof makeEngineLifecycle>;
  readonly state: SubscriptionRef.SubscriptionRef<{ revision: number; problem: string | null }>;
  readonly load: (
    from: string,
    name: string,
  ) => Effect.Effect<
    | { readonly definitions: ReadonlyArray<WorkflowDefinition>; readonly problem?: never }
    | { readonly problem: WorkflowDefinitionProblem; readonly definitions?: never }
  >;
}) {
  const seen = new Map<string, string>();
  const good = new Map<string, ReadonlyArray<WorkflowDefinition>>();
  const pending = new Map<string, ReadonlyArray<WorkflowDefinition> | null>();
  const broken = new Map<string, WorkflowDefinitionProblem>();
  const held = new Map<string, Array<WorkflowDefinitionProblem>>();
  let between: ReadonlyArray<WorkflowDefinitionProblem> = [];
  let misnamed: ReadonlyArray<WorkflowDefinitionProblem> = [];
  let retrying = false;
  let unstarted = false;
  const report = Effect.suspend(() =>
    updateReportedProblems(deps.state, [
      ...broken.values(),
      ...[...held.values()].flat(),
      ...misnamed,
      ...between,
    ]),
  );
  let retryLater: Effect.Effect<void> = Effect.void;
  const reload = Effect.fn("WorkflowRuntime.reload")(function* () {
    const listed = yield* Effect.option(deps.entries);
    if (Option.isNone(listed)) {
      yield* Effect.logWarning(
        "The workflows folder could not be read; its workflows stay as they are",
      );
      yield* retryLater;
      return false;
    }
    const present = definitionNames(listed.value);
    const detected = detectMisnamedEntries(listed.value, misnamed);
    misnamed = detected.misnamed;
    const renamed = detected.renamed;
    for (const problem of detected.newlyFound) {
      yield* Effect.logWarning(
        "A file in the workflows folder is not loaded because of its name",
        problem,
      );
    }
    const changed = yield* scanDefinitionFiles({
      fileSystem: deps.fileSystem,
      path: deps.path,
      directory: deps.directory,
      present,
      seen,
      pending,
      broken,
      load: deps.load,
    });
    if (!changed && between.length === 0 && held.size === 0) {
      if (renamed) yield* report;
      return true;
    }
    const { next, problems } = reconcilePendingChanges(
      good,
      pending,
      held,
      yield* deps.lifecycle.unfinished,
    );
    if (held.size > 0) {
      yield* Effect.logWarning("Some workflow definition changes were not taken", {
        problems: [...held.values()].flat(),
      });
    }
    const standing = problems.map((entry) => entry.problem);
    if (standing.length > 0) {
      yield* Effect.logWarning("Workflow definitions have problems", { problems: standing });
    }
    const taking = [...pending.keys()].filter((name) => !held.has(name));
    if (taking.length === 0 && !unstarted) {
      between = standing;
      yield* report;
      return true;
    }
    good.clear();
    for (const [name, definitions] of next) good.set(name, definitions);
    for (const name of taking) pending.delete(name);
    const failed = yield* deps.lifecycle.boot(
      gatheredDefinitions(next).flatMap((file) => file.definitions),
    );
    unstarted = failed !== null;
    between = failed === null ? standing : [...standing, { message: failed }];
    yield* report;
    return true;
  });
  retryLater = Effect.suspend(() => {
    if (retrying) return Effect.void;
    retrying = true;
    return Effect.suspend(() => {
      retrying = false;
      return deps.lock.withPermits(1)(reload());
    }).pipe(
      Effect.delay(LIST_RETRY),
      Effect.catchCause((cause) =>
        Effect.logWarning("Reloading workflow definitions failed", Cause.pretty(cause)),
      ),
      Effect.forkIn(deps.outer),
      Effect.asVoid,
    );
  });
  return { good, broken, held, getExtraProblems: () => ({ misnamed, between }), report, reload };
}

/**
 * `engine` gives the layer that runs a set of definitions. It is started only while there is at
 * least one registered definition or an unfinished run in `WorkflowStore`; otherwise the runtime
 * stays dormant and serves read-only history directly from `WorkflowStore`. `where` is the folder
 * of definition files, or one file.
 */
export const make = Effect.fn("WorkflowRuntime.make")(function* <E, R, R2 = never>(
  engine: Effect.Effect<
    (definitions: ReadonlyArray<WorkflowDefinition>) => Layer.Layer<Workflows.Workflows, E, R>,
    never,
    R2
  >,
  where: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const store = yield* WorkflowStore.WorkflowStore;
  const sql = yield* SqlClient.SqlClient;
  const target = path.resolve(where);
  const single = DEFINITION_FILE.test(path.basename(target));
  const directory = single ? path.dirname(target) : target;
  yield* Effect.ignore(fileSystem.makeDirectory(directory, { recursive: true }));
  const outer = yield* Scope.Scope;
  const services = yield* Effect.context<R | R2 | Path.Path>();
  const lock = yield* Semaphore.make(1);
  const hasActiveRuns = Effect.map(
    Effect.all([store.unfinished, store.cancelsCutShort(END_STEP)]),
    ([open, cutShort]) => open.length > 0 || cutShort.length > 0,
  );
  const lifecycle = makeEngineLifecycle<E, R>({
    outer,
    services,
    directory,
    sql,
    dormant: Workflows.dormant(store),
    hasActiveRuns,
    buildLayer: (definitions) =>
      engine.pipe(
        Effect.provideContext(services),
        Effect.map((layerEngine) => layerEngine(definitions)),
      ),
  });
  const state = yield* SubscriptionRef.make<{ revision: number; problem: string | null }>({
    revision: 0,
    problem: null,
  });
  const entries = Effect.gen(function* () {
    if (single) return (yield* fileSystem.exists(target)) ? [path.basename(target)] : [];
    if (!(yield* fileSystem.exists(directory))) return [];
    return (yield* fileSystem.readDirectory(directory)).toSorted();
  });
  const load = (from: string, name: string) => loadDefinitionFile(fileSystem, services, from, name);
  const controller = createReloadController({
    outer,
    lock,
    fileSystem,
    path,
    directory,
    entries,
    lifecycle,
    state,
    load,
  });
  const storeChanges = yield* PubSub.subscribe(store.changes);
  yield* lock.withPermits(1)(controller.reload());
  if (!(yield* lifecycle.isReadyDone())) yield* lifecycle.boot([]);
  yield* forkRuntimeWatchers({
    outer,
    lock,
    fileSystem,
    directory,
    storeChanges,
    hasHeld: () => controller.held.size > 0,
    shouldCheckDormancy: lifecycle.shouldCheckDormancy,
    isEngineBusy: lifecycle.isBusy,
    reload: controller.reload,
    retireToDormant: () => Effect.andThen(lifecycle.boot([]), controller.report),
  });
  const service = createLiveWorkflowService(lifecycle.current, state);
  return Context.make(Workflows.Workflows, service).pipe(
    Context.add(
      WorkflowDefinitions,
      WorkflowDefinitions.of(
        makeDefinitionFileOperations({
          fileSystem,
          path,
          directory,
          target,
          single,
          lock,
          names: Effect.map(entries, definitionNames),
          good: controller.good,
          broken: controller.broken,
          held: controller.held,
          getExtraProblems: controller.getExtraProblems,
          state,
          unfinished: lifecycle.unfinished,
          load,
          reload: controller.reload,
        }),
      ),
    ),
  );
});

function createGatedContext(
  live: Effect.Effect<Context.Context<Workflows.Workflows | WorkflowDefinitions>>,
  turns: SubscriptionRef.SubscriptionRef<number>,
) {
  const current = Effect.map(live, Context.get(Workflows.Workflows));
  const definitions = Effect.map(live, Context.get(WorkflowDefinitions));
  const followed = <A>(pick: (service: Workflows.Workflows["Service"]) => Stream.Stream<A>) =>
    SubscriptionRef.changes(turns).pipe(
      Stream.switchMap(() => Stream.unwrap(Effect.map(current, pick))),
    );
  const service = Workflows.forward(current, {
    waitFor: Effect.fn("Workflows.waitFor")(function* (...input) {
      while (true) {
        const turned = yield* SubscriptionRef.get(turns);
        const liveService = yield* current;
        const next = SubscriptionRef.changes(turns).pipe(
          Stream.filter((count) => count !== turned),
          Stream.runHead,
        );
        const waited = yield* liveService
          .waitFor(...input)
          .pipe(Effect.asSome, Effect.raceFirst(Effect.as(next, Option.none())));
        if (Option.isSome(waited)) return waited.value;
      }
    }),
    watch: followed((liveService) => liveService.watch),
    counts: followed((liveService) => liveService.counts),
  });
  return Context.make(Workflows.Workflows, service).pipe(
    Context.add(
      WorkflowDefinitions,
      WorkflowDefinitions.of({
        read: Effect.flatMap(definitions, (files) => files.read),
        registerPlan: Effect.fn("WorkflowDefinitions.registerPlan")(function* (plan, base) {
          return yield* (yield* definitions).registerPlan(plan, base);
        }),
        save: Effect.fn("WorkflowDefinitions.save")(function* (name, source) {
          return yield* (yield* definitions).save(name, source);
        }),
        remove: Effect.fn("WorkflowDefinitions.remove")(function* (name) {
          return yield* (yield* definitions).remove(name);
        }),
      }),
    ),
  );
}

/**
 * Workflows behind the Labs switch. While off, `runtime` is not run: no definition file loads and
 * no engine runs, and every request is refused. Turning on runs it in a scope of its own, which
 * turning off closes; runs stay stored and go on once it is on again. `where` is as for `make`.
 */
export const gate = Effect.fn("WorkflowRuntime.gate")(function* <E, R>(
  runtime: Effect.Effect<
    Context.Context<Workflows.Workflows | WorkflowDefinitions>,
    E,
    R | Scope.Scope
  >,
  where: string,
) {
  const path = yield* Path.Path;
  const outer = yield* Scope.Scope;
  const services = yield* Effect.context<R>();
  const target = path.resolve(where);
  const single = DEFINITION_FILE.test(path.basename(target));
  const off = { message: Workflows.OFF };
  const offContext = Context.make(Workflows.Workflows, Workflows.off).pipe(
    Context.add(
      WorkflowDefinitions,
      WorkflowDefinitions.of({
        read: Effect.succeed({
          directory: single ? path.dirname(target) : target,
          single,
          files: [],
          problems: [off],
          revision: 0,
          problem: null,
        }),
        registerPlan: Effect.fn("WorkflowDefinitions.registerPlan")((plan: WorkflowPlan) =>
          Effect.succeed({
            workflow: plan.name,
            version: plan.version,
            planDigest: canonicalJsonDigest(plan),
            changed: false,
            registered: false,
            problems: [off],
          }),
        ),
        save: Effect.fn("WorkflowDefinitions.save")(function* () {
          return yield* Effect.succeed({ changed: false, problems: [off] });
        }),
        remove: Effect.fn("WorkflowDefinitions.remove")(function* () {
          return yield* Effect.succeed({ changed: false, problems: [off] });
        }),
      }),
    ),
  );
  const lock = yield* Semaphore.make(1);
  let ready = Deferred.makeUnsafe<Context.Context<Workflows.Workflows | WorkflowDefinitions>>();
  Deferred.doneUnsafe(ready, Exit.succeed(offContext));
  let scope: Scope.Closeable | undefined;
  const turns = yield* SubscriptionRef.make(0);

  const turn = Effect.fn("WorkflowRuntime.turn")(
    function* (on: boolean) {
      if (on === (scope !== undefined)) return;
      const next =
        Deferred.makeUnsafe<Context.Context<Workflows.Workflows | WorkflowDefinitions>>();
      ready = next;
      if (scope !== undefined) yield* Scope.close(scope, Exit.void);
      scope = undefined;
      if (on) {
        const opened = yield* Scope.fork(outer);
        const started = yield* runtime.pipe(
          Effect.provideService(Scope.Scope, opened),
          Effect.provideContext(services),
          Effect.exit,
        );
        if (Exit.isSuccess(started)) {
          scope = opened;
          yield* Deferred.succeed(next, started.value);
        } else {
          yield* Scope.close(opened, Exit.void);
          yield* Effect.logWarning("Workflows did not start", Cause.pretty(started.cause));
        }
      }
      if (scope === undefined) yield* Deferred.succeed(next, offContext);
      yield* SubscriptionRef.update(turns, (count) => count + 1);
      yield* Effect.logInfo(scope === undefined ? "Workflows are off" : "Workflows are on");
    },
    // Once `ready` is replaced it must be settled, or every caller waits on it for good.
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  return {
    turn,
    context: createGatedContext(
      Effect.suspend(() => Deferred.await(ready)),
      turns,
    ),
  };
});

/**
 * The workflow service for this server, and its definition files: those in the `workflows`
 * folder of the Exodus home, or wherever `EXODUS_WORKFLOWS` points instead. A file that does not
 * load is reported and never stops the server. Nothing runs until `workflowsEnabled` is on.
 */
export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const override = yield* definitionsOverride;
    const config = yield* ServerConfig.ServerConfig;
    const forge = Layer.succeed(WorkflowForge.WorkflowForge, yield* WorkflowForge.WorkflowForge);
    const store = yield* WorkflowStore.make;
    const storeLayer = Layer.succeed(WorkflowStore.WorkflowStore, store);
    const settings = yield* ServerSettings.ServerSettingsService;
    const where = Option.getOrElse(override, () => config.workflowsDir);
    const changes = yield* settings.subscribeChanges;
    const gated = yield* gate(
      make(
        Effect.map(
          Effect.promise((): Promise<typeof WorkflowEngine> => import("./WorkflowEngine.ts")),
          (engine) => (definitions) =>
            engine
              .layer(definitions, storeLayer)
              .pipe(Layer.provide(WorkflowAgentThreads.layer), Layer.provide(forge)),
        ),
        where,
      ).pipe(Effect.provideService(WorkflowStore.WorkflowStore, store)),
      where,
    );
    const enabled = settings.getSettings.pipe(
      Effect.map((current) => current.workflowsEnabled),
      Effect.orElseSucceed(() => false),
    );
    const followSettings = changes.pipe(
      Stream.map((current) => current.workflowsEnabled),
      Stream.runForEach(gated.turn),
    );
    const initialize = Effect.flatMap(enabled, gated.turn);
    const barriers = yield* Effect.serviceOption(StartupBarrierRegistry);
    if (Option.isSome(barriers)) {
      yield* barriers.value.awaitReady.pipe(
        Effect.andThen(initialize),
        Effect.andThen(followSettings),
        Effect.forkScoped,
      );
    } else {
      yield* initialize;
      yield* Effect.forkScoped(followSettings);
    }
    return gated.context;
  }),
);
