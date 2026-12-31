import * as Schema from "effect/Schema";
import { ExplicitPiModelSelection } from "../../execution/binding/execution.ts";
import { BotId } from "../../protocol/identity/ids.ts";
import { ProjectId } from "../../protocol/identity/baseSchemas.ts";

const key = Schema.String.check(Schema.isPattern(/^[\p{L}][\p{L}\p{N}_-]{0,47}$/u));
export const WorkflowNode = Schema.Struct({
  id: key,
  position: Schema.optionalKey(
    Schema.Struct({
      x: Schema.Number.check(Schema.isBetween({ minimum: -10000, maximum: 10000 })),
      y: Schema.Number.check(Schema.isBetween({ minimum: -10000, maximum: 10000 })),
    }),
  ),
  kind: Schema.Literals(["read", "join", "condition", "decision", "wait", "worker", "output"]),
  parameter: Schema.String.check(Schema.isMaxLength(4000)),
  modelSelection: Schema.optionalKey(
    Schema.Struct({
      ...ExplicitPiModelSelection.fields,
      effort: Schema.NullOr(ExplicitPiModelSelection.fields.effort),
    }),
  ),
  inputs: Schema.Array(
    Schema.Struct({ from: key, when: Schema.Literals(["always", "yes", "no"]) }),
  ).check(Schema.isMaxLength(32)),
});
export type WorkflowNode = typeof WorkflowNode.Type;

export const WorkflowPlan = Schema.Struct({
  name: key,
  version: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 })),
  botId: Schema.NullOr(BotId),
  projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  nodes: Schema.Array(WorkflowNode).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
}).check(
  Schema.makeFilter((plan) => {
    const seen = new Map<string, WorkflowNode>();
    for (const node of plan.nodes) {
      if (node.modelSelection !== undefined && node.kind !== "worker")
        return "Only a Worker step can select a model";
      if (node.id === "onEnd") return "Reserved step name";
      if (seen.has(node.id)) return "Duplicate step name";
      if (new Set(node.inputs.map((edge) => edge.from)).size !== node.inputs.length)
        return "Duplicate input";
      for (const edge of node.inputs) {
        const parent = seen.get(edge.from);
        if (!parent || parent.kind === "output") return "Connect only earlier, non-output steps";
        if (
          (parent.kind === "condition" || parent.kind === "decision") !==
          (edge.when !== "always")
        )
          return "Choose a branch for each decision";
      }
      if (node.kind === "wait" && !/^[1-9]\d{0,5}$/.test(node.parameter))
        return "Enter a positive wait in seconds";
      if ((node.kind === "worker" || node.kind === "decision") && !node.parameter.trim())
        return "A prompt is required";
      seen.set(node.id, node);
    }
    if (plan.nodes.some((n) => n.kind === "worker") !== (plan.botId !== null))
      return "Assign a Bot only for Worker steps";
    if (plan.projectId != null && plan.botId === null)
      return "Assign a project only for Worker steps";
    return plan.nodes.some((n) => n.kind === "output") || "Add an output";
  }),
);
export type WorkflowPlan = typeof WorkflowPlan.Type;
