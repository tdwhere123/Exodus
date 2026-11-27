import type { OrchestrationProjectShell } from "@exodus/contracts/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";

export interface EnvironmentProject extends OrchestrationProjectShell {
  readonly environmentId: EnvironmentId;
  readonly isScratch?: true;
}

export function scopeProject(
  environmentId: EnvironmentId,
  project: OrchestrationProjectShell,
): EnvironmentProject {
  return { ...project, environmentId };
}
