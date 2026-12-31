import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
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
import { WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";

const edge = (from: string, when: "always" | "yes" | "no" = "always") => ({ from, when });
const node = (
  id: string,
  kind: WorkflowNode["kind"],
  inputs: WorkflowNode["inputs"] = [],
  parameter = "",
): WorkflowNode => ({ id, kind, inputs, parameter });
const setup = Effect.fn("WorkflowPlanBranches.setup")(function* (
  nodes: ReadonlyArray<WorkflowNode>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-plan-branches-" });
  const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
  yield* Effect.provide(runMigrations(), database);
  const definition = compileWorkflowPlan(
    JSON.stringify({ name: "branches", version: 1, botId: null, nodes }),
    "branches.1.flow.json",
  );
  const engine = WorkflowEngine.layer([definition]).pipe(
    Layer.provide(database),
    Layer.provide(
      Layer.mock(WorkflowAgents)({ interrupt: () => Effect.succeed("ended" as const) }),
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
