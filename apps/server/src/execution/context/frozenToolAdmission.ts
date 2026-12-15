import {
  CreateBotsToolName,
  ListBotModelsToolName,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/bot";
import { BotHistoryToolNames } from "@exodus/contracts/conversation";
import { DEFAULT_NO_PROJECT_TOOL_IDS, ToolId } from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { canonicalizeToolId } from "@exodus/provider-core/server/toolCeiling";
import { HTML_RENDER_TOOL_NAME } from "@exodus/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { hasExternalMcpGrant } from "../../access/external-mcp/grants.ts";
import {
  ExtensionAssistantToolName,
  ExternalMcpToolsName,
  ExternalMcpCallName,
  FileDraftToolName,
  HostsListToolName,
  RemoteWorkspaceReadToolName,
  RoomInviteMemberToolName,
  RoomInviteRosterToolName,
  RoomReplyToInviterToolName,
  StartWorkerToolName,
  TOOL_SEARCH_NAME,
} from "../../access/tool-policy/toolExposurePolicy.ts";
import { ServerSettingsService } from "../../host/settings/serverSettings.ts";

const mcp = (name: string) => ToolId.make(`mcp__exodus__${name}`);
const discoveryTools = [...DEFAULT_NO_PROJECT_TOOL_IDS, mcp(TOOL_SEARCH_NAME)];
const nativeProjectTools = ["read", "write", "edit", "grep", "find", "ls", "bash"].map((id) =>
  ToolId.make(id),
);
const presentationTools = [mcp(HTML_RENDER_TOOL_NAME), mcp("html_preview")];
const workerBaseMcpTools = [mcp("request_secret"), mcp("exodus_submit_output")];
const conversationCoreAndAttachmentTools = [
  mcp("send_to_user"),
  mcp("exodus_pending_request"),
  mcp("exodus_attachment_prepare_upload"),
  mcp("exodus_attachment_discard"),
  mcp("exodus_thread_send_attachments"),
  mcp("exodus_theme_read"),
  mcp("exodus_theme_set"),
  mcp("exodus_environment_read"),
  mcp("exodus_environment_preferences_update"),
];
const conversationTools = [
  mcp(UpdateSelfAgreementToolName),
  mcp(UpdateSelfHabitsToolName),
  ...BotHistoryToolNames.map(mcp),
  mcp(StartWorkerToolName),
  mcp(HostsListToolName),
  mcp(RemoteWorkspaceReadToolName),
  ...conversationCoreAndAttachmentTools,
];
const workerProjectReadTools = [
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
].map(mcp);
const conversationProjectTools = [
  mcp(FileDraftToolName),
  ...workerProjectReadTools,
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
    "list_thread_pull_requests",
    "write_pull_request_guides",
    "create_issue",
    "comment_on_issue",
    "set_issue_state",
    "link_issue",
    "unlink_issue",
    "list_thread_issues",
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
const linkedEnvironmentTools = [
  mcp("exodus_environment_links"),
  mcp("exodus_environment_link"),
  mcp("exodus_environment_unlink"),
];

export const resolveFrozenToolIds = Effect.fn("FrozenToolAdmission.resolve")(function* (input: {
  readonly kind: ExecutionCallerContext["kind"];
  /** Only pass a project after checking its grant at the trusted admission entry. */
  readonly grantedProjectId: ProjectId | null;
  readonly botId?: BotId;
  readonly isMainBot?: boolean;
  readonly isHumanRoomCoordinator?: boolean;
  readonly canReplyToRoomInviter?: boolean;
  readonly hasConversation?: boolean;
  readonly requestedToolIds?: ReadonlyArray<ToolId> | undefined;
}) {
  // task_status stays out of this set. systemWakeSnapshot is the only writer that adds it.
  const worker = input.kind === "ephemeral_worker";
  const tools = [...discoveryTools, ...presentationTools, ...workerBaseMcpTools];
  if (!worker || input.hasConversation === true) tools.push(mcp("exodus_ui"));
  if (!worker) tools.push(...conversationTools);
  if (input.kind === "bot_main") tools.push(mcp(ExtensionAssistantToolName));
  if (!worker && input.botId) {
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    if (sql && (yield* hasExternalMcpGrant(sql, input.botId))) {
      tools.push(mcp(ExternalMcpToolsName), mcp(ExternalMcpCallName));
    }
  }
  if (input.kind === "room_member" && input.isHumanRoomCoordinator === true)
    tools.push(mcp(RoomInviteRosterToolName), mcp(RoomInviteMemberToolName));
  if (input.kind === "room_member" && input.canReplyToRoomInviter === true)
    tools.push(mcp(RoomReplyToInviterToolName));
  if (input.kind === "bot_main" && input.isMainBot === true) {
    tools.push(mcp(CreateBotsToolName), mcp(ListBotModelsToolName));
  }
  if (input.grantedProjectId !== null) {
    tools.push(...nativeProjectTools);
    if (worker) {
      tools.push(...workerProjectReadTools);
    } else {
      tools.push(...conversationProjectTools);
      const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
      const linksEnabled = yield* (
        settings?.getSettings.pipe(
          Effect.map((current) => current.linkedEnvironmentsEnabled),
          Effect.orElseSucceed(() => false),
        ) ?? Effect.succeed(false)
      );
      if (linksEnabled) tools.push(...linkedEnvironmentTools);
    }
  }
  const requested = input.requestedToolIds?.map(canonicalizeToolId);
  return requested === undefined ? tools : tools.filter((tool) => requested.includes(tool));
});
