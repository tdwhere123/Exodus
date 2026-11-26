import type { WorkflowDefinition } from "../workflow.ts";
import { WorkflowInputError } from "../Workflows.ts";

export const mainTargetMigrationMessage = (definition: string, step: string) =>
  `Migration required for workflow ${definition}, step ${step}. Select an authorized Worker target.`;

export function workflowTargetProblem(definition: WorkflowDefinition, step = "agent assignment") {
  if (definition.agent?.target.kind === "main") {
    return new WorkflowInputError({
      problem: mainTargetMigrationMessage(`${definition.name}@${definition.version}`, step),
    });
  }
}
