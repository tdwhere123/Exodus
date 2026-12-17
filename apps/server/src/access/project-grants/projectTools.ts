import { ToolId } from "@exodus/contracts/execution";
import type { BotProjectGrant } from "@exodus/contracts/protocol/identity";
import { canonicalizeToolId } from "@exodus/provider-core/server/toolCeiling";
import { FileDraftToolName } from "../tool-policy/toolExposurePolicy.ts";

const mcp = (name: string) => ToolId.make(`mcp__exodus__${name}`);
export const projectWorkTools = [
  mcp(FileDraftToolName),
  ...[
    "pull_request_create",
    "pull_request_update",
    "pull_request_respond",
    "pull_request_review",
    "pull_request_merge",
    "ci_rerun",
    "link_pull_request",
    "link_pull_requests",
    "unlink_pull_request",
    "unlink_pull_requests",
    "write_pull_request_guides",
    "create_issue",
    "comment_on_issue",
    "set_issue_state",
    "link_issue",
    "unlink_issue",
    "preview_open",
    "preview_dialog",
    "preview_navigate",
    "preview_resize",
    "preview_set_appearance",
    "preview_act",
    "preview_evaluate",
    "preview_wait_for",
    "preview_recording_start",
    "preview_recording_stop",
    "exodus_preview_close",
    "device_open",
    "device_close",
    "exodus_worktree_handoff",
  ].map(mcp),
];

const projectEdits = new Set<string>(["edit", "write", mcp(FileDraftToolName)]);
const projectExecution = new Set<string>([
  "bash",
  ...projectWorkTools.filter((tool) => !projectEdits.has(tool)),
]);

export function restrictProjectTools(tools: readonly ToolId[], grant: BotProjectGrant | undefined) {
  if (grant?.status !== "active") return [];
  const canEdit = grant.access === "work";
  const canExecute = grant.access === "work";
  return tools.filter((tool) => {
    const id = canonicalizeToolId(tool);
    if (projectEdits.has(id)) return canEdit;
    if (projectExecution.has(id)) return canExecute;
    return true;
  });
}
