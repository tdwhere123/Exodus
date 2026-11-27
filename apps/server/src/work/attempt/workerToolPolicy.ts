import { ToolId } from "@exodus/contracts/execution";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { canonicalizeToolId } from "@exodus/provider-core/server/toolCeiling";

export function workerToolPolicy(
  projectId: ProjectId | null,
  requestedIds: readonly ToolId[] | undefined,
) {
  const allowedTools =
    projectId === null
      ? ["tool_search"]
      : ["tool_search", "read", "write", "edit", "grep", "find", "ls", "bash"];
  const requested = requestedIds?.map(canonicalizeToolId);

  return allowedTools
    .filter((id) => requested?.includes(canonicalizeToolId(id)) ?? true)
    .map((id) => ToolId.make(id));
}
