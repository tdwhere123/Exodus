import type { WorkflowNode } from "@exodus/contracts/workflow";
import type { Json } from "effect/Schema";

/** Pure tools shared by the journalled interpreter and the editor's single-step test. */
export function evaluateWorkflowTool(node: WorkflowNode, input: Json): Json {
  switch (node.kind) {
    case "read":
      if (!node.parameter) return input;
      if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        !Object.hasOwn(input, node.parameter)
      )
        throw new Error("Missing input field: " + node.parameter);
      return (input as Record<string, Json>)[node.parameter]!;
    case "join":
      return (Array.isArray(input) ? input : [input])
        .map((value) => (typeof value === "string" ? value : JSON.stringify(value)))
        .join(node.parameter);
    case "condition":
      return (typeof input === "string" ? input : JSON.stringify(input)) === node.parameter;
    case "output":
      return node.parameter ? { label: node.parameter, value: input } : input;
    default:
      throw new Error("This step requires a live run");
  }
}

/** Conditional edges choose a route. They carry the original artifact when no explicit data edge is present. */
export function workflowNodeInput(
  node: WorkflowNode,
  payload: Json | undefined,
  results: ReadonlyMap<string, Json>,
  inputs: ReadonlyMap<string, Json>,
): Json | undefined {
  if (!node.inputs.length) return payload;
  const data = node.inputs.filter((edge) => edge.when === "always");
  const values = data.length
    ? data.map((edge) => results.get(edge.from))
    : node.inputs.map((edge) => inputs.get(edge.from));
  if (!values.every((value) => value !== undefined)) return undefined;
  return values.length === 1 ? values[0] : values;
}
