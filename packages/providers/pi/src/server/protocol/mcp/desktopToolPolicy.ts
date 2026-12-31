import { NATIVE_READ_TOOLS, NATIVE_SHELL_TOOLS } from "@exodus/provider-core/server/toolCeiling";
import { AutomationProposalToolName } from "@exodus/contracts/automation";
import { WorkflowPlanProposalToolName } from "@exodus/contracts/workflow";
import { EventReadToolName, EventSearchToolName } from "@exodus/contracts/observation";
import { BotHistoryToolNames } from "@exodus/contracts/conversation";
import {
  CreateBotsToolName,
  ListBotModelsToolName,
  ManagedSkillFileToolName,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/bot";

const personaWrites = [UpdateSelfAgreementToolName, UpdateSelfHabitsToolName];
const bridgeName = (name: string) => "mcp__exodus__" + name;
// Host RPCs that require no local Pi filesystem, subprocess or extension runtime.
// The execution ceiling and negotiated MCP catalog still decide each Run's visibility.
const conversationTools = [
  "tool_search",
  ...[
    ...BotHistoryToolNames,
    EventSearchToolName,
    EventReadToolName,
    ...personaWrites,
    CreateBotsToolName,
    ListBotModelsToolName,
    ManagedSkillFileToolName,
    "exodus_mcp_tools",
    "exodus_mcp_call",
    "exodus_thread_read",
    "exodus_hosts_list",
    "exodus_start_worker",
    "exodus_extensions",
    "exodus_remote_workspace_read",
    "exodus_organize_documents",
    "exodus_matters",
    "exodus_continue_context",
    "exodus_follow_public_feed",
    "exodus_environment_read",
    "exodus_environment_links",
    "exodus_environment_link",
    "exodus_environment_unlink",
    "exodus_environment_preferences_update",
    AutomationProposalToolName,
    WorkflowPlanProposalToolName,
    "exodus_theme_read",
    "exodus_theme_set",
    "exodus_ui",
    "html_render",
    "html_preview",
    "exodus_pending_request",
    "exodus_room_invite_member",
    "exodus_room_invite_recipients",
    "exodus_room_reply_to_inviter",
    "exodus_attachment_prepare_upload",
    "exodus_attachment_discard",
    "exodus_thread_send_attachments",
    "send_to_user",
    "request_secret",
    "exodus_submit_output",
    "task_status",
  ].map(bridgeName),
];

export const personaWriteTools = personaWrites.map(bridgeName);

export const desktopToolPolicy = {
  conversationTools,
  reads: NATIVE_READ_TOOLS,
  changes: ["edit", "write"] as const,
  shells: NATIVE_SHELL_TOOLS,
  requestProjectAccess: bridgeName("exodus_request_project_access"),
};

// Serialized into the managed extension as well as used by the launcher.
// Never offer a local directory request if this run cannot consume the grant.
export function selectDesktopTools(
  policy: typeof desktopToolPolicy,
  allowed: ReadonlySet<string> | undefined,
  managedFiles: boolean,
) {
  const tools = new Set(policy.conversationTools.filter((name) => allowed?.has(name)));
  if (managedFiles && allowed) {
    const local = [...policy.reads, ...policy.changes, ...policy.shells].filter((name) =>
      allowed.has(name),
    );
    for (const name of local) tools.add(name);
    if (local.length && allowed.has(policy.requestProjectAccess))
      tools.add(policy.requestProjectAccess);
  }
  return tools;
}
