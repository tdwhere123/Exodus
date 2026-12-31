import type { WorkflowDefinition } from "../definition/workflow.ts";
import { WorkflowInputError } from "../run/Workflows.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";

export const mainTargetMigrationMessage = (definition: string, step: string) =>
  `Migration required for workflow ${definition}, step ${step}. Select an authorized Worker target.`;

export function workflowTargetProblem(definition: WorkflowDefinition, step = "agent assignment") {
  const remoteTarget = definition.plan?.remoteReadTarget;
  const assigned = definition.agent;
  if (remoteTarget !== undefined || assigned?.remoteReadTarget !== undefined) {
    if (
      !remoteTarget ||
      !assigned ||
      assigned.target.kind !== "worker" ||
      assigned.target.environment !== undefined ||
      assigned.projectId !== null ||
      assigned.botId !== definition.plan?.botId ||
      !assigned.remoteReadTarget ||
      canonicalJsonDigest(assigned.remoteReadTarget) !== canonicalJsonDigest(remoteTarget) ||
      assigned.remoteReadPlanDigest !== canonicalJsonDigest(definition.plan)
    )
      return new WorkflowInputError({
        problem: "The reviewed remote read assignment does not match its structured plan.",
      });
  }
  if (definition.agent?.target.kind === "main") {
    return new WorkflowInputError({
      problem: mainTargetMigrationMessage(`${definition.name}@${definition.version}`, step),
    });
  }
}
