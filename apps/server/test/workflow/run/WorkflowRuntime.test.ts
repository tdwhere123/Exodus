import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { canonicalJsonDigest } from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import * as WorkflowRuntime from "../../../src/workflow/run/WorkflowRuntime.ts";
import { engineTag, type WorkflowDefinition } from "../../../src/workflow/definition/workflow.ts";
import * as Workflows from "../../../src/workflow/run/Workflows.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";

/** Waits to be let go. */
const hold = `Exodus.workflow("hold", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.map(Exodus.wait("go", { returns: Schema.String }), (said) => Option.getOrElse(said, () => "nobody")),
);
`;
const greet = (says: string) => `const { workflow } = Exodus;
workflow("greet", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.succeed(${JSON.stringify(says)}),
);
`;

/**
 * A folder holding `hold.ts`, and the workflow runtime over it on a fresh database. `engine`
 * stands in for the real one, which needs the clock to run for as long as it is up.
 */
const setup = Effect.fn("setup")(function* (
  wrap: (fileSystem: FileSystem.FileSystem) => FileSystem.FileSystem = (fileSystem) => fileSystem,
  engine?: (definitions: ReadonlyArray<WorkflowDefinition>) => Layer.Layer<Workflows.Workflows>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "exodus-workflow-defs-" });
  const directory = path.join(home, "workflows");
  const at = (name: string) => path.join(directory, name);
  yield* fileSystem.makeDirectory(directory);
  yield* fileSystem.writeFileString(at("hold.ts"), hold);
  const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
  yield* Effect.provide(runMigrations(), database);
  const storeLayer = WorkflowStore.layer.pipe(Layer.provideMerge(database));
  const storeContext = yield* Layer.build(storeLayer);
  const store = Context.get(storeContext, WorkflowStore.WorkflowStore);
  const made = WorkflowRuntime.make(
    Effect.succeed(
      (definitions: ReadonlyArray<WorkflowDefinition>) =>
        engine?.(definitions) ??
        WorkflowEngine.layer(definitions, Layer.succeed(WorkflowStore.WorkflowStore, store)).pipe(
          Layer.provide(Layer.mock(WorkflowAgents)({})),
          Layer.provide(Layer.succeedContext(storeContext)),
          Layer.provide(NodeCrypto.layer),
        ),
    ),
    directory,
  ).pipe(
    Effect.provideService(FileSystem.FileSystem, wrap(fileSystem)),
    Effect.provideContext(storeContext),
  );
  return {
    fileSystem,
    at,
    directory,
    made,
    database,
    storeLayer,
    runtime: Layer.effectContext(made),
  };
});

it.effect(
  "every file in the folder defines workflows, and a saved file is verified before it runs",
  () =>
    Effect.gen(function* () {
      const { fileSystem, at, runtime } = yield* setup();

      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const legacyTarget = yield* definitions.save(
          "legacy.ts",
          `
          Exodus.workflow("legacy", {
            version: 2, payload: Schema.Struct({}),
            agent: { botId: "bot", projectId: null, target: { kind: "main", threadId: "thread:main" } },
          }, () => Effect.void);
        `,
        );
        assert.isFalse(legacyTarget.changed);
        assert.match(
          legacyTarget.problems[0]!.message,
          /Migration required for workflow legacy@2, step agent assignment/,
        );
        assert.isFalse(yield* fileSystem.exists(at("legacy.ts")));
        const held = yield* workflows.start("hold", {}, { idempotencyKey: "h" });
        yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");

        // A file that does not parse is not written, and says where it breaks.
        const broken = yield* definitions.save("greet.ts", "Exodus.workflow(\n  'x',\n];\n");
        assert.isFalse(broken.changed);
        assert.deepStrictEqual(
          broken.problems.map((problem) => [problem.file, problem.line]),
          [["greet.ts", 3]],
        );
        // Nor is one that defines what another file already does, or drops what a run needs.
        const twice = yield* definitions.save("again.ts", hold);
        assert.include(
          twice.problems[0]?.message ?? "",
          "hold@1 is defined twice, in again.ts and hold.ts",
        );
        const dropped = yield* definitions.save("hold.ts", greet("hello"));
        assert.include(
          dropped.problems[0]?.message ?? "",
          "hold@1 is no longer defined, and 1 of its runs",
        );
        // Nor one that exports something shaped like a workflow without what the engine walks.
        const shaped = yield* definitions.save(
          "shaped.ts",
          'export default [{ name: "shaped", version: 1, body: () => Effect.void }];\n',
        );
        assert.include(shaped.problems[0]?.message ?? "", "is not a workflow");
        assert.include(shaped.problems[0]?.message ?? "", "Exodus.workflow");
        // Nor one with an option nothing reads, or a time a schedule cannot fire at.
        const misspelt = yield* definitions.save(
          "misspelt.ts",
          'Exodus.workflow("misspelt", { version: 1, payload: Schema.Struct({}), retries: 2 }, () => Effect.void);\n',
        );
        assert.include(misspelt.problems[0]?.message ?? "", "does not take `retries`");
        const noPayload = yield* definitions.save(
          "no-payload.ts",
          'Exodus.workflow("no-payload", { version: 1 }, () => Effect.void);\n',
        );
        assert.isFalse(noPayload.changed);
        assert.include(noPayload.problems[0]?.message ?? "", "requires a payload schema");
        const late = yield* definitions.save(
          "late.ts",
          'Exodus.workflow("late", { version: 1, payload: Exodus.Tick, triggers: [Exodus.daily("9am")] }, () => Effect.void);\n',
        );
        assert.include(late.problems[0]?.message ?? "", "24-hour time");
        const banana = yield* definitions.save(
          "banana.ts",
          'Exodus.workflow("banana", { version: 1, payload: Exodus.Tick, triggers: [Exodus.every("banana")] }, () => Effect.void);\n',
        );
        assert.include(banana.problems[0]?.message ?? "", 'Write one such as "5 minutes"');
        const twoHooks = yield* definitions.save(
          "hooks.ts",
          'Exodus.workflow("hooks", { version: 1, payload: Exodus.WebhookRequest, triggers: [Exodus.webhook("in"), Exodus.webhook("in")] }, () => Effect.void);\n',
        );
        assert.include(twoHooks.problems[0]?.message ?? "", 'two hooks named "in"');
        // Plain ids are accepted; a blank botId fails the file at load, not later at agent start.
        const blankBot = yield* definitions.save(
          "blank-bot.ts",
          'Exodus.workflow("blank-bot", { version: 1, payload: Schema.Struct({}), agent: { botId: "", projectId: null, target: { kind: "worker" } } }, () => Effect.void);\n',
        );
        assert.isFalse(blankBot.changed);
        assert.include(blankBot.problems[0]?.message ?? "", "non-blank");
        assert.include((yield* definitions.remove("hold.ts")).problems[0]?.message ?? "", "hold@1");
        assert.deepStrictEqual(
          (yield* definitions.read).files.map((file) => file.name),
          ["hold.ts"],
        );
        // The same change made outside the app is refused as a whole: the file still reads as the
        // version that runs, until it is put back.
        const told = (wanted: boolean) =>
          workflows.watch.pipe(
            Stream.filter((snapshot) => (snapshot.definition?.problem != null) === wanted),
            Stream.runHead,
          );
        yield* fileSystem.writeFileString(at("hold.ts"), greet("hello"));
        yield* told(true);
        assert.deepStrictEqual(
          (yield* definitions.read).files.map((file) => file.workflows),
          [["hold@1"]],
        );
        // Only that file is held back: another file's change still runs, and the held one says why.
        const other =
          'Exodus.workflow("other", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);\n';
        // A file the folder's naming leaves out says so, instead of never running without a word.
        yield* fileSystem.writeFileString(at("my flow.ts"), other);
        assert.deepStrictEqual(yield* definitions.save("other.ts", other), {
          changed: true,
          problems: [],
        });
        yield* workflows.start("other", {}, { idempotencyKey: "o" });
        assert.deepStrictEqual(
          (yield* definitions.read).files.map((file) => [file.name, file.problems.length]),
          [
            ["hold.ts", 1],
            ["other.ts", 0],
          ],
        );
        assert.deepStrictEqual(
          (yield* definitions.read).problems.map((problem) => problem.file),
          ["my flow.ts"],
        );
        yield* fileSystem.remove(at("my flow.ts"));
        assert.deepStrictEqual(yield* definitions.remove("other.ts"), {
          changed: true,
          problems: [],
        });
        yield* fileSystem.writeFileString(at("hold.ts"), hold);
        yield* told(false);

        // A new file that passes is there from now on, and what it defines can be started.
        const saved = { changed: true, problems: [] };
        assert.deepStrictEqual(yield* definitions.save("greet.ts", greet("hello")), saved);
        assert.equal(yield* fileSystem.readFileString(at("greet.ts")), greet("hello"));
        const greeted = yield* workflows.start("greet", {}, { idempotencyKey: "g" });
        const done = yield* workflows.waitFor(greeted.runId, (run) => run.status === "completed");
        assert.equal(done.result, "hello");
        // The run that was waiting came through the reload and can still be let go.
        yield* workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
        const freed = yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
        assert.equal(freed.result, "go on");

        // Someone breaks a file outside the app: its last good version keeps running, and the
        // other files go on changing.
        const problem = (wanted: boolean) =>
          workflows.watch.pipe(
            Stream.filter((snapshot) => (snapshot.definition?.problem != null) === wanted),
            Stream.runHead,
          );
        yield* fileSystem.writeFileString(at("greet.ts"), "Exodus.workflow(");
        yield* problem(true);
        const read = yield* definitions.read;
        assert.deepStrictEqual(
          read.files.map((file) => [file.name, file.problems.length]),
          [
            ["greet.ts", 1],
            ["hold.ts", 0],
          ],
        );
        const still = yield* workflows.start("greet", {}, { idempotencyKey: "g2" });
        assert.equal(
          (yield* workflows.waitFor(still.runId, (run) => run.status === "completed")).result,
          "hello",
        );
        // And fixes it, saying something else, this time as the file's one default export.
        yield* fileSystem.writeFileString(
          at("greet.ts"),
          greet("hi").replace("\nworkflow(", "\nexport default workflow("),
        );
        yield* problem(false);
        const fixed = yield* workflows.start("greet", {}, { idempotencyKey: "g3" });
        assert.equal(
          (yield* workflows.waitFor(fixed.runId, (run) => run.status === "completed")).result,
          "hi",
        );
        // A file taken away takes its workflows with it.
        assert.deepStrictEqual(yield* definitions.remove("greet.ts"), saved);
        const gone = yield* workflows
          .start("greet", {}, { idempotencyKey: "g4" })
          .pipe(Effect.flip);
        assert.equal(gone._tag, "WorkflowNotRegisteredError");
        // With no file left, nothing runs, and the runs that ended can still be read.
        assert.deepStrictEqual(yield* definitions.remove("hold.ts"), saved);
        assert.equal((yield* workflows.get(held.runId)).run.status, "completed");
        assert.includeMembers(
          (yield* workflows.list()).map((run) => run.runId),
          [held.runId, greeted.runId],
        );
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a folder that cannot be listed keeps its workflows and is looked at again, and an engine that cannot start leaves the last one running",
  () =>
    Effect.gen(function* () {
      let refuse = false;
      // What each engine was built to run. One that registers `broken` does not come up.
      const builds: Array<ReadonlyArray<string>> = [];
      // No file events: only the runtime's own retry can pick up what changed.
      const { at, fileSystem, runtime } = yield* setup(
        (real) => ({
          ...real,
          exists: (target) =>
            refuse
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "exists",
                    pathOrDescriptor: target,
                  }),
                )
              : real.exists(target),
          watch: () => Stream.never,
        }),
        (definitions) =>
          definitions.some((definition) => definition.name === "broken")
            ? Layer.effect(Workflows.Workflows, Effect.die(new Error("broken took it down")))
            : Layer.sync(Workflows.Workflows, () => {
                builds.push(definitions.map(engineTag));
                return Workflows.disabled;
              }),
      );

      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const revision = Effect.map(
          Stream.runHead(workflows.watch),
          (snapshot) => Option.getOrThrow(snapshot).definition?.revision ?? 0,
        );
        refuse = true;
        // Written, but the folder could not be listed, so it is not said to run.
        const unlisted = yield* definitions.save("greet.ts", greet("hi"));
        assert.isTrue(unlisted.changed);
        assert.include(unlisted.problems[0]?.message ?? "", "could not be read");
        // What was loaded stays, and greet is not taken in yet.
        assert.deepStrictEqual(builds, [["hold@1"]]);
        const before = yield* revision;
        refuse = false;
        yield* TestClock.adjust("30 seconds");
        yield* workflows.watch.pipe(
          Stream.filter((snapshot) => (snapshot.definition?.revision ?? 0) > before),
          Stream.runHead,
        );
        assert.deepStrictEqual(builds.at(-1), ["greet@1", "hold@1"]);

        // A definition that passes the checks but takes the engine down at start changes nothing.
        yield* fileSystem.writeFileString(
          at("broken.ts"),
          'Exodus.workflow("broken", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);\n',
        );
        const fellBack = yield* definitions.save("greet.ts", greet("hello"));
        assert.isTrue(fellBack.changed);
        assert.include(fellBack.problems[0]?.message ?? "", "did not start");
        assert.deepStrictEqual(builds.slice(1), [
          ["greet@1", "hold@1"],
          ["greet@1", "hold@1"],
        ]);
        assert.include(
          (yield* Stream.runHead(workflows.watch)).pipe(Option.getOrThrow).definition?.problem ??
            "",
          "did not start",
        );
      }).pipe(Effect.provide(runtime), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file that never finishes loading is given up on, and later files still load", () =>
  Effect.gen(function* () {
    const { at, fileSystem } = yield* setup();
    yield* fileSystem.writeFileString(at("stuck.ts"), "await new Promise(() => {});\n");
    yield* fileSystem.writeFileString(at("greet.ts"), greet("hi"));
    const stuck = yield* WorkflowRuntime.loadDefinitions(at("stuck.ts"), 0, 50).pipe(Effect.flip);
    assert.include(String(stuck.cause), "did not finish loading");
    const loaded = yield* WorkflowRuntime.loadDefinitions(at("greet.ts"));
    assert.deepStrictEqual(
      loaded.map((definition) => definition.name),
      ["greet"],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file given up on registers nothing into the file that loads after it", () =>
  Effect.gen(function* () {
    const { at, fileSystem } = yield* setup();
    yield* fileSystem.writeFileString(
      at("slow.ts"),
      'await new Promise((resolve) => { globalThis.exodusTestResume = resolve; });\nExodus.workflow("slow", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);\n',
    );
    // The second file goes on loading until the first one's top level has run to its end.
    yield* fileSystem.writeFileString(
      at("next.ts"),
      `${greet("hi")}globalThis.exodusTestResume();\nawait new Promise((resolve) => setImmediate(resolve));\n`,
    );
    yield* WorkflowRuntime.loadDefinitions(at("slow.ts"), 0, 50).pipe(Effect.flip);
    const loaded = yield* WorkflowRuntime.loadDefinitions(at("next.ts"));
    assert.deepStrictEqual(
      loaded.map((definition) => definition.name),
      ["greet"],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// Vitest's module runner loads a file its own way; only Node keeps a CommonJS file by its path.
it.live("a file without imports or exports loads again after it changes", () =>
  Effect.gen(function* () {
    const { at, fileSystem } = yield* setup();
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* fileSystem.writeFileString(at("greet.ts"), greet("hi"));
    const twice = `
      import * as NodeFS from "node:fs";
      import * as NodeServices from "@effect/platform-node/NodeServices";
      import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
      import { loadDefinitions } from ${JSON.stringify(new URL("../../../src/workflow/run/WorkflowRuntime.ts", import.meta.url).href)};
      const file = process.argv.at(-1);
      const program = Effect.gen(function* () {
        const first = yield* loadDefinitions(file, 1);
        NodeFS.writeFileSync(file, NodeFS.readFileSync(file, "utf8").replace('"hi"', '"hello"'));
        const second = yield* loadDefinitions(file, 2);
        return [first.length, second.length];
      });
      console.log(JSON.stringify(await Effect.runPromise(Effect.provide(program, NodeServices.layer))));
    `;
    const child = yield* spawner.spawn(
      ChildProcess.make(
        process.execPath,
        ["--input-type=module", "--eval", twice, at("greet.ts")],
        { cwd: path.resolve(import.meta.dirname, "../../../src/workflow/run") },
      ),
    );
    const [stdout, stderr] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      ],
      { concurrency: "unbounded" },
    );
    assert.equal(stdout.trim(), "[1,1]", stderr);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a change held back by a run goes in once that run ends, with no further edit", () =>
  Effect.gen(function* () {
    // The folder's changes are told by hand, so the test does not hang on a watcher starting.
    const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
    const { fileSystem, at, runtime } = yield* setup((fileSystem) => ({
      ...fileSystem,
      watch: () => Stream.fromQueue(changed),
    }));
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const held = yield* workflows.start("hold", {}, { idempotencyKey: "h" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");
      const problem = (wanted: boolean) =>
        workflows.watch.pipe(
          Stream.filter((snapshot) => (snapshot.definition?.problem != null) === wanted),
          Stream.runHead,
        );
      yield* fileSystem.writeFileString(at("hold.ts"), greet("hello"));
      yield* Queue.offer(changed, { _tag: "Update", path: at("hold.ts") });
      yield* problem(true);
      yield* workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
      // Nothing is told of the folder now: the held change goes in on its own.
      yield* problem(false);
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.workflows),
        [["greet@1"]],
      );
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "workflows are off until turned on, and a run left waiting when they are turned off goes on once they are on again",
  () =>
    Effect.gen(function* () {
      const { fileSystem, at, directory, made } = yield* setup();
      // Its top level counts the times it was loaded.
      yield* fileSystem.writeFileString(
        at("counted.ts"),
        "globalThis.t3GatedLoads = (globalThis.t3GatedLoads ?? 0) + 1;\nexport default [];\n",
      );
      const loads = () => (globalThis as { t3GatedLoads?: number }).t3GatedLoads ?? 0;
      yield* Effect.gen(function* () {
        const { turn, context } = yield* WorkflowRuntime.gate(made, directory);
        const workflows = Context.get(context, Workflows.Workflows);
        const definitions = Context.get(context, WorkflowRuntime.WorkflowDefinitions);
        const start = workflows.start("hold", {}, { idempotencyKey: "h" });

        assert.equal((yield* Effect.flip(start)).message, Workflows.OFF);
        assert.equal((yield* Effect.flip(workflows.list())).message, Workflows.OFF);
        assert.deepStrictEqual((yield* definitions.read).files, []);
        assert.equal(loads(), 0);

        yield* turn(true);
        assert.equal(loads(), 1);
        const held = yield* start;
        yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");

        yield* turn(false);
        const signal = workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
        assert.equal((yield* Effect.flip(signal)).message, Workflows.OFF);

        yield* turn(true);
        yield* signal;
        const freed = yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
        assert.equal(freed.result, "go on");
      }).pipe(Effect.scoped, Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "stays dormant with zero engine boots when historical runs exist and serves read-only history from WorkflowStore",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "exodus-workflow-dormant-",
      });
      const directory = path.join(home, "workflows");
      yield* fileSystem.makeDirectory(directory);
      const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
      yield* Effect.provide(runMigrations(), database);
      const storeLayer = WorkflowStore.layer.pipe(Layer.provideMerge(database));
      const storeContext = yield* Layer.build(storeLayer);

      yield* Effect.gen(function* () {
        const store = yield* WorkflowStore.WorkflowStore;
        yield* store.runStarted({
          runId: "r-done",
          workflow: "greet",
          version: 1,
          engineTag: "greet@1",
          idempotencyKey: "k-done",
          input: {},
        });
        yield* store.stepStarted("r-done", "say", "step");
        yield* store.stepEnded("r-done", "say", "completed", null, { value: "hi" });
        yield* store.referenceNoted("r-done", "say", {
          kind: "issue",
          key: "i-1",
          address: { key: "1" },
          title: "Seeded issue",
          url: "https://github.com/me/app/issues/1",
          state: "open",
        });
        yield* store.runEnded("r-done", "completed", null, "hi");

        yield* store.runStarted({
          runId: "r-stop",
          workflow: "greet",
          version: 1,
          engineTag: "greet@1",
          idempotencyKey: "k-stop",
          input: {},
        });
        yield* store.runEnded("r-stop", "stopped", "done early", null);

        // A cancelled run with no pending onEnd step is historical and does not wake the engine.
        yield* store.runStarted({
          runId: "r-cancel",
          workflow: "greet",
          version: 1,
          engineTag: "greet@1",
          idempotencyKey: "k-cancel",
          input: {},
        });
        yield* store.runEnded("r-cancel", "cancelled", "never mind", null);

        yield* store.triggerSet("triage/issues", "2026-01-01T00:00:00.000Z", {
          watermarkAt: "2026-01-01T00:00:00.000Z",
          coverageMode: "latest_snapshot",
          gapReason: null,
          coveredFromAt: "2026-01-01T00:00:00.000Z",
          coveredToAt: "2026-01-01T00:00:00.000Z",
          gapFromAt: null,
          gapToAt: null,
          observedCount: 0,
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
      }).pipe(Effect.provideContext(storeContext));

      yield* Effect.provideContext(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql`INSERT INTO workflow_store (key, value_json, updated_at) VALUES ('prefs/mode', '"quiet"', '2026-01-01T00:00:00.000Z')`,
        ),
        storeContext,
      );

      let engineBoots = 0;
      const made = WorkflowRuntime.make(
        Effect.sync(() => () => {
          engineBoots++;
          return Layer.succeed(Workflows.Workflows, Workflows.disabled);
        }),
        directory,
      ).pipe(Effect.provideContext(storeContext));

      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const store = yield* WorkflowStore.WorkflowStore;
        assert.equal(engineBoots, 0);

        const all = yield* workflows.list();
        assert.sameMembers(
          all.map((run) => run.runId),
          ["r-done", "r-stop", "r-cancel"],
        );
        assert.deepStrictEqual(
          (yield* workflows.list({ status: "completed" })).map((run) => run.runId),
          ["r-done"],
        );
        const detail = yield* workflows.get("r-done");
        assert.equal(detail.run.result, "hi");
        assert.equal(detail.steps[0]?.name, "say");
        assert.equal(detail.references[0]?.title, "Seeded issue");
        assert.deepStrictEqual(yield* workflows.stored("prefs/"), [
          { key: "prefs/mode", value: "quiet" },
        ]);
        assert.equal(
          (yield* workflows.triggerCursorCoverage("triage/issues"))[0]?.coverageMode,
          "latest_snapshot",
        );
        assert.equal(
          (yield* workflows.waitFor("r-done", (run) => run.status === "completed")).runId,
          "r-done",
        );

        const snapshot = Option.getOrThrow(yield* Stream.runHead(workflows.watch));
        assert.deepStrictEqual(snapshot.workflows, []);
        assert.equal(snapshot.runs.length, 3);
        const counts = Option.getOrThrow(yield* Stream.runHead(workflows.counts));
        assert.deepStrictEqual(counts, { needsYou: 0, active: 0, total: 3 });

        assert.equal((yield* store.run("r-stop"))?.status, "stopped");
        assert.equal((yield* store.runs(undefined)).length, 3);
        assert.equal((yield* store.runsWhere({ workflow: "greet", keyPrefix: "k-" })).length, 3);
        assert.equal(engineBoots, 0);
      }).pipe(
        Effect.provide(Layer.effectContext(made)),
        Effect.provideContext(storeContext),
        Effect.scoped,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "drops dormancy cleanly when the last definition is removed after an import and keeps active runs alive until settled",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "exodus-workflow-retire-" });
      const directory = path.join(home, "workflows");
      const at = (name: string) => path.join(directory, name);
      yield* fileSystem.makeDirectory(directory);
      yield* fileSystem.writeFileString(at("hold.ts"), hold);
      const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
      yield* Effect.provide(runMigrations(), database);
      const storeLayer = WorkflowStore.layer.pipe(Layer.provideMerge(database));
      const storeContext = yield* Layer.build(storeLayer);
      const store = Context.get(storeContext, WorkflowStore.WorkflowStore);

      let boots = 0;
      let closes = 0;
      const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
      const buildRuntime = (watchQueue?: Queue.Queue<FileSystem.WatchEvent>) =>
        WorkflowRuntime.make(
          Effect.succeed((definitions: ReadonlyArray<WorkflowDefinition>) =>
            Layer.merge(
              WorkflowEngine.layer(
                definitions,
                Layer.succeed(WorkflowStore.WorkflowStore, store),
              ).pipe(
                Layer.provide(Layer.mock(WorkflowAgents)({})),
                Layer.provide(Layer.succeedContext(storeContext)),
                Layer.provide(NodeCrypto.layer),
              ),
              Layer.effectDiscard(
                Effect.acquireRelease(
                  Effect.sync(() => {
                    boots++;
                  }),
                  () =>
                    Effect.sync(() => {
                      closes++;
                    }),
                ),
              ),
            ),
          ),
          directory,
        ).pipe(
          watchQueue === undefined
            ? Effect.map((ctx) => ctx)
            : Effect.provideService(FileSystem.FileSystem, {
                ...fileSystem,
                watch: () => Stream.fromQueue(watchQueue),
              }),
          Effect.provideContext(storeContext),
        );

      const heldRunId = yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        assert.deepStrictEqual((yield* definitions.read).problems, []);
        assert.equal(boots, 1);
        assert.equal(closes, 0);

        const held = yield* workflows.start("hold", {}, { idempotencyKey: "h-active" });
        yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");

        // Removing via API is refused while the active run needs it.
        const refused = yield* definitions.remove("hold.ts");
        assert.isFalse(refused.changed);
        assert.equal(closes, 0);

        // Deleting on disk is held back while the active run executes.
        yield* fileSystem.remove(at("hold.ts"));
        yield* Queue.offer(changed, { _tag: "Remove", path: at("hold.ts") });
        yield* workflows.watch.pipe(
          Stream.filter((snapshot) => snapshot.definition?.problem != null),
          Stream.runHead,
        );
        assert.equal(closes, 0);

        // Once the active run completes, the held removal takes effect and the engine retires.
        yield* workflows.signal({ runId: held.runId, wait: "go" }, "settled", { id: "s-go" });
        const completed = yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
        assert.equal(completed.result, "settled");
        yield* workflows.watch.pipe(
          Stream.filter(
            (snapshot) => snapshot.workflows.length === 0 && snapshot.definition?.problem == null,
          ),
          Stream.runHead,
        );
        assert.equal(boots, 1);
        assert.equal(closes, 1);

        // History remains readable directly from WorkflowStore while dormant (no second boot).
        assert.equal((yield* workflows.get(held.runId)).run.result, "settled");
        assert.equal(boots, 1);
        return held.runId;
      }).pipe(
        Effect.provide(Layer.effectContext(buildRuntime(changed))),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );

      // Restarting with 0 definitions and only the completed historical run never boots the engine.
      const bootsBeforeRestart = boots;
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        assert.equal(boots, bootsBeforeRestart);
        assert.equal((yield* workflows.get(heldRunId)).run.status, "completed");
        assert.equal(boots, bootsBeforeRestart);
      }).pipe(Effect.provide(Layer.effectContext(buildRuntime())), Effect.scoped);

      // An unfinished run present on diskless restart keeps the engine alive until cancelled, then retires.
      yield* store.runStarted({
        runId: "r-orphan",
        workflow: "hold",
        version: 1,
        engineTag: "hold@1",
        idempotencyKey: "k-orphan",
        input: {},
      });
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        assert.equal(boots, bootsBeforeRestart + 1);
        const closesBeforeCancel = closes;
        yield* workflows.cancel("r-orphan", "aborted");
        yield* workflows.watch.pipe(
          Stream.filter(
            (snapshot) =>
              snapshot.runs.some((run) => run.runId === "r-orphan" && run.status === "cancelled") &&
              closes > closesBeforeCancel,
          ),
          Stream.runHead,
        );
        assert.equal(closes, closesBeforeCancel + 1);
        assert.equal((yield* workflows.get("r-orphan")).run.status, "cancelled");
      }).pipe(
        Effect.provide(Layer.effectContext(buildRuntime())),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "structured definitions reject code, preserve pinned versions and resume a decision after reload",
  () =>
    Effect.gen(function* () {
      const { runtime } = yield* setup();
      yield* Effect.gen(function* () {
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const service = yield* Workflows.Workflows;
        const file = "report.2.flow.json";
        const plan = {
          name: "report",
          version: 2,
          botId: null,
          nodes: [
            { id: "first", kind: "read", parameter: "a", inputs: [] },
            { id: "second", kind: "read", parameter: "b", inputs: [] },
            {
              id: "combine",
              kind: "join",
              parameter: " ",
              inputs: [
                { from: "first", when: "always" },
                { from: "second", when: "always" },
              ],
            },
            {
              id: "review",
              kind: "decision",
              parameter: "Keep?",
              inputs: [{ from: "combine", when: "always" }],
            },
            {
              id: "draft",
              kind: "output",
              parameter: "",
              inputs: [
                { from: "combine", when: "always" },
                { from: "review", when: "yes" },
              ],
            },
            {
              id: "discard",
              kind: "output",
              parameter: "",
              inputs: [{ from: "review", when: "no" }],
            },
          ],
        } as const;
        assert.isFalse((yield* definitions.save(file, "throw new Error()")).changed);
        assert.isFalse(
          (yield* definitions.save("hold.2.flow.json", JSON.stringify({ ...plan, name: "hold" })))
            .changed,
        );
        assert.isFalse(
          (yield* definitions.save(
            file,
            JSON.stringify({ ...plan, nodes: [...plan.nodes].reverse() }),
          )).changed,
        );
        assert.isFalse(
          (yield* definitions.save(file, JSON.stringify({ ...plan, source: "evil" }))).changed,
        );
        assert.deepStrictEqual(yield* definitions.save(file, JSON.stringify(plan)), {
          changed: true,
          problems: [],
        });
        assert.isFalse((yield* definitions.save(file, JSON.stringify(plan))).changed);
        const start = service.start(
          "report",
          { a: "one", b: "two" },
          { version: 2, idempotencyKey: "report-key" },
        );
        const { runId } = yield* start;
        yield* service.waitFor(runId, (r) => r.status === "waiting");
        assert.isTrue(
          (yield* definitions.save("report.3.flow.json", JSON.stringify({ ...plan, version: 3 })))
            .changed,
        );
        assert.equal((yield* start).runId, runId);
        assert.deepStrictEqual((yield* service.get(runId)).plan, plan);
        yield* service.answer(runId, "review", { choice: "yes" });
        const end = yield* service.waitFor(runId, (r) => r.status === "completed");
        assert.deepStrictEqual(end.result, { draft: "one two" });
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("removing the last definition retires its schedule before entering dormant mode", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime, database } = yield* setup();
    yield* fileSystem.remove(at("hold.ts"));
    yield* fileSystem.writeFileString(
      at("scheduled.ts"),
      `
      Exodus.workflow("scheduled", { version: 1, payload: Exodus.Tick,
        triggers: [Exodus.every("1 hour")] }, () => Effect.void);
    `,
    );
    yield* Effect.gen(function* () {
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const sql = yield* SqlClient.SqlClient;
      const before = yield* sql`SELECT 1 FROM exodus_observation_subscriptions
        WHERE source_kind = 'schedule' AND next_due_at IS NOT NULL`;
      assert.equal(before.length, 1);
      const removed = yield* definitions.remove("scheduled.ts");
      assert.isTrue(removed.changed);
      assert.deepStrictEqual(
        yield* sql`SELECT 1 FROM exodus_observation_subscriptions
        WHERE source_kind = 'schedule' AND next_due_at IS NOT NULL`,
        [],
      );
    }).pipe(Effect.provide(runtime.pipe(Layer.provideMerge(database))));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "registers an approved plan once, without starting it; rejects stale bases and changed versions",
  () =>
    Effect.gen(function* () {
      const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
      const { runtime, fileSystem, at } = yield* setup((fs) => ({
        ...fs,
        watch: () => Stream.fromQueue(changed),
      }));
      yield* Effect.gen(function* () {
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const workflows = yield* Workflows.Workflows;
        const plan = {
          name: "reviewed",
          version: 1,
          botId: null,
          nodes: [{ id: "result", kind: "output", parameter: "", inputs: [] }],
        } as const;
        const first = yield* definitions.registerPlan(plan, null);
        assert.deepStrictEqual(first, {
          workflow: "reviewed",
          version: 1,
          planDigest: canonicalJsonDigest(plan),
          registered: true,
          changed: true,
          problems: [],
        });
        const file = "reviewed.1.flow.json";
        assert.isTrue(yield* fileSystem.exists(at(file)));
        const firstFile = (yield* definitions.read).files.find((entry) => entry.name === file);
        assert.equal(firstFile?.loadedPlanDigest, first.planDigest);
        assert.equal(
          (yield* definitions.read).files.find((entry) => entry.name === "hold.ts")
            ?.loadedPlanDigest,
          undefined,
        );
        const original = yield* fileSystem.readFileString(at(file));
        // Keep the watcher quiet: disk bytes may differ from the actually loaded plan.
        yield* fileSystem.writeFileString(at(file), original.replace('"result"', '"changed"'));
        const mismatched = (yield* definitions.read).files.find((entry) => entry.name === file);
        assert.deepStrictEqual(mismatched?.workflows, ["reviewed@1"]);
        assert.equal(mismatched?.loadedPlanDigest, undefined);
        yield* fileSystem.writeFileString(at(file), "{not a plan}");
        assert.equal(
          (yield* definitions.read).files.find((entry) => entry.name === file)?.loadedPlanDigest,
          undefined,
        );
        yield* fileSystem.writeFileString(at(file), original);
        assert.equal(
          (yield* definitions.read).files.find((entry) => entry.name === file)?.loadedPlanDigest,
          first.planDigest,
        );
        assert.deepStrictEqual(yield* workflows.list(), []);
        assert.deepStrictEqual(yield* definitions.registerPlan(plan, null), {
          ...first,
          changed: false,
        });
        const different = {
          ...plan,
          nodes: [{ ...plan.nodes[0], parameter: "not the reviewed content" }],
        } as const;
        assert.isFalse((yield* definitions.registerPlan(different, null)).registered);
        const next = { ...plan, version: 2 };
        const base = { version: 1, digest: first.planDigest };
        assert.isTrue((yield* definitions.registerPlan(next, base)).registered);
        assert.isFalse((yield* definitions.registerPlan({ ...plan, version: 3 }, base)).registered);
        assert.isFalse(yield* fileSystem.exists(at("reviewed.3.flow.json")));
        assert.deepStrictEqual(yield* workflows.list(), []);
      }).pipe(Effect.provide(runtime), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
