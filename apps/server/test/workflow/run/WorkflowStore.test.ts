import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import * as MilestoneHub from "../../../src/workflow/observation/MilestoneHub.ts";
import * as DueHint from "../../../src/platform/clock/DueHint.ts";
import { WorkflowWaitDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import { readFromStore } from "../../../src/workflow/run/Workflows.ts";

const withStore = <A, E>(
  use: Effect.Effect<
    A,
    E,
    WorkflowStore.WorkflowStore | MilestoneHub.MilestoneHub | SqlClient.SqlClient
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-workflow-store-" });
    const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
    const migrated = Layer.effectDiscard(runMigrations());
    return yield* Effect.provide(
      use,
      WorkflowStore.layer.pipe(
        Layer.provideMerge(Layer.merge(migrated, MilestoneHub.layer)),
        Layer.provideMerge(database),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("detail observes current step records without changing the run lifecycle clock", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      const read = readFromStore(store).get;
      yield* store.runStarted({
        runId: "detail",
        workflow: "test",
        version: 1,
        engineTag: "test@1",
        idempotencyKey: "detail",
        input: {},
      });
      const began = yield* read("detail");
      assert.equal(began.observedAt, began.run.startedAt);
      yield* TestClock.adjust("1 second");
      yield* store.stepStarted("detail", "read", "step");
      const underWay = yield* read("detail");
      assert.equal(underWay.run.updatedAt, began.run.updatedAt);
      assert.equal(underWay.observedAt, underWay.steps[0]?.startedAt);

      yield* TestClock.adjust("1 second");
      yield* store.runEnded("detail", "cancelled", null, null);
      const cancelled = yield* read("detail");
      assert.equal(cancelled.run.status, "cancelled");
      assert.equal(cancelled.steps[0]?.status, "running");
      yield* TestClock.adjust("1 second");
      yield* store.stepsCancelled("detail", "onEnd");
      // Cleanup can appear after the run ended, and is itself an ordinary recorded step.
      yield* store.stepStarted("detail", "onEnd", "step");
      const cleaning = yield* read("detail");
      assert.equal(cleaning.run.updatedAt, cancelled.run.updatedAt);
      assert.equal(cleaning.run.endedAt, cancelled.run.endedAt);
      assert.deepStrictEqual(
        cleaning.steps.map(({ name, status }) => [name, status]),
        [
          ["read", "failed"],
          ["onEnd", "running"],
        ],
      );
      yield* TestClock.adjust("1 second");
      yield* store.stepEnded("detail", "onEnd", "completed", null);
      const clean = yield* read("detail");
      assert.equal(clean.run.updatedAt, cancelled.run.updatedAt);
      assert.equal(clean.observedAt, clean.steps[1]?.endedAt);
      assert.equal(clean.steps[1]?.status, "completed");
    }),
  ),
);

it.effect(
  "a rejected result write leaves the step running until journal replay can finish it",
  () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* WorkflowStore.WorkflowStore;
        const sql = yield* SqlClient.SqlClient;
        yield* store.runStarted({
          runId: "retry",
          workflow: "test",
          version: 1,
          engineTag: "test@1",
          idempotencyKey: "retry",
          input: {},
        });
        yield* store.stepStarted("retry", "read", "step");
        yield* sql`CREATE TRIGGER reject_result BEFORE UPDATE OF result_json ON workflow_steps
        WHEN NEW.result_json IS NOT NULL BEGIN SELECT RAISE(ABORT, 'rejected result'); END`;
        const finish = store.stepEnded("retry", "read", "completed", null, { value: 42 });
        assert.equal((yield* Effect.exit(finish))._tag, "Failure");
        assert.include((yield* store.steps("retry"))[0], {
          status: "running",
          result_json: null,
          ended_at: null,
        });
        yield* sql`DROP TRIGGER reject_result`;
        yield* finish;
        const [completed] = yield* store.steps("retry");
        assert.isDefined(completed);
        assert.include(completed, { status: "completed", result_json: "42" });
        yield* TestClock.adjust("1 second");
        yield* finish;
        assert.deepStrictEqual(yield* store.steps("retry"), [completed]);
      }),
    ),
);

it.effect("a run still waits while one of the things it started side by side is out", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      yield* store.runStarted({
        runId: "r1",
        workflow: "duo",
        version: 1,
        engineTag: "duo@1",
        idempotencyKey: "k",
        input: {},
      });
      // Started again under its key: nothing changed, so nobody is told.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const told = yield* PubSub.subscribe(store.changes);
          yield* store.runStarted({
            runId: "r1",
            workflow: "duo",
            version: 1,
            engineTag: "duo@1",
            idempotencyKey: "k",
            input: {},
          });
          assert.equal(yield* PubSub.remaining(told), 0);
        }),
      );
      const now = Effect.map(store.run("r1"), (run) => [run?.status, run?.detail]);
      yield* store.stepStarted("r1", "left", "agent");
      yield* store.stepStarted("r1", "right", "agent");
      yield* store.stepStarted("r1", "approve", "ask");
      yield* store.runStatus("r1", "waiting", "agent left");

      yield* store.stepEnded("r1", "left", "completed", null);
      yield* store.runResumed("r1");
      assert.deepStrictEqual(yield* now, ["waiting", "agent right"]);

      yield* store.stepEnded("r1", "right", "completed", null);
      yield* store.runResumed("r1");
      assert.deepStrictEqual(yield* now, ["waiting", "approve"]);

      yield* store.stepEnded("r1", "approve", "completed", null);
      yield* store.runResumed("r1");
      assert.deepStrictEqual(yield* now, ["running", null]);

      // One of them failed and paused the run: the others ending do not take that back.
      yield* store.stepStarted("r1", "again", "agent");
      yield* store.stepStarted("r1", "beside", "agent");
      yield* store.stepStarted("r1", "later", "wait");
      yield* store.runPaused("r1", "again gave up", true);
      yield* store.stepEnded("r1", "beside", "completed", null);
      yield* store.runResumed("r1");
      yield* store.runStatus("r1", "waiting", "later");
      const paused = yield* store.run("r1");
      assert.deepStrictEqual(
        [paused?.status, paused?.detail, Number(paused?.pauses), Number(paused?.held)],
        ["paused", "again gave up", 1, 1],
      );
      // The sweep's resume is for the pause it read, not for one that came after it.
      const expected = { status: "paused", pauses: 1, updatedAt: paused!.updated_at } as const;
      assert.isDefined(yield* store.runBeginResume("r1", { ...expected, allowHeld: true }));
      yield* store.runPaused("r1", "gave up again");
      assert.isUndefined(yield* store.runBeginResume("r1", { ...expected, allowHeld: false }));
      assert.equal((yield* store.run("r1"))?.status, "paused");
    }),
  ),
);

it.effect("invalidates the collector after a run becomes eligible for wait polling", () => {
  const hint = DueHint.make();
  return withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      const runId = "pollable";
      yield* store.runStarted({
        runId,
        workflow: "poll",
        version: 1,
        engineTag: "poll@1",
        idempotencyKey: "pollable",
        input: {},
      });
      // Model the collector seeing the running row after waitOpened but before runStatus.
      yield* hint.record(yield* hint.version, Infinity, 0);
      assert.isTrue(yield* hint.isIdle(0));
      yield* store.runStatus(runId, "waiting", "remote PR");
      assert.equal((yield* store.run(runId))?.status, "waiting");
      assert.isFalse(yield* hint.isIdle(0));

      yield* store.runStatus(runId, "running", null);
      yield* store.stepStarted(runId, "remote PR", "wait");
      yield* hint.record(yield* hint.version, Infinity, 0);
      yield* store.runResumed(runId);
      assert.equal((yield* store.run(runId))?.status, "waiting");
      assert.isFalse(yield* hint.isIdle(0));
    }),
  ).pipe(Effect.provideService(WorkflowWaitDueHint, hint));
});

it.effect("a key is taken by the first run started under it, whatever its version", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      for (const version of [1, 2]) {
        yield* store.runStarted({
          runId: `r${version}`,
          workflow: "fix",
          version,
          engineTag: `fix@${version}`,
          idempotencyKey: "k",
          input: {},
        });
      }
      assert.isUndefined(yield* store.run("r2"));
      assert.equal((yield* store.runByKey("fix", "k"))?.run_id, "r1");
    }),
  ),
);

it.effect("keeps each thing a run touched once, with what the latest touch knew", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      const issue = { kind: "issue", key: "i1", address: { scope: "me/app", key: "1" } };
      yield* store.referenceNoted("r1", null, {
        ...issue,
        title: "Crash",
        url: "https://x/1",
        state: "open",
      });
      yield* store.referenceNoted("r1", "triage", { ...issue, title: "" });
      // A kind the engine has never heard of comes back as it went in.
      const machine = { kind: "machine", key: "m1", address: { id: [1, 2] }, title: "box" };
      yield* store.referenceNoted("r1", "make", machine);
      yield* store.referenceNoted("r1", "fix", {
        ...issue,
        title: "Crash at noon",
        state: "closed",
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const told = yield* PubSub.subscribe(store.changes);
          // Seen again by a step that already touched it, with nothing new: nobody is told.
          yield* store.referenceNoted("r1", "triage", { ...issue, title: "" });
          assert.equal(yield* PubSub.remaining(told), 0);
        }),
      );
      assert.deepStrictEqual(yield* store.references("r1"), [
        {
          ...issue,
          title: "Crash at noon",
          url: "https://x/1",
          state: "closed",
          steps: ["triage", "fix"],
          origin: "trigger",
        },
        { ...machine, url: null, state: null, steps: ["make"], origin: "step" },
      ]);
      assert.deepStrictEqual(yield* store.references("r2"), []);
    }),
  ),
);

it.effect("counts what waits on a person, and finds the run's latest agent thread", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      const start = (runId: string) =>
        store.runStarted({
          runId,
          workflow: "fix",
          version: 1,
          engineTag: "fix@1",
          idempotencyKey: runId,
          input: {},
        });
      assert.deepStrictEqual(yield* store.counts, { needsYou: 0, active: 0, total: 0 });
      yield* Effect.forEach(["r1", "r2", "r3"], start);
      yield* store.runPaused("r1", "the build failed");
      assert.isTrue(yield* store.runEnded("r3", "completed", null, null));
      // A second ending, such as a cancel that lost the race, is not recorded and says so.
      assert.isFalse(yield* store.runEnded("r3", "cancelled", "late", null));
      assert.equal((yield* store.run("r3"))?.status, "completed");
      // Every run still going, with no list limit: the guard on dropping a version reads this.
      assert.equal((yield* store.unfinished).length, 2);
      yield* store.waitOpened({
        runId: "r2",
        name: "merge",
        workflow: "fix",
        key: undefined,
        token: "t",
        schemaJson: "{}",
        requestJson: '{"title":"Merge?"}',
        watchJson: null,
        deadline: null,
      });
      // A paused run and an open question each wait on someone; a plain wait does not.
      yield* store.waitOpened({
        runId: "r2",
        name: "ci",
        workflow: "fix",
        key: undefined,
        token: "u",
        schemaJson: "{}",
        requestJson: null,
        watchJson: null,
        deadline: null,
      });
      assert.deepStrictEqual(yield* store.counts, { needsYou: 2, active: 2, total: 3 });

      assert.isNull(yield* store.latestThread("r2"));
      yield* store.stepStarted("r2", "write", "agent");
      yield* store.stepThread("r2", "write", "thread-1", null, "turn-1");
      yield* store.stepStarted("r2", "review", "agent");
      yield* store.stepThread("r2", "review", "thread-2", "env-b", "turn-2");
      assert.deepStrictEqual(yield* store.latestThread("r2"), {
        threadId: "thread-2",
        environmentId: "env-b",
      });
    }),
  ),
);

it.effect("one buffered signal goes to one wait, and a claimed wait keeps what woke it", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      const open = (runId: string) =>
        Effect.andThen(
          store.runStarted({
            runId,
            workflow: "gate",
            version: 1,
            engineTag: "gate@1",
            idempotencyKey: runId,
            input: {},
          }),
          store.waitOpened({
            runId,
            name: "go",
            workflow: "gate",
            key: "ready",
            token: `token-${runId}`,
            schemaJson: "{}",
            requestJson: null,
            watchJson: null,
            deadline: null,
          }),
        );
      yield* open("r1");
      yield* open("r2");
      // The parts of an address are kept apart: this one is for another workflow's other key.
      yield* store.mailPut({
        signalId: "other",
        address: { workflow: "gate:ready", channel: "x" },
        valueJson: "1",
        expiresAt: "2999-01-01T00:00:00.000Z",
      });
      assert.deepEqual(yield* store.mailBatch({ workflow: "gate", channel: "ready:x" }), []);

      yield* store.mailPut({
        signalId: "s1",
        address: { workflow: "gate", channel: "ready" },
        valueJson: '"yes"',
        expiresAt: "2999-01-01T00:00:00.000Z",
      });
      const woke = { expired: false, value: "yes" };
      assert.equal(yield* store.mailDeliver("s1", "r1", "go", woke), "delivered");
      // The second wait finds the signal gone and stays open for the next one.
      assert.equal(yield* store.mailDeliver("s1", "r2", "go", woke), "gone");
      assert.isDefined(yield* store.waitAt({ runId: "r2", wait: "go" }));
      assert.isTrue(yield* store.signalSeen("s1"));
      // Nor can the id, sent again straight to that wait, claim it: one id wakes one wait.
      assert.isFalse(
        yield* store.waitSignalled("r2", "go", woke, {
          id: "s1",
          expiresAt: "2999-01-01T00:00:00.000Z",
        }),
      );
      assert.isDefined(yield* store.waitAt({ runId: "r2", wait: "go" }));
      // And a kept copy of an id that already woke a wait straight wakes none: the two sends of a
      // retry that overlapped, one buffered and one delivered.
      yield* store.mailPut({
        signalId: "s1",
        address: { workflow: "gate", channel: "ready" },
        valueJson: '"yes"',
        expiresAt: "2999-01-01T00:00:00.000Z",
      });
      assert.equal(yield* store.mailDeliver("s1", "r2", "go", woke), "gone");
      assert.isDefined(yield* store.waitAt({ runId: "r2", wait: "go" }));
      // It is dropped, so a wait looking through its mail is not handed it again.
      assert.deepEqual(yield* store.mailBatch({ workflow: "gate", channel: "ready" }), []);
      // A wait that is already claimed takes no second wake.
      assert.equal(yield* store.mailDeliver("other", "r1", "go", woke), "claimed");

      // Its wake is redone once the claim has gone unanswered for a while.
      assert.deepStrictEqual(yield* store.waitsToWake, []);
      yield* TestClock.adjust("1 minute");
      const again = yield* store.waitsToWake;
      assert.deepStrictEqual(
        again.map((wait) => [wait.run_id, wait.woke_json]),
        [["r1", JSON.stringify(woke)]],
      );

      // An id is remembered as long as its signal could have been kept, so a sender's retry
      // within a long time to live is still the same signal.
      yield* open("r3");
      yield* store.mailPut({
        signalId: "long",
        address: { runId: "r3", wait: "go" },
        valueJson: '"yes"',
        expiresAt: "1970-01-31T00:00:00.000Z",
      });
      assert.equal(yield* store.mailDeliver("long", "r3", "go", woke), "delivered");
      const direct = { id: "direct", expiresAt: "1970-01-31T00:00:00.000Z" };
      assert.isTrue(yield* store.waitSignalled("r2", "go", woke, direct));
      yield* TestClock.adjust("10 days");
      yield* store.mailExpire;
      assert.isTrue(yield* store.signalSeen("long"));
      assert.isTrue(yield* store.signalSeen("direct"));

      yield* open("r4");
      const address = { runId: "r4", wait: "go" };
      yield* store.mailPut({
        signalId: "expiring",
        address,
        valueJson: '"yes"',
        expiresAt: "1970-01-11T00:01:01.000Z",
      });
      const [old] = yield* store.mailBatch(address);
      if (!old) return yield* Effect.die("Expected a live buffered signal");
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* store.mailBatch(address), []);
      yield* store.mailPut({
        signalId: "next",
        address,
        valueJson: '"first"',
        expiresAt: "1970-01-11T00:02:00.000Z",
      });
      // Reusing an expired ID joins the tail and is never ordered by garbage collection.
      yield* store.mailPut({
        signalId: old.signalId,
        address,
        valueJson: '"replacement"',
        expiresAt: "1970-01-11T00:02:00.000Z",
      });
      assert.equal(yield* store.mailDeliver(old.signalId, "r4", "go", woke, old.expiresAt), "gone");
      yield* store.mailDelete(old.signalId, old.expiresAt);
      assert.isDefined(yield* store.waitAt(address));
      assert.isFalse(yield* store.signalSeen(old.signalId));
      assert.deepEqual(
        (yield* store.mailBatch(address)).map((row) => row.valueJson),
        ['"first"', '"replacement"'],
      );
    }),
  ),
);

it.effect("tells the milestone hub of each run and question transition once", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      const hub = yield* MilestoneHub.MilestoneHub;
      const start = {
        runId: "r1",
        workflow: "review",
        version: 1,
        engineTag: "review@1",
        idempotencyKey: "k",
        input: {},
      };
      const ask = (name: string, request: Schema.Json) =>
        store.waitOpened({
          runId: "r1",
          name,
          workflow: "review",
          key: undefined,
          token: `token-${name}`,
          schemaJson: "{}",
          requestJson: WorkflowStore.jsonText(request),
          watchJson: null,
          deadline: null,
        });
      yield* store.runStarted(start);
      yield* store.runStarted(start);
      yield* ask("approve", { title: "Ship it?" });
      yield* ask("approve", { title: "Ship it?" });
      // A wait nobody is asked is no question.
      yield* store.waitOpened({
        runId: "r1",
        name: "checks",
        workflow: "review",
        key: undefined,
        token: "token-checks",
        schemaJson: "{}",
        requestJson: null,
        watchJson: null,
        deadline: null,
      });
      yield* store.waitSignalled("r1", "approve", { expired: false, value: true });
      yield* store.waitSignalled("r1", "approve", { expired: false, value: false });
      yield* store.waitSignalled("r1", "checks", { expired: false, value: null });
      yield* ask("later", {});
      yield* store.waitSignalled("r1", "later", { expired: true, value: null });
      yield* ask("last", { title: "Anything else?" });
      yield* store.runPaused("r1", "agent failed");
      yield* store.runPaused("r1", "agent failed again");
      const paused = yield* store.run("r1");
      const expected = {
        status: "paused",
        pauses: 1,
        updatedAt: paused!.updated_at,
        allowHeld: true,
      } as const;
      assert.isDefined(yield* store.runBeginResume("r1", expected));
      assert.isUndefined(yield* store.runBeginResume("r1", expected));
      // A run another run invoked is muted unless asked for, as a subagent's thread is.
      yield* store.runStarted({
        ...start,
        runId: "r2",
        idempotencyKey: "child",
        parent: { runId: "r1", wait: "child" },
      });
      yield* store.runEnded("r1", "cancelled", "stopped by a person", null);
      yield* store.runEnded("r1", "completed", null, null);

      assert.notInclude(
        (yield* hub.recent()).events.map((event) => event.workflowRunId),
        "r2",
      );
      const { events } = yield* hub.recent({ filter: { includeSubagentChildren: true } });
      assert.deepStrictEqual(
        events.map((event): unknown => {
          const { id: _id, occurredAt: _at, ...rest } = event;
          return rest;
        }),
        [
          { type: "workflow.run_started" },
          { type: "workflow.needs_input", step: "approve", question: "Ship it?" },
          { type: "workflow.input_resolved", step: "approve", resolution: "answered" },
          { type: "workflow.needs_input", step: "later", question: "later" },
          { type: "workflow.input_resolved", step: "later", resolution: "expired" },
          { type: "workflow.needs_input", step: "last", question: "Anything else?" },
          { type: "workflow.run_paused", reason: "agent failed" },
          { type: "workflow.run_resumed" },
          {
            type: "workflow.run_started",
            isSubagentChild: true,
            workflowRunId: "r2",
            runTitle: "review child",
            parentWorkflowRunId: "r1",
          },
          { type: "workflow.input_resolved", step: "last", resolution: "cancelled" },
          { type: "workflow.run_ended", outcome: "cancelled", detail: "stopped by a person" },
        ].map((news) => ({
          projectId: null,
          threadId: null,
          parentThreadId: null,
          actor: { type: "system" },
          isSubagentChild: false,
          workflowRunId: "r1",
          workflow: "review",
          runTitle: "review k",
          parentWorkflowRunId: null,
          ...news,
        })),
      );
    }),
  ),
);

it.effect("persists and queries trigger cursor coverage states and stored prefix entries", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      // Legacy plain timestamp entries remain readable as latest_snapshot coverage.
      yield* store.triggerSet("legacy/t1", "2026-01-01T00:00:00.000Z");
      assert.equal((yield* store.triggerCursor("legacy/t1"))?.at, "2026-01-01T00:00:00.000Z");
      assert.deepStrictEqual(yield* store.triggerCursorCoverage("legacy/t1"), [
        {
          triggerId: "legacy/t1",
          watermarkAt: "2026-01-01T00:00:00.000Z",
          coverageMode: "latest_snapshot",
          gapReason: null,
          coveredFromAt: "2026-01-01T00:00:00.000Z",
          coveredToAt: "2026-01-01T00:00:00.000Z",
          gapFromAt: null,
          gapToAt: null,
          observedCount: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ]);

      yield* store.triggerSet("triage/issues", "2026-01-02T01:00:00.000Z", {
        watermarkAt: "2026-01-02T01:00:00.000Z",
        coverageMode: "history_gap",
        gapReason: "poll_page_saturated",
        coveredFromAt: "2026-01-02T00:30:00.000Z",
        coveredToAt: "2026-01-02T01:00:00.000Z",
        gapFromAt: "2026-01-02T00:00:00.000Z",
        gapToAt: "2026-01-02T00:30:00.000Z",
        observedCount: 100,
        updatedAt: "2026-01-02T01:00:05.000Z",
      });
      assert.equal((yield* store.triggerCursor("triage/issues"))?.at, "2026-01-02T01:00:00.000Z");
      assert.deepStrictEqual(yield* store.triggerCursorCoverage("triage/issues"), [
        {
          triggerId: "triage/issues",
          watermarkAt: "2026-01-02T01:00:00.000Z",
          coverageMode: "history_gap",
          gapReason: "poll_page_saturated",
          coveredFromAt: "2026-01-02T00:30:00.000Z",
          coveredToAt: "2026-01-02T01:00:00.000Z",
          gapFromAt: "2026-01-02T00:00:00.000Z",
          gapToAt: "2026-01-02T00:30:00.000Z",
          observedCount: 100,
          updatedAt: "2026-01-02T01:00:05.000Z",
        },
      ]);

      yield* store.triggersKeep(["triage/issues"]);
      assert.deepStrictEqual(
        (yield* store.triggerCursorCoverage(undefined)).map((entry) => entry.triggerId),
        ["triage/issues"],
      );
      assert.deepStrictEqual(yield* store.stored(""), []);
    }),
  ),
);

it.effect(
  "held resume lifecycle unlocks before engine wake, restores held on abort or reconcile, and protects new pauses",
  () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* WorkflowStore.WorkflowStore;
        const sql = yield* SqlClient.SqlClient;
        const heldMarks = sql<{ readonly count: number | bigint }>`
          SELECT count FROM workflow_marks WHERE run_id = 'r-held' AND name = 'workflow/resume/held'
        `;
        yield* store.runStarted({
          runId: "r-held",
          workflow: "fix",
          version: 1,
          engineTag: "fix@1",
          idempotencyKey: "k-held",
          input: {},
        });
        yield* store.runPaused("r-held", "agent gave up", true);
        const paused1 = yield* store.run("r-held");
        assert.deepStrictEqual(
          [paused1?.status, Number(paused1?.pauses), Number(paused1?.held)],
          ["paused", 1, 1],
        );

        // Sweep auto-resume cannot unlock a held run.
        assert.isUndefined(
          yield* store.runBeginResume("r-held", {
            status: "paused",
            pauses: 1,
            updatedAt: paused1!.updated_at,
            allowHeld: false,
          }),
        );

        // Explicit resume unlocks held=0 atomically with a durable held-resume mark.
        const begun1 = yield* store.runBeginResume("r-held", {
          status: "paused",
          pauses: 1,
          updatedAt: paused1!.updated_at,
          allowHeld: true,
        });
        assert.isDefined(begun1);
        assert.equal(begun1!.wasHeld, true);
        assert.equal(begun1!.heldToken, 1);
        const unlocked = yield* store.run("r-held");
        assert.deepStrictEqual([unlocked?.status, Number(unlocked?.held)], ["running", 0]);
        assert.deepStrictEqual(
          (yield* heldMarks).map((row) => Number(row.count)),
          [1],
        );

        // An in-process resume failure restores the exact prior paused/held state and clears the mark.
        yield* store.runAbortResume("r-held", begun1!);
        const restored = yield* store.run("r-held");
        assert.deepStrictEqual(
          [
            restored?.status,
            restored?.detail,
            Number(restored?.pauses),
            Number(restored?.held),
            restored?.updated_at,
          ],
          ["paused", "agent gave up", 1, 1, paused1!.updated_at],
        );
        assert.deepStrictEqual(yield* heldMarks, []);

        // A crash between runBeginResume and engine.resume leaves the mark so reconcile restores held=1.
        const begun2 = yield* store.runBeginResume("r-held", {
          status: "paused",
          pauses: 1,
          updatedAt: paused1!.updated_at,
          allowHeld: true,
        });
        assert.isDefined(begun2);
        assert.equal(Number((yield* store.run("r-held"))?.held), 0);
        yield* store.runPaused("r-held", "reconciled after crash");
        const paused2 = yield* store.run("r-held");
        assert.deepStrictEqual(
          [paused2?.status, Number(paused2?.pauses), Number(paused2?.held)],
          ["paused", 2, 1],
        );
        assert.deepStrictEqual(yield* heldMarks, []);

        // Forward progress clears the mark, and stale cleanup/abort/resume cannot disturb a new pause.
        const begun3 = yield* store.runBeginResume("r-held", {
          status: "paused",
          pauses: 2,
          updatedAt: paused2!.updated_at,
          allowHeld: true,
        });
        assert.isDefined(begun3);
        yield* store.stepStarted("r-held", "write", "agent");
        assert.deepStrictEqual(yield* heldMarks, []);
        yield* store.runPaused("r-held", "agent gave up again", true);
        yield* store.runFinishResume("r-held", begun3!.heldToken!);
        yield* store.runAbortResume("r-held", begun3!);
        assert.isUndefined(
          yield* store.runBeginResume("r-held", {
            status: "paused",
            pauses: 2,
            updatedAt: paused2!.updated_at,
            allowHeld: true,
          }),
        );
        const paused3 = yield* store.run("r-held");
        assert.deepStrictEqual(
          [paused3?.status, paused3?.detail, Number(paused3?.pauses), Number(paused3?.held)],
          ["paused", "agent gave up again", 3, 1],
        );
      }),
    ),
);

it.effect("attributes only the current step receipt's local started Run and active attempt", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      const sql = yield* SqlClient.SqlClient;
      yield* store.runStarted({
        runId: "models",
        workflow: "test",
        version: 1,
        engineTag: "test@1",
        idempotencyKey: "models",
        input: {},
      });
      for (const name of ["local", "remote", "wrong-thread", "queued", "missing", "second"]) {
        yield* store.stepStarted("models", name, "agent");
      }
      const [first] = yield* store.steps("models");
      const at = first!.started_at;
      // These are the persisted projections the detail query joins, not preferences.
      const insertRun = Effect.fnUntraced(function* (
        id: string,
        thread: string,
        model: string,
        ordinal: number,
        requestedAt = at,
        started = true,
      ) {
        yield* sql`
          INSERT INTO exodus_runs (
            run_id, thread_id, ordinal, provider, status, requested_at, payload_json
          ) VALUES (${id}, ${thread}, ${ordinal}, 'pi', ${started ? "running" : "queued"}, ${requestedAt},
            json_object('id', ${id}, 'threadId', ${thread}, 'startedAt', ${started ? requestedAt : null},
              'activeAttemptId', ${id + ":latest"},
              'modelSelection', json_object('instanceId', 'pi', 'model', ${model})))
        `;
      });
      yield* insertRun("run-a", "worker-a", "anthropic/frozen-a", 1);
      yield* insertRun("later-run", "worker-a", "google/unrelated-later", 2);
      yield* insertRun("run-b", "worker-b", "google/frozen-b", 1);
      yield* insertRun("queued-run", "worker-b", "openai/not-started", 2, at, false);
      const insertAttempt = Effect.fnUntraced(function* (
        suffix: string,
        model: string | null,
        ordinal: number,
      ) {
        const attempt = "run-a:" + suffix;
        yield* sql`
          INSERT INTO exodus_run_attempts (attempt_id, thread_id, payload_json)
          VALUES (${attempt}, 'worker-a', json_object('id', ${attempt}, 'runId', 'run-a',
            'attemptOrdinal', ${ordinal}, 'rootNodeId', ${attempt}, 'providerThreadId', 'pt-a',
            'providerTurnId', ${attempt + ":turn"}, 'status', 'completed'))
        `;
        yield* sql`
          INSERT INTO exodus_runtime_turns (provider_turn_id, thread_id, payload_json)
          VALUES (${attempt + ":turn"}, 'worker-a', json_object('id', ${attempt + ":turn"},
            'providerThreadId', 'pt-a', 'nodeId', ${attempt}, 'runAttemptId', ${attempt}, 'ordinal', ${ordinal},
            'status', 'completed', 'model', ${model}))
        `;
      });
      yield* insertAttempt("old", "openai/previous-attempt", 1);
      yield* insertAttempt("latest", "anthropic/reported-a", 2);
      yield* store.stepThread("models", "local", "worker-a", null, "run-a");
      yield* store.stepThread("models", "remote", "worker-a", "other-host", "run-a");
      yield* store.stepThread("models", "wrong-thread", "worker-b", null, "run-a");
      yield* store.stepThread("models", "queued", "worker-b", null, "queued-run");
      yield* store.stepThread("models", "second", "worker-b", null, "run-b");
      const models = Effect.map(store.steps("models", true), (steps) =>
        steps.flatMap((step) =>
          step.modelEvidence === undefined ? [] : [[step.name, step.modelEvidence] as const],
        ),
      );
      assert.deepStrictEqual(Object.fromEntries(yield* models), {
        local: {
          providerInstanceId: "pi",
          model: "anthropic/frozen-a",
          runId: "run-a",
          executedModel: "anthropic/reported-a",
        },
        second: { providerInstanceId: "pi", model: "google/frozen-b", runId: "run-b" },
      });
      assert.isTrue(
        (yield* store.steps("models")).every((step) => step.modelEvidence === undefined),
      );
      yield* sql`UPDATE exodus_runtime_turns SET payload_json = json_remove(payload_json, '$.model')
        WHERE provider_turn_id = 'run-a:latest:turn'`;
      // The earlier attempt must not become a fallback "executed" model.
      assert.deepStrictEqual(Object.fromEntries(yield* models).local, {
        providerInstanceId: "pi",
        model: "anthropic/frozen-a",
        runId: "run-a",
      });
      yield* store.stepEnded("models", "local", "failed", null);
      yield* TestClock.adjust("1 second");
      yield* store.stepStarted("models", "local", "agent");
      // During re-admission the old turn is still linked for cancellation;
      // it is not proof of which model this new step attempt will execute.
      assert.notProperty(Object.fromEntries(yield* models), "local");
      const [retried] = (yield* store.steps("models")).filter((step) => step.name === "local");
      const retryAt = DateTime.formatIso(
        DateTime.add(DateTime.makeUnsafe(retried!.started_at), { milliseconds: 1 }),
      );
      yield* insertRun("new-run", "worker-a", "moonshot/frozen-retry", 3, retryAt);
      yield* store.stepThread("models", "local", "worker-a", null, "new-run");
      assert.deepStrictEqual(Object.fromEntries(yield* models).local, {
        providerInstanceId: "pi",
        model: "moonshot/frozen-retry",
        runId: "new-run",
      });
    }),
  ),
);
