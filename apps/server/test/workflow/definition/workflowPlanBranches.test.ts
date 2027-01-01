import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { BotId } from "@exodus/contracts/protocol/identity";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import type { WorkflowNode } from "@exodus/contracts/workflow";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { compileWorkflowPlan } from "../../../src/workflow/definition/plan.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import { Workflows } from "../../../src/workflow/run/Workflows.ts";
import { type AgentResult, WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";
import { insertBot } from "../../access/session/Authorization.testkit.ts";

const edge = (from: string, when: "always" | "yes" | "no" = "always") => ({ from, when });
const node = (
  id: string,
  kind: WorkflowNode["kind"],
  inputs: WorkflowNode["inputs"] = [],
  parameter = "",
): WorkflowNode => ({ id, kind, inputs, parameter });
const setup = Effect.fn("WorkflowPlanBranches.setup")(function* (
  nodes: ReadonlyArray<WorkflowNode>,
  assigned?: {
    readonly botId: BotId;
    readonly service: WorkflowAgents["Service"];
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-plan-branches-" });
  const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
  yield* Effect.provide(runMigrations(), database);
  if (assigned) yield* Effect.provide(insertBot(assigned.botId), database);
  const definition = compileWorkflowPlan(
    JSON.stringify({ name: "branches", version: 1, botId: assigned?.botId ?? null, nodes }),
    "branches.1.flow.json",
  );
  const engine = WorkflowEngine.layer([definition]).pipe(
    Layer.provide(database),
    Layer.provide(
      assigned === undefined
        ? Layer.mock(WorkflowAgents)({ interrupt: () => Effect.succeed("ended" as const) })
        : Layer.succeed(WorkflowAgents, assigned.service),
    ),
    Layer.provide(NodeCrypto.layer),
  );
  const boot = <A, E>(program: Effect.Effect<A, E, Workflows>) =>
    Effect.scoped(Effect.provide(program, engine));
  return { boot };
});

it.live.each(["yes", "no"] as const)(
  "merges the selected %s branch without executing its alternative",
  (choice) =>
    Effect.gen(function* () {
      const { boot } = yield* setup([
        node("check", "condition", [], "yes"),
        node("yes", "read", [edge("check", "yes")]),
        node("no", "read", [edge("check", "no")]),
        node("merge", "join", [edge("yes"), edge("no")], " / "),
        node("result", "output", [edge("merge")]),
      ]);
      yield* boot(
        Effect.gen(function* () {
          const service = yield* Workflows;
          const { runId } = yield* service.start("branches", choice, { idempotencyKey: choice });
          const done = yield* service.waitFor(runId, (run) =>
            ["completed", "paused"].includes(run.status),
          );
          expect(done.status).toBe("completed");
          expect(done.result).toEqual({ result: choice });
          const names = (yield* service.get(runId)).steps.map((step) => step.name);
          expect(names).toContain(choice);
          expect(names).not.toContain(choice === "yes" ? "no" : "yes");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("propagates a skipped nested branch but keeps every active parallel input", () =>
  Effect.gen(function* () {
    const { boot } = yield* setup([
      node("outer", "condition", [], "yes"),
      node("nested", "condition", [edge("outer", "no")], "yes"),
      node("nestedYes", "read", [edge("nested", "yes")]),
      node("nestedNo", "read", [edge("nested", "no")]),
      node("nestedMerge", "join", [edge("nestedYes"), edge("nestedNo")]),
      node("selected", "read", [edge("outer", "yes")]),
      node("parallel", "read"),
      node("merge", "join", [edge("nestedMerge"), edge("selected"), edge("parallel")], " / "),
      node("result", "output", [edge("merge")]),
    ]);
    yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        const { runId } = yield* service.start("branches", "yes", { idempotencyKey: "nested" });
        const done = yield* service.waitFor(runId, (run) =>
          ["completed", "paused"].includes(run.status),
        );
        expect(done.status).toBe("completed");
        expect(done.result).toEqual({ result: "yes / yes" });
        expect((yield* service.get(runId)).steps.map((step) => step.name)).not.toContain(
          "nestedMerge",
        );
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live(
  "does not reinterpret an ordinary AND dependency as a branch join or report empty success",
  () =>
    Effect.gen(function* () {
      const { boot } = yield* setup([
        node("check", "condition", [], "yes"),
        node("yes", "read", [edge("check", "yes")]),
        node("no", "read", [edge("check", "no")]),
        node("required", "read", [edge("yes"), edge("no")]),
        node("result", "output", [edge("required")]),
      ]);
      yield* boot(
        Effect.gen(function* () {
          const service = yield* Workflows;
          const { runId } = yield* service.start("branches", "yes", { idempotencyKey: "and" });
          const done = yield* service.waitFor(runId, (run) =>
            ["completed", "paused"].includes(run.status),
          );
          expect(done.status).toBe("paused");
          expect(done.detail).toContain("Workflow selected no output");
          expect(done.detail).toContain("required");
          expect((yield* service.get(runId)).steps.map((step) => step.name)).not.toContain(
            "required",
          );
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("does not merge past a failed required parallel input", () =>
  Effect.gen(function* () {
    const { boot } = yield* setup([
      node("good", "read"),
      node("bad", "read", [], "missing"),
      node("merge", "join", [edge("good"), edge("bad")]),
      node("result", "output", [edge("merge")]),
    ]);
    yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        const { runId } = yield* service.start("branches", {}, { idempotencyKey: "failure" });
        const done = yield* service.waitFor(runId, (run) =>
          ["completed", "paused"].includes(run.status),
        );
        expect(done.status).toBe("paused");
        expect((yield* service.get(runId)).steps.map((step) => step.name)).not.toContain("merge");
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("preserves a join's explicit decision gate even when a data input completed", () =>
  Effect.gen(function* () {
    const { boot } = yield* setup([
      node("check", "condition", [], "yes"),
      node("data", "read"),
      node("merge", "join", [edge("data"), edge("check", "yes")]),
      node("result", "output", [edge("merge")]),
    ]);
    yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        const { runId } = yield* service.start("branches", "no", { idempotencyKey: "gate" });
        const done = yield* service.waitFor(runId, (run) =>
          ["completed", "paused"].includes(run.status),
        );
        expect(done.status).toBe("paused");
        expect((yield* service.get(runId)).steps.map((step) => step.name)).not.toContain("merge");
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("resumes a persisted decision and joins once without replaying completed steps", () =>
  Effect.gen(function* () {
    const { boot } = yield* setup([
      node("before", "read"),
      node("choose", "decision", [edge("before")], "Choose a route"),
      node("yes", "read", [edge("choose", "yes")]),
      node("no", "read", [edge("choose", "no")]),
      node("merge", "join", [edge("yes"), edge("no")]),
      node("result", "output", [edge("merge")]),
    ]);
    const runId = yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        const { runId } = yield* service.start("branches", "artifact", {
          idempotencyKey: "resume",
        });
        yield* service.waitFor(runId, (run) => run.status === "waiting" && run.detail === "choose");
        expect(
          (yield* service.get(runId)).steps.find((step) => step.name === "before")?.attempts,
        ).toBe(1);
        return runId;
      }),
    );
    yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        yield* service.answer(runId, "choose", { choice: "no" });
        const done = yield* service.waitFor(runId, (run) =>
          ["completed", "paused"].includes(run.status),
        );
        expect(done.status).toBe("completed");
        expect(done.result).toEqual({ result: "artifact" });
        const details = yield* service.get(runId);
        expect(details.steps.find((step) => step.name === "before")?.attempts).toBe(1);
        expect(details.steps.find((step) => step.name === "merge")?.attempts).toBe(1);
        expect(details.steps.map((step) => step.name)).not.toContain("yes");
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// Observe committed step state, not a guessed elapsed time.
const completedStep = (service: Workflows["Service"], runId: string, stepName: string) =>
  service.watch.pipe(
    Stream.mapEffect(() => service.get(runId)),
    Stream.filter((value) =>
      value.steps.some((step) => step.name === stepName && step.status === "completed"),
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeout("8 seconds"),
  );

it.live("runs a fast Work branch's downstream step before an unrelated slow Worker completes", () =>
  Effect.gen(function* () {
    const slow = yield* Deferred.make<AgentResult>();
    const starts: string[] = [];
    const ended = (reply: string): AgentResult => ({ ending: "completed", detail: "", reply });
    // A local synthetic agent port with a real controllable result. The engine still
    // persists the real workflow step/agent journal, and the assigned Bot is active.
    const agents = WorkflowAgents.of({
      start: (input) =>
        Effect.sync(() => {
          starts.push(input.origin.step);
          return { threadId: "fixture-" + input.origin.step, turnId: input.origin.step };
        }),
      result: (turn) =>
        turn.turnId === "slow" ? Deferred.await(slow) : Effect.succeed(ended(turn.turnId)),
      interrupt: () => Effect.succeed("stopped" as const),
    });
    const { boot } = yield* setup(
      [
        node("slow", "worker", [], "Synthetic slow"),
        node("fast", "worker", [], "Synthetic fast"),
        node("fastNext", "worker", [edge("fast")], "Synthetic downstream"),
        node("result", "output", [edge("fastNext"), edge("slow")]),
      ],
      { botId: BotId.make("plan-ready-fixture"), service: agents },
    );
    yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        const { runId } = yield* service.start("branches", "input", {
          idempotencyKey: "fast-slow",
        });
        const fast = yield* completedStep(service, runId, "fastNext");
        expect(starts).toContain("slow");
        expect(starts).toContain("fastNext");
        expect(yield* Deferred.isDone(slow)).toBe(false);
        expect(fast.steps.find((step) => step.name === "slow")?.status).not.toBe("completed");
        yield* Deferred.succeed(slow, ended("slow"));
        const done = yield* service.waitFor(
          runId,
          (run) => run.status === "completed" || run.status === "paused",
        );
        expect(done.status).toBe("completed");
        expect(done.result).toEqual({ result: ["fastNext", "slow"] });
        expect(starts.toSorted()).toEqual(["fast", "fastNext", "slow"]);
        const detail = yield* service.get(runId);
        for (const step of detail.steps) expect(step.attempts).toBe(1);
      }).pipe(Effect.ensuring(Deferred.succeed(slow, ended("slow")).pipe(Effect.asVoid))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("parked independent decisions preserve fast downstream work across an engine restart", () =>
  Effect.gen(function* () {
    const parked = ["slow", "second", "third", "fourth"];
    const { boot } = yield* setup([
      ...parked.map((id) => node(id, "decision", [], "Choose a route")),
      node("fast", "read", [], "value"),
      node("fastNext", "read", [edge("fast")]),
      node("fastResult", "output", [edge("fastNext")]),
      node(
        "slowResult",
        "output",
        parked.map((id) => edge(id, "yes")),
      ),
    ]);
    const runId = yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        const { runId } = yield* service.start(
          "branches",
          { value: "ready" },
          { idempotencyKey: "parked-fast" },
        );
        yield* service.watch.pipe(
          Stream.filter((snapshot) =>
            parked.every((id) =>
              snapshot.questions.some(
                (question) => question.runId === runId && question.name === id,
              ),
            ),
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.timeout("8 seconds"),
        );
        const detail = yield* completedStep(service, runId, "fastResult");
        for (const id of parked)
          expect(detail.steps.find((step) => step.name === id)?.status).toBe("running");
        expect(detail.steps.some((step) => step.name === "slowResult")).toBe(false);
        return runId;
      }),
    );
    yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        for (const id of parked) yield* service.answer(runId, id, { choice: "yes" });
        const done = yield* service.waitFor(
          runId,
          (run) => run.status === "completed" || run.status === "paused",
        );
        expect(done.status).toBe("completed");
        expect(done.result).toEqual({
          fastResult: "ready",
          slowResult: parked.map(() => ({ value: "ready" })),
        });
        for (const step of (yield* service.get(runId)).steps) expect(step.attempts).toBe(1);
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live.each(["decision", "wait"] as const)(
  "does not start a dependency after a parked %s workflow has been cancelled",
  (kind) =>
    Effect.gen(function* () {
      const parked = ["slow", "second", "third", "fourth"];
      const { boot } = yield* setup([
        ...parked.map((id) => node(id, kind, [], kind === "wait" ? "600" : "Choose a route")),
        node("fast", "read"),
        node("fastResult", "output", [edge("fast")]),
        node(
          "blocked",
          "output",
          parked.map((id) => edge(id, kind === "decision" ? "yes" : "always")),
        ),
      ]);
      const runId = yield* boot(
        Effect.gen(function* () {
          const service = yield* Workflows;
          const { runId } = yield* service.start("branches", "cancel", {
            idempotencyKey: "cancel-ready",
          });
          yield* service.watch.pipe(
            Stream.mapEffect(() => service.get(runId)),
            Stream.filter(
              (detail) =>
                detail.run.status === "waiting" &&
                parked.every((id) =>
                  detail.steps.some(
                    (step) =>
                      step.name === id &&
                      step.status === "running" &&
                      (kind !== "wait" || step.detail !== null),
                  ),
                ) &&
                detail.steps.some(
                  (step) => step.name === "fastResult" && step.status === "completed",
                ),
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
            Effect.timeout("8 seconds"),
          );
          yield* service.cancel(runId, "Synthetic cancellation");
          const cancelled = yield* service.get(runId);
          expect(cancelled.run.status).toBe("cancelled");
          expect(cancelled.steps.some((step) => step.name === "blocked")).toBe(false);
          return runId;
        }),
      );
      yield* boot(
        Effect.gen(function* () {
          const service = yield* Workflows;
          const after = yield* service.get(runId);
          expect(after.run.status).toBe("cancelled");
          expect(after.steps.some((step) => step.name === "blocked")).toBe(false);
          expect(after.steps.find((step) => step.name === "fastResult")?.attempts).toBe(1);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("keeps at most four locally executing nodes even when independent roots are ready", () =>
  Effect.gen(function* () {
    const ids = ["one", "two", "three", "four", "five"];
    const gates = new Map<string, Deferred.Deferred<AgentResult>>();
    for (const id of ids) gates.set(id, yield* Deferred.make<AgentResult>());
    const reachedFour = yield* Deferred.make<void>();
    const reachedFive = yield* Deferred.make<void>();
    const starts: string[] = [];
    const ended = (id: string): AgentResult => ({ ending: "completed", detail: "", reply: id });
    const finish = (id: string) => Deferred.succeed(gates.get(id)!, ended(id));
    const agents = WorkflowAgents.of({
      start: (input) =>
        Effect.gen(function* () {
          const id = input.origin.step;
          starts.push(id);
          if (starts.length === 4) yield* Deferred.succeed(reachedFour, undefined);
          if (starts.length === 5) yield* Deferred.succeed(reachedFive, undefined);
          return { threadId: "fixture-" + id, turnId: id };
        }),
      result: (turn) => Deferred.await(gates.get(turn.turnId)!),
      interrupt: () => Effect.succeed("stopped" as const),
    });
    const { boot } = yield* setup(
      [
        ...ids.map((id) => node(id, "worker", [], "Synthetic fixture")),
        node(
          "result",
          "output",
          ids.map((id) => edge(id)),
        ),
      ],
      { botId: BotId.make("plan-permits-fixture"), service: agents },
    );
    yield* boot(
      Effect.gen(function* () {
        const service = yield* Workflows;
        const { runId } = yield* service.start("branches", null, {
          idempotencyKey: "bounded-ready",
        });
        yield* Deferred.await(reachedFour).pipe(Effect.timeout("8 seconds"));
        expect(starts).toHaveLength(4);
        expect(yield* Deferred.isDone(reachedFive)).toBe(false);
        yield* finish(starts[0]!);
        yield* Deferred.await(reachedFive).pipe(Effect.timeout("8 seconds"));
        expect(starts).toHaveLength(5);
        yield* Effect.forEach(ids, finish, { discard: true });
        const done = yield* service.waitFor(
          runId,
          (run) => run.status === "completed" || run.status === "paused",
        );
        expect(done.status).toBe("completed");
        expect(done.result).toEqual({ result: ids });
        expect(new Set(starts).size).toBe(5);
      }).pipe(Effect.ensuring(Effect.forEach(ids, finish, { discard: true }))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
