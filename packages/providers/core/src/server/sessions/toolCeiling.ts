import { AutomationProposalToolName } from "@exodus/contracts/automation";
import {
  CreateBotsToolName,
  ListBotModelsToolName,
  ManagedSkillFileToolName,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/bot";
import { BotHistoryToolNames } from "@exodus/contracts/conversation";
import { EventReadToolName, EventSearchToolName } from "@exodus/contracts/observation";
import { WorkflowPlanProposalToolName } from "@exodus/contracts/workflow";
import { HTML_RENDER_TOOL_NAME } from "@exodus/shared/htmlRender";
import pins from "../../../../../../pins.json" with { type: "json" };

export type ToolCeiling = { readonly allowedToolIds: ReadonlyArray<string> };

// The host and Pi must classify the same operations as read-only.
export const NATIVE_READ_TOOLS = ["read", "grep", "find", "ls"] as const;
export const isNativeReadTool = (tool: string) => NATIVE_READ_TOOLS.some((id) => id === tool);
export const NATIVE_SHELL_TOOLS = ["bash", "powershell"] as const;
export const isNativeShellTool = (tool: string): tool is (typeof NATIVE_SHELL_TOOLS)[number] =>
  NATIVE_SHELL_TOOLS.some((id) => id === tool);

// Static capabilities are facts, not grants. Runtime admission, live project and
// Run ceilings, and catalog registration remain independent checks.
export const HOST_TOOL_GROUPS = {
  presentation: { desktop: "bridge", names: [HTML_RENDER_TOOL_NAME, "html_preview"] },
  workerBase: { desktop: "bridge", names: ["request_secret", "exodus_submit_output"] },
  richUi: { desktop: "bridge", names: ["exodus_ui"] },
  organize: { desktop: "bridge", names: ["exodus_organize_documents"] },
  personaWrites: {
    desktop: "bridge",
    names: [UpdateSelfAgreementToolName, UpdateSelfHabitsToolName],
  },
  history: { desktop: "bridge", names: BotHistoryToolNames },
  eventLookup: { desktop: "bridge", names: [EventSearchToolName, EventReadToolName] },
  conversationHosts: { desktop: "bridge", names: ["exodus_start_worker", "exodus_hosts_list"] },
  coreAttachment: {
    desktop: "bridge",
    names: [
      "send_to_user",
      "exodus_pending_request",
      "exodus_attachment_prepare_upload",
      "exodus_attachment_discard",
      "exodus_thread_send_attachments",
      "exodus_theme_read",
      "exodus_theme_set",
      "exodus_environment_read",
      "exodus_environment_preferences_update",
    ],
  },
  projectAccess: { desktop: "managed-files", names: ["exodus_request_project_access"] },
  mainOnly: {
    desktop: "bridge",
    names: [
      "exodus_extensions",
      "exodus_matters",
      WorkflowPlanProposalToolName,
      AutomationProposalToolName,
    ],
  },
  continueContext: { desktop: "bridge", names: ["exodus_continue_context"] },
  publicFeed: { desktop: "bridge", names: ["exodus_follow_public_feed"] },
  remoteRead: { desktop: "bridge", names: ["exodus_remote_workspace_read"] },
  skillFile: { desktop: "bridge", names: [ManagedSkillFileToolName] },
  externalMcp: { desktop: "bridge", names: ["exodus_mcp_tools", "exodus_mcp_call"] },
  roomInvites: {
    desktop: "bridge",
    names: ["exodus_room_invite_recipients", "exodus_room_invite_member"],
  },
  roomReply: { desktop: "bridge", names: ["exodus_room_reply_to_inviter"] },
  mainAdmin: { desktop: "bridge", names: [CreateBotsToolName, ListBotModelsToolName] },
  linkedEnvironment: {
    desktop: "bridge",
    names: ["exodus_environment_links", "exodus_environment_link", "exodus_environment_unlink"],
  },
  // Not a standing frozen admission: wake/handoff paths own these.
  wakeOrLegacy: { desktop: "bridge", names: ["exodus_thread_read", "task_status"] },
  projectRead: {
    desktop: "unsupported",
    names: [
      "pull_request_read",
      "pull_request_list",
      "ci_logs",
      "read_pull_request_guide",
      "list_issues",
      "read_issue",
      "preview_status",
      "preview_snapshot",
      "exodus_preview_list",
      "device_list",
      "device_screenshot",
      "exodus_worktree_status",
      "exodus_worktree_list",
      "exodus_project_list",
      "exodus_project_read",
    ],
  },
  projectWork: {
    desktop: "unsupported",
    names: [
      "exodus_file_draft",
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
    ],
  },
  conversationProject: {
    desktop: "unsupported",
    names: ["list_thread_pull_requests", "list_thread_issues"],
  },
} as const satisfies Record<
  string,
  {
    readonly desktop: "bridge" | "managed-files" | "unsupported";
    readonly names: readonly string[];
  }
>;

export const supportsProtectedPiHost = (platform: NodeJS.Platform, architecture: string) =>
  pins.pi.protectedHostTargets.includes(platform + "-" + architecture);

// Native desktop sessions use the managed bridge with Pi builtins disabled.
export function requiresConversationBridge(platform: string) {
  return platform === "win32" || platform === "darwin";
}

export function canonicalizeToolId(toolId: string): string {
  return toolId.trim().replace(/^exodus_/, "mcp__exodus__exodus_");
}

export function makeIsToolAllowed(normalize: (toolId: string) => string) {
  return (allowedToolIds: ReadonlySet<string>, toolId: string) =>
    allowedToolIds.has(normalize(toolId));
}

export const isToolAllowed = makeIsToolAllowed(canonicalizeToolId);

export function isExodusMcpToolAllowed(allowedToolIds: ReadonlySet<string>, name: string): boolean {
  return isToolAllowed(allowedToolIds, `mcp__exodus__${name}`);
}

export function resolveToolCeiling(ceiling: ToolCeiling): ReadonlySet<string> {
  const allowedToolIds = new Set(ceiling.allowedToolIds.map(canonicalizeToolId));
  for (const id of allowedToolIds) {
    // Reject CLI globs/selectors and blank names; ceilings accept exact tool IDs only.
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(id)) {
      throw new Error("Tool ceiling requires exact, non-empty tool IDs.");
    }
  }
  return allowedToolIds;
}

export { DEFAULT_NO_PROJECT_TOOL_IDS } from "@exodus/contracts/execution";
