import { WorkflowPlan, type WorkflowNode } from "@exodus/contracts/workflow";
import { evaluateWorkflowTool, workflowNodeInput } from "@exodus/shared/workflowPlan";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { agent, ask } from "../step/workflowAgent.ts";
import { sleep, step, workflow } from "./workflow.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Json));
const decodePlan = Schema.decodeUnknownSync(WorkflowPlan, { onExcessProperty: "error" });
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
        ? { agent: { botId: plan.botId, projectId: null, target: { kind: "worker" as const } } }
        : {}),
    },
    (payload) =>
      Effect.gen(function* () {
        const results = new Map<string, Schema.Json>();
        const inputs = new Map<string, Schema.Json>();
        const execute = Effect.fn("WorkflowPlan.execute")(function* (node: WorkflowNode) {
          const input = workflowNodeInput(node, payload, results, inputs)!;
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
        for (let level = 1; level <= Math.max(...levels.values()); level++) {
          const ready = plan.nodes.filter(
            (node) =>
              levels.get(node.id) === level &&
              node.inputs.every(
                (edge) =>
                  results.has(edge.from) &&
                  (edge.when === "always" || results.get(edge.from) === (edge.when === "yes")),
              ),
          );
          const values = yield* Effect.forEach(ready, execute, { concurrency: 4 });
          ready.forEach((node, i) => results.set(node.id, values[i]!));
        }
        return Object.fromEntries(
          plan.nodes
            .filter((node) => node.kind === "output" && results.has(node.id))
            .map((node) => [node.id, results.get(node.id)!]),
        );
      }),
  );
  return { ...definition, plan };
}
