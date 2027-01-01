import { WorkflowPlan, type WorkflowNode } from "@exodus/contracts/workflow";
import { evaluateWorkflowTool, workflowNodeInput } from "@exodus/shared/workflowPlan";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Semaphore from "effect/Semaphore";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { agent, ask } from "../step/workflowAgent.ts";
import type { WorkflowAgentAssignment } from "../step/WorkflowAgents.ts";
import { sleep, step, workflow } from "./workflow.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Json));
const decodePlan = Schema.decodeUnknownSync(WorkflowPlan, { onExcessProperty: "error" });
function attachReviewedPlan<T extends { readonly agent?: WorkflowAgentAssignment | undefined }>(
  definition: T,
  plan: WorkflowPlan,
) {
  const assignment = definition.agent;
  return {
    ...definition,
    plan,
    ...(assignment === undefined || plan.remoteReadTarget === undefined
      ? {}
      : {
          agent: {
            ...assignment,
            remoteReadTarget: plan.remoteReadTarget,
            remoteReadPlanDigest: canonicalJsonDigest(plan),
          },
        }),
  };
}
function nodeIsActive(node: WorkflowNode, results: ReadonlyMap<string, Schema.Json>) {
  const selected = node.inputs.filter(
    (edge) =>
      results.has(edge.from) &&
      (edge.when === "always" || results.get(edge.from) === (edge.when === "yes")),
  );
  // A direct condition remains a gate even on a join, not an optional data branch.
  const gatesOpen = node.inputs
    .filter((edge) => edge.when !== "always")
    .every((edge) => results.has(edge.from) && results.get(edge.from) === (edge.when === "yes"));
  return (
    gatesOpen &&
    (node.inputs.length === 0 ||
      (node.kind === "join" ? selected.length > 0 : selected.length === node.inputs.length))
  );
}

type PlanState = {
  readonly results: Map<string, Schema.Json>;
  readonly skipped: Set<string>;
};

const runByLevels = Effect.fnUntraced(function* <E, R>(
  nodes: ReadonlyArray<WorkflowNode>,
  levels: ReadonlyMap<string, number>,
  state: PlanState,
  execute: (node: WorkflowNode) => Effect.Effect<Schema.Json, E, R>,
) {
  const { results, skipped } = state;
  for (let level = 1; level <= Math.max(...levels.values()); level++) {
    const ready: WorkflowNode[] = [];
    for (const node of nodes.filter((candidate) => levels.get(candidate.id) === level)) {
      if (node.inputs.some((edge) => !results.has(edge.from) && !skipped.has(edge.from)))
        return yield* Effect.die(new Error(`Workflow step ${node.id} has an unsettled dependency`));
      if (nodeIsActive(node, results)) ready.push(node);
      else skipped.add(node.id);
    }
    const values = yield* Effect.forEach(ready, execute, { concurrency: 4 });
    ready.forEach((node, i) => results.set(node.id, values[i]!));
  }
});

// These gates live only within one replay of the existing body. Step/Agent/Sleep
// journals still own durable results, while a parked/failed body abandons these gates.
const runByDependency = Effect.fnUntraced(function* <E, R>(
  nodes: ReadonlyArray<WorkflowNode>,
  state: PlanState,
  execute: (node: WorkflowNode) => Effect.Effect<Schema.Json, E, R>,
) {
  const { results, skipped } = state;
  const finished = new Map<string, Deferred.Deferred<void>>();
  for (const node of nodes) finished.set(node.id, yield* Deferred.make<void>());
  const permits = yield* Semaphore.make(4);
  yield* Effect.forEach(
    nodes,
    (node) =>
      Effect.gen(function* () {
        // Dependency waiters do not consume execution permits.
        for (const edge of node.inputs) yield* Deferred.await(finished.get(edge.from)!);
        if (nodeIsActive(node, results)) {
          const result = execute(node).pipe(
            Effect.tap((value) => Effect.sync(() => results.set(node.id, value))),
          );
          // Durable waits and human decisions can park without owning a Worker.
          // The plan bounds open activities; actual execution remains capped.
          if (node.kind === "wait" || node.kind === "decision") yield* result;
          else yield* permits.withPermits(1)(result);
        } else {
          skipped.add(node.id);
        }
        yield* Deferred.succeed(finished.get(node.id)!, undefined);
      }),
    { concurrency: "unbounded", discard: true },
  );
});

export function compileWorkflowPlan(source: string, file: string) {
  const plan = decodePlan(JSON.parse(source));
  if (file !== plan.name + "." + plan.version + ".flow.json")
    throw new Error("Workflow file must match name and version");
  const levels = new Map<string, number>();
  for (const node of plan.nodes)
    levels.set(node.id, 1 + Math.max(0, ...node.inputs.map((edge) => levels.get(edge.from)!)));
  const definition = workflow(
    plan.name,
    {
      version: plan.version,
      payload: Schema.Json,
      returns: Schema.Json,
      ...(plan.botId
        ? {
            agent: {
              botId: plan.botId,
              projectId: plan.projectId ?? null,
              target: { kind: "worker" as const },
            },
          }
        : {}),
    },
    (payload) =>
      Effect.gen(function* () {
        const results = new Map<string, Schema.Json>();
        const inputs = new Map<string, Schema.Json>();
        const skipped = new Set<string>();
        const execute = Effect.fn("WorkflowPlan.execute")(function* (node: WorkflowNode) {
          // Only an explicit join may merge alternate branches. Ordinary inputs remain AND.
          const selected =
            node.kind === "join"
              ? {
                  ...node,
                  inputs: node.inputs.filter(
                    (edge) =>
                      !skipped.has(edge.from) &&
                      (edge.when === "always" || results.get(edge.from) === (edge.when === "yes")),
                  ),
                }
              : node;
          const input = workflowNodeInput(selected, payload, results, inputs);
          if (input === undefined)
            return yield* Effect.die(new Error(`Workflow step ${node.id} has an unresolved input`));
          inputs.set(node.id, input);
          switch (node.kind) {
            case "worker":
              return (yield* agent(node.id, {
                brief: node.parameter + "\n" + encode(input),
                timeout: "5 minutes",
                ...(node.modelSelection === undefined
                  ? {}
                  : {
                      model: {
                        instanceId: node.modelSelection.instanceId,
                        model: node.modelSelection.model,
                        ...(node.modelSelection.effort === null
                          ? {}
                          : {
                              options: [{ id: "thinking", value: node.modelSelection.effort }],
                            }),
                      },
                    }),
              })).value;
            case "wait":
              yield* sleep(node.id, Number(node.parameter) * 1000);
              return input;
            case "decision": {
              const routes = plan.nodes.flatMap((child) =>
                child.inputs
                  .filter((e) => e.from === node.id)
                  .map(
                    (e) => e.when + " → " + child.id + " · " + child.kind + " " + child.parameter,
                  ),
              );
              const answer = yield* ask(node.id, {
                title: node.parameter,
                choices: ["yes", "no"],
                data: { body: [encode(input), ...routes].join("\n") },
              });
              return Option.getOrThrow(answer).choice === "yes";
            }
            default:
              return yield* step(
                node.id,
                { returns: Schema.Json },
                Effect.try({ try: () => evaluateWorkflowTool(node, input), catch: String }),
              );
          }
        });
        const state = { results, skipped };
        if (plan.remoteReadTarget === undefined) yield* runByDependency(plan.nodes, state, execute);
        else yield* runByLevels(plan.nodes, levels, state, execute);
        const outputs = plan.nodes.filter((node) => node.kind === "output" && results.has(node.id));
        if (outputs.length === 0)
          return yield* Effect.die(
            new Error(
              `Workflow selected no output; skipped steps: ${plan.nodes
                .filter((node) => skipped.has(node.id))
                .map((node) => node.id)
                .join(", ")}`,
            ),
          );
        return Object.fromEntries(outputs.map((node) => [node.id, results.get(node.id)!]));
      }),
  );
  return attachReviewedPlan(definition, plan);
}
